const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { load } = require('../test-support/load.cjs');
const { Dictation, processWithFallback } = load('src/desktop/dictation.js');
const { SttSession } = load('src/core/stt.js');
const { createGatewayLiveConnect } = load('src/core/gateway.ts');
const { cleanOne, inlineCleanup, cleanupSystemFor, processTranscript } = load('src/core/pipeline.js');
const { editSelection } = load('src/core/command.ts');
const { askFlow } = load('src/core/ask.ts');
const { defaultConfig, migrateConfig } = load('src/core/config.ts');
const pcm = Buffer.alloc(1280, 18);
const emit = (h, serverContent) => h.onmessage({ serverContent });
const final = (h, text) => emit(h, { inputTranscription: { text, finished: true } });
function socket(h, onEnd, chunks = []) {
  return {
    supportsCleanup: true,
    sendPcm(chunk) { chunks.push(chunk); },
    sendRealtimeInput(p) { if (p.audioStreamEnd) onEnd(h); },
    close() {},
  };
}

test('reconnect replays all PCM once, ignores the old socket and counts audio once', async () => {
  const calls = [], sent = [];
  const s = new SttSession(async h => {
    calls.push(h);
    return socket(h, () => final(h, 'complete words'), calls.length === 2 ? sent : []);
  });
  await s.connecting;
  s.pushAudio(pcm);
  final(calls[0], 'first');
  calls[0].onclose({ code: 1006 });
  const tail = Buffer.alloc(1280, 23);
  s.pushAudio(tail);
  await s.connecting;
  final(calls[0], 'wrong');
  calls[0].onerror(new Error('stale'));
  const r = await s.finish();
  assert.equal(calls.length, 2);
  assert.equal(r.text, 'complete words');
  assert.equal(r.audioSeconds, 0.08);
  assert.deepEqual(Buffer.concat(sent), Buffer.concat([pcm, tail]));
  assert.deepEqual(s.recorded, []);
});

test('empty replay keeps the partial transcript and audio for explicit recovery', async () => {
  let first;
  const s = new SttSession(async h => {
    first ??= h;
    return socket(h, () => final(h, ''));
  });
  await s.connecting;
  s.pushAudio(pcm);
  final(first, 'partial');
  first.onclose({ code: 1006 });
  let audio;
  await assert.rejects(s.finish({ onRecovery: a => { audio = a; } }), { partialText: 'partial' });
  assert.deepEqual(audio, [pcm]);
});

test('permanent refusals are neither replayed nor retained as retryable audio', async () => {
  for (const fields of [{ status: 401 }, { status: 403 }, { status: 429 }, { code: 'FRAME_TOO_LARGE' }]) {
    let count = 0;
    const s = new SttSession(async () => { count++; throw Object.assign(new Error('denied'), fields); });
    s.pushAudio(pcm);
    await assert.rejects(s.finish({ onRecovery: assert.fail }), fields);
    assert.equal(count, 1);
    assert.deepEqual(s.recorded, []);
    assert.deepEqual(s.pending, []);
  }
});

test('a hanging admission is aborted after release even during the first attempt', async () => {
  let calls = 0, signal;
  const s = new SttSession((_h, sig) => { calls++; signal = sig; return new Promise(() => {}); },
    { afterReleaseConnectMs: 12, connectTimeoutMs: 2000 });
  s.pushAudio(pcm);
  let saved;
  await assert.rejects(s.finish({ onRecovery: data => { saved = data; } }), /connection timed out/);
  assert.equal(calls, 1);
  assert.ok(signal.aborted);
  assert.deepEqual(saved, [pcm]);
});

test('buffered audio coalesces within gateway frame bounds and pending replay can be cancelled', async () => {
  const sent = [];
  const s = new SttSession(async h => socket(h, assert.fail, sent));
  for (let i = 0; i < 200; i++) s.pushAudio(pcm);
  await s.connecting;
  assert.equal(sent.length, 6);
  assert.ok(sent.every(frame => frame.length <= 32768));
  assert.deepEqual(Buffer.concat(sent), Buffer.alloc(192000, 18));
  const done = s.finish();
  await new Promise(setImmediate);
  s.cancel();
  await assert.rejects(done, /cancelled/);
  assert.equal(s.drainTimer, null);
  assert.deepEqual(s.pending, []);
});

