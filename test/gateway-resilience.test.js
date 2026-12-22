const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateFlow,
  streamFlowChat,
  createFlowLiveSession,
  fetchWithRetry,
  warmUpGateway,
  normalizeHistory,
  clipUtf8,
  CHAT_LIMITS,
  SHORT_LIMITS,
  GatewayError,
} = require('../gateway-client');
const { prepareAiImagePayload, readJpegSize } = require('../image-validator');

const GATEWAY = 'https://gateway.aimagic.test';
const FAST = { delaysMs: [1, 1] };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

test('generateFlow retries 502 and 504 with the same Idempotency-Key', async () => {
  const keys = [];
  const statuses = [502, 504, 200];
  const origSetTimeout = global.setTimeout;
  // Keep the real backoff out of the test run time.
  global.setTimeout = (fn, ms, ...rest) => origSetTimeout(fn, ms >= 400 && ms <= 1500 ? 1 : ms, ...rest);
  try {
    const result = await generateFlow({
      gatewayUrl: GATEWAY,
      accessToken: 'tok',
      operation: 'flow_cleanup',
      text: 'hi',
      fetchImpl: async (_url, init) => {
        keys.push(init.headers['Idempotency-Key']);
        const status = statuses[keys.length - 1];
        return status === 200 ? jsonResponse({ text: 'ok' }) : new Response('<html>Bad</html>', { status });
      },
    });
    assert.equal(result.text, 'ok');
  } finally {
    global.setTimeout = origSetTimeout;
  }
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 1);
});

test('an HTML 502 body becomes a fixed friendly message, not raw HTML', async () => {
  await assert.rejects(
    generateFlow({
      gatewayUrl: GATEWAY,
      accessToken: 'tok',
      operation: 'flow_ask',
      text: 'hi',
      fetchImpl: async () => new Response('<!DOCTYPE html><html><body>Render 502 secret</body></html>', { status: 400 + 102 }),
    }),
    (err) => err instanceof GatewayError
      && err.status === 502
      && !/html|Render|secret/i.test(err.message)
      && /temporarily unavailable/i.test(err.message),
  );
});

test('a stream error with a JSON body keeps the server message', async () => {
  await assert.rejects(
    streamFlowChat({
      gatewayUrl: GATEWAY,
      accessToken: 'tok',
      text: 'hi',
      fetchImpl: async () => jsonResponse({ error: 'Quota gone', code: 'QUOTA_EXCEEDED' }, 429),
    }),
    (err) => err.code === 'QUOTA_EXCEEDED' && err.message === 'Quota gone',
  );
});

test('the live session POST gets an abort signal and retries on network error', async () => {
  let calls = 0;
  const signals = [];
  const keys = [];
  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...rest) => origSetTimeout(fn, ms >= 400 && ms <= 1500 ? 1 : ms, ...rest);
  try {
    await assert.rejects(
      createFlowLiveSession({
        gatewayUrl: GATEWAY,
        accessToken: 'tok',
        installationId: 'inst',
        WebSocketImpl: function FakeWs() {},
        fetchImpl: async (_url, init) => {
          calls += 1;
          signals.push(init.signal);
          keys.push(init.headers['Idempotency-Key']);
          if (calls === 1) throw new TypeError('fetch failed');
          return jsonResponse({ error: 'denied', code: 'CAPABILITY_DENIED' }, 403);
        },
      }),
      (err) => err.code === 'CAPABILITY_DENIED',
    );
  } finally {
    global.setTimeout = origSetTimeout;
  }
  assert.equal(calls, 2);
  assert.ok(signals.every((s) => s instanceof AbortSignal));
  assert.equal(new Set(keys).size, 1);
});

test('fetchWithRetry times out a hung first byte', async () => {
  await assert.rejects(
    fetchWithRetry(
      (_u, init) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))),
      'https://x.test',
      {},
      { timeoutMs: 10, ...FAST },
    ),
    (err) => err.code === 'TIMEOUT',
  );
});

test('cancellation during a gateway backoff rejects without sending another request', { timeout: 1500 }, async () => {
  const controller = new AbortController();
  let attempts = 0;
  const pending = fetchWithRetry(async () => {
    attempts++;
    setImmediate(() => controller.abort());
    return new Response('busy', { status: 503 });
  }, GATEWAY, { signal: controller.signal }, { delaysMs: [5000] });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(attempts, 1);
});

