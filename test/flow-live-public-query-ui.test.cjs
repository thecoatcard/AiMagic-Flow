'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('native Live public query review is temporary, scoped and explicit in real renderer',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-live-public-query-fixture-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-live-public-query-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
  const root=path.resolve(__dirname,'..'),w=new BrowserWindow({show:false,width:900,height:700,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,backgroundThrottling:false}});
  const callId='voice-public-fixture',submitted=[];
  const send=e=>w.webContents.send('voice:event',e),state=s=>send({type:'state',state:s,chatId:callId,muted:false,busy:false});
  let account={authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid',baseUrl:'https://gateway.example.invalid'};
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  const handlers={
   'auth:session-status':()=>account,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
   'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
   'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,enabled:false,available:true}),
   'dictation:status':()=>({state:'hidden'}),'voice:start':()=>{state('listening');return{ok:true,chatId:callId}},'voice:end':()=>{state('idle');return{ok:true}},
   'voice:public-query-review':payload=>{submitted.push(payload);send({type:'public-query-review-ended',chatId:callId,reviewId:payload.reviewId});return{ok:true};},
  };
  for(const [ch,fn] of Object.entries(handlers))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const run=code=>w.webContents.executeJavaScript(code),wait=async code=>{const until=Date.now()+6000;while(!await run(code)){assert.ok(Date.now()<until,code);await delay(25)}};
  await w.loadFile(path.join(root,'index.html'));
  await wait("acctSession?.authenticated===true&&document.getElementById('aiMagic-live-voice-btn').checkVisibility()");
  await run("document.getElementById('aiMagic-live-voice-btn').click()");await wait("voiceBinding?.chatId==='voice-public-fixture'");
  assert.equal(await run("document.querySelector('.flow-voice-public-query')"),null);
  send({type:'public-query-review',chatId:'foreign',reviewId:'ignore',message:'private'});await delay(40);
  assert.equal(await run("document.querySelector('.flow-voice-public-query')"),null);
  send({type:'public-query-review',chatId:callId,reviewId:'review-1',message:'untrusted fixture'});await wait("document.querySelector('.flow-voice-public-query')!==null");
  assert.equal(await run("document.querySelector('#voice-public-query-input').value"),'');
  assert.ok(!(await run("document.querySelector('.flow-voice-public-query').textContent")).includes('untrusted fixture'));
  assert.deepEqual(await run("[...document.querySelectorAll('#voice-bar button')].filter(b=>!b.hidden).map(b=>b.textContent)"),['Mute','End']);
  await run("document.querySelector('#voice-public-query-input').value='Latest India public news';document.querySelector('.flow-voice-public-query').requestSubmit()");
  await wait("document.querySelector('.flow-voice-public-query')===null");
  assert.deepEqual(submitted,[{chatId:callId,reviewId:'review-1',text:'Latest India public news'}]);
  send({type:'public-query-review',chatId:callId,reviewId:'review-2'});await wait("document.querySelector('.flow-voice-public-query')!==null");
  await run("document.querySelector('.flow-voice-public-query button[type=button]').click()");await wait("document.querySelector('.flow-voice-public-query')===null");
  assert.deepEqual(submitted[1],{chatId:callId,reviewId:'review-2',cancel:true});
  send({type:'public-query-review',chatId:callId,reviewId:'review-3'});await wait("document.querySelector('.flow-voice-public-query')!==null");
  account={authenticated:false,phase:'signed_out',email:''};w.webContents.send('auth:session-changed',account);
  await wait("!acctSession?.authenticated&&document.querySelector('.flow-voice-public-query')===null");
  send({type:'public-query-review',chatId:callId,reviewId:'old'});await delay(40);assert.equal(await run("document.querySelector('.flow-voice-public-query')"),null);
  w.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
