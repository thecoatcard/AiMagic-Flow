'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');
const { load } = require('js-yaml');
const { watchInstallerExit } = require('./windows-upgrade-process.cjs');

const exec = promisify(execFile);
// Both installer identities are pinned to official published GitHub release digests.
const baselineHashes = Object.freeze({
  '1.0.28':'f5d0f937423c327bd3dfbe9a8c6a1ef5232c7ec2e6e5c3e1b5d904773f2ac3e8',
  '1.0.14':'aaec1b02c52671e293dda1e99c54f54b04a7b93e2e500f3d80d34a71f4c2c379',
  '1.0.23':'40da17c0dbdcaf86f737ddd02b8df8b2d00aa29dbc7ca8d8c74c02a23d115b4f',
  '1.0.24':'e0efa09e3b348eb382ab5529e396f4d991e7cf8db7d3f1fafabdf79b7d254425',
  '1.0.26':'d23de384fe28838563c50cf2eed17c1377f8d798896e75efd9a48d51fc8ab157',
  '1.0.27':'5af9007a9734ef43242271f8101bc6d2fe30350da1ec0bf0f3a8cd8c9ff9a488',
});
const baseline = process.env.AIMAGIC_UPGRADE_BASELINE || '1.0.14';
assert.ok(Object.hasOwn(baselineHashes,baseline), 'Approved baseline release required');
const { version } = require('../package.json');
const baselineName = 'AiMagic-Flow-Setup-' + baseline + '-x64.exe';
const candidateName = 'AiMagic-Flow-Setup-' + version + '-x64.exe';
const baselineHash = baselineHashes[baseline];

async function until(fn, label, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await sleep(250);
  }
  throw new Error('Timed out: ' + label);
}

function mainExpr(body) {
  return "(async()=>{ const {app,BrowserWindow}=process.mainModule.require('electron'); if(!app.isReady()) return null; " + body + " })()";
}

async function launch(exe, profile) {
  const proc = spawn(exe, ['--inspect=127.0.0.1:0', '--user-data-dir=' + profile], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const exited = new Promise(done => proc.once('exit', done));
  let stderr = '', spawnError, ws;
  proc.once('error', error => { spawnError = error; });
  proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-12000); });
  try {
    const endpoint = await until(() => {
      if (spawnError) throw spawnError;
      if (proc.exitCode !== null) throw new Error('Early exit: ' + stderr);
      return /Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]+)/i.exec(stderr)?.[1];
    }, 'private Electron inspector');
    ws = new WebSocket(endpoint);
    await Promise.race([
      new Promise((ok, no) => {
        ws.addEventListener('open', ok, { once: true });
        ws.addEventListener('error', no, { once: true });
      }),
      sleep(5000, undefined, { ref: false }).then(() => { throw new Error('Inspector connect timeout'); }),
    ]);
    let next = 0;
    const evaluate = (expression, label = 'evaluation') => new Promise((ok, no) => {
      const id = ++next;
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.removeEventListener('message', receive);
        ws.removeEventListener('close', closed);
        ws.removeEventListener('error', closed);
        if (error) no(error); else ok(value);
      };
      const timer = setTimeout(() => {
        finish(Object.assign(new Error('Inspector evaluation timeout: ' + label), { code: 'INSPECTOR_TIMEOUT' }));
      }, 8000);
      function closed() {
        finish(Object.assign(new Error('Inspector disconnected during ' + label + '; app exit code: ' + proc.exitCode), { code: 'INSPECTOR_CLOSED' }));
      }
      function receive({ data }) {
        const reply = JSON.parse(data);
        if (reply.id !== id) return;
        if (reply.error || reply.result?.exceptionDetails) {
          finish(new Error(label + ': ' + JSON.stringify(reply.error || reply.result.exceptionDetails)));
        } else finish(null, reply.result?.result?.value);
      }
      ws.addEventListener('message', receive);
      ws.addEventListener('close', closed);
      ws.addEventListener('error', closed);
      if (ws.readyState !== WebSocket.OPEN) return closed();
      try {
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      } catch (error) { finish(error); }
    });
    // Read-only startup probes may time out while the new process is busy.
    // Retry those observations within the existing until() deadline, never
    // classify the candidate as installed until its exact identity is proven.
    const observe = async (expression, label) => {
      try { return await evaluate(expression, label); }
      catch (error) {
        if (error.code === 'INSPECTOR_TIMEOUT' && proc.exitCode === null && ws.readyState === WebSocket.OPEN) {
          console.log('Inspector busy:', label, '- waiting for app');
          return null;
        }
        throw error;
      }
    };
    const quit = async label => {
      console.log('Requesting app quit:', label);
      await evaluate(mainExpr("for (const event of ['before-quit','will-quit','quit']) app.prependOnceListener(event,()=>process.stderr.write('UPGRADE_SMOKE_QUIT_PHASE '+event+'\\n')); return true"), label + ' install quit diagnostics');
      // Electron's updater can close the inspector before the evaluate reply
      // is delivered. Its actual process exit, not that reply, is the proof of
      // quitting. Still require exit and later prove the exact installed build.
      const request = evaluate(mainExpr('setTimeout(()=>app.quit(),250); return true'), label + ' quit request')
        .then(() => null, error => error);
      const acknowledgedOrExit = await Promise.race([request, exited.then(() => null)]);
      if (acknowledgedOrExit) console.log('Quit acknowledgement unavailable:', acknowledgedOrExit.message);
      // Node/Electron may wait for the attached inspector after emitting quit.
      // Always detach before waiting for actual process exit, even if the quit
      // evaluation acknowledgement got lost during shutdown.
      ws.close();
      await Promise.race([exited, sleep(30_000, undefined, { ref: false }).then(() => {
        const phases = stderr.split(/\r?\n/).filter(line => line.includes('UPGRADE_SMOKE_QUIT_PHASE') || line.includes('Waiting for the debugger to disconnect')).join(', ');
        throw new Error(label + ' did not exit; lifecycle: ' + (phases || 'no quit event observed') + (acknowledgedOrExit ? ': ' + acknowledgedOrExit.message : ''));
      })]);
      console.log('App exited:', label);
    };
    return { evaluate, observe, quit, diagnostics: () => ({pid:proc.pid,exitCode:proc.exitCode,stderr:stderr.slice(-4000)}), kill: () => { ws.close(); proc.kill(); } };
  } catch (error) {
    ws?.close();
    proc.kill();
    throw error;
  }
}

