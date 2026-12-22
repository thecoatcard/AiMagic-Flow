'use strict';

// Dedicated Flow browser runtime. Loads playwright-core only when needed, so a missing runtime
// becomes a clear state for the UI instead of a crash. One visible context per Flow account,
// each with its own profile directory under userData. Nothing is shared with the user's own browser.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class RuntimeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const MESSAGES = {
  runtime_missing: 'The Flow browser runtime is not installed. Reinstall AiMagic Flow or use "Use current tab".',
  browser_missing: 'The Flow browser could not be found. Reinstall AiMagic Flow or use "Use current tab".',
  launch_failed: 'The Flow browser could not start. Close other Flow browser windows and try again.',
};

function createPlaywrightRuntime({
  userDataDir,
  browsersPath = '',
  load = () => require('playwright-core'),
  headless = false,
  executablePath = process.env.AIMAGIC_FLOW_CHROMIUM || '',
  fallback = () => '',
  exists = fs.existsSync,
  rmDir = (p) => fs.rmSync(p, { recursive: true, force: true }),
} = {}) {
  if (!userDataDir) throw new TypeError('userDataDir is required');
  let current = null; // { key, context }

  const profileDirFor = (accountKey) => path.join(
    userDataDir, 'flow-browser-profiles',
    crypto.createHash('sha256').update(String(accountKey)).digest('hex').slice(0, 24),
  );

  function resolve() {
    let pw;
    // A bundled browser folder (packaged app) wins over the default per-user Playwright cache.
    try { if (browsersPath && fs.readdirSync(browsersPath).length) process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath; } catch {}
    try { pw = load(); } catch { throw new RuntimeError('runtime_missing', MESSAGES.runtime_missing); }
    const chromium = pw && pw.chromium;
    if (!chromium) throw new RuntimeError('runtime_missing', MESSAGES.runtime_missing);
    let exe = executablePath;
    if (!exe) {
      try { exe = chromium.executablePath(); } catch { exe = ''; }
    }
    if (!executablePath && (!exe || !exists(exe))) exe = fallback();
    if (!exe || !exists(exe)) throw new RuntimeError('browser_missing', MESSAGES.browser_missing);
    return { chromium, exe };
  }

  function status() {
    try { resolve(); return { available: true, open: !!current }; } catch (err) {
      return { available: false, reason: err.code || 'runtime_missing', message: err.message, open: false };
    }
  }

  async function closeContext() {
    const c = current;
    current = null;
    if (c) { try { await c.context.close(); } catch {} }
  }

  async function getContext(accountKey) {
    if (!accountKey) throw new RuntimeError('launch_failed', 'Sign in to use the Flow browser.');
    if (current && current.key === accountKey) return current.context;
    await closeContext(); // A different account never reuses this context.
    const { chromium, exe } = resolve();
    const dir = profileDirFor(accountKey);
    fs.mkdirSync(dir, { recursive: true });
    let context;
    try {
      context = await chromium.launchPersistentContext(dir, {
        headless, executablePath: exe, viewport: null, acceptDownloads: false,
        args: ['--no-first-run', '--no-default-browser-check'],
      });
    } catch { throw new RuntimeError('launch_failed', MESSAGES.launch_failed); }
    const entry = { key: accountKey, context };
    current = entry;
    context.on('close', () => { if (current === entry) current = null; });
    return context;
  }

  async function resetProfile(accountKey) {
    await closeContext();
    if (accountKey) rmDir(profileDirFor(accountKey));
    return { ok: true };
  }

  return { status, getContext, closeContext, resetProfile, profileDirFor, isOpen: () => !!current };
}

module.exports = { createPlaywrightRuntime, RuntimeError };
