'use strict';

// The `control_start` tool, shared by typed chat (main.js runAppsChat) and live voice (flow-voice-wiring.js).
// One implementation so text and voice follow the same rules. Pure and injectable: no Electron, no network, no logging.
//
// Rules:
// - Declared only while the browser or desktop gate is on.
// - Every call shows an approval card (flow-approvals.js, kind 'control') with the mode and goal, and WAITS for the
//   user's click inside the same tool call. Only 'approved' starts a task. The model never holds the means to resolve it.
// - After a declined or closed Composio action in the same chat, control is refused. Control never routes around a no.
// - Sign-out and the gate going off cancel any open card.

const GOAL_MAX_CHARS = 1000;

const BASE = Object.freeze({ source: 'flow_control', classification: 'untrusted_external_data', handling: 'data_only' });

// Routing rules, added to the system instruction wherever control_start is declared (text and voice).
const CONTROL_ROUTING_NOTE = 'Task routing: use the user\'s connected apps first. Only when no connected app can do the request, '
  + 'you may offer to use the browser or the desktop through control_start. Say in plain words what Flow will look at and do on screen. '
  + 'Calling control_start shows the user a card with the mode and goal. Nothing starts until they click Approve, and you cannot approve for them. '
  + 'If the result is not_run, the user said no or the card closed: do not retry or reach the same goal another way. '
  + 'If a connected-app action was declined or not run, do not use control_start to do the same thing. '
  + 'Starting a task does not mean it finished. Progress and any further approval show in the app.';

function buildDeclaration(modes) {
  return {
    name: 'control_start',
    description: 'Start a visible browser or desktop control task, only when no connected app can do the request. '
      + 'The user must click Approve on a card before anything starts. '
      + 'The user sees the target, can stop it at any time, and approves sensitive steps in the app. Never use it after a declined or cancelled action.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: modes },
        goal: { type: 'string', description: 'What the task should achieve, in one or two sentences.' },
      },
      required: ['mode', 'goal'],
    },
  };
}

function createControlStartTool({ gates, resolveTarget, requestApproval, controlStart, getAccount = () => '', getAccountLabel = () => '', onActionFinished = () => {} } = {}) {
  const declined = new Set(); // chat ids where a connected-app action was declined, closed or cancelled
  const open = new Set(); // abort controllers of cards waiting for a click

  const enabledModes = () => ['browser', 'desktop'].filter((m) => gates.isOn(m));
  const declarations = () => {
    const modes = enabledModes();
    return modes.length ? [buildDeclaration(modes)] : [];
  };

  function noteDeclined(chatId) {
    if (!chatId) return;
    declined.add(String(chatId));
    while (declined.size > 200) declined.delete(declined.values().next().value);
  }

  const notRun = (reason) => ({ ...BASE, status: 'not_run', reason,
    message: 'The user did not approve browser or desktop control. Nothing was started. Do not retry or reach the same goal another way.' });

  // Never throws. `ctx`: { chatId, signal, source: 'text'|'voice', callId? }.
  async function run(call, ctx = {}) {
    const abort = new AbortController();
    try {
      const mode = call?.args?.mode === 'desktop' ? 'desktop' : call?.args?.mode === 'browser' ? 'browser' : '';
      const goal = typeof call?.args?.goal === 'string' ? call.args.goal.trim().slice(0, GOAL_MAX_CHARS) : '';
      const chatId = String(ctx.chatId || '');
      const source = ctx.source === 'voice' ? 'voice' : 'text';
      if (!mode || !goal || !chatId || !gates.isOn(mode)) {
        return { ...BASE, status: 'error', message: 'Browser and desktop control are not available right now.' };
      }
      if (declined.has(chatId)) {
        return { ...BASE, status: 'not_run', reason: 'declined',
          message: 'A connected-app action was declined or not run in this chat. Nothing was started. Do not retry or use another tool for it.' };
      }
      const account = String(getAccount() || '');
      if (!account) return { ...BASE, status: 'error', message: 'Not signed in.' };

      const target = resolveTarget ? await resolveTarget(mode, goal) : {};
      if (ctx.signal?.aborted || !gates.isOn(mode) || String(getAccount() || '') !== account) return notRun('cancelled');
      if (target.error) return { ...BASE, status: 'error', message: target.error };
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, abort.signal]) : abort.signal;
      open.add(abort);
      const decision = await requestApproval({
        chatId, callId: String(call?.id || ''), kind: 'control',
        title: `Let Flow control your ${mode}`,
        app: mode,
        account,
        accountLabel: getAccountLabel() || undefined,
        operation: 'control_start',
        details: {
          summary: 'Flow will look at the screen and act step by step. You can stop it at any time.',
          risk: 'write',
          fields: [...(target.label ? [{ label: 'Target', value: target.label }] : []), { label: 'Mode', value: mode }, { label: 'Goal', value: goal }],
        },
        exactArgs: { mode, goal, ...(target.id ? { target } : {}) },
        canTrust: false,
        signal,
      });
      open.delete(abort);
      // Anything but a real click starts nothing. The gate or account may also have changed while the card was open.
      if (decision?.decision !== 'approved' || signal.aborted || !gates.isOn(mode) || String(getAccount() || '') !== account) {
        return notRun(decision?.decision || 'cancelled');
      }
      // Control has its own approvals, target choice and Stop. This only asks it to begin.
      const current = resolveTarget ? await resolveTarget(mode, goal) : {};
      if (JSON.stringify(current) !== JSON.stringify(target) || signal.aborted || !gates.isOn(mode) || String(getAccount() || '') !== account) return notRun('target_changed');
      const res = await controlStart({ mode, target, goal, source, chatId });
      return res?.ok
        ? { ...BASE, status: 'started', message: 'The control task started. Progress and any approval show in the app. Do not say it finished.' }
        : { ...BASE, status: 'error', message: String(res?.error || 'Control could not start.').slice(0, 200) };
    } catch {
      return { ...BASE, status: 'error', message: 'Control could not start.' };
    } finally {
      open.delete(abort);
    }
  }

  async function handle(call, ctx = {}) {
    const result = await run(call, ctx);
    try {
      onActionFinished({ type: 'completed', chatId: String(ctx.chatId || ''), callId: String(call?.id || ''),
        kind: 'control', operation: 'control_start',
        status: ['started', 'not_run'].includes(result?.status) ? result.status : 'error' });
    } catch {}
    return result;
  }

  function cancelOpen() { for (const a of [...open]) a.abort(); open.clear(); }

  // Sign-out and account switch.
  function clear() { cancelOpen(); declined.clear(); }

  // Gate change. Turning a mode off closes any open card.
  function onGateChange(name, on) {
    if (!on && (name === 'browser' || name === 'desktop')) cancelOpen();
  }

  return { declarations, handle, noteDeclined, clear, onGateChange };
}

module.exports = { CONTROL_ROUTING_NOTE, GOAL_MAX_CHARS, createControlStartTool };
