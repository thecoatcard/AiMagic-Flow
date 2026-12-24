const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { buildSync } = require('esbuild');

// Compile only these source modules in memory. Every native dependency is replaced.
const cache = new Map();
function load(name, mocks = {}) {
  if (!cache.has(name)) {
    const code = buildSync({
      entryPoints: [path.join(__dirname, '../src/desktop', name)],
      write: false, bundle: true, platform: 'node', format: 'cjs',
      external: ['electron', 'uiohook-napi', './win-foreground'],
    }).outputFiles[0].text;
    cache.set(name, new Function('module', 'require', '__dirname', code));
  }
  const mod = { exports: {} };
  cache.get(name)(mod, id => {
    if (id === 'node:path') return path;
    if (['node:child_process','node:fs/promises','node:os'].includes(id)) return require(id);
    assert.ok(Object.hasOwn(mocks, id), 'unmocked import: ' + id);
    return mocks[id];
  }, __dirname);
  return mod.exports;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

function fakeMic() {
  const ipcMain = new EventEmitter();
  const commands = [];
  const sent = [];
  class BrowserWindow {
    webContents = new EventEmitter();
    constructor() {
      this.webContents.send = (command, ...args) => {
        commands.push(command);
        sent.push([command, ...args]);
        const e = { sender: this.webContents };
        if (command === 'audio:start') ipcMain.emit('audio:started', e);
        if (command === 'audio:stop') {
          ipcMain.emit('audio:chunk', e, new Int16Array([1, 2, 3]).buffer);
          ipcMain.emit('audio:stopped', e);
        }
      };
    }
    loadFile() { return tick(); }
    isDestroyed() { return !!this.destroyed; }
    destroy() { this.destroyed = true; this.webContents.emit('destroyed'); }
  }
  const session = { defaultSession: { setPermissionRequestHandler(fn) { this.permission = fn; } } };
  const { MicCapture } = load('capture.js', { electron: { ipcMain, BrowserWindow, session } });
  return { mic: new MicCapture(), ipcMain, commands, sent, session: session.defaultSession };
}

test('stop during warm-up waits for start, drains the last chunk once and fences another start', async () => {
  const { mic, commands, ipcMain } = fakeMic();
  const chunks = [], next = [];
  const starting = mic.start(c => chunks.push(c));
  const duplicate = mic.start(() => assert.fail('duplicate stole microphone'));
  const stopping = mic.stop();
  assert.equal(mic.stop(), stopping);
  const restarting = mic.start(c => next.push(c));
  await assert.rejects(duplicate, /in use/);
  await Promise.all([starting, stopping, restarting]);
  assert.deepEqual(commands, ['audio:start', 'audio:stop', 'audio:start']);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].readInt16LE(4), 3);
  assert.equal(next.length, 0);
  ipcMain.emit('audio:chunk', { sender: {} }, new ArrayBuffer(2));
  assert.equal(next.length, 0);
  await mic.stop();
  assert.equal(next.length, 1);
  assert.equal(ipcMain.listenerCount('audio:stopped'), 0);
  assert.equal(ipcMain.listenerCount('audio:started'), 0);
});

test('live stream or renderer loss notifies once and the next recording recovers', async () => {
  for (const crash of [false, true]) {
    const { mic, ipcMain } = fakeMic();
    const errors = [];
    mic.onError = error => errors.push(error.message);
    await mic.start(() => {});
    const e = { sender: mic.win.webContents };
    if (crash) e.sender.emit('render-process-gone');
    else ipcMain.emit('audio:failed', e, 'audio:stream', 'unplugged');
    ipcMain.emit('audio:failed', e, 'audio:stream', 'late error');
    assert.equal(errors.length, 1);
    await assert.rejects(mic.stop(), /unplugged|unavailable/);
    await mic.start(() => {});
    await mic.stop();
    assert.equal(errors.length, 1);
  }
});

test('two quick press/release cycles do not leave a queued microphone running', async () => {
  const { mic, commands } = fakeMic();
  const received = [];
  const one = mic.start(() => received.push(1));
  const oneStop = mic.stop();
  const two = mic.start(() => received.push(2));
  const twoStop = mic.stop();
  await Promise.all([one, oneStop, two, twoStop]);
  assert.deepEqual(received, [1, 2]);
  assert.deepEqual(commands, ['audio:start', 'audio:stop', 'audio:start', 'audio:stop']);
  assert.equal(mic.onChunk, null);
});

test('audio permission is restricted to the hidden microphone window', async () => {
  const { mic, session } = fakeMic();
  const contents = (await mic.window()).webContents;
  const checks = [];
  for (const [sender, type] of [[contents, 'audio'], [{}, 'audio'], [contents, 'video']]) {
    session.permission(sender, 'media', allowed => checks.push(allowed), { mediaTypes: [type] });
  }
  assert.deepEqual(checks, [true, false, false]);
});

