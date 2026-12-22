const test = require('node:test');
const assert = require('node:assert/strict');
const { requestFlowApi } = require('../gateway-client');

const base = { gatewayUrl: 'https://gw.example.com', accessToken: 'tok' };
const okJson = (data) => async () => ({ ok: true, status: 200, json: async () => data });

test('sends a JSON body with the bearer token', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return okJson({ message: 'hi' })(); };
  const out = await requestFlowApi({ ...base, path: '/referrals/gift', method: 'POST', body: { email: 'a@b.co' }, fetchImpl });
  assert.equal(out.message, 'hi');
  assert.equal(seen.url, 'https://gw.example.com/referrals/gift');
  assert.equal(seen.init.headers.Authorization, 'Bearer tok');
  assert.equal(seen.init.headers['Content-Type'], 'application/json');
  assert.equal(seen.init.body, JSON.stringify({ email: 'a@b.co' }));
});

test('leaves the content type to FormData', async () => {
  let init;
  const form = new FormData();
  form.append('subject', 'abc');
  await requestFlowApi({ ...base, path: '/v1/tickets', method: 'POST', body: form, fetchImpl: async (_u, i) => { init = i; return okJson({})(); } });
  assert.equal(init.headers['Content-Type'], undefined);
  assert.equal(init.body, form);
});

test('retries once after a 401 refresh', async () => {
  const tokens = [];
  const fetchImpl = async (_u, i) => {
    tokens.push(i.headers.Authorization);
    return tokens.length === 1 ? { ok: false, status: 401, json: async () => ({}) } : okJson({ ok: 1 })();
  };
  const out = await requestFlowApi({ ...base, path: '/v1/announcements', fetchImpl, onUnauthorizedRefresh: async () => ({ accessToken: 'new' }) });
  assert.equal(out.ok, 1);
  assert.deepEqual(tokens, ['Bearer tok', 'Bearer new']);
});

test('rejects a path that is not absolute', async () => {
  await assert.rejects(() => requestFlowApi({ ...base, path: 'v1/x', fetchImpl: okJson({}) }), /Invalid request path/);
});

test('preserves the broker session code without retrying the 503', async () => {
  for (const code of ['COMPOSIO_SESSION_PENDING', 'COMPOSIO_SESSION_UNCONFIRMED']) {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response(JSON.stringify({ code, error: 'Fixture error' }), { status: 503 });
    };
    await assert.rejects(() => requestFlowApi({ ...base, path: '/v1/composio/toolkits', fetchImpl }), { status: 503, code });
    assert.equal(calls, 1);
  }
});
