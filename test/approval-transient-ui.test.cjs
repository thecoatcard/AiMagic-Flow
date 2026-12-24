'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
if(!process.versions.electron){
 require('node:test')('routine consent fades after five seconds across nine themes without changing the preference',{skip:process.platform!=='win32'},()=>{
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'flow-confirm-'));
  try{
   const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
   const r=require('node:child_process').spawnSync(require('electron'),[__filename,dir],{env,encoding:'utf8',windowsHide:true,timeout:40000});
   if(r.error)throw r.error;
   assert.equal(r.status,0,r.stdout+r.stderr);
  }finally{if(path.dirname(fs.realpathSync(dir))===root&&path.basename(dir).startsWith('flow-confirm-'))fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow}=require('electron');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  const root=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(root,'index.html'),'utf8');
  const styles=html.match(/<link rel="stylesheet"[^>]*>/g).join('');
  const banner=html.match(/<div class="aimagic-key-banner" id="auto-approval-banner"[\s\S]*?<\/div>/)[0];
  const file=path.join(process.argv[2],'fixture.html');
  fs.writeFileSync(file,'<!doctype html><meta charset="utf-8"><base href="'+require('node:url').pathToFileURL(root+path.sep).href+'">'+styles+'<body>'+banner+'<button id="auto-approval-toggle"></button><p id="auto-approval-status"></p>');
  const win=new BrowserWindow({show:false,width:880,webPreferences:{sandbox:true,offscreen:true,backgroundThrottling:false}});
  await win.loadFile(file);
  const run=code=>win.webContents.executeJavaScript(code);
  await run("var enabled=false,statusNow=()=>({ok:true,available:true,enabled}),toggle=document.querySelector('#auto-approval-toggle'),banner=document.querySelector('#auto-approval-banner'),off=document.querySelector('#auto-approval-stop');window.api={autoApprovalStatus:async()=>statusNow(),autoApprovalSet:async v=>{enabled=v;return statusNow()},onAutoApprovalStatus:f=>window.syncStatus=f,onSessionChanged:f=>window.resetSession=f};void 0");
  await run(fs.readFileSync(path.join(root,'flow-auto-approval-ui.js'),'utf8'));
  await run("toggle.click()");
  for(const t of ['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']){
   const visible=await run('('+function(theme){
    const r=document.documentElement;
    r.className='';delete r.dataset.palette;
    if(theme!=='system')r.classList.add(['light','coatcard-light'].includes(theme)?'theme-light':'theme-dark');
    if(!['dark','light','system'].includes(theme))r.dataset.palette=theme;
    off.focus();
    return banner.getAttribute('role')==='status'&&banner.offsetHeight>0&&off.offsetWidth>0&&document.activeElement===off&&off.getBoundingClientRect().right<=innerWidth;
   }.toString()+')('+JSON.stringify(t)+')');
   assert.ok(visible,t);
  }
  await run("off.click()");
  assert.equal(await run('!enabled&&banner.hidden'),true);
  await run("toggle.click()");
  await run("syncStatus(statusNow());window.dispatchEvent(new Event('focus'))");
  const delay=require('node:timers/promises').setTimeout;
  await delay(4600);
  assert.ok(await run("enabled&&!banner.hidden&&!banner.classList.contains('fading')"));
  await delay(1050);
  assert.ok(await run("enabled&&banner.hidden&&toggle.getAttribute('aria-checked')==='true'"));
  await run("resetSession();syncStatus(statusNow())");
  assert.ok(await run("enabled&&banner.hidden&&!toggle.disabled"));
  win.destroy();app.quit();
 }).catch(e=>{console.error(e);app.exit(1)});
}
