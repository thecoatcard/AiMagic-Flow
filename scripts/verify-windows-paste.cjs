'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

// This test sends Ctrl+V. Only use a disposable, hosted Windows runner.
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.platform, 'win32');

async function run() {
  const { app, BrowserWindow, clipboard } = require('electron');
  const { load } = require('../flow-engine-src/test-support/load.cjs');
  const { Inserter } = load('src/desktop/inserter.js');
  const { foregroundWindowId } = load('src/desktop/win-foreground.ts');
  app.disableHardwareAcceleration();
  await app.whenReady();
  const win = new BrowserWindow({
    title: 'Flow paste check', show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL('data:text/html,' + encodeURIComponent('<textarea autofocus></textarea>'));
  win.show();
  win.focus();
  win.webContents.focus();
  await win.webContents.executeJavaScript('document.querySelector("textarea").focus()');
  const handle = win.getNativeWindowHandle().readBigUInt64LE();
  const ownsFocus = () => win.isFocused() && BigInt(foregroundWindowId() ?? 0) === handle;
  for (let i = 0; i < 50 && !ownsFocus(); i++) await sleep(100);
  assert.ok(ownsFocus(), 'Refusing to paste outside the test editor');
  const target = foregroundWindowId();
  const readEditor = () => win.webContents.executeJavaScript('document.querySelector("textarea").value');
  const inserter = new Inserter();
  const original = 'Runner clipboard';
  const expected = 'कल 10:30 पर deployment review है।';
  await clipboard.writeText(original);
  await assert.rejects(inserter.insert('wrong target', undefined, 0), /Active window changed/);
  assert.equal(await readEditor(), '');
  assert.equal(await clipboard.readText(), original);
  assert.ok(ownsFocus());
  await inserter.insert(expected, undefined, target);
  await sleep(750);
  assert.equal(await readEditor(), expected);
  assert.equal(await clipboard.readText(), original);
  console.log('PASS native paste, changed-window guard and clipboard restoration');
}

if (!process.versions.electron) {
  const profile = mkdtempSync(join(tmpdir(), 'flow-paste-'));
  execFileSync(require('electron'), ['--user-data-dir=' + profile, __filename], {
    stdio: 'inherit', timeout: 60_000,
  });
} else {
  const { app } = require('electron');
  run().then(() => app.exit(0), error => {
    console.error(error);
    app.exit(1);
  });
}
