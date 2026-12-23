'use strict';

// Quick Ask is a local entry point into the same main-process chat/tool pipeline. The
// widget never receives credentials, tool declarations, execution or approval IPC.
const { randomUUID } = require('node:crypto');
const MAX_WAIT_MS = 7 * 60_000;
const LIMIT = 8000;
const MAX_ANSWER_CHARS = 128_000;
const ANSWER_LIMIT_NOTICE = '\n\n[Answer exceeded the Quick Ask size limit. Some content is not shown.]';
function limitAnswer(value) {
  if (typeof value !== 'string') return '';
  if (value.length <= MAX_ANSWER_CHARS) return value;
  const cut = value.slice(0, MAX_ANSWER_CHARS - ANSWER_LIMIT_NOTICE.length).replace(/[\uD800-\uDBFF]$/, '');
  return cut + ANSWER_LIMIT_NOTICE;
}
const clean = (value) => typeof value === 'string' ? value.trim().slice(0, LIMIT) : '';
const generic = 'Quick Ask was stopped. Check the app if an action was already in progress.';

function createQuickAsk({ available, getGeneration, runChat, publish = () => {}, showReview = () => {},
  getPending = () => [], timeoutMs = MAX_WAIT_MS, makeId = randomUUID } = {}) {
  let active = null;
  const current = (entry) => active === entry && getGeneration() === entry.generation && !entry.controller.signal.aborted;
  const post = (event) => { try { publish(event); } catch {} };
  function cancel(id) {
    if (!active || active.id !== id || active.controller.signal.aborted) return false;
    const entry = active;
    entry.controller.abort();
    // Reviews must disappear as soon as their scoped request is cancelled, even
    // if the network still needs time to report the final outcome.
    post({ type: 'finished', id: entry.id });
    return true;
  }
  function cancelAll() { if (active) cancel(active.id); }
  function getState() {
    if (!active || !current(active)) return null;
    return { id: active.id, status: active.status, pending: getPending().filter(p => p.chatId === active.id) };
  }
  function approval(event) {
    if (!active || active.id !== event?.chatId) return false;
    // Consume stale events rather than allowing them into an unrelated chat.
    if (!current(active)) return true;
    if (event.type === 'completed') active.outcomes.set(String(event.callId || ''), event.status);
    if (event.type === 'request') {
      active.status = 'Waiting for your approval';
      active.onActivity?.('Waiting for your approval');
      // This is the only background operation that foregrounds the trusted UI.
      showReview();
      post({ type: 'state', id: active.id, status: active.status });
    }
    if (event.type === 'resolved') {
      if (event.decision !== 'approved') active.outcomes.set(String(event.callId || ''), 'not_run');
      active.status = [...active.tools.values()].at(-1) || [...active.skillLabels].at(-1) || 'Working on Quick Ask';
      active.onActivity?.(active.status);
      post({ type: 'state', id: active.id, status: active.status });
    }
    post({ type: 'approval', id: active.id, event });
    return true;
  }
  async function run(question, { signal, onActivity } = {}) {
    const prompt = typeof question === 'string' ? question.trim() : '';
    if (!prompt || signal?.aborted) return null;
    if (!available()) return 'Connected tools are unavailable. Sign in or turn on the relevant tool in Flow.';
    if (active) return 'Another Quick Ask is working. Stop it in Flow or wait for the answer.';
    const controller = new AbortController();
    const entry = { id: 'quick-ask-' + makeId(), generation: getGeneration(), controller, onActivity,
      status: 'Working on Quick Ask', skillLabels: new Set(), answer: '', error: '', done: false, outcomes: new Map(), tools: new Map(), toolIds: new Set() };
    active = entry;
    const cancelSource = () => cancel(entry.id);
    signal?.addEventListener('abort', cancelSource, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(cancelSource, timeoutMs);
    timer.unref?.();
    const emit = (channel, value) => {
      if (!current(entry)) return;
      if (channel === 'chat:tool-activity') {
        // Main emits fixed, argument-free tool labels. Only the pill displays them;
        // the expanded window is reserved for a pending approval, answer or error.
        if (!value || typeof value.id !== 'string' || !value.id || value.id.length > 256 || entry.toolIds.size >= 100 && !entry.toolIds.has(value.id)) return;
        const label = typeof value.label === 'string' ? value.label.trim().slice(0,80) : '';
        if(value.kind==='skill'){
          if(value.phase!=='finish'||value.status!=='done'||!label.startsWith('Skill selected: ')||entry.toolIds.has(value.id))return;
          entry.toolIds.add(value.id);entry.skillLabels.add(label);
          if(entry.status!=='Waiting for your approval'&&!entry.tools.size){entry.status=label;onActivity?.(label);}
          return;
        }
        if (value.phase === 'start' && label && !entry.toolIds.has(value.id)) {
          entry.toolIds.add(value.id); entry.tools.set(value.id,label);
        } else if (value.phase === 'finish' && entry.tools.has(value.id)) entry.tools.delete(value.id);
        else if (value.phase === 'finish' && label && !entry.toolIds.has(value.id) && value.status === 'done') {
          // Provider-native evidence may arrive after the tool has finished.
          entry.toolIds.add(value.id);
          if (entry.status !== 'Waiting for your approval' && !entry.tools.size) {
            entry.status = label; onActivity?.(label);
          }
          return;
        } else return;
        if (entry.status !== 'Waiting for your approval') {
          entry.status = [...entry.tools.values()].at(-1) || [...entry.skillLabels].at(-1) || 'Working on Quick Ask';
          onActivity?.(entry.status);
        }
      } else if (channel === 'chat:activity' && value?.admissionWait===true && entry.status!=='Waiting for your approval') {
        entry.status = value.message==='Waiting for available AI capacity' ? value.message : [...entry.tools.values()].at(-1) || [...entry.skillLabels].at(-1) || 'Working on Quick Ask';
        onActivity?.(entry.status);
      } else if (channel === 'chat:done') {
        entry.done = true;
        entry.answer = limitAnswer(typeof value === 'string' ? value.trim() : '');
      } else if (channel === 'chat:error') {
        entry.error = clean(value) || 'Quick Ask could not finish.';
      }
    };
    try {
      if (!current(entry)) return null;
      onActivity?.('Working on Quick Ask');
      post({ type: 'state', id: entry.id, status: entry.status });
      // The caller invokes the ordinary chat pipeline, not a duplicate executor.
      await runChat({ prompt, systemInstruction: 'Answer this spoken Quick Ask with useful substance. Keep simple answers short; for app or research requests, explain the key findings, priorities and next steps from retrieved evidence. Use the enabled tools only for the user’s request. Never claim an action succeeded until its result confirms success. If declined or cancelled, say it did not run. Do not repeat an action when its result is uncertain.' },
        { id: entry.id, controller, emit });
      if (getGeneration() !== entry.generation || signal?.aborted) return null;
      if (controller.signal.aborted) return generic;
      const outcomes = [...entry.outcomes.values()];
      if (outcomes.includes('unknown')) return 'An app action’s outcome could not be confirmed. Check the destination before retrying.';
      if (outcomes.includes('not_run')) return 'A reviewed action was not run. Other actions may have completed; check before retrying.';
      if (outcomes.some(value => ['failed', 'error'].includes(value))) return 'An app action failed. Check the destination before retrying.';
      return entry.error || (entry.done && entry.answer) || 'Quick Ask could not confirm an answer. Check the app before retrying an action.';
    } catch {
      if (getGeneration() !== entry.generation || signal?.aborted) return null;
      return controller.signal.aborted ? generic : 'Quick Ask could not finish. Check the app before retrying an action.';
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancelSource);
      if (active === entry) {
        active = null;
        post({ type: 'finished', id: entry.id });
      }
    }
  }
  return { run, cancel, cancelAll, getState, approval, owns: id => !!active && active.id === id };
}

module.exports = { createQuickAsk, MAX_WAIT_MS, limitAnswer, MAX_ANSWER_CHARS };
