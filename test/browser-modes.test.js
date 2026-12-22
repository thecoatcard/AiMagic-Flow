'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

const { createBrowserBridge } = require('../control/browser-bridge');
const { createExtensionDriver } = require('../control/adapters/extension-driver');
const { createBrowserAdapter } = require('../control/adapters/browser-adapter');
const { createPlaywrightRuntime } = require('../control/adapters/playwright-runtime');
const { createBrowserMode } = require('../control/browser-mode');
const { registerBrowserIpc } = require('../control/browser-ipc');
const reg = require('../control/browser-host-registration');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flow-browser-test-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await wait(10); } };

// A stand-in for the native host: connects to the pipe, sends the hello, answers commands.
function fakeHost(info, { nonce = info.nonce } = {}) {
  const sock = net.connect(info.pipe);
  const got = [];
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('connect', () => sock.write(`${JSON.stringify({ type: 'hello', nonce })}\n`));
  sock.on('error', () => {});
  sock.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); got.push(m); host.onCommand?.(m); }
  });
  const host = { sock, got, send: (m) => sock.write(`${JSON.stringify(m)}\n`), onCommand: null };
  return host;
}

async function startBridge() {
  const dir = tmp();
  const bridgeFile = path.join(dir, 'bridge.json');
  const bridge = createBrowserBridge({ bridgeFile, requestTimeoutMs: 500 });
  await bridge.start();
  return { bridge, info: JSON.parse(fs.readFileSync(bridgeFile, 'utf8')), bridgeFile, dir };
}

test('extension id in the manifest key matches the id the host and registration trust', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'manifest.json'), 'utf8'));
  const der = Buffer.from(manifest.key, 'base64');
  const digest = crypto.createHash('sha256').update(der).digest().subarray(0, 16);
  const id = [...digest].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join('');
  assert.equal(id, reg.EXTENSION_ID);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'browser-host', 'host.js'), 'utf8'), new RegExp(id));
  assert.deepEqual(manifest.permissions.sort(), ['debugger', 'nativeMessaging', 'tabs']);
  assert.equal(manifest.manifest_version, 3);
});

