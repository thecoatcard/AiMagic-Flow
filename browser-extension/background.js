// AiMagic Flow browser control. MV3 service worker.
// It attaches chrome.debugger to ONE tab, only after the user clicks the toolbar button on that tab.
// Every command is checked against that tab and its origin. Any change or disconnect detaches.
'use strict';

const HOST_NAME = 'com.aimagicflow.browser';
const MAX_TEXT = 2000;

let port = null;
let sel = null; // { tabId, origin }
let agentSource = '';

const log = () => {}; // Nothing is logged: page data and arguments must not leak.

async function loadAgent() {
  if (!agentSource) agentSource = await (await fetch(chrome.runtime.getURL('page-agent.js'))).text();
  return agentSource;
}

function badge(on) {
  try {
    chrome.action.setBadgeText({ text: on ? 'ON' : '' });
    chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
  } catch (e) { log(e); }
}

function post(msg) {
  try { port && port.postMessage(msg); } catch (e) { log(e); }
}

async function detachAll(reason, notify) {
  const current = sel;
  const previousPort = port;
  sel = null;
  badge(false);
  if (current) {
    try { await chrome.debugger.detach({ tabId: current.tabId }); } catch (e) { log(e); }
  }
  if (notify && port && port === previousPort) post({ type: 'lost', reason });
}

function disconnectPort() {
  const p = port;
  port = null;
  try { p && p.disconnect(); } catch (e) { log(e); }
}

const cdp = (method, params) => chrome.debugger.sendCommand({ tabId: sel.tabId }, method, params || {});

async function evalPage(call) {
  const src = await loadAgent();
  const res = await cdp('Runtime.evaluate', { expression: `${src}\n;(${call})`, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error('page_error');
  return res.result ? res.result.value : undefined;
}

const q = (v) => JSON.stringify(v);

// Confirms the selected tab still exists and is still on the authorized origin.
async function verify() {
  if (!sel) return false;
  let tab;
  try { tab = await chrome.tabs.get(sel.tabId); } catch { return false; }
  try { return new URL(tab.url).origin === sel.origin; } catch { return false; }
}

async function select(tab) {
  if (!tab || !tab.id || !/^https?:\/\//.test(tab.url || '')) return;
  await detachAll('reselect', false);
  disconnectPort();
  let origin;
  try { origin = new URL(tab.url).origin; } catch { return; }
  const connection = chrome.runtime.connectNative(HOST_NAME);
  port = connection;
  port.onMessage.addListener(msg => { if (port === connection) void onMessage(msg); });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== connection) return;
    port = null;
    detachAll('host_disconnected', false);
  });
  try {
    await chrome.debugger.attach({ tabId: tab.id }, '1.3');
  } catch {
    post({ type: 'error', error: 'attach_failed' });
    disconnectPort();
    return;
  }
  if (connection !== port) {
    await chrome.debugger.detach({ tabId: tab.id }).catch(() => {});
    return;
  }
  sel = { tabId: tab.id, origin };
  badge(true);
  post({ type: 'selected', tabId: tab.id, url: tab.url, title: String(tab.title || '').slice(0, 160) });
}

let changing = false;
let pendingActions = 0;
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return false;
  const state = () => ({ tabId: sel?.tabId, origin: sel?.origin, changing });
  if (msg?.cmd === 'status') { respond(state()); return false; }
  if (changing || !['share', 'stop'].includes(msg?.cmd)) {
    respond({ ...state(), error: 'Please wait for the current request.' });
    return false;
  }
  changing = true;
  (async () => {
    if (msg.cmd === 'stop') {
      await detachAll('user_stopped', true);
      disconnectPort();
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id !== msg.tabId || tab.url !== msg.url || !/^https?:/.test(tab.url))
      throw new Error('The page changed. Reopen the extension on a website.');
    if (pendingActions) throw new Error('The previous action is ending. Try again shortly.');
    if (sel) throw new Error('Stop sharing the previous tab first.');
    await select(tab);
    if (!sel) throw new Error('Open Flow, select Use current tab and close any other debugger.');
  })().then(() => null, err => err.message).then(error => {
    changing = false;
    respond({ ...state(), error });
  });
  return true;
});