for (const interim of [false, true]) {
  test('cancelled inline cleanup waits for late ' + (interim ? 'interim' : 'final') + ' words', async () => {
    const s = new SttSession(async h => socket(h, () => {
      emit(h, { inputTranscription: { text: 'one' } });
      emit(h, { cleanupStarted: true });
      emit(h, { turnComplete: true });
      setImmediate(() => {
        emit(h, { [interim ? 'interimInputTranscription' : 'inputTranscription']: { text: ' two' } });
        emit(h, { cleaned: { source: 'one', text: null } });
        setImmediate(() => final(h, interim ? ' two three' : ' three'));
      });
    }));
    const r = await s.finish({ cleanup: { system: 'edit' } });
    assert.equal(r.text, 'one two three');
    assert.equal(r.cleaned, null);
    assert.equal(r.timedOut, false);
  });
}

test('long dictation waits through a delayed last paragraph despite an early cleanup result', async () => {
  const s = new SttSession(async h => socket(h, () => {
    emit(h, { inputTranscription: { text: 'First paragraph.' } });
    emit(h, { cleanupStarted: true });
    emit(h, { turnComplete: true });
    setTimeout(() => emit(h, { cleaned: { source: 'First paragraph.', text: 'First paragraph.' } }), 25);
    setTimeout(() => final(h, '\n\nFinal paragraph.'), 1900);
  }));
  s.bytes = 20 * 32000; // Model a recording whose audio has already reached the relay.
  const r = await s.finish({ cleanup: { system: 'edit' } });
  assert.equal(r.text, 'First paragraph.\n\nFinal paragraph.');
  assert.equal(r.cleaned, null);
  assert.equal(r.timedOut, false);
});

test('slow inline cleanup uses original words without issuing the same HTTP request', async () => {
  const s = new SttSession(async h => socket(h, () => {
    emit(h, { inputTranscription: { text: 'Hi' } });
    emit(h, { cleanupStarted: true, turnComplete: true });
  }), { cleanedWaitMs: 12 });
  const r = await s.finish({ cleanup: { system: 'edit' } });
  assert.ok(r.cleanupTimedOut);
  let requested = 0;
  const options = { client: { generate() { requested++; return 'edited'; } }, config: defaultConfig() };
  assert.equal(await cleanOne('Hi', 'edit', { ...options, serverCleaned: inlineCleanup(r, 'edit') }), 'Hi');
  assert.equal(await cleanOne('Hi', 'edit', { ...options, serverCleaned: { system: 'edit', source: 'Hi', text: '' } }), 'Hi');
  assert.equal(requested, 0);
  let signal;
  const raw = await processWithFallback(sig => { signal = sig; return new Promise(() => {}); }, ' words ', 10);
  assert.ok(signal.aborted);
  assert.equal(raw.text, 'words');
});

test('ticket replay deletes the unusable admission and obtains a fresh key', async () => {
  const calls = [], keys = [];
  let ws;
  const connect = createGatewayLiveConnect({
    baseUrl: 'http://127.0.0.1:3001', installationId: 'i', getAccessToken: () => 'local',
    fetch: async (url, init) => {
      calls.push(init.method);
      if (init.method === 'DELETE') {
        assert.ok(url.endsWith('/sessions/first'));
        return Response.json({});
      }
      keys.push(init.headers['Idempotency-Key']);
      return keys.length === 1 ? Response.json({ session_id: 'first' }) :
        Response.json({ session_id: 'second', ticket: 'once' }, { status: 201 });
    },
    createWebSocket: (_url, protocols) => {
      assert.deepEqual(protocols, ['aimagic-live.v1', 'ticket.once']);
      const receive = data => ws.onmessage({ data: JSON.stringify(data) });
      ws = { readyState: 1, close() {}, send(s) {
        if (typeof s !== 'string') return;
        const f = JSON.parse(s);
        if (f.type === 'hello') receive({ type: 'ready', session_id: 'second' });
        if (f.type === 'audio_end') receive({ type: 'transcript', role: 'input', text: 'hi', final: true, finished: true });
        if (f.type === 'close') receive({ type: 'released' });
      }};
      queueMicrotask(() => ws.onopen());
      return ws;
    },
  }, { operation: 'flow_live' });
  let released;
  const s = new SttSession(connect, { onRelease: p => { released = p; } });
  s.pushAudio(pcm);
  assert.equal((await s.finish()).text, 'hi');
  assert.ok(released);
  await released;
  assert.deepEqual(calls, ['POST', 'DELETE', 'POST']);
  assert.notEqual(keys[0], keys[1]);
});

