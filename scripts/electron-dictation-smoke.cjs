// Windows only. From AiMagic-Flow run
//   node scripts/electron-dictation-smoke.cjs <clients.json>
// Start AiMagicBackend's disposable benchmark-integrations.mjs --flow-live fixture first.
// The engine and audio page are real. Native inputs, clipboard and foreground window are fakes.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { isBuiltin } = require('node:module');
const { setTimeout: sleep } = require('node:timers/promises');
const root = path.resolve(__dirname, '..');
const prefix = 'flow-mic-smoke-';
const expected = 'The quick brown fox.';

function readFixture(file) {
  const { base, tokens, flowLive } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(flowLive, true, 'Requires an isolated --flow-live fixture');
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  const token = tokens.flow;
  const { installation_id: installationId } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
  assert.ok(installationId);
  return { baseUrl: base, getAccessToken: () => token, installationId };
}

// Six seconds of 48 kHz mono, with initial silence to select the fixture's normal PCM scenario.
function makeWav() {
  const rate = 48000;
  const wav = Buffer.alloc(44 + 6 * rate * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(2 * rate, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = rate * 0.06; i < rate * 6; i++) {
    const w = 2 * Math.PI * i / rate;
    const signal = Math.sin(w * 280 + 2 * Math.sin(w * 9)) + 0.45 * Math.sin(w * 520);
    wav.writeInt16LE(Math.round(13000 * (0.6 + 0.28 * Math.sin(w * 6)) * signal), 44 + 2 * i);
  }
  return wav;
}

function launch() {
  const { execFileSync } = require('node:child_process');
  assert.equal(process.platform, 'win32');
  assert.ok(process.argv[2], 'Pass the disposable --flow-live clients.json path');
  const fixture = path.resolve(process.argv[2]);
  readFixture(fixture);
  const temp = fs.realpathSync(os.tmpdir());
  const profile = fs.mkdtempSync(path.join(temp, prefix));
  try {
    const wav = path.join(profile, 'synth.wav');
    fs.writeFileSync(wav, makeWav());
    const options = { cwd: root, stdio: 'inherit', windowsHide: true, timeout: 90000 };
    execFileSync(process.execPath, ['flow-engine-src/build.mjs', path.join(profile, 'engine.cjs')], options);
    execFileSync(require('electron'), [
      '--user-data-dir=' + profile, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      '--use-file-for-fake-audio-capture=' + wav, '--mute-audio', '--disable-background-networking',
      '--disable-component-update', '--no-first-run', '--no-default-browser-check', __filename,
    ], { ...options, env: {
      ...process.env, NODE_USE_ENV_PROXY: '0', NO_PROXY: '127.0.0.1',
      FLOW_SMOKE_PROFILE: profile, FLOW_SMOKE_FIXTURE: fixture,
    } });
  } finally {
    const target = fs.realpathSync(profile);
    assert.equal(path.dirname(target), temp);
    assert.equal(target, profile);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function run() {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  const profile = process.env.FLOW_SMOKE_PROFILE;
  assert.equal(path.dirname(profile), fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(profile).startsWith(prefix));
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'), profile);
  assert.equal(app.commandLine.getSwitchValue('use-file-for-fake-audio-capture'), path.join(profile, 'synth.wav'));
  for (const flag of ['use-fake-device-for-media-stream', 'use-fake-ui-for-media-stream', 'mute-audio']) {
    assert.ok(app.commandLine.hasSwitch(flag), flag);
  }
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
  const cfg = readFixture(process.env.FLOW_SMOKE_FIXTURE);
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_event, callback) => callback({ cancel: true }));

  let take, audioWindow, audioLoaded = false, starts = 0, frames = 0, requests = 0;
  const nativeFetch = globalThis.fetch;
  const NativeSocket = globalThis.WebSocket;
  cfg.fetch = globalThis.fetch = async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, cfg.baseUrl);
    assert.ok(init.method === 'DELETE' ? /^\/v1\/ai\/live\/sessions\/[\w-]+$/.test(target.pathname)
      : ['/v1/ai/live/sessions', '/v1/ai/generate'].includes(target.pathname));
    requests++;
    return nativeFetch(url, { ...init, redirect: 'error' });
  };
  cfg.createWebSocket = globalThis.WebSocket = function (url, protocols) {
    assert.equal(url, cfg.baseUrl.replace(/^http:/, 'ws:') + '/v1/ai/live/connect');
    const recording = take;
    recording.sockets++;
    const ws = new NativeSocket(url, protocols);
    const send = ws.send.bind(ws);
    ws.send = data => {
      if (typeof data !== 'string') {
        assert.equal(recording.ends, 0, 'Late PCM after audio_end');
        recording.sent.push(Buffer.from(data));
      } else if (JSON.parse(data).type === 'audio_end') recording.ends++;
      return send(data);
    };
    return ws;
  };

  const hooks = new EventEmitter();
  const keys = { F9: 72, CtrlRight: 71, Ctrl: 1, Meta: 2, Alt: 3, Shift: 4, AltRight: 5, ShiftRight: 6, MetaRight: 7, V: 8, C: 9 };
  let hwnd = 91, clip = 'original', version = 1;
  const pastes = [];
  hooks.start = hooks.stop = hooks.keyToggle = () => {};
  hooks.keyTap = key => {
    if (key === keys.C) return; // Simulate no text selected.
    assert.equal(key, keys.V);
    pastes.push({ text: clip.trim(), hwnd });
    take.pasted = performance.now();
  };
  const clipboard = {
    readText: async () => clip,
    writeText: async text => { clip = text; version++; },
    clear: async () => { clip = ''; version++; },
  };
  const koffi = { load: name => ({ func(declaration) {
    if (name === 'user32.dll' && declaration.includes('GetForegroundWindow')) return () => hwnd;
    if (name === 'user32.dll' && declaration.includes('GetClipboardSequenceNumber')) return () => version;
    throw Error('Native API disabled');
  } }) };
  const handlers = {};
  const ipc = {
    on: ipcMain.on.bind(ipcMain), removeListener: ipcMain.removeListener.bind(ipcMain),
    handle(channel, handler) { handlers[channel] = handler; ipcMain.handle(channel, handler); },
  };
  const dist = path.join(root, 'flow-dist');
  function AudioWindow(options) {
    assert.equal(options.show, false);
    assert.equal(options.webPreferences.preload, path.join(dist, 'preload.js'));
    audioWindow = new BrowserWindow({ ...options, show: false, skipTaskbar: true, focusable: false });
    audioWindow.show = audioWindow.showInactive = () => { throw Error('Unexpected visible window'); };
    audioWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    audioWindow.webContents.once('did-finish-load', () => {
      assert.ok(audioWindow.webContents.getURL().endsWith('/audio.html'));
      audioLoaded = true;
    });
    return audioWindow;
  }

  // Run the fresh, unminified build with native dependencies replaced at its CommonJS boundary.
  function load(name) {
    if (name === 'electron') return {
      app, BrowserWindow: AudioWindow, clipboard, ipcMain: ipc, session,
      screen: new EventEmitter(), powerMonitor: new EventEmitter(),
    };
    if (name === 'uiohook-napi') return { uIOhook: hooks, UiohookKey: keys };
    if (name === 'koffi') return koffi;
    if (name === 'node:child_process' || name === 'child_process') return {};
    if (isBuiltin(name)) return require(name);
    throw Error('Disabled dependency ' + name);
  }
  const src = path.join(profile, 'engine.cjs');
  const mod = { exports: {} };
  const api = new Function('module', 'exports', 'require', '__dirname', '__filename',
    fs.readFileSync(src, 'utf8') + '\nreturn { startFlowEngine, Overlay, AnswerWindow };')(mod, mod.exports, load, dist, src);
  for (const name of ['refresh', 'refreshPending', 'show', 'level', 'reassert']) api.Overlay.prototype[name] = () => {};
  for (const name of ['warm', 'reassert', 'refreshQueue']) api.AnswerWindow.prototype[name] = () => {};
  fs.writeFileSync(path.join(profile, 'flow-config.json'), JSON.stringify({ version: 1, app: {
    hotkey: 'F9', mode: 'hold', askHotkey: '', guideDismissed: true, muteWhileDictating: false,
    keepHistory: false, soundCues: false, useWindowContext: false, micDeviceId: '',
  } }));
  const testKeys = [];
  ipcMain.on('audio:started', () => { starts++; });
  ipcMain.on('audio:chunk', (_event, data) => {
    frames++;
    take.first ??= performance.now();
    take.pcm.push(Buffer.from(data));
  });
  const engine = api.startFlowEngine({
    gateway: { isSignedIn: () => true, config: () => cfg },
    onOpenSettings() { throw Error('Unexpected settings window'); },
    onSettingsEvent(channel, value) {
      if (channel === 'keytest:event') testKeys.push(value.type);
      if (take && channel === 'mic:level' && value > 0) take.voiced++;
      if (take && channel === 'dictation:status' && ['done', 'error'].includes(value.state)) take.status = value;
    },
  });

  const emit = type => hooks.emit(type, { keycode: keys.F9, altKey: false, ctrlKey: false, shiftKey: false, metaKey: false });
  async function until(predicate, stage) {
    const deadline = performance.now() + 12000;
    while (!predicate()) {
      assert.ok(performance.now() < deadline, 'Timed out during ' + stage);
      await sleep(10);
    }
  }
  async function cycle(mode) {
    const chat = mode === 'chat';
    const before = pastes.length;
    const started = performance.now();
    take = { pcm: [], sent: [], sockets: 0, ends: 0, voiced: 0 };
    if (chat) {
      const result = await engine.startChatVoice();
      assert.ok(result.ok, result.error);
    } else {
      emit('keydown');
      emit('keydown');
    }
    await until(() => take.status || (take.voiced >= 3 && take.pcm.length >= 10), mode + ' capture');
    assert.ok(!take.status, take.status?.message);
    if (mode === 'focus-change') hwnd++;
    const release = performance.now();
    if (chat) {
      const [a, b] = await Promise.all([engine.stopChatVoice(), engine.stopChatVoice()]);
      assert.ok(a.ok, a.error);
      assert.equal(a.text.trim(), expected);
      assert.deepEqual(a, b);
      assert.equal(engine.isChatVoiceActive(), false);
    } else {
      emit('keyup');
      emit('keyup');
      await until(() => take.status, mode + ' completion');
      if (mode === 'focus-change') {
        assert.equal(take.status.state, 'error');
        assert.match(take.status.message, /window/i);
        assert.equal(take.status.canCopy, true);
      } else {
        assert.equal(take.status.state, 'done', take.status.message);
        assert.equal(take.status.canCopy, false);
        assert.deepEqual(pastes.at(-1), { text: expected, hwnd: 91 });
      }
    }
    assert.equal(pastes.length - before, mode === 'hold' ? 1 : 0);
    assert.equal(take.sockets, 1);
    assert.equal(take.ends, 1);
    assert.equal(take.pcm[0].length, 1280);
    assert.ok(Buffer.concat(take.pcm).equals(Buffer.concat(take.sent)), 'PCM lost or duplicated');
    console.log(mode, {
      frames: take.pcm.length, tailBytes: take.pcm.at(-1).length, firstPcmMs: Math.round(take.first - started),
      releaseToPasteMs: take.pasted ? Math.round(take.pasted - release) : null,
    });
    take = null;
  }

  try {
    await until(() => audioLoaded, 'audio preload');
    const fakeInputs = await audioWindow.webContents.executeJavaScript(
      'navigator.mediaDevices.enumerateDevices().then(ds => ds.filter(d => d.kind === "audioinput").map(d => /fake|synth\\.wav/i.test(d.label)))');
    assert.ok(fakeInputs.length && fakeInputs.every(Boolean), 'Expected only Chromium fake inputs');
    await handlers['keytest:start']();
    emit('keydown');
    emit('keyup');
    await sleep(350);
    assert.deepEqual(testKeys, ['down', 'up']);
    assert.deepEqual([starts, frames, requests, pastes.length], [0, 0, 0, 0]);
    for (const mode of ['hold', 'hold', 'hold', 'chat', 'focus-change']) await cycle(mode);
    await sleep(320); // Delayed clipboard restore.
    assert.equal(starts, 5);
    assert.equal(clip, 'original');
    assert.equal(audioWindow.isVisible(), false);
    console.log('Electron dictation smoke passed', { starts, frames, pastes: pastes.length });
  } finally {
    engine.stop();
  }
}

if (!process.versions.electron) {
  launch();
} else {
  const { app } = require('electron');
  const fail = error => {
    console.error('Electron dictation smoke failed', error.message);
    app.exit(1);
  };
  process.once('uncaughtException', fail);
  process.once('unhandledRejection', fail);
  setTimeout(() => fail(Error('Smoke deadline exceeded')), 70000).unref();
  run().then(() => app.exit(0), fail);
}
