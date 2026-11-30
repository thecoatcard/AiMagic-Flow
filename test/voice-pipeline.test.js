const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const flowDir = path.join(__dirname, '..', 'flow-dist');
const engine = path.join(flowDir, 'flow-engine.js');
const bundle = new Module(engine, module);
bundle.filename = engine;
bundle.paths = Module._nodeModulePaths(flowDir);
bundle._compile(`${fs.readFileSync(engine, 'utf8')}\nmodule.exports = { SttSession, processTranscript, defaultConfig, createHotkeyHandler, createChatAwareHotkeyTarget };`, engine);
const { SttSession, processTranscript, defaultConfig, createHotkeyHandler, createChatAwareHotkeyTarget } = bundle.exports;

test('Copilot/F23 ignores key repeat and recovers when its keyup event is missed', () => {
  let now = 1000;
  let state = 'idle';
  let starts = 0;
  let stops = 0;
  const handler = createHotkeyHandler({
    get state() { return state; },
    keyDown() { starts++; state = 'recording'; },
    keyUp() { stops++; state = 'idle'; },
  }, () => 'hold', () => ({ key: 23, tapOnly: true }), () => now);

  handler.down(23);
  handler.down(23); // OS repeat must not toggle immediately.
  assert.equal(starts, 1);
  assert.equal(stops, 0);

  // A regular release permits an immediate next tap to stop recording.
  handler.up(23);
  handler.down(23);
  assert.equal(stops, 1);
  handler.up(23);

  // If the driver omitted keyup, a later physical tap must still be accepted.
  handler.down(23);
  assert.equal(starts, 2);
  now += 351;
  handler.down(23);
  assert.equal(stops, 2);
});

test('chat-aware Copilot stop targets the chatbot recording and reports its transcript', async () => {
  let chatSession = { stopping: false, stopPromise: null };
  let starts = 0;
  let appStops = 0;
  let chatStops = 0;
  let stoppingEvents = 0;
  const results = [];
  const target = createChatAwareHotkeyTarget({
    state: 'idle',
    keyDown() { starts++; },
    keyUp() { appStops++; },
  }, () => chatSession, async () => {
    chatStops++;
    chatSession.stopping = true;
    return { ok: true, text: 'recognized words' };
  }, () => stoppingEvents++, (result) => results.push(result));
  const copilot = createHotkeyHandler(target, () => 'hold', () => ({ key: 23, tapOnly: true }));

  assert.equal(target.state, 'recording');
  copilot.down(23);
  copilot.up(23);
  assert.equal(chatStops, 1);
  assert.equal(appStops, 0);
  assert.equal(stoppingEvents, 1);
  await new Promise(setImmediate);
  assert.equal(results[0].text, 'recognized words');

  chatSession = null;
  assert.equal(target.state, 'idle');
  await target.keyDown();
  await target.keyUp();
  assert.equal(starts, 1);
  assert.equal(appStops, 1);
});

test('STT keeps the final words that arrive after a model turn event', async () => {
  let handlers;
  let closes = 0;
  const session = new SttSession(async (callbacks) => {
    handlers = callbacks;
    return {
      sendRealtimeInput(input) {
        if (!input.audioStreamEnd) return;
        handlers.onmessage({ serverContent: { turnComplete: true } });
        setImmediate(() => handlers.onmessage({ serverContent: { inputTranscription: { text: ' words.', finished: true } } }));
      },
      close() { closes++; },
    };
  });
  await session.connecting;
  session.pushAudio(Buffer.alloc(3200));
  handlers.onmessage({ serverContent: { inputTranscription: { text: 'The final' } } });
  const result = await session.finish();
  assert.equal(result.text, 'The final words.');
  assert.equal(result.audioSeconds, 0.1);
  assert.equal(result.timedOut, false);
  assert.equal(closes, 1);
  assert.equal(session.done, null);
});

test('STT cancels a pending connection, clears buffered audio, and closes a late socket', async () => {
  let connect;
  let closes = 0;
  const session = new SttSession(() => new Promise((resolve) => { connect = resolve; }));
  session.pushAudio(Buffer.alloc(3200));
  session.cancel();
  await assert.rejects(session.finish(), /cancelled/);
  connect({ close() { closes++; } });
  await new Promise(setImmediate);
  assert.equal(closes, 1);
  assert.equal(session.pending.length, 0);
});

test('STT retries a failed handshake and releases audio even when setup never completes', async () => {
  let attempts = 0;
  const session = new SttSession((handlers) => {
    attempts++;
    if (attempts === 1) queueMicrotask(() => handlers.onerror(new Error('offline')));
    return new Promise(() => {});
  }, { connectTimeoutMs: 10 });
  session.pushAudio(Buffer.alloc(3200));
  await assert.rejects(session.finish(), /connection timed out/);
  assert.equal(attempts, 2);
  assert.equal(session.pending.length, 0);
});

