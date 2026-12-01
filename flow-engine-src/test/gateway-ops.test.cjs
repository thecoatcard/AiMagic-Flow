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