test('native host manifest allows only the Flow extension and registers under HKCU', async () => {
  const m = reg.buildManifest({ batPath: 'C:\\x\\h.bat' });
  assert.deepEqual(m.allowed_origins, [`chrome-extension://${reg.EXTENSION_ID}/`]);
  assert.equal(m.type, 'stdio');
  assert.match(reg.REG_KEY, /^HKCU\\/);
  const calls = [];
  const dir = tmp();
  const res = await reg.registerNativeHost({ dir, execPath: 'C:\\Flow\\Flow.exe', hostScript: 'C:\\Flow\\resources\\browser-host\\host.js', bridgeFile: path.join(dir, 'b.json'), exec: async (...a) => { calls.push(a); return true; }, platform: 'win32' });
  assert.equal(res.ok, true);
  assert.equal(calls[0][0], 'reg.exe');
  assert.ok(calls[0][1].includes(reg.REG_KEY));
  const bat = fs.readFileSync(path.join(dir, 'aimagic-flow-browser-host.bat'), 'utf8');
  assert.match(bat, /ELECTRON_RUN_AS_NODE=1/);
  assert.match(bat, /host\.js" %\*/);
  const bad = await reg.registerNativeHost({ dir, execPath: 'x', hostScript: 'y', bridgeFile: 'z', exec: async () => false, platform: 'win32' });
  assert.equal(bad.ok, false);
});

test('bridge rejects a wrong nonce and accepts the right one', async () => {
  const { bridge, info } = await startBridge();
  const bad = fakeHost(info, { nonce: 'nope' });
  await until(() => bad.sock.destroyed);
  assert.equal(bridge.isConnected(), false);
  const good = fakeHost(info);
  await until(() => bridge.isConnected());
  good.sock.destroy();
  await bridge.stop();
});

test('bridge file is removed on stop and a second host is refused while one is connected', async () => {
  const { bridge, info, bridgeFile } = await startBridge();
  const one = fakeHost(info);
  await until(() => bridge.isConnected());
  const two = fakeHost(info);
  await until(() => two.sock.destroyed);
  assert.equal(bridge.isConnected(), true);
  one.sock.destroy();
  await bridge.stop();
  assert.equal(fs.existsSync(bridgeFile), false);
});

test('extension path: select, snapshot, perform, then disconnect pauses via onLost', async () => {
  const { bridge, info } = await startBridge();
  const host = fakeHost(info);
  await until(() => bridge.isConnected());
  host.onCommand = (m) => {
    if (m.cmd === 'snapshot') host.send({ id: m.id, ok: true, result: { tabId: 7, url: 'http://127.0.0.1:1/', title: 'T', controls: [{ role: 'button', name: 'Go', nth: 0 }] } });
    else if (m.cmd === 'perform') host.send({ id: m.id, ok: true });
    else if (m.cmd === 'detach') host.send({ id: m.id, ok: true });
  };
  host.send({ type: 'selected', tabId: 7, url: 'http://127.0.0.1:1/', title: 'T' });
  await until(() => bridge.getSelection());
  const adapter = createBrowserAdapter({ driver: createExtensionDriver({ bridge }), settleMs: 0, settleTries: 2 });
  const att = await adapter.attach({ id: 'existing-tab' });
  assert.equal(att.targetId, 'chrome-tab-7');
  const obs = await adapter.observe();
  const ok = await adapter.execute({ kind: 'click', targetRef: obs.controls[0].ref }, { expectStateHash: obs.stateHash });
  assert.equal(ok.ok, true);
  let lost = null;
  adapter.onLost((r) => { lost = r; });
  host.sock.destroy(); // extension disconnect
  await until(() => lost);
  const after = await adapter.execute({ kind: 'scroll', dx: 0, dy: 1 }, { expectStateHash: obs.stateHash });
  assert.equal(after.ok, false);
  assert.equal(after.error, 'lost');
  await bridge.stop();
});

test('extension reports the tab lost (closed or origin changed) and detach is sent on Stop', async () => {
  const { bridge, info } = await startBridge();
  const host = fakeHost(info);
  await until(() => bridge.isConnected());
  host.send({ type: 'selected', tabId: 3, url: 'http://127.0.0.1:1/', title: 'T' });
  await until(() => bridge.getSelection());
  host.onCommand = (m) => { if (m.cmd === 'snapshot') host.send({ id: m.id, ok: true, result: { tabId: 3, url: 'http://127.0.0.1:1/', title: 'T', controls: [] } }); if (m.cmd === 'detach') host.send({ id: m.id, ok: true }); };
  const adapter = createBrowserAdapter({ driver: createExtensionDriver({ bridge }), settleMs: 0, settleTries: 2 });
  await adapter.attach({});
  await adapter.detach();
  assert.ok(host.got.some((m) => m.cmd === 'detach'), 'detach sent');

  const b2 = fakeHost(info); // refused, one host at a time; reuse same
  void b2;
  const driver2 = createExtensionDriver({ bridge });
  const ad2 = createBrowserAdapter({ driver: driver2, settleMs: 0, settleTries: 2 });
  await ad2.attach({});
  let lost = null;
  ad2.onLost((r) => { lost = r; });
  host.send({ type: 'lost', reason: 'tab_closed' });
  await until(() => lost);
  assert.equal(lost, 'tab_closed');
  host.sock.destroy();
  await bridge.stop();
});

test('a tab other than the selected one is treated as lost', async () => {
  const { bridge, info } = await startBridge();
  const host = fakeHost(info);
  await until(() => bridge.isConnected());
  host.send({ type: 'selected', tabId: 1, url: 'http://127.0.0.1:1/', title: 'T' });
  await until(() => bridge.getSelection());
  host.onCommand = (m) => { if (m.cmd === 'snapshot') host.send({ id: m.id, ok: true, result: { tabId: 99, url: 'http://127.0.0.1:1/', title: 'T', controls: [] } }); };
  const adapter = createBrowserAdapter({ driver: createExtensionDriver({ bridge }), settleMs: 0, settleTries: 2 });
  await assert.rejects(() => adapter.attach({}));
  host.sock.destroy();
  await bridge.stop();
});

test('host process: wrong caller origin exits, right one relays frames with the nonce', async () => {
  const hostJs = path.join(__dirname, '..', 'browser-host', 'host.js');
  const { bridge, info, bridgeFile } = await startBridge();
  const env = { ...process.env, AIMAGIC_FLOW_BRIDGE_FILE: bridgeFile };
  const bad = spawn(process.execPath, [hostJs, 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'], { env });
  const code = await new Promise((r) => bad.on('exit', r));
  assert.equal(code, 2);
  assert.equal(bridge.isConnected(), false);

  const child = spawn(process.execPath, [hostJs, `chrome-extension://${reg.EXTENSION_ID}/`], { env });
  await until(() => bridge.isConnected());
  const frame = (obj) => { const b = Buffer.from(JSON.stringify(obj)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); return Buffer.concat([h, b]); };
  child.stdin.write(frame({ type: 'selected', tabId: 5, url: 'http://127.0.0.1:1/', title: 'X' }));
  await until(() => bridge.getSelection());
  assert.equal(bridge.getSelection().tabId, 5);
  // Command from main arrives at the extension side as a framed message.
  let out = Buffer.alloc(0);
  child.stdout.on('data', (d) => { out = Buffer.concat([out, d]); });
  const p = bridge.request('snapshot', {});
  await until(() => out.length > 4);
  const msg = JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString());
  assert.equal(msg.cmd, 'snapshot');
  child.stdin.write(frame({ id: msg.id, ok: true, result: { a: 1 } }));
  assert.deepEqual((await p).result, { a: 1 });
  child.stdin.end(); // extension goes away
  await until(() => !bridge.isConnected());
  child.kill();
  void info;
  await bridge.stop();
});

test('missing runtime gives a clear state and never throws on status', async () => {
  const rt = createPlaywrightRuntime({ userDataDir: tmp(), load: () => { throw new Error('Cannot find module'); } });
  const st = rt.status();
  assert.equal(st.available, false);
  assert.equal(st.reason, 'runtime_missing');
  assert.match(st.message, /not installed/);
  await assert.rejects(() => rt.getContext('acct'), (e) => e.code === 'runtime_missing');

  const noExe = createPlaywrightRuntime({ userDataDir: tmp(), load: () => ({ chromium: { executablePath: () => 'C:\\nope\\chrome.exe' } }), exists: () => false });
  assert.equal(noExe.status().reason, 'browser_missing');
});

function fakePlaywright() {
  const launched = [];
  const chromium = {
    executablePath: () => 'C:\\fake\\chrome.exe',
    async launchPersistentContext(dir, opts) {
      const ctx = { dir, opts, closed: false, handlers: {}, on(n, f) { this.handlers[n] = f; }, async close() { this.closed = true; this.handlers.close?.(); } };
      launched.push(ctx);
      return ctx;
    },
  };
  return { launched, load: () => ({ chromium }) };
}

test('Flow browser: visible context, separate profile per account, closed on switch, reset removes the profile', async () => {
  const pw = fakePlaywright();
  const dir = tmp();
  const rt = createPlaywrightRuntime({ userDataDir: dir, load: pw.load, exists: () => true });
  const a = await rt.getContext('acct-a');
  assert.equal(a.opts.headless, false);
  assert.equal(a.opts.viewport, null);
  assert.ok(a.dir.startsWith(path.join(dir, 'flow-browser-profiles')));
  assert.equal((await rt.getContext('acct-a')), a, 'same account reuses the context');
  const b = await rt.getContext('acct-b');
  assert.equal(a.closed, true, 'other account closes the first context');
  assert.notEqual(a.dir, b.dir);
  assert.ok(fs.existsSync(b.dir));
  await rt.resetProfile('acct-b');
  assert.equal(b.closed, true);
  assert.equal(fs.existsSync(b.dir), false);
  assert.equal(fs.existsSync(a.dir), true, 'only the chosen account profile is removed');
});

function makeMode(over = {}) {
  const calls = { cancel: [], stop: [] };
  const pw = fakePlaywright();
  const runtime = createPlaywrightRuntime({ userDataDir: tmp(), load: pw.load, exists: () => true });
  const bridge = { started: 0, stopped: 0, sel: null, start: async () => { bridge.started += 1; }, stop: async () => { bridge.stopped += 1; }, getSelection: () => bridge.sel, isConnected: () => false, on: () => () => {} };
  const mode = createBrowserMode({
    runtime, bridge, registerHost: async () => ({ ok: true }), getAccount: () => 'acct-1',
    cancelApprovals: (r) => calls.cancel.push(r), stopTask: (r) => calls.stop.push(r),
    makePlaywrightDriver: () => ({ fake: 'pw' }), makeExtensionDriver: () => ({ fake: 'ext' }),
    makeAdapter: (driver) => ({ kind: 'browser', driver }), ...over,
  });
  return { mode, calls, bridge, pw, runtime };
}

test('mode must be chosen explicitly and the target must match it', async () => {
  const { mode } = makeMode();
  await assert.rejects(() => mode.createAdapter({ id: 'flow-browser' }), (e) => e.code === 'mode_not_selected');
  assert.equal(mode.status().mode, null);
  await mode.select('dedicated');
  assert.equal(mode.status().target.label, 'Flow browser');
  await assert.rejects(() => mode.createAdapter({ id: 'existing-tab' }), (e) => e.code === 'mode_mismatch');
  const ad = await mode.createAdapter({ id: 'flow-browser' });
  assert.deepEqual(ad.driver, { fake: 'pw' });
});

test('switching modes cancels pending approval, stops the task and transfers nothing', async () => {
  const { mode, calls, bridge, pw } = makeMode();
  await mode.select('dedicated');
  await mode.createAdapter({ id: 'flow-browser' });
  assert.equal(pw.launched.length, 1);
  assert.deepEqual(calls.cancel, []);
  const res = await mode.select('existing');
  assert.equal(res.ok, true);
  assert.deepEqual(calls.cancel, ['mode_switch']);
  assert.deepEqual(calls.stop, ['mode_switch']);
  assert.equal(pw.launched[0].closed, true, 'Flow browser closed on switch');
  assert.equal(bridge.started, 1);
  await assert.rejects(() => mode.createAdapter({ id: 'existing-tab' }), (e) => e.code === 'no_selection');
  bridge.sel = { tabId: 1, url: 'https://example.test/x', title: 'x' };
  assert.equal(mode.status().target.label, 'example.test');
  await mode.select('dedicated');
  assert.equal(bridge.stopped, 1, 'bridge stopped when leaving existing mode');
  assert.deepEqual(calls.cancel, ['mode_switch', 'mode_switch']);
  const same = await mode.select('dedicated');
  assert.equal(same.ok, true);
  assert.equal(calls.cancel.length, 2, 'selecting the same mode is not a switch');
});

test('sign-out closes the Flow browser, stops the bridge and clears the selection', async () => {
  const { mode, bridge, pw } = makeMode();
  await mode.select('dedicated');
  await mode.createAdapter({ id: 'flow-browser' });
  await mode.signOut();
  assert.equal(pw.launched[0].closed, true);
  assert.equal(mode.status().mode, null);
  await mode.select('existing');
  await mode.signOut();
  assert.equal(bridge.stopped >= 1, true);
});

test('missing runtime surfaces as a status message and an error from createAdapter, not a crash', async () => {
  const runtime = createPlaywrightRuntime({ userDataDir: tmp(), load: () => { throw new Error('x'); } });
  const mode = createBrowserMode({ runtime, bridge: { getSelection: () => null, isConnected: () => false, on: () => () => {}, start: async () => {}, stop: async () => {} }, getAccount: () => 'a' });
  await mode.select('dedicated');
  assert.equal(mode.status().dedicated.available, false);
  await assert.rejects(() => mode.createAdapter({ id: 'flow-browser' }), (e) => e.code === 'runtime_missing');
});

test('browser IPC checks the sender and the browser gate', async () => {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const { mode } = makeMode();
  let gate = false;
  registerBrowserIpc({ ipcMain, fromMainWindow: (e) => e.ok === true, browserMode: mode, isGateOn: () => gate });
  assert.equal((await handlers['control:browser-status']({ ok: false })).ok, false);
  assert.equal((await handlers['control:browser-status']({ ok: true })).ok, false, 'gate off');
  gate = true;
  assert.equal((await handlers['control:browser-status']({ ok: true })).ok, true);
  const sel = await handlers['control:browser-select']({ ok: true }, 'dedicated');
  assert.equal(sel.status.mode, 'dedicated');
  assert.equal((await handlers['control:browser-select']({ ok: true }, 'junk')).ok, false);
});
