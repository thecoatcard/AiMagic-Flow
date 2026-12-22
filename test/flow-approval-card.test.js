'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../flow-approval-card');
const fs = require('node:fs');
const path = require('node:path');

class Node {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.classList = { add: () => {} };
  }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute() {}
  addEventListener() {}
  remove() { this.removed = true; }
}
function fixture(id = 'card-1', callId = 'call-1') {
  const timers = [];
  const doc = { createElement: () => new Node(), createTextNode: text => ({ textContent:text }) };
  const card = create(doc, { id, callId, chatId:'chat-1', kind:'composio', operation:'GMAIL_SEND_EMAIL',
    details: { fields: [], risk:'write' } }, () => {}, {
      schedule: fn => { timers.push(fn); return timers.length; }, cancelSchedule: () => {},
    });
  const status = card.el.children.at(-1);
  return { card, timers, status };
}
test('approved card remains until action completes and then removes itself', () => {
  const { card, timers, status } = fixture();
  card.end('approved');
  assert.match(status.textContent, /waiting for the action result/i);
  assert.equal(card.el.removed, undefined);
  assert.equal(timers.length, 0);
  card.complete('unknown');
  assert.match(status.textContent, /could not be confirmed/i);
  assert.equal(timers.length, 1);
  timers[0]();
  assert.equal(card.el.removed, true);
});
test('declined and expired cards disappear without waiting for an action', () => {
  for (const decision of ['declined', 'expired']) {
    const { card, status, timers } = fixture();
    card.end(decision);
    assert.match(status.textContent, /nothing was sent/i);
    assert.equal(timers.length, 1);
    timers[0]();
    assert.equal(card.el.removed, true);
  }
});
test('renderer correlates completed cards, ignores stale completion and does not dismiss unapproved card', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer.js'), 'utf8');
  const start = src.indexOf('const approvalCards = new Map();');
  const end = src.indexOf('window.api.onApproval?.(', start);
  assert.ok(start >= 0 && end > start);
  const factory = new Function('chatActivity', src.slice(start, end) + '\nreturn { approvalCards, settleApproval };');
  const { approvalCards, settleApproval } = factory(() => {});
  const a = fixture('a', 'call-1'), b = fixture('b', 'call-2');
  approvalCards.set('a', a.card); approvalCards.set('b', b.card);
  const event = { type:'completed', chatId:'chat-1', callId:'call-1', kind:'composio', status:'done' };
  settleApproval(approvalCards, event);
  assert.equal(approvalCards.size, 2, 'premature completion cannot retire a pending review');
  settleApproval(approvalCards, { type:'resolved', id:'a', decision:'approved' });
  settleApproval(approvalCards, { ...event, chatId:'other' });
  assert.equal(approvalCards.size, 2);
  settleApproval(approvalCards, event);
  assert.equal(approvalCards.has('a'), false);
  assert.equal(approvalCards.has('b'), true);
  assert.equal(a.timers.length, 1);
  assert.equal(b.timers.length, 0);
});
