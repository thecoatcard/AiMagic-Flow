'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:sleep}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('task review modal: nine themes, isolated response and account/gate cancellation',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-task-review-test-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);
    } finally {
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-task-review-test-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');
 const {showTaskReviewDialog}=require('../flow-task-review-dialog');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
  const parent=new BrowserWindow({show:false,width:760,height:520,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await parent.loadURL('about:blank');
  const themes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  const instruction='Review <script>alert(1)</script> literally';
  for(const theme of themes){
   const controller=new AbortController();
   let settled=false;
   const promise=showTaskReviewDialog({BrowserWindow,ipcMain,parent,theme,instruction,handoff:theme==='coatcard-light',signal:controller.signal}).then(v=>{settled=true;return v});
   const child=parent.getChildWindows()[0];assert.ok(child&&child.isModal());assert.equal(child.webContents.getLastWebPreferences().sandbox,true);
   await new Promise((resolve,reject)=>{
     if(!child.webContents.isLoading()&&child.webContents.getURL())return resolve();
     child.webContents.once('did-finish-load',resolve);child.webContents.once('did-fail-load',(_e,code)=>reject(Error('Child load '+code)));
   });
   const run=source=>child.webContents.executeJavaScript(source);
   const until=Date.now()+5000;while(!await run("!document.getElementById('confirm').disabled")){assert.ok(Date.now()<until);await sleep(20);}
   const info=await run(`(()=>{const root=document.documentElement,c=document.getElementById('cancel'),p=document.querySelector('.dlg'),ref=document.createElement('span');ref.style.backgroundColor='var(--panel)';document.body.append(ref);return {theme:root.dataset.palette||root.className,focus:document.activeElement===c,surface:getComputedStyle(p).backgroundColor,expected:getComputedStyle(ref).backgroundColor,detail:document.getElementById('review-detail').textContent,html:document.getElementById('review-detail').querySelector('script')!==null,api:typeof window.api!== 'undefined',confirm:document.getElementById('confirm').textContent}})()`);
   assert.equal(info.theme,theme==='dark'||theme==='light'?'theme-'+theme:theme==='system'?'':theme);
   assert.equal(info.surface,info.expected);assert.equal(info.focus,true);assert.equal(info.detail,instruction);assert.equal(info.html,false);assert.equal(info.api,false);
   assert.equal(info.confirm,theme==='coatcard-light'?'Prepare draft':'Acknowledge');
   assert.equal(child.webContents.getURL().includes('alert'),false);
   ipcMain.emit('tasks:review-answer',{sender:parent.webContents,senderFrame:parent.webContents.mainFrame},true);
   ipcMain.emit('tasks:review-answer',{sender:child.webContents,senderFrame:parent.webContents.mainFrame},true);
   await sleep(15);assert.equal(settled,false);
   if(theme==='high-contrast'){controller.abort();assert.equal(await promise,null);}
   else if(theme==='coatcard-light'){await run("document.getElementById('confirm').click()").catch(()=>{});assert.equal(await promise,true);}
   else{await run("document.getElementById('cancel').click()").catch(()=>{});assert.equal(await promise,false);}
   assert.equal(ipcMain.listenerCount('tasks:review-answer'),0);
  }
  parent.destroy();app.exit(0);
 }).catch(err=>{console.error(err);app.exit(1)});
}