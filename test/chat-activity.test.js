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

const { ToolActivityModel, parseToolSnapshot, parseMetrics, metricText } = require('../chat-activity.js');
const bytesRate = {outputTokens: 64, elapsedMs: 2000, tokensPerSecond: 32};

test('tool-only model tracks distinct IDs once, preserves parallel calls and measured duration', () => {
  const model = new ToolActivityModel();
  assert.equal(model.tool({id:'a', label:'Search web', phase:'start'}),0);
  assert.equal(model.tool({id:'b', label:'Search web', phase:'start'}),1);
  assert.equal(model.tool({id:'a', label:'Duplicate', phase:'start'}),-1);
  assert.equal(model.tool({id:'missing',phase:'finish',status:'done'}),-1);
  assert.equal(model.steps[0].status,'active');
  assert.equal(model.tool({id:'a',label:'Untrusted changed label',phase:'finish',status:'done',durationMs:1450}),0);
  assert.equal(model.tool({id:'a',phase:'finish',status:'failed',durationMs:9000}),-1);
  assert.equal(model.tool({id:'b',phase:'finish',status:'unknown',durationMs:2200}),1);
  assert.deepEqual(model.finish().steps,[{label:'Search web',status:'done',ms:1450},{label:'Search web',status:'unknown',ms:2200}]);
  assert.equal(model.tool({id:'late',label:'Late',phase:'start'}),-1);
});

test('incomplete tool receipts never turn into success or guessed duration', () => {
  for(const [outcome,status] of [['done','unknown'],['failed','unknown'],['cancelled','cancelled']]) {
    const model=new ToolActivityModel();
    model.tool({id:'one',label:'Tool',phase:'start'});
    assert.deepEqual(model.finish(outcome).steps,[{label:'Tool',status,ms:null}]);
  }
  const model=new ToolActivityModel();
  model.tool({id:'a',label:'Tool',phase:'start'});
  model.tool({id:'a',phase:'finish',status:'invalid',durationMs:-1});
  assert.deepEqual(model.finish().steps,[{label:'Tool',status:'unknown',ms:null}]);
});

test('measured output metrics can persist without tools, never on stopped or error turns', () => {
  const now=clock();const noMetrics=new ToolActivityModel(now); now.advance(2710);noMetrics.finish(); assert.deepEqual(noMetrics.toJSON(),{v:2,outcome:'done',steps:[],metrics:null,elapsedMs:2710});
  for(const outcome of ['done','failed','cancelled']) {
    const now=clock();const model = new ToolActivityModel(now); model.setMetrics(bytesRate); now.advance(2050);model.finish(outcome);
    assert.deepEqual(model.toJSON(),{v:2,outcome,steps:[],metrics:outcome==='done'?bytesRate:null,elapsedMs:2050});
  }
  assert.equal(metricText(parseMetrics(bytesRate)),'32 tokens/s');
  assert.equal(parseMetrics({outputTokens:5,elapsedMs:2000,tokensPerSecond:300}),null);
  for(const invalid of [null,{}, {...bytesRate,outputTokens:0},{...bytesRate,elapsedMs:0},{...bytesRate,tokensPerSecond:Infinity}]) assert.equal(parseMetrics(invalid),null);
});

test('tool log restore rejects ambiguous legacy stage logs and malformed metrics', () => {
  assert.equal(parseToolSnapshot({v:1,outcome:'done',steps:[{label:'Preparing your request'}]}),null);
  assert.equal(parseToolSnapshot({v:2,outcome:'done',steps:[],metrics:{outputTokens:2,elapsedMs:0,tokensPerSecond:3}}),null);
  const value={v:2,outcome:'done',steps:[{label:'Search',status:'failed',ms:1024}],metrics:bytesRate};
  assert.deepEqual(parseToolSnapshot(value),{outcome:'done',steps:value.steps,metrics:bytesRate});
});

test('native observed finish-only receipt records no inferred time and ignores duplicate evidence', () => {
  const model = new ToolActivityModel();
  const evidence={id:'native',label:'Google Search',phase:'finish',status:'done'};
  assert.equal(model.tool(evidence),0);
  assert.equal(model.tool(evidence),-1);
  assert.equal(model.tool({...evidence,phase:'start'}),-1);
  assert.deepEqual(model.finish().steps,[{label:'Google Search',status:'done',ms:null}]);
});
test('skill receipt is a distinct completed local event without tool duration',()=>{
 const m=new ToolActivityModel();const skill={id:'skill-anthropic-pptx',label:'Skill selected: PowerPoint',kind:'skill',phase:'finish',status:'done',durationMs:900};
 assert.equal(m.tool({...skill,phase:'start'}),-1);assert.equal(m.tool(skill),0);assert.equal(m.tool(skill),-1);
 m.tool({id:'tool-1',label:'Web search',phase:'start'});m.tool({id:'tool-1',phase:'finish',status:'done',durationMs:100});m.finish();
 assert.deepEqual(parseToolSnapshot(m.toJSON()).steps,[{label:'Skill selected: PowerPoint',kind:'skill',status:'done',ms:null},{label:'Web search',status:'done',ms:100}]);
});

test('measured elapsed survives skill-only, tool-only and zero-tool history with no fabricated durations',()=>{
  const now=clock(),m=new ToolActivityModel(now);assert.equal(m.elapsedMs(),0);assert.equal(m.toJSON(),null);
  now.advance(1200);assert.equal(m.elapsedMs(),1200);m.tool({id:'skill-pdf',label:'Skill selected: PDF',kind:'skill',phase:'finish',status:'done'});
  now.advance(2100);m.tool({id:'tool-1',label:'Read',phase:'start'});now.advance(1800);m.tool({id:'tool-1',phase:'finish',status:'done',durationMs:1800});now.advance(900);
  assert.equal(m.finish().elapsedMs,6000);now.advance(5000);assert.equal(m.finish('cancelled').elapsedMs,6000);
  const saved=parseToolSnapshot(m.toJSON());assert.equal(saved.elapsedMs,6000);assert.equal(saved.steps[0].ms,null);assert.equal(saved.steps[1].ms,1800);
  const legacy={v:2,outcome:'done',steps:[{label:'Tool',ms:1800,status:'done'}]};assert.equal(Object.hasOwn(parseToolSnapshot(legacy),'elapsedMs'),false);
  for(const elapsedMs of [undefined,null,-1,Infinity,NaN,'1000'])assert.equal(parseToolSnapshot({v:2,outcome:'done',steps:[],elapsedMs}),null);
  assert.equal(parseToolSnapshot({v:2,outcome:'done',steps:[],elapsedMs:0}).elapsedMs,0);
});
