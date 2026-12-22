'use strict';

// Manual smoke test against the REAL helper and Notepad. Not part of npm test.
//   node scripts/desktop-smoke.js
// Opens Notepad on a new temp file, types a value into that window, saves with Ctrl+S, verifies the file.
// Notepad is left open (the helper blocks close chords on purpose). Close its tab by hand.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createDesktopControl } = require('../control/adapters/desktop-adapter');
const { createExeSpawner } = require('../control/helper/ui-helper-client');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-desktop-smoke-'));
const outFile = path.join(dir, `flowsmoke-${Date.now()}.txt`);
const VALUE = `REF-${Date.now() % 100000}`;
const spawnProc = createExeSpawner({
  csPath: path.join(__dirname, '..', 'control', 'helper', 'ui-helper.cs'),
  exePath: path.join(dir, 'ui-helper.exe'),
});

async function step(adapter, action, label) {
  // Same recovery as the controller: a changed state means observe again.
  for (let i = 0; i < 3; i += 1) {
    const obs = await adapter.observe();
    const res = await adapter.execute(action, { expectStateHash: obs.stateHash });
    console.log(`${label}: ok=${res.ok} changed=${res.changed} error=${res.error || ''}`);
    if (res.ok || !['state_changed', 'target_changed'].includes(res.error)) {
      assert.equal(res.ok, true, `${label} failed: ${res.error} ${res.detail || ''}`);
      return res;
    }
    await sleep(500);
  }
  throw new Error(`${label} kept changing state`);
}

(async () => {
  const control = createDesktopControl({ spawnProc, selfPid: process.pid });
  // Notepad restores old tabs, so the target is the window whose title names OUR temp file.
  fs.writeFileSync(outFile, '');
  spawn('notepad.exe', [outFile], { detached: true, stdio: 'ignore' }).unref();
  let win;
  for (let i = 0; i < 30 && !win; i += 1) {
    await sleep(500);
    const list = await control.listWindows();
    assert.equal(list.ok, true, list.error);
    win = list.windows.find((w) => /notepad/i.test(w.process) && w.title.startsWith(path.basename(outFile)));
  }
  assert.ok(win, 'Notepad window for the temp file not found');
  console.log('window:', win.process, JSON.stringify(win.title));
  const adapter = control.createAdapter();
  try {
    console.log('attach:', (await adapter.attach({ id: win.id })).label);
    let obs = await adapter.observe();
    console.log('controls:', obs.controls.length, 'image:', !!obs.image);
    const editor = obs.controls.find((c) => c.role === 'document' || c.role === 'edit');
    assert.ok(editor, 'no editor control');
    await step(adapter, { kind: 'type', targetRef: editor.ref, text: VALUE }, 'type');
    obs = await adapter.observe();
    console.log('editor value contains typed text:', (obs.controls.find((c) => c.ref === editor.ref)?.value || '').includes(VALUE));
    await step(adapter, { kind: 'key', keys: 'Ctrl+S' }, 'ctrl+s');
    await sleep(1000);
    const saved = fs.readFileSync(outFile, 'utf8');
    console.log('saved file content:', JSON.stringify(saved));
    assert.equal(saved, VALUE);
    console.log('SMOKE OK');
  } finally {
    await adapter.detach();
    await control.shutdown();
  }
})().catch((e) => { console.error('SMOKE FAILED:', e.message); process.exit(1); });
