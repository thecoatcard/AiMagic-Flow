'use strict';
const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {setTimeout:delay}=require('node:timers/promises'),{createHash}=require('node:crypto');
function own(p){const r=path.resolve(p),tmp=fs.realpathSync(os.tmpdir());a.equal(path.dirname(r),tmp);a.match(path.basename(r),/^flow-g4-research-[A-Za-z0-9]+$/);const s=fs.lstatSync(r);a.ok(s.isDirectory()&&!s.isSymbolicLink());a.equal(fs.realpathSync(r),r);return r;}
if(!process.versions.electron){
 require('node:test')('actual hidden G4 opened-source packet generates one exact native bundle and protected history receipt',{skip:process.platform!=='win32'},()=>{
  const profile=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'flow-g4-research-'));
  try{const env=require('./support/g1-harness-scope.cjs').fixtureEnv(process.env),r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{cwd:profile,env,encoding:'utf8',windowsHide:true,timeout:90000});if(r.error)throw r.error;a.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(own(profile)===profile)fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const profile=own(process.argv[2]);a.equal(fs.realpathSync(process.cwd()),profile);
 const {app,BrowserWindow,ipcMain,session,safeStorage}=require('electron');app.setPath('userData',profile);app.disableHardwareAcceleration();app.commandLine.appendSwitch('disable-background-networking');
 app.whenReady().then(async()=>{
  const root=path.resolve(__dirname,'..'),D=require('node:module').createRequire(path.join(root,'main.js')),prompt='Research climate news, then create a PDF, a DOCX, a PowerPoint presentation, an Excel spreadsheet, a TXT file and a JSON file.',formats=['pdf','docx','pptx','xlsx','txt','json'],files=D('./chat-artifacts');
  a.deepEqual(files.routeFiles(prompt).formats,formats);a.equal(files.routeFiles(prompt).source,'web');
  let external=0,ordinary=0,queries=0,reads=0,dns=0,selected=0;
  session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));session.defaultSession.setPermissionCheckHandler(()=>false);session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});a.equal(safeStorage.isEncryptionAvailable(),true);
  const owner=D('./flow-owner-session').createOwnerSession({identity:()=>({issuer:'https://fixture.invalid',accountId:'synthetic-research',installationId:'synthetic-install'})}),lease=owner.sync(),historyStore=D('./flow-history-store').createHistoryStore({root:path.join(profile,'history'),session:owner,crypto:safeStorage}),privateWorkflows=D('./flow-private-workflows').createPrivateWorkflowScope({root:path.join(profile,'workflow'),session:owner,crypto:safeStorage}),preparedChat=D('./flow-prepared-chat').createPreparedChat({session:owner,historyStore,privateWorkflows}),protectedRuns=D('./flow-run-registry').createRunRegistry({session:owner,max:1}),activeRuns=new Map();
  const urls=['https://research-fixture.invalid/story-one','https://research-fixture.invalid/story-two','https://research-fixture.invalid/story-three'],titles=['Climate rainfall measurements','Climate coastal monitoring','Climate urban heat observations'],claims=['Climate rainfall observations compare seasonal measurements and explain why local conditions influence the result.','Climate coastal monitoring records describe changes in water levels at the selected observation stations.','Climate urban heat observations distinguish shaded areas from exposed surfaces during the measurement period.'];
  const pages=urls.map((u,i)=>Buffer.from('<!doctype html><html><head><title>'+titles[i]+'</title><meta property="og:site_name" content="Research Fixture '+(i+1)+'"><meta property="article:published_time" content="2026-12-23T12:00:00Z"><link rel="canonical" href="'+u+'"></head><body><article><p>Published: 2026-12-23</p><p>'+claims[i]+'</p></article></body></html>'));
  const policy={id:'fixture-only',version:1,rules:urls.map((u,i)=>({origin:new URL(u).origin,exactPath:new URL(u).pathname,publisher:'Research Fixture '+(i+1)}))};
  const openedResearchFactory=({lease:l,runId,queryDigest,prompt:text,formats:f,isCurrent})=>{
   a.equal(l,lease);a.equal(text,prompt);a.deepEqual(f,formats);a.match(queryDigest,/^[a-f0-9]{64}$/);a.ok(isCurrent());selected++;
   const research=D('./public-research-packet').createOpenedResearchSession({lease:l,runId,queryDigest,scope:{kind:'news',publicTopic:'climate news',requestedCount:3,allowPartial:false},policy,isCurrent:()=>isCurrent(),now:()=>Date.parse('2026-12-24T12:00:00Z'),resolve:async()=>{dns++;return [{address:'93.184.216.34',family:4}]},request:async(u,opts)=>{reads++;a.equal(opts.address,'93.184.216.34');const i=urls.indexOf(u.href);a.ok(i>=0);return {status:200,type:'text/html',bytes:pages[i]};}});
   return {kind:'approved',session:research,search:async query=>{queries++;a.equal(query,'climate news');return {results:urls.map(url=>({url,title:'Untrusted discovery metadata',publisher:'not authority'}))};}};
  };
  const win=new BrowserWindow({show:false,width:1100,height:800,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const fromMainWindow=e=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame,sendWindowMessage=(ch,v)=>win.webContents.send(ch,v);
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true},status=()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:lease.accountId},privateStorageRevision:lease.epoch,baseUrl:lease.issuer});
  for(const [ch,fn] of Object.entries({'auth:session-status':status,'owner:revision':()=>owner.revision(),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'unavailable'}),'gates:get':()=>({ok:true,gates:{apps:false,liveVoice:false}}),'approval:auto-status':()=>({ok:true,available:false,enabled:false}),'approval:pending':()=>({ok:true,items:[]}),'dictation:status':()=>({state:'hidden'}),'chat:generate-title':()=>null,'tasks:list':()=>({ok:true,items:[]})}))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const main=fs.readFileSync(path.join(root,'main.js'),'utf8'),ctx=vm.createContext({require:D,engineOwnerSession:owner,files,historyStore,privateWorkflows,preparedChat,protectedRuns,activeRuns,artifactResumeHost:null,sessionGuard:{current:()=>owner.revision()},signingOut:false,hasActiveRun:()=>protectedRuns.entries().length>0,quickAsk:null,liveVoiceService:null,draftHandoffHost:{revoke:()=>{}},fromMainWindow,sendWindowMessage,ipcMain,AbortController,AbortSignal,Date,Buffer,console,chatTitles:D('./chat-title'),abortRun:()=>{},isBareChatGreeting:()=>false,createRunTrace:()=>({begin:()=>({spanId:'fixture',finish:()=>{}})}),localRunTrace:{append:()=>{}},startChatRuntime:async()=>{ordinary++;throw Error('Selected research fell through');}});
  const piece=(s,t)=>{const x=main.indexOf(s),y=main.indexOf(t,x+s.length);a.ok(x>=0&&y>x,s);vm.runInContext(main.slice(x,y),ctx);};
  piece('let artifactStores=new WeakMap();','const generatedFiles =');piece('function artifactReceiptCurrent(','const skillPreferences=');
  const artifactStoreFor=vm.runInContext('artifactStoreFor',ctx),verifyArtifactReceipt=vm.runInContext('verifyArtifactReceipt',ctx),artifactReceiptCurrent=vm.runInContext('artifactReceiptCurrent',ctx);
  const i=main.indexOf('  runRuntime:async(req,host)=>'),j=main.indexOf('  stream:streamFlowChat,',i);a.ok(i>=0&&j>i);
  const runtime=vm.runInContext('({'+main.slice(i,j)+'}).runRuntime',ctx);
  ctx.protectedHostWorkflow=D('./flow-host-workflow').createHostWorkflow({session:owner,historyStore,privateWorkflows,requirePrepared:true,verifyArtifact:verifyArtifactReceipt,verifyArtifactCurrent:artifactReceiptCurrent,runRuntime:runtime,openedResearchFactory});
  // The actual main source function startChatRuntime is replaced only in the
  // scoped sandbox so the test cannot invoke a real model or public search.
  piece('function reserveArtifactRecovery','async function startChatRuntime');piece('  const historyCall=','  const privateArtifactCall=');piece("  ipcMain.on('history:artifact-resume'","  ipcMain.handle('chat:active-runs'");
  ipcMain.handle('chat:file-info',(e,id,revision)=>fromMainWindow(e)&&owner.matchesRevision(revision)?artifactStoreFor(lease).card(id):null);
  const run=s=>win.webContents.executeJavaScript(s),wait=async s=>{const until=Date.now()+30000;while(!await run(s)){a.ok(Date.now()<until,s);await delay(25);}};
  await win.loadFile(path.join(root,'index.html'));await wait('historyReady&&privateHistoryReadable&&acctSession?.authenticated&&document.getElementById("aiMagic-chat-input").checkVisibility()');
  await run('(()=>{const i=document.getElementById("aiMagic-chat-input");i.value='+JSON.stringify(prompt)+';i.dispatchEvent(new Event("input"));document.getElementById("aiMagic-chat-send-btn").click()})()');
  await wait('!chatStreaming&&chatHistory.length===2&&chatHistory[1].role==="model"');
  const id=await run('activeConversationId'),rows=historyStore.read(lease,id).messages,assistant=rows[1];
  a.equal(rows[0].text,prompt);a.equal(rows[0].run.state,'completed');a.match(assistant.text,/all requested formats from the same 3 verified sources/);a.equal(new Set(assistant.fileIds).size,6);
  const storedFormats=[],store=artifactStoreFor(lease);
  for(const id of assistant.fileIds){const proof=store.bundleProof(id),receipt=store.receipt(id,proof),record=await store.read(id);a.ok(receipt&&record);a.equal(receipt.artifactId,id);a.equal(createHash('sha256').update(record.bytes).digest('hex'),receipt.sha256);a.equal(record.validation.sha256,receipt.sha256);a.equal(artifactReceiptCurrent(lease,id,proof),true);storedFormats.push(record.card.format);
   if(['txt','json'].includes(record.card.format)){const text=record.bytes.toString('utf8');for(let n=0;n<3;n++){a.ok(text.includes(urls[n]));a.ok(text.includes(claims[n]));a.ok(text.includes('Research Fixture '+(n+1)));a.ok(text.includes('[S'+(n+1)+':C1]'));}a.match(text,/2026-12-23/);a.doesNotMatch(text,/Untrusted discovery metadata/);}
  }
  a.deepEqual(storedFormats,formats);await wait('document.querySelectorAll(".generated-file").length===6');
  a.deepEqual([selected,queries,reads,dns,ordinary,external],[1,1,3,3,0,0]);
  win.destroy();console.log('Actual hidden G4 original typed run and one packet: all six native byte/receipt readbacks, six cards, literal source provenance, one discovery and three pinned synthetic opens, zero model or renderer network.');app.exit(0);
 }).catch(e=>{console.error(e?.stack||'Fixture failed');app.exit(1);});
}
