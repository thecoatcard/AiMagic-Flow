'use strict';

// Browser adapter (contract section 5). One interface for both browser modes.
// A driver does the page work. The adapter owns the safety rules:
//   - scoped to one authorized page and its origin
//   - every execute re-reads the page and refuses if it changed since the approved observation
//   - refs are rebuilt from role, name and index on every read, so they survive navigation
//   - page text is data only. It is returned to the caller, never acted on here.
//
// Driver shape:
//   open(target)            -> { targetId, label }
//   snapshot()              -> { url, title, controls: [{ role, name, nth, value? }] }   (throws { code: 'lost' } when gone)
//   perform(action, loc)    -> void   loc = { role, name, nth } for actions with a target
//   close()                 -> void
//   onLost(cb)              -> unsubscribe

const crypto = require('node:crypto');
const { originOf } = require('../proposer');

const NEEDS_TARGET = new Set(['click', 'type', 'fill']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hashSnapshot(snap) {
  const body = JSON.stringify([snap.url, snap.title, (snap.controls || []).map((c) => [c.role, c.name, c.nth, c.value ?? ''])]);
  return crypto.createHash('sha1').update(body).digest('hex').slice(0, 16);
}

function createBrowserAdapter({ driver, settleMs = 120, settleTries = 4, wait = sleep, label = 'Browser tab' } = {}) {
  if (!driver) throw new TypeError('driver is required');
  let attached = false;
  let lost = false;
  let origin = null;
  let targetId = '';
  let offDriverLost = null;
  const lostCbs = [];

  function markLost(reason) {
    if (lost) return;
    lost = true;
    for (const cb of [...lostCbs]) { try { cb(reason); } catch {} }
  }

  // Waits until two reads agree, so a page that is still loading is not observed half way.
  async function settled() {
    let prev = await driver.snapshot();
    let h = hashSnapshot(prev);
    for (let i = 1; i < settleTries; i += 1) {
      if (settleMs > 0) await wait(settleMs);
      const next = await driver.snapshot();
      const nh = hashSnapshot(next);
      if (nh === h) return { snap: next, hash: nh };
      prev = next;
      h = nh;
    }
    return { snap: prev, hash: h };
  }

  const offSite = (snap) => !!origin && originOf(snap.url) !== origin;

  function buildControls(snap) {
    const map = new Map();
    const controls = (snap.controls || []).map((c, i) => {
      const ref = `e${i + 1}`;
      map.set(ref, { role: c.role, name: c.name, nth: c.nth });
      const out = { ref, role: String(c.role), name: String(c.name ?? '') };
      if (c.value !== undefined && c.role !== 'password') out.value = String(c.value);
      return out;
    });
    return { controls, map };
  }

  const adapter = {
    kind: 'browser',

    async attach(target) {
      if (attached) return { targetId, label };
      const opened = await driver.open(target || {});
      targetId = String(opened.targetId);
      label = String(opened.label || label).slice(0, 120);
      offDriverLost = driver.onLost?.((reason) => markLost(reason));
      attached = true;
      lost = false;
      const first = await driver.snapshot();
      origin = originOf(first.url); // Stays null on a blank start page. Set on the first real page, then fixed.
      return { targetId, label };
    },

    async observe() {
      if (!attached || lost) throw new Error('not attached');
      const { snap, hash } = await settled();
      if (!origin) origin = originOf(snap.url);
      if (offSite(snap)) {
        // Never show content from another origin to the model.
        return { targetId, stateHash: `off:${hash}`, title: 'Outside the authorized site', controls: [] };
      }
      const { controls } = buildControls(snap);
      return { targetId, stateHash: hash, title: snap.title, url: snap.url, controls };
    },

    async execute(action, { expectStateHash } = {}) {
      if (!attached) return { ok: false, stateHash: '', changed: false, error: 'detached' };
      if (lost) return { ok: false, stateHash: '', changed: false, error: 'lost' };
      let before;
      try { before = await settled(); } catch { markLost('read_failed'); return { ok: false, stateHash: '', changed: false, error: 'lost' }; }
      if (offSite(before.snap)) return { ok: false, stateHash: `off:${before.hash}`, changed: false, error: 'target_changed' };
      if (expectStateHash !== before.hash) return { ok: false, stateHash: before.hash, changed: false, error: 'state_changed' };

      const fail = (error) => ({ ok: false, stateHash: before.hash, changed: false, error });
      const { map } = buildControls(before.snap);
      let loc = null;
      if (NEEDS_TARGET.has(action.kind) || action.targetRef) {
        loc = map.get(action.targetRef);
        if (!loc) return fail('target_not_found');
        if (action.kind === 'fill' || action.kind === 'type') {
          if (loc.role === 'password') return fail('sensitive_field');
        }
      }
      if (action.kind === 'navigate') {
        const dest = originOf(action.url);
        if (!dest || (origin && dest !== origin)) return fail('out_of_scope');
      }
      if (action.kind === 'wait') {
        await wait(Math.min(Math.max(Number(action.ms) || 500, 0), 5000));
        return { ok: true, stateHash: before.hash, changed: false };
      }

      try {
        await driver.perform(action, loc);
      } catch (err) {
        if (err && err.code === 'lost') { markLost('closed'); return fail('lost'); }
        return fail(err && err.code === 'target_not_found' ? 'target_not_found' : 'execute_failed');
      }

      let after;
      try { after = await settled(); } catch { markLost('closed'); return { ok: false, stateHash: before.hash, changed: true, error: 'lost' }; }
      if (offSite(after.snap)) {
        // A redirect or a click led off the authorized origin. Stop here, the controller pauses.
        return { ok: false, stateHash: `off:${after.hash}`, changed: true, error: 'target_changed' };
      }
      return { ok: true, stateHash: after.hash, changed: after.hash !== before.hash };
    },

    // Search helper: fill the first search field and press Enter. Both steps run the normal execute checks.
    async search(query) {
      const obs = await adapter.observe();
      const field = obs.controls.find((c) => (c.role === 'searchbox' || c.role === 'textbox') && /search/i.test(c.name))
        || obs.controls.find((c) => c.role === 'searchbox');
      if (!field) return { ok: false, stateHash: obs.stateHash, changed: false, error: 'target_not_found' };
      const filled = await adapter.execute({ kind: 'fill', targetRef: field.ref, text: String(query).slice(0, 500) }, { expectStateHash: obs.stateHash });
      if (!filled.ok) return filled;
      const obs2 = await adapter.observe();
      const again = obs2.controls.find((c) => c.role === field.role && c.name === field.name);
      return adapter.execute({ kind: 'key', keys: 'Enter', ...(again ? { targetRef: again.ref } : {}) }, { expectStateHash: obs2.stateHash });
    },

    // Clicks a button the user already approved through the controller. Same checks, same single attempt.
    submit(targetRef, expectStateHash) {
      return adapter.execute({ kind: 'click', targetRef }, { expectStateHash });
    },

    async detach() {
      if (!attached) return;
      attached = false;
      try { offDriverLost?.(); } catch {}
      try { await driver.close(); } catch {}
    },

    onLost(cb) {
      lostCbs.push(cb);
      return () => { const i = lostCbs.indexOf(cb); if (i >= 0) lostCbs.splice(i, 1); };
    },
  };
  return adapter;
}

module.exports = { createBrowserAdapter, hashSnapshot };
