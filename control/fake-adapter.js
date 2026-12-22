'use strict';

// In-memory adapter for tests. Follows the Adapter shape in contract section 5.
function createFakeAdapter({ kind = 'browser', targetId = 'tab-1', label = 'Fake tab', controls = [], url = 'https://example.test/', title = 'Example', process: proc } = {}) {
  let version = 1;
  let attached = false;
  let currentTarget = targetId;
  let current = { controls: controls.map((c) => ({ ...c })), url, title };
  const lostCallbacks = [];
  const adapter = {
    kind,
    executed: [],
    observed: 0,
    detachCount: 0,
    // Test hooks.
    beforeExecute: null,       // async (action) => void, can hold a step open
    nextResults: [],           // queued overrides for execute results
    observeError: null,

    async attach(target) {
      attached = true;
      return { targetId: currentTarget, label: target?.label || label };
    },
    async observe() {
      adapter.observed += 1;
      if (adapter.observeError) throw adapter.observeError;
      if (!attached) throw new Error('not attached');
      return {
        targetId: currentTarget,
        stateHash: `h${version}`,
        title: current.title,
        url: kind === 'browser' ? current.url : undefined,
        process: kind === 'desktop' ? (proc || 'app.exe') : undefined,
        controls: current.controls.map((c) => ({ ...c })),
      };
    },
    async execute(action, { expectStateHash } = {}) {
      if (adapter.beforeExecute) await adapter.beforeExecute(action);
      if (!attached) return { ok: false, stateHash: `h${version}`, changed: false, error: 'detached' };
      if (expectStateHash !== `h${version}`) return { ok: false, stateHash: `h${version}`, changed: false, error: 'state_changed' };
      const queued = adapter.nextResults.shift();
      if (queued) {
        adapter.executed.push(action);
        if (queued.changed) version += 1;
        return { stateHash: `h${version}`, ...queued };
      }
      adapter.executed.push(action);
      const changed = action.kind !== 'wait' && action.kind !== 'scroll';
      if (changed) version += 1;
      return { ok: true, stateHash: `h${version}`, changed };
    },
    async detach() {
      adapter.detachCount += 1;
      attached = false;
    },
    onLost(cb) {
      lostCallbacks.push(cb);
      return () => { const i = lostCallbacks.indexOf(cb); if (i >= 0) lostCallbacks.splice(i, 1); };
    },

    // Test controls.
    setControls(next, meta = {}) { current = { ...current, ...meta, controls: next.map((c) => ({ ...c })) }; version += 1; },
    changeTarget(id) { currentTarget = id; version += 1; },
    lose(reason = 'closed') { for (const cb of [...lostCallbacks]) cb(reason); },
    get version() { return version; },
  };
  return adapter;
}

module.exports = { createFakeAdapter };
