'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validatePlanGraph,
  createScopedCheckpointStore,
  mergeSectionOutputs,
  runArtifactPlan,
} = require('../artifact-orchestrator');

const makeTask = (id, dependsOn = [], extra = {}) => ({
  id,
  kind: 'synthesis',
  dependsOn,
  scope: { topic: id },
  acceptance: { minWords: 10 },
  immutableConstraints: { citations: true },
  provenance: { source: 'test' },
  ...extra,
});

function memoryAdapter() {
  const map = new Map();
  return {
    map,
    async get(k) { return map.has(k) ? map.get(k) : null; },
    async put(k, v) { map.set(k, v); },
    async remove(k) { map.delete(k); },
  };
}

test('(a) happy DAG executes parallel level and assembles in deterministic order', async () => {
  const plan = {
    tasks: [
      makeTask('a'),
      makeTask('b'),
      makeTask('c', ['a', 'b'], { kind: 'assemble' }),
    ],
  };
  const graph = validatePlanGraph(plan);
  assert.deepEqual(graph.levels, [['a', 'b'], ['c']]);

  let published = null;
  const result = await runArtifactPlan({
    plan,
    maxConcurrency: 2,
    executeTask: async task => {
      if (task.id === 'a') await new Promise(r => setTimeout(r, 20));
      return { sections: [{ heading: `Heading ${task.id}`, paragraphs: [`Body ${task.id}`] }] };
    },
    publish: async assembled => {
      published = assembled;
      return { fileId: 'file-1' };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.published.fileId, 'file-1');
  assert.deepEqual(
    published.sections.map(s => s.heading),
    ['Heading a', 'Heading b', 'Heading c']
  );
});

test('(b) rejects invalid deps, self-dep, cycle, depth > maxDepth, and disallowed kinds', () => {
  assert.throws(
    () => validatePlanGraph({ tasks: [makeTask('a'), makeTask('a')] }),
    e => e.code === 'PLAN_INVALID' && /Duplicate/.test(e.message)
  );
  assert.throws(
    () => validatePlanGraph({ tasks: [makeTask('a', ['missing'])] }),
    e => e.code === 'PLAN_INVALID' && /missing/.test(e.message)
  );
  assert.throws(
    () => validatePlanGraph({ tasks: [makeTask('a', ['a'])] }),
    e => e.code === 'PLAN_INVALID' && /itself/.test(e.message)
  );
  assert.throws(
    () => validatePlanGraph({ tasks: [makeTask('a', ['b']), makeTask('b', ['a'])] }),
    e => e.code === 'PLAN_INVALID' && /Cycle/.test(e.message)
  );
  assert.throws(
    () => validatePlanGraph({ tasks: [makeTask('a'), makeTask('b', ['a']), makeTask('c', ['b']), makeTask('d', ['c'])] }, { maxDepth: 2 }),
    e => e.code === 'PLAN_INVALID' && /depth/.test(e.message)
  );
  for (const badKind of ['write', 'external', 'tool', 'shell']) {
    assert.throws(
      () => validatePlanGraph({ tasks: [makeTask('a', [], { kind: badKind })] }),
      e => e.code === 'PLAN_INVALID' && /disallowed kind/.test(e.message)
    );
  }
  assert.throws(
    () => validatePlanGraph({ tasks: Array.from({ length: 25 }, (_, i) => makeTask(`t${i}`)) }, { maxTasks: 24 }),
    e => e.code === 'PLAN_INVALID' && /maxTasks/.test(e.message)
  );
});

test('(c) first-task and late-task partial failures resume without rerunning validated siblings', async () => {
  const adapter = memoryAdapter();
  const makeStore = () => createScopedCheckpointStore(adapter, {
    accountKey: 'acct-1',
    promptHash: 'hash-1',
    runId: 'run-1',
  });
  const plan = { tasks: [makeTask('t1'), makeTask('t2'), makeTask('t3')] };

  // First run: t1 fails permanently, t2 succeeds (should be checkpointed).
  const run1Calls = [];
  let published = false;
  await assert.rejects(
    runArtifactPlan({
      plan,
      maxConcurrency: 2,
      maxRetries: 0,
      checkpointStore: makeStore(),
      executeTask: async task => {
        run1Calls.push(task.id);
        if (task.id === 't1') throw Object.assign(new Error('boom'), { code: 'TASK_FAILED' });
        return { sections: [{ heading: task.id, paragraphs: [`p-${task.id}`] }] };
      },
      publish: async () => { published = true; },
    }),
    e => e.code === 'TASK_FAILED'
  );
  assert.equal(published, false);
  assert.ok(run1Calls.includes('t2'));

  // Second run: t1 succeeds, t2 MUST be reused from checkpoint, t3 fails late.
  const run2Calls = [];
  await assert.rejects(
    runArtifactPlan({
      plan,
      maxConcurrency: 1,
      maxRetries: 0,
      checkpointStore: makeStore(),
      executeTask: async task => {
        run2Calls.push(task.id);
        if (task.id === 't3') throw Object.assign(new Error('late boom'), { code: 'TASK_FAILED' });
        return { sections: [{ heading: task.id, paragraphs: [`p-${task.id}`] }] };
      },
      publish: async () => { published = true; },
    }),
    e => e.code === 'TASK_FAILED'
  );
  assert.equal(published, false);
  assert.equal(run2Calls.includes('t2'), false, 'validated sibling t2 must not rerun');
  assert.ok(run2Calls.includes('t1'));
  assert.ok(run2Calls.includes('t3'));

  // Third run: only t3 runs; t1 and t2 are reused; checkpoint cleared on publish.
  const run3Calls = [];
  const res = await runArtifactPlan({
    plan,
    maxConcurrency: 1,
    maxRetries: 0,
    checkpointStore: makeStore(),
    executeTask: async task => {
      run3Calls.push(task.id);
      return { sections: [{ heading: task.id, paragraphs: [`p-${task.id}`] }] };
    },
    publish: async assembled => {
      published = true;
      return assembled.sections.map(s => s.heading);
    },
  });
  assert.deepEqual(run3Calls, ['t3']);
  assert.equal(res.metrics.resumedTasks, 2);
  assert.deepEqual(res.published, ['t1', 't2', 't3']);
  assert.equal(await makeStore().read(), null, 'checkpoint must be cleared after publish');
});

test('(d) split recovery on truncated/oversized replaces failed task in order without rerunning siblings', async () => {
  const plan = {
    tasks: [
      makeTask('s1'),
      makeTask('s2'),
      makeTask('final', ['s1', 's2'], { kind: 'assemble' }),
    ],
  };
  const executed = [];
  const result = await runArtifactPlan({
    plan,
    maxConcurrency: 1,
    maxSplits: 2,
    executeTask: async task => {
      executed.push(task.id);
      return { sections: [{ heading: task.id, paragraphs: [`body-${task.id}`] }] };
    },
    validateTask: async task => {
      if (task.id === 's1') return { ok: false, code: 'truncated' };
      return { ok: true };
    },
    splitTask: async task => [
      makeTask(`${task.id}a`, task.dependsOn),
      makeTask(`${task.id}b`, task.dependsOn),
    ],
    publish: async assembled => assembled,
  });

  assert.equal(result.ok, true);
  assert.equal(result.metrics.splits, 1);
  assert.deepEqual(executed, ['s1', 's1a', 's1b', 's2', 'final']);
  assert.deepEqual(
    result.assembled.sections.map(s => s.heading),
    ['s1a', 's1b', 's2', 'final']
  );

  // Also verify oversized triggers split.
  let splitOversized = 0;
  const r2 = await runArtifactPlan({
    plan: { tasks: [makeTask('big')] },
    executeTask: async task => ({ sections: [{ heading: task.id, paragraphs: ['ok'] }] }),
    validateTask: async task => (task.id === 'big' ? { ok: false, code: 'oversized' } : { ok: true }),
    splitTask: async () => {
      splitOversized++;
      return [makeTask('big1'), makeTask('big2')];
    },
    publish: async assembled => assembled,
  });
  assert.equal(splitOversized, 1);
  assert.equal(r2.metrics.splits, 1);
});

test('(e) targeted repair on missing_topic and word_floor re-executes repaired task', async () => {
  const plan = { tasks: [makeTask('r1'), makeTask('r2')] };
  const attempts = { r1: 0, r2: 0 };

  const result = await runArtifactPlan({
    plan,
    maxConcurrency: 1,
    maxRepairs: 2,
    executeTask: async task => {
      attempts[task.id]++;
      return { sections: [{ heading: task.id, paragraphs: [`attempt-${attempts[task.id]}`] }] };
    },
    validateTask: async (task, output) => {
      if (task.id === 'r1' && output.sections[0].paragraphs[0] === 'attempt-1') {
        return { ok: false, code: 'missing_topic' };
      }
      if (task.id === 'r2' && output.sections[0].paragraphs[0] === 'attempt-1') {
        return { ok: false, code: 'word_floor' };
      }
      return { ok: true };
    },
    repairTask: async (task, { code }) => ({ ...task, repairedFor: code }),
    publish: async assembled => assembled,
  });

  assert.equal(result.ok, true);
  assert.equal(result.metrics.repairs, 2);
  assert.deepEqual(attempts, { r1: 2, r2: 2 });
  assert.equal(result.assembled.sections[0].paragraphs[0], 'attempt-2');
  assert.equal(result.assembled.sections[1].paragraphs[0], 'attempt-2');
});

test('(f) stale or mismatched account/prompt/run/version checkpoint is rejected', async () => {
  const adapter = memoryAdapter();
  let clock = 1_000_000;
  const base = createScopedCheckpointStore(adapter, {
    accountKey: 'alice',
    promptHash: 'p1',
    runId: 'r1',
    version: 1,
    ttlMs: 5000,
    now: () => clock,
  });
  await base.saveTask('t1', { sections: [] });
  assert.ok(await base.read());

  const diffAccount = createScopedCheckpointStore(adapter, { accountKey: 'bob', promptHash: 'p1', runId: 'r1', version: 1, now: () => clock });
  const diffPrompt = createScopedCheckpointStore(adapter, { accountKey: 'alice', promptHash: 'p2', runId: 'r1', version: 1, now: () => clock });
  const diffRun = createScopedCheckpointStore(adapter, { accountKey: 'alice', promptHash: 'p1', runId: 'r2', version: 1, now: () => clock });
  const diffVersion = createScopedCheckpointStore(adapter, { accountKey: 'alice', promptHash: 'p1', runId: 'r1', version: 2, now: () => clock });
  assert.equal(await diffAccount.read(), null);
  assert.equal(await diffPrompt.read(), null);
  assert.equal(await diffRun.read(), null);
  assert.equal(await diffVersion.read(), null);

  // Tamper stored record directly for base key to verify read-side guard.
  await adapter.put(base.key, { ...(await adapter.get(base.key)), accountKey: 'evil' });
  assert.equal(await base.read(), null);

  // Restore valid, then expire.
  const fresh = createScopedCheckpointStore(adapter, {
    accountKey: 'alice',
    promptHash: 'p1',
    runId: 'r1',
    version: 1,
    ttlMs: 5000,
    now: () => clock,
  });
  await fresh.saveTask('t1', { sections: [] });
  clock += 5001;
  assert.equal(await fresh.read(), null);
});

test('(g) cancellation and account switch abort cleanly without publishing', async () => {
  const controller = new AbortController();
  let published = false;
  await assert.rejects(
    runArtifactPlan({
      plan: { tasks: [makeTask('a'), makeTask('b', ['a'])] },
      signal: controller.signal,
      executeTask: async task => {
        controller.abort();
        return { sections: [{ heading: task.id, paragraphs: ['x'] }] };
      },
      publish: async () => { published = true; },
    }),
    e => e.code === 'CANCELLED'
  );
  assert.equal(published, false);

  let current = true;
  await assert.rejects(
    runArtifactPlan({
      plan: { tasks: [makeTask('a'), makeTask('b', ['a'])] },
      isScopeCurrent: () => current,
      executeTask: async task => {
        current = false;
        return { sections: [{ heading: task.id, paragraphs: ['x'] }] };
      },
      publish: async () => { published = true; },
    }),
    e => e.code === 'SCOPE_CHANGED'
  );
  assert.equal(published, false);
});

test('(g2) cancellation retains validated durable checkpoints for explicit resume', async () => {
  const adapter = memoryAdapter();
  const cp = createScopedCheckpointStore(adapter, { accountKey: 'a', promptHash: 'p', runId: 'cancel-run' });
  const controller = new AbortController();
  await assert.rejects(
    runArtifactPlan({
      plan: { tasks: [makeTask('t1'), makeTask('t2', ['t1'])] },
      checkpointStore: cp,
      signal: controller.signal,
      executeTask: async task => {
        if (task.id === 't2') controller.abort();
        return { sections: [{ heading: task.id, paragraphs: ['saved'] }] };
      },
      publish: async () => assert.fail('must not publish on cancel'),
    }),
    e => e.code === 'CANCELLED' && e.retainedCheckpoint === true
  );
  const retained = await cp.read();
  assert.ok(retained);
  assert.ok(retained.completed.t1);
  assert.equal(retained.completed.t2, undefined);
});

test('(h) quota (429), timeout, and unknown_delivery persist paused state with no blind replay', async () => {
  for (const [label, err] of [
    ['quota', Object.assign(new Error('Too many requests'), { status: 429 })],
    ['timeout', Object.assign(new Error('Timed out'), { code: 'TIMEOUT' })],
    ['unknown_delivery', Object.assign(new Error('Outcome unknown'), { code: 'unknown_delivery' })],
  ]) {
    const adapter = memoryAdapter();
    const store = createScopedCheckpointStore(adapter, {
      accountKey: 'acct',
      promptHash: 'ph',
      runId: `run-${label}`,
    });
    let calls = 0;
    let published = false;
    await assert.rejects(
      runArtifactPlan({
        plan: { tasks: [makeTask('t1')] },
        checkpointStore: store,
        maxRetries: 3,
        executeTask: async () => {
          calls++;
          throw err;
        },
        publish: async () => { published = true; },
      }),
      e => e.code === label && e.paused === true && e.completedCount === 0 && e.metrics.calls === 1
    );
    assert.equal(calls, 1, `${label} must not replay`);
    assert.equal(published, false);
    const saved = await store.read();
    assert.equal(saved.paused.code, label);
    await assert.rejects(runArtifactPlan({
      plan:{tasks:[makeTask('t1')]},checkpointStore:store,
      executeTask:async()=>assert.fail('unreconciled pause must never dispatch'),
      publish:async()=>assert.fail('unreconciled pause must never publish'),
    }),e=>e.paused===true&&e.code===label);
    const recovered=await runArtifactPlan({
      plan:{tasks:[makeTask('t1')]},checkpointStore:store,
      reconcilePaused:async pause=>pause.code===label,
      executeTask:async()=>({sections:[{heading:'Recovered',paragraphs:['Validated']}]}),
      publish:async assembled=>assembled,
    });
    assert.equal(recovered.ok,true);
  }
});

test('(i) atomic no-publish on incomplete output and checkpoint preserved if publish fails', async () => {
  const adapter = memoryAdapter();
  const store = createScopedCheckpointStore(adapter, {
    accountKey: 'acct',
    promptHash: 'ph',
    runId: 'pub-fail',
  });
  await assert.rejects(
    runArtifactPlan({
      plan: { tasks: [makeTask('t1')] },
      checkpointStore: store,
      executeTask: async () => ({ sections: [{ heading: 'H', paragraphs: ['P'] }] }),
      publish: async () => { throw new Error('disk full'); },
    }),
    /disk full/
  );
  assert.ok(await store.read(), 'checkpoint must NOT be cleared if publish fails');
});

test('(j) mergeSectionOutputs preserves repeated-heading blocks and legacy fields without dropping content', () => {
  const blocksMerged = mergeSectionOutputs([
    { sections: [{ heading: 'Overview', blocks: [{ kind: 'prose', text: 'First' }, { kind: 'prose', text: 'Dup' }] }] },
    { sections: [{ heading: 'overview!', blocks: [{ kind: 'prose', text: 'Dup' }, { kind: 'code', language: 'js', text: 'const x = 1;' }] }] },
  ]);
  assert.equal(blocksMerged.sections.length, 1);
  assert.deepEqual(blocksMerged.sections[0].blocks, [
    { kind: 'prose', text: 'First' },
    { kind: 'prose', text: 'Dup' },
    { kind: 'code', language: 'js', text: 'const x = 1;' },
  ]);

  const legacyMerged = mergeSectionOutputs([
    { sections: [{ heading: 'Topic A', paragraphs: ['P1'], bullets: ['B1'], tables: [{ headers: ['H'], rows: [['1']] }], diagrams: [{ title: 'D1', steps: ['a', 'b', 'c'] }] }] },
    { sections: [{ heading: 'Topic A', paragraphs: ['P1', 'P2'], bullets: ['B2'], tables: [{ headers: ['H'], rows: [['2']] }], diagrams: [{ title: 'D2', steps: ['x', 'y', 'z'] }] }] },
  ]);
  assert.equal(legacyMerged.sections.length, 1);
  assert.deepEqual(legacyMerged.sections[0].paragraphs, ['P1', 'P2']);
  assert.deepEqual(legacyMerged.sections[0].bullets, ['B1', 'B2']);
  assert.equal(legacyMerged.sections[0].tables.length, 2);
  assert.equal(legacyMerged.sections[0].diagrams.length, 2);
});

test('(k) metrics record real calls, retries, splits, repairs, and p95TaskMs', async () => {
  let seen = 0;
  let clock = 0;
  const result = await runArtifactPlan({
    plan: { tasks: [makeTask('a'), makeTask('b')] },
    maxConcurrency: 1,
    maxRetries: 1,
    backoffMs: 0,
    now: () => {
      clock += 10;
      return clock;
    },
    executeTask: async task => {
      seen++;
      if (task.id === 'a' && seen === 1) throw new Error('transient');
      return { sections: [{ heading: task.id, paragraphs: ['ok'] }] };
    },
    publish: async assembled => assembled,
  });

  assert.equal(result.metrics.calls, 3);
  assert.equal(result.metrics.retries, 1);
  assert.equal(result.metrics.splits, 0);
  assert.equal(result.metrics.repairs, 0);
  assert.equal(result.metrics.taskDurationsMs.length, 3);
  assert.ok(result.metrics.p95TaskMs > 0);
  assert.ok(result.metrics.totalMs >= result.metrics.p95TaskMs);
});

test('(l) maxConcurrency is strictly capped at 2', async () => {
  let active = 0;
  let maxActive = 0;
  const plan = { tasks: ['a', 'b', 'c', 'd', 'e'].map(id => makeTask(id)) };

  await runArtifactPlan({
    plan,
    maxConcurrency: 99,
    executeTask: async task => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 15));
      active--;
      return { sections: [{ heading: task.id, paragraphs: ['ok'] }] };
    },
    publish: async assembled => assembled,
  });

  assert.equal(maxActive, 2);
});
test('parallel sibling completion never erases a paused task or its recovery requirement',async()=>{
 const adapter=memoryAdapter(),store=createScopedCheckpointStore(adapter,{accountKey:'fixture',promptHash:'pause',runId:'run'});
 let bStarted,releaseB;const bGate=new Promise(r=>releaseB=r),started=new Promise(r=>bStarted=r);
 const plan={tasks:[makeTask('a'),makeTask('b')]};
 const work=runArtifactPlan({plan,checkpointStore:store,maxConcurrency:2,maxRetries:0,
   executeTask:async t=>{if(t.id==='b'){bStarted();await bGate;return {sections:[]};}await started;throw Object.assign(Error('unknown'),{code:'OUTCOME_UNKNOWN'});},publish:()=>assert.fail('incomplete publication')});
 const rejected=assert.rejects(work,{code:'unknown_delivery'});await started;
 for(let i=0;i<50;i++){if((await store.read())?.paused)break;await new Promise(r=>setImmediate(r));}
 assert.equal((await store.read()).paused.taskId,'a');releaseB();await rejected;
 const saved=await store.read();assert.equal(saved.paused.taskId,'a');assert.ok(saved.completed.b);
 let calls=0;await assert.rejects(runArtifactPlan({plan,checkpointStore:store,executeTask:async()=>{calls++;return {sections:[]};},publish:()=>null}),{code:'unknown_delivery'});
 assert.equal(calls,0);
});
test('repair budget persists across explicit resume and cannot be reset by another attempt',async()=>{
 const store=createScopedCheckpointStore(memoryAdapter(),{accountKey:'fixture',promptHash:'repair',runId:'run'});
 const p={tasks:[makeTask('a')]};let calls=0,repairs=0;
 const args={plan:p,checkpointStore:store,maxConcurrency:1,maxRetries:0,maxRepairs:1,
  executeTask:async()=>{calls++;return {sections:[]};},
  validateTask:async()=>({ok:false,code:'missing_topic'}),repairTask:async t=>{repairs++;return t;},publish:()=>assert.fail('invalid publication')};
 await assert.rejects(runArtifactPlan(args),{code:'missing_topic'});assert.equal(repairs,1);
 await assert.rejects(runArtifactPlan(args),{code:'missing_topic'});assert.equal(repairs,1,'resume must not refresh the repair allowance');
});
