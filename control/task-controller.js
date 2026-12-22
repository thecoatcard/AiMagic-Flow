'use strict';

// Shared control task controller (contract section 5). One task at a time, one step at a time:
// observe, propose, validate scope, approval if needed, execute, verify.
// Adapters, the model call and approvals are injected. This file holds the safety rules.

const { EventEmitter } = require('node:events');
const { redactObservation, originOf } = require('./proposer');

const STATES = Object.freeze([
  'idle', 'observing', 'proposing', 'awaiting_approval', 'executing', 'verifying',
  'paused', 'needs_user', 'stopped', 'done', 'failed',
]);
const TERMINAL = new Set(['stopped', 'done', 'failed']);
const RUNNING = new Set(['observing', 'proposing', 'awaiting_approval', 'executing', 'verifying']);
const DEFAULT_LIMITS = Object.freeze({ maxSteps: 40, maxMs: 10 * 60 * 1000, maxFailures: 3 });
// Execute errors that mean the world is not what we approved. These never retry on their own.
const HARD_STOP_ERRORS = new Set(['target_changed', 'lost', 'elevated', 'uncertain', 'detached']);

function createTaskController({
  createAdapter,
  proposeNext,
  requestApproval,
  resolveApproval,
  cancelApprovals,
  getAccount,
  isGateOn,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  limits = {},
} = {}) {
  if (typeof createAdapter !== 'function') throw new TypeError('createAdapter is required');
  if (typeof proposeNext !== 'function') throw new TypeError('proposeNext is required');
  const caps = { ...DEFAULT_LIMITS, ...limits };
  const events = new EventEmitter();

  let epoch = 0;          // bumped by every stop, pause, resume, takeOver, finish and start
  let task = null;
  let taskCounter = 0;

  const isActive = () => !!task && !TERMINAL.has(task.state);

  function emitUpdate(message, action) {
    if (!task) return;
    const payload = {
      taskId: task.id,
      state: task.state,
      target: task.target ? { kind: task.mode, label: task.target.label, targetId: task.target.targetId } : null,
      step: task.step, policy: task.policy,
    };
    if (action) payload.action = action;
    else if (task.lastAction) payload.action = task.lastAction;
    if (message) payload.message = message;
    try { events.emit('update', payload); } catch {}
  }

  function setState(state, message, action) {
    if (!task) return;
    task.state = state;
    if (action) task.lastAction = action;
    emitUpdate(message, action);
  }

  function quietDetach() {
    const adapter = task?.adapter;
    if (!adapter) return;
    task.adapter = null;
    try {
      const r = adapter.detach();
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch {}
  }

  function endTask(state, message) {
    if (!task || TERMINAL.has(task.state)) return;
    epoch += 1;
    task.abort.abort();
    if (task.timer) { clearTimer(task.timer); task.timer = null; }
    task.queue = [];
    quietDetach();
    setState(state, message);
  }

  function interrupt(state, message) {
    // Invalidates the running loop and any late model or approval result. Adapter stays attached.
    epoch += 1;
    task.abort.abort();
    task.abort = new AbortController();
    setState(state, message);
  }

  const summarize = (action, control) => ({
    kind: action.kind,
    ...(action.targetRef ? { targetRef: action.targetRef } : {}),
    ...(control?.name ? { label: String(control.name).slice(0, 80) } : {}),
  });

  const targetKey = (action, control) => String(control?.name || action.targetRef || action.url || action.keys || '');

  // Counts a failure. Returns true when the loop must stop.
  function failure(t, token, code, message) {
    t.failures += 1;
    t.history.push({ step: t.step, kind: 'failure', target: '', outcome: code });
    if (t.failures >= caps.maxFailures) {
      if (token === epoch) interrupt('paused', message || 'Paused after repeated failures.');
      return true;
    }
    return false;
  }

  async function runLoop(t, token) {
    const stale = () => token !== epoch || task !== t;
    try {
      for (;;) {
        if (stale()) return;
        if (t.step >= caps.maxSteps) return endTask('failed', 'Step limit reached.');
        if (now() - t.startedAt >= caps.maxMs) return endTask('failed', 'Time limit reached.');
        t.step += 1;

        setState('observing', 'Looking at the target.');
        let obs;
        try { obs = await t.adapter.observe(); } catch { obs = null; }
        if (stale()) return;
        if (!obs) {
          if (failure(t, token, 'observe_failed', 'Could not read the target.')) return;
          continue;
        }
        if (obs.targetId !== t.target.targetId) return interrupt('paused', 'The target changed. Check it, then resume.');

        const red = redactObservation(obs);
        if (red.signIn) return interrupt('needs_user', 'Sign-in needed. Take over, then resume.');

        setState('proposing', 'Choosing the next action.');
        const note = [t.guidance, ...t.queue.splice(0)].filter(Boolean).join('\n');
        const res = await proposeNext({
          goal: note ? `${t.goal}\nUser note: ${note.slice(0, 425)}` : t.goal,
          observation: obs,
          history: t.history,
          mode: t.mode,
          scope: t.scope,
          signal: t.abort.signal,
        });
        if (stale()) return;
        if (!res || !res.ok) {
          const message = res?.code === 'gateway'
            ? 'Could not get a valid action from AiMagic' + (res.status ? ' (HTTP ' + res.status + ')' : '') + '. Check your connection and resume.'
            : res?.code === 'out_of_scope' ? 'The proposed target is outside the current selection. Check the page and resume.'
            : 'The proposed action was not usable.';
          if (failure(t, token, res?.code || 'proposal_failed', message)) return;
          continue;
        }

        const { action, risk, reason, control } = res;
        const summary = summarize(action, control);
        if (action.kind === 'done') return endTask('done', reason || 'Task finished.');
        if (action.kind === 'ask_user') return interrupt('needs_user', reason || 'Flow needs your input.');
        if (risk === 'sensitive') return interrupt('needs_user', 'A sensitive field needs you. Take over, then resume.');

        if (t.policy === 'guide') {
          const detail = action.keys || action.url || action.text || '';
          const hint = [action.kind, summary.label, detail].filter(Boolean).join(' ');
          t.lastAction = null;
          return interrupt('needs_user', 'Try this yourself: ' + hint.slice(0, 300) + '. ' + (reason || ''));
        }

        // A declined action stays declined. No other route to the same effect.
        if (t.rejected.has(targetKey(action, control))) {
          t.history.push({ step: t.step, kind: action.kind, target: targetKey(action, control), outcome: 'blocked_declined' });
          if (failure(t, token, 'blocked_declined', 'That action was declined, so Flow will not retry it.')) return;
          continue;
        }

        if (risk === 'write' || (t.policy === 'review' && action.kind !== 'wait')) {
          setState('awaiting_approval', 'Waiting for your approval.', summary);
          let decision = 'cancelled';
          try {
            const r = await requestApproval({
              // Text chat can finish before a later step needs review. Keep its lifetime independent.
              chatId: t.source === 'voice' ? t.chatId : 'control:' + t.id,
              callId: `${t.id}:${t.step}`,
              kind: 'control', signal: t.abort.signal,
              title: `Allow ${action.kind} on ${t.target.label}?`,
              app: t.target.label,
              account: getAccount ? getAccount() : '',
              operation: `${t.mode}.${action.kind}`,
              details: { ...summary, risk, fields: [
                { label: 'Target', value: summary.label || t.target.label },
                ...(action.text ? [{ label: 'Text', value: action.text }] : []),
                ...(action.keys ? [{ label: 'Keys', value: action.keys }] : []),
                ...(action.url ? [{ label: 'URL', value: action.url }] : []),
              ], reason: String(reason || '').slice(0, 200), targetId: t.target.targetId },
              exactArgs: { targetId: t.target.targetId, stateHash: obs.stateHash, action },
              version: obs.stateHash,
            });
            decision = r?.decision || 'cancelled';
          } catch { decision = 'cancelled'; }
          if (stale()) return;
          if (decision !== 'approved') {
            if (decision === 'declined') {
              t.rejected.add(targetKey(action, control));
              t.history.push({ step: t.step, kind: action.kind, target: targetKey(action, control), outcome: 'declined' });
              return interrupt('needs_user', 'Action declined. Flow will not try another way.');
            }
            return interrupt('needs_user', decision === 'expired' ? 'Approval expired.' : 'Approval was cancelled.');
          }
        }

        // Last gate before any input. Stop, pause or a new generation already bumped the epoch.
        if (stale()) return;
        setState('executing', 'Working.', summary);
        let out;
        try {
          out = await t.adapter.execute(action, { expectStateHash: obs.stateHash });
        } catch { out = { ok: false, changed: false, error: 'execute_failed' }; }
        if (stale()) return;

        setState('verifying', 'Checking the result.');
        const code = out?.error ? String(out.error) : '';
        if (HARD_STOP_ERRORS.has(code)) {
          t.history.push({ step: t.step, kind: action.kind, target: targetKey(action, control), outcome: code });
          return interrupt('paused', code === 'uncertain' ? 'The result is unclear. Check it, then resume.' : 'The target is no longer safe to control.');
        }
        if (!out || out.ok !== true) {
          t.history.push({ step: t.step, kind: action.kind, target: targetKey(action, control), outcome: code || 'failed' });
          if (failure(t, token, code || 'failed', 'Repeated failures. Check the target, then resume.')) return;
          continue;
        }
        const expectsChange = action.kind !== 'wait' && action.kind !== 'scroll';
        if (expectsChange && out.changed === false) {
          t.history.push({ step: t.step, kind: action.kind, target: targetKey(action, control), outcome: 'no_effect' });
          if (failure(t, token, 'no_effect', 'The action had no visible effect. Check it, then resume.')) return;
          continue;
        }
        t.failures = 0;
        t.history.push({ step: t.step, kind: action.kind, target: targetKey(action, control), outcome: 'ok' });
      }
    } catch {
      if (!stale()) interrupt('paused', 'Something went wrong. Check the target, then resume.');
    }
  }

  async function start({ mode, target, goal, policy = 'drive', source = 'text', chatId = '' } = {}) {
    if (isActive()) return { ok: false, error: 'A control task is already running.' };
    if (mode !== 'browser' && mode !== 'desktop') return { ok: false, error: 'Unknown control mode.' };
    if (typeof goal !== 'string' || !goal.trim()) return { ok: false, error: 'A goal is required.' };
    if (isGateOn && !isGateOn(mode)) return { ok: false, error: 'This control mode is not available yet.' };

    if (!['guide', 'review', 'drive'].includes(policy)) return { ok: false, error: 'Unknown task mode.' };
    // In Review, the initial navigation is itself a step requiring confirmation.
    if (policy === 'review' && mode === 'browser' && target?.id === 'flow-browser')
      target = { ...target, label: 'Flow browser' };
    if (policy === 'guide' && mode === 'browser' && target?.id !== 'existing-tab')
      return { ok: false, error: 'Guide needs a shared tab. Choose Use current tab first.' };
    epoch += 1;
    const token = epoch;
    taskCounter += 1;
    const t = {
      id: `task-${taskCounter}`, mode, policy, goal: goal.slice(0, 1000), source, chatId: String(chatId || ''),
      state: 'observing', step: 0, failures: 0, history: [], rejected: new Set(), queue: [],
      startedAt: now(), abort: new AbortController(), adapter: null, target: null, scope: {}, timer: null, lastAction: null,
    };
    task = t;
    setState('observing', 'Connecting to the target.');

    let adapter;
    try {
      adapter = await createAdapter(mode, target);
      if (!adapter) throw new Error('No adapter');
      if (token !== epoch) { try { await adapter.detach(); } catch {} return { ok: false, error: 'Stopped.' }; }
      t.adapter = adapter;
      const attached = await adapter.attach(target);
      if (token !== epoch) return { ok: false, error: 'Stopped.' };
      t.target = { targetId: String(attached.targetId), label: String(attached.label || '').slice(0, 120) };
      const first = await adapter.observe();
      if (token !== epoch) return { ok: false, error: 'Stopped.' };
      if (first.targetId !== t.target.targetId) throw new Error('Target mismatch');
      t.scope = { origin: mode === 'browser' ? originOf(first.url) : null };
    } catch {
      if (token === epoch) endTask('failed', 'Could not attach to the target.');
      return { ok: false, error: 'Could not attach to the target.' };
    }

    t.adapter.onLost?.(() => {
      if (task === t && !TERMINAL.has(t.state)) interrupt('paused', 'The target was lost. Pick it again to continue.');
    });
    t.timer = setTimer(() => {
      if (task === t && !TERMINAL.has(t.state)) endTask('failed', 'Time limit reached.');
    }, caps.maxMs);
    t.timer?.unref?.();
    t.loop = runLoop(t, token);
    return { ok: true, taskId: t.id };
  }

  function approve(id, decision = 'approved') {
    if (!task || task.state !== 'awaiting_approval' || typeof resolveApproval !== 'function') return false;
    if (decision !== 'approved' && decision !== 'declined') return false;
    resolveApproval(id, decision);
    return true;
  }

  function pause() {
    if (!task || !RUNNING.has(task.state)) return false;
    interrupt('paused', 'Paused.');
    return true;
  }

  function takeOver() {
    if (!task || !(RUNNING.has(task.state) || task.state === 'paused')) return false;
    interrupt('needs_user', 'You have control. Resume when you are done.');
    return true;
  }

  function resume(note = '') {
    if (!task || (task.state !== 'paused' && task.state !== 'needs_user')) return false;
    if (typeof note === 'string' && note.trim()) task.guidance = note.trim().slice(0, 400);
    epoch += 1;
    task.failures = 0;
    task.abort = new AbortController();
    setState('observing', 'Resuming. Checking the target again.');
    task.loop = runLoop(task, epoch);
    return true;
  }

  // Synchronous. Drops queued input, cancels approvals, detaches, and invalidates any late result.
  function stop(reason = 'user') {
    if (!task || TERMINAL.has(task.state)) return false;
    try { cancelApprovals?.(reason); } catch {}
    endTask('stopped', reason === 'user' ? 'Stopped.' : `Stopped (${String(reason).slice(0, 40)}).`);
    return true;
  }

  const endSession = (reason = 'session_end') => stop(reason);

  function queueInput(text) {
    if (!isActive() || typeof text !== 'string' || !text.trim()) return false;
    task.queue.push(text.slice(0, 500));
    return true;
  }

  function onGateChange(name, on) {
    if (!on && task && task.mode === name) stop('gate_off');
  }

  function getState() {
    if (!task) return { state: 'idle' };
    return {
      taskId: task.id, state: task.state, step: task.step, queued: task.queue.length,
      target: task.target ? { kind: task.mode, label: task.target.label, targetId: task.target.targetId } : null,
      ...(task.lastAction ? { action: task.lastAction } : {}),
    };
  }

  const whenIdle = () => (task?.loop ? task.loop.catch(() => {}) : Promise.resolve());

  return {
    start, approve, pause, resume, takeOver, stop, endSession, queueInput, onGateChange, getState, whenIdle,
    on: (name, fn) => { events.on(name, fn); return () => events.off(name, fn); },
    isActive,
  };
}

module.exports = { createTaskController, STATES, DEFAULT_LIMITS };