async function run() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'disposable CI runner only');
  assert.equal(process.platform, 'win32');
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.notEqual(version, baseline);
  const dir = await fs.mkdtemp(join(tmpdir(), 'aimagic-flow-upgrade-'));
  const install = join(dir, 'app');
  const profile = join(dir, 'profile');
  const installer = join(dir, baselineName);
  const exe = join(install, 'AiMagic Flow.exe');
  const config = join(install, 'resources', 'app-update.yml');
  const dist = resolve('dist');
  const requests = new Set();
  const allowed = new Set(['latest.yml', candidateName, candidateName + '.blockmap']);
  let live, updaterWatch;
  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
      requests.add(req.method + ' ' + name);
      if (!allowed.has(name) || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end();
      const file = join(dist, name);
      const { size } = await fs.stat(file);
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0;
      const end = range && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end || (req.headers.range && !range)) {
        return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      }
      const headers = { 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' };
      if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
      res.writeHead(range ? 206 : 200, headers);
      if (req.method === 'HEAD') res.end();
      else createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
    } catch (error) {
      res.destroy(error);
    }
  });
  const provider = async () => load(await fs.readFile(config, 'utf8')).provider;
  try {
    await exec('curl.exe', ['-fsSL', '--retry', '2', '--max-time', '120', '-o', installer,
      'https://github.com/thecoatcard/AiMagic-Flow/releases/download/v' + baseline + '/' + baselineName], { timeout: 125_000 });
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(installer)) hash.update(bytes);
    assert.equal(hash.digest('hex'), baselineHash);
    assert.ok(!install.includes(' '), 'NSIS /D takes an unquoted final argument');
    await fs.mkdir(profile);
    await exec(installer, ['/S', '/currentuser', '/D=' + install], { timeout: 120_000, windowsHide: true });
    await fs.stat(exe);
    assert.equal(await provider(), 'github');
    await new Promise((ok, no) => {
      server.once('error', no);
      server.listen(0, '127.0.0.1', ok);
    });
    await fs.writeFile(config, 'provider: generic\nurl: http://127.0.0.1:' + server.address().port +
      '\nuseMultipleRangeRequest: false\nupdaterCacheDirName: aimagic-flow-ci-upgrade-' + baseline.replace(/\./g,'-') + '\n');

    console.log('Launching installed baseline');
    live = await launch(exe, profile);
    const identity = mainExpr('return {version:app.getVersion(), profile:app.getPath("userData"), packaged:app.isPackaged};');
    const first = await until(() => live.observe(identity, 'installed baseline identity'), 'installed baseline identity');
    assert.equal(first.version, baseline);
    assert.equal(first.packaged, true);
    assert.equal(resolve(first.profile).toLowerCase(), resolve(profile).toLowerCase());
    const marker = join(profile, 'upgrade-smoke-marker');
    await fs.writeFile(marker, 'retained');
    // A disposable CI profile only: check exact existing storage keys across
    // the latest installed release. Never read or modify real user data.
    const storageFixture = ['1.0.23','1.0.24','1.0.26','1.0.27','1.0.28'].includes(baseline) ? {
      aimagic_flow_theme:'coatcard-light',
      aimagic_chat_conversations_v1:JSON.stringify([{id:'upgrade-fixture',title:'Upgrade fixture',createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-01T00:00:00.000Z',messages:[{role:'user',text:'Synthetic saved conversation'}]}]),
    } : null;
    const probeStorage = (values,write) => {
      const js = '(' + (function (data,writeFixture) {
        if(writeFixture) for(const [key,value] of Object.entries(data)) localStorage.setItem(key,value);
        return Object.fromEntries(Object.keys(data).map(key=>[key,localStorage.getItem(key)]));
      }).toString() + ')(' + JSON.stringify(values) + ',' + JSON.stringify(write) + ')';
      return mainExpr("const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')); if(!w || w.webContents.isLoading()) return false; return w.webContents.executeJavaScript(" + JSON.stringify(js) + ');');
    };
    if(storageFixture) { const observed=await until(()=>live.observe(probeStorage(storageFixture,true),'baseline fixture preferences'),'baseline fixture preferences'); assert.deepEqual(observed,storageFixture); }
    let last;
    await until(async () => {
      const status = await live.observe(mainExpr("const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')); return w?.webContents.executeJavaScript('window.flowApi?.settings.getUpdate()');"), 'updater status');
      if (!status) return false;
      if (status.state !== last) console.log('Updater:', status.state, status.version, status.latest);
      last = status.state;
      if (['error', 'uptodate', 'unavailable'].includes(last)) throw new Error(JSON.stringify(status));
      return last === 'ready' && status.latest === version;
    }, 'exact downloaded candidate', 150_000);
    assert.ok(requests.has('GET latest.yml') && requests.has('GET ' + candidateName));

    // The feed is extracted before NSIS finalizes registry data, shortcuts and
    // cleanup. Observe the exact downloaded updater executable and require its
    // successful exit, instead of guessing that a fixed sleep is sufficient.
    const downloaded = await live.evaluate(mainExpr("return process.mainModule.require('electron-updater').autoUpdater.installerPath;"), 'downloaded updater path');
    assert.equal(typeof downloaded,'string');
    const expectedCache = join(process.env.LOCALAPPDATA, 'aimagic-flow-ci-upgrade-' + baseline.replace(/\./g,'-'), 'pending', candidateName);
    assert.equal(resolve(downloaded).toLowerCase(),resolve(expectedCache).toLowerCase(),'Updater must use the fixture-specific cache and exact candidate name');
    updaterWatch = watchInstallerExit(downloaded);
    await updaterWatch.armed;
    await live.quit('baseline');
    live = undefined;
    const installed = await updaterWatch.done;
    updaterWatch = undefined;
    console.log('Exact updater installer exited successfully:', installed.pid, installed.exitCode);
    console.log('Waiting for candidate production feed');
    await until(() => provider().then(value => value === 'github', () => false), 'candidate restoring GitHub feed', 150_000);
    console.log('Production feed restored; launching installed candidate');
    live = await launch(exe, profile);
    const after = await until(() => live.observe(identity, 'installed candidate identity'), 'installed candidate identity');
    assert.deepEqual(after, { ...first, version });
    assert.equal(await fs.readFile(marker, 'utf8'), 'retained');
    // app.isReady() alone only says Electron initialized. Also verify the
    // installed candidate's actual renderer and authenticated-settings IPC
    // have finished starting before testing its ordinary tray/app quit.
    const rendererReady = mainExpr("const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')); if(!w || w.webContents.isLoading()) return false; const state=await w.webContents.executeJavaScript('window.api?.getSessionStatus()'); return !!state && state.phase !== 'restoring';");
    await until(() => live.observe(rendererReady, 'candidate renderer and session startup'), 'candidate renderer and session startup', 60_000);
    if(storageFixture) { const observed=await until(()=>live.observe(probeStorage(storageFixture,false),'candidate fixture preferences'),'candidate fixture preferences'); assert.deepEqual(observed,storageFixture); console.log('Theme and saved chat storage retained.'); }
    console.log('Candidate renderer is ready.');
    console.log('PASS installed ' + baseline + ' → ' + version + '; profile retained; production provider restored.');
    await live.quit('candidate');
    live = undefined;
  } finally {
    console.log('Loopback requests:', [...requests].join(', ') || '(none)');
    if (live) console.log('App diagnostics on incomplete verification:', JSON.stringify(live.diagnostics()));
    updaterWatch?.cancel();
    live?.kill();
    server.closeAllConnections();
    server.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
