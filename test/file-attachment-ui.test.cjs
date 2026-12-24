// Exercise the real Windows renderer and preload with synthetic IPC. No app main, hardware or gateway.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

if (!process.versions.electron) {
  require('node:test')('drag-and-drop attachment composer through real renderer and preload', {
    skip: process.platform !== 'win32',
  }, () => {
    const tmp = fs.realpathSync(os.tmpdir());
    const profile = fs.mkdtempSync(path.join(tmp, 'flow-file-ui-test-'));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
      const result = require('node:child_process').spawnSync(require('electron'), [__filename, profile], {
        env, encoding: 'utf8', windowsHide: true, timeout: 60000,
      });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stderr + result.stdout);
    } finally {
      if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('flow-file-ui-test-')) {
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
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_win, _permission, reply) => reply(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, reply) => reply({ cancel: true }));
    const root = path.resolve(__dirname, '..');
    const win = new BrowserWindow({
      show: false, width: 720, height: 500,
      webPreferences: { preload: path.join(root, 'preload.js'), sandbox: true, contextIsolation: true },
    });
    const sessionState = { authenticated: true, phase: 'authenticated', email:'ui@example.invalid',user:{accountId:'fixture-ui'},privateStorageRevision:1,baseUrl:'https://fixture.invalid' };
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
      'gates:get': () => ({ ok: true, gates: { apps: true, liveVoice: true } }),
      'approval:auto-status': () => ({ ok: true, ...auto }),
      'approval:auto-set': (on) => {
        auto = { available: true, enabled: on === true, expiresAt: on === true ? Date.now() + 60000 : null };
        win.webContents.send('approval:auto-status', auto);
        return { ok: true, ...auto };
      },
      'control:browser-reset-profile': () => ({ok:true}),
      'apps:disconnect': (slug,marker) => { assert.equal(slug,'gmail');assert.equal(marker,'a'.repeat(64));return {ok:true}; },
      'apps:list': () => ({ ok: true, items: [{ slug:'gmail',name:'Gmail',connected:true,connectionState:'connected',connectionLabel:'123abc',disconnectMarker:'a'.repeat(64) },{slug:'notion',name:'Notion',connected:false,connectionState:'unknown'}], cursor: null }),
      'apps:featured': () => ({ ok: true, items: [{slug:'googlecalendar',name:'Calendar',connected:false,connectionState:'pending'},{slug:'slack',name:'Slack',connected:false,connectionState:'disconnected'}] }),
      'chat:voice-start': () => ({ ok: true }),
      'chat:voice-stop': () => ({ ok: true, text: 'Partial speech', warning: 'Review the recovered words.' }),
      'dictation:status': () => failed,
      'dictation:retry-last': () => { status({ state: 'done', canCopy: true }); return { ok: true }; },
      'dictation:copy-last': () => true,
      'dictation:discard-retry': () => status({ state: 'hidden' }),
    };
    for (const [channel, handler] of Object.entries(handlers)) {
      ipcMain.handle(channel, (_event, ...args) => { calls.push(channel); return handler(...args); });
    }
    const run = (fn) => win.webContents.executeJavaScript('(' + fn.toString() + ')()');
    const waitFor = async (fn) => {
      const end = Date.now() + 5000;
      while (!await run(fn)) {
        assert.ok(Date.now() < end, 'Timed out waiting for ' + fn);
        await delay(25);
      }
    };
    const requests = [];
    ipcMain.on('chat:start', (_event, payload) => requests.push(protectedGui.accept(_event,payload)));
    const errors = [];
    win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') errors.push(message); });
    const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:win,getStatus:()=>sessionState});
  await win.loadFile(path.join(root, 'index.html'));
    await waitFor(() => !document.getElementById('auto-approval-toggle').disabled);
    assert.equal(await run(() => document.getElementById('auto-approval-toggle').getAttribute('aria-checked')), 'false');
    assert.equal(calls.includes('approval:auto-set'), false);
    await waitFor(() => document.getElementById('aiMagic-chat-input').checkVisibility());
    assert.ok(await run(() => document.getElementById('flow-setup-banner').hidden));
    await waitFor(() => document.getElementById('aiMagic-live-voice-btn').checkVisibility());
    const drop = async (name, content) => win.webContents.executeJavaScript(`(() => {
      const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File([${JSON.stringify(content)}],${JSON.stringify(name)}));
      const composer = document.querySelector('.aimagic-composer');
      composer.dispatchEvent(new DragEvent('dragenter',{dataTransfer,bubbles:true,cancelable:true}));
      composer.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
    })()`);
    await run(() => {
      window.fileReads = 0;
      const original = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function() { window.fileReads++; return original.call(this); };
    });
    await drop('fixture.txt','private fixture document');
    await waitFor(() => document.querySelector('.flow-attachment-chip .flow-attachment-name')?.textContent === 'fixture.txt');
    assert.equal(await run(()=>window.fileReads),0);
    assert.equal(requests.length,0);
    assert.ok(await run(()=>document.getElementById('aiMagic-chat-send-btn').disabled));
    await drop('bad.exe','binary');
    assert.match(await run(()=>document.getElementById('chat-attachment-status').textContent), /Supported files/);
    assert.equal(await run(()=>document.querySelectorAll('.flow-attachment-chip').length),1);
    await run(()=>document.querySelector('.flow-attachment-chip button').click());
    assert.equal(await run(()=>document.querySelectorAll('.flow-attachment-chip').length),0);
    await run(() => {
      const picker=document.getElementById('chat-file-picker');
      const dt=new DataTransfer();
      dt.items.add(new File(['private fixture document'],'fixture.txt'));
      picker.files=dt.files; picker.dispatchEvent(new Event('change'));
    });
    assert.equal(await run(()=>window.fileReads),0);
    assert.equal(await run(()=>document.querySelectorAll('.flow-attachment-chip').length),1);
    const screenshot=await run(()=>{const c=document.createElement('canvas');c.width=100;c.height=100;const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,100,100);ctx.fillStyle='black';ctx.fillRect(0,0,50,100);return c.toDataURL('image/jpeg');});
    await win.webContents.executeJavaScript('attachScreenshot('+JSON.stringify(screenshot)+')');
    await run(()=> {
      const input=document.getElementById('aiMagic-chat-input');
      input.value='Summarize my document';input.dispatchEvent(new Event('input'));
      document.getElementById('aiMagic-chat-send-btn').click();
    });
    const deadline=Date.now()+5000;
    while(!requests.length) { assert.ok(Date.now()<deadline,'chat request was not sent: '+await run(()=>document.getElementById('aiMagic-chat-messages').textContent)+' | '+await run(()=>document.getElementById('aiMagic-chat-mic-status').textContent)); await delay(25); }
    assert.equal(requests.length,1);
    assert.equal(requests[0].prompt,'Summarize my document');
    assert.equal(requests[0].imageData,screenshot);
    assert.deepEqual(requests[0].attachments,[{mimeType:'text/plain',data:Buffer.from('private fixture document').toString('base64')}]);
    assert.equal(await run(()=>window.fileReads),1);
    assert.ok(await run(()=>document.getElementById('chat-file-attach').disabled));
    assert.equal(await run(()=>document.querySelectorAll('.flow-attachment-chip').length),0);
    assert.ok(!(await run(()=>localStorage.getItem('aimagic_chat_conversations_v1')||'')).includes('private fixture document'));
    assert.ok(!JSON.stringify(protectedGui.read(requests[0].conversationId)).includes('private fixture document'));
    assert.equal(protectedGui.read(requests[0].conversationId).messages[0].attachmentCount,1);const browserStorage=await run(()=>JSON.stringify(localStorage));assert.ok(!browserStorage.includes('private fixture document')&&!browserStorage.includes('attachmentCount')&&!browserStorage.includes('fixture.txt'));
    await drop('late.txt','ignored while streaming');
    assert.equal(await run(()=>document.querySelectorAll('.flow-attachment-chip').length),0);
    protectedGui.send(requests[0].requestId,'chat:done','Fixture answer');
    await waitFor(()=>!document.getElementById('chat-file-attach').disabled);
    let savedId;
    ipcMain.handle('chat:download-file', (_event,id) => { savedId=id; return {ok:true}; });
    await run(()=>{
      const input=document.getElementById('aiMagic-chat-input');
      input.value='Make a PDF about Java';input.dispatchEvent(new Event('input'));
      document.getElementById('aiMagic-chat-send-btn').click();
    });
    const timeout=Date.now()+5000;
    while(requests.length<2){assert.ok(Date.now()<timeout);await delay(25);}
    const requestId=requests[1].requestId;
    const card={id:'fixture-id',name:'notes.pdf',bytes:2048};
    protectedGui.send(requestId,'chat:file',card);
    win.webContents.send('chat:file',{requestId:requests[0].requestId,value:{...card,id:'stale'}});
    protectedGui.send(requestId,'chat:done','Created notes.pdf.');
    await waitFor(()=>!!document.querySelector('.generated-file button'));
    await run(()=>[...document.querySelectorAll('.generated-file button')].find(button=>button.textContent==='Download').click());
    await waitFor(()=>document.querySelector('.generated-file small').textContent==='Saved');
    assert.equal(savedId,card.id);
    ipcMain.handle('chat:file-info',(_event,id)=>id===card.id?card:null);
    await run(()=>{window.savedChat=activeConversationId;document.querySelector('[data-new-chat]').click();});
    await run(()=>openConversation(window.savedChat));
    await waitFor(()=>document.querySelector('.generated-file strong')?.textContent==='notes.pdf');
    await drop('second.txt','unsent');
    await waitFor(()=>document.querySelectorAll('.flow-attachment-chip').length===1);
    await run(()=>document.querySelector('[data-new-chat]').click());
    assert.equal(await run(()=>document.querySelectorAll('.flow-attachment-chip').length),0);
    await drop('account.txt','unsent');
    await waitFor(()=>document.querySelectorAll('.flow-attachment-chip').length===1);
    win.webContents.send('auth:session-changed',{authenticated:false,phase:'signed-out'});
    await waitFor(()=>document.querySelectorAll('.flow-attachment-chip').length===0);
    assert.equal(await run(()=>window.fileReads),1);
    assert.equal(requests.length,2);
    assert.deepEqual(errors,[]);
    app.exit(0);
  }).catch((error) => { console.error(error); app.exit(1); });
}
