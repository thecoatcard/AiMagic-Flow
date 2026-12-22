'use strict';

// Desktop control adapter (contract section 5, plan phase 6). Windows only.
// The helper (ui-helper.exe) reads UI Automation, captures ONE window and sends restricted input.
// This file adds the second line of defense: it checks the state hash and the window geometry before
// any request reaches the helper, and the helper verifies window, process, bounds, DPI and foreground
// again before every input. Any mismatch is a refusal, never a retry.
const crypto = require('node:crypto');
const geometry = require('./desktop-geometry');
const { createHelperClient } = require('../helper/ui-helper-client');

const MAX_TEXT = 2000;
const SETTLE_MS = 250;
const INPUT_TIMEOUT_MS = 20000;
const INPUT_KINDS = new Set(['click', 'type', 'fill', 'key', 'scroll']);
// Helper refusals that mean the target is not what was approved. The controller pauses on these.
const TARGET_ERRORS = new Set(['target_changed']);
// Helper refusals that are ordinary failures of one step.
const SOFT_ERRORS = new Set(['stale_ref', 'outside_window', 'occluded', 'disabled', 'no_target', 'action_failed', 'focus_failed', 'sensitive', 'bad_key', 'blocked_key', 'text_too_long', 'unsupported']);

const sleepMs = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

// A numeric handle only. Anything else never reaches the helper.
const parseHwnd = (v) => (typeof v === 'string' || typeof v === 'number') && /^\d{1,19}$/.test(String(v)) ? String(v) : '';

function createDesktopAdapter({ createHelper, sleep = sleepMs, selfPid = process.pid, inputTimeoutMs = INPUT_TIMEOUT_MS } = {}) {
  if (typeof createHelper !== 'function') throw new TypeError('createHelper is required');

  let helper = null;
  let closed = false;
  let attached = false;
  let identity = null;     // { hwnd, pid, process, path, start, title }
  let last = null;         // geometry and hash from the last observation
  let allowActivate = false;
  let lostFired = false;
  let chain = Promise.resolve();
  const lostCbs = [];

  function fireLost(reason) {
    if (closed || lostFired) return;
    lostFired = true;
    allowActivate = true;
    for (const cb of [...lostCbs]) { try { cb(reason); } catch {} }
  }

  const fail = (_unused, error, detail) => ({ ok: false, stateHash: last?.hash || '', changed: false, error, ...(detail ? { detail } : {}) });

  async function call(op, payload, opts) {
    if (closed || !helper) throw Object.assign(new Error('detached'), { code: 'detached' });
    try {
      return await helper.request(op, payload, opts);
    } catch (err) {
      const code = err?.code || 'helper_crashed';
      if (code === 'helper_crashed' || code === 'helper_timeout') fireLost('helper_crashed');
      throw err;
    }
  }

  // One read of the target without a screenshot. Used before and after each input.
  async function snapshot({ image = false } = {}) {
    const r = await call('observe', { hwnd: identity.hwnd, image });
    if (!r.ok) {
      if (r.error === 'lost') fireLost('closed');
      throw Object.assign(new Error(r.error || 'observe_failed'), { code: r.error || 'observe_failed' });
    }
    if (r.pid !== identity.pid || r.process !== identity.process) {
      throw Object.assign(new Error('target_changed'), { code: 'target_changed' });
    }
    if (r.elevated) {
      fireLost('elevated');
      throw Object.assign(new Error('elevated'), { code: 'elevated' });
    }
    return r;
  }

  function buildObservation(r) {
    const win = r.bounds;
    const mons = (r.monitors || []).filter((m) => m && m.bounds);
    const controls = [];
    for (const c of r.controls || []) {
      if (!c || typeof c.ref !== 'string') continue;
      const rel = c.bounds ? geometry.toWindowRelative(c.bounds, win) : undefined;
      const named = typeof c.name === 'string' && c.name.trim() !== '';
      const name = named ? c.name : `Unlabeled ${c.role || 'control'}${rel ? ` at ${rel.x},${rel.y}` : ''}`;
      controls.push({
        ref: c.ref, role: String(c.role || 'control'), name, named,
        ...(typeof c.value === 'string' ? { value: c.value } : {}),
        ...(rel ? { bounds: rel } : {}),
        actions: Array.isArray(c.actions) ? c.actions : [],
        enabled: c.enabled !== false,
        vh: c.vh, vlen: c.vlen,
      });
    }
    const namedActionable = controls.filter((c) => c.named && c.actions.length).length;
    // No accessible controls: expose the whole window so keys, typing and scrolling still have a target.
    if (!controls.length) {
      controls.push({ ref: 'w0', role: 'window', name: String(r.title || 'Window'), named: true, actions: ['focus'], enabled: true });
    }
    const dialogNote = (r.dialogs || []).length ? ` [dialog: ${String(r.dialogs[0].title || 'untitled').slice(0, 60)}]` : '';
    const title = `${String(r.title || '')}${dialogNote}`;
    const hash = sha(JSON.stringify({
      t: title, b: win, d: r.dpi, m: r.monitor?.id, a: r.active,
      c: controls.map((c) => [c.ref, c.role, c.name, c.vh ?? c.value ?? '', c.vlen ?? '', c.enabled, c.actions.length]),
    }));
    return { win, mons, controls, namedActionable, title, hash };
  }

  function remember(r, built) {
    last = {
      hash: built.hash,
      bounds: r.bounds,
      dpi: r.dpi,
      monitor: String(r.monitor?.id ?? ''),
      monitors: built.mons,
      active: String(r.active || identity.hwnd),
      refs: new Set(built.controls.map((c) => c.ref)),
      controls: built.controls,
      foreground: r.foreground !== false,
    };
  }

  const targetId = () => `win:${identity.hwnd}:${identity.pid}`;

  function geometryProblem(r) {
    const v = geometry.validateWindow(r.bounds, (r.monitors || []).filter((m) => m && m.bounds));
    return v.ok ? '' : v.reason;
  }

  return {
    kind: 'desktop',

    async attach(target) {
      const hwnd = parseHwnd(target?.id);
      if (!hwnd) throw new Error('Pick a window first.');
      if (closed) throw new Error('detached');
      helper = createHelper();
      helper.onExit((code) => { attached = false; fireLost(code || 'helper_crashed'); });
      const hello = await helper.request('hello', {});
      if (!hello?.ok) throw new Error('Helper did not start.');
      const a = await helper.request('attach', { hwnd });
      if (!a?.ok) throw new Error(a?.error === 'elevated' ? 'elevated' : 'Window not available.');
      if (a.pid === selfPid) throw new Error('Flow cannot control its own window.');
      identity = { hwnd, pid: a.pid, process: String(a.process || ''), path: String(a.path || ''), start: String(a.start || ''), title: String(a.title || '') };
      // The user picked this window, so bringing it forward is expected. Later steps never do this on their own.
      await helper.request('activate', { hwnd });
      attached = true;
      allowActivate = false;
      return { targetId: targetId(), label: `${identity.title || identity.process}${identity.process ? ` (${identity.process})` : ''}`.slice(0, 120) };
    },

    async observe() {
      if (closed || !attached) throw new Error('not attached');
      let r = await snapshot();
      if (r.foreground === false || r.minimized) {
        if (!allowActivate) { fireLost('focus_lost'); throw new Error('focus_lost'); }
        allowActivate = false;
        await call('activate', { hwnd: identity.hwnd });
        r = await snapshot();
        if (r.foreground === false || r.minimized) { fireLost('focus_lost'); throw new Error('focus_lost'); }
      }
      lostFired = false;
      if (r.blocked) { fireLost('unexpected_dialog'); throw new Error('unexpected_dialog'); }
      const gp = geometryProblem(r);
      if (gp) { fireLost(gp); throw new Error(gp); }

      let built = buildObservation(r);
      const needImage = built.namedActionable < 2 || built.controls.some((c) => !c.named);
      let image;
      let captureBlocked = false;
      if (needImage) {
        const withImage = await snapshot({ image: true });
        if (withImage.image) image = withImage.image;
        else if (withImage.imageError === 'capture_blocked') captureBlocked = true;
        r = withImage;
        built = buildObservation(r);
      }
      // Nothing readable and nothing visible: this is not safe to drive.
      if (captureBlocked && !r.controls?.length) throw new Error('blocked_capture');
      remember(r, built);
      return {
        targetId: targetId(),
        stateHash: built.hash,
        title: built.title,
        process: identity.process,
        controls: built.controls.map(({ ref, role, name, value, bounds }) => ({ ref, role, name, ...(value !== undefined ? { value } : {}), ...(bounds ? { bounds } : {}) })),
        ...(image ? { image } : {}),
        ...(captureBlocked ? { captureBlocked: true } : {}),
      };
    },

    execute(action, { expectStateHash } = {}) {
      // Strictly one input at a time.
      const run = chain.then(() => doExecute(action, expectStateHash), () => doExecute(action, expectStateHash));
      chain = run.catch(() => {});
      return run;
    },

    async detach() {
      if (closed) return;
      closed = true;
      attached = false;
      const h = helper;
      helper = null;
      if (!h) return;
      try { h.cancel(); } catch {}
      try { await h.close(); } catch {}
    },

    onLost(cb) {
      if (typeof cb !== 'function') return () => {};
      lostCbs.push(cb);
      return () => { const i = lostCbs.indexOf(cb); if (i >= 0) lostCbs.splice(i, 1); };
    },
  };

  async function doExecute(action, expectStateHash) {
    if (closed || !attached) return { ok: false, stateHash: last?.hash || '', changed: false, error: 'detached' };
    if (!action || typeof action.kind !== 'string') return fail(null, 'bad_action');
    if (action.kind === 'wait') {
      await sleep(500);
      return closed ? fail(null, 'detached') : { ok: true, stateHash: last?.hash || '', changed: false };
    }
    if (!INPUT_KINDS.has(action.kind)) return fail(null, 'unsupported_action');
    if (typeof expectStateHash !== 'string' || expectStateHash !== last?.hash) return fail(null, 'state_changed');
    if ((action.kind === 'type' || action.kind === 'fill') && (typeof action.text !== 'string' || action.text.length > MAX_TEXT)) return fail(null, 'bad_text');

    // Fresh read right before input. Approval may have taken minutes.
    let fresh;
    try { fresh = await snapshot(); } catch (err) { return mapThrown(err); }
    if (closed) return fail(null, 'detached');
    if (fresh.foreground === false || fresh.minimized) { allowActivate = true; return fail(null, 'target_changed', 'focus'); }
    if (fresh.blocked) return fail(null, 'target_changed', 'unexpected_dialog');
    const gp = geometryProblem(fresh);
    if (gp) return fail(null, 'target_changed', gp);
    const built = buildObservation(fresh);
    if (built.hash !== expectStateHash) return fail(null, 'state_changed');

    let ref = '';
    if (action.targetRef !== undefined && action.targetRef !== null) {
      ref = String(action.targetRef);
      if (!last.refs.has(ref)) return fail(null, 'out_of_scope');
      if (ref === 'w0' && action.kind === 'click') return fail(null, 'no_accessible_target');
    }
    if (action.kind === 'click' && !ref) return fail(null, 'no_target');

    let res;
    try {
      res = await call('input', {
        hwnd: identity.hwnd,
        expect: {
          pid: identity.pid, path: identity.path, start: identity.start,
          bounds: last.bounds, dpi: last.dpi, monitor: last.monitor, active: last.active,
        },
        action: {
          kind: action.kind,
          ...(ref && ref !== 'w0' ? { ref } : {}),
          ...(typeof action.text === 'string' ? { text: action.text } : {}),
          ...(typeof action.keys === 'string' ? { keys: action.keys } : {}),
          ...(Number.isFinite(action.dx) ? { dx: action.dx } : {}),
          ...(Number.isFinite(action.dy) ? { dy: action.dy } : {}),
        },
      }, { timeout: inputTimeoutMs });
    } catch (err) {
      // The helper died or hung during input. We cannot know what was sent.
      if (closed) return fail(null, 'detached');
      return { ok: false, stateHash: last.hash, changed: false, error: 'uncertain' };
    }
    if (closed) return fail(null, 'detached');

    if (!res.ok) {
      if (res.error === 'cancelled') return fail(null, 'detached');
      if (res.error === 'elevated') { fireLost('elevated'); return fail(null, 'elevated'); }
      if (res.error === 'lost') { fireLost('closed'); return fail(null, 'lost'); }
      if (res.error === 'target_changed') {
        if (res.detail === 'focus') allowActivate = true;
        // Some keys may already have been typed before focus moved.
        if (action.kind === 'type' && Number(res.typed) > 0) return fail(null, 'uncertain', 'partial_input');
        return fail(null, 'target_changed', res.detail);
      }
      if (SOFT_ERRORS.has(res.error)) return fail(null, res.error);
      return fail(null, 'failed');
    }

    await sleep(SETTLE_MS);
    if (closed) return fail(null, 'detached');
    // Verify the resulting UI state, not just that input was sent.
    let after;
    try { after = await snapshot(); } catch (err) { return { ok: false, stateHash: last.hash, changed: false, error: err?.code === 'elevated' ? 'elevated' : 'uncertain' }; }
    const nb = buildObservation(after);
    const changed = nb.hash !== expectStateHash;
    remember(after, nb);
    return { ok: true, stateHash: nb.hash, changed };
  }

  function mapThrown(err) {
    const code = err?.code || '';
    if (closed || code === 'detached' || code === 'helper_closed') return fail(null, 'detached');
    if (code === 'elevated') return fail(null, 'elevated');
    if (code === 'lost') return fail(null, 'lost');
    if (code === 'target_changed') return fail(null, 'target_changed');
    if (code === 'helper_crashed' || code === 'helper_timeout') return fail(null, 'lost');
    return fail(null, 'failed');
  }
}

// Owns the helper process for the desktop gate. One shared lister, and one helper per adapter.
function createDesktopControl({ spawnProc, selfPid = process.pid, isGateOn = () => true } = {}) {
  const clients = new Set();
  let lister = null;

  function newClient() {
    const c = createHelperClient({ spawnProc });
    clients.add(c);
    return c;
  }

  return {
    createAdapter() {
      if (!isGateOn()) throw new Error('Desktop control is off.');
      return createDesktopAdapter({ createHelper: newClient, selfPid });
    },
    // Windows the user may pick. Process and elevation come from the helper, Flow's own window is hidden.
    async listWindows() {
      if (!isGateOn()) return { ok: false, error: 'Desktop control is off.', windows: [] };
      try {
        if (!lister || lister.closed) lister = newClient();
        const r = await lister.request('list_windows', { excludePid: selfPid });
        if (!r?.ok) return { ok: false, error: 'Could not list windows.', windows: [] };
        const windows = (r.windows || []).map((w) => ({
          id: String(w.hwnd),
          title: String(w.title || '').slice(0, 120),
          process: String(w.process || ''),
          elevated: w.elevated === true,
          minimized: w.minimized === true,
        }));
        return { ok: true, windows };
      } catch {
        return { ok: false, error: 'The desktop helper is not available.', windows: [] };
      } finally {
        // Keep no idle helper running between picks.
        const l = lister;
        lister = null;
        if (l) { clients.delete(l); l.close().catch(() => {}); }
      }
    },
    // Gate off: close every helper.
    async shutdown() {
      const all = [...clients];
      clients.clear();
      lister = null;
      await Promise.all(all.map((c) => c.close().catch(() => {})));
    },
    get helperCount() { return [...clients].filter((c) => c.running).length; },
  };
}

module.exports = { createDesktopAdapter, createDesktopControl, parseHwnd };
