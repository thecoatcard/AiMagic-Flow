'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'..');
const prompt='Create a detailed 20-page PDF covering weather basics, climate models, coastal risks, adaptation planning, rainfall patterns, ocean currents, storm systems, flood risk.';
if(!process.versions.electron){
 require('node:test')('actual chat request renders one verified PDF after bounded parallel group repair',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-adaptive-ui-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-adaptive-ui-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  let external=0,peak=0,active=0,result,fail,store,published=0;const calls=new Map();
  session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>{external++;reply({cancel:true});});
  const win=new BrowserWindow({show:false,width:1000,height:760,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,backgroundThrottling:false,offscreen:true}});
  win.webContents.setFrameRate(60);win.webContents.on('paint',()=>{});win.webContents.startPainting();
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  for(const [ch,fn]of Object.entries({'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-owner'},baseUrl:'https://fixture.invalid'}),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:false,liveVoice:false}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),'dictation:status':()=>({state:'hidden'}),'capture:list-windows':()=>({ok:true,items:[]})}))ipcMain.handle(ch,fn);
  const gui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win,getStatus:()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-owner'},baseUrl:'https://fixture.invalid'})});
  const files=require('../chat-artifacts'),{artifactConcurrencyFromCapabilities}=require('../artifact-worker-wave');
  ipcMain.on('chat:start',async(e,wire)=>{try{
   const req=gui.accept(e,wire),lease=gui.owner.capture();assert.equal(req.prompt,prompt);
   const route=files.routeFiles(req.prompt);assert.deepEqual(route.formats,['pdf']);assert.equal(route.source,'model');
   const scope=JSON.stringify([gui.privateWorkflows.ownerKey(lease),req.conversationId]),currentScope=()=>gui.owner.isCurrent(lease)?scope:null;
   const vault=gui.privateWorkflows.bind(lease);store=files.makeStore({owner:()=>gui.privateWorkflows.ownerKey(lease),vault});
   const checkpointStore={get:async k=>vault.get('artifact-checkpoint',k),put:async(k,v)=>vault.put('artifact-checkpoint',k,v),remove:async k=>vault.remove('artifact-checkpoint',k)};
   const capacity=artifactConcurrencyFromCapabilities({operations:[{operation:'flow_chat',kind:'stream',enabled:true,models:['text_fast'],limits:{max_concurrent_requests:4}}]});
   result=await files.generateArtifact({format:'pdf',prompt:req.prompt,artifactConcurrency:capacity,adaptiveWorkerRecovery:true,resumeScope:scope,currentScope,checkpointStore,artifactPromptIndex:checkpointStore,artifactPromptScope:scope,skipPageTargetCheck:true,
    store:{create:async(...args)=>{published++;return store.create(...args);}},
    stream:async params=>{
     assert.deepEqual(params.tools,[]);const task=JSON.parse(params.text.split('\n')[0]),id=task.currentPart,count=(calls.get(id)||0)+1;calls.set(id,count);peak=Math.max(peak,++active);
     await delay(id===2?30:10);active--;
     if(id===2&&count<=2)return {text:'{invalid json'};
     if(id===2&&count===3)assert.match(params.text,/ADAPTIVE REPAIR/);
     const sections=task.assignedTopics.map(topic=>{const words=Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/16)},(_,i)=>topic+' example '+i+' demonstrates the conditions, evidence, practical application, and limitations of the analysis.').join(' ').split(' ');return {heading:topic,paragraphs:Array.from({length:Math.ceil(words.length/120)},(_,i)=>words.slice(i*120,(i+1)*120).join(' '))};});
     return {text:JSON.stringify({filename:'Weather-Notes.pdf',title:'Weather Notes',sections})};
    }});
   const proof=store.bundleProof(result.card.id);assert.ok(proof&&store.receipt(proof.id,proof));gui.send(req.requestId,'chat:file',result.card);gui.send(req.requestId,'chat:done','Created '+result.card.name+'.');
  }catch(error){fail=error;console.error(error);}});
  ipcMain.handle('chat:file-info',(_e,id)=>store?.card(id)||null);
  await win.loadFile(path.join(root,'index.html'));
  const run=s=>win.webContents.executeJavaScript(s),wait=async s=>{const end=Date.now()+20000;while(!await run(s)){if(fail)throw fail;assert.ok(Date.now()<end,s);await delay(25);}};
  await wait("historyReady&&privateHistoryReadable&&acctSession?.authenticated&&document.getElementById('aiMagic-chat-input').checkVisibility()");
  await run("document.getElementById('aiMagic-chat-input').value="+JSON.stringify(prompt)+";chatSend()");
  await wait("!chatStreaming&&document.querySelectorAll('.generated-file').length===1");
  assert.equal(await run("document.querySelector('.generated-file').textContent.includes('Weather Notes')"),true);
  assert.equal(peak,3);assert.equal(result.orchestratorMetrics.maxConcurrentCalls,3);assert.equal(calls.get(2),3);assert.equal(calls.get(1),1);assert.equal(calls.get(3),1);assert.equal(calls.get(4),1);assert.equal(published,1);assert.equal(external,0);
  const bytes=(await store.read(result.card.id)).bytes;assert.equal(bytes.subarray(0,5).toString(),'%PDF-');assert.ok(result.card.pageCount>0);
  win.destroy();app.quit();
 }).catch(error=>{console.error(error);app.exit(1);});
}
