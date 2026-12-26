'use strict';
// Real hidden Electron + actual preload and main handler source. All gateway,
// browser-review and provider replies are synthetic. No native shell, real
// account, external network, or installed app is touched.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('actual Electron Apps and manual approval entry points require exact staged capability and owner lease',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-stage1-entry-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{
   const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});
   if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);
  }finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-stage1-entry-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session,safeStorage}=require('electron');
 const {randomUUID}=require('node:crypto');
 const {createOwnerSession}=require('../flow-owner-session');
 const {createOwnerStore}=require('../flow-owner-store');
 const {createFlowApps}=require('../flow-apps');
 const {createApprovals}=require('../flow-approvals');
 const {createComposioTools,createWriteAttemptFence,createReviewedDraftStore}=require('../flow-composio-tools');
 const root=path.resolve(__dirname,'..'),profile=process.argv[2];
 app.setPath('userData',profile);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  assert.equal(safeStorage.isEncryptionAvailable(),true);
  let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  const makeWindow=()=>new BrowserWindow({show:false,width:800,height:600,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const win=makeWindow(),foreign=makeWindow();
  await win.loadURL('data:text/html,stage1-local-fixture');await foreign.loadURL('data:text/html,stage1-foreign-fixture');
  const js=(source,target=win)=>target.webContents.executeJavaScript(source);
  const main=fs.readFileSync(path.join(root,'main.js'),'utf8');
  const slice=(a,b)=>{const start=main.indexOf(a),end=main.indexOf(b,start);assert.ok(start>=0&&end>start);return main.slice(start,end);};
  const hostSource=slice("const connectedHost = require('./flow-private-connected-host')","// Feature gates are saved per install.");
  const toolSource=slice('const rawComposioTools = createComposioTools({','const composioTools={');
  const ipcSource=slice('  const fromMainWindow =','  const fromSkillsWindow =')+
   slice('  const appsCall = async','  const historyCall=')+
   slice('  const scopedAppsCall=','  ipcMain.handle(\'approval:auto-status\'');
  const names=['apps:featured','apps:list','apps:capabilities','apps:connect','apps:connection-status','apps:connection-cancel','apps:connection-resume','apps:disconnect','apps:set-disabled','approval:resolve'];
  const ISSUER='https://entry-stage.example.invalid',A='abcdefabcdefabcdefabcdef',B='fedcbafedcbafedcbafedcba';
  const PIN=Object.freeze({stageId:'p0-entry',issuer:ISSUER,reviewOrigin:ISSUER,rpId:'entry-stage.example.invalid'});
  const CAP='/v1/composio/staging-capabilities',CONNECT='/v1/composio/connect-attempt',ACTION='/v2/composio/actions',SEND='GMAIL_SEND_EMAIL';
  const schema={type:'object',properties:{recipient_email:{type:'string'},subject:{type:'string'},body:{type:'string'}},required:['recipient_email','subject','body']};
  function fixture(pinned){
   let identity={issuer:ISSUER,accountId:A,installationId:'synthetic_install_a'},enabled=true,capability=true,pause=null;
   let reviewApproved=false;
   const ownerSession=createOwnerSession({identity:()=>identity});ownerSession.sync();
   const storage=createOwnerStore({root:path.join(profile,pinned?'staged':'default'),session:ownerSession,crypto:safeStorage});
   const calls=[],opened=[],cards=[],attempts=new Map(),actions=new Map();
   const receipt=()=>({version:1,...PIN,accountId:identity.accountId,installationId:identity.installationId,product:'flow',connectionAttempts:capability,reviewedActions:capability});
   async function sendApi(args){
    assert.equal(args.gatewayUrl,ISSUER);assert.equal(args.accessToken,'synthetic-native-'+identity.accountId);calls.push({path:args.path,method:args.method,body:args.body,owner:identity.accountId});
    if(args.path===CAP){assert.equal(args.onUnauthorizedRefresh,undefined);return receipt();}
    if(args.path.startsWith('/v1/composio/toolkits'))return {items:[{slug:'gmail',name:'Gmail'},{slug:'notion',name:'Notion'}]};
    if(args.path.startsWith('/v1/composio/search'))return {results:[{primaryToolSlugs:[SEND]}],toolSchemas:{[SEND]:{inputSchema:schema}}};
    if(args.path.startsWith('/v1/composio/tool-meta'))return {tool:SEND,readOnly:false,version:'fixture-v1',schemaStatus:'available',inputSchema:schema};
    if(args.path.startsWith('/v1/composio/toolkit-status'))return {toolkit:'gmail',connectionState:'connected'};
    if(args.path===CONNECT){assert.equal(args.onUnauthorizedRefresh,undefined);
     const captured=identity,attemptId=randomUUID(),expiresAt=new Date(Date.now()+120000).toISOString(),toolkit=args.body.toolkit;
     const value={state:'callback_ready',toolkit,attemptId,expiresAt,redirectUrl:'https://connect.composio.dev/link/'+attemptId};
     attempts.set(attemptId,{...value,accountId:captured.accountId,installationId:captured.installationId});
     if(pause){const p=pause;pause=null;p.enter();await p.wait;}
     return value;
    }
    if(args.path.startsWith(CONNECT+'?')){
     const id=new URL(ISSUER+args.path).searchParams.get('attemptId'),value=attempts.get(id);
     assert.ok(value&&value.accountId===identity.accountId&&value.installationId===identity.installationId);
     return {state:'verified_active',attemptId:id,toolkit:value.toolkit,expiresAt:value.expiresAt};
    }
    if(args.path===ACTION+'/prepare'){
     assert.equal(args.onUnauthorizedRefresh,undefined);assert.equal(args.body.tool,SEND);
     const id=randomUUID(),expiresAt=new Date(Date.now()+120000).toISOString();actions.set(id,{accountId:identity.accountId,installationId:identity.installationId,expiresAt,state:'PROPOSED'});
     return {state:'PROPOSED',actionId:id,expiresAt,reviewUrl:ISSUER+ACTION+'/review/'+id};
    }
    if(args.path.startsWith(ACTION+'/')){
     const [,id,op]=args.path.match(/\/actions\/([^/]+)\/([^/]+)$/),value=actions.get(id);
     assert.equal(args.onUnauthorizedRefresh,undefined);assert.ok(value&&value.accountId===identity.accountId&&value.installationId===identity.installationId);
     if(op==='status'){if(reviewApproved&&value.state==='PROPOSED')value.state='APPROVED';return {actionId:id,expiresAt:value.expiresAt,state:value.state};}
     if(op==='cancel'){value.state='CANCELLED';return {actionId:id,expiresAt:value.expiresAt,state:value.state};}
     if(op==='execute'){assert.equal(value.state,'APPROVED');value.state='SUCCEEDED';return {state:'SUCCEEDED',actionId:id,expiresAt:value.expiresAt,reason:'verified_completed'};}
    }
    throw Error('Unexpected synthetic route');
   }
   const fixtureRequire=name=>{
    const actual=require(path.resolve(root,name));
    // Only this test-only host injection substitutes a synthetic source pin.
    // The first fixture uses the literal shipped module unchanged.
    return pinned&&name==='./flow-connected-staging-policy'?{...actual,TRUSTED_CONNECTED_STAGING_PIN:PIN}:actual;
   };
   const env={require:fixtureRequire,engineOwnerSession:ownerSession,engineOwnerStore:storage,
    requireSignedInGatewayAuth:()=>({gatewayUrl:ISSUER,user:{accountId:identity.accountId},installationId:identity.installationId,accessToken:'synthetic-native-'+identity.accountId,onUnauthorizedRefresh:()=>{throw Error('Unexpected refresh');}}),
    hasGatewayAuth:()=>true,flowGates:{isOn:()=>enabled},requestFlowApi:sendApi,shell:{openExternal:async url=>{opened.push(url);}},createFlowApps,fs,
    flowAppsFile:()=>path.join(profile,'synthetic-preferences.json'),writeJsonAtomic:(p,v)=>fs.writeFileSync(p,JSON.stringify(v))};
   const host=vm.runInNewContext(hostSource+'\n({connectedHost,flowApps,actionAccount})',env);
   const approvals=createApprovals({getAccount:host.actionAccount,send:event=>{if(event.type==='request')cards.push(event);}});
   const raw=vm.runInNewContext(toolSource+'\nrawComposioTools',{...env,...host,createComposioTools,
    flowApprovals:approvals,canApproveVerifiedRead:()=>false,gatewayAuth:{email:'synthetic@example.invalid'},sendApprovalEvent:()=>{},
    reviewedDraftStore:createReviewedDraftStore(),writeAttemptFence:createWriteAttemptFence(),composioStats:[]});
   function register(){
    for(const name of names)ipcMain.removeHandler(name);
    vm.runInNewContext(ipcSource,{win,ipcMain,engineOwnerSession:ownerSession,flowApps:host.flowApps,
      formatGatewayError:error=>String(error.message),composioTools:raw,flowApprovals:approvals,quickAsk:null});
   }
   return {host,storage,ownerSession,calls,opened,cards,raw,register,setCapability:v=>capability=v,approveReview:()=>reviewApproved=true,
    switchTo(accountId,installationId){ownerSession.revoke();identity={issuer:ISSUER,accountId,installationId};ownerSession.sync();},
    delayNext(){let enter,release;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);pause={enter,wait};return {entered,release};}};
  }
  const list=rev=>js("window.api.appsList({ownerRevision:"+rev+"})");
  const connect=(name,rev,target=win)=>js("window.api.appsConnect("+JSON.stringify(name)+","+rev+",{stagingPin:'https://untrusted.invalid'})",target);
  const status=(handle,rev)=>js("window.api.appsConnectionStatus("+JSON.stringify(handle)+","+rev+")");
  const approve=(id,target=win)=>js("window.api.approvalResolve("+JSON.stringify(id)+",'approved',true)",target);
  const waitFor=async fn=>{for(let i=0;i<500;i++){if(fn())return;await delay(10);}throw Error('Fixture wait expired');};
  const defaultHost=fixture(false);defaultHost.register();let rev=defaultHost.ownerSession.revision();
  assert.equal((await list(rev)).items[0].connectReady,false);assert.equal((await js('window.api.appsCapabilities('+rev+',true)')).capabilities.readOnlyConnect,false);assert.equal((await connect('gmail',rev)).ok,false);
  assert.equal(defaultHost.calls.filter(c=>c.path===CAP||c.path===CONNECT).length,0);assert.deepEqual(defaultHost.opened,[]);
  const h=fixture(true);h.register();rev=h.ownerSession.revision();
  assert.equal((await connect('gmail',rev,foreign)).ok,false);assert.equal(h.calls.length,0);
  assert.equal((await list(rev)).items[0].connectReady,true);
  const a=await connect('gmail',rev);assert.equal(a.ok,true);assert.equal(a.state,'awaiting_authorization');
  assert.equal(h.opened.length,1);assert.ok(!JSON.stringify(a).includes('https://'));
  const journal=h.storage.bind(h.ownerSession.capture(),'connect-attempt-journal').get();assert.equal(journal.length,1);assert.ok(!JSON.stringify(journal).includes('https://'));
  const ownerFiles=fs.readdirSync(path.join(profile,'staged'),{recursive:true}).filter(x=>x.endsWith('.bin'));
  assert.equal(ownerFiles.length,1);const encrypted=fs.readFileSync(path.join(profile,'staged',ownerFiles[0]));assert.ok(!encrypted.includes(Buffer.from(journal[0].attemptId)));
  const same=await connect('gmail',rev);assert.equal(same.handle,a.handle);assert.equal(h.calls.filter(c=>c.path===CONNECT).length,1);assert.equal(h.opened.length,1);
  assert.equal((await status(a.handle,rev)).state,'verified_active');
  h.switchTo(B,'synthetic_install_b');const revB=h.ownerSession.revision();
  assert.equal((await status(a.handle,rev)).ok,false);assert.equal((await status(a.handle,revB)).state,'not_found');
  const b=await connect('gmail',revB);assert.equal(b.ok,true);assert.notEqual(b.handle,a.handle);
  const pause=h.delayNext(),pending=connect('notion',revB);await pause.entered;
  h.switchTo(B,'synthetic_install_b2');pause.release();assert.equal((await pending).ok,false);assert.equal(h.opened.length,2);
  // Actual tool schema -> local approval -> independent review -> one synthetic
  // receipt. Browser approval isn't implied by clicking the local card.
  h.switchTo(A,'synthetic_install_a2');const revA2=h.ownerSession.revision();assert.notEqual(revA2,rev);
  const controller=new AbortController(),lease=h.ownerSession.capture(),ctx={chatId:'stage1-fixture-chat',userRequest:'Send an email to recipient@example.test with subject Synthetic and body Fixture only.',signal:controller.signal,isWorkflowCurrent:()=>h.ownerSession.isCurrent(lease)};
  await h.raw.handle({id:'discover',name:'composio_search',args:{query:'Gmail send email'}},ctx);
  const action=h.raw.handle({id:'action',name:'composio_propose_action',args:{tool:SEND,arguments:{recipient_email:'recipient@example.test',subject:'Synthetic',body:'Fixture only'}}},ctx);
  await waitFor(()=>h.cards.length===1);const card=h.cards[0];assert.equal(card.canTrust,false);
  assert.equal(h.calls.filter(c=>c.path.startsWith(ACTION)).length,0);
  assert.equal((await approve(card.id,foreign)).ok,false);assert.equal(h.calls.filter(c=>c.path.startsWith(ACTION)).length,0);
  assert.equal((await approve(card.id)).ok,true);await waitFor(()=>h.opened.length===3);
  assert.ok(h.opened[2].startsWith(ISSUER+ACTION+'/review/'));assert.ok(!h.opened[2].includes('synthetic-native'));
  assert.equal(h.calls.filter(c=>c.path.endsWith('/execute')).length,0);
  h.approveReview();assert.equal((await action).status,'done');assert.equal(h.calls.filter(c=>c.path.endsWith('/execute')).length,1);
  assert.equal((await approve(card.id)).ok,false);assert.equal(h.calls.filter(c=>c.path==='/v1/composio/execute').length,0);
  h.setCapability(false);assert.equal((await connect('notion',revA2)).ok,false);
  assert.equal(external,0);win.destroy();foreign.destroy();app.quit();
 }).catch(error=>{console.error(error);app.exit(1);});
}
