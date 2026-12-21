const test = require('node:test');
const assert = require('node:assert/strict');
const { ActivityModel, formatDuration, summarize, parseSnapshot } = require('../chat-activity.js');

// A clock the test moves by hand, so durations are exact.
function clock(start = 1000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

test('formatDuration covers seconds, minutes and hours', () => {
  assert.equal(formatDuration(0), '<1s');
  assert.equal(formatDuration(999), '<1s');
  assert.equal(formatDuration(1000), '1s');
  assert.equal(formatDuration(12400), '12s');
  assert.equal(formatDuration(59600), '1m');
  assert.equal(formatDuration(65000), '1m 5s');
  assert.equal(formatDuration(120000), '2m');
  assert.equal(formatDuration(3600000), '1h');
  assert.equal(formatDuration(3720000), '1h 2m');
  assert.equal(formatDuration(-5), '');
  assert.equal(formatDuration(NaN), '');
});

test('summarize words each outcome and counts steps', () => {
  assert.equal(summarize('done', 12000, 4), 'Worked for 12s · 4 steps');
  assert.equal(summarize('done', 3000, 1), 'Worked for 3s · 1 step');
  assert.equal(summarize('failed', 5000, 2), 'Failed after 5s · 2 steps');
  assert.equal(summarize('cancelled', 90000, 3), 'Stopped after 1m 30s · 3 steps');
});

test('steps close the previous one and record real durations', () => {
  const now = clock();
  const log = new ActivityModel(now);
  assert.equal(log.step('Preparing your request'), true);
  now.advance(2000);
  assert.equal(log.step('Searching DuckDuckGo'), true);
  now.advance(3500);
  assert.equal(log.step('Writing the response'), true);
  now.advance(1500);
  const snap = log.finish('done');
  assert.equal(snap.outcome, 'done');
  assert.equal(snap.ms, 7000);
  assert.deepEqual(snap.steps.map((s) => [s.label, s.ms, s.status]), [
    ['Preparing your request', 2000, 'done'],
    ['Searching DuckDuckGo', 3500, 'done'],
    ['Writing the response', 1500, 'done'],
  ]);
});

test('the running step has no duration, so nothing shows an elapsed clock while working', () => {
  const now = clock();
  const log = new ActivityModel(now);
  log.step('Preparing your request');
  now.advance(4000);
  const snap = log.snapshot();
  assert.equal(snap.outcome, null);
  assert.equal(snap.ms, null);
  assert.equal(snap.steps[0].ms, null);
  assert.equal(snap.steps[0].status, 'active');
});

test('repeats, blanks and late steps are ignored', () => {
  const log = new ActivityModel(clock());
  assert.equal(log.step('  '), false);
  assert.equal(log.step(null), false);
  assert.equal(log.step('Working'), true);
  assert.equal(log.step('Working'), false);
  assert.equal(log.step('  Working  '), false);
  log.finish('done');
  assert.equal(log.step('Too late'), false);
  assert.equal(log.steps.length, 1);
});

test('failure and cancellation mark the step that was running', () => {
  const failed = new ActivityModel(clock());
  failed.step('A');
  failed.step('B');
  assert.deepEqual(failed.finish('failed').steps.map((s) => s.status), ['done', 'failed']);

  const stopped = new ActivityModel(clock());
  stopped.step('A');
  assert.deepEqual(stopped.finish('cancelled').steps.map((s) => s.status), ['cancelled']);

  const odd = new ActivityModel(clock());
  odd.step('A');
  assert.equal(odd.finish('nonsense').outcome, 'done');
});

test('finish is idempotent', () => {
  const now = clock();
  const log = new ActivityModel(now);
  log.step('A');
  now.advance(1000);
  const first = log.finish('done');
  now.advance(9000);
  assert.deepEqual(log.finish('failed'), first);
});

test('a saved log reads back the same, and only finished logs are saved', () => {
  const now = clock();
  const log = new ActivityModel(now);
  log.step('Preparing your request');
  assert.equal(log.toJSON(), null);
  now.advance(2500);
  log.step('Writing the response');
  now.advance(1000);
  log.finish('done');
  const saved = JSON.parse(JSON.stringify(log.toJSON()));
  const back = parseSnapshot(saved);
  assert.equal(back.outcome, 'done');
  assert.equal(back.ms, 3500);
  assert.deepEqual(back.steps, log.snapshot().steps);
});

test('parseSnapshot rejects data it cannot trust instead of throwing', () => {
  assert.equal(parseSnapshot(null), null);
  assert.equal(parseSnapshot('x'), null);
  assert.equal(parseSnapshot({}), null);
  assert.equal(parseSnapshot({ v: 2, outcome: 'done', steps: [{ label: 'A' }] }), null);
  assert.equal(parseSnapshot({ v: 1, outcome: 'weird', steps: [{ label: 'A' }] }), null);
  assert.equal(parseSnapshot({ v: 1, outcome: 'done', steps: [] }), null);
  assert.equal(parseSnapshot({ v: 1, outcome: 'done', steps: [{ label: '' }] }), null);
  const ok = parseSnapshot({ v: 1, outcome: 'failed', ms: -5, steps: [{ label: 'A', ms: 2000, status: 'failed' }, { label: 'B', ms: 'x', status: 'zzz' }] });
  assert.equal(ok.ms, 2000); // a bad total falls back to the sum of the steps
  assert.deepEqual(ok.steps.map((s) => [s.ms, s.status]), [[2000, 'failed'], [null, 'done']]);
});

test('labels are trimmed and capped', () => {
  const log = new ActivityModel(clock());
  log.step(`  ${'x'.repeat(400)}  `);
  assert.equal(log.steps[0].label.length, 140);
});
