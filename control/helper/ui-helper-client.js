'use strict';

// Talks to ui-helper.exe: one JSON object per line over stdio, every request has an id.
// A crash, a timeout or a closed pipe rejects pending requests with a coded error and fires onExit,
// so the adapter can stop. This file never logs request or reply bodies.
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CSC_CANDIDATES = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
];

function codedError(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

// Compiles ui-helper.cs next to userData when the exe is missing or older than the source.
function ensureHelperCompiled({ csPath, exePath }) {
  if (!fs.existsSync(csPath)) return null;
  try {
    if (fs.existsSync(exePath) && fs.statSync(exePath).mtimeMs >= fs.statSync(csPath).mtimeMs) return exePath;
    const csc = CSC_CANDIDATES.find((p) => fs.existsSync(p));
    if (!csc) return null;
    const wpf = path.join(path.dirname(csc), 'WPF');
    fs.mkdirSync(path.dirname(exePath), { recursive: true });
    execFileSync(csc, [
      '/nologo', '/target:exe', '/optimize+',
      '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
      `/r:${path.join(wpf, 'UIAutomationClient.dll')}`,
      `/r:${path.join(wpf, 'UIAutomationTypes.dll')}`,
      `/r:${path.join(wpf, 'WindowsBase.dll')}`,
      `/out:${exePath}`,
      csPath,
    ], { windowsHide: true, timeout: 30000 });
    return fs.existsSync(exePath) ? exePath : null;
  } catch {
    return null;
  }
}

// spawnProc: () => ChildProcess with piped stdio. Injected in tests.
function createHelperClient({ spawnProc, timeoutMs = 10000 } = {}) {
  if (typeof spawnProc !== 'function') throw new TypeError('spawnProc is required');
  let proc = null;
  let buf = '';
  let closed = false;
  const pending = new Map();
  const exitCbs = [];

  function failAll(err) {
    for (const [id, p] of pending) { clearTimeout(p.timer); pending.delete(id); p.reject(err); }
  }

  function dead(code, message) {
    const had = proc;
    proc = null;
    failAll(codedError(code, message));
    if (had && !closed) for (const cb of [...exitCbs]) { try { cb(code); } catch {} }
  }

  function start() {
    if (closed) throw codedError('helper_closed');
    if (proc) return proc;
    const p = spawnProc();
    proc = p;
    buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const entry = msg && pending.get(msg.id);
        if (entry) { clearTimeout(entry.timer); pending.delete(msg.id); entry.resolve(msg); }
      }
    });
    p.stdout.on('error', () => {});
    p.stdin.on('error', () => {});
    p.stderr?.on('data', () => {});
    p.on('exit', () => { if (proc === p) dead('helper_crashed', 'The control helper stopped.'); });
    p.on('error', () => { if (proc === p) dead('helper_crashed', 'The control helper could not run.'); });
    return p;
  }

  function request(op, payload = {}, { timeout = timeoutMs } = {}) {
    let p;
    try { p = start(); } catch (e) { return Promise.reject(e); }
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(codedError('helper_timeout', 'The control helper did not answer.'));
        // A helper that stops answering may be mid input. Kill it so nothing else runs.
        try { p.kill(); } catch {}
        if (proc === p) dead('helper_timeout', 'The control helper did not answer.');
      }, timeout);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      try {
        p.stdin.write(`${JSON.stringify({ ...payload, id, op })}\n`);
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(codedError('helper_crashed'));
      }
    });
  }

  // Fire and forget. The helper handles it on its reader thread, so it works during typing.
  function cancel() {
    if (!proc) return;
    try { proc.stdin.write(`${JSON.stringify({ id: 'cancel', op: 'cancel' })}\n`); } catch {}
  }

  async function close() {
    if (closed) return;
    closed = true;
    const p = proc;
    proc = null;
    failAll(codedError('helper_closed'));
    if (!p) return;
    try { p.stdin.write(`${JSON.stringify({ id: 'bye', op: 'shutdown' })}\n`); } catch {}
    await new Promise((resolve) => {
      if (p.exitCode !== null || p.killed) return resolve();
      const t = setTimeout(() => { try { p.kill(); } catch {} resolve(); }, 800);
      t.unref?.();
      p.once('exit', () => { clearTimeout(t); resolve(); });
    });
  }

  return {
    request,
    cancel,
    close,
    onExit(cb) { exitCbs.push(cb); return () => { const i = exitCbs.indexOf(cb); if (i >= 0) exitCbs.splice(i, 1); }; },
    get running() { return !!proc; },
    get closed() { return closed; },
  };
}

// Spawns the compiled helper. Throws when it cannot be built, for example on a machine without .NET.
function createExeSpawner({ csPath, exePath }) {
  return () => {
    const exe = ensureHelperCompiled({ csPath, exePath });
    if (!exe) throw codedError('helper_unavailable', 'The desktop helper is not available.');
    return spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  };
}

module.exports = { createHelperClient, createExeSpawner, ensureHelperCompiled, codedError };
