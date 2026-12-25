'use strict';
// Explicit, isolated synthetic integration, intentionally outside ordinary npm test glob.
const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {randomUUID}=require('node:crypto'),{setTimeout:delay}=require('node:timers/promises'),{pathToFileURL}=require('node:url');
const B=path.resolve(__dirname,'../../QA16B-g4b-task-discovery'),B_SHA='3ac2c1df6a80c38dba46fe27d835e284f72d69bc';
function own(p){const r=path.resolve(p),tmp=fs.realpathSync(os.tmpdir());a.equal(path.dirname(r),tmp);a.match(path.basename(r),/^flow-g4-task-[A-Za-z0-9]+$/);const s=fs.lstatSync(r);a.ok(s.isDirectory()&&!s.isSymbolicLink());a.equal(fs.realpathSync(r),r);return r;}
function pin(){const git=(...args)=>require('node:child_process').execFileSync('git',['-C',B,...args],{encoding:'utf8'}).trim();a.equal(git('rev-parse','HEAD'),B_SHA);a.equal(git('status','--porcelain'),'');}
if(!process.versions.electron){
 require('node:test')('actual local hidden typed and finalized Voice schedule + Tasks catalog and exact preview via Fastify/Mongo',{skip:process.platform!=='win32'},()=>{
  pin();const profile=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'flow-g4-task-'));
  try{const env={...require('./support/g1-harness-scope.cjs').fixtureEnv(process.env),NODE_ENV:'test'};
   const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{cwd:profile,env,encoding:'utf8',windowsHide:true,timeout:90000});if(r.error)throw r.error;a.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);
  }finally{if(own(profile)===profile)fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const profile=own(process.argv[2]);a.equal(fs.realpathSync(process.cwd()),profile);pin();a.equal(process.env.NODE_ENV,'test');a.equal(fs.existsSync(path.join(profile,'.env')),false);
 const {app,BrowserWindow,ipcMain,session,safeStorage}=require('electron');app.setPath('userData',profile);app.disableHardwareAcceleration();app.commandLine.appendSwitch('disable-background-networking');
 app.whenReady().then(async()=>{
  const root=path.resolve(__dirname,'..'),D=require('node:module').createRequire(path.join(root,'main.js')),R=require('node:module').createRequire(path.join(B,'package.json'));
  let external=0;session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));session.defaultSession.setPermissionCheckHandler(()=>false);session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  a.equal(safeStorage.isEncryptionAvailable(),true);
  const {MongoClient}=R('mongodb'),client=new MongoClient('mongodb://127.0.0.1:37151/?replicaSet=qa14&directConnection=true',{serverSelectionTimeoutMS:5000});
  const dbName='flow_g4_task_'+randomUUID().replaceAll('-','');a.match(dbName,/^flow_g4_task_[0-9a-f]{32}$/);
  let server,ownedDb=false;try{
   await client.connect();const db=client.db(dbName);a.equal(await db.collection('flow_scheduled_tasks').countDocuments({}),0);await db.collection('g4_fixture_identity').insertOne({_id:'fixture-v1',dbName,purpose:'synthetic-only'},{writeConcern:{w:'majority'}});ownedDb=true;
   const {createFlowScheduledStore}=await import(pathToFileURL(path.join(B,'src/db/flowScheduledTasks.js')).href);
   const {flowScheduledTaskRoutes,currentScheduledOwner}=await import(pathToFileURL(path.join(B,'src/routes/flowScheduledTasks.js')).href);
   const issuer='https://fixture.invalid',install='fixture-install',accountId='a'.repeat(24),email='fixture@example.invalid',prompt='Check my Gmail for subject "QA Report" every day at 8 PM',alternative='I want to schedule checking my job application emails every day',principal={valid:true,verifiedAccountId:accountId,accountId,email,installationId:install,product:'flow',sessionVersion:'v2'};
   let accountCurrent=accountId,previewRequests=0,catalogRequests=0,createRequests=0,ordinary=0;
   const owner=createOwnerSessionFixture();
   function createOwnerSessionFixture(){return D('./flow-owner-session').createOwnerSession({identity:()=>accountCurrent?{issuer,accountId:accountCurrent,installationId:install}:null});}
   const lease=owner.sync(),historyStore=D('./flow-history-store').createHistoryStore({root:path.join(profile,'history'),session:owner,crypto:safeStorage}),privateWorkflows=D('./flow-private-workflows').createPrivateWorkflowScope({root:path.join(profile,'workflow'),session:owner,crypto:safeStorage}),preparedChat=D('./flow-prepared-chat').createPreparedChat({session:owner,historyStore,privateWorkflows}),protectedRuns=D('./flow-run-registry').createRunRegistry({session:owner,max:1}),activeRuns=new Map();
   const store=createFlowScheduledStore({getDb:async()=>db,verifyConnection:async()=>({connectionId:'fixture-connection',sessionId:'fixture-session',connectionRevision:new Date().toISOString(),sessionPolicyFingerprint:'a'.repeat(64),toolVersion:'v1',schemaDigest:'b'.repeat(64)}),verifyGrant:async()=>{throw Error('Fixture grant denied');},guardTransition:async()=>{throw Error('Fixture mutation denied');}});
   await store.ensureIndexes();server=R('fastify')({logger:false});server.addHook('onRequest',async req=>{req.user=principal;});
   const ownerFor=req=>currentScheduledOwner(req,{validateIdentity:async token=>token==='g4-fixture-token'&&accountCurrent===accountId?principal:null});
   await server.register(flowScheduledTaskRoutes,{enabled:()=>true,store,ownerFor,deviceFor:async()=>{throw Error('No device execution');}});await server.ready();
   const win=new BrowserWindow({show:false,width:1100,height:800,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
   const fromMainWindow=e=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame,sendWindowMessage=(ch,v)=>win.webContents.send(ch,v);
   const scheduledTasks=D('./scheduled-tasks-device').createScheduledTasks({getSession:()=>({generation:owner.revision(),account:accountCurrent,installationId:install,baseUrl:issuer,accessToken:'g4-fixture-token'}),isCurrent:g=>g===owner.revision(),getOwnerLease:()=>owner.capture(),isOwnerCurrent:l=>owner.isCurrent(l),isDeviceEnabled:()=>false,getWindow:()=>win,confirmReminder:async()=>false,fetchImpl:async(url,req)=>{
    const u=new URL(url);a.equal(u.origin,issuer);a.ok(u.pathname.startsWith('/v1/flow/tasks'));a.equal(req.headers.Authorization,'Bearer g4-fixture-token');
    if(u.pathname.endsWith('/preview')){a.equal(req.method,'POST');previewRequests++;}
    else if(u.pathname.endsWith('/capabilities')){a.equal(req.method,'GET');catalogRequests++;}
    else if(req.method!=='GET'){createRequests++;throw Error('No task mutation in this fixture');}
    const result=await server.inject({method:req.method,url:u.pathname+u.search,headers:req.headers,payload:req.body});return {ok:result.statusCode>=200&&result.statusCode<300,status:result.statusCode,json:async()=>result.json()};
   }});scheduledTasks.register(ipcMain);
   const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true},status=()=>({authenticated:!!accountCurrent,phase:accountCurrent?'authenticated':'signed-out',email,user:{accountId:accountCurrent},privateStorageRevision:owner.revision(),baseUrl:issuer});
   let voiceCall,voiceChat,voiceEnds=0;
   for(const [ch,fn] of Object.entries({'auth:session-status':status,'owner:revision':()=>owner.revision(),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'unavailable'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:false,enabled:false}),'approval:pending':()=>({ok:true,items:[]}),'dictation:status':()=>({state:'hidden'}),'chat:generate-title':()=>null,'voice:state':()=>({ok:true,state:voiceCall?'listening':'idle'}),'voice:end':()=>{voiceEnds++;if(voiceCall)sendWindowMessage('voice:event',{type:'state',state:'idle',chatId:voiceCall,conversationId:voiceChat});voiceCall=null;return {ok:true};}}))ipcMain.handle(ch,(_e,...args)=>fn(...args));
   ipcMain.handle('voice:start',(e,id,_history,revision)=>{a.ok(fromMainWindow(e)&&owner.matchesRevision(revision));voiceCall='voice-fixture';voiceChat=id||randomUUID();sendWindowMessage('voice:event',{type:'state',state:'listening',chatId:voiceCall,conversationId:voiceChat,muted:false,busy:false});return {ok:true,chatId:voiceCall,conversationId:voiceChat};});
   const main=fs.readFileSync(path.join(root,'main.js'),'utf8'),i=main.indexOf('  runRuntime:async(req,host)=>'),j=main.indexOf('  stream:streamFlowChat,',i);a.ok(i>=0&&j>i);
   // Execute the actual shared main route body, not a duplicate classifier.
   const runtime=vm.runInNewContext('({'+main.slice(i,j)+'}).runRuntime',{require:D,engineOwnerSession:owner,scheduledTasks,Intl,startChatRuntime:async()=>{ordinary++;throw Error('Selected schedule fell through');}});
   const protectedHostWorkflow=D('./flow-host-workflow').createHostWorkflow({session:owner,historyStore,privateWorkflows,requirePrepared:true,verifySchedulePreview:(l,p)=>scheduledTasks.verifyPreview(l,p),runRuntime:runtime});
   const ctx=vm.createContext({require:D,engineOwnerSession:owner,historyStore,privateWorkflows,preparedChat,protectedRuns,activeRuns,protectedHostWorkflow,artifactResumeHost:null,sessionGuard:{current:()=>owner.revision()},signingOut:false,hasActiveRun:()=>protectedRuns.entries().length>0,quickAsk:null,liveVoiceService:null,draftHandoffHost:{revoke:()=>{}},fromMainWindow,sendWindowMessage,ipcMain,AbortController,AbortSignal,Date,Buffer,console,chatTitles:D('./chat-title'),abortRun:()=>{},isBareChatGreeting:()=>false,createRunTrace:()=>({begin:()=>({spanId:'fixture',finish:()=>{}})}),localRunTrace:{append:()=>{}}});
   const piece=(s,t)=>{const x=main.indexOf(s),y=main.indexOf(t,x+s.length);a.ok(x>=0&&y>x,s);vm.runInContext(main.slice(x,y),ctx);};
   piece('function reserveArtifactRecovery','async function startChatRuntime');piece('  const historyCall=','  const privateArtifactCall=');piece("  ipcMain.on('history:artifact-resume'","  ipcMain.handle('chat:active-runs'");
   const run=s=>win.webContents.executeJavaScript(s),wait=async s=>{const until=Date.now()+12000;while(!await run(s)){a.ok(Date.now()<until,s);await delay(25);}};
   const submit=async text=>{await run('(()=>{startNewChat();const i=document.getElementById("aiMagic-chat-input");i.value='+JSON.stringify(text)+';i.dispatchEvent(new Event("input"));document.getElementById("aiMagic-chat-send-btn").click()})()');await wait('!chatStreaming&&chatHistory.length===2&&chatHistory[1].role==="model"');return historyStore.read(lease,await run('activeConversationId')).messages;};
   await win.loadFile(path.join(root,'index.html'));await wait('historyReady&&privateHistoryReadable&&acctSession?.authenticated&&document.getElementById("aiMagic-chat-input").checkVisibility()');
   const typed=await submit(prompt);a.equal(typed[0].text,prompt);a.ok(typed[1].schedulePreview);a.equal(await run("pageIsActive('chat')"),true);a.equal(createRequests,0);await wait('!!document.querySelector(".flow-schedule-review")');
   await run("document.querySelector('.flow-schedule-review').click()");await wait("pageIsActive('tasks')&&document.getElementById('tasks-preview').checkVisibility()");await wait("document.getElementById('tasks-catalog').textContent.includes('Gmail')");a.ok(catalogRequests>0);a.equal(previewRequests,1);
   a.ok((await run("document.getElementById('tasks-preview-detail').textContent")).includes('QA Report'));await run("document.getElementById('tasks-cancel').click();const t=document.getElementById('tasks-instruction');t.value='';t.dispatchEvent(new Event('input'));navigateToPage('chat')");
   const clar=await submit(alternative);a.equal(clar[0].text,alternative);a.equal(clar[1].schedulePreview,undefined);a.match(clar[1].text,/time|supported/i);a.equal(ordinary,0);
   await run('startNewChat();document.getElementById("aiMagic-live-voice-btn").click()');await wait('liveVoiceState==="listening"');
   const bind=D('./flow-voice-host-binding').createVoiceHostBinding({session:owner,historyStore,preparedChat});
   const finalized=historyStore.appendVoice(lease,{chatId:voiceChat,voiceChatId:voiceCall,eventId:'1',role:'input',text:prompt,turnId:'1:1'});
   sendWindowMessage('voice:event',{type:'transcript-committed',chatId:voiceCall,conversationId:voiceChat,role:'input',text:prompt,id:'1',turnId:'1:1',history:finalized});
   const prepared=bind.prepare({lease,conversationId:voiceChat,voiceChatId:voiceCall,turnId:'1:1',finalizedEventId:'1',text:prompt,historyReceipt:finalized});a.ok(prepared);const binding=bind.take(prepared);a.ok(binding);const ids=prepared.identity;
   sendWindowMessage('voice:event',{type:'workflow-start',chatId:voiceCall,conversationId:voiceChat,id:ids.requestId,entryId:'1',turnId:'1:1',text:prompt,identity:ids});await wait('!!pendingChat?.voiceIdentity');
   await protectedHostWorkflow({lease,chatId:voiceChat,runId:ids.runId,userMessageId:ids.userMessageId,assistantMessageId:ids.assistantMessageId,request:{...binding.request,requestId:ids.requestId},prompt,preparedDigest:binding.bindingDigest,voice:{lease,identity:ids,active:()=>!!voiceCall},emit:(channel,value)=>{if(channel==='chat:done')a.ok(bind.verifyTerminal(prepared,channel,value,lease));sendWindowMessage('voice:event',{type:'workflow-event',chatId:voiceCall,conversationId:voiceChat,id:ids.requestId,channel,value,identity:ids});}});
   await wait('!chatStreaming&&!!document.querySelector(".flow-schedule-review")');a.equal(await run("pageIsActive('chat')"),true);const spoken=historyStore.read(lease,voiceChat).messages.at(-1);a.deepEqual(spoken.schedulePreview.scope,typed[1].schedulePreview.scope);a.equal(spoken.schedulePreview.instruction,prompt);
   await run("document.querySelector('.flow-schedule-review').click()");await wait("pageIsActive('tasks')&&document.getElementById('tasks-preview').checkVisibility()");a.equal(await run('liveVoiceState'),'listening');a.equal(voiceEnds,0);
   await run("document.getElementById('tasks-cancel').click();navigateToPage('account')");await wait('liveVoiceState==="idle"');
   a.equal(await db.collection('flow_scheduled_tasks').countDocuments({}),0);await db.collection('g4_fixture_identity').insertOne({_id:'fixture-v1',dbName,purpose:'synthetic-only'},{writeConcern:{w:'majority'}});ownedDb=true;a.equal(createRequests,0);a.equal(ordinary,0);a.equal(external,0);a.equal(previewRequests,3);a.equal(await db.collection('flow_scheduled_previews').countDocuments({}),2);
   win.destroy();console.log('Actual hidden typed and finalized Voice, exact B catalog and preview via real Fastify/Mongo, original protected receipt, explicit review only, zero task create/model/renderer network.');
  }finally{try{await server?.close();}finally{a.match(dbName,/^flow_g4_task_[0-9a-f]{32}$/);if(ownedDb){const ownDb=client.db(dbName);a.deepEqual(await ownDb.collection('g4_fixture_identity').findOne({_id:'fixture-v1'}),{_id:'fixture-v1',dbName,purpose:'synthetic-only'});await ownDb.dropDatabase();}await client.close();}}
  app.exit(0);
 }).catch(e=>{console.error(e?.stack||'Fixture failed');app.exit(1);});
}
