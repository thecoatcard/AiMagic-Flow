'use strict';

// Explicit, in-memory consent for verified connected-app actions in one signed-in
// account. Neither model output nor a persisted feature gate can enable this.
const AUTO_APPROVAL_TTL_MS = 30 * 60_000;
const HIGH_IMPACT = /(?:^|_)(?:DELETE|REMOVE|PURGE|DESTROY|ERASE|WIPE|TRASH|ARCHIVE|REVOKE|GRANT|PERMISSION|PERMISSIONS|SHARE|SHARING|INVITE|ROLE|ACCESS|PAY|PAYMENT|PURCHASE|CHECKOUT|TRANSFER|BANK|BILLING|REFUND|PASSWORD|TOKEN|CREDENTIAL|CREDENTIALS|AUTH|AUTHORIZE|CONNECT|DISCONNECT|ACCOUNT|SUBSCRIPTION|SUBSCRIBE|UNSUBSCRIBE|BLOCK|BAN|SUSPEND|DISABLE|ENABLE|ADMIN|PUBLISH|DEPLOY|EXECUTE|COMMAND|SCRIPT|SSH|RUN_CODE|SIGN|SIGNATURE)(?:_|$)/i;
const SECRET_FIELD = /password|passcode|secret|credential|private.?key|api.?key|access.?token|refresh.?token|credit.?card|bank.?account|(?:^|_)ssn(?:_|$)/i;
function hasSensitiveField(value) {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, nested]) => SECRET_FIELD.test(key) || hasSensitiveField(nested));
}
function createAutoApprovalPolicy({ getAccount, isAvailable = () => true, now = Date.now, ttlMs = AUTO_APPROVAL_TTL_MS } = {}) {
  let consent = null;
  const account = () => String(getAccount?.() || '');
  function status() {
    const key = account();
    const available = Boolean(key && isAvailable());
    if (consent && (!available || consent.account !== key || now() >= consent.expiresAt)) consent = null;
    return { available, enabled: !!consent, expiresAt: consent?.expiresAt ?? null };
  }
  function enable(expectedAccount) {
    if (!status().available || !expectedAccount || account() !== String(expectedAccount)) return status();
    consent = { account: account(), expiresAt: now() + ttlMs };
    return status();
  }
  function disable() { consent = null; return status(); }
  function shouldApprove(request) {
    if (!status().enabled || request?.kind !== 'composio' || String(request.account || '') !== consent.account) return false;
    if (request.signal?.aborted || !['read','write'].includes(request.details?.risk)) return false;
    if (typeof request.version !== 'string' || !/^[A-Za-z0-9._:-]{1,80}$/.test(request.version)) return false;
    // Temporary user consent and persistent tool-version trust are distinct.
    if (request.verifiedSchema !== true || (request.details.risk === 'read' && request.verifiedRead !== true)) return false;
    if (typeof request.operation !== 'string' || !/^[A-Z][A-Z0-9_]{1,119}$/.test(request.operation) || request.operation.startsWith('COMPOSIO_') || HIGH_IMPACT.test(request.operation)) return false;
    return !hasSensitiveField(request.exactArgs);
  }
  return { status, enable, disable, shouldApprove };
}
module.exports = { AUTO_APPROVAL_TTL_MS, createAutoApprovalPolicy };