function editor() {
  const state = { text: 'original', version: 1, focus: 10, taps: [] };
  const edit = text => { state.text = text; state.version++; };
  const clipboard = {
    async readText() { return state.text; },
    async writeText(text) { await state.beforeWrite?.(text);edit(text);state.written?.(text); },
    async clear() { edit(''); },
  };
  const { Inserter } = load('inserter.js', {
    electron: { clipboard },
    'uiohook-napi': {
      UiohookKey: { Ctrl: 1, V: 2, C: 3, Z: 4, Enter: 5 },
      uIOhook: { keyToggle() {}, keyTap(key) { state.taps.push(key); state.onTap?.(key); } },
    },
    './win-foreground': { foregroundWindowId: () => state.focus, clipboardVersion: () => state.version },
  });
  return {state,edit,Inserter,inserter:new Inserter()};
}

test('switching windows during async clipboard writes never pastes, copies or presses into the new window', async () => {
  const { state, inserter } = editor();
  state.written = () => { state.focus = 11; };
  await assert.rejects(inserter.insert('hello', undefined, 10), /Active window changed/);
  assert.equal(state.text, 'original');
  state.focus = 10;
  await assert.rejects(inserter.copySelection(40, 10), /Active window changed/);
  await assert.rejects(inserter.press('enter', 10), /Active window changed/);
  assert.equal(state.text, 'original');
  assert.deepEqual(state.taps, []);
});

test('delayed owner-private clipboard copy drains before B activates and never overwrites a newer external copy',async()=>{
  const {createOwnerSession}=require('../../flow-owner-session');
  for(const newer of [null,'newer clipboard','private A fixture']){
    const {state,edit,Inserter}=editor();
    let identity={issuer:'https://fixture.example',accountId:'A',installationId:'install'};
    const owner=createOwnerSession({identity:()=>identity}),a=owner.sync();
    const inserter=new Inserter(()=>()=>owner.isCurrent(a),(current,work)=>owner.effect(current,work),work=>owner.cleanup(work));
    let entered,release;
    const started=new Promise(resolve=>entered=resolve),nativeGate=new Promise(resolve=>release=resolve);
    state.beforeWrite=async text=>{if(text==='private A fixture'){entered();await nativeGate;}};
    state.written=text=>{if(newer!==null&&text==='private A fixture')edit(newer);};
    const copy=inserter.copyTextOwned('private A fixture');
    await started;
    identity={...identity,accountId:'B'};owner.revoke();assert.equal(owner.sync(),null);assert.equal(owner.transitioning(),true);
    assert.equal(owner.capture(),null,'new private owner cannot activate during the old native write');
    release();assert.equal(await copy,false);await owner.drain();
    assert.equal(state.text,newer??'original','restore only the exact still-owned write');
    const b=owner.sync();assert.equal(b.accountId,'B');
    identity={...identity,accountId:'A'};const next=owner.sync();assert.notEqual(next,a);
    await assert.rejects(inserter.copyTextOwned('stale A copy'),/session changed/i);
    assert.equal(state.text,newer??'original');
  }
});

test('stale prefetch and rapid pastes preserve a newer user clipboard, even for the same text', async () => {
  const { state, edit, inserter } = editor();
  inserter.prepare();
  await inserter.prepared;
  edit('new clipboard');
  await inserter.insert('first', undefined, 10);
  assert.equal(inserter.pending.saved.text, 'new clipboard');
  edit('between');
  await inserter.insert('second', undefined, 10);
  assert.equal(inserter.pending.saved.text, 'between');
  edit('second');
  await new Promise(resolve => setTimeout(resolve, 280));
  assert.equal(state.text, 'second');
  assert.deepEqual(state.taps, [2, 2]);
  state.focus = 11;
  await assert.rejects(inserter.undoLast(11), /Active window changed/);
  assert.deepEqual(state.taps, [2, 2]);
});

test('selection probes wait for delayed copy, serialize against paste restoration and preserve external clipboard writes', async () => {
  const { state, edit, inserter } = editor();
  await inserter.insert('pasted', undefined, 10);
  state.onTap = () => setTimeout(() => edit('selection'), 50);
  assert.equal(await inserter.copySelection(200, 10), 'selection');
  assert.equal(state.text, 'original');
  state.onTap = () => { state.focus = 11; edit('other window'); };
  await assert.rejects(inserter.copySelection(200, 10), /Active window changed/);
  assert.equal(state.text, 'other window');
});

test('only the matched shortcut that started a hold can stop it, even after settings change', () => {
  const { createHotkeyHandler } = load('hotkey.js');
  const target = {
    state: 'idle', starts: 0, stops: 0,
    keyDown() { if (this.state === 'idle') { this.starts++; this.state = 'recording'; } },
    keyUp() { this.stops++; this.state = 'idle'; },
  };
  let key = 12;
  const mods = { ctrl: true, alt: false, shift: false, meta: false };
  const make = chord => createHotkeyHandler(target, () => 'hold', chord, Date.now, { latch: false });
  const dictate = make(() => ({ key, mods }));
  const ask = make(() => ({ key: 13, mods }));
  dictate.down(12, mods); dictate.down(12, mods);
  ask.up(13);
  ask.down(13, mods); ask.up(13);
  assert.equal(target.stops, 0);
  key = 14;
  dictate.up(12); dictate.up(12);
  assert.equal(target.stops, 1);
  assert.equal(target.starts, 1);
});

