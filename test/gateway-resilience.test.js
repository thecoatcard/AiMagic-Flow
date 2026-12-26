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

const liveTicket=id=>({session_id:id,installation_id:'inst',ticket:'opaque',ticket_expires_at:new Date(Date.now()+60000).toISOString(),connect_path:'/v1/ai/live/connect',subprotocol:'aimagic-live.v1'});
const liveReady=id=>JSON.stringify({type:'ready',session_id:id,expires_at:new Date(Date.now()+60000).toISOString(),auth_expires_at:new Date(Date.now()+60000).toISOString()});
test('a stalled error body cannot block retry, and a late cancellation error is handled', async () => {
  const pending = Promise.withResolvers();
  let calls = 0;
  const response = await fetchWithRetry(async () => ++calls === 1
    ? { status: 503, body: { cancel: () => pending.promise } }
    : { status: 200 }, GATEWAY, {}, FAST);
  pending.reject(new Error('late cancellation'));
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test('shared retry rejects stale owner context and forbids redirects for both guard aliases', async () => {
  for (const guard of ['isCurrent','canDispatch']) {
    let active = true, calls = 0;
    const opts = {delaysMs:[1,1],[guard]:()=>active};
    await assert.rejects(fetchWithRetry(async (_url,init) => {
      calls++;
      assert.equal(init.redirect,'error');
      active=false;
      return new Response('private',{status:503});
    }, GATEWAY, {}, opts), err=>err.name==='AbortError');
    assert.equal(calls,1);
    await assert.rejects(fetchWithRetry(async ()=>{calls++;return new Response('ok');},GATEWAY,{},opts),err=>err.name==='AbortError');
    assert.equal(calls,1);
  }
});

test('gateway timings distinguish first text from completion without logging payloads', async t => {
  const previous = process.env.FLOW_GATEWAY_TIMING;
  process.env.FLOW_GATEWAY_TIMING = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.FLOW_GATEWAY_TIMING;
    else process.env.FLOW_GATEWAY_TIMING = previous;
  });
  const logs = t.mock.method(console, 'info', () => {});
  const stream = ['started', 'delta', 'delta', 'completed'].map(event =>
    'event: ' + event + '\ndata: ' + JSON.stringify({ request_id: 'req-1', text: 'private' }) + '\n\n').join('');
  await streamFlowChat({ gatewayUrl: GATEWAY, accessToken: 'secret', text: 'private',
    fetchImpl: async () => new Response(stream) });
  const rows = logs.mock.calls.map(call => call.arguments[1]);
  assert.deepEqual(rows.map(row => row.stage), ['firstText', 'streamComplete']);
  assert.ok(rows.every(row => row.requestId === 'req-1' && row.elapsedMs >= 0));
  assert.doesNotMatch(JSON.stringify(rows), /secret|private/);
});

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

test('generateFlow does not retry ambiguous 502 or allocate again', async () => {
  const keys = [];
  const statuses = [502, 504, 200];
  const origSetTimeout = global.setTimeout;
  // Keep the real backoff out of the test run time.
  global.setTimeout = (fn, ms, ...rest) => origSetTimeout(fn, ms >= 400 && ms <= 1500 ? 1 : ms, ...rest);
  try {
    await assert.rejects(generateFlow({
      gatewayUrl: GATEWAY,
      accessToken: 'tok',
      operation: 'flow_cleanup',
      text: 'hi',
      fetchImpl: async (_url, init) => {
        keys.push(init.headers['Idempotency-Key']);
        const status = statuses[keys.length - 1];
        return status === 200 ? jsonResponse({ text: 'ok' }) : new Response('<html>Bad</html>', { status });
      },
    }),err=>err.status===502);
  } finally {
    global.setTimeout = origSetTimeout;
  }
  assert.equal(keys.length,1);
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

test('a stream error with a JSON body keeps typed code but not raw provider text', async () => {
  await assert.rejects(
    streamFlowChat({
      gatewayUrl: GATEWAY,
      accessToken: 'tok',
      text: 'hi',
      fetchImpl: async () => jsonResponse({ error: 'Quota gone', code: 'QUOTA_EXCEEDED' }, 429),
    }),
    (err) => err.code === 'QUOTA_EXCEEDED' && err.message==='AiMagic request limit reached.',
  );
});

test('the Live session POST has an abort signal but does not replay a potentially allocated network failure', async () => {
  let calls = 0;
  const signals = [];
  const keys = [];
  await assert.rejects(createFlowLiveSession({
    gatewayUrl: GATEWAY,
    accessToken: 'tok',
    installationId: 'inst',
    WebSocketImpl: function FakeWs() {},
    fetchImpl: async (_url, init) => {
      calls++;
      signals.push(init.signal);
      keys.push(init.headers['Idempotency-Key']);
      throw new TypeError('fetch failed');
    },
  }), {code:'OUTCOME_UNKNOWN'});
  assert.equal(calls, 1);
  assert.ok(signals[0] instanceof AbortSignal);
  assert.ok(keys[0]);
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
      if (calls.length === 1) return jsonResponse({code:'UNAUTHORIZED',error:'token_expired'},401);
      if (init.method === 'DELETE') return jsonResponse({});
      return jsonResponse(liveTicket('reserved'), 201);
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
        return jsonResponse(liveTicket('reserved'), 201);
      },
      WebSocketImpl: class extends EventTarget {
        constructor() {
          super();
          if (cancelAfterReady) queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data:liveReady('reserved') })));
        }
        close() { closes++; this.dispatchEvent(new Event('close')); }
      },
    });
    if (cancelAfterReady) {
      const session = await pending;
      controller.abort();
      await session.cancel();
    } else {
      await assert.rejects(pending, {code:'OUTCOME_UNKNOWN'});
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
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data:liveReady('voice-1') })));
  }
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  emit(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
}

const voiceOptions = (over = {}) => ({
  gatewayUrl: GATEWAY, installationId: 'inst', accessToken: 'active', operation: 'flow_voice', tools: ['flow_delegate'],
  fetchImpl: async (_, init) => (init.method === 'DELETE' ? jsonResponse({}) : jsonResponse(liveTicket('voice-1'), 201)),
  WebSocketImpl: FakeVoiceSocket,
  ...over,
});

function serviceStarting(retryAfter='5',extra={}) {
  return new Response(JSON.stringify({code:'SERVICE_STARTING',error:'Service is starting. Retry shortly.',...extra}),
    {status:503,headers:{'content-type':'application/json','retry-after':retryAfter}});
}

test('Live Voice recovers the observed ~10s deploy bootstrap using two 5s waits with the same reservation key', {timeout:15000},async()=>{
  const posts=[], waiting=[];let deletes=0;
  const started=performance.now();
  const session=await createFlowLiveSession(voiceOptions({
    onStartupWaiting:info=>waiting.push(info),
    fetchImpl:async (_url,init)=>{
      if(init.method==='DELETE'){deletes++;return jsonResponse({});}
      posts.push({key:init.headers['Idempotency-Key'],at:performance.now()});
      return posts.length<=2?serviceStarting():jsonResponse(liveTicket('voice-1'),201);
    }
  }));
  assert.equal(posts.length,3);
  assert.equal(new Set(posts.map(p=>p.key)).size,1);
  assert.deepEqual(waiting.map(e=>e.delayMs),[5000,5000]);
  assert.ok(posts[2].at-started>=9900);
  assert.equal(session.sessionId,'voice-1');
  await session.cancel();assert.equal(deletes,1);
});

test('Live startup retries only the exact readiness receipt and never retries ambiguous POST failure',async()=>{
  for(const fail of [
    ()=>new Response('cold proxy',{status:503}),()=>jsonResponse({code:'GATEWAY_UNAVAILABLE',error:'busy'},503),
    ()=>serviceStarting('0',{session_id:'possibly-reserved'}),()=>serviceStarting('0',{request_id:'allocated'}),
    ()=>jsonResponse({code:'SERVICE_STARTING'},503),()=>{throw new Error('connection reset after send')}
  ]){
    let posts=0, sockets=0,waits=0;
    await assert.rejects(createFlowLiveSession(voiceOptions({
      fetchImpl:async()=>{posts++;return fail();},
      WebSocketImpl:class{constructor(){sockets++;}},
      onStartupWaiting:()=>{waits++},
    })));
    assert.equal(posts,1);assert.equal(sockets,0);assert.equal(waits,0);
  }
});

test('Live startup enforces attempt and Retry-After time budgets even if server says wait zero or longer than budget',async()=>{
  for(const [header,expected] of [['0',4],['60',1]]){
    let posts=0;
    await assert.rejects(createFlowLiveSession(voiceOptions({fetchImpl:async()=>{posts++;return serviceStarting(header);}})),
      err=>err.code==='SERVICE_STARTING');
    assert.equal(posts,expected);
  }
});

test('cancel during confirmed readiness wait never creates a session or opens a socket',async()=>{
  const controller=new AbortController();let posts=0,sockets=0;
  await assert.rejects(createFlowLiveSession(voiceOptions({signal:controller.signal,
    onStartupWaiting:()=>controller.abort(),fetchImpl:async()=>{posts++;return serviceStarting();},
    WebSocketImpl:class{constructor(){sockets++;}}
  })),{name:'AbortError'});
  assert.equal(posts,1);assert.equal(sockets,0);
});

test('after readiness success a malformed allocation is released once, never posted again',async()=>{
  let posts=0,deletes=0;
  await assert.rejects(createFlowLiveSession(voiceOptions({fetchImpl:async(_url,init)=>{
    if(init.method==='DELETE'){deletes++;return jsonResponse({});}
    posts++;return posts===1?serviceStarting('0'):jsonResponse({session_id:'reserved',installation_id:'inst'},201);
  }})),{code:'OUTCOME_UNKNOWN'});
  assert.equal(posts,2);assert.equal(deletes,1);
});

test('readiness wait keeps the refreshed bearer and cancellation during refresh sends no second POST',async()=>{
  const posts=[];
  const session=await createFlowLiveSession(voiceOptions({
    accessToken:'old', onUnauthorizedRefresh:async()=> 'new',
    fetchImpl:async(_url,init)=>{
      if(init.method==='DELETE')return jsonResponse({});
      posts.push([init.headers.Authorization,init.headers['Idempotency-Key']]);
      return posts.length===1?jsonResponse({code:'UNAUTHORIZED',error:'token_expired'},401):posts.length===2?serviceStarting('0'):jsonResponse(liveTicket('voice-1'),201);
    }
  }));
  assert.deepEqual(posts.map(p=>p[0]),['Bearer old','Bearer new','Bearer new']);
  assert.equal(new Set(posts.map(p=>p[1])).size,1);await session.cancel();
  const c=new AbortController();let requests=0;
  await assert.rejects(createFlowLiveSession(voiceOptions({signal:c.signal,
    onUnauthorizedRefresh:async()=>{c.abort();return 'new';},fetchImpl:async()=>{requests++;return jsonResponse({code:'UNAUTHORIZED',error:'token_expired'},401);}
  })),{name:'AbortError'});
  assert.equal(requests,1);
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
      return jsonResponse(liveTicket('voice-1'), 201);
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