test('STT returns its best text and closes the socket at the finalization deadline', async () => {
  let closes = 0;
  const session = new SttSession(async (handlers) => ({
    sendRealtimeInput() { handlers.onmessage({ serverContent: { interimInputTranscription: { text: 'Partial words.' } } }); },
    close() { closes++; },
  }), { finalizeTimeoutMs: 10 });
  const result = await session.finish();
  assert.equal(result.text, 'Partial words.');
  assert.equal(result.timedOut, true);
  assert.equal(closes, 1);
});

test('cleanup preserves explicit formatting and snippets while cleaning text segments', async () => {
  const config = { ...defaultConfig(), cleanupLevel: 'light', snippets: [{ trigger: 'my address', expansion: '123 Main St.' }] };
  const result = await processTranscript('[noise] Um, I I think we should meet on Friday. No wait, make that Monday. New paragraph my address', {
    config,
    client: { async generate(_system, user) {
      assert.match(user, /Friday.*Monday/);
      assert.doesNotMatch(user, /\[noise\]|123 Main St/);
      return 'I think we should meet on Monday.';
    } },
  });
  assert.equal(result.text, 'I think we should meet on Monday.\n\n123 Main St.');
});

test('cleanup keeps the whole long transcript when Gemini coalesces recurring passages', async () => {
  const passage = 'Um, we we agreed to ask the operations team to review the shipment and confirm what it can deliver during the first week of the month. Please copy the regional leads on the response and include the updated inventory numbers for the next planning cycle.';
  const original = Array(4).fill(passage).join(' ');
  let requests = 0;
  const errors = [];
  const result = await processTranscript(original, {
    config: defaultConfig(),
    onError: (error) => errors.push(error.reason),
    client: { async generate(_system, user) {
      requests++;
      assert.equal(user.split('shipment').length, 5);
      return passage.replace('Um, we we', 'We');
    } },
  });
  assert.equal(result.text, original);
  assert.deepEqual(errors, ['shortened']);
  assert.equal(requests, 1);
});

test('cleanup keeps dictated text when the model rejects, truncates, or stalls', async () => {
  const text = 'Please send the complete meeting notes with the revised dates to the operations team on Monday.';
  const config = defaultConfig();
  let attempts = 0;
  const errors = [];
  const onError = (error) => errors.push(error);
  const rejected = await processTranscript(text, { config, onError, client: { async generate() {
    attempts++;
    throw Object.assign(new Error('Invalid cleanup model'), { status: 404 });
  } } });
  assert.equal(attempts, 1);
  assert.equal(rejected.text, text);

  const truncated = await processTranscript(text, { config, onError, client: { async generate() { return 'Please send.'; } } });
  assert.equal(truncated.text, text);
  assert.equal(errors.at(-1).name, 'CleanupOutputError');

  let signal;
  const stalled = await processTranscript(text, { config, onError, timeoutMs: 10, client: { generate(_system, _user, abortSignal) {
    signal = abortSignal;
    return new Promise(() => {});
  } } });
  assert.equal(stalled.text, text);
  assert.equal(errors.at(-1).name, 'TimeoutError');
  assert.equal(signal.aborted, true);
});

test('the worklet acknowledges the final short chunk once and stops processing', () => {
  const sent = [];
  let Worklet;
  vm.runInNewContext(fs.readFileSync(path.join(flowDir, 'audio-worklet.js'), 'utf8'), {
    AudioWorkletProcessor: class { port = { postMessage: (message) => sent.push(message) }; },
    registerProcessor: (_name, processor) => { Worklet = processor; },
  });
  const worklet = new Worklet();
  const frame = [[new Float32Array(1664).fill(0.5)]];
  assert.equal(worklet.process(frame), true);
  worklet.port.onmessage({ data: 'flush' });
  worklet.port.onmessage({ data: 'flush' });
  assert.equal(worklet.process(frame), false);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].byteLength, 3200);
  assert.equal(sent[1].tail.byteLength, 128);
  assert.equal(new Int16Array(sent[1].tail)[63], 16383);
});

test('a failed worklet setup closes the audio context and releases the mic before replying', async () => {
  let start;
  let trackStopped = false;
  let contextClosed = false;
  let reply;
  const failed = new Promise((resolve) => { reply = resolve; });
  vm.runInNewContext(fs.readFileSync(path.join(flowDir, 'audio.js'), 'utf8'), {
    navigator: { mediaDevices: { async getUserMedia() {
      return { getTracks: () => [{ stop() { trackStopped = true; } }] };
    } } },
    AudioContext: class {
      state = 'running';
      audioWorklet = { async addModule() { throw new Error('Cannot load worklet'); } };
      async close() { contextClosed = true; }
    },
    flowApi: { audio: {
      onList() {},
      onCue() {},
      onStart(callback) { start = callback; },
      onStop() {},
      failed(channel, message) { reply({ channel, message, trackStopped, contextClosed }); },
    } },
  });
  start();
  assert.deepEqual(await failed, {
    channel: 'audio:started',
    message: 'Error: Cannot load worklet',
    trackStopped: true,
    contextClosed: true,
  });
});
