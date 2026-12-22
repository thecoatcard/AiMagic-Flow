'use strict';

// Creates build/playwright-browsers for electron-builder extraResources.
// Set AIMAGIC_BUNDLE_CHROMIUM=1 to also download the Playwright Chromium that matches playwright-core.
// Without it the folder stays empty and the Flow browser reports "runtime not installed".
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const out = path.join(__dirname, '..', 'build', 'playwright-browsers');
fs.mkdirSync(out, { recursive: true });
if (process.env.AIMAGIC_BUNDLE_CHROMIUM === '1') {
  const cli = path.join(__dirname, '..', 'node_modules', 'playwright-core', 'cli.js');
  const r = spawnSync(process.execPath, [cli, 'install', 'chromium'], {
    stdio: 'inherit',
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: out },
  });
  if (r.status !== 0) process.exit(r.status || 1);
}
