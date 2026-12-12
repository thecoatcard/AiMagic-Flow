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

// A counter that changes on every sign-in and sign-out. Async work remembers the number it started with
// and drops its result when the number has moved on, so a slow refresh can never undo a logout.
function createSessionGuard() {
  let generation = 0;
  return {
    current: () => generation,
    bump: () => {
      generation += 1;
      return generation;
    },
    isCurrent: (value) => value === generation,
    // A late 401 may reuse a rotated token, but must never replay the request for another login.
    bindRefresh(getToken, refresh) {
      const owner = generation;
      return async (rejectedToken) => {
        if (owner !== generation) return null;
        const current = getToken();
        if (current && rejectedToken && current !== rejectedToken) return current;
        const rotated = await refresh();
        return owner === generation ? rotated : null;
      };
    },
  };
}

// True only when the stored tokens are still exactly the ones read at startup.
// A fresh sign-in or a rotated token during startup must not be cleared by the startup block.
function tokensUnchanged(atStartup, now) {
  return (atStartup?.accessToken || '') === (now?.accessToken || '')
    && (atStartup?.refreshToken || '') === (now?.refreshToken || '');
}

// fetch wrapper: on a 401 it refreshes once and repeats the call with the new bearer token.
// `init.headers` may be a plain object, an array of pairs, or a Headers instance.
function createAuthedFetch({ fetchFn, refresh }) {
  return async (url, init = {}) => {
    init.signal?.throwIfAborted();
    const response = await fetchFn(url, init);
    const headers = new Headers(init.headers || {});
    if (response.status !== 401 || !headers.get('Authorization')) return response;
    init.signal?.throwIfAborted();
    const token = await refresh(headers.get('Authorization').replace(/^Bearer\s+/i, ''));
    if (!token) return response;
    try { await response.body?.cancel?.(); } catch {}
    init.signal?.throwIfAborted();
    headers.set('Authorization', `Bearer ${token}`);
    return fetchFn(url, { ...init, headers });
  };
}

module.exports = {
  decodeJwtExpMs,
  isAccessTokenFresh,
  resolveStartupAuth,
  isAiAllowed,
  sessionPhase,
  createSessionGuard,
  tokensUnchanged,
  createAuthedFetch,
};
