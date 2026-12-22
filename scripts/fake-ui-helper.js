'use strict';

// Fake ui-helper.exe for tests. Same stdio protocol: one JSON object per line, every reply echoes "id".
// Extra test-only op "__set" patches the simulated window. "__log" returns what input it received.
const readline = require('node:readline');

const win = {
  hwnd: '1001', pid: 4242, process: 'notepad.exe', path: 'C:\\Windows\\notepad.exe', start: '1',
  title: 'Untitled - Notepad',
  bounds: { x: 100, y: 100, width: 800, height: 600 },
  dpi: 96, monitor: { id: 'm1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, dpi: 96 },
  monitors: [{ id: 'm1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, dpi: 96 }],
  minimized: false, elevated: process.env.FAKE_ELEVATED === '1', foreground: true, foregroundAtInput: true,
  dialogs: [], blocked: false, active: '1001', captureBlocked: false,
  text: '', saved: false,
  controls: null,
  // Behaviors.
  crashOnInput: false, hangOnInput: false, slowTypeMs: 0, helperElevated: false,
};
let cancelled = false;
const log = { inputs: [], typed: '', cancels: 0 };

function defaultControls() {
  return [
    { ref: 'e1', role: 'document', name: 'Text editor', value: win.text, vh: String(win.text.length) + ':' + win.text, vlen: win.text.length, enabled: true, actions: ['value', 'text', 'focus'], bounds: { x: 110, y: 150, width: 780, height: 500 } },
    { ref: 'e2', role: 'button', name: 'Save', enabled: true, actions: ['invoke'], bounds: { x: 120, y: 110, width: 60, height: 30 } },
  ];
}

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function describe() {
  return {
    hwnd: win.hwnd, title: win.title, pid: win.pid, process: win.process, bounds: win.bounds, dpi: win.dpi,
    monitor: win.monitor, minimized: win.minimized, elevated: win.elevated,
  };
}

async function handle(req) {
  const id = req.id;
  switch (req.op) {
    case 'hello': return out({ id, ok: true, version: 1, pid: 1, elevated: win.helperElevated });
    case 'list_windows': return out({ id, ok: true, windows: [describe(), { ...describe(), hwnd: '55', title: 'Self', pid: req.excludePid || 9 }].filter((w) => w.pid !== req.excludePid) });
    case 'attach':
      if (String(req.hwnd) !== win.hwnd) return out({ id, ok: false, error: 'lost' });
      if (win.elevated && !win.helperElevated) return out({ id, ok: false, error: 'elevated' });
      return out({ id, ok: true, ...describe(), path: win.path, start: win.start });
    case 'activate': win.foreground = true; return out({ id, ok: true, foreground: true });
    case 'observe': {
      if (String(req.hwnd) !== win.hwnd) return out({ id, ok: false, error: 'lost' });
      const r = { id, ok: true, ...describe(), monitors: win.monitors, active: win.active, dialogs: win.dialogs, blocked: win.blocked, foreground: win.foreground };
      r.controls = win.elevated ? [] : (win.controls || defaultControls());
      if (req.image) { if (win.captureBlocked) r.imageError = 'capture_blocked'; else r.image = 'iVBORw0KGgo='; }
      return out(r);
    }
    case 'input': {
      const e = req.expect || {};
      const bad = (error, detail) => out({ id, ok: false, error, ...(detail ? { detail } : {}) });
      if (win.crashOnInput) process.exit(3);
      if (win.hangOnInput) return;
      if (String(req.hwnd) !== win.hwnd) return bad('lost');
      if (e.pid !== win.pid || e.path !== win.path) return bad('target_changed', 'pid');
      if (win.elevated) return bad('elevated');
      if (JSON.stringify(e.bounds) !== JSON.stringify(win.bounds)) return bad('target_changed', 'bounds');
      if (e.dpi !== win.dpi) return bad('target_changed', 'dpi');
      if (e.monitor !== win.monitor.id) return bad('target_changed', 'monitor');
      if (e.active !== win.active) return bad('target_changed', 'dialog');
      if (!win.foregroundAtInput || !win.foreground) return bad('target_changed', 'focus');
      const a = req.action || {};
      log.inputs.push(a.kind);
      cancelled = false;
      if (a.kind === 'type' || a.kind === 'fill') {
        let typed = 0;
        for (const ch of a.text || '') {
          if (cancelled) return out({ id, ok: false, error: 'cancelled', typed });
          if (win.slowTypeMs) await sleep(win.slowTypeMs);
          log.typed += ch;
          win.text += ch;
          typed += 1;
        }
        win.saved = false;
        return out({ id, ok: true, typed });
      }
      if (a.kind === 'key') {
        if (/^ctrl\+s$/i.test(a.keys)) { win.saved = true; win.title = 'doc.txt - Notepad'; }
        return out({ id, ok: true });
      }
      if (a.kind === 'click' && a.ref === 'e2') { win.saved = true; return out({ id, ok: true, via: 'invoke' }); }
      return out({ id, ok: true });
    }
    case 'cancel': cancelled = true; log.cancels += 1; return;
    case 'shutdown': out({ id, ok: true }); return process.exit(0);
    case '__set': Object.assign(win, req.patch || {}); if (req.crashNow) process.exit(4); return out({ id, ok: true });
    case '__log': return out({ id, ok: true, log, text: win.text, saved: win.saved });
    default: return out({ id, ok: false, error: 'unknown_op' });
  }
}

let chain = Promise.resolve();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let req; try { req = JSON.parse(line); } catch { return; }
  // Cancel is handled immediately, like the real reader thread. Everything else runs in order.
  if (req.op === 'cancel') { handle(req); return; }
  chain = chain.then(() => handle(req)).catch(() => {});
}).on('close', () => process.exit(0));
