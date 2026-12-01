'use strict';

// Maps sign-in failures to short, friendly text. Raw server JSON, tokens and codes are never shown.

const OFFLINE_RE = /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|offline/i;

function friendlyAuthError(err) {
  const code = String(err?.code || '');
  const status = Number(err?.status || 0);
  const message = String(err?.message || '');
  if (code === 'NOT_WHITELISTED') return 'This email is not approved yet.';
  if (code === 'REGISTRATION_DISABLED') return 'Sign-ins are paused by the administrator.';
  if (code === 'RATE_LIMITED' || code === 'QUOTA_EXCEEDED' || status === 429) {
    return 'Too many attempts. Try again in a minute.';
  }
  if (code === 'OTP_INVALID') {
    if (/expired|not_found/i.test(message)) return 'That code has expired. Request a new one.';
    if (/too_many/i.test(message)) return 'Too many wrong codes. Request a new one.';
    return 'That code is not correct. Check it and try again.';
  }
  if (code === 'EMAIL_ERROR') return 'We could not send the code. Try again shortly.';
  if (code === 'ACCOUNT_UNAVAILABLE') return 'This account is unavailable. Contact the administrator.';
  if (code === 'INVALID_REQUEST' || status === 400) return 'Enter a valid email address and a 6-digit code.';
  if (!status && (err?.name === 'TypeError' || OFFLINE_RE.test(`${message} ${err?.cause?.code || ''}`))) {
    return 'You seem to be offline. Check your connection and try again.';
  }
  if (status === 503 || code === 'GATEWAY_UNAVAILABLE' || code === 'UNAVAILABLE') {
    return 'AiMagic is temporarily unavailable. Try again soon.';
  }
  return 'Something went wrong. Please try again.';
}

module.exports = { friendlyAuthError };
