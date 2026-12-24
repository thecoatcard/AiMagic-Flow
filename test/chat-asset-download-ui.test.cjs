'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('actual chat renderer downloads the exact source through a synthetic native save dialog',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-code-save-fixture-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:30000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);
    } finally {
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-code-save-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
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
    const {createChatAssetDownload}=require('../chat-asset-download');
    // The real preload sender/mainFrame is checked; only focus and the native
    // dialog/filesystem are mocked so no window grabs the desktop or writes files.
    const trusted={webContents:win.webContents,isDestroyed:()=>false,isVisible:()=>true,isFocused:()=>true};
    let attempt=0;
    ipcMain.handle('chat:download-asset',createChatAssetDownload({
      getWindow:()=>trusted,getGeneration:()=>1,getDownloadsPath:()=>profile,
      showSaveDialog:async(parent,options)=>{dialogs.push(options);assert.equal(parent,trusted);attempt++;return attempt===1?{canceled:true}:{canceled:false,filePath:path.join(profile,'fixture.py')}},
      writeFile:async(...args)=>writes.push(args),
    }));
    await win.loadFile(path.join(root,'index.html'));
    const run=src=>win.webContents.executeJavaScript(src);
    const wait=async src=>{const until=Date.now()+5000;while(!await run(src)){assert.ok(Date.now()<until,src);await delay(25)}};
    await wait("document.getElementById('aiMagic-chat-input').checkVisibility()&&acctSession?.privateStorageRevision===1");
    assert.equal(await run('loadChatMarkdown().then(value=>!!value)'),true);
    const source='# exact Unicode fixture 🧪\r\nprint("héllo")';
    const markdown='\x60\x60\x60python\n'+source+'\n\x60\x60\x60';
    await run(`(()=>{const c=document.createElement('div');c.id='download-fixture';c.className='aiMagic-chat-message-content';document.getElementById('aiMagic-chat-messages').append(c);paintChatMarkdown(c,${JSON.stringify(markdown)});c.scrollIntoView();})()`);
    const info=await run("(()=>{const c=document.getElementById('download-fixture'),b=c.querySelector('.aiMagic-download-btn');return {copy:!!c.querySelector('.aiMagic-copy-btn'),highlight:!!c.querySelector('.language-python'),text:b.textContent.trim(),label:b.getAttribute('aria-label'),title:b.title,name:b.dataset.fileName}})()");
    assert.deepEqual(info,{copy:true,highlight:true,text:'',label:'Download python code',title:'Download code',name:'code.py'});
    assert.equal(dialogs.length,0);
    await run("document.querySelector('#download-fixture .aiMagic-download-btn').click()");
    await wait("!document.querySelector('#download-fixture .aiMagic-download-btn').disabled");
    assert.equal(dialogs.length,1);assert.equal(writes.length,0);
    await run("document.querySelector('#download-fixture .aiMagic-download-btn').click()");
    await wait("document.querySelector('#download-fixture .aiMagic-download-btn').getAttribute('aria-label')==='Code saved'");
    assert.deepEqual(writes,[[path.join(profile,'fixture.py'),source,'utf8']]);
    assert.equal(dialogs.length,2);assert.equal(dialogs[1].defaultPath,path.join(profile,'code.py'));
    assert.equal(await run("document.querySelector('#download-fixture [data-icon=saved]').hasAttribute('hidden')"),false);
    assert.equal(fs.existsSync(path.join(profile,'fixture.py')),false);
    const snapshotDir=process.env.AIMAGIC_CODE_SAVE_SNAPSHOT_DIR;
    if(snapshotDir){const dest=fs.realpathSync(snapshotDir);assert.ok(dest.startsWith(fs.realpathSync(os.tmpdir())+path.sep));await wait("document.querySelector('#download-fixture .aiMagic-download-btn').getAttribute('aria-label')==='Download python code'");await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await win.webContents.capturePage();await delay(100);fs.writeFileSync(path.join(dest,'code-download.png'),(await win.webContents.capturePage()).toPNG());}
    win.destroy();app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1)});
}
