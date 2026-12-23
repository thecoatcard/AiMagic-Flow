'use strict';
// V2 gateway session/refresh responses intentionally contain only email, role
// and plan. The backend's signed Flow installation token additionally binds an
// immutable account_id. We decode that claim solely as a local preference key
// from the main-owned HTTPS-issued or encrypted-restored credential; this is
// NOT signature verification or an authorization decision. All tool dispatch
// still authenticates at the gateway and independently verifies ownership.
function flowConsentKey(session, signedIn, now = Date.now()) {
  if (!signedIn || !session || typeof session.accessToken !== 'string' || session.accessToken.length > 8192 ||
      typeof session.baseUrl !== 'string' || !session.baseUrl || typeof session.installationId !== 'string' || !session.installationId ||
      typeof session.email !== 'string' || !session.email) return '';
  try {
    const parts = session.accessToken.split('.');
    if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return '';
    const header = JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    if (header?.alg !== 'HS256' || payload?.typ !== 'gateway_access_v2' || payload?.aud !== 'gateway' || payload?.product !== 'flow' ||
        payload?.installation_id !== session.installationId || !Number.isSafeInteger(payload.exp) || payload.exp <= now / 1000 || typeof payload.email !== 'string' ||
        payload.email.trim().toLowerCase() !== session.email.trim().toLowerCase() ||
        (session.user?.email && String(session.user.email).trim().toLowerCase() !== session.email.trim().toLowerCase()) ||
        typeof payload.account_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.account_id)) return '';
    return JSON.stringify([session.baseUrl,payload.account_id]);
  } catch { return ''; }
}
function flowConsentUnavailableReason({signedIn,appsEnabled,consentKey,secureStorageAvailable}) {
  if(!signedIn) return 'sign_in_required';
  if(!appsEnabled) return 'apps_disabled';
  if(!consentKey) return 'account_identity_required';
  if(!secureStorageAvailable) return 'secure_storage_unavailable';
  return null;
}
module.exports={flowConsentKey,flowConsentUnavailableReason};
