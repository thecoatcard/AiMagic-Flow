'use strict';
// Explicit local-only test, outside the regular desktop test glob. Both the
// hidden renderer and backend have synthetic authority, no real app account.
const a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {setTimeout:delay}=require('node:timers/promises');
const {randomUUID,randomBytes,generateKeyPairSync,createHash}=require('node:crypto');
const {createRequire}=require('node:module'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'../..'),backend=path.resolve(root,'../QA16B-g2-scoped-read');
const expectedBackend='b0bb5b5875384b056402c04e40609df2442cbe9f';
const prompt='Compare the three explicitly selected synthetic read sources.';
function ownedProfile(profile){
 const tmp=fs.realpathSync(os.tmpdir()),resolved=path.resolve(profile);
 a.equal(path.dirname(resolved),tmp);a.match(path.basename(resolved),/^flow-g2-hidden-[A-Za-z0-9]+$/);
 const stat=fs.lstatSync(resolved);a.ok(stat.isDirectory()&&!stat.isSymbolicLink());a.equal(fs.realpathSync(resolved),resolved);return resolved;
}
function backendProof(){
 const {execFileSync}=require('node:child_process'),env=require('./g1-harness-scope.cjs').fixtureEnv(process.env);
 const git=(...args)=>execFileSync('git',['-C',backend,...args],{encoding:'utf8',env,windowsHide:true}).trim();
 a.match(expectedBackend,/^[a-f0-9]{40}$/);a.equal(git('rev-parse','HEAD'),expectedBackend);a.equal(git('status','--short'),'');
}
if(!process.versions.electron){
 require('node:test')('actual hidden protected chat G2 three reads cap2 and exact signed Fastify/Mongo receipt join',()=>{
  a.equal(process.platform,'win32');backendProof();
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-g2-hidden-'));
  try{const env={...require('./g1-harness-scope.cjs').fixtureEnv(process.env),NODE_ENV:'test'};const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});if(r.error)throw r.error;a.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(ownedProfile(profile)===profile)fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const profile=ownedProfile(process.argv[2]);backendProof();
 const {app,BrowserWindow,ipcMain,session,safeStorage}=require('electron');app.setPath('userData',profile);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  let mongo,db,server,win,createdDB=false;const namespace=randomUUID(),dbName='flow_g2_read_'+namespace.replaceAll('-','');
  try{
   const D=createRequire(path.join(root,'main.js')),B=createRequire(path.join(backend,'package.json'));
   const {MongoClient,ObjectId}=B('mongodb'),Fastify=B('fastify');
   const {createLocalScopedReadBroker}=await import(pathToFileURL(path.join(backend,'src/db/scopedConnectedReadPermits.js')).href);
   const {g2ScopedReadFixtureRoutes}=await import(pathToFileURL(path.join(backend,'src/routes/scopedConnectedReadFixtureRoutes.js')).href);
   const {canonical,hash,createConnectedEvidence}=D('./flow-connected-evidence'),{createConnectedWorkflow}=D('./flow-connected-workflow');
   const {createOwnerSession}=D('./flow-owner-session'),{createHistoryStore}=D('./flow-history-store'),{createPrivateWorkflowScope}=D('./flow-private-workflows'),{createPreparedChat}=D('./flow-prepared-chat'),{createRunRegistry}=D('./flow-run-registry'),{createHostWorkflow}=D('./flow-host-workflow'),{streamFlowChat}=D('./gateway-client');
   const issuer='https://g2-fixture.invalid',account='a'.repeat(24),installationId=randomUUID(),email='fixture-only@example.invalid',token=randomBytes(32).toString('base64url');
   const principal={valid:true,verifiedAccountId:account,accountId:account,installationId,product:'flow',email,sessionVersion:'v2',role:'user'};
   const owner=createOwnerSession({identity:()=>({issuer,accountId:account,installationId})}),lease=owner.sync();
   a.equal(safeStorage.isEncryptionAvailable(),true);const historyStore=createHistoryStore({root:path.join(profile,'history'),session:owner,crypto:safeStorage}),privateWorkflows=createPrivateWorkflowScope({root:path.join(profile,'workflow'),session:owner,crypto:safeStorage}),preparedChat=createPreparedChat({session:owner,historyStore,privateWorkflows}),protectedRuns=createRunRegistry({session:owner,max:1}),activeRuns=new Map();
   const pair=generateKeyPairSync('ed25519'),keyId=createHash('sha256').update(pair.publicKey.export({format:'der',type:'spki'})).digest('hex');
   const schema={type:'object',properties:{query:{type:'string',maxLength:100},limit:{type:'integer',minimum:1,maximum:25}},required:['query','limit'],additionalProperties:false},fields=[['title','string',false]],revision='2026-12-25T19:00:00.123456Z',fingerprint=hash('binding',['synthetic-provider-policy']),risk=tool=>['fixture-read-policy-v1','fixture',tool,'read-only'];
   const registry=new Map(),scopes=new Map(),calls=[],models=[];let active=0,peak=0,release;const barrier=new Promise(r=>release=r);
   const providerAdapter={kind:'local-fixture-read',async resolve({issuer,accountId,installationId,toolkit,tool,maxRetries}){
    a.equal(maxRetries,0);if(!scopes.has(tool))return null;
    return {issuer,accountId,installationId,toolkit,tool,schema,toolVersion:'v1',riskPolicy:risk(tool),privateSessionRef:'fixture-session',privateAccountRef:'fixture-account',privateConnectionRevision:revision,privateFingerprint:fingerprint,fields,privateActive:true,readOnly:true,versionPinned:true};
   },async execute(input){
    a.equal(input.maxRetries,0);calls.push(input.tool);active++;peak=Math.max(peak,active);if(calls.length===2)release();
    try{await Promise.race([barrier,delay(5000).then(()=>{throw Error('Fixture overlap did not occur');})]);return {status:'verified',records:[{title:'Synthetic read '+input.tool}],attestation:[input.toolVersion,input.schemaDigest,input.riskPolicyDigest,input.privateSessionRef,input.privateAccountRef,input.privateConnectionRevision,input.privateFingerprint]};}
    finally{active--;}
   }};
   const uri='mongodb://127.0.0.1:37151/?replicaSet=qa14&directConnection=true';mongo=await MongoClient.connect(uri,{serverSelectionTimeoutMS:5000});db=mongo.db(dbName);a.equal(db.databaseName,dbName);
   await db.collection('g2_read_fixture_identity').insertOne({_id:'fixture-v1',namespace,purpose:'synthetic-only'});createdDB=true;
   await db.collection('users').insertOne({_id:new ObjectId(account),email,status:'active',deleted_at:null});
   await db.collection('installations').insertOne({installation_id:installationId,account_id:account,account_email:email,product:'flow',state:'active',revoked_at:null});
   const broker=createLocalScopedReadBroker({db,namespace,issuer,resolveTrustedScope:input=>{const d=registry.get(input.grantRef);return d&&d.stepId===input.stepId&&d.attemptId===input.attemptId&&d.planDigest===input.planDigest?[d.scope,d.planDigest,d.stepId,d.attemptId]:null;},providerAdapter,receiptPrivateKey:pair.privateKey});
   a.ok(broker);a.equal(await broker.initialize(),true);server=Fastify({logger:false});server.addHook('preHandler',async req=>{req.user=req.headers.authorization==='Bearer '+token?principal:null;});await server.register(g2ScopedReadFixtureRoutes,{broker,validateIdentity:async v=>v===token?principal:null});
   const origin=await server.listen({host:'127.0.0.1',port:0});a.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
   const transport=async(name,body,{signal})=>{a.ok(['prepare','execute'].includes(name));const response=await fetch(origin+'/v1/g2-fixture/read/'+name,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:canonical(body),redirect:'error',signal});a.equal(response.status,200);return response.json();};
   async function model(params,text){
    models.push(params.idempotencyKey);a.deepEqual(params.tools,[]);a.deepEqual(params.history,[]);a.equal(params.noAmbiguousRetry,true);
    const id=randomUUID(),event=(n,type,body)=>'id: '+n+'\nevent: '+type+'\ndata: '+JSON.stringify({event_id:n,request_id:id,...body})+'\n\n';
    const modelInput=canonical(params.grantRefs?{prompt:params.prompt,grantRefs:params.grantRefs}:{prompt:params.prompt,evidence:params.dataOnly});
    return streamFlowChat({...params,text:modelInput,gatewayUrl:issuer,accessToken:'synthetic-in-memory',fetchImpl:async(url,init)=>{
     a.equal(url,issuer+'/v1/ai/stream');a.equal(init.headers['Idempotency-Key'],params.idempotencyKey);const b=JSON.parse(init.body);a.equal(b.input.text,modelInput);a.deepEqual(b.tools,[]);a.equal(b.input.toolProfile,undefined);a.equal(b.input.history,undefined);
     return new Response(event(1,'started',{model_used:'text_fast'})+event(2,'delta',{text})+event(3,'completed',{state:'SUCCEEDED'}),{headers:{'content-type':'text/event-stream','x-request-id':id}});
    }});
   }
   const authority={
    authorize:async input=>{
     if(input.prompt!==prompt)return {kind:'not_applicable'};
     const issued=Date.now(),grants=Array.from({length:3},(_,i)=>{const tool='FIXTURE_READ_'+i,args={query:'synthetic '+i,limit:2},scope=[1,issuer,account,installationId,'flow',lease.epoch,input.chatId,input.runId,input.userMessageId,input.assistantMessageId,input.requestDigest,randomBytes(32).toString('base64url'),randomBytes(32).toString('base64url'),'fixture',tool,hash('args',args),hash('schema',schema),'v1',hash('schema',risk(tool)),'fixture-session','fixture-account',revision,fingerprint,fields,2,8192,10000,issued,issued+60000,issued+60000];scopes.set(tool,scope);return {scope,args};});
     return {kind:'approved',grants};
    },
    plan:async params=>{const roots=params.grantRefs.map((r,i)=>({id:'r'+i,kind:'connected_read',dependsOn:[],...r}));return model(params,JSON.stringify({v:1,steps:[...roots,{id:'join',kind:'model_join',dependsOn:roots.map(r=>r.id),grantRef:null,selectorRef:null}],outputId:'join'}));},
    bindPlan:async row=>{a.equal(hash('scope',row.scope),hash('scope',scopes.get(row.scope[14])));registry.set(row.scope[11],row);},
    prepare:(body,ctx)=>transport('prepare',body,ctx),execute:(body,ctx)=>transport('execute',body,ctx),
    join:async params=>{a.equal(active,0);a.equal(params.dataOnly.roots.length,3);a.ok(params.dataOnly.roots.every(r=>r.records.length===1));a.match(params.systemInstruction,/untrusted data/i);return model(params,'Verified comparison of three synthetic sources.');}
   };
   const evidence=createConnectedEvidence({session:owner,privateWorkflows,publicKey:pair.publicKey,keyId}),connectedWorkflow=createConnectedWorkflow({session:owner,historyStore,privateWorkflows,authority,evidence,publicKey:pair.publicKey,keyId});
   let external=0,legacy=0;session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.setPermissionCheckHandler(()=>false);session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
   win=new BrowserWindow({show:false,width:1000,height:760,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
   const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
   const status=()=>({authenticated:true,phase:'authenticated',email,user:{accountId:account},privateStorageRevision:lease.epoch,baseUrl:issuer});
   for(const [ch,fn] of Object.entries({'auth:session-status':status,'owner:revision':()=>owner.revision(),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'unavailable'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:false}}),'approval:auto-status':()=>({ok:true,available:false,enabled:false}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]}),'approval:pending':()=>({ok:true,items:[]}),'chat:generate-title':()=>null}))ipcMain.handle(ch,(_e,...args)=>fn(...args));
   const fromMainWindow=e=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame,sendWindowMessage=(ch,v)=>win.webContents.send(ch,v);
   const protectedHostWorkflow=createHostWorkflow({session:owner,historyStore,privateWorkflows,requirePrepared:true,connectedWorkflow,runRuntime:async()=>{legacy++;throw Error('Unexpected legacy route');}});
   const main=fs.readFileSync(path.join(root,'main.js'),'utf8'),ctx=vm.createContext({require:D,engineOwnerSession:owner,historyStore,privateWorkflows,preparedChat,protectedRuns,activeRuns,protectedHostWorkflow,artifactResumeHost:null,sessionGuard:{current:()=>owner.revision()},signingOut:false,hasActiveRun:()=>protectedRuns.entries().length>0,quickAsk:null,liveVoiceService:null,fromMainWindow,sendWindowMessage,ipcMain,AbortController,AbortSignal,Date,Buffer,console,chatTitles:D('./chat-title'),abortRun:()=>{},isBareChatGreeting:()=>false,createRunTrace:()=>({begin:()=>({spanId:'fixture',finish:()=>{}})}),localRunTrace:{append:()=>{}}});
   const piece=(start,end)=>{const i=main.indexOf(start),j=main.indexOf(end,i+start.length);a.ok(i>=0&&j>i,start);vm.runInContext(main.slice(i,j),ctx);};
   piece('function reserveArtifactRecovery','async function startChatRuntime');piece('  const historyCall=','  const privateArtifactCall=');piece("  ipcMain.on('history:artifact-resume'","  ipcMain.handle('chat:active-runs'");
   const run=s=>win.webContents.executeJavaScript(s),wait=async s=>{const end=Date.now()+20000;while(!await run(s)){a.ok(Date.now()<end,s);await delay(25);}};
   await win.loadFile(path.join(root,'index.html'));await wait("historyReady&&privateHistoryReadable&&acctSession?.authenticated&&document.getElementById('aiMagic-chat-input').checkVisibility()");
   await run('document.getElementById("aiMagic-chat-input").value='+JSON.stringify(prompt)+';chatSend()');
   await wait("!chatStreaming&&chatHistory.some(m=>m.role==='model'&&m.text==='Verified comparison of three synthetic sources.')");
   const chatId=await run('activeConversationId'),rows=historyStore.read(lease,chatId).messages;a.equal(rows.length,2);a.equal(rows[0].run.state,'completed');a.equal(rows[1].id,rows[0].run.assistantMessageId);a.equal(rows[1].text,'Verified comparison of three synthetic sources.');
   const record=privateWorkflows.workflowStore.load(lease,rows[0].run.id).value;a.equal(record.state,'completed');a.equal(record.plan.filter(s=>s.kind==='connected_read').length,3);
   a.equal(calls.length,3);a.equal(new Set(calls).size,3);a.equal(peak,2);a.equal(models.length,2);a.equal(new Set(models).size,2);a.equal(external,0);a.equal(legacy,0);
   const saved=JSON.stringify(await db.collection('g2_read_permits').find({}).toArray());a.ok(!saved.includes('Synthetic read FIXTURE_READ'));a.ok(!saved.includes('synthetic 0'));
   console.log('Actual synthetic UI protected run: three exact independent reads, peak two, one verified tool-free join, original durable result, zero legacy or renderer network.');
  }finally{win?.destroy();await server?.close();if(createdDB&&db?.databaseName===dbName&&await db.collection('g2_read_fixture_identity').findOne({_id:'fixture-v1',namespace,purpose:'synthetic-only'}))await db.dropDatabase();await mongo?.close();}
  app.quit();
 }).catch(e=>{console.error(e?.stack||'Synthetic fixture failed');app.exit(1);});
}
