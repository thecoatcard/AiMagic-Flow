'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('actual chat renderer sends Read Aloud through the preload and stops exact playback',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-read-aloud-fixture-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);
    } finally {
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-read-aloud-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
    const root=path.resolve(__dirname,'..'),profile=process.argv[2],writes=[],dialogs=[];
    const win=new BrowserWindow({show:false,width:760,height:540,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    const state={authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'};
    const settings={app:{mode:'hold',hotkey:'F23',micDeviceId:'',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    const handlers={
      'auth:session-status':()=>state,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
      'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),
      'dictation:status':()=>({state:'hidden'}),'capture:list-windows':()=>({ok:true,items:[]}),
    };
    for(const [channel,fn]of Object.entries(handlers))ipcMain.handle(channel,fn);
    const calls=[];
    let current;
    const {createReadAloud}=require('../flow-read-aloud');
    const read=createReadAloud({getEngine:()=>({
      speakQuickAskAnswer:(text,done)=>{calls.push(text);current=done;return true;},
      stopQuickAskSpeech:()=>{calls.push('STOP');},
    })});
    ipcMain.handle('chat:read-aloud',(e,req)=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame&&req.ownerRevision===state.privateStorageRevision&&read.start('chat',req.text,error=>win.webContents.send('chat:read-aloud-ended',{id:req.id,...(error&&{error})})));
    ipcMain.handle('chat:stop-read-aloud',e=>e.sender===win.webContents&&read.stop('chat'));
    await win.loadFile(path.join(root,'index.html'));
    const run=src=>win.webContents.executeJavaScript(src);
    const wait=async src=>{const until=Date.now()+10000;while(!await run(src)){assert.ok(Date.now()<until,src);await delay(40)}};
    await wait("document.getElementById('aiMagic-chat-input').checkVisibility()");
    await run("chatAppendBubble('assistant','Test spoken answer',false)");
    const btn="document.querySelector('.aiMagic-msg-action-btn[data-speak-message]')";
    await wait(btn+"!==null");
    assert.equal(await run(btn+".getAttribute('aria-label')"),'Read aloud');
    await run(btn+".click()");
    await wait(btn+".getAttribute('aria-pressed')==='true'");
    for(let i=0;i<40&&!calls.length;i++)await delay(25);
    assert.deepEqual(calls,['Test spoken answer']);
    await run(btn+".click()");
    await wait(btn+".getAttribute('aria-pressed')==='false'");
    for(let i=0;i<40&&calls.length<2;i++)await delay(25);
    assert.deepEqual(calls,['Test spoken answer','STOP']);
    await run(btn+".click()");
    for(let i=0;i<40&&calls.length<3;i++)await delay(25);
    assert.equal(calls.length,3);current();
    await wait(btn+".getAttribute('aria-pressed')==='false'");
    await run("window.ttsFailure='';window.showFlowError=message=>window.ttsFailure=message;true");
    await run(btn+".click()");
    for(let i=0;i<40&&calls.length<4;i++)await delay(25);
    current('unavailable');
    await wait("window.ttsFailure.includes('Natural voice is unavailable')");
    await wait(btn+".getAttribute('aria-pressed')==='false'");
    win.destroy();app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1)});
}
