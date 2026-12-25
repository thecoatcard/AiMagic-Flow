// The engine talks to the gateway with the product "flow" operations, and fails closed without a session.
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../test-support/load.cjs');

const { createGatewayCleanupClient, GatewayError } = load('src/core/gateway.ts');

function config(handler) {
  const calls = [];
  return {
    calls,
    cfg: {
      baseUrl: 'https://api.example.com',
      getAccessToken: () => 'tok',
      newIdempotencyKey: () => 'key-1',
      fetch: async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        return handler();
      },
    },
  };
}

const ok = (body) => new Response(JSON.stringify(body), { status: 200 });

test('flow operations are sent as given and ask enables google_search', async () => {
  const { cfg, calls } = config(() => ok({ text: 'hi', usage: { input_tokens: 2, output_tokens: 3 } }));
  let usage;
  const ask = createGatewayCleanupClient(cfg, { operation: 'flow_ask', onUsage: (u) => (usage = u) });
  assert.equal(await ask.generate('sys', 'q', undefined, { search: true }), 'hi');
  assert.equal(calls[0].body.operation, 'flow_ask');
  assert.deepEqual(calls[0].body.tools, ['google_search']);
  assert.deepEqual(usage, { inputTokens: 2, outputTokens: 3 });
  await createGatewayCleanupClient(cfg, { operation: 'flow_cleanup' }).generate('', 'text');
  assert.equal(calls[1].body.operation, 'flow_cleanup');
  assert.deepEqual(calls[1].body.tools, []);
});

test('an empty token or a 401 or 429 becomes a typed GatewayError, not a generic failure', async () => {
  const none = config(() => ok({}));
  none.cfg.getAccessToken = () => '';
  await assert.rejects(createGatewayCleanupClient(none.cfg).generate('', 'x'), (e) => e.status === 401);
  assert.equal(none.calls.length, 0);
  for (const [status, code] of [[401, 'UNAUTHORIZED'], [429, 'RATE_LIMITED']]) {
    const { cfg } = config(() => new Response(JSON.stringify({ code, error: 'nope' }), { status }));
    await assert.rejects(
      createGatewayCleanupClient(cfg, { operation: 'flow_command' }).generate('', 'x'),
      (e) => e instanceof GatewayError && e.status === status && e.code === code,
    );
  }
});

test('state-only responses never become a successful cleanup', async () => {
  const { cfg } = config(() => ok({ request_id: 'request', state: 'SUCCEEDED' }));
  await assert.rejects(createGatewayCleanupClient(cfg).generate('', 'x'),
    (error) => error.code === 'RESULT_NOT_REPLAYABLE' && error.requestId === 'request');
});

test('failed socket construction releases the issued live session once', async () => {
  const { createGatewayLiveConnect } = load('src/core/gateway.ts');
  const calls = [];
  const connect = createGatewayLiveConnect({
    baseUrl: 'https://api.example.com', installationId: 'installation', getAccessToken: () => 'tok',
    createWebSocket: () => { throw new Error('socket failed'); },
    fetch: async (url, init) => {
      calls.push([url, init.method, init.headers.Authorization]);
      return ok({session_id:'sess',ticket:'ticket',installation_id:'installation',connect_path:'/v1/ai/live/connect',subprotocol:'aimagic-live.v1',ticket_expires_at:new Date(Date.now()+60000).toISOString()});
    },
  });
  await assert.rejects(connect({}), /socket failed/);
  assert.deepEqual(calls.at(-1), ['https://api.example.com/v1/ai/live/sessions/sess', 'DELETE', 'Bearer tok']);
  assert.equal(calls.length, 2);
});

test('backend neural TTS uses the owner-selected model alias, returns WAV and never retries a provider error', async () => {
  const {createGatewaySpeaker}=load('src/core/gateway.ts');
  const wave=Buffer.alloc(46);wave.write('RIFF');wave.writeUInt32LE(38,4);wave.write('WAVE',8);
  const {cfg,calls}=config(()=>ok({mime_type:'audio/wav',audio:wave.toString('base64')}));
  const speaker=createGatewaySpeaker(cfg,{operation:'flow_speak'});
  assert.deepEqual(await speaker.synthesize('Read me'),wave);
  assert.equal(calls[0].url,'https://api.example.com/v1/ai/speak');
  assert.deepEqual(calls[0].body,{operation:'flow_speak',model:'tts_default',input:{text:'Read me'}});
  const failed=config(()=>new Response(JSON.stringify({code:'PROVIDER_FAILED'}),{status:503}));
  await assert.rejects(createGatewaySpeaker(failed.cfg,{operation:'flow_speak'}).synthesize('Read me'));
  assert.equal(failed.calls.length,1);
  const invalid=config(()=>ok({mime_type:'audio/wav',audio:'YQ=='}));
  await assert.rejects(createGatewaySpeaker(invalid.cfg).synthesize('Read me'),error=>error.code==='INVALID_RESPONSE');
});