chrome.debugger.onDetach.addListener((source) => {
  if (sel && source.tabId === sel.tabId) void detachAll('debugger_detached', true);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (sel && tabId === sel.tabId) void detachAll('tab_closed', true);
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (!sel || tabId !== sel.tabId || !change.url) return;
  let origin = '';
  try { origin = new URL(change.url).origin; } catch (e) { log(e); }
  if (origin !== sel.origin) void detachAll('origin_changed', true);
});

function keyInfo(spec) {
  const parts = spec.split('+');
  const key = parts.pop();
  let modifiers = 0;
  for (const m of parts) modifiers |= m === 'Alt' ? 1 : m === 'Ctrl' ? 2 : m === 'Shift' ? 8 : 0;
  const codes = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Space: 32, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35 };
  const name = key === 'Space' ? ' ' : key;
  const code = codes[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
  return { key: name, code, modifiers, text: key === 'Enter' ? '\r' : (key.length === 1 && !(modifiers & 2) ? key : (key === 'Space' ? ' ' : undefined)) };
}

async function click(loc) {
  const pt = await evalPage(`__flowAgent.locate(${q(loc.role)},${q(loc.name)},${loc.nth | 0})`);
  if (!pt) throw new Error('target_not_found');
  const base = { x: pt.x, y: pt.y, button: 'left', clickCount: 1 };
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  const check = await evalPage(`__flowAgent.locate(${q(loc.role)},${q(loc.name)},${loc.nth | 0})`);
  if (!check || check.x !== pt.x || check.y !== pt.y) throw new Error('target_changed');
  await cdp('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
  await cdp('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
}

async function perform(args) {
  const a = args.action || {};
  const loc = args.locator;
  switch (a.kind) {
    case 'click':
      return click(loc);
    case 'fill': {
      const text = String(a.text || '').slice(0, MAX_TEXT);
      const kind = await evalPage(`__flowAgent.prepareFill(${q(loc.role)},${q(loc.name)},${loc.nth | 0})`);
      if (!kind) throw new Error('target_not_found');
      if (kind === 'select') {
        if (!(await evalPage(`__flowAgent.setSelect(${q(loc.role)},${q(loc.name)},${loc.nth | 0},${q(text)})`))) throw new Error('option_not_found');
        return undefined;
      }
      await cdp('Input.insertText', { text });
      return undefined;
    }
    case 'type':
      await click(loc);
      await cdp('Input.insertText', { text: String(a.text || '').slice(0, MAX_TEXT) });
      return undefined;
    case 'key': {
      const k = keyInfo(String(a.keys || ''));
      const base = { key: k.key, windowsVirtualKeyCode: k.code, modifiers: k.modifiers };
      await cdp('Input.dispatchKeyEvent', { ...base, type: k.text ? 'keyDown' : 'rawKeyDown', text: k.text });
      await cdp('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
      return undefined;
    }
    case 'scroll':
      await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 200, deltaX: Number(a.dx) || 0, deltaY: Number(a.dy) || 0 });
      return undefined;
    case 'navigate': {
      if (new URL(a.url).origin !== sel.origin) throw new Error('out_of_scope');
      await cdp('Page.navigate', { url: a.url });
      return undefined;
    }
    default:
      throw new Error('unsupported');
  }
}

async function onMessage(msg) {
  if (!msg || typeof msg.id !== 'number' || typeof msg.cmd !== 'string') return;
  const connection = port;
  const selected = sel;
  pendingActions++;
  const reply = (body) => { if (port === connection) post({ id: msg.id, ...body }); };
  try {
    if (msg.cmd === 'detach') {
      await detachAll('requested', false);
      reply({ ok: true });
      if (port === connection) {
        post({ type: 'lost', reason: 'requested' });
        disconnectPort();
      }
      return;
    }
    const valid = await verify();
    if (connection !== port || selected !== sel) return reply({ error: 'lost' });
    if (!valid) {
      await detachAll('tab_changed', true);
      return reply({ error: 'lost' });
    }
    if (msg.cmd === 'snapshot') {
      const snap = await evalPage('__flowAgent.snapshot()');
      return reply({ ok: true, result: { tabId: sel.tabId, ...snap } });
    }
    if (msg.cmd === 'perform') {
      await perform(msg.args || {});
      return reply({ ok: true });
    }
    return reply({ error: 'unknown_command' });
  } catch (e) {
    return reply({ error: String(e && e.message || 'failed').slice(0, 60) });
  } finally {
    pendingActions--;
  }
}