test('a failed live handshake releases the reservation with the refreshed bearer', async () => {
  const calls = [];
  await assert.rejects(createFlowLiveSession({
    gatewayUrl: GATEWAY, installationId: 'inst', accessToken: 'old',
    onUnauthorizedRefresh: async () => 'new',
    fetchImpl: async (url, init) => {
      calls.push([init.method, url, init.headers.Authorization, init.signal]);
      if (calls.length === 1) return jsonResponse({}, 401);
      if (init.method === 'DELETE') return jsonResponse({});
      return jsonResponse({ session_id: 'reserved', ticket: 'opaque' }, 201);
    },
    WebSocketImpl: class { constructor() { throw new Error('offline'); } },
  }), /offline/);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].slice(0, 3), ['DELETE', GATEWAY + '/v1/ai/live/sessions/reserved', 'Bearer new']);
  assert.ok(calls[2][3] instanceof AbortSignal);
});

test('live timeout and caller abort both release the session exactly once', async () => {
  for (const cancelAfterReady of [false, true]) {
    const controller = new AbortController();
    let releases = 0;
    let closes = 0;
    const pending = createFlowLiveSession({
      gatewayUrl: GATEWAY, installationId: 'inst', accessToken: 'active',
      signal: controller.signal, readyTimeoutMs: cancelAfterReady ? 1000 : 10,
      fetchImpl: async (_, init) => {
        if (init.method === 'DELETE') { releases++; return jsonResponse({}); }
        return jsonResponse({ session_id: 'reserved', ticket: 'opaque' }, 201);
      },
      WebSocketImpl: class extends EventTarget {
        constructor() {
          super();
          if (cancelAfterReady) queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: '{"type":"ready"}' })));
        }
        close() { closes++; this.dispatchEvent(new Event('close')); }
      },
    });
    if (cancelAfterReady) {
      const session = await pending;
      controller.abort();
      await session.cancel();
    } else {
      await assert.rejects(pending, { code: 'READY_TIMEOUT' });
    }
    assert.equal(closes, 1);
    assert.equal(releases, 1);
  }
});

test('warmUpGateway calls GET /health and never throws', async () => {
  let url = '';
  let method = '';
  assert.equal(await warmUpGateway({ gatewayUrl: `${GATEWAY}/`, fetchImpl: async (u, init) => { url = u; method = init.method; return jsonResponse({ ok: true }); } }), true);
  assert.equal(url, `${GATEWAY}/health`);
  assert.equal(method, 'GET');
  assert.equal(await warmUpGateway({ gatewayUrl: GATEWAY, fetchImpl: async () => { throw new Error('down'); } }), false);
  assert.equal(await warmUpGateway({ gatewayUrl: 'not a url' }), false);
});

test('normalizeHistory keeps the last 40 turns', () => {
  const turns = Array.from({ length: 55 }, (_, i) => ({ role: i % 2 ? 'model' : 'user', text: `t${i}` }));
  const out = normalizeHistory(turns);
  assert.equal(out.length, 40);
  assert.equal(out[0].text, 't15');
  assert.equal(out[39].text, 't54');
});

test('normalizeHistory keeps the newest turns inside 256 KiB', () => {
  const big = 'x'.repeat(100 * 1024);
  const out = normalizeHistory([
    { role: 'user', text: 'old' + big },
    { role: 'model', text: big },
    { role: 'user', text: big },
    { role: 'model', text: 'last' },
  ]);
  const bytes = out.reduce((n, t) => n + Buffer.byteLength(t.text), 0);
  assert.ok(bytes <= CHAT_LIMITS.historyBytes);
  assert.equal(out[out.length - 1].text, 'last');
  assert.ok(!out.some((t) => t.text.startsWith('old')));
});

test('clipUtf8 never splits a character and respects the byte cap', () => {
  const text = 'é'.repeat(10) + '\u{1F600}'.repeat(5);
  for (const cap of [1, 3, 11, 20, 25]) {
    const out = clipUtf8(text, cap);
    assert.ok(Buffer.byteLength(out) <= cap);
    assert.ok(!out.includes('�'));
    assert.equal(text.startsWith(out), true);
  }
  assert.equal(clipUtf8('short', 100), 'short');
});

