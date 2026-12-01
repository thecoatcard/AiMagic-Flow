'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveStartupAuth, isAiAllowed, sessionPhase, isAccessTokenFresh } = require('../startup-auth');
const { friendlyAuthError } = require('../auth-messages');

const NOW = Date.UTC(2026, 0, 1);
const jwt = (expSeconds) => `h.${Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url')}.s`;
const fresh = jwt(NOW / 1000 + 3600);
const expired = jwt(NOW / 1000 - 3600);

function run(session, refreshOutcome = 'ok') {
  let held = !!(session.accessToken || session.refreshToken);
  const calls = { refresh: 0 };
  return resolveStartupAuth({
    session,
    now: () => NOW,
    refresh: async () => {
      calls.refresh += 1;
      if (refreshOutcome === 'rejected') held = false;
    },
    hasSession: () => held,
  }).then((decision) => ({ decision, calls }));
}

test('valid session goes straight to the app', async () => {
  const { decision, calls } = await run({ accessToken: fresh, refreshToken: 'r', installationId: 'i' });
  assert.equal(decision.screen, 'app');
  assert.equal(decision.reason, 'valid');
  assert.equal(decision.backgroundRefresh, true);
  assert.equal(calls.refresh, 0);
});

test('expired access token is refreshed before the app opens', async () => {
  const { decision, calls } = await run({ accessToken: expired, refreshToken: 'r', installationId: 'i' });
  assert.equal(calls.refresh, 1);
  assert.equal(decision.screen, 'app');
  assert.equal(decision.reason, 'refreshed');
});

test('rejected refresh shows the login screen', async () => {
  const { decision } = await run({ accessToken: expired, refreshToken: 'r', installationId: 'i' }, 'rejected');
  assert.deepEqual([decision.screen, decision.reason], ['login', 'refresh-rejected']);
});

test('no stored session shows the login screen', async () => {
  const { decision, calls } = await run({ accessToken: '', refreshToken: '', installationId: '' });
  assert.deepEqual([decision.screen, decision.reason], ['login', 'no-session']);
  assert.equal(calls.refresh, 0);
});

test('expired token without a refresh token shows the login screen', async () => {
  const { decision } = await run({ accessToken: expired, refreshToken: '', installationId: '' });
  assert.equal(decision.screen, 'login');
});

test('only a refresh token still tries to refresh', async () => {
  const { decision, calls } = await run({ accessToken: '', refreshToken: 'r', installationId: 'i' });
  assert.equal(calls.refresh, 1);
  assert.equal(decision.screen, 'app');
});

test('opaque access token is treated as usable', () => {
  assert.equal(isAccessTokenFresh('opaque-token', NOW), true);
  assert.equal(isAccessTokenFresh('', NOW), false);
});

test('AI is blocked before sign-in and while the session is being restored', () => {
  assert.equal(isAiAllowed({ restoring: false, baseUrl: 'https://x', accessToken: '' }), false);
  assert.equal(isAiAllowed({ restoring: true, baseUrl: 'https://x', accessToken: 't' }), false);
  assert.equal(isAiAllowed({ restoring: false, baseUrl: '', accessToken: 't' }), false);
  assert.equal(isAiAllowed({ restoring: false, baseUrl: 'https://x', accessToken: 't' }), true);
});

test('session phase tells the screen what to show', () => {
  assert.equal(sessionPhase({ restoring: true, authenticated: false }), 'restoring');
  assert.equal(sessionPhase({ restoring: false, authenticated: false }), 'signed-out');
  assert.equal(sessionPhase({ restoring: false, authenticated: true }), 'authenticated');
});

test('sign-in errors map to friendly text and never leak raw data', () => {
  const e = (code, status, message = 'raw {"token":"secret"}') => Object.assign(new Error(message), { code, status });
  assert.equal(friendlyAuthError(e('NOT_WHITELISTED', 403)), 'This email is not approved yet.');
  assert.equal(friendlyAuthError(e('REGISTRATION_DISABLED', 503)), 'Sign-ins are paused by the administrator.');
  assert.equal(friendlyAuthError(e('RATE_LIMITED', 429)), 'Too many attempts. Try again in a minute.');
  assert.equal(friendlyAuthError(e('X', 429)), 'Too many attempts. Try again in a minute.');
  assert.match(friendlyAuthError(e('OTP_INVALID', 401, 'invalid_otp')), /not correct/);
  assert.match(friendlyAuthError(e('OTP_INVALID', 401, 'otp_expired_or_not_found')), /expired/);
  assert.match(friendlyAuthError(new TypeError('fetch failed')), /offline/);
  for (const err of [e('GATEWAY_ERROR', 500), e('OTP_INVALID', 401), new TypeError('fetch failed')]) {
    const text = friendlyAuthError(err);
    assert.ok(!/secret|token|\{/.test(text));
  }
});