test('a bare permanent WebSocket close is not replayed, a failed release is reclaimed', async () => {
  for (const [code, status] of [[1009, 413], [4400, 400], [4409, 409], [4429, 429], [4503, null]]) {
    const calls = [];
    let ws;
    const connect = createGatewayLiveConnect({
      baseUrl: 'http://127.0.0.1:3001', installationId: 'i', getAccessToken: () => 'test',
      fetch: async (_url, init) => {
        calls.push(init.method);
        return Response.json({ session_id: 's', ticket: 't' });
      },
      createWebSocket: () => {
        const frame = data => ws.onmessage({ data: JSON.stringify(data) });
        ws = { readyState: 1, close() {}, send(data) {
          if (typeof data !== 'string') return;
          const { type } = JSON.parse(data);
          if (type === 'hello') frame({ type: 'ready', session_id: 's' });
          if (type === 'audio_end') frame({ type: 'transcript', text: 'complete', role: 'input', final: true, finished: true });
          if (type === 'close') ws.onclose({ code });
        }};
        queueMicrotask(() => ws.onopen());
        return ws;
      },
    }, { operation: 'flow_live' });
    const s = new SttSession(connect);
    await s.connecting;
    s.pushAudio(pcm);
    if (status) {
      ws.readyState = 3;
      ws.onclose({ code });
      await assert.rejects(s.finish(), { status });
    } else {
      assert.equal((await s.finish()).text, 'complete');
    }
    assert.deepEqual(calls, ['POST', 'DELETE']);
  }
});

test('admission cancelled while reading the response releases the ticket without opening a socket', async () => {
  const ctl = new AbortController();
  const methods = [];
  const connect = createGatewayLiveConnect({
    baseUrl: 'http://127.0.0.1:3001', installationId: 'i', getAccessToken: () => 'test',
    fetch: async (_url, init) => {
      methods.push(init.method);
      return { ok: true, json: async () => { ctl.abort(); return { session_id: 's', ticket: 't' }; } };
    },
    createWebSocket: assert.fail,
  });
  await assert.rejects(connect({}, ctl.signal), { name: 'AbortError' });
  assert.deepEqual(methods, ['POST', 'DELETE']);
});

test('live reauthorization uses the rotated token and ignores refreshes that outlive the socket', async () => {
  let ws, rotate;
  const frames = [];
  const receive = frame => ws.onmessage({ data: JSON.stringify(frame) });
  const connect = createGatewayLiveConnect({
    baseUrl: 'http://127.0.0.1:3001', installationId: 'i', getAccessToken: () => 'initial',
    fetch: async () => Response.json({ session_id: 's', ticket: 't' }),
    createWebSocket: () => {
      ws = { readyState: 1, close() { ws.readyState = 3; }, send(data) {
        const f = JSON.parse(data);
        if (f.type === 'hello') receive({ type: 'ready', session_id: 's' });
        if (f.type === 'reauth') frames.push(f);
      }};
      queueMicrotask(() => ws.onopen());
      return ws;
    },
  }, { operation: 'flow_live', onReauth: () => new Promise(resolve => { rotate = resolve; }) });
  const s = new SttSession(connect);
  await s.connecting;
  receive({ type: 'auth_expiring' });
  await new Promise(setImmediate);
  rotate('rotated');
  await new Promise(setImmediate);
  receive({ type: 'auth_expiring' });
  await new Promise(setImmediate);
  s.cancel();
  rotate('late');
  await new Promise(setImmediate);
  assert.deepEqual(frames, [{ type: 'reauth', access_token: 'rotated' }]);
});

test('post-ready renderer bursts stay inside the frame budget and retain every tail byte', async () => {
  const sent = [];
  const s = new SttSession(async h => socket(h, () => final(h, 'ok'), sent));
  await s.connecting;
  for (let i = 0; i < 80; i++) s.pushAudio(pcm);
  assert.equal(sent.length, 40);
  await s.finish();
  assert.ok(sent.length < 50);
  assert.deepEqual(Buffer.concat(sent), Buffer.alloc(80 * 1280, 18));
});

test('personalization respects UTF-8 budget, whole entries and the selection setting', () => {
  assert.equal(migrateConfig({ app: {} }).app.editSelection, true);
  assert.equal(migrateConfig({ app: { editSelection: false } }).app.editSelection, false);
  const config = defaultConfig();
  config.style = 'क'.repeat(5000);
  config.dictionary = Array.from({ length: 400 }, (_, i) => ({ term: 'परीक्षा' + i, hint: 'उदाहरण' }));
  const prompt = cleanupSystemFor(config, 'editor', { title: 'परीक्षा'.repeat(100) });
  assert.ok(Buffer.byteLength(prompt) <= 8192);
  assert.match(prompt, /परीक्षा0/);
  assert.ok(prompt.endsWith('(उदाहरण)'));
});

