'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const browsers = new Map([
  ['chrome', 'Google/Chrome/Application/chrome.exe'],
  ['edge', 'Microsoft/Edge/Application/msedge.exe'],
  ['brave', 'BraveSoftware/Brave-Browser/Application/brave.exe'],
]);

function installedBrowser(name) {
  if (process.platform !== 'win32' || !browsers.has(name)) return '';
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]) {
    if (!root) continue;
    const file = path.join(root, browsers.get(name));
    if (fs.existsSync(file)) return file;
  }
  return '';
}

async function setupExtension(name, assets, shell) {
  const exe = installedBrowser(name);
  if (!exe) return { ok: false, error: 'Browser not found. Choose an installed browser.' };
  const folder = path.join(assets, 'browser-extension');
  if (!fs.existsSync(path.join(folder, 'manifest.json')) || await shell.openPath(folder))
    return { ok: false, error: 'Cannot open the Flow extension folder. Repair your Flow installation.' };
  return new Promise(resolve => {
    const child = spawn(exe, [name + '://extensions/'], { detached: true, stdio: 'ignore' });
    child.once('error', () => resolve({ ok: false, error: 'Open Manage extensions in your browser to continue.' }));
    child.once('spawn', () => { child.unref(); resolve({ ok: true }); });
  });
}
module.exports = { installedBrowser, setupExtension };
