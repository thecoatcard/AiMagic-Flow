'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  require('node:test')('settings renderer discards stale account reads and writes, old connection poll and disconnect confirmation', { skip: process.platform !== 'win32' }, () => {
    const tmp = fs.realpathSync(os.tmpdir()), profile = fs.mkdtempSync(path.join(tmp, 'flow-settings-scope-fixture-'));
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    try {
      const result = require('node:child_process').spawnSync(require('electron'), [__filename, profile], { env, encoding: 'utf8', windowsHide:true, timeout: 45000 });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
    } finally {
      if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('flow-settings-scope-fixture-')) {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });
} else {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.setPath('userData', process.argv[2]); app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    let externalRequests=0;
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*','https://*/*','ws://*/*','wss://*/*'] }, (_d,reply)=>{externalRequests++;reply({cancel:true});});
    const win = new BrowserWindow({ show: false, width: 740, height: 540, webPreferences: {
      preload: path.join(root,'preload.js'), sandbox:true, contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true,
    }});
    win.webContents.setFrameRate(60);
    win.webContents.on('paint', () => {});
    win.webContents.startPainting();
    let account={authenticated:true,phase:'authenticated',email:'first@example.invalid',user:{accountId:'fixture-first'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'};
    const settings={app:{mode:'hold',hotkey:'F23',micDeviceId:'',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    for(const [channel, fn] of Object.entries({
      'auth:session-status':()=>account,'owner:revision':()=>account.privateStorageRevision??null,
      'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
      'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),
      'dictation:status':()=>({state:'hidden'}),'capture:list-windows':()=>({ok:true,items:[]}),
      'tasks:list':()=>({ok:true,items:[]}),
    })) ipcMain.handle(channel,fn);
    ipcMain.handle('approval:pending',()=>({ok:true,items:[]}));
    ipcMain.handle('chat:generate-title',()=>({ok:true,title:'Scroll fixture'}));
    const pending={}, disconnects=[];
    const defer=ch=>new Promise(resolve=>(pending[ch]??=[]).push(resolve));
    for (const ch of ['feedback:list','feedback:send','referrals:get','referrals:gift','announcements:list','apps:connect','apps:connection-status','apps:set-disabled','apps:list','memory:get']) ipcMain.handle(ch,()=>defer(ch));
    ipcMain.handle('apps:disconnect',(_e,...args)=>{disconnects.push(args);return {ok:true};});
    ipcMain.handle('apps:featured',()=>({ok:true,items:[]}));
    ipcMain.handle('usage:summary',()=>({ok:false}));
    ipcMain.handle('usage:events',()=>({ok:false}));
    const copies=[], downloads=[];
    ipcMain.handle('clipboard:write',(_e,text)=>{copies.push(text);return true;});
    ipcMain.handle('chat:download-asset',(_e,request)=>{downloads.push(request);return {ok:true};});
    const requests=[]; let stops=0;
    ipcMain.on('chat:start',(_e, req)=>requests.push(req));
    ipcMain.on('chat:stop',()=>stops++);
    await win.loadFile(path.join(root,'index.html'));
    const run=async source=>{try{return await win.webContents.executeJavaScript(source);}catch(err){console.error('Fixture script failed:',source);throw err;}};
    const wait=async source=>{const end=Date.now()+5000;while(!await run(source)){assert.ok(Date.now()<end,source);await delay(15);}};
    const waitRequest=async count=>{const end=Date.now()+5000;while(requests.length<count){assert.ok(Date.now()<end,'chat:start');await delay(10);}return requests[count-1].requestId;};
    const send=(requestId,channel,value)=>win.webContents.send(channel,{requestId,value});
    await wait("document.getElementById('aiMagic-chat-input').checkVisibility()");
    assert.equal(await run('loadChatMarkdown().then(value=>!!value)'),true);
    const waitPending=async ch=>{const end=Date.now()+5000;while(!pending[ch]?.length){assert.ok(Date.now()<end,ch);await delay(15);}};
    await wait("acctSession?.email==='first@example.invalid'");
    // Simulated old-account requests, including actions already dispatched
    // through the real IPC boundary. No actual external services are used.
    await run(`(()=>{document.getElementById('fb-subject').value='FIRST DRAFT';
      document.getElementById('fb-body').value='FIRST BODY';document.getElementById('ref-gift-email').value='first-gift@example.invalid';
      document.getElementById('fb-list').textContent='FIRST EXISTING TICKET';
      document.getElementById('ref-list').textContent='FIRST REFERRAL';document.getElementById('ref-code').textContent='FIRSTCODE';
      document.getElementById('notelist').textContent='FIRST PRIVATE NOTE';
      window.privateMemoryResult='pending';void window.flowApi.settings.getMemory().then(()=>window.privateMemoryResult='leaked',()=>window.privateMemoryResult='blocked');
      void loadFeedback();void loadReferrals();void loadAnnouncements();void sendFeedback();void giftReferral();
      void loadApps();void connectApp({slug:'github'});void toggleApp({slug:'github',disabled:false});
      watchConnection('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
      void checkAppAttempt('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    })()`);
    for (const ch of ['feedback:list','feedback:send','referrals:get','referrals:gift','announcements:list','apps:connect','apps:connection-status','apps:set-disabled','apps:list','memory:get']) await waitPending(ch);
    account={...account,email:'second@example.invalid',user:{accountId:'fixture-second'},privateStorageRevision:(account.privateStorageRevision??0)+1};
    win.webContents.send('auth:session-changed',account);
    await wait("acctSession?.email==='second@example.invalid'&&appsState.pollTimer===0");
    const clean=await run(`(()=>{return {tickets:document.getElementById('fb-list').textContent,referrals:document.getElementById('ref-list').textContent,code:document.getElementById('ref-code').textContent,subject:document.getElementById('fb-subject').value,body:document.getElementById('fb-body').value,gift:document.getElementById('ref-gift-email').value,disabled:document.getElementById('fb-send').disabled||document.getElementById('ref-gift').disabled};})()`);
    assert.deepEqual(clean,{tickets:'',referrals:'',code:'',subject:'',body:'',gift:'',disabled:false});
    // New account drafts must survive late old-account completions.
    await run("document.getElementById('fb-subject').value='SECOND DRAFT';document.getElementById('ref-gift-email').value='second@example.invalid'");
    const fixtureResults={
      'feedback:list':{ok:true,tickets:[{subject:'FIRST PRIVATE TICKET'}]},
      'feedback:send':{ok:true},'referrals:get':{ok:true,me:{referral_code:'FIRST SECRET'},referrals:[{email_masked:'FIRST PRIVATE REFERRAL'}]},
      'referrals:gift':{ok:true,data:{message:'FIRST GIFT'}},'announcements:list':{ok:true,items:[{title:'FIRST OLD NEWS',created_at:'2025-01-01'}]},
      'apps:connect':{ok:true,state:'awaiting_authorization',handle:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',message:'FIRST ATTEMPT'},'apps:connection-status':{ok:true,state:'verified_active',handle:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',message:'FIRST OLD ATTEMPT'},'apps:set-disabled':{ok:true},'apps:list':{ok:true,items:[{slug:'gmail',connected:true}]},'memory:get':{notes:[{text:'FIRST PRIVATE NOTE'}],reminders:[]}
    };
    for(const [ch,value] of Object.entries(fixtureResults)) pending[ch].shift()(value);
    await delay(200);
    assert.equal(disconnects.length,0);
    assert.equal(await run('window.privateMemoryResult'),'blocked');
    assert.equal(await run("document.getElementById('notelist').textContent.includes('FIRST PRIVATE NOTE')"),false);
    assert.equal(await run("appsState.pollTimer"),0);
    assert.equal(await run("document.getElementById('fb-subject').value"),'SECOND DRAFT');
    assert.equal(await run("document.getElementById('ref-gift-email').value"),'second@example.invalid');
    assert.equal(await run("['fb-list','fb-msg','ref-list','ref-code','ref-msg','news-feed','apps-msg'].some(id=>document.getElementById(id).textContent.includes('FIRST'))"),false);
    // Safe handling of malformed but successful new-account responses.
    await run("void loadFeedback();void loadReferrals();void loadAnnouncements();void loadApps()");
    for(const ch of ['feedback:list','referrals:get','announcements:list','apps:list']){await waitPending(ch);pending[ch].shift()({ok:true});}
    await wait("document.getElementById('fb-list').textContent.includes('No requests yet.')&&document.getElementById('ref-list').textContent.includes('No one yet.')&&document.getElementById('news-feed').textContent.includes('caught up')&&document.getElementById('apps-all').textContent.includes('No apps found.')");
    assert.equal(await run("pageIsActive('nonexistent-fixture-page')"),false);
    assert.equal(externalRequests,0);
    win.destroy();app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1);});
}