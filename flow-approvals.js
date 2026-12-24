'use strict';

// Approvals (contract section 4). Pure and injectable: no Electron, no network, no logging.
// A request waits for one explicit user decision. Only the main-window IPC handler may call resolveFromUser.
// The model never gets a reference to this object, only to the `request` function through injection.

const crypto = require('node:crypto');
const { preApprovalKind } = require('./flow-auto-approval');

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DECISIONS = Object.freeze(['approved', 'declined', 'expired', 'cancelled']);

function canonical(value) {
  return JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
    : v));
}

const hashArgs = (args) => crypto.createHash('sha256').update(canonical(args ?? null)).digest('hex');

function createApprovals({
  send = () => {},
  now = Date.now,
  ttlMs = DEFAULT_TTL_MS,
  getAccount = null,
  canAutoApprove = null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const pending = new Map();
  const declinedActions = new Set();
  const emit = (event) => { try { send(event); } catch {} };

  function finish(entry, decision, extra = {}) {
    if (!pending.delete(entry.id)) return false;
    if (decision === 'declined') {
      declinedActions.add(entry.actionKey);
      if (declinedActions.size > 512) declinedActions.delete(declinedActions.values().next().value);
    }
    if (entry.timer) clearTimer(entry.timer);
    if (entry.signal && entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
    emit({ type: 'resolved', id: entry.id, chatId: entry.chatId, callId: entry.callId, decision, kind: entry.kind, operation: entry.operation });
    entry.resolve({ decision, id: entry.id, ...extra });
    return true;
  }

  function request({
    chatId, callId, kind, title, app, account, accountLabel, operation, details, exactArgs, version, canTrust = false, verifiedRead = false, verifiedWrite = false, verifiedSchema = false, verifiedConnection = false, verifiedReadConnection = false, withinUserRequest = false, forceManual = false, signal,
  } = {}) {
    if (kind !== 'composio' && kind !== 'control') throw new Error('Invalid approval kind.');
    const id = crypto.randomUUID();
    const argsHash = hashArgs(exactArgs);
    const bindingKey = [String(chatId), String(callId)].join('|');
    const actionKey = JSON.stringify([String(chatId), String(account ?? ''), String(operation ?? ''), argsHash]);
    let hadPending = false;

    // Changed arguments (or operation, version, account) for the same call need a fresh request.
    for (const old of [...pending.values()]) {
      if (old.actionKey === actionKey) hadPending = true;
      if (old.bindingKey !== bindingKey) continue;
      hadPending = true;
      if (old.argsHash !== argsHash || old.operation !== String(operation ?? '') || old.version !== (version ?? null) || old.account !== String(account ?? '')) {
        finish(old, 'cancelled');
      }
    }

    // Auto-consent applies only to new, still-current actions. Never convert an
    // existing card or a previously declined action into an automatic approval.
    if (signal?.aborted || (getAccount && String(getAccount() ?? '') !== String(account ?? ''))) {
      return Promise.resolve({ decision: 'cancelled', id });
    }
    // The central policy is a mandatory guard even if a caller supplies a
    // broader/stale consent callback. Old per-tool trust cannot bypass it.
    const requestProof = { chatId, callId, kind, account, operation, details, exactArgs, version,
      verifiedRead, verifiedWrite, verifiedSchema, verifiedConnection, verifiedReadConnection, withinUserRequest, forceManual, signal };
    const automaticKind = preApprovalKind(requestProof);
    let auto = false;
    if (automaticKind && !hadPending && !declinedActions.has(actionKey)) {
      try { auto = canAutoApprove?.(requestProof) === true; } catch {}
    }
    if (auto) {
      emit({ type: 'auto-approved', id, chatId: String(chatId), callId: String(callId), kind, operation: String(operation), decision: 'approved', automaticKind });
      return Promise.resolve({ decision: 'approved', id, automatic: true, automaticKind });
    }
    // Verified reads use the safety policy, not persistent per-tool trust.
    if (kind === 'composio') canTrust = false;
    return new Promise((resolve) => {
      const entry = {
        id, chatId: String(chatId), callId: String(callId), kind, account: String(account ?? ''),
        operation: String(operation ?? ''), version: version ?? null, argsHash, bindingKey, actionKey,
        canTrust: !!canTrust, expiresAt: now() + ttlMs, resolve, timer: null, signal, onAbort: null,
        view: {
          title: String(title ?? ''), app: String(app ?? ''), account: String(accountLabel ?? account ?? ''),
          operation: String(operation ?? ''), details: details ?? null, canTrust: !!canTrust,
        },
      };
      pending.set(id, entry);
      entry.timer = setTimer(() => { expireDue(); }, ttlMs);
      entry.timer?.unref?.();
      if (signal) {
        if (signal.aborted) { finish(entry, 'cancelled'); return; }
        entry.onAbort = () => finish(entry, 'cancelled');
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      emit({ type: 'request', id, chatId: entry.chatId, callId: entry.callId, kind, expiresAt: entry.expiresAt, ...entry.view });
    });
  }

  // Only the IPC handler for the main window calls this. Returns true only for the first valid resolve.
  // `ctx` is optional extra binding from the caller: when given, chatId must match.
  function resolveFromUser(id, decision, ctx = {}) {
    const entry = pending.get(id);
    if (!entry) return false;
    if (ctx.chatId !== undefined && String(ctx.chatId) !== entry.chatId) return false;
    if (now() >= entry.expiresAt) return finish(entry, 'expired');
    // The signed-in account changed after the card was shown. Nothing may run for the old account.
    if (getAccount && String(getAccount() ?? '') !== entry.account) return finish(entry, 'cancelled');
    if (decision === 'approved') return finish(entry, 'approved', entry.canTrust && ctx.trust === true ? { trust: true } : {});
    return finish(entry, 'declined');
  }

  function expireDue() {
    const t = now();
    for (const entry of [...pending.values()]) if (t >= entry.expiresAt) finish(entry, 'expired');
  }

  // Sign-out, session end, mode switch, Stop. Optionally limited to one chat.
  function cancelAll(reason) {
    if (reason === 'sign-out') declinedActions.clear();
    for (const entry of [...pending.values()]) finish(entry, 'cancelled');
  }

  function cancelChat(chatId) {
    for (const entry of [...pending.values()]) if (entry.chatId === String(chatId)) finish(entry, 'cancelled');
  }

  // Cards currently waiting, for a renderer that reloaded.
  function listPending() {
    expireDue();
    return [...pending.values()].map((e) => ({
      id: e.id, chatId: e.chatId, callId: e.callId, kind: e.kind, expiresAt: e.expiresAt, ...e.view,
    }));
  }

  return { request, resolveFromUser, cancelAll, cancelChat, expireDue, listPending };
}

module.exports = { DEFAULT_TTL_MS, DECISIONS, canonical, hashArgs, createApprovals };
