'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApprovals, hashArgs } = require('../flow-approvals');

function setup(over = {}) {
  const events = [];
  let t = 1000;
  let account = 'u1';
  const approvals = createApprovals({
    send: (e) => events.push(e),
    now: () => t,
    ttlMs: 5 * 60_000,
    getAccount: () => account,
    setTimer: () => ({ unref() {} }),
    clearTimer: () => {},
    ...over,
  });
  const base = {
    chatId: 'c1', callId: 'k1', kind: 'composio', title: 'Send email', app: 'gmail', account: 'u1',
    operation: 'GMAIL_SEND_EMAIL', details: { fields: [] }, exactArgs: { to: 'a@x.com' }, version: 'v1',
  };
  return { approvals, events, base, tick: (ms) => { t += ms; }, setAccount: (a) => { account = a; } };
}

const lastRequest = (events) => [...events].reverse().find((e) => e.type === 'request');

test('one pending id resolves once and a second resolve is a no-op', async () => {
  const { approvals, events, base } = setup();
  const p = approvals.request(base);
  const { id } = lastRequest(events);
  assert.equal(approvals.resolveFromUser(id, 'approved'), true);
  assert.equal(approvals.resolveFromUser(id, 'approved'), false);
  assert.equal(approvals.resolveFromUser(id, 'declined'), false);
  const result = await p;
  assert.equal(result.decision, 'approved');
  assert.equal(result.id, id);
  assert.equal(events.filter((e) => e.type === 'resolved').length, 1);
});

test('decline and unknown decision values never approve', async () => {
  const { approvals, events, base } = setup();
  const p = approvals.request(base);
  const { id } = lastRequest(events);
  assert.equal(approvals.resolveFromUser('nope', 'approved'), false);
  assert.equal(approvals.resolveFromUser(id, 'yes please'), true);
  assert.equal((await p).decision, 'declined');
});

test('request events carry the card but not the exact arguments', () => {
  const { approvals, events, base } = setup();
  void approvals.request({ ...base, exactArgs: { secret: 'TOPSECRET' } });
  const evt = lastRequest(events);
  assert.equal(evt.app, 'gmail');
  assert.equal(evt.account, 'u1');
  assert.equal(evt.operation, 'GMAIL_SEND_EMAIL');
  assert.ok(!JSON.stringify(evt).includes('TOPSECRET'));
});

test('a request expires after the ttl', async () => {
  const { approvals, events, base, tick } = setup();
  const p = approvals.request(base);
  const { id } = lastRequest(events);
  tick(5 * 60_000 + 1);
  approvals.expireDue();
  assert.equal((await p).decision, 'expired');
  assert.equal(approvals.resolveFromUser(id, 'approved'), false);
});

test('approving after expiry resolves as expired, not approved', async () => {
  const { approvals, events, base, tick } = setup();
  const p = approvals.request(base);
  const { id } = lastRequest(events);
  tick(5 * 60_000 + 1);
  assert.equal(approvals.resolveFromUser(id, 'approved'), true);
  assert.equal((await p).decision, 'expired');
});

test('changed arguments for the same call cancel the old request and need a new one', async () => {
  const { approvals, events, base } = setup();
  const first = approvals.request(base);
  const firstId = lastRequest(events).id;
  const second = approvals.request({ ...base, exactArgs: { to: 'evil@x.com' } });
  const secondId = lastRequest(events).id;
  assert.notEqual(firstId, secondId);
  assert.equal((await first).decision, 'cancelled');
  assert.equal(approvals.resolveFromUser(firstId, 'approved'), false);
  assert.equal(approvals.resolveFromUser(secondId, 'approved'), true);
  assert.equal((await second).decision, 'approved');
  assert.notEqual(hashArgs({ to: 'a@x.com' }), hashArgs({ to: 'evil@x.com' }));
  assert.equal(hashArgs({ a: 1, b: 2 }), hashArgs({ b: 2, a: 1 }));
});