test('tap-only repeat train cannot oscillate between start and stop', () => {
  const { createHotkeyHandler } = load('hotkey.js');
  let now = 0;
  const target = { state: 'idle', keyDown() { this.state = 'recording'; }, keyUp() { this.state = 'idle'; } };
  const h = createHotkeyHandler(target, () => 'hold', () => ({ key: 23, tapOnly: true }), () => now);
  for (now = 0; now < 1000; now += 50) h.down(23);
  assert.equal(target.state, 'recording');
  now += 400;
  h.down(23);
  assert.equal(target.state, 'idle');
});

test('Live Voice playback, flush and mute go to the hidden audio page as copies, and idle only from that page', async () => {
  const { mic, sent, ipcMain } = fakeMic();
  mic.play(Buffer.alloc(4)); // no page yet: nothing to send to, nothing thrown
  mic.flush();
  mic.setMuted(true);
  assert.deepEqual(sent, []);

  await mic.start(() => {});
  const pooled = Buffer.from(new Int16Array([1, 2, 3, 4, 5, 6]).buffer).subarray(2, 10);
  mic.play(pooled);
  mic.play(Buffer.alloc(0));
  mic.flush();
  mic.setMuted(true);
  mic.setMuted(false);
  const live = sent.filter(([name]) => name !== 'audio:start');
  assert.deepEqual(live.map(([name]) => name), ['audio:play', 'audio:flush', 'audio:mute', 'audio:mute']);
  assert.equal(live[0][1].byteLength, 8, 'the page gets exactly the chunk, not the pool behind it');
  assert.deepEqual([...new Int16Array(live[0][1])], [2, 3, 4, 5]);
  assert.deepEqual([live[2][1], live[3][1]], [true, false]);

  let idle = 0;
  mic.onPlaybackIdle = () => { idle++; };
  const staleEpoch=live[0][2];
  assert.ok(Number.isSafeInteger(staleEpoch));
  ipcMain.emit('audio:idle', { sender: mic.win.webContents },staleEpoch);
  assert.equal(idle,0,'flush invalidates the previous playback epoch');
  mic.play(pooled);
  const currentEpoch=sent.at(-1)[2];
  assert.ok(currentEpoch>staleEpoch);
  ipcMain.emit('audio:idle', { sender: {} },currentEpoch);
  ipcMain.emit('audio:idle', { sender: mic.win.webContents });
  assert.equal(idle,0,'foreign sender and missing epoch are ignored');
  ipcMain.emit('audio:idle', { sender: mic.win.webContents },currentEpoch);
  ipcMain.emit('audio:idle', { sender: mic.win.webContents },currentEpoch);
  assert.equal(idle,1,'exact current epoch reports idle once');
  await mic.stop();
});

test('Live Voice commands after the page is destroyed do nothing', async () => {
  const { mic, sent } = fakeMic();
  await mic.start(() => {});
  mic.win.destroy();
  const before = sent.length;
  mic.play(Buffer.alloc(4));
  mic.flush();
  mic.setMuted(true);
  assert.equal(sent.length, before);
});
test('owner-private copy fails closed when native clipboard sequence cannot be verified',async()=>{
 const {state,inserter}=editor();state.version=undefined;
 assert.equal(await inserter.copyTextOwned('private fixture'),false);
 assert.equal(state.text,'original');
});

test('answer/reminder popup copy uses captured owner lease and drains a delayed native write',async()=>{
 const {createOwnerSession}=require('../../flow-owner-session');
 const {state,Inserter}=editor();const ipcMain=new EventEmitter();
 const {AnswerWindow}=load('answer-window.js',{electron:{ipcMain}});
 let identity={issuer:'https://fixture.example',accountId:'A',installationId:'install'};
 const owner=createOwnerSession({identity:()=>identity}),a=owner.sync();
 const inserter=new Inserter(()=>()=>owner.isCurrent(a),(current,work)=>owner.effect(current,work),work=>owner.cleanup(work));
 let pending,entered,release;const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 state.beforeWrite=async text=>{if(text==='A reminder'){entered();await gate;}};
 const answer=new AnswerWindow(()=>({x:0,y:0}),{},()=>true,{getOwnerLease:()=>owner.capture(),isOwnerCurrent:lease=>owner.isCurrent(lease),copyOwnedText:(text,lease)=>pending=inserter.copyTextOwned(text,()=>owner.isCurrent(lease))});
 const webContents={mainFrame:{}};answer.win={webContents};answer.mode='reminder';answer.displayLease=a;answer.displayText='A reminder';
 const sender={sender:webContents,senderFrame:webContents.mainFrame};
 ipcMain.emit('answer:copy',{sender:webContents,senderFrame:{}});assert.equal(pending,undefined);
 ipcMain.emit('answer:copy',sender);await started;identity={...identity,accountId:'B'};owner.revoke();assert.equal(owner.sync(),null);
 const first=pending;ipcMain.emit('answer:copy-text',sender,'late A text');assert.equal(pending,first);
 release();assert.equal(await pending,false);await owner.drain();assert.equal(owner.sync().accountId,'B');assert.equal(state.text,'original');
});
