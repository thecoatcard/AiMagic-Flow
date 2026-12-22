'use strict';

// Browser mode manager. Two explicit choices: "existing" (current Chrome tab) and "dedicated" (Flow browser).
// Rules:
//  - the mode and target are always readable through status()
//  - a mode is chosen only by select(). Nothing switches on its own
//  - switching cancels pending approvals and stops the running task, and nothing is copied across
//  - sign-out closes the Flow browser and the bridge

const { EventEmitter } = require('node:events');
const { createBrowserAdapter } = require('./adapters/browser-adapter');
const { createPlaywrightDriver } = require('./adapters/playwright-driver');
const { createExtensionDriver } = require('./adapters/extension-driver');

const MODES = Object.freeze(['existing', 'dedicated']);
const TARGET_IDS = Object.freeze({ existing: 'existing-tab', dedicated: 'flow-browser' });

function createBrowserMode({
  runtime, bridge, registerHost, getAccount, cancelApprovals, stopTask,
  makePlaywrightDriver = (context) => createPlaywrightDriver({ context }),
  makeExtensionDriver = (b) => createExtensionDriver({ bridge: b }),
  makeAdapter = (driver, opts) => createBrowserAdapter({ driver, ...opts }),
  adapterOptions = {},
} = {}) {
  const events = new EventEmitter();
  let mode = null;
  let hostState = { registered: false, error: '' };
  let offBridge = [];

  const emit = () => { try { events.emit('change', status()); } catch {} };

  function status() {
    const sel = bridge?.getSelection?.() || null;
    let target = null;
    if (mode === 'existing' && sel) {
      let host = '';
      try { host = new URL(sel.url).host; } catch {}
      target = { id: TARGET_IDS.existing, label: host || sel.title || 'Chrome tab' };
    } else if (mode === 'dedicated') {
      target = { id: TARGET_IDS.dedicated, label: 'Flow browser' };
    }
    return {
      mode,
      target,
      existing: { connected: !!bridge?.isConnected?.(), selected: !!sel, registered: hostState.registered, error: hostState.error },
      dedicated: runtime.status(),
    };
  }

  async function leave(prev) {
    if (prev === 'existing') {
      offBridge.forEach((f) => f());
      offBridge = [];
      await bridge.stop();
    } else if (prev === 'dedicated') {
      await runtime.closeContext();
    }
  }

  // Explicit selection only. Returns the new status. A switch cancels approvals and stops the task first.
  async function select(next) {
    if (!MODES.includes(next)) return { ok: false, error: 'Unknown browser mode.', status: status() };
    if (next === mode) return { ok: true, status: status() };
    const prev = mode;
    if (prev) {
      try { cancelApprovals?.('mode_switch'); } catch {}
      try { stopTask?.('mode_switch'); } catch {}
      await leave(prev);
    }
    mode = next;
    if (next === 'existing') {
      try {
        await bridge.start();
        offBridge = [bridge.on('selected', emit), bridge.on('lost', emit), bridge.on('connected', emit)];
        const reg = await registerHost?.();
        hostState = reg && reg.ok === false ? { registered: false, error: reg.error || 'host_registration_failed' } : { registered: true, error: '' };
      } catch {
        hostState = { registered: false, error: 'bridge_start_failed' };
      }
    }
    emit();
    return { ok: true, status: status() };
  }

  // Called by createControlAdapter. The target id must match the selected mode.
  async function createAdapter(target = {}) {
    const wanted = target.id === TARGET_IDS.existing ? 'existing' : target.id === TARGET_IDS.dedicated ? 'dedicated' : '';
    if (!mode) throw Object.assign(new Error('Choose a browser first.'), { code: 'mode_not_selected' });
    if (!wanted || wanted !== mode) throw Object.assign(new Error('That browser is not the selected one.'), { code: 'mode_mismatch' });
    if (mode === 'existing') {
      if (!bridge.getSelection() || (target.tabId != null && target.tabId !== bridge.getSelection().tabId)) throw Object.assign(new Error('Pick a tab with the Flow extension first.'), { code: 'no_selection' });
      return makeAdapter(makeExtensionDriver(bridge), adapterOptions);
    }
    const context = await runtime.getContext(getAccount ? getAccount() : '');
    return makeAdapter(makePlaywrightDriver(context), adapterOptions);
  }

  async function resetProfile() {
    try { stopTask?.('profile_reset'); } catch {}
    try { cancelApprovals?.('profile_reset'); } catch {}
    await runtime.resetProfile(getAccount ? getAccount() : '');
    emit();
    return { ok: true, status: status() };
  }

  async function signOut() {
    const prev = mode;
    mode = null;
    await leave(prev);
    await runtime.closeContext();
    emit();
  }

  return {
    selectedTabId: () => bridge?.getSelection?.()?.tabId,
    status, select, createAdapter, resetProfile, signOut, TARGET_IDS,
    on: (n, fn) => { events.on(n, fn); return () => events.off(n, fn); },
  };
}

module.exports = { createBrowserMode, MODES, TARGET_IDS };
