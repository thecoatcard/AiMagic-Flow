'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('generated file Open uses opaque id, accurate status, keeps Download, and wraps controls in narrow Electron chat',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-open-ui-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const out=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(out.status,0,out.stdout+out.stderr);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-open-ui-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,reply)=>reply({cancel:true}));
  const win=new BrowserWindow({show:false,width:560,height:600,webPreferences:{preload:path.resolve(__dirname,'../preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
  const settings={app:{mode:'hold',guideDismissed:true,keepHistory:false},hotkeys:[],signedIn:true,packaged:true};
  for(const [ch,fn] of Object.entries({'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid'}),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]})}))ipcMain.handle(ch,fn);
  const id='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';let openCalls=[],downloadCalls=[],result={ok:false,error:'No default association'};
  ipcMain.handle('chat:open-file',(_e,value)=>{openCalls.push(value);return result;});
  ipcMain.handle('chat:download-file',(_e,value)=>{downloadCalls.push(value);return {ok:true};});
  await win.loadFile(path.resolve(__dirname,'../index.html'));
  const run=s=>win.webContents.executeJavaScript(s);const wait=async s=>{const deadline=Date.now()+5000;while(!await run(s)){assert.ok(Date.now()<deadline,s);await delay(15)}};
  await wait("document.getElementById('aiMagic-chat-input').checkVisibility()");
  await run("appendDownload(document.getElementById('aiMagic-chat-messages'),"+JSON.stringify({id,name:'fixture.pdf',format:'pdf',bytes:1024,expiresAt:Date.now()+60_000})+");");
  assert.equal(await run("[...document.querySelectorAll('.generated-file-actions button')].map(b=>b.textContent).join('|')"),'Open|Download|Delete file');
  await run("document.querySelector('.generated-file-actions button').click()");await wait("document.querySelector('.generated-file small').textContent==='No default association'");
  assert.deepEqual(openCalls,[id]);
  result={ok:true};await run("document.querySelector('.generated-file-actions button').click()");await wait("document.querySelector('.generated-file small').textContent.includes('temporary copy')");
  assert.deepEqual(openCalls,[id,id]);
  await run("document.querySelectorAll('.generated-file-actions button')[1].click()");await wait("document.querySelector('.generated-file small').textContent==='Saved'");assert.deepEqual(downloadCalls,[id]);
  assert.equal(await run("getComputedStyle(document.querySelector('.generated-file-actions')).flexWrap"),'wrap');
  assert.ok(await run("document.querySelector('.generated-file-actions').scrollWidth<=document.querySelector('.generated-file').clientWidth"));
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
