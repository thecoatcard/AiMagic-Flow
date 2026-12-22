'use strict';

// Feature gates (contract section 6). Every gate defaults to off until its phase passes.
const GATE_NAMES = Object.freeze(['apps', 'liveVoice', 'browser', 'desktop']);

function createFlowGates({ initial = {}, onChange } = {}) {
  const state = {};
  for (const name of GATE_NAMES) state[name] = initial[name] === true;
  const listeners = new Set();
  if (typeof onChange === 'function') listeners.add(onChange);

  function isOn(name) {
    return state[name] === true;
  }

  function set(name, value) {
    if (!GATE_NAMES.includes(name)) return false;
    const next = value === true;
    if (state[name] === next) return next;
    state[name] = next;
    for (const fn of [...listeners]) {
      try { fn(name, next); } catch {}
    }
    return next;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return { isOn, set, subscribe, snapshot: () => ({ ...state }) };
}

// Optional override for local testing, for example AIMAGIC_FLOW_GATES=browser,desktop.
function gatesFromEnv(env = process.env) {
  const out = {};
  for (const name of String(env.AIMAGIC_FLOW_GATES || '').split(',')) {
    const key = name.trim();
    if (GATE_NAMES.includes(key)) out[key] = true;
  }
  return out;
}

const flowGates = createFlowGates({ initial: gatesFromEnv() });

module.exports = { GATE_NAMES, createFlowGates, gatesFromEnv, flowGates };
