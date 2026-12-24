// Child process for the Live Voice engine test. Runs the rebuilt engine against a fake Electron whose hidden audio
// window behaves like flow-dist/audio.js (mic start, stop, play, flush, mute), then prints what happened as JSON.
// No network, no real Electron, no Gemini call.
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const enginePath = process.argv[2];
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-live-voice-'));

const loose = () =>
  new Proxy(function () {}, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : loose()),
    apply: () => loose(),
    construct: () => loose(),
  });

const ipcMain = new EventEmitter();
ipcMain.handlers = new Map();
ipcMain.handle = (ch, fn) => ipcMain.handlers.set(ch, fn);
const commands = [];
let startMode = 'ok'; // 'ok' | 'denied'
let micWindow = null;

class MicWindow {
  webContents = new EventEmitter();
  destroyed = false;
  constructor() {
    micWindow = this;
    this.webContents.send = (command, ...args) => {
      commands.push([command, ...args.map((a) => (a instanceof ArrayBuffer ? { bytes: a.byteLength } : a))]);
      const e = { sender: this.webContents };
      if (command === 'audio:start') {
        if (startMode === 'denied') ipcMain.emit('audio:failed', e, 'audio:started', 'NotAllowedError: Permission denied');
        else ipcMain.emit('audio:started', e);
      }
      if (command === 'audio:stop') ipcMain.emit('audio:stopped', e);
    };
  }
  loadFile() { return Promise.resolve(); }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.webContents.emit('destroyed'); }
}

const electron = {
  app: {
    getPath: () => userData,
    isPackaged: false,
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings() {},
  },
  ipcMain,
  nativeTheme: { shouldUseDarkColors: false },
  powerMonitor: { on() {} },
  screen: { on() {}, getAllDisplays: () => [], getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }) },
  clipboard: { writeText() {} },
  dialog: {},
  safeStorage: { isEncryptionAvailable: () => false },
  // Only the hidden audio window is a real fake. The overlay and answer windows stay permissive stand-ins.
  BrowserWindow: class {
    constructor(opts = {}) {
      if (opts.show === false && opts.width === undefined && opts.webPreferences?.backgroundThrottling === false) return new MicWindow();
      return loose();
    }
  },
  session: { defaultSession: { setPermissionRequestHandler() {} } },
  shell: loose(),
  systemPreferences: loose(),
  desktopCapturer: loose(),
  globalShortcut: loose(),
};
const uiohook = {
  UiohookKey: { CtrlRight: 3613, AltRight: 3640, ShiftRight: 54, F23: 100, F8: 66, F9: 67, F10: 68, F11: 87, F12: 88 },
  uIOhook: { on() {}, start() {}, stop() {} },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return electron;
  if (request === 'uiohook-napi') return uiohook;
  return origLoad.call(this, request, ...rest);
};

const tick = () => new Promise((resolve) => setImmediate(resolve));
const chunk = () => new Int16Array(640).fill(100).buffer;
const sendChunk = () => ipcMain.emit('audio:chunk', { sender: micWindow.webContents }, chunk());
const names = () => commands.map((c) => c[0]);

