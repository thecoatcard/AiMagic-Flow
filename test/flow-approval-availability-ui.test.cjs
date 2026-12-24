'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('real Electron connected Apps approval setting shows usable toggle for actual V2 auth response, precise blockers, and explicit modal consent',{skip:process.platform!=='win32'},()=>{
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'flow-approval-availability-'));
  try{const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;const r=require('node:child_process').spawnSync(require('electron'),[__filename,dir],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);}
  finally{if(path.dirname(fs.realpathSync(dir))===root&&path.basename(dir).startsWith('flow-approval-availability-'))fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session,safeStorage}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 const {flowConsentKey,flowConsentUnavailableReason}=require('../flow-approval-identity');const {createAutoApprovalPolicy}=require('../flow-auto-approval');const {showAutoConsentDialog}=require('../flow-consent-dialog');const {vault}=require('../flow-vault');
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
  const root=path.resolve(__dirname,'..'),win=new BrowserWindow({show:false,width:850,height:700,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const email='fixture@example.invalid',baseUrl='https://gateway.invalid',installationId='flow-fixture-installation',accountId='a'.repeat(24);let signedIn=true,appsEnabled=false,storage=true;
  const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');const token=(account_id=accountId)=>enc({alg:'HS256',typ:'JWT'})+'.'+enc({typ:'gateway_access_v2',aud:'gateway',product:'flow',installation_id:installationId,email,account_id,exp:Math.floor(Date.now()/1000)+900})+'.fixtureSignature';
  const auth={baseUrl,email,installationId,accessToken:token(),user:{email,role:'user',plan:'free'}};
  const key=()=>flowConsentKey(auth,signedIn),secure=()=>storage&&safeStorage.isEncryptionAvailable();
  const v=vault({root:path.join(app.getPath('userData'),'consent'),owner:key,crypto:safeStorage});
  const p=createAutoApprovalPolicy({getAccount:()=>email,getConsentKey:key,isAvailable:()=>signedIn&&appsEnabled,canPersist:secure,getUnavailableReason:()=>flowConsentUnavailableReason({signedIn,appsEnabled,consentKey:key(),secureStorageAvailable:secure()}),store:{read:()=>v.get('consent','routine-writes'),write:(_,value)=>v.put('consent','routine-writes',value),remove:()=>v.remove('consent','routine-writes')}});
  const push=()=>win.webContents.send('approval:auto-status',p.status());let explicitPrompts=0;
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  for(const [ch,fn] of Object.entries({'auth:session-status':()=>({authenticated:signedIn,phase:'authenticated',email,user:auth.user}),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:[]}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:appsEnabled,liveVoice:true}}),'gates:set':(name,on)=>{assert.equal(name,'apps');appsEnabled=on;push();return {ok:true,gates:{apps:appsEnabled,liveVoice:true}}},'approval:auto-status':()=>({ok:true,...p.status()}),'approval:auto-set':async enabled=>{if(!enabled)p.disable();else if(p.status().available){explicitPrompts++;const bound=key();if(await showAutoConsentDialog({BrowserWindow,ipcMain,parent:win,theme:'coatcard-light'})&&bound===key()&&p.status().available)p.enable(email);}push();return{ok:true,...p.status()};},'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]})}))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const run=fn=>win.webContents.executeJavaScript('('+fn.toString()+')()');const wait=async fn=>{const end=Date.now()+10000;while(!await run(fn)){assert.ok(Date.now()<end,fn.toString());await delay(30);}};
  await win.loadFile(path.join(root,'index.html'));await wait(()=>!document.getElementById('auth-gate').checkVisibility());await run(()=>document.querySelector('[data-settings-page="apps"]').click());
  await wait(()=>document.getElementById('auto-approval-toggle').disabled&&document.getElementById('auto-approval-status').textContent.includes('above first'));
  await run(()=>document.getElementById('apps-chat-toggle').click());await wait(()=>!document.getElementById('auto-approval-toggle').disabled);assert.equal(p.status().enabled,false);assert.equal(explicitPrompts,0);
  auth.accessToken=token('');push();await wait(()=>document.getElementById('auto-approval-toggle').disabled&&document.getElementById('auto-approval-status').textContent.includes('Sign in again'));
  auth.accessToken=token();storage=false;push();await wait(()=>document.getElementById('auto-approval-status').textContent.includes('Secure local storage'));
  storage=true;push();await wait(()=>!document.getElementById('auto-approval-toggle').disabled);await run(()=>document.getElementById('auto-approval-toggle').click());
  for(let i=0;i<100&&!win.getChildWindows().length;i++)await delay(30);const child=win.getChildWindows()[0];assert.ok(child);assert.equal(p.status().enabled,false);
  if(child.webContents.isLoading())await new Promise(r=>child.webContents.once('did-finish-load',r));
  await child.webContents.executeJavaScript("document.getElementById('enable').click()").catch(()=>{});await wait(()=>document.getElementById('auto-approval-toggle').getAttribute('aria-checked')==='true');assert.equal(explicitPrompts,1);assert.equal(p.status().enabled,true);
  auth.accessToken=token('b'.repeat(24));push();await wait(()=>document.getElementById('auto-approval-toggle').getAttribute('aria-checked')==='false');assert.equal(p.status().enabled,false);
  auth.accessToken=token();push();await wait(()=>document.getElementById('auto-approval-toggle').getAttribute('aria-checked')==='true');assert.equal(p.status().enabled,true);
  win.destroy();app.quit();
 }).catch(e=>{console.error(e);app.exit(1)});
}