test('chat and short operations trim system and text to their caps before sending', async () => {
  let chatBody;
  let shortBody;
  const long = (n) => 'a'.repeat(n);
  await streamFlowChat({
    gatewayUrl: GATEWAY,
    accessToken: 'tok',
    text: long(CHAT_LIMITS.text + 500),
    systemInstruction: long(CHAT_LIMITS.systemInstruction + 500),
    history: Array.from({ length: 60 }, () => ({ role: 'user', text: 'h' })),
    fetchImpl: async (_u, init) => {
      chatBody = JSON.parse(init.body);
      return new Response('event: completed\ndata: {"state":"SUCCEEDED"}\n\n');
    },
  });
  assert.equal(chatBody.input.text.length, CHAT_LIMITS.text);
  assert.equal(chatBody.input.systemInstruction.length, CHAT_LIMITS.systemInstruction);
  assert.equal(chatBody.input.history.length, 40);

  await generateFlow({
    gatewayUrl: GATEWAY,
    accessToken: 'tok',
    operation: 'flow_cleanup',
    text: long(SHORT_LIMITS.text + 500),
    systemInstruction: long(SHORT_LIMITS.systemInstruction + 500),
    fetchImpl: async (_u, init) => {
      shortBody = JSON.parse(init.body);
      return jsonResponse({ text: 'ok' });
    },
  });
  assert.equal(shortBody.input.text.length, 16 * 1024);
  assert.equal(shortBody.input.systemInstruction.length, 8 * 1024);
});

// A minimal JPEG header: SOI, then a SOF0 segment with the given size.
function fakeJpeg(width, height, padBytes = 0) {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.alloc(padBytes), Buffer.from([0xff, 0xd9])]);
}
const toDataUrl = (buf, mime = 'image/jpeg') => `data:${mime};base64,${buf.toString('base64')}`;

function fakeNativeImage(width, height) {
  const calls = { decoded: 0, resizedTo: null, encoded: 0 };
  const make = (w, h) => ({
    isEmpty: () => false,
    getSize: () => ({ width: w, height: h }),
    resize: ({ width: nw, height: nh }) => { calls.resizedTo = { width: nw, height: nh }; return make(nw, nh); },
    toJPEG: () => { calls.encoded += 1; return Buffer.from('jpeg-out'); },
  });
  return { calls, api: { createFromBuffer: () => { calls.decoded += 1; return make(width, height); } } };
}

test('readJpegSize reads dimensions from the header', () => {
  assert.deepEqual(readJpegSize(fakeJpeg(1200, 800)), { width: 1200, height: 800 });
  assert.equal(readJpegSize(Buffer.from('not a jpeg')), null);
});

test('a small JPEG within limits passes through without decode or re-encode', () => {
  const fake = fakeNativeImage(1, 1);
  const jpeg = fakeJpeg(1600, 900, 1000);
  const out = prepareAiImagePayload(toDataUrl(jpeg), { nativeImage: fake.api });
  assert.equal(out.base64, jpeg.toString('base64'));
  assert.equal(out.resized, false);
  assert.equal(fake.calls.decoded, 0);
  assert.equal(fake.calls.encoded, 0);
});

test('a JPEG over the edge or byte limit is downscaled so the long edge is at most 1600', () => {
  const wide = fakeNativeImage(3200, 1800);
  const out = prepareAiImagePayload(toDataUrl(fakeJpeg(3200, 1800)), { nativeImage: wide.api });
  assert.deepEqual(wide.calls.resizedTo, { width: 1600, height: 900 });
  assert.equal(out.resized, true);
  assert.equal(out.mimeType, 'image/jpeg');

  const tall = fakeNativeImage(1000, 4000);
  prepareAiImagePayload(toDataUrl(fakeJpeg(1000, 4000)), { nativeImage: tall.api });
  assert.deepEqual(tall.calls.resizedTo, { width: 400, height: 1600 });

  const heavy = fakeNativeImage(1000, 800);
  prepareAiImagePayload(toDataUrl(fakeJpeg(1000, 800, 5000)), { nativeImage: heavy.api, maxBytes: 1000 });
  assert.equal(heavy.calls.decoded, 1);
  assert.equal(heavy.calls.encoded > 0, true);
});

