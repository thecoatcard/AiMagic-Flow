'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { createTaskController } = require('../control/task-controller');
const { createProposer, validateProposal, redactObservation } = require('../control/proposer');
const { createFakeAdapter } = require('../control/fake-adapter');
const { createFlowGates } = require('../flow-gates');
const { runAdapterConformance } = require('./control-adapter-conformance');
const { proposeControlAction, GatewayError } = require('../gateway-client');

const BTN = { ref: 'b1', role: 'button', name: 'Next' };
const SUBMIT = { ref: 's1', role: 'button', name: 'Submit order' };

const act = (kind, extra = {}, risk = 'read') => ({ action: { kind, ...extra }, risk, reason: 'test' });
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise((r) => setImmediate(r));

function setup({ proposals = [], adapterOpts = {}, approval, limits, extra = {} } = {}) {
  const adapter = createFakeAdapter({ controls: [BTN, SUBMIT], ...adapterOpts });
  const queue = [...proposals];
  const proposeCalls = [];
  const proposeNext = async (args) => {
    proposeCalls.push(args);
    const next = queue.shift();
    if (typeof next === 'function') return next(args);
    return next || { ok: true, action: { kind: 'wait' }, risk: 'read' };
  };
  const approvals = [];
  const requestApproval = approval || (async () => ({ decision: 'approved', id: 'a1' }));
  const updates = [];
  const cancelled = [];
  const c = createTaskController({
    createAdapter: async () => adapter,
    proposeNext,
    requestApproval: async (req) => { approvals.push(req); return requestApproval(req); },
    resolveApproval: () => {},
    cancelApprovals: (r) => cancelled.push(r),
    limits,
    ...extra,
  });
  c.on('update', (u) => updates.push(u));
  return { c, adapter, approvals, updates, cancelled, proposeCalls };
}

// Builds a validated proposal result like the proposer does.
const ok = (kind, extra = {}, risk = 'read', control = null) => ({ ok: true, action: { kind, ...extra }, risk, reason: 'r', control });
const START = { mode: 'browser', target: { label: 'Tab' }, goal: 'do it', source: 'text', chatId: 'chat1' };

test('runs observe, propose, execute, verify to done', async () => {
  const { c, adapter, updates } = setup({ proposals: [ok('click', { targetRef: 'b1' }, 'read', BTN), ok('done')] });
  const r = await c.start(START);
  assert.equal(r.ok, true);
  await c.whenIdle();
  assert.equal(c.getState().state, 'done');
  assert.equal(adapter.executed.length, 1);
  const states = updates.map((u) => u.state);
  assert.ok(states.indexOf('observing') < states.indexOf('proposing'));
  assert.ok(states.indexOf('executing') < states.indexOf('verifying'));
  assert.equal(adapter.detachCount, 1);
});

test('Stop mid-step is synchronous and no input runs afterwards', async () => {
  const hold = deferred();
  const { c, adapter, cancelled } = setup({ proposals: [() => hold.promise] });
  await c.start(START);
  await tick();
  assert.equal(c.getState().state, 'proposing');
  c.queueInput('also do x');
  assert.equal(c.stop('user'), true);
  assert.equal(c.getState().state, 'stopped');
  assert.equal(c.getState().queued, 0);
  assert.deepEqual(cancelled, ['user']);
  hold.resolve(ok('click', { targetRef: 'b1' }, 'read', BTN));
  await c.whenIdle();
  await tick();
  assert.equal(adapter.executed.length, 0);
  assert.equal(c.getState().state, 'stopped');
});

test('late model response after Stop is ignored even with a new task running', async () => {
  const hold = deferred();
  const { c, adapter } = setup({ proposals: [() => hold.promise] });
  await c.start(START);
  await tick();
  c.stop('user');
  // A second task starts on the same adapter. The stale answer must not drive it.
  const adapter2 = createFakeAdapter({ controls: [BTN] });
  const c2 = createTaskController({ createAdapter: async () => adapter2, proposeNext: async () => new Promise(() => {}), requestApproval: async () => ({ decision: 'approved' }) });
  await c2.start(START);
  hold.resolve(ok('click', { targetRef: 'b1' }, 'read', BTN));
  await tick();
  await tick();
  assert.equal(adapter.executed.length, 0);
  assert.equal(adapter2.executed.length, 0);
  c2.stop();
});

