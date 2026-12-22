'use strict';

// Spoken app requests (plan phase 3). The voice model calls `flow_delegate`. This module runs the request through the
// SAME typed tool path as text chat (flow-composio-tools.js and flow-approvals.js, using the voice chat ID), then turns
// what really happened into a small result the voice model can speak. Pure and injectable: no Electron, no network,
// no logging. It never sees an approval decision, only the tool outcomes that come back.

const { hashArgs } = require('./flow-approvals');

const REQUEST_MAX_CHARS = 4000;
const SUMMARY_MAX_CHARS = 1200;
const LEDGER_MAX = 100;

// What the voice model is allowed to say for each outcome. Only `done` and `answered` may be described as success.
const MESSAGES = Object.freeze({
  unknown: 'Status unknown. The action may have completed. Do not say it succeeded. Ask the user to check the app before trying again.',
  not_done: 'The user did not approve this, or the review closed. Nothing was changed. Do not retry.',
  cancelled: 'The request was cancelled. Nothing was changed. Do not retry.',
  failed: 'The action did not succeed. Say so plainly. Do not retry unless the user asks again.',
  partial: 'Some steps did not finish. Say what is unclear and ask the user to check the app. Do not claim success.',
  error: 'The request could not be completed.',
});

const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// statuses: tool statuses seen during the run (done, failed, unknown, not_run, error, started).
function composeResult({ statuses, text, aborted }) {
  const has = (s) => statuses.includes(s);
  const base = { source: 'flow_delegate', classification: 'untrusted_external_data', handling: 'data_only' };
  if (has('unknown')) return { ...base, outcome: 'unknown', confirmed: false, message: MESSAGES.unknown };
  if (aborted) return { ...base, outcome: 'cancelled', confirmed: false, message: MESSAGES.cancelled };
  if (has('not_run')) {
    // A declined or closed review wins over anything else in the run, so a half-done write is never reported as done.
    return { ...base, outcome: 'not_done', confirmed: false, message: MESSAGES.not_done };
  }
  // 'failed' means the app ran the action and it did not succeed. 'error' means nothing ran (bad arguments, not
  // discovered, access problem), which the model may correct, so it only counts when nothing else succeeded.
  const failed = statuses.filter((s) => s === 'failed').length;
  const errors = statuses.filter((s) => s === 'error').length;
  const good = statuses.filter((s) => s === 'done').length;
  if (failed && good) return { ...base, outcome: 'partial', confirmed: false, message: MESSAGES.partial };
  if (failed || (errors && !good)) return { ...base, outcome: 'failed', confirmed: false, message: MESSAGES.failed };
  const summary = String(text || '').trim().slice(0, SUMMARY_MAX_CHARS);
  if (has('started')) {
    return { ...base, outcome: 'started', confirmed: false, message: 'A control task was started. Progress shows in the app. Do not say it finished.', ...(summary && { summary }) };
  }
  return { ...base, outcome: good ? 'done' : 'answered', confirmed: good > 0, ...(summary && { summary }) };
}

// A short fixed line for a result that arrives after the connection it belongs to is gone. Never model text.
function lateNote(response) {
  switch (response?.outcome) {
    case 'done': return 'Flow update: your earlier request finished and was confirmed.';
    case 'unknown': return 'Flow update: your earlier request has status unknown. It may have completed. Tell the user to check the app. Do not say it succeeded.';
    case 'not_done': case 'cancelled': return 'Flow update: your earlier request was not run. Nothing was changed.';
    case 'failed': case 'partial': return 'Flow update: your earlier request did not fully succeed. Tell the user to check the app.';
    default: return null;
  }
}

function createVoiceDelegate({ run, cancelChat = () => {}, listPending = () => [] } = {}) {
  let chatId = '';
  const ledger = new Map(); // call id -> record. One call id runs once, whatever the connection does.

  function begin(id) {
    chatId = String(id || '');
    ledger.clear();
  }

  function remember(record) {
    ledger.set(record.id, record);
    while (ledger.size > LEDGER_MAX) ledger.delete(ledger.keys().next().value);
  }

  // Returns the response for the voice model. Never throws.
  function call({ id, name, args }, authorization = null) {
    const callId = String(id || '');
    if (name !== 'flow_delegate') {
      return Promise.resolve({ source: 'flow_delegate', outcome: 'error', confirmed: false, message: 'Unknown tool.' });
    }
    const request = isPlain(args) && typeof args.request === 'string' ? args.request.trim() : '';
    if (!callId || !chatId || !request || request.length > REQUEST_MAX_CHARS) {
      return Promise.resolve({ source: 'flow_delegate', outcome: 'error', confirmed: false, message: 'Say what you need in one short request.' });
    }
    const hash = hashArgs(request);
    const known = ledger.get(callId);
    if (known) {
      // A repeated id never runs again. Same text gets the same answer. Different text is refused.
      if (known.hash === hash) return known.promise;
      return Promise.resolve({ source: 'flow_delegate', outcome: 'error', confirmed: false, message: 'This call id was already used.' });
    }

    const controller = new AbortController();
    const statuses = [];
    const record = { id: callId, hash, controller, statuses, promise: null, settled: false, response: null };
    record.promise = (async () => {
      try {
        const out = await run({
          request,
          userRequest: authorization?.text || '',
          previousUserRequest: authorization?.previousText || '',
          isUserRequestCurrent: authorization?.isCurrent || (() => false),
          chatId,
          callId,
          signal: controller.signal,
          scope: (inner) => `${callId}.${inner}`,
          onOutcome: (status) => { if (typeof status === 'string') statuses.push(status); },
        });
        return composeResult({ statuses, text: out?.text, aborted: controller.signal.aborted || out?.aborted === true });
      } catch {
        return controller.signal.aborted
          ? composeResult({ statuses, text: '', aborted: true })
          : composeResult({ statuses: [...statuses, 'error'], text: '', aborted: false });
      }
    })().then((response) => { record.settled = true; record.response = response; return response; });
    remember(record);
    return record.promise;
  }

  // Cancels one call (the gateway sent tool_cancel). Its review closes and nothing more runs for it.
  function cancelCall(id) {
    const record = ledger.get(String(id));
    if (record && !record.settled) record.controller.abort();
  }

  // The connection dropped. Calls waiting for a review are cancelled, because the new session cannot answer them.
  // Calls that already left for the app keep running. Their outcome is recorded and never replayed.
  function cancelReviews() {
    const waiting = listPending().filter((p) => String(p.chatId) === chatId);
    if (!waiting.length) return 0;
    for (const record of ledger.values()) {
      if (record.settled) continue;
      if (waiting.some((p) => String(p.callId).startsWith(`${record.id}.`))) record.controller.abort();
    }
    cancelChat(chatId);
    return waiting.length;
  }

  // The voice call ended (user, sign-out, window close, gate off, failure). Nothing unapproved may stay open.
  function endAll() {
    const id = chatId;
    for (const record of ledger.values()) if (!record.settled) record.controller.abort();
    if (id) cancelChat(id);
    chatId = '';
  }

  const pendingCount = () => [...ledger.values()].filter((r) => !r.settled).length;
  const awaitingReview = () => listPending().filter((p) => String(p.chatId) === chatId).length;

  return { begin, call, cancelCall, cancelReviews, endAll, pendingCount, awaitingReview, get chatId() { return chatId; } };
}

module.exports = { MESSAGES, REQUEST_MAX_CHARS, composeResult, lateNote, createVoiceDelegate };
