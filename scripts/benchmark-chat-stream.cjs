'use strict';
// Synthetic IPC (no network, no installed app, no account data). Run:
// node scripts/benchmark-chat-stream.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
if (!process.versions.electron) {
  const tmp = fs.realpathSync(os.tmpdir());
  const profile = fs.mkdtempSync(path.join(tmp, 'flow-stream-benchmark-'));
  try {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require('electron'), [__filename, profile], {
      env, encoding: 'utf8', windowsHide: true, timeout: 90000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr + result.stdout);
    process.stdout.write(result.stdout);
  } finally {
    if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('flow-stream-benchmark-')) {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    }
  }
} else {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.setPath('userData', process.argv[2]);
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_s, _p, reply) => reply(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*','https://*/*','ws://*/*','wss://*/*'] }, (_d, reply) => reply({ cancel: true }));
    const win = new BrowserWindow({ show: false, width: 760, height: 540,
      webPreferences: { preload: path.join(root, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    const settings = { app: { mode: 'hold', hotkey: 'F23', micDeviceId: '', guideDismissed: true, keepHistory: false },
      hotkeys: [{ id: 'F23', label: 'Copilot' }], signedIn: true, packaged: true };
    for (const [channel, fn] of Object.entries({
      'auth:session-status': () => ({ authenticated: true, phase: 'authenticated', email: 'fixture@example.invalid', user:{accountId:'fixture-benchmark'},baseUrl:'https://fixture.invalid' }),
      'settings:get': () => settings, 'personal:get': () => ({ recentApps: [], dictionary: [], snippets: [], appTones: {} }),
      'shortcuts:get': () => ({ shortcuts: {} }), 'window:is-maximized': () => false, 'update:get': () => ({ state: 'idle' }),
      'gates:get': () => ({ ok: true, gates: { apps: true, liveVoice: true } }),
      'approval:auto-status': () => ({ ok: true, available: true, enabled: false }),
      'dictation:status': () => ({ state: 'hidden' }), 'capture:list-windows': () => ({ ok: true, items: [] }),
    })) ipcMain.handle(channel, fn);
    win.webContents.setFrameRate(60);
    win.webContents.on('paint', () => {});
    win.webContents.startPainting();
    const protectedGui=require('../test/support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win});
    let request;
    ipcMain.on('chat:start', (e, value) => { request = protectedGui.accept(e,value); });
    await win.loadFile(path.join(root, 'index.html'));
    const run = source => win.webContents.executeJavaScript(source);
    const wait = async source => {
      const until = Date.now() + 10000;
      while (!await run(source)) { assert.ok(Date.now() < until, source); await delay(20); }
    };
    await wait("privateHistoryReadable&&document.getElementById('aiMagic-chat-input').checkVisibility()");
    assert.equal(await run('loadChatMarkdown().then(value => !!value)'), true);
    await run(`(() => {
      const original = paintChatMarkdown;
      window.benchMeasures = null;
      paintChatMarkdown = function(host, input, streaming, ...rest) {
        const active = window.benchMeasures;
        if (!active) return original(host, input, streaming, ...rest);
        const start = performance.now();
        const result = original(host, input, streaming, ...rest);
        const spent = performance.now() - start;
        if (streaming) {
          active.renders++;
          active.renderMs += spent;active.samples.push(spent);
          active.maxRenderMs = Math.max(active.maxRenderMs, spent);
          if (active.firstMs === null) active.firstMs = performance.now() - active.started;
        }
        return result;
      };
    })()`);
    const fence = '\x60\x60\x60';
    const body = Array.from({length: 22}, (_, i) =>
      '## Response section ' + i + '\n\n**Key point:** This is synthetic streaming text with a table, details and examples.\n\n'
      + '| ID | Meaning |\n|---|---|\n|' + i + '| Test |\n\n'
      + fence + 'javascript\nconst value' + i + ' = {name: "synthetic data", enabled: true};\nconsole.log(value' + i + ');\n' + fence + '\n\n').join('')
      + '\nFINAL_SYNTHETIC_MARKER';
    const chunks = body.match(/[^]{1,42}/g);
    assert.ok(chunks.length > 100);
    const results = [];
    for (let trial = 0; trial < 3; trial++) {
      request = null;
      await run(`startNewChat(); document.getElementById('aiMagic-chat-input').value='Synthetic fixture'; window.benchMeasures={started:performance.now(), firstMs:null, renders:0, renderMs:0, maxRenderMs:0,samples:[]}; chatSend()`);
      const deadline = Date.now() + 10000;
      while (!request) { assert.ok(Date.now() < deadline, 'chat:start IPC'); await delay(5); }
      const started = Date.now();
      const send = (channel, value) => protectedGui.send(request.requestId,channel,value);
      for (let i = 0; i < chunks.length; i++) {
        send('chat:chunk', chunks[i]);
        if (i % 6 === 0) send('chat:activity', { message: 'Synthetic activity ' + i });
        await delay(10);
      }
      send('chat:done', body);
      await wait("!chatStreaming && document.getElementById('aiMagic-chat-messages').textContent.includes('FINAL_SYNTHETIC_MARKER')");
      results.push({ ...(await run('window.benchMeasures')), wallMs: Date.now() - started });
      await run('window.benchMeasures=null');
    }
    const samples=results.flatMap(r=>r.samples).sort((a,b)=>a-b),q=p=>samples[Math.ceil(samples.length*p)-1];
    console.log(JSON.stringify({ synchronousPartialPaintMs:{n:samples.length,p50:q(.5),p95:q(.95),p99:q(.99)},workload: { chars: body.length, chunks: chunks.length, intervalMs:10, trials:results.length }, results }));
    win.destroy(); app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