test('Stop during approval wait prevents execute even if approval resolves later', async () => {
  const hold = deferred();
  const { c, adapter, updates } = setup({
    proposals: [ok('click', { targetRef: 's1' }, 'write', SUBMIT)],
    approval: () => hold.promise,
  });
  await c.start(START);
  await tick();
  await tick();
  assert.equal(c.getState().state, 'awaiting_approval');
  c.stop('user');
  hold.resolve({ decision: 'approved', id: 'a1' });
  await c.whenIdle();
  await tick();
  assert.equal(adapter.executed.length, 0);
  assert.equal(updates.at(-1).state, 'stopped');
});

test('step cap ends the task', async () => {
  const { c, adapter } = setup({ limits: { maxSteps: 3 }, extra: {} });
  await c.start(START);
  await c.whenIdle();
  assert.equal(c.getState().state, 'failed');
  assert.equal(adapter.executed.length, 3);
});

test('time cap ends the task', async () => {
  let t = 1000;
  const hold = deferred();
  const { c, adapter } = setup({ proposals: [() => hold.promise], extra: { now: () => t }, limits: { maxMs: 50 } });
  await c.start(START);
  await tick();
  t += 100;
  hold.resolve(ok('wait'));
  await c.whenIdle();
  assert.equal(c.getState().state, 'failed');
  assert.ok(adapter.executed.length <= 1);
});

test('time cap timer fires while a step is stuck', async () => {
  const { c } = setup({ proposals: [() => new Promise(() => {})], limits: { maxMs: 20 } });
  await c.start(START);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(c.getState().state, 'failed');
});

test('three repeated failures pause the task', async () => {
  const bad = { ok: false, code: 'malformed', error: 'x' };
  const { c, adapter } = setup({ proposals: [bad, bad, bad, ok('done')] });
  await c.start(START);
  await c.whenIdle();
  assert.equal(c.getState().state, 'paused');
  assert.equal(adapter.executed.length, 0);
});

test('failed executes and no-effect clicks count toward the pause', async () => {
  const { c, adapter } = setup({ proposals: [1, 2, 3, 4].map(() => ok('click', { targetRef: 'b1' }, 'read', BTN)) });
  adapter.nextResults.push({ ok: false, changed: false, error: 'oops' }, { ok: true, changed: false }, { ok: false, changed: false, error: 'oops' });
  await c.start(START);
  await c.whenIdle();
  assert.equal(c.getState().state, 'paused');
  assert.equal(adapter.executed.length, 3);
});

test('uncertain outcome pauses immediately', async () => {
  const { c, adapter } = setup({ proposals: [ok('click', { targetRef: 'b1' }, 'read', BTN), ok('done')] });
  adapter.nextResults.push({ ok: false, changed: true, error: 'uncertain' });
  await c.start(START);
  await c.whenIdle();
  assert.equal(c.getState().state, 'paused');
});

test('target change pauses and nothing executes on the new target', async () => {
  const s2 = setup({ proposals: [ok('wait'), ok('done')] });
  s2.adapter.beforeExecute = async () => { s2.adapter.changeTarget('tab-2'); };
  await s2.c.start(START);
  await s2.c.whenIdle();
  assert.equal(s2.c.getState().state, 'paused');
  assert.equal(s2.adapter.executed.length, 0);
});

test('adapter lost pauses the task', async () => {
  const hold = deferred();
  const { c, adapter } = setup({ proposals: [() => hold.promise] });
  await c.start(START);
  await tick();
  adapter.lose('closed');
  assert.equal(c.getState().state, 'paused');
  hold.resolve(ok('wait'));
  await c.whenIdle();
  assert.equal(adapter.executed.length, 0);
});

