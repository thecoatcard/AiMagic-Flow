'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('About & Updates shows test build identity separately from release semver in real Electron renderer',{skip:process.platform!=='win32'},()=>{
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'flow-build-ui-'));
  try{const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;const r=require('node:child_process').spawnSync(require('electron'),[__filename,dir],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);}
  finally{if(path.dirname(fs.realpathSync(dir))===root&&path.basename(dir).startsWith('flow-build-ui-'))fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
  const root=path.resolve(__dirname,'..'),win=new BrowserWindow({show:false,width:850,height:700,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  const version='1.0.30',sha='123456abcdef'+'0'.repeat(28),build={schema:1,version,label:'Test6',commit:sha,builtAt:'2026-12-23T12:34:56.789Z',dirty:false};
  let update={state:'uptodate',version,latest:version,build};
  for(const [ch,fn] of Object.entries({'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:[]}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>update,'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]})}))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const run=fn=>win.webContents.executeJavaScript('('+fn.toString()+')()');const wait=async fn=>{const end=Date.now()+10000;while(!await run(fn)){assert.ok(Date.now()<end,fn.toString());await delay(40);}};
  await win.loadFile(path.join(root,'index.html'));await wait(()=>!document.getElementById('auth-gate').checkVisibility());
  await run(()=>document.querySelector('[data-settings-page="updates"]').click());await wait(()=>document.getElementById('upd-build').textContent.includes('Test6'));
  const inspect=()=>run(()=>({title:document.querySelector('#page-updates h1').textContent,version:document.getElementById('upd-version').textContent,latest:document.getElementById('upd-latest').textContent,build:document.getElementById('upd-build').textContent,full:document.getElementById('upd-build').title,time:document.getElementById('upd-build-time').textContent}));
  let visible=await inspect();assert.equal(visible.title,'About & Updates');assert.equal(visible.version,version);assert.equal(visible.latest,version);assert.equal(visible.build,'Test6 · 123456abcdef');assert.equal(visible.full,sha);assert.equal(visible.time,'Built 2026-12-23 12:34:56 UTC');
  for(const next of [{...build,label:'Test5'},{...build,label:null,dirty:true},null]){
   update={...update,build:next};win.webContents.send('update:status',update);await delay(100);visible=await inspect();assert.equal(visible.version,version);assert.equal(visible.build,next?.label==='Test5'?'Test5 · 123456abcdef':next?'123456abcdef · Modified source':'Unavailable');
  }
  win.destroy();app.quit();
 }).catch(e=>{console.error(e);app.exit(1)});
}
