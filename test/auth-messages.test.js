const test = require('node:test');
const assert = require('node:assert/strict');
const { friendlyAuthError } = require('../auth-messages');

const cases = [
  [{ code: 'NOT_WHITELISTED' }, 'This email is not approved yet.'],
  [{ code: 'REGISTRATION_DISABLED' }, 'Sign-ins are paused by the administrator.'],
  [{ code: 'RATE_LIMITED' }, 'Too many attempts. Try again in a minute.'],
  [{ code: 'QUOTA_EXCEEDED' }, 'Too many attempts. Try again in a minute.'],
  [{ status: 429 }, 'Too many attempts. Try again in a minute.'],
  [{ code: 'OTP_INVALID', message: 'otp_expired' }, 'That code has expired. Request a new one.'],
  [{ code: 'OTP_INVALID', message: 'not_found' }, 'That code has expired. Request a new one.'],
  [{ code: 'OTP_INVALID', message: 'too_many_attempts' }, 'Too many wrong codes. Request a new one.'],
  [{ code: 'OTP_INVALID', message: 'mismatch' }, 'That code is not correct. Check it and try again.'],
  [{ code: 'EMAIL_ERROR' }, 'We could not send the code. Try again shortly.'],
  [{ code: 'ACCOUNT_UNAVAILABLE' }, 'This account is unavailable. Contact the administrator.'],
  [{ code: 'INVALID_REQUEST' }, 'Enter a valid email address and a 6-digit code.'],
  [{ status: 400 }, 'Enter a valid email address and a 6-digit code.'],
  [{ status: 503 }, 'AiMagic is temporarily unavailable. Try again soon.'],
  [{ code: 'GATEWAY_UNAVAILABLE' }, 'AiMagic is temporarily unavailable. Try again soon.'],
  [{ code: 'UNAVAILABLE' }, 'AiMagic is temporarily unavailable. Try again soon.'],
  [{ status: 500, message: 'weird' }, 'Something went wrong. Please try again.'],
  [null, 'Something went wrong. Please try again.'],
];

test('friendlyAuthError maps known failures to fixed text', () => {
  for (const [err, expected] of cases) assert.equal(friendlyAuthError(err), expected);
});

test('friendlyAuthError reports offline for network failures', () => {
  const offline = 'You seem to be offline. Check your connection and try again.';
  assert.equal(friendlyAuthError(new TypeError('fetch failed')), offline);
  assert.equal(friendlyAuthError({ message: 'getaddrinfo ENOTFOUND host' }), offline);
  assert.equal(friendlyAuthError({ message: 'x', cause: { code: 'ECONNRESET' } }), offline);
});

test('friendlyAuthError never echoes raw server text, tokens or codes', () => {
  const text = friendlyAuthError({ status: 500, code: 'SECRET_CODE', message: 'Bearer abc.def.ghi <html>' });
  assert.doesNotMatch(text, /Bearer|SECRET_CODE|html/);
});
