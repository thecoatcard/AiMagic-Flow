'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, realpath } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

(async () => {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'aimagic-startup-')));
  const env = { ...process.env, AIMAGIC_GATEWAY_URL: 'http://127.0.0.1:9' };
  for (const name of ['AIMAGIC_ACCESS_TOKEN', 'AIMAGIC_INSTALLATION_ID', 'ELECTRON_RUN_AS_NODE']) delete env[name];
  const child = spawn(process.argv[2], ['--user-data-dir=' + profile, '--inspect=127.0.0.1:0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', error, exit, ws, id = 0;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { output = (output + b).slice(-16000); });
  child.once('error', e => { error = e; });
  child.once('exit', (code, signal) => { exit = { code, signal }; });
  async function until(check, label, ms = 35000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (error) throw error;
      const result = await check();
      if (result) return result;
      await delay(250);
    }
    throw Error('Timed out: ' + label);
  }
  function evaluate(expression) {
    const request = ++id;
    return new Promise((ok, fail) => {
      const timeout = setTimeout(() => { ws.removeEventListener('message', receive); fail(Error('Inspector request timeout')); }, 4500);
      function receive({ data }) {
        const reply = JSON.parse(data);
        if (reply.id !== request) return;
        ws.removeEventListener('message', receive);
        clearTimeout(timeout);
        if (reply.error || reply.result?.exceptionDetails) fail(Error(JSON.stringify(reply.error || reply.result.exceptionDetails)));
        else ok(reply.result?.result?.value);
      }
      ws.addEventListener('message', receive);
      ws.send(JSON.stringify({ id: request, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
  }
  try {
    const endpoint = await until(() => {
      if (exit) throw Error('Packaged process exited before opening its inspector: ' + JSON.stringify(exit));
      return /Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]+)/i.exec(output)?.[1];
    }, 'local inspector');
    ws = new WebSocket(endpoint);
    await until(() => ws.readyState === WebSocket.OPEN, 'inspector connection', 5000);
    const identity = await until(() => evaluate(
      "(async()=>{ const { app, BrowserWindow }=process.mainModule.require('electron'); if(!app.isReady()) return null; const w=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith('/index.html')); if(!w) return null; const ui=await w.webContents.executeJavaScript('document.readyState !== \"loading\" && typeof window.api?.getSessionStatus === \"function\"'); return ui ? { packaged:app.isPackaged, version:app.getVersion(), arch:process.arch, profile:app.getPath('userData') } : null; })()"
    ), 'ready main window and preload');
    assert.equal(identity.packaged, true);
    assert.equal(identity.arch, 'arm64');
    assert.equal(identity.version, process.argv[3]);
    assert.equal(await realpath(identity.profile), profile);
    console.log('Packaged arm64 app and login renderer/preload started with a blank profile.');
    await evaluate("setTimeout(()=>process.mainModule.require('electron').app.quit(),250); true");
    ws.close();
    await until(() => exit, 'clean app exit');
    assert.deepEqual(exit, { code: 0, signal: null });
    console.log('Clean shutdown verified.');
  } catch (e) {
    console.error(output);
    throw e;
  } finally {
    ws?.close();
    if (!exit) child.kill();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