test('a PNG is always decoded and re-encoded as JPEG', () => {
  const png = fakeNativeImage(800, 600);
  const out = prepareAiImagePayload(toDataUrl(Buffer.from('\x89PNG fake'), 'image/png'), { nativeImage: png.api });
  assert.equal(png.calls.decoded, 1);
  assert.equal(out.base64, Buffer.from('jpeg-out').toString('base64'));
});

// ---- flow_voice resilience ------------------------------------------------------------------------------------------

class FakeVoiceSocket extends EventTarget {
  static last = null;
  readyState = 1;
  sent = [];
  constructor() {
    super();
    FakeVoiceSocket.last = this;
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: '{"type":"ready"}' })));
  }
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  emit(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
}

const voiceOptions = (over = {}) => ({
  gatewayUrl: GATEWAY, installationId: 'inst', accessToken: 'active', operation: 'flow_voice', tools: ['flow_delegate'],
  fetchImpl: async (_, init) => (init.method === 'DELETE' ? jsonResponse({}) : jsonResponse({ session_id: 'voice-1', ticket: 'opaque' }, 201)),
  WebSocketImpl: FakeVoiceSocket,
  ...over,
});

test('a flow_voice session that is denied reports the real code and opens no socket', async () => {
  FakeVoiceSocket.last = null;
  await assert.rejects(
    createFlowLiveSession(voiceOptions({ fetchImpl: async () => jsonResponse({ error: 'denied', code: 'CAPABILITY_DENIED' }, 403) })),
    (err) => err.code === 'CAPABILITY_DENIED',
  );
  assert.equal(FakeVoiceSocket.last, null);
});

test('flow_voice sends one tool result per call and refuses to send into a closed session', async () => {
  const session = await createFlowLiveSession(voiceOptions());
  const ws = FakeVoiceSocket.last;
  session.sendToolResult('c1', 'flow_delegate', { outcome: 'done' });
  assert.equal(ws.sent.filter((f) => typeof f === 'string' && f.includes('tool_result')).length, 1);
  ws.close();
  assert.throws(() => session.sendToolResult('c2', 'flow_delegate', { outcome: 'done' }), (err) => err.code === 'LIVE_NOT_OPEN');
  assert.throws(() => session.sendAudio(new Uint8Array(4)), (err) => err.code === 'LIVE_NOT_OPEN');
});

test('a dropped flow_voice socket reports the close once and the reservation is released by cancel', async () => {
  let releases = 0;
  const closes = [];
  const session = await createFlowLiveSession(voiceOptions({
    onClose: (info) => closes.push(info.code),
    fetchImpl: async (_, init) => {
      if (init.method === 'DELETE') { releases++; return jsonResponse({}); }
      return jsonResponse({ session_id: 'voice-1', ticket: 'opaque' }, 201);
    },
  }));
  const ws = FakeVoiceSocket.last;
  ws.readyState = 3;
  ws.dispatchEvent(Object.assign(new Event('close'), { code: 1006, reason: '' }));
  assert.deepEqual(closes, [1006]);
  await session.cancel();
  await session.cancel();
  assert.equal(releases, 1);
});

test('binary and tool frames that arrive before ready are ignored, not delivered', async () => {
  const audio = [];
  const calls = [];
  const session = await createFlowLiveSession(voiceOptions({
    WebSocketImpl: class extends FakeVoiceSocket {
      constructor() {
        super();
        this.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([1, 2]).buffer }));
        this.dispatchEvent(new MessageEvent('message', { data: '{"type":"tool_call","call_id":"x","name":"flow_delegate","args":{}}' }));
      }
    },
    onAudio: (b) => audio.push(b),
    onToolCall: (f) => calls.push(f),
  }));
  assert.equal(audio.length, 0);
  assert.equal(calls.length, 0);
  FakeVoiceSocket.last.emit('{"type":"tool_call","call_id":"y","name":"flow_delegate","args":{}}');
  assert.equal(calls.length, 1);
  session.close();
});
