'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
if(!process.versions.electron){
  require('node:test')('actual sandboxed preload task channels reach only the trusted main-process API',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-tasks-ipc-fixture-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:30000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);
    } finally {
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-tasks-ipc-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
    const {createScheduledTasks}=require('../scheduled-tasks-device');
    const root=path.resolve(__dirname,'..'),profile=process.argv[2],calls=[];
    const options={show:false,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false}};
    const win=new BrowserWindow(options),other=new BrowserWindow(options);
    const trusted={webContents:win.webContents,isDestroyed:()=>false,isVisible:()=>true,isFocused:()=>true,isMinimized:()=>false};
    const mockSession={generation:1,account:'fixture',installationId:'fixture-install',accessToken:'fixture-token',baseUrl:'https://fixture.invalid'};
    const lease={accountId:mockSession.account,installationId:mockSession.installationId,issuer:mockSession.baseUrl,epoch:1,signal:new AbortController().signal};
    const tasks=createScheduledTasks({
      getSession:()=>mockSession,isCurrent:g=>g===1,getOwnerLease:()=>lease,isOwnerCurrent:l=>l===lease,isDeviceEnabled:()=>true,getWindow:()=>trusted,confirmReminder:async()=>true,
      fetchImpl:async(url,req)=>{calls.push({url,req});return {ok:true,status:200,json:async()=>url.endsWith('/preview')?{ok:true,preview:{id:'preview-fixture',digest:'a'.repeat(64),policyVersion:1,expiresAt:new Date(Date.now()+300000).toISOString(),title:'Fixture reminder',nextRunAt:new Date(Date.now()+3600000).toISOString(),warnings:[],instruction:JSON.parse(req.body).instruction,timezone:JSON.parse(req.body).timezone,schedule:{kind:'daily',time:'20:00'},scope:{kind:'device',app:'device',operation:'review_reminder'}}}:url.endsWith('/device/claim')?{ok:true,claim:{task:{id:'t1',scope:{kind:'device',app:'device',operation:'review_reminder'},instruction:'Review report'},run:{id:'r1',taskId:'t1'},leaseToken:'private-lease',expiresAt:new Date(Date.now()+20000).toISOString()}}:{ok:true,items:[]}};}
    });
    ipcMain.handle('owner:revision',e=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame?lease.epoch:null);
    tasks.register(ipcMain);
    const page=path.join(profile,'fixture.html');fs.writeFileSync(page,'<!doctype html><title>IPC test fixture</title>');
    await Promise.all([win.loadFile(page),other.loadFile(page)]);
    const run=src=>win.webContents.executeJavaScript(src);
    await assert.rejects(other.webContents.executeJavaScript('api.tasks.list({ownerRevision:1})'),/Private storage session changed/);assert.equal(calls.length,0);
    assert.equal((await run('api.tasks.preview({ownerRevision:1,instruction:"Remind me to review the report",timezone:"Asia/Kolkata",account:"attacker"})')).ok,true);
    assert.deepEqual(JSON.parse(calls[0].req.body),{instruction:'Remind me to review the report',timezone:'Asia/Kolkata'});
    await assert.rejects(run('api.tasks.create({ownerRevision:0,previewId:"preview-fixture",previewDigest:"'+ 'a'.repeat(64)+'",confirmed:true,clientRequestId:"stale"})'),/Private storage session changed/);assert.equal(calls.length,1);
    assert.equal((await run('api.tasks.create({ownerRevision:1,previewId:"preview-fixture",previewDigest:"'+ 'b'.repeat(64)+'",confirmed:true,clientRequestId:"tampered"})')).ok,false);assert.equal(calls.length,1);
    assert.equal((await run('api.tasks.runNow({ownerRevision:1,id:"t1",clientRequestId:"req1"})')).ok,true);
    assert.equal((await run('api.tasks.markRead({ownerRevision:1,id:"t1",runId:"r1"})')).ok,true);
    assert.equal(calls[1].url,'https://fixture.invalid/v1/flow/tasks/t1/run-now');
    assert.equal(calls[2].url,'https://fixture.invalid/v1/flow/tasks/t1/runs/r1/read');
    const review=await run('api.tasks.reviewDevice({ownerRevision:1,id:"t1",runId:"r1",leaseToken:"attacker"})');
    assert.deepEqual(review,{ok:true,manualReview:true,instruction:'Review report',status:'succeeded'});
    assert.equal(JSON.parse(calls[4].req.body).leaseToken,'private-lease');
    assert.equal(JSON.parse(calls[4].req.body).status,'succeeded');
    const beforeDelete=calls.length;await assert.rejects(other.webContents.executeJavaScript('api.tasks.deleteTask({ownerRevision:1,id:"t1",confirmed:true})'),/Private storage session changed/);assert.equal((await run('api.tasks.deleteTask({ownerRevision:1,id:"t1"})')).ok,false);assert.equal(calls.length,beforeDelete);
    assert.equal((await run('api.tasks.deleteTask({ownerRevision:1,id:"t1",confirmed:true,account:"attacker"})')).ok,true);assert.equal(calls.at(-1).url,'https://fixture.invalid/v1/flow/tasks/t1/delete');assert.deepEqual(JSON.parse(calls.at(-1).req.body),{confirmed:true});
    win.destroy();other.destroy();app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1)});
}