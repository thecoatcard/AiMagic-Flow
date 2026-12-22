// Exercise the real Windows renderer and preload with synthetic IPC. No app main, hardware or gateway.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

if (!process.versions.electron) {
  require('node:test')('dictation controls, key test and explicit recovery through preload', {
    skip: process.platform !== 'win32',
  }, () => {
    const tmp = fs.realpathSync(os.tmpdir());
    const profile = fs.mkdtempSync(path.join(tmp, 'flow-ui-test-'));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
      const result = require('node:child_process').spawnSync(require('electron'), [__filename, profile], {
        env, encoding: 'utf8', windowsHide: true, timeout: 30000,
      });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stderr + result.stdout);
    } finally {
      if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('flow-ui-test-')) {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });
} else {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.setPath('userData', process.argv[2]);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_win, _permission, reply) => reply(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, reply) => reply({ cancel: true }));
    const root = path.resolve(__dirname, '..');
    const win = new BrowserWindow({
      show: false, width: 720, height: 500,
      webPreferences: { preload: path.join(root, 'preload.js'), sandbox: true, contextIsolation: true },
    });
    const sessionState = { authenticated: true, phase: 'authenticated', email: 'ui@example.invalid' };
    const settings = {
      app: { mode: 'hold', hotkey: 'F23', micDeviceId: '', guideDismissed: true, keepHistory: false },
      hotkeys: [{ id: 'F23', label: 'Copilot' }], signedIn: true, packaged: true,
    };
    const failed = { state: 'error', message: 'Could not transcribe', canRetry: true };
    const status = (s) => win.webContents.send('dictation:status', s);
    const calls = [];
    let auto = { available: true, enabled: false, expiresAt: null };
    const handlers = {
      'auth:session-status': () => sessionState,
      'settings:get': () => settings,
      'settings:set': (patch) => { Object.assign(settings.app, patch); return settings; },
      'personal:get': () => ({ recentApps: [], dictionary: [], snippets: [], appTones: {} }),
      'shortcuts:get': () => ({ shortcuts: {} }),
      'window:is-maximized': () => false,
      'update:get': () => ({ state: 'idle' }),
      'keytest:start': () => {},
      'keytest:stop': () => {},
      'gates:get': () => ({ ok: true, gates: { apps: true } }),
      'approval:auto-status': () => ({ ok: true, ...auto }),
      'approval:auto-set': (on) => {
        auto = { available: true, enabled: on === true, expiresAt: on === true ? Date.now() + 60000 : null };
        win.webContents.send('approval:auto-status', auto);
        return { ok: true, ...auto };
      },
      'apps:list': () => ({ ok: true, items: [], cursor: null }),
      'apps:featured': () => ({ ok: true, items: [] }),
      'chat:voice-start': () => ({ ok: true }),
      'chat:voice-stop': () => ({ ok: true, text: 'Partial speech', warning: 'Review the recovered words.' }),
      'dictation:status': () => failed,
      'dictation:retry-last': () => { status({ state: 'done', canCopy: true }); return { ok: true }; },
      'dictation:copy-last': () => true,
      'dictation:discard-retry': () => status({ state: 'hidden' }),
    };
    for (const [channel, handler] of Object.entries(handlers)) {
      ipcMain.handle(channel, (_event, arg) => { calls.push(channel); return handler(arg); });
    }
    const run = (fn) => win.webContents.executeJavaScript('(' + fn.toString() + ')()');
    const waitFor = async (fn) => {
      const end = Date.now() + 5000;
      while (!await run(fn)) {
        assert.ok(Date.now() < end, 'Timed out waiting for ' + fn);
        await delay(25);
      }
    };
    const errors = [];
    win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') errors.push(message); });
    await win.loadFile(path.join(root, 'index.html'));
    await waitFor(() => !document.getElementById('auto-approval-toggle').disabled);
    assert.equal(await run(() => document.getElementById('auto-approval-toggle').getAttribute('aria-checked')), 'false');
    assert.equal(calls.includes('approval:auto-set'), false);
    await run(() => document.getElementById('settings-nav-button').click());
    await run(() => document.querySelector('[data-settings-page="apps"]').click());
    await waitFor(() => document.getElementById('auto-approval-toggle').checkVisibility());
    await run(() => document.getElementById('auto-approval-toggle').click());
    await waitFor(() => document.getElementById('auto-approval-toggle').getAttribute('aria-checked') === 'true');
    assert.equal(auto.enabled,true);
    await run(() => document.getElementById('subnav-back').click());
    await waitFor(() => document.getElementById('auto-approval-banner').checkVisibility());
    await run(() => document.getElementById('auto-approval-stop').click());
    await waitFor(() => document.getElementById('auto-approval-banner').hidden);
    assert.equal(auto.enabled,false);
    assert.equal(calls.filter(c=>c==='approval:auto-set').length,2);
    await run(() => document.querySelector('[data-welcome-action="dictation"]').click());
    await waitFor(() => document.getElementById('retry-last').checkVisibility());
    assert.ok(await run(() => !document.getElementById('copy-last').checkVisibility()));
    assert.ok(await run(() => document.querySelector('#mode [data-v="hold"]').disabled));
    assert.match(await run(() => document.getElementById('dictation-instructions').textContent), /Tap Copilot/);
    await run(() => document.getElementById('editselection').click());
    await waitFor(() => document.getElementById('editselection').getAttribute('aria-checked') === 'false');
    assert.equal(settings.app.editSelection, false);
    await run(() => document.getElementById('keytestbtn').click());
    await run(() => document.getElementById('subnav-back').click());
    await run(() => document.getElementById('aiMagic-chat-mic-btn').click());
    await waitFor(() => document.getElementById('aiMagic-chat-mic-btn').classList.contains('recording'));
    await run(() => document.getElementById('aiMagic-chat-mic-btn').click());
    await waitFor(() => document.getElementById('aiMagic-chat-input').value === 'Partial speech');
    assert.equal(await run(() => document.getElementById('aiMagic-chat-mic-status').textContent), 'Review the recovered words.');
    assert.ok(await run(() => !document.getElementById('aiMagic-chat-send-btn').disabled));
    await run(() => document.querySelector('[data-welcome-action="dictation"]').click());
    assert.ok(calls.includes('keytest:stop'));
    await run(() => document.getElementById('retry-last').click());
    await waitFor(() => document.getElementById('copy-last').checkVisibility());
    assert.ok(await run(() => !document.getElementById('retry-last').checkVisibility()));
    assert.ok(!calls.includes('dictation:copy-last'));
    await run(() => document.getElementById('copy-last').click());
    await waitFor(() => document.getElementById('toasts').textContent.includes('copied'));
    assert.equal(calls.filter((c) => c === 'dictation:copy-last').length, 1);
    status(failed);
    await waitFor(() => document.getElementById('discard-retry').checkVisibility());
    await run(() => document.getElementById('discard-retry').click());
    await waitFor(() => document.getElementById('dictation-feedback').hidden);
    assert.ok(calls.includes('dictation:discard-retry'));
    status(failed);
    win.webContents.send('auth:session-changed', { authenticated: false, phase: 'signed-out' });
    await waitFor(() => document.getElementById('railtext').textContent.includes('Sign in'));
    assert.ok(await run(() => document.getElementById('dictation-feedback').hidden));
    assert.equal(await run(() => document.getElementById('aiMagic-chat-input').value), '');
    assert.deepEqual(errors, []);
    app.exit(0);
  }).catch((error) => { console.error(error); app.exit(1); });
}
