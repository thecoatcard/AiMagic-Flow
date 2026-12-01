'use strict';

// Pure startup and gating rules for the sign-in screen. No Electron, no network, no logging of tokens.

function decodeJwtExpMs(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const exp = Number(JSON.parse(json).exp);
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
  } catch {
    return null;
  }
}

// An opaque token with no readable expiry is treated as usable. The server decides on first use.
function isAccessTokenFresh(token, nowMs = Date.now(), skewMs = 60_000) {
  if (!token) return false;
  const exp = decodeJwtExpMs(token);
  return exp === null ? true : exp - skewMs > nowMs;
}

// Decides the first screen. `refresh` renews the session and `hasSession` tells if one is still held after that.
async function resolveStartupAuth({ session, refresh, hasSession, now = Date.now }) {
  const accessToken = session?.accessToken || '';
  const refreshToken = session?.refreshToken || '';
  const canRefresh = !!(refreshToken && session?.installationId);
  if (!accessToken && !refreshToken) return { screen: 'login', reason: 'no-session' };
  if (isAccessTokenFresh(accessToken, now())) {
    return { screen: 'app', reason: 'valid', backgroundRefresh: canRefresh };
  }
  if (!canRefresh) return { screen: 'login', reason: 'expired' };
  await refresh();
  return hasSession()
    ? { screen: 'app', reason: 'refreshed', backgroundRefresh: false }
    : { screen: 'login', reason: 'refresh-rejected' };
}

// AI features run only with a stored session that startup has already accepted.
function isAiAllowed({ restoring, baseUrl, accessToken }) {
  return !restoring && !!baseUrl && !!accessToken;
}

function sessionPhase({ restoring, authenticated }) {
  if (restoring) return 'restoring';
  return authenticated ? 'authenticated' : 'signed-out';
}

module.exports = { decodeJwtExpMs, isAccessTokenFresh, resolveStartupAuth, isAiAllowed, sessionPhase };