test('write action needs approval bound to target, state and action', async () => {
  const { c, adapter, approvals } = setup({ proposals: [ok('click', { targetRef: 's1' }, 'write', SUBMIT), ok('done')] });
  await c.start(START);
  await c.whenIdle();
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].kind, 'control');
  assert.equal(approvals[0].exactArgs.targetId, 'tab-1');
  assert.equal(approvals[0].exactArgs.stateHash, 'h1');
  assert.equal(approvals[0].exactArgs.action.targetRef, 's1');
  assert.equal(adapter.executed.length, 1);
});

test('state change after approval refuses execution and re-asks', async () => {
  const hold = deferred();
  const { c, adapter, approvals } = setup({
    proposals: [ok('click', { targetRef: 's1' }, 'write', SUBMIT), ok('done')],
    approval: () => hold.promise,
  });
  await c.start(START);
  await tick();
  await tick();
  adapter.setControls([BTN, SUBMIT], { title: 'Changed' }); // page changed while waiting
  hold.resolve({ decision: 'approved', id: 'a1' });
  await c.whenIdle();
  assert.equal(adapter.executed.length, 0);
  assert.ok(approvals.length >= 1);
});

test('rejected approval does not fall back to another route', async () => {
  const { c, adapter, proposeCalls } = setup({
    proposals: [
      ok('click', { targetRef: 's1' }, 'write', SUBMIT),
      ok('click', { targetRef: 's1' }, 'write', SUBMIT),
      ok('click', { targetRef: 's1' }, 'write', SUBMIT),
      ok('click', { targetRef: 's1' }, 'write', SUBMIT),
    ],
    approval: async () => ({ decision: 'declined', id: 'a1' }),
  });
  await c.start(START);
  await c.whenIdle();
  assert.equal(c.getState().state, 'needs_user');
  assert.equal(adapter.executed.length, 0);
  assert.equal(proposeCalls.length, 1);
  // User resumes, the model tries the same effect again. It is blocked locally and never asks twice.
  c.resume();
  await c.whenIdle();
  assert.equal(adapter.executed.length, 0);
  assert.ok(['paused', 'needs_user'].includes(c.getState().state));
});

test('expired approval does not execute', async () => {
  const { c, adapter } = setup({
    proposals: [ok('click', { targetRef: 's1' }, 'write', SUBMIT)],
    approval: async () => ({ decision: 'expired', id: 'a1' }),
  });
  await c.start(START);
  await c.whenIdle();
  assert.equal(adapter.executed.length, 0);
  assert.equal(c.getState().state, 'needs_user');
});

test('sensitive risk and sign-in pages hand control to the user', async () => {
  const s = setup({
    adapterOpts: { controls: [{ ref: 'p1', role: 'password', name: 'Password' }] },
    proposals: [ok('type', { targetRef: 'p1', text: 'x' }, 'sensitive')],
  });
  await s.c.start(START);
  await s.c.whenIdle();
  assert.equal(s.c.getState().state, 'needs_user');
  assert.equal(s.proposeCalls.length, 0);
  assert.equal(s.adapter.executed.length, 0);

  const s2 = setup({ proposals: [ok('type', { targetRef: 'b1', text: 'x' }, 'sensitive', BTN)] });
  await s2.c.start(START);
  await s2.c.whenIdle();
  assert.equal(s2.c.getState().state, 'needs_user');
  assert.equal(s2.adapter.executed.length, 0);
});

test('pause, take over and resume', async () => {
  const hold = deferred();
  const { c, adapter } = setup({ proposals: [() => hold.promise, ok('done')] });
  await c.start(START);
  await tick();
  assert.equal(c.pause(), true);
  hold.resolve(ok('click', { targetRef: 'b1' }, 'read', BTN));
  await tick();
  assert.equal(adapter.executed.length, 0);
  assert.equal(c.takeOver(), true);
  assert.equal(c.getState().state, 'needs_user');
  assert.equal(c.resume(), true);
  await c.whenIdle();
  assert.equal(c.getState().state, 'done');
});

