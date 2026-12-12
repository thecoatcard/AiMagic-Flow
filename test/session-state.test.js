const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSessionGuard, tokensUnchanged, createAuthedFetch } = require('../startup-auth');

test('session guard: a result from before a logout is stale', () => {
  const guard = createSessionGuard();
  const started = guard.current();
  assert.equal(guard.isCurrent(started), true);
  guard.bump();
  assert.equal(guard.isCurrent(started), false);
  assert.equal(guard.isCurrent(guard.current()), true);
});

test('a delayed 401 reuses a rotated token only within the original login', async () => {
  const guard = createSessionGuard();
  let token = 'old';
  let refreshes = 0;
  const refresh = guard.bindRefresh(() => token, async () => { refreshes++; return token = 'rotated'; });
  const sent = [];
  const authed = createAuthedFetch({
    fetchFn: async (_url, init) => {
      const bearer = new Headers(init.headers).get('Authorization');
      sent.push(bearer);
      return new Response(null, { status: bearer === 'Bearer old' ? 401 : 200 });
    },
    refresh,
  });
  const call = () => authed('https://x.test', { headers: { Authorization: 'Bearer old' } });
  assert.equal((await call()).status, 200);
  assert.equal((await call()).status, 200);
  guard.bump();
  token = 'other-login';
  assert.equal((await call()).status, 401);
  assert.equal(refreshes, 1);
  assert.deepEqual(sent, ['Bearer old', 'Bearer rotated', 'Bearer old', 'Bearer rotated', 'Bearer old']);
});

test('tokensUnchanged: only identical tokens may be cleared by the startup block', () => {
  const start = { accessToken: 'a1', refreshToken: 'r1' };
  assert.equal(tokensUnchanged(start, { accessToken: 'a1', refreshToken: 'r1', email: 'x' }), true);
  assert.equal(tokensUnchanged(start, { accessToken: 'a2', refreshToken: 'r2' }), false);
  assert.equal(tokensUnchanged(start, { accessToken: '', refreshToken: '' }), false);
  assert.equal(tokensUnchanged({}, {}), true);
});

test('authed fetch refreshes once on 401 for plain object, array and Headers input', async () => {
  const variants = [
    { Authorization: 'Bearer old' },
    [['Authorization', 'Bearer old']],
    new Headers({ Authorization: 'Bearer old' }),
  ];
  for (const headers of variants) {
    const seen = [];
    const authed = createAuthedFetch({
      fetchFn: async (_url, init) => {
        seen.push(new Headers(init.headers).get('Authorization'));
        return { status: seen.length === 1 ? 401 : 200 };
      },
      refresh: async () => 'new',
    });
    const res = await authed('https://x.test', { method: 'POST', headers });
    assert.equal(res.status, 200);
    assert.deepEqual(seen, ['Bearer old', 'Bearer new']);
  }
});

test('authed fetch does not refresh without an Authorization header or when refresh fails', async () => {
  let refreshed = 0;
  const refresh = async () => { refreshed += 1; return null; };
  const authed = createAuthedFetch({ fetchFn: async () => ({ status: 401 }), refresh });
  assert.equal((await authed('https://x.test', { headers: { Accept: 'a' } })).status, 401);
  assert.equal(refreshed, 0);
  assert.equal((await authed('https://x.test', { headers: { Authorization: 'Bearer t' } })).status, 401);
  assert.equal(refreshed, 1);
});

test('cancelled dictation never replays the admission after a shared refresh', async () => {
  const controller = new AbortController();
  let calls = 0;
  const authed = createAuthedFetch({
    fetchFn: async () => { calls++; return new Response('', { status: 401 }); },
    refresh: async () => { controller.abort(); return 'new'; },
  });
  await assert.rejects(authed('https://x.test', { headers: { Authorization: 'Bearer old' }, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('main.js: OTP handlers ignore a renderer baseUrl and logout invalidates the session', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.doesNotMatch(main, /payload\??\.baseUrl/);
  assert.doesNotMatch(main, /formatLoginError/);
  const logout = main.slice(main.indexOf("ipcMain.handle('auth:logout'"));
  assert.ok(logout.indexOf('flowEngine?.resetSession()') < logout.indexOf('await Promise.race'));
  assert.ok(logout.indexOf('sessionGuard.bump()') > 0 && logout.indexOf('sessionGuard.bump()') < logout.indexOf('logoutFlowSession'));
});
