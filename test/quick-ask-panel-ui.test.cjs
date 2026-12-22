'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('Quick Ask panel real Electron renderer: themed controls, exact approval, final result and clearing',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-quick-ask-panel-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try{
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:30000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);
    }finally{
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-quick-ask-panel-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_r,reply)=>reply({cancel:true}));
    const root=path.resolve(__dirname,'..'),calls=[];
    ipcMain.handle('quick-ask-panel:ready',()=>({type:'snapshot',kind:'working',id:'quick-ask-fixture',status:'Waiting for approval',theme:'coatcard-dark',steps:['Listening','Searching Gmail','Reviewing the draft','Waiting for your approval'],pending:[]}));
    ipcMain.handle('quick-ask-panel:decide',(_e,action)=>{calls.push(action);return {ok:true}});
    ipcMain.handle('quick-ask-panel:copy',()=>{calls.push('copy');return true});
    ipcMain.handle('quick-ask-panel:close',()=>true);
    const w=new BrowserWindow({show:false,width:420,height:380,frame:false,transparent:true,webPreferences:{preload:path.join(root,'quick-ask-preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
    await w.loadFile(path.join(root,'quick-ask-panel.html'),{query:{theme:'coatcard-dark'}});
    const run=source=>w.webContents.executeJavaScript(source);
    const wait=async source=>{const stop=Date.now()+3000;while(!await run(source)){assert.ok(Date.now()<stop,source);await delay(20)}};
    await wait("document.getElementById('qa-status').textContent==='Waiting for approval'");
    assert.equal(await run("typeof window.api==='undefined' && typeof window.require==='undefined'"),true);
    for(const theme of ['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']){
      w.webContents.send('quick-ask-panel:event',{type:'theme',theme});
      await delay(30);
      const result=await run(`(()=>{const p=document.querySelector('.qa-panel'),a=document.createElement('span');a.style.backgroundColor='var(--panel)';document.body.append(a);const result=[getComputedStyle(p).backgroundColor,getComputedStyle(a).backgroundColor,p.scrollWidth,p.getBoundingClientRect().height,innerWidth,innerHeight,document.body.scrollWidth];a.remove();return result;})()`);
      assert.equal(result[0],result[1],theme);assert.ok(result[2]<=result[4]&&result[3]<=result[5],theme+" "+JSON.stringify(result));
    }
    const evt={type:'request',id:'approval-fixture',chatId:'quick-ask-fixture',callId:'call-fixture',kind:'composio',title:'Reply to Gmail',app:'gmail',account:'test@example.invalid',operation:'GMAIL_REPLY_TO_THREAD',details:{risk:'write',fields:[{label:'Body',value:'Fixture reply only'}]}};
    w.webContents.send('quick-ask-panel:event',{type:'approval',id:'ordinary',event:{...evt,chatId:'ordinary'}});
    await delay(30);assert.equal(await run("document.querySelectorAll('#qa-cards .aiMagic-approval-card').length"),0);
    w.webContents.send('quick-ask-panel:event',{type:'approval',id:evt.chatId,event:evt});
    await wait("document.getElementById('qa-cards').textContent.includes('Fixture reply only')");
    assert.equal(calls.length,0);
    assert.equal(await run("document.getElementById('qa-activity').open"),false);
    assert.match(await run("document.getElementById('qa-steps').textContent"),/Searching Gmail/);
    for (const theme of ['coatcard-dark','coatcard-light','monokai-like','high-contrast']){w.webContents.send('quick-ask-panel:event',{type:'theme',theme});await delay(40);const colors=await run(`(()=>{const b=document.querySelector('.aiMagic-approval-btn.primary'),p=document.createElement('span');p.style.color='var(--brand-ink)';document.body.append(p);const r=[getComputedStyle(b).color,getComputedStyle(p).color];p.remove();return r})()`);assert.equal(colors[0],colors[1],theme);}
    const snapshotDir=process.env.AIMAGIC_QUICKASK_SNAPSHOT_DIR;
    if(snapshotDir){const dest=fs.realpathSync(snapshotDir);assert.ok(dest.startsWith(fs.realpathSync(os.tmpdir())+path.sep));w.webContents.send('quick-ask-panel:event',{type:'theme',theme:'coatcard-dark'});await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await w.webContents.capturePage();await delay(100);fs.writeFileSync(path.join(dest,'quick-ask-approval.png'),(await w.webContents.capturePage()).toPNG());}
    await run("document.querySelector('.aiMagic-approval-btn.primary').click()");
    await delay(30);
    assert.deepEqual(calls,[{id:'approval-fixture',decision:'approved',trust:false,chatId:'quick-ask-fixture'}]);
    w.webContents.send('quick-ask-panel:event',{type:'approval',id:evt.chatId,event:{...evt,type:'resolved',decision:'approved'}});
    w.webContents.send('quick-ask-panel:event',{type:'approval',id:evt.chatId,event:{...evt,type:'completed',status:'done'}});
    await wait("document.querySelectorAll('#qa-cards .aiMagic-approval-card').length===0");
    w.webContents.send('quick-ask-panel:event',{type:'snapshot',kind:'result',theme:'coatcard-dark',question:'Check Gmail',answer:'One fixture result.',steps:['Listening','Searching Gmail','Reviewing the draft','Approved','Done']});
    await wait("document.getElementById('qa-answer').textContent==='One fixture result.'");
    if(snapshotDir){const dest=fs.realpathSync(snapshotDir);await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await w.webContents.capturePage();await delay(100);fs.writeFileSync(path.join(dest,'quick-ask-result.png'),(await w.webContents.capturePage()).toPNG());}
    await run("document.getElementById('qa-copy').click()");await delay(30);assert.equal(calls.at(-1),'copy');
    w.destroy();app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1)});
}