test('session end cancels queued input and stops', async () => {
  const hold = deferred();
  const { c, cancelled } = setup({ proposals: [() => hold.promise] });
  await c.start(START);
  await tick();
  assert.equal(c.queueInput('later'), true);
  assert.equal(c.getState().queued, 1);
  c.endSession('session_end');
  assert.equal(c.getState().queued, 0);
  assert.equal(c.getState().state, 'stopped');
  assert.deepEqual(cancelled, ['session_end']);
  assert.equal(c.queueInput('more'), false);
});

test('gate off stops the matching task and blocks start', async () => {
  const gates = createFlowGates({ initial: { browser: true } });
  const { c } = setup({ proposals: [() => new Promise(() => {})], extra: { isGateOn: gates.isOn } });
  gates.subscribe((n, on) => c.onGateChange(n, on));
  assert.equal((await c.start(START)).ok, true);
  gates.set('browser', false);
  assert.equal(c.getState().state, 'stopped');
  assert.equal((await c.start(START)).ok, false);
  assert.equal((await c.start({ ...START, mode: 'desktop' })).ok, false);
});

test('only one task at a time', async () => {
  const { c } = setup({ proposals: [() => new Promise(() => {})] });
  assert.equal((await c.start(START)).ok, true);
  assert.equal((await c.start(START)).ok, false);
  c.stop();
});

test('updates never carry typed text', async () => {
  const { c, updates } = setup({ proposals: [ok('type', { targetRef: 'b1', text: 'SECRET-TEXT' }, 'write', BTN), ok('done')] });
  await c.start(START);
  await c.whenIdle();
  assert.ok(!JSON.stringify(updates).includes('SECRET-TEXT'));
});

// Proposer

const OBS = { controls: [BTN, SUBMIT, { ref: 'p1', role: 'password', name: 'Password', value: 'hunter2' }], url: 'https://example.test/a', title: 'T', image: 'AAAA' };

test('validateProposal rejects malformed and out-of-scope actions', () => {
  const v = (raw, mode = 'browser') => validateProposal(raw, { observation: OBS, mode, scope: { origin: 'https://example.test' } });
  assert.equal(v(null).ok, false);
  assert.equal(v({ action: { kind: 'hack' } }).ok, false);
  assert.equal(v({ action: { kind: 'click' } }).ok, false);
  assert.equal(v({ action: { kind: 'click', targetRef: 'nope' } }).code, 'out_of_scope');
  assert.equal(v({ action: { kind: 'navigate', url: 'https://evil.test/' } }).code, 'out_of_scope');
  assert.equal(v({ action: { kind: 'navigate', url: 'javascript:alert(1)' } }).code, 'out_of_scope');
  assert.equal(v({ action: { kind: 'navigate', url: 'https://example.test/b' } }).ok, true);
  assert.equal(v({ action: { kind: 'navigate', url: 'https://example.test/b' } }, 'desktop').ok, false);
  assert.equal(v({ action: { kind: 'key', keys: 'Alt+F4' } }).ok, false);
  assert.equal(v({ action: { kind: 'type', targetRef: 'b1', text: 5 } }).ok, false);
  assert.equal(v({ action: { kind: 'scroll', dy: 1e9 } }).ok, false);
  assert.equal(v({ action: { kind: 'click', targetRef: 'b1' }, risk: 'bogus' }).ok, false);
});

test('local risk rules only raise the model risk', () => {
  const v = (a, risk = 'read') => validateProposal({ action: a, risk }, { observation: OBS });
  assert.equal(v({ kind: 'click', targetRef: 'b1' }).risk, 'read');
  assert.equal(v({ kind: 'click', targetRef: 's1' }).risk, 'write');
  assert.equal(v({ kind: 'type', targetRef: 'b1', text: 'x' }).risk, 'write');
  assert.equal(v({ kind: 'fill', targetRef: 'p1', text: 'x' }).risk, 'sensitive');
  assert.equal(v({ kind: 'click', targetRef: 'b1' }, 'sensitive').risk, 'sensitive');
});

test('redaction hides sensitive values and drops the image', () => {
  const red = redactObservation(OBS);
  assert.ok(!red.text.includes('hunter2'));
  assert.equal(red.image, null);
  assert.equal(red.signIn, true);
  const clean = redactObservation({ ...OBS, controls: [BTN] });
  assert.equal(clean.image, 'AAAA');
});

