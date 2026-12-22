'use strict';

// Registers the native messaging host for Chrome under HKCU (no admin rights).
// The manifest lists exactly one allowed origin, the Flow extension. The host starts through a small
// .bat file that runs Flow's own executable as plain Node, so no separate runtime is needed.

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const HOST_NAME = 'com.aimagicflow.browser';
const EXTENSION_ID = 'nogfgfbllbopmcmkhcmjcbadigbfomej';
const REG_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;

function buildManifest({ batPath }) {
  return {
    name: HOST_NAME,
    description: 'AiMagic Flow browser control host',
    path: batPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  };
}

function buildBat({ execPath, hostScript, bridgeFile }) {
  const q = (p) => `"${String(p).replace(/"/g, '')}"`;
  return [
    '@echo off',
    'set ELECTRON_RUN_AS_NODE=1',
    `set AIMAGIC_FLOW_BRIDGE_FILE=${String(bridgeFile).replace(/"/g, '')}`,
    `${q(execPath)} ${q(hostScript)} %*`,
    '',
  ].join('\r\n');
}

const run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true }, (err) => resolve(!err));
});

async function registerNativeHost({ dir, execPath, hostScript, bridgeFile, exec = run, platform = process.platform }) {
  if (platform !== 'win32') return { ok: false, error: 'unsupported_platform' };
  fs.mkdirSync(dir, { recursive: true });
  const batPath = path.join(dir, 'aimagic-flow-browser-host.bat');
  const manifestPath = path.join(dir, `${HOST_NAME}.json`);
  fs.writeFileSync(batPath, buildBat({ execPath, hostScript, bridgeFile }));
  fs.writeFileSync(manifestPath, JSON.stringify(buildManifest({ batPath }), null, 2));
  const ok = await exec('reg.exe', ['add', REG_KEY, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
  return ok ? { ok: true, manifestPath } : { ok: false, error: 'registry_write_failed' };
}

async function unregisterNativeHost({ exec = run, platform = process.platform } = {}) {
  if (platform !== 'win32') return { ok: true };
  await exec('reg.exe', ['delete', REG_KEY, '/f']);
  return { ok: true };
}

module.exports = { HOST_NAME, EXTENSION_ID, REG_KEY, buildManifest, buildBat, registerNativeHost, unregisterNativeHost };
