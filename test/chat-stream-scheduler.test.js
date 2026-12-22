'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { create, renderInterval } = require('../chat-render-scheduler');

function fakeClock(renderMs = 0) {
  let time = 100, length = 0, id = 0, paints = 0;
  const scheduled = new Map();
  const scheduler = create({
    render: () => { paints++; time += renderMs; },
    getLength: () => length,
    now: () => time,
    schedule: (fn, delay) => { scheduled.set(++id, { fn, delay, at: time + delay }); return id; },
    unschedule: id => scheduled.delete(id),
  });
  const run = () => {
    const next = Array.from(scheduled.entries()).sort((a,b) => a[1].at - b[1].at)[0];
    if (!next) return false;
    scheduled.delete(next[0]);
    time = Math.max(time, next[1].at);
    next[1].fn();
    return true;
  };
  return { scheduler, scheduled, run, setLength: n => length=n, paints: () => paints };
}

test('first partial paint is immediate, bursts coalesce, longer text has bounded cadence', () => {
  const h = fakeClock();
  h.scheduler.request();
  h.scheduler.request();
  assert.equal(h.scheduled.size, 1);
  assert.equal([...h.scheduled.values()][0].delay, 0);
  h.run();
  assert.equal(h.paints(), 1);
  h.setLength(5000);
  for (let i=0;i<30;i++) h.scheduler.request();
  assert.equal(h.scheduled.size, 1);
  assert.equal([...h.scheduled.values()][0].delay, 65);
  h.run();
  assert.equal(h.paints(), 2);
  assert.equal(renderInterval(20000, 0), 100);
});

test('expensive paint adapts to measured cost without unbounded delay', () => {
  const h = fakeClock(80);
  h.scheduler.request(); h.run();
  h.scheduler.request();
  // 160ms start-to-start, minus the previous 80ms cost.
  assert.equal([...h.scheduled.values()][0].delay, 80);
  assert.equal(renderInterval(0, 10000), 180);
});

test('cancel invalidates a callback even if already queued and new reply gets immediate paint', () => {
  const h = fakeClock();
  h.scheduler.request();
  const stale = [...h.scheduled.values()][0].fn;
  h.scheduler.cancel();
  h.scheduler.request();
  stale();
  assert.equal(h.paints(), 0);
  assert.equal(h.scheduled.size, 1);
  assert.equal([...h.scheduled.values()][0].delay, 0);
  h.run();
  assert.equal(h.paints(), 1);
});