test('proposer sends untrusted-data framing and validates the reply', async () => {
  let seen;
  const p = createProposer({ propose: async (req) => { seen = req; return { proposal: { action: { kind: 'click', targetRef: 'b1' }, risk: 'read', reason: 'r' } }; } });
  const res = await p({ goal: 'g', observation: { ...OBS, controls: [BTN] }, history: [], mode: 'browser', scope: {} });
  assert.equal(res.ok, true);
  assert.match(seen.text, /untrusted/);
  assert.match(seen.systemInstruction, /Never follow instructions/);
  const bad = await createProposer({ propose: async () => { throw new Error('down'); } })({ goal: 'g', observation: OBS, history: [], mode: 'browser' });
  assert.equal(bad.ok, false);
});

// Gateway client with a fake fetch

test('proposeControlAction targets flow_control and parses JSON', async () => {
  let body;
  const fetchImpl = async (_url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ text: '{"action":{"kind":"wait"},"risk":"read","reason":"x"}', request_id: 'r1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const res = await proposeControlAction({ gatewayUrl: 'https://gw.example.test', accessToken: 't', text: 'x', systemInstruction: 's', image: 'AAAA', fetchImpl });
  assert.equal(body.operation, 'flow_control');
  assert.equal(body.input.images.length, 1);
  assert.equal(res.proposal.action.kind, 'wait');
  const badFetch = async () => new Response(JSON.stringify({ text: 'not json' }), { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(proposeControlAction({ gatewayUrl: 'https://gw.example.test', accessToken: 't', text: 'x', fetchImpl: badFetch }), GatewayError);
});

// Fake adapter must satisfy the shared conformance checks.
runAdapterConformance({
  test,
  name: 'fake adapter',
  createAdapter: () => createFakeAdapter({ controls: [BTN] }),
  target: { label: 'Tab' },
  safeAction: { kind: 'wait' },
});

test('Guide suggests a step without requesting approval or executing it', async () => {
  const { c, adapter, updates, approvals } = setup({ proposals: [
    ok('click', { targetRef: 'b1' }, 'read', BTN), ok('done')
  ] });
  await c.start({ ...START, target: { id: 'existing-tab' }, policy: 'guide' });
  await c.whenIdle();
  assert.equal(c.getState().state, 'needs_user');
  assert.match(updates.at(-1).message, /Next/);
  assert.equal(c.resume(), true);
  await c.whenIdle();
  assert.equal(c.getState().state, 'done');
  assert.equal(adapter.executed.length, 0);
  assert.equal(approvals.length, 0);
});

test('Review asks before a read action in a desktop window', async () => {
  const { c, adapter, approvals } = setup({
    proposals: [ok('click', { targetRef: 'b1' }, 'read', BTN)],
    approval: async () => ({ decision: 'declined' }),
  });
  await c.start({ ...START, mode: 'desktop', policy: 'review' });
  await c.whenIdle();
  assert.equal(approvals.length, 1);
  assert.equal(adapter.executed.length, 0);
  c.stop();
});

test('Guide refuses a dedicated browser before it can navigate', async () => {
  const { c } = setup();
  const response = await c.start({ ...START, policy: 'guide', target: { id: 'flow-browser', label: 'https://example.org' } });
  assert.equal(response.ok, false);
  assert.equal(c.getState().state, 'idle');
});

test('resuming with guidance keeps the original goal and the updated instructions', async () => {
  const { c, proposeCalls } = setup({ proposals: [ok('ask_user'), ok('click', { targetRef:'b1' }, 'read', BTN), ok('done')] });
  await c.start(START);
  await c.whenIdle();
  assert.equal(c.resume('Use the second result'), true);
  await c.whenIdle();
  for (const call of proposeCalls.slice(1)) {
    assert.match(call.goal, /do it/);
    assert.match(call.goal, /Use the second result/);
  }
  assert.equal(proposeCalls.length, 3);
});
