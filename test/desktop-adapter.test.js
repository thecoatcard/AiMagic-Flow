'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { spawn } = require('node:child_process');

const { createDesktopAdapter, createDesktopControl, parseHwnd } = require('../control/adapters/desktop-adapter');
const { createHelperClient } = require('../control/helper/ui-helper-client');
const geometry = require('../control/adapters/desktop-geometry');
const { createTaskController } = require('../control/task-controller');
const { createFlowGates } = require('../flow-gates');
const { runAdapterConformance } = require('./control-adapter-conformance');

const FAKE = path.join(__dirname, '..', 'scripts', 'fake-ui-helper.js');
const spawnFake = () => spawn(process.execPath, [FAKE], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
const TARGET = { id: '1001', label: 'Notepad' };
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// Builds an adapter on top of the fake helper process. `clients` lets a test reach the fake directly.
function setup(opts = {}) {
  const clients = [];
  const adapter = createDesktopAdapter({
    createHelper: () => { const c = createHelperClient({ spawnProc: spawnFake, timeoutMs: opts.timeoutMs || 5000 }); clients.push(c); return c; },
    sleep: () => Promise.resolve(),
    selfPid: 1,
    inputTimeoutMs: opts.inputTimeoutMs,
  });
  const lost = [];
  adapter.onLost((r) => lost.push(r));
  const set = (patch, extra = {}) => clients[0].request('__set', { patch, ...extra });
  const state = async () => (await clients[0].request('__log', {}));
  return { adapter, clients, lost, set, state };
}

async function attached(opts) {
  const s = setup(opts);
  await s.adapter.attach(TARGET);
  return s;
}

// ---- Conformance suite against the real adapter and the real stdio client with a fake helper process ----

runAdapterConformance({
  test,
  name: 'desktop adapter (fake helper)',
  kind: 'desktop',
  target: TARGET,
  safeAction: { kind: 'scroll', dy: 100 },
  createAdapter: () => createDesktopAdapter({
    createHelper: () => createHelperClient({ spawnProc: spawnFake }),
    sleep: () => Promise.resolve(),
    selfPid: 1,
  }),
});

// ---- Core behavior ----

test('attach returns a window target id and label, and rejects a bad handle', async () => {
  const { adapter } = setup();
  const r = await adapter.attach(TARGET);
  assert.match(r.targetId, /^win:1001:4242$/);
  assert.match(r.label, /Notepad/);
  await adapter.detach();
  const b = setup();
  await assert.rejects(b.adapter.attach({ id: 'abc' }));
  await b.adapter.detach();
  assert.equal(parseHwnd('123'), '123');
  assert.equal(parseHwnd('12; calc'), '');
});

test('observe maps controls to window-relative bounds and keeps the shape', async () => {
  const { adapter } = await attached();
  const obs = await adapter.observe();
  const doc = obs.controls.find((c) => c.role === 'document');
  assert.deepEqual(doc.bounds, { x: 10, y: 50, width: 780, height: 500 });
  assert.equal(obs.process, 'notepad.exe');
  await adapter.detach();
});

test('type and save an approved edit, then verify the document state', async () => {
  const { adapter, state } = await attached();
  let obs = await adapter.observe();
  let res = await adapter.execute({ kind: 'type', targetRef: 'e1', text: 'REF-4821' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  obs = await adapter.observe();
  assert.match(obs.controls.find((c) => c.role === 'document').value, /REF-4821/);
  res = await adapter.execute({ kind: 'key', keys: 'Ctrl+S' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  obs = await adapter.observe();
  assert.match(obs.title, /doc\.txt/);
  const st = await state();
  assert.equal(st.saved, true);
  assert.equal(st.text, 'REF-4821');
  await adapter.detach();
});

test('a stale hash is refused without any input', async () => {
  const { adapter, state } = await attached();
  const obs = await adapter.observe();
  const res = await adapter.execute({ kind: 'type', targetRef: 'e1', text: 'x' }, { expectStateHash: `${obs.stateHash}0` });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'state_changed');
  assert.equal((await state()).log.inputs.length, 0);
  await adapter.detach();
});

test('a ref that is not in the observation is out of scope', async () => {
  const { adapter } = await attached();
  const obs = await adapter.observe();
  const res = await adapter.execute({ kind: 'click', targetRef: 'e99' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'out_of_scope');
  await adapter.detach();
});

// ---- Focus theft ----

test('focus stolen after observe: no input is sent and the controller is told to pause', async () => {
  const { adapter, set, state } = await attached();
  const obs = await adapter.observe();
  await set({ foreground: false });
  const res = await adapter.execute({ kind: 'type', targetRef: 'e1', text: 'secret' }, { expectStateHash: obs.stateHash });
  assert.equal(res.error, 'target_changed');
  assert.equal(res.detail, 'focus');
  assert.equal((await state()).log.inputs.length, 0);
  await adapter.detach();
});

test('the helper refusal is honored when focus moves at the instant of input', async () => {
  const { adapter, set, state } = await attached();
  const obs = await adapter.observe();
  await set({ foregroundAtInput: false });
  const res = await adapter.execute({ kind: 'key', keys: 'Ctrl+S' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'target_changed');
  assert.equal((await state()).saved, false);
  await adapter.detach();
});

test('observe pauses on focus theft, then re-activates once after the user resumes', async () => {
  const { adapter, set, lost } = await attached();
  await adapter.observe();
  await set({ foreground: false });
  await assert.rejects(adapter.observe(), /focus_lost/);
  assert.deepEqual(lost, ['focus_lost']);
  const obs = await adapter.observe();   // user resumed: one explicit activate
  assert.ok(obs.stateHash);
  await adapter.detach();
});

// ---- Geometry: mixed DPI, multi monitor ----

const M_LEFT = { id: 'L', bounds: { x: -2560, y: 0, width: 2560, height: 1440 }, dpi: 144 };
const M_MAIN = { id: 'M', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, dpi: 96 };
const M_RIGHT = { id: 'R', bounds: { x: 1920, y: -200, width: 3840, height: 2160 }, dpi: 192 };
const MONS = [M_LEFT, M_MAIN, M_RIGHT];

test('geometry: window on a monitor with negative coordinates is valid', () => {
  const win = { x: -2000, y: 100, width: 1200, height: 800 };
  assert.equal(geometry.validateWindow(win, MONS).ok, true);
  assert.equal(geometry.validatePoint({ x: -1400, y: 500 }, { window: win, monitors: MONS, expectedDpi: 144 }).ok, true);
  assert.equal(geometry.validatePoint({ x: -1400, y: 500 }, { window: win, monitors: MONS, expectedDpi: 96 }).reason, 'dpi_changed');
});

test('geometry: a window straddling monitors with different DPI is refused', () => {
  const win = { x: -300, y: 100, width: 800, height: 600 };
  assert.equal(geometry.spansMixedDpi(win, MONS), true);
  assert.equal(geometry.validateWindow(win, MONS).reason, 'mixed_dpi');
  assert.equal(geometry.validatePoint({ x: 100, y: 200 }, { window: win, monitors: MONS }).reason, 'mixed_dpi');
});

test('geometry: points outside the window or off every monitor are refused', () => {
  const win = { x: 100, y: 100, width: 800, height: 600 };
  assert.equal(geometry.validatePoint({ x: 50, y: 150 }, { window: win, monitors: MONS }).reason, 'outside_window');
  assert.equal(geometry.validatePoint({ x: 900, y: 150 }, { window: win, monitors: MONS }).reason, 'outside_window');
  const edge = { x: 1800, y: 1500, width: 400, height: 300 };   // mostly below the main monitor
  assert.equal(geometry.validateWindow(edge, [M_MAIN]).reason, 'off_screen');
  assert.equal(geometry.validatePoint({ x: 1900, y: 1600 }, { window: edge, monitors: [M_MAIN] }).reason, 'off_screen');
});

test('geometry: scaling math for downscaled images and DPI', () => {
  const win = { x: 1920, y: -200, width: 1600, height: 1000 };           // on the 200 percent monitor
  const p = geometry.imagePointToScreen({ x: 640, y: 400 }, win, { width: 1280, height: 800 });
  assert.deepEqual(p, { x: 2720, y: 300 });
  assert.equal(geometry.scaleOf(192), 2);
  assert.equal(geometry.dipToPhysical(100, 144), 150);
  assert.deepEqual(geometry.toWindowRelative({ x: 2000, y: -100, width: 50, height: 20 }, win), { x: 80, y: 100, width: 50, height: 20 });
  assert.equal(geometry.visibleFraction({ x: 1800, y: 0, width: 240, height: 100 }, [M_MAIN, M_RIGHT]), 1);
  assert.ok(geometry.visibleFraction({ x: 1800, y: 0, width: 240, height: 100 }, [M_MAIN]) < 0.6);
});

test('a bounds, DPI or monitor change changes the state hash, so approval is void', async () => {
  const { adapter, set } = await attached();
  const a = await adapter.observe();
  await set({ bounds: { x: 120, y: 100, width: 800, height: 600 } });
  const b = await adapter.observe();
  assert.notEqual(a.stateHash, b.stateHash);
  const res = await adapter.execute({ kind: 'key', keys: 'Ctrl+S' }, { expectStateHash: a.stateHash });
  assert.equal(res.error, 'state_changed');
  await set({ dpi: 144 });
  assert.notEqual((await adapter.observe()).stateHash, b.stateHash);
  await adapter.detach();
});

test('a window on a mixed DPI boundary is not controlled', async () => {
  const { adapter, set, lost } = await attached();
  await set({ bounds: { x: -300, y: 100, width: 800, height: 600 }, monitors: MONS, monitor: M_MAIN });
  await assert.rejects(adapter.observe(), /mixed_dpi/);
  assert.deepEqual(lost, ['mixed_dpi']);
  await adapter.detach();
});

test('a window moved to another monitor between observe and input is refused by the helper', async () => {
  const { adapter, set, state } = await attached();
  const obs = await adapter.observe();
  await set({ monitor: M_LEFT, monitors: MONS });   // hash changes: the adapter refuses first
  const res = await adapter.execute({ kind: 'key', keys: 'Ctrl+S' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, false);
  assert.equal((await state()).log.inputs.length, 0);
  await adapter.detach();
});

// ---- Blocked capture, missing accessibility ----

test('blocked capture still works through accessible controls and reports it', async () => {
  const { adapter, set } = await attached();
  await set({ captureBlocked: true, controls: [{ ref: 'e1', role: 'button', name: '', enabled: true, actions: ['invoke'], bounds: { x: 120, y: 110, width: 60, height: 30 } }] });
  const obs = await adapter.observe();
  assert.equal(obs.captureBlocked, true);
  assert.equal(obs.image, undefined);
  assert.match(obs.controls[0].name, /^Unlabeled button at 20,10$/);
  await adapter.detach();
});

test('blocked capture with no accessible controls is not driven', async () => {
  const { adapter, set } = await attached();
  await set({ captureBlocked: true, controls: [] });
  await assert.rejects(adapter.observe(), /blocked_capture/);
  await adapter.detach();
});

test('missing accessibility controls fall back to a window target with a cropped image', async () => {
  const { adapter, set } = await attached();
  await set({ controls: [] });
  const obs = await adapter.observe();
  assert.equal(obs.controls.length, 1);
  assert.equal(obs.controls[0].ref, 'w0');
  assert.equal(typeof obs.image, 'string');
  let res = await adapter.execute({ kind: 'click', targetRef: 'w0' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'no_accessible_target');
  res = await adapter.execute({ kind: 'key', keys: 'Ctrl+S' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, true);
  await adapter.detach();
});

test('unlabeled controls get an image and a positional name', async () => {
  const { adapter, set } = await attached();
  await set({ controls: [
    { ref: 'e1', role: 'button', name: '', enabled: true, actions: ['invoke'], bounds: { x: 120, y: 110, width: 60, height: 30 } },
    { ref: 'e2', role: 'button', name: 'OK', enabled: true, actions: ['invoke'], bounds: { x: 220, y: 110, width: 60, height: 30 } },
  ] });
  const obs = await adapter.observe();
  assert.equal(typeof obs.image, 'string');
  assert.ok(obs.controls.some((c) => /^Unlabeled/.test(c.name)));
  await adapter.detach();
});

// ---- Dialogs and elevation ----

test('an unexpected modal dialog pauses and refuses input', async () => {
  const { adapter, set, lost } = await attached();
  await set({ blocked: true });
  await assert.rejects(adapter.observe(), /unexpected_dialog/);
  assert.deepEqual(lost, ['unexpected_dialog']);
  await adapter.detach();
});

test('a standard dialog owned by the app is shown in the title and in the hash', async () => {
  const { adapter, set } = await attached();
  const a = await adapter.observe();
  await set({ dialogs: [{ hwnd: '2002', title: 'Save As', class: '#32770' }], active: '2002' });
  const b = await adapter.observe();
  assert.match(b.title, /dialog: Save As/);
  assert.notEqual(a.stateHash, b.stateHash);
  await adapter.detach();
});

test('an elevated target is refused at attach', async () => {
  const adapter = createDesktopAdapter({
    createHelper: () => createHelperClient({ spawnProc: () => spawn(process.execPath, [FAKE], { stdio: 'pipe', env: { ...process.env, FAKE_ELEVATED: '1' } }) }),
    sleep: () => Promise.resolve(), selfPid: 1,
  });
  await assert.rejects(adapter.attach(TARGET), /elevated/);
  await adapter.detach();
});

test('elevation appearing mid task fires onLost and stops input', async () => {
  const { adapter, set, lost, state } = await attached();
  const obs = await adapter.observe();
  await set({ elevated: true });
  const res = await adapter.execute({ kind: 'key', keys: 'Ctrl+S' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'elevated');
  assert.ok(lost.includes('elevated'));
  assert.equal((await state()).log.inputs.length, 0);
  await adapter.detach();
});

// ---- Helper crash ----

test('helper crash during input is reported as uncertain and fires onLost', async () => {
  const { adapter, set, lost } = await attached();
  const obs = await adapter.observe();
  await set({ crashOnInput: true });
  const res = await adapter.execute({ kind: 'type', targetRef: 'e1', text: 'abc' }, { expectStateHash: obs.stateHash });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'uncertain');
  assert.ok(lost.includes('helper_crashed'));
  await adapter.detach();
});

test('helper crash while idle fires onLost', async () => {
  const { adapter, set, lost } = await attached();
  await set({}, { crashNow: true }).catch(() => {});
  await tick(150);
  assert.ok(lost.includes('helper_crashed'));
  await adapter.detach();
});

test('a helper that stops answering is killed and reported', async () => {
  const { adapter, set, lost } = await attached({ inputTimeoutMs: 400 });
  const obs = await adapter.observe();
  await set({ hangOnInput: true });
  const res = await adapter.execute({ kind: 'key', keys: 'Ctrl+S' }, { expectStateHash: obs.stateHash });
  assert.equal(res.error, 'uncertain');
  assert.equal(lost.length, 1);
  assert.match(lost[0], /helper_(crashed|timeout)/);
  await adapter.detach();
});

// ---- Stop ----

test('detach during typing cancels the rest of the input and closes the helper', async () => {
  const { adapter, set, clients } = await attached();
  const obs = await adapter.observe();
  await set({ slowTypeMs: 30 });
  const text = 'x'.repeat(100);
  const running = adapter.execute({ kind: 'type', targetRef: 'e1', text }, { expectStateHash: obs.stateHash });
  await tick(150);
  await adapter.detach();
  const res = await running;
  assert.equal(res.ok, false);
  assert.equal(res.error, 'detached');
  assert.equal(clients[0].closed, true);
  assert.equal(clients[0].running, false);
  const after = await adapter.execute({ kind: 'key', keys: 'Ctrl+S' }, { expectStateHash: obs.stateHash });
  assert.equal(after.ok, false);
});

// ---- Controller and gate integration ----

test('controller drives the desktop adapter end to end and Stop prevents further input', async () => {
  const clients = [];
  const adapter = createDesktopAdapter({
    createHelper: () => { const c = createHelperClient({ spawnProc: spawnFake }); clients.push(c); return c; },
    sleep: () => Promise.resolve(), selfPid: 1,
  });
  const script = [
    { ok: true, action: { kind: 'type', targetRef: 'e1', text: 'REF-77' }, risk: 'write', reason: 'enter', control: { name: 'Text editor' } },
    { ok: true, action: { kind: 'key', keys: 'Ctrl+S' }, risk: 'write', reason: 'save', control: null },
    { ok: true, action: { kind: 'done' }, risk: 'read', reason: 'saved' },
  ];
  const approvals = [];
  const c = createTaskController({
    createAdapter: async () => adapter,
    proposeNext: async () => script.shift(),
    requestApproval: async (req) => { approvals.push(req.operation); return { decision: 'approved', id: 'a' }; },
    resolveApproval: () => {},
  });
  const r = await c.start({ mode: 'desktop', target: TARGET, goal: 'save ref', source: 'text', chatId: 'c' });
  assert.equal(r.ok, true);
  await c.whenIdle();
  assert.equal(c.getState().state, 'done');
  assert.deepEqual(approvals, ['desktop.type', 'desktop.key']);
  assert.equal(clients[0].closed, true);   // finished task closes the helper
});

test('turning the desktop gate off stops the task, closes helpers and keeps nothing running', async () => {
  const gates = createFlowGates({ initial: { desktop: true } });
  const control = createDesktopControl({ spawnProc: spawnFake, selfPid: 1, isGateOn: () => gates.isOn('desktop') });
  let gate;
  const c = createTaskController({
    createAdapter: async () => control.createAdapter(),
    proposeNext: async () => new Promise((r) => { gate = r; }),
    requestApproval: async () => ({ decision: 'approved', id: 'a' }),
    resolveApproval: () => {},
    isGateOn: (m) => gates.isOn(m),
  });
  gates.subscribe((name, on) => { c.onGateChange(name, on); if (name === 'desktop' && !on) control.shutdown(); });
  assert.equal((await c.start({ mode: 'desktop', target: TARGET, goal: 'g', chatId: 'c' })).ok, true);
  await tick(100);
  assert.equal(control.helperCount, 1);
  gates.set('desktop', false);
  assert.equal(c.getState().state, 'stopped');
  await tick(1200);
  assert.equal(control.helperCount, 0);
  gate?.({ ok: true, action: { kind: 'wait' }, risk: 'read' });
  assert.throws(() => control.createAdapter(), /off/);
});

test('window listing hides Flow itself and shows process and elevation', async () => {
  const control = createDesktopControl({ spawnProc: spawnFake, selfPid: 9, isGateOn: () => true });
  const r = await control.listWindows();
  assert.equal(r.ok, true);
  assert.equal(r.windows.length, 1);
  assert.deepEqual(Object.keys(r.windows[0]).sort(), ['elevated', 'id', 'minimized', 'process', 'title']);
  assert.equal(control.helperCount, 0);
  const off = createDesktopControl({ spawnProc: spawnFake, isGateOn: () => false });
  assert.equal((await off.listWindows()).ok, false);
});

test('a missing helper surfaces as a clean failure, not a hang', async () => {
  const control = createDesktopControl({ spawnProc: () => { throw Object.assign(new Error('x'), { code: 'helper_unavailable' }); }, isGateOn: () => true });
  const r = await control.listWindows();
  assert.equal(r.ok, false);
  const a = control.createAdapter();
  await assert.rejects(a.attach(TARGET));
});