(async () => {
  const mod = require(enginePath);
  const events = { failures: [], idle: 0 };
  const {createOwnerSession}=require('../../flow-owner-session');
  let identity={issuer:'https://fixture.example',accountId:'fixture-account',installationId:'fixture-install'};
  const ownerSession=createOwnerSession({identity:()=>identity});
  const lease=ownerSession.sync(),trustedEvent={sender:{},senderFrame:{}};
  const {createOwnerStore}=require('../../flow-owner-store');
  const protectedStore=createOwnerStore({root:path.join(userData,'private-fixture'),session:ownerSession,crypto:{
    isEncryptionAvailable:()=>true,
    encryptString:value=>Buffer.from(value).map(byte=>byte^165),
    decryptString:buffer=>Buffer.from(buffer).map(byte=>byte^165).toString(),
  }});
  const engine = mod.startFlowEngine({
    owner:{session:ownerSession,storage:protectedStore,isTrustedFrame:e=>e===trustedEvent},
    gateway: { isSignedIn: () => true, config: () => ({ baseUrl: 'http://127.0.0.1:9', getAccessToken: () => 'token', installationId: 'inst' }) },
    onLiveVoiceFailure: (m) => events.failures.push(m),
    onLiveVoicePlaybackIdle: () => { events.idle++; },
  });
  const out = { members: Object.keys(engine) };
  const heard = [];

  // 1. Start: the call owns the microphone. Chunks reach the call, playback and mute commands reach the audio page.
  out.start = await engine.startLiveVoice((c) => heard.push(c.length));
  out.activeAfterStart = engine.isLiveVoiceActive();
  sendChunk();
  out.heardAfterFirstChunk = heard.length;
  engine.muteLiveVoice(true);
  sendChunk();
  out.heardWhileMuted = heard.length;
  engine.muteLiveVoice(false);
  sendChunk();
  out.heardAfterUnmute = heard.length;
  engine.playLiveVoice(Buffer.alloc(4800));
  const oldEpoch=commands.at(-1)[2];
  engine.interruptLiveVoice();
  engine.playLiveVoice(Buffer.alloc(2400));
  const nextEpoch=commands.at(-1)[2];
  ipcMain.emit('audio:idle', { sender: micWindow.webContents },oldEpoch);
  ipcMain.emit('audio:idle', { sender: micWindow.webContents });
  ipcMain.emit('audio:idle', { sender: {} },nextEpoch);
  out.staleIdleEvents=events.idle;
  ipcMain.emit('audio:idle', { sender: micWindow.webContents },nextEpoch);
  ipcMain.emit('audio:idle', { sender: micWindow.webContents },nextEpoch);
  out.idleEvents = events.idle;
  out.playCommands = commands.filter((c) => ['audio:play', 'audio:flush', 'audio:mute'].includes(c[0]));

  // 2. Exclusive: dictation in chat, a second call and a mic test are refused while the call is on.
  out.chatVoiceWhileLive = await engine.startChatVoice();
  out.secondCall = await engine.startLiveVoice(() => {});
  const record = ipcMain.handlers.get('debug:record');
  out.debugWhileLive=await record(trustedEvent,lease.epoch,1);

  // 3. End, then dictation right away: no wait, the mic command order stays start, stop, start.
  const before = commands.length;
  const stopping = engine.stopLiveVoice();
  out.activeDuringStop = engine.isLiveVoiceActive();
  const dictation = engine.startChatVoice();
  await stopping;
  out.dictationAfterEnd = await dictation;
  out.orderAfterEnd = names().slice(before).filter((n) => n === 'audio:start' || n === 'audio:stop');
  out.playAfterEnd = (engine.playLiveVoice(Buffer.alloc(4)), names().slice(before).includes('audio:play'));
  engine.resetSession();
  await tick();
  await tick();

  // 4. A denied microphone: reported with a code, nothing stays owned, a later call can start.
  startMode = 'denied';
  out.denied = await engine.startLiveVoice(() => {});
  out.activeAfterDenied = engine.isLiveVoiceActive();
  startMode = 'ok';
  out.afterDenied = await engine.startLiveVoice(() => {});

  // 5. The microphone dies during a call: speaker released, owner told once, dictation allowed again.
  const mark = commands.length;
  ipcMain.emit('audio:failed', { sender: micWindow.webContents }, 'audio:stream', 'Microphone disconnected');
  await tick();
  await tick();
  out.failures = events.failures;
  out.activeAfterFailure = engine.isLiveVoiceActive();
  out.stopAfterFailure = names().slice(mark).includes('audio:stop');
  out.flushBeforeStop = names().slice(mark).indexOf('audio:flush') < names().slice(mark).indexOf('audio:stop');

  // 6. Sign-out (resetSession) releases a running call.
  out.again = await engine.startLiveVoice(() => {});
  const mark2 = commands.length;
  engine.resetSession();
  await tick();
  await tick();
  out.activeAfterReset = engine.isLiveVoiceActive();
  out.stopAfterReset = names().slice(mark2).includes('audio:stop');

  // 7. Actual engine IPC isolation using synthetic account state and realistic
  // current frame and epoch. The model/audio are still synthetic.
  const assert=require('node:assert/strict');
  const invoke=(name,scope,...args)=>ipcMain.handlers.get(name)(trustedEvent,scope.epoch,...args);
  const now=new Date().toISOString();
  protectedStore.bind(lease,'memory',()=>true).put({notes:[{id:'note-A',text:'A note fixture',at:now}],reminders:[]});
  protectedStore.bind(lease,'history',()=>true).put([{id:'dict-A',text:'A transcription fixture',at:now,app:'fixture'}]);
  await invoke('personal:set',lease,{dictionary:[{term:'A term fixture'}]});
  engine.recordUsage({dictations:3},lease);
  assert.equal((await invoke('memory:get',lease)).notes[0].text,'A note fixture');
  assert.equal((await invoke('history:list',lease,''))[0].text,'A transcription fixture');
  assert.equal((await invoke('personal:get',lease)).dictionary[0].term,'A term fixture');
  assert.equal((await invoke('usage:get',lease)).totals.dictations,3);
  await assert.rejects(ipcMain.handlers.get('memory:get')({sender:{}},lease.epoch),/Not allowed/);
  identity={...identity,accountId:'fixture-account-B'};const b=ownerSession.sync();engine.resetSession();engine.refreshOwner();
  await assert.rejects(invoke('memory:get',lease),/session changed/i);
  assert.deepEqual((await invoke('memory:get',b)).notes,[]);
  assert.deepEqual(await invoke('history:list',b,''),[]);
  assert.deepEqual((await invoke('personal:get',b)).dictionary,[]);
  assert.equal((await invoke('usage:get',b)).totals.dictations,0);
  assert.equal(engine.recordUsage({dictations:10},lease),false);
  identity={...identity,accountId:'fixture-account'};const a2=ownerSession.sync();engine.resetSession();engine.refreshOwner();
  assert.equal((await invoke('memory:get',a2)).notes[0].text,'A note fixture');
  assert.equal((await invoke('usage:get',a2)).totals.dictations,3);
  await assert.rejects(invoke('history:remove',lease,'dict-A'),/session changed/i);
  assert.equal((await invoke('history:list',a2,''))[0].id,'dict-A');
  identity=null;ownerSession.revoke();engine.resetSession();engine.refreshOwner();
  await assert.rejects(invoke('memory:get',a2),/locked/i);
  const device=await ipcMain.handlers.get('settings:get')(trustedEvent,null);
  assert.equal(device.privateStorage.available,false);
  assert.equal(device.app.keepHistory,false);
  out.ownerIsolation=true;
  // 8. Engine stop releases a running call.
  out.third = await engine.startLiveVoice(() => {});
  const mark3 = commands.length;
  engine.stop();
  await tick();
  await tick();
  out.stopAfterEngineStop = names().slice(mark3).includes('audio:stop');

  process.stdout.write(JSON.stringify(out));
  fs.rmSync(userData, { recursive: true, force: true });
  process.exit(0);
})().catch((error) => {
  process.stderr.write(String(error?.stack || error));
  process.exit(1);
});