test('known commands, clear Auto speech and segmented input avoid a redundant inline request', () => {
  const config = { ...defaultConfig(), cleanupLevel: 'auto' };
  for (const text of ['press enter', 'We should go.', 'one new line two']) {
    assert.equal(cleanupSystemFor(config, 'editor', {}, text), null);
  }
  assert.ok(cleanupSystemFor(config, 'editor', {}, 'uh we we should go'));
  assert.ok(cleanupSystemFor({ ...config, outputLanguage: 'Spanish' }, 'editor', {}, 'We should go.'));
});

test('multibyte selections are refused locally and account quota does not retry Ask or edits', async () => {
  let requests = 0, rejected;
  const config = defaultConfig();
  const client = { generate: async () => {
    requests++;
    throw Object.assign(new Error('usage limit'), { status: 429 });
  }};
  const opts = { client, config, onReject: r => { rejected = r; } };
  assert.equal(await editSelection('क'.repeat(6000), 'shorten', opts), null);
  assert.equal(requests, 0);
  assert.equal(rejected, 'too-long');
  assert.equal(await editSelection('ordinary words', 'shorten', opts), null);
  assert.equal(requests, 1);
  assert.equal(await askFlow('What is the time?', { now: new Date(), notes: [], reminders: [] }, opts), null);
  assert.equal(requests, 2);
});

test('cleanup preserves segment order and limits concurrent HTTP calls', async () => {
  let active = 0, peak = 0;
  const config = defaultConfig();
  const client = { generate: async (_system, text) => {
    peak = Math.max(peak, ++active);
    await sleep(text.includes('one') ? 15 : 1);
    active--;
    return text.split('\n')[1].trim();
  }};
  const r = await processTranscript('one new line two new line three new line four', { config, client });
  assert.equal(peak, 2);
  assert.equal(r.text, 'one\ntwo\nthree\nfour');
});

function rig(options = {}) {
  const states = [], inserted = [];
  const d = new Dictation({
    tailMs: 0, silenceWarnMs: 0, overlay: s => states.push(s), now: Date.now, log() {},
    newStt: () => new SttSession(async h => socket(h, () => final(h, 'hello'))),
    mic: { start: async cb => cb(pcm), stop: async () => {} },
    process: async text => ({ kind: 'insert', text }),
    inserter: { insert: async text => inserted.push(text) },
    ...options,
  });
  const run = async () => { await d.keyDown(); await d.keyUp(); assert.equal(d.state, 'idle'); };
  return { d, run, states, inserted };
}

test('fast typing skips selection checks, Ask still uses the selected text', async () => {
  let probes = 0, question;
  const { d, run, inserted } = rig({
    editSelection: () => false, ask: async text => { question = text; return 'answer'; },
    inserter: { copySelection: async () => { probes++; return 'selected'; }, insert: async t => inserted.push(t) },
  });
  await run();
  assert.equal(probes, 0);
  assert.deepEqual(inserted, ['hello']);
  assert.equal(d.canCopy, false);
  assert.equal(d.lastText, 'hello');
  await d.keyDown('ask');
  await d.keyUp();
  assert.equal(probes, 1);
  assert.equal(question, 'selected');
  assert.equal(d.state, 'idle');
});

test('a focus change during cleanup, failed selection probe or failed paste preserves a copy', async () => {
  let id = 1;
  for (const opts of [
    { foregroundWindowId: () => id, process: async text => { id++; return { kind: 'insert', text }; } },
    { foregroundWindowId: () => undefined },
    { inserter: { copySelection: async () => { throw new Error('busy'); }, insert: assert.fail } },
    { inserter: { insert: async () => { throw new Error('blocked'); } } },
  ]) {
    const { d, run, states, inserted } = rig(opts);
    await run();
    assert.deepEqual(inserted, []);
    assert.equal(d.lastText, 'hello');
    assert.equal(d.canCopy, true);
    assert.equal(states.at(-1).state, 'error');
    assert.match(states.at(-1).message, /Copy/);
  }
});

