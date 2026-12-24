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
        env, encoding: 'utf8', windowsHide: true, timeout: 60000,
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
      'settings:set': (revision,patch) => {assert.equal(revision,1);Object.assign(settings.app,patch);return settings;},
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
    const errors = [];
    win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') errors.push(message); });
    await win.loadFile(path.join(root, 'index.html'));
    await waitFor(() => !document.getElementById('auto-approval-toggle').disabled);
    assert.equal(await run(() => document.getElementById('auto-approval-toggle').getAttribute('aria-checked')), 'false');
    assert.equal(calls.includes('approval:auto-set'), false);
    await waitFor(() => document.getElementById('aiMagic-chat-input').checkVisibility());
    assert.ok(await run(() => document.getElementById('flow-setup-banner').hidden));
    await waitFor(() => document.getElementById('aiMagic-live-voice-btn').checkVisibility());
    const groups=await run(()=>{const previous=conversations;const prevActive=activeConversationId;const now=new Date(),y=new Date(),old=new Date();y.setDate(y.getDate()-1);old.setDate(old.getDate()-10);conversations=[{id:'today-test',title:'Today test',updatedAt:now.toISOString()},{id:'yesterday-test',title:'Yesterday test',updatedAt:y.toISOString()},{id:'old-test',title:'Older test',updatedAt:old.toISOString()}];activeConversationId='yesterday-test';renderSidebarHistory();const result={groups:[...document.querySelectorAll('.flow-history-group')].map(el=>el.textContent),current:document.querySelector('.sidebar-chat-open[aria-current="page"]')?.textContent};conversations=previous;activeConversationId=prevActive;renderSidebarHistory();return result;});
    assert.deepEqual(groups,{groups:['Today','Yesterday','Older'],current:'Yesterday test'});
    // Check each installed palette through the actual theme-change handler.
    await run(() => {const style=document.createElement('style');style.id='test-theme-motion-off';style.textContent='*, *::before, *::after { transition: none !important; animation: none !important; }';document.head.appendChild(style);});
    const themes = ['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
    const snapshotDir = process.env.AIMAGIC_UI_SNAPSHOT_DIR;
    if (snapshotDir) { const dest = fs.realpathSync(snapshotDir); const temp = fs.realpathSync(os.tmpdir()); assert.ok(dest.startsWith(temp + path.sep), 'snapshot directory must be under temp'); }
    const readTheme = (theme) => win.webContents.executeJavaScript(`(async()=>{const selector=document.getElementById('theme-select');selector.value=${JSON.stringify(theme)};selector.dispatchEvent(new Event('change'));await new Promise(requestAnimationFrame);const frame=document.querySelector('.aimagic-frame');const composer=document.querySelector('.aimagic-composer');const tool=document.querySelector('.flow-composer-tools');const probe=document.createElement('div');probe.style.backgroundColor='var(--panel)';probe.style.color='var(--brand-ink)';frame.appendChild(probe);const expected={panel:getComputedStyle(probe).backgroundColor,ink:getComputedStyle(probe).color};probe.remove();const css=getComputedStyle(composer);const send=getComputedStyle(document.getElementById('aiMagic-chat-send-btn'));const duplicates=[...document.querySelectorAll('[id]')].map(el=>el.id).filter((id,i,a)=>a.indexOf(id)!==i);return {theme:document.documentElement.dataset.palette||'',panel:css.backgroundColor,expectedPanel:expected.panel,sendInk:send.color,expectedInk:expected.ink,toolFits:tool.scrollWidth<=tool.clientWidth+1,composerVisible:composer.checkVisibility(),duplicates};})()`);
    const backgrounds=new Set();
    for(const size of [[720,500],[1440,900]]){
      win.setSize(...size); await delay(70);
      if(snapshotDir && size[0]===1440) await run(()=>{
        const chat=document.getElementById('aiMagic-chat-messages');
        chat.dataset.previewWelcome=chat.innerHTML;
        chatAppendBubble('user','Check the latest application updates.');
        const activity={v:1,outcome:'done',ms:18000,steps:[{label:'Search messages',ms:6000,status:'done'},{label:'Review updates',ms:8000,status:'done'},{label:'Prepare summary',ms:4000,status:'done'}]};
        const answer=chatAppendBubble('assistant','## Application updates summary\n- Two new application updates were found.\n- A follow-up draft is ready for your review.',false,[],null,activity);
        answer.querySelector('.wl-head')?.click();
        const preview=FlowApprovalCard.create(document,{id:'fixture-only',chatId:'fixture',title:'Review status update email',app:'Gmail',account:'example@example.invalid',operation:'Send email',details:{risk:'write',fields:[{label:'To',value:'team@example.invalid'},{label:'Subject',value:'Application status update'}]}},()=>{});
        answer.append(preview.el);
      });
      for(const theme of themes){
        const m=await readTheme(theme);
        assert.equal(m.panel,m.expectedPanel,'composer uses current theme surface: '+theme);
        assert.equal(m.sendInk,m.expectedInk,'send text uses current theme primary foreground: '+theme);
        assert.ok(m.composerVisible && m.toolFits,'composer visible without toolbar clipping: '+theme+' / '+size);
        assert.deepEqual(m.duplicates,[],'unique DOM IDs');
        backgrounds.add(m.panel);
        if(snapshotDir && size[0]===1440 && ['coatcard-dark','coatcard-light','monokai-like','high-contrast'].includes(theme)){win.webContents.invalidate();await delay(180);await win.webContents.capturePage();await delay(120);const png=await win.webContents.capturePage();fs.writeFileSync(path.join(snapshotDir,'chat-'+theme+'.png'),png.toPNG());}
      }
    }
    if(snapshotDir) await run(()=>{const c=document.getElementById('aiMagic-chat-messages');if(c.dataset.previewWelcome){c.innerHTML=c.dataset.previewWelcome;delete c.dataset.previewWelcome;}});
    assert.ok(backgrounds.size>=4,'themes must not collapse to a hardcoded surface');
    win.setSize(720,500);await readTheme('dark');
    await run(()=>document.getElementById('test-theme-motion-off').remove());
    await run(() => document.getElementById('composer-apps').click());
    await waitFor(() => document.getElementById('apps-connected').textContent.includes('Gmail'));
    assert.ok(await run(() => document.getElementById('apps-connected').textContent.includes('Connection ending 123abc')));
    assert.equal(await run(() => [...document.querySelectorAll('#apps-connected button')].filter(b=>b.textContent==='Disconnect').length),1);
    await run(()=>[...document.querySelectorAll('#apps-connected button')].find(b=>b.textContent==='Disconnect').click());
    await waitFor(()=>!document.getElementById('dialog').hidden);
    assert.match(await run(()=>document.getElementById('dlgtitle').textContent),/Gmail.*123abc/);
    assert.match(await run(()=>document.getElementById('dlgbody').textContent),/CoatCard/);
    assert.equal(calls.includes('apps:disconnect'),false);
    await run(()=>document.getElementById('dlgcancel').click());
    await waitFor(()=>document.getElementById('dialog').hidden);
    assert.equal(calls.includes('apps:disconnect'),false);
    await run(()=>[...document.querySelectorAll('#apps-connected button')].find(b=>b.textContent==='Disconnect').click());
    await run(()=>document.getElementById('dlgok').click());
    await waitFor(()=>document.getElementById('dialog').hidden);
    await delay(150);assert.equal(calls.filter(c=>c==='apps:disconnect').length,1);
    assert.equal(await run(() => [...document.querySelectorAll('#apps-featured li')].find(li=>li.textContent.includes('Authorization pending')).querySelectorAll('button').length),0);
    await run(() => document.getElementById('subnav-back').click());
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
    await run(()=>document.getElementById('browser-reset').click());
    await waitFor(()=>!document.getElementById('dialog').hidden);
    assert.match(await run(()=>document.getElementById('dlgbody').textContent),/Sign-ins/);
    assert.equal(calls.includes('control:browser-reset-profile'),false);
    await run(()=>document.getElementById('dlgcancel').click());
    await waitFor(()=>document.getElementById('dialog').hidden);
    assert.equal(calls.includes('control:browser-reset-profile'),false);
    await run(()=>document.getElementById('browser-reset').click());
    await run(()=>document.getElementById('dlgok').click());
    await waitFor(()=>document.getElementById('dialog').hidden);
    await delay(100); assert.equal(calls.filter(c=>c==='control:browser-reset-profile').length,1);
    await run(() => document.querySelector('[data-welcome-action="dictation"]').click());
    await waitFor(() => document.getElementById('retry-last').checkVisibility());
    await run(() => document.getElementById('guideshow').click());
    await waitFor(() => !document.getElementById('guide').hidden);
    assert.ok(await run(() => !document.getElementById('flow-setup-banner').hidden));
    await run(() => document.getElementById('guidehide').click());
    await waitFor(() => document.getElementById('guide').hidden && document.getElementById('flow-setup-banner').hidden);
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
