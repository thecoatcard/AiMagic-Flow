'use strict';

// Reusable adapter conformance checks for contract section 5. Phases 5 and 6 call this with their adapter.
// Not a test file by name, so `node --test` does not run it on its own.
//
//   runAdapterConformance({ test, createAdapter, target, safeAction, kind })
//   createAdapter: () => Adapter (fresh each call)
//   target: what attach() receives
//   safeAction: a harmless action valid on the first observation, for example a scroll or a wait
const assert = require('node:assert/strict');

function runAdapterConformance({ test, name = 'adapter', createAdapter, target, safeAction = { kind: 'wait' }, kind }) {
  const t = (title, fn) => test(`${name} conformance: ${title}`, fn);

  t('has the required methods and a valid kind', () => {
    const a = createAdapter();
    assert.ok(['browser', 'desktop'].includes(a.kind));
    if (kind) assert.equal(a.kind, kind);
    for (const m of ['attach', 'observe', 'execute', 'detach', 'onLost']) assert.equal(typeof a[m], 'function', m);
  });

  t('attach returns targetId and label', async () => {
    const a = createAdapter();
    try {
      const res = await a.attach(target);
      assert.equal(typeof res.targetId, 'string');
      assert.ok(res.targetId);
      assert.equal(typeof res.label, 'string');
    } finally { await a.detach(); }
  });

  t('observe returns the agreed shape for the attached target', async () => {
    const a = createAdapter();
    try {
      const { targetId } = await a.attach(target);
      const obs = await a.observe();
      assert.equal(obs.targetId, targetId);
      assert.equal(typeof obs.stateHash, 'string');
      assert.ok(Array.isArray(obs.controls));
      for (const c of obs.controls) {
        assert.equal(typeof c.ref, 'string');
        assert.equal(typeof c.role, 'string');
        assert.equal(typeof c.name, 'string');
      }
      if (obs.image !== undefined) assert.equal(typeof obs.image, 'string');
    } finally { await a.detach(); }
  });

  t('execute refuses when the expected state hash is stale', async () => {
    const a = createAdapter();
    try {
      await a.attach(target);
      const obs = await a.observe();
      const res = await a.execute(safeAction, { expectStateHash: `${obs.stateHash}-stale` });
      assert.equal(res.ok, false);
      assert.equal(typeof res.error, 'string');
    } finally { await a.detach(); }
  });

  t('execute with the current hash returns ok, stateHash and changed', async () => {
    const a = createAdapter();
    try {
      await a.attach(target);
      const obs = await a.observe();
      const res = await a.execute(safeAction, { expectStateHash: obs.stateHash });
      assert.equal(res.ok, true);
      assert.equal(typeof res.stateHash, 'string');
      assert.equal(typeof res.changed, 'boolean');
    } finally { await a.detach(); }
  });

  t('detach is idempotent and blocks later execution', async () => {
    const a = createAdapter();
    await a.attach(target);
    const obs = await a.observe();
    await a.detach();
    await a.detach();
    const res = await a.execute(safeAction, { expectStateHash: obs.stateHash });
    assert.equal(res.ok, false);
  });

  t('onLost accepts a callback without throwing', async () => {
    const a = createAdapter();
    try {
      await a.attach(target);
      a.onLost(() => {});
    } finally { await a.detach(); }
  });
}

module.exports = { runAdapterConformance };