test('the local timing event reports raw fallback and contains no spoken words', async () => {
  const { stats } = require('../../scripts/dictation-stats.cjs');
  const metrics = [];
  const { run, states, inserted } = rig({
    process: async () => { throw new Error('cleanup failed'); },
    log(event, row) { if (event === 'voice-turn') metrics.push(row); },
  });
  await run();
  assert.deepEqual(inserted, ['hello']);
  assert.match(states.at(-1).message, /without full cleanup/);
  assert.equal(metrics.length, 1);
  assert.equal(metrics[0].fallback, true);
  for (const name of ['readyMs', 'firstPcmMs', 'releaseMs']) assert.ok(Number.isFinite(metrics[0][name]));
  assert.doesNotMatch(JSON.stringify(metrics), /hello/);
  const data = stats([...metrics, { action: 'command', releaseMs: 1200 }, { outcome: 'error', retry: true }]);
  assert.equal(data.releaseToPasteDispatchMs.count, 1);
  assert.equal(data.releaseToPasteDispatchMs.p95, metrics[0].releaseMs);
  assert.equal(data.retryOffered, 1);
  assert.equal(data.errors, 1);
});

test('device loss and empty recognition never press keys or paste', async () => {
  const { d, inserted } = rig();
  await d.keyDown();
  d.interruptMic(new Error('unplugged'));
  await new Promise(setImmediate);
  assert.equal(d.state, 'idle');
  assert.deepEqual(inserted, []);
  assert.equal(d.lastText, 'hello');
  assert.equal(d.canCopy, true);
  const silent = rig({ newStt: () => new SttSession(async h => socket(h, () => final(h, ''))) });
  await silent.run();
  assert.deepEqual(silent.inserted, []);
  assert.deepEqual(silent.d.recovery, [pcm]);
  silent.d.discardRetry();
});

test('manual retry is copy-only, even for a voice command, and audio expires or clears on reset', async () => {
  let offline = true, calls = 0;
  const { d, run, inserted } = rig({
    recoveryMs: 30,
    newStt: () => new SttSession(async h => {
      calls++;
      if (offline) throw new Error('offline');
      return socket(h, () => final(h, 'press enter'));
    }),
    process: assert.fail, recordHistory: assert.fail,
  });
  await run();
  assert.equal(calls, 2);
  assert.deepEqual(d.recovery, [pcm]);
  offline = false;
  assert.equal((await d.retryLast()).ok, true);
  assert.equal(calls, 3);
  assert.deepEqual(inserted, []);
  assert.equal(d.lastText, 'press enter');
  assert.equal(d.canCopy, true);
  assert.equal(d.recovery, null);
  offline = true;
  await run();
  await sleep(55);
  assert.equal(d.recovery, null);
  await run();
  d.reset();
  assert.equal(d.recovery, null);
  assert.equal(d.lastText, '');
  assert.equal((await d.retryLast()).ok, false);
});

test('a synchronous mic failure unlocks the next turn and account reset blocks late results', async () => {
  let first = true, cleanup;
  const { d, run, inserted } = rig({
    mic: { start(push) { if (first) { first = false; throw new Error('mic'); } push(pcm); }, async stop() {} },
    process: () => new Promise(resolve => { cleanup = resolve; }),
  });
  await run();
  await d.keyDown();
  const end = d.keyUp();
  await new Promise(setImmediate);
  d.reset();
  cleanup({ kind: 'insert', text: 'late' });
  await end;
  assert.equal(d.state, 'idle');
  assert.equal(d.lastText, '');
  assert.deepEqual(inserted, []);
});

test('short dictation waits past quiet and the old deadline for a delayed final', async () => {
  const s = new SttSession(async h => socket(h, () => {
    emit(h, { interimInputTranscription: { text: 'draft' } });
    setTimeout(() => final(h, 'complete words'), 1950);
  }));
  s.pushAudio(pcm);
  const result = await s.finish();
  assert.equal(result.text, 'complete words');
  assert.equal(result.timedOut, false);
});

test('an interim alone remains copy-only and recoverable at the deadline', async () => {
  const s = new SttSession(async h => socket(h, () => {
    emit(h, { interimInputTranscription: { text: 'draft' } });
  }), { quietMs: 5, finalizeTimeoutMs: 80 });
  s.pushAudio(pcm);
  let saved;
  const result = await s.finish({ onRecovery: audio => { saved = audio; } });
  assert.equal(result.timedOut, true);
  assert.equal(result.text, 'draft');
  assert.deepEqual(saved, [pcm]);
});