test('cancelAll cancels every pending request', async () => {
  const { approvals, base } = setup();
  const a = approvals.request(base);
  const b = approvals.request({ ...base, chatId: 'c2' });
  approvals.cancelAll('sign-out');
  assert.equal((await a).decision, 'cancelled');
  assert.equal((await b).decision, 'cancelled');
  assert.equal(approvals.listPending().length, 0);
});

test('an account change after the card was shown cancels instead of approving', async () => {
  const { approvals, events, base, setAccount } = setup();
  const p = approvals.request(base);
  const { id } = lastRequest(events);
  setAccount('u2');
  approvals.resolveFromUser(id, 'approved');
  assert.equal((await p).decision, 'cancelled');
});

test('chat binding: a resolve for another chat is ignored', async () => {
  const { approvals, events, base } = setup();
  const p = approvals.request(base);
  const { id } = lastRequest(events);
  assert.equal(approvals.resolveFromUser(id, 'approved', { chatId: 'other' }), false);
  assert.equal(approvals.listPending().length, 1);
  assert.equal(approvals.resolveFromUser(id, 'approved', { chatId: 'c1' }), true);
  assert.equal((await p).decision, 'approved');
});

test('an abort signal cancels the request, and an aborted signal never opens a card', async () => {
  const { approvals, events, base } = setup();
  const ctl = new AbortController();
  const p = approvals.request({ ...base, signal: ctl.signal });
  ctl.abort();
  assert.equal((await p).decision, 'cancelled');
  const before = events.length;
  const late = await approvals.request({ ...base, callId: 'k2', signal: ctl.signal });
  assert.equal(late.decision, 'cancelled');
  assert.equal(events.slice(before).filter((e) => e.type === 'request').length, 0);
});

test('legacy trust cannot bypass connected app review', async () => {
  const { approvals, events, base } = setup();
  const noTrust = approvals.request(base);
  approvals.resolveFromUser(lastRequest(events).id, 'approved', { trust: true });
  assert.equal((await noTrust).trust, undefined);
  const withTrust = approvals.request({ ...base, callId: 'k2', canTrust: true });
  approvals.resolveFromUser(lastRequest(events).id, 'approved', { trust: true });
  assert.equal((await withTrust).trust, undefined);
});

test('the module exposes no way for model text to resolve a request', () => {
  const { approvals } = setup();
  assert.deepEqual(Object.keys(approvals).sort(), ['cancelAll', 'cancelChat', 'expireDue', 'listPending', 'request', 'resolveFromUser']);
  assert.throws(() => approvals.request({ ...{}, kind: 'other' }), /Invalid approval kind/);
});

test('desktop and browser step reviews reach preload without an active chat request', async () => {
  const { EventEmitter } = require('node:events');
  const ipcRenderer = new EventEmitter();
  const exposed = {};
  const contextBridge = { exposeInMainWorld: (key, value) => { exposed[key] = value; } };
  const code = require('node:fs').readFileSync(require.resolve('../preload'), 'utf8');
  require('node:vm').runInNewContext(code, { require: () => ({ ipcRenderer, contextBridge }) });
  const received = [];
  exposed.api.onApproval(event => received.push(event));
  const { approvals, base } = setup({ send: evt => ipcRenderer.emit('approval:event', {}, evt) });
  for (const operation of ['desktop.type', 'browser.fill']) {
    const pending = approvals.request({ ...base, chatId: '', operation, kind: 'control' });
    const event = received.at(-1);
    assert.equal(event.operation, operation);
    assert.equal(event.type, 'request');
    approvals.resolveFromUser(event.id, 'approved');
    assert.equal((await pending).decision, 'approved');
    assert.equal(received.at(-1).type, 'resolved');
  }
  ipcRenderer.emit('approval:event', {}, { ...base, type: 'request', requestId: 99 });
  assert.equal(received.length, 4);
});
