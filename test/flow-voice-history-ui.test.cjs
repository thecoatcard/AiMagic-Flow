'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('voice history real renderer: committed turns, reload, account boundaries, delete and stale events',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-voice-history-fixture-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{
   const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});
   if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);
  }finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-voice-history-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
  const root=path.resolve(__dirname,'..'),w=new BrowserWindow({show:false,width:900,height:700,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,backgroundThrottling:false}});
  const user=(email)=>({authenticated:true,phase:'authenticated',email,user:{accountId:'fixture-'+email.split('@')[0]},privateStorageRevision:1,baseUrl:'https://gateway.example.invalid'});
  let account=user('first@example.invalid'),callId='',conversationId='',serial=0;
  const requestedIds=[],requestedHistory=[];let taskPreviewCalls=0,taskCreateCalls=0,taskVerifyCalls=0,verifiedPreview=null;
  const card={id:'a1b2c3d4-e5f6-47ab-88ab-0123456789ab',name:'voice-fixture.pdf',format:'pdf',bytes:1024,expiresAt:Date.now()+60000};
  const send=e=>protectedGui.sendVoice(e);
  const state=(s)=>send({type:'state',state:s,chatId:callId,conversationId,muted:false,busy:false});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  const handlers={
   'auth:session-status':()=>account,'owner:revision':()=>null,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
   'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
   'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,enabled:false,available:true}),
   'dictation:status':()=>({state:'hidden'}),'voice:start':(requested,history)=>{requestedIds.push(requested??null);requestedHistory.push(history??null);callId='voice-test-'+(++serial);const result=protectedGui.voiceStart(callId,requested);conversationId=result.conversationId;state('listening');return result},
   'tasks:verify-preview':p=>{taskVerifyCalls++;return p.ownerRevision===protectedGui.owner.revision()&&p.previewId===verifiedPreview?.id&&p.previewDigest===verifiedPreview?.digest?{ok:true,preview:verifiedPreview}:{ok:false};},'tasks:preview':()=>{taskPreviewCalls++;return {ok:false,error:'Unexpected duplicate request'};},'tasks:create':()=>{taskCreateCalls++;return {ok:false,error:'No approval supplied'};},
   'chat:file-info':id=>account.email==='first@example.invalid'&&id===card.id?card:null,
   'voice:end':()=>{state('idle');return{ok:true}},'voice:mute':()=>({ok:true}),
  };
  for(const [ch,fn] of Object.entries(handlers))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const run=code=>w.webContents.executeJavaScript(code);
  const wait=async code=>{const until=Date.now()+6000;while(!await run(code)){assert.ok(Date.now()<until,code);await delay(30)}};
  const caption=(role,id,text,type='transcript')=>send({type,chatId:callId,role,id,text,final:true});
  const commit=(role,id,text)=>caption(role,id,text,'transcript-committed');
  const getScoped=()=>protectedGui.owner.capture()?protectedGui.list():[];
  const changeAccount=async next=>{account=next;w.webContents.send('auth:session-changed',protectedGui.status());await wait(next.authenticated?'acctSession?.email==='+JSON.stringify(next.email):"!acctSession?.authenticated");};
  const start=async()=>{const next='voice-test-'+(serial+1);await run("document.getElementById('aiMagic-live-voice-btn').click()");await wait("voiceBinding?.chatId==="+JSON.stringify(next));};
  const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:w,getStatus:()=>account});
  await w.loadFile(path.join(root,'index.html'));
  await wait("acctSession?.authenticated===true&&historyReady&&privateHistoryReadable&&document.getElementById('aiMagic-live-voice-btn').checkVisibility()");
  await run("localStorage.setItem(CONVERSATIONS_KEY,JSON.stringify([{id:'legacy-unowned',title:'Legacy typed history',messages:[{role:'user',text:'Legacy typed history'}]}]));chatHistory=[{role:'user',text:'Legacy typed history'}];");
  const oldId=await run('activeConversationId');
  await start();
  assert.notEqual(await run('activeConversationId'),oldId);assert.equal(requestedIds[0],null);assert.equal(await run('activeConversationId'),conversationId);
  caption('input','1','interim fragment');caption('input','1','final display');
  send({type:'notice',chatId:callId,message:'Working on request'});
  await delay(60);assert.deepEqual(await getScoped(),[]);
  commit('input','1','First private request');commit('input','1','First private request');
  caption('output','2','incomplete response');
  send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'skill-gmail',kind:'skill',phase:'finish',status:'done',label:'Skill selected: Gmail Workflow'});
  send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'read',phase:'start',label:'Verified Gmail action'});
  send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'read',phase:'finish',label:'Verified Gmail action',status:'done',durationMs:2400});
  send({type:'transcript-committed',chatId:callId,turnId:'1:1',role:'output',id:'2',text:'First private response'});
  send({type:'tool-turn-complete',chatId:callId,turnId:'1:1'});
  send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'stale',phase:'finish',label:'Stale tool',status:'done'});

  commit('input','3','Second private request');commit('output','4','Second private response');
  send({type:'transcript-committed',chatId:'stale-other-run',role:'output',id:'9',text:'stale other data'});
  await wait("conversations.find(c=>c.voiceOwner)?.messages.length===4");
  const scoped=await getScoped();assert.equal(scoped.length,1);assert.equal(scoped[0].messages[1].activity.steps.length,2);assert.equal(scoped[0].messages[1].activity.steps[1].ms,2400);assert.equal(scoped[0].messages[1].activity.steps[0].ms,null);assert.equal(scoped[0].messages[3].activity,undefined);
  assert.deepEqual(scoped[0].messages.map(m=>[m.role,m.text]),[['user','First private request'],['model','First private response'],['user','Second private request'],['model','Second private response']]);
  const ownerKey=await run('ownerHistoryKey(historyOwner)');const voiceId=scoped[0].id;
  assert.ok(!(await run("localStorage.getItem(CONVERSATIONS_KEY)||''")).includes('private'));
  assert.ok(!(await run("localStorage.getItem(HISTORY_KEY)||''")).includes('private'));
  await run("document.getElementById('voice-end').click()");await wait("liveVoiceState==='idle'");
  commit('output','5','late after end');await delay(30);assert.equal((await getScoped())[0].messages.length,4);
  await run('openConversation('+JSON.stringify(voiceId)+')');
  assert.ok((await run("document.getElementById('aiMagic-chat-messages').textContent")).includes('Second private response'));
  await w.loadFile(path.join(root,'index.html'));
  await wait("acctSession?.authenticated===true&&conversations.some(c=>c.id==="+JSON.stringify(voiceId)+")");
  assert.ok((await getScoped())[0].messages.some(m=>m.text==='First private response'));
  await run('openConversation('+JSON.stringify(voiceId)+')');await wait("document.querySelector('.wl-step[data-kind=skill]')!==null");assert.equal(await run("document.querySelectorAll('.wl-step').length"),2);assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-expanded')"),'true');assert.match(await run("document.querySelector('.wl-step[data-kind=skill]').textContent"),/Gmail Workflow/);assert.equal(await run("document.querySelectorAll('.wl-step[data-status=done] .wl-step-time')[1].textContent"),'2s');
  await changeAccount({authenticated:false,phase:'signed_out',email:''});
  assert.equal(await run('conversations.some(c=>!!c.voiceOwner)'),false);
  assert.ok(!(await run("document.body.textContent")).includes('First private request'));
  await changeAccount(user('second@example.invalid'));
  assert.equal(await run('conversations.some(c=>!!c.voiceOwner)'),false);
  assert.equal(await run("conversations.some(c=>c.title==='Legacy typed history')"),false);
  assert.ok(await run("localStorage.getItem(CONVERSATIONS_KEY).includes('Legacy typed history')"));
  assert.equal(await run("document.getElementById('chat-history-recover').hidden"),true);
  send({type:'state',state:'listening',chatId:'late-old-start',muted:false,busy:false});
  send({type:'transcript-committed',chatId:'late-old-start',role:'input',id:'1',text:'stale old account'});
  await delay(60);assert.equal(await run('liveVoiceState'), 'idle');assert.deepEqual(await getScoped(),[]);
  await start();commit('input','1','Other account request');
  await wait("conversations.some(c=>c.title==='Other account request')");
  const secondId=await run('voiceBinding.conversationId');
  const secondKey=await run('ownerHistoryKey(historyOwner)');
  assert.notEqual(secondKey,ownerKey);
  assert.equal(protectedGui.read(voiceId),null,'second owner cannot open first history');
  await run("window.confirmFlowAction=async()=>true;deleteConversation("+JSON.stringify(secondId)+")");
  await wait("!conversations.some(c=>c.id==="+JSON.stringify(secondId)+")");
  commit('output','2','do not resurrect deleted chat');await delay(60);assert.deepEqual(await getScoped(),[]);
  await changeAccount(user('first@example.invalid'));
  assert.ok(await run("conversations.some(c=>c.id==="+JSON.stringify(voiceId)+")"));
  await run('openConversation('+JSON.stringify(voiceId)+')');
  await start();
  assert.equal(await run('voiceBinding.conversationId'),voiceId,'resume an owned conversation, not a second copy');assert.equal(requestedIds.at(-1),voiceId);
  commit('input','1','Third private request');await wait("conversations.find(c=>c.id==="+JSON.stringify(voiceId)+").messages.length===5");
  const documentEvent={type:'document-ready',chatId:callId,id:'document-2',card,text:'Downloadable PDF is ready.'};
  send(documentEvent);send(documentEvent);
  await wait("conversations.find(c=>c.id==="+JSON.stringify(voiceId)+").messages.length===6");
  await delay(40);assert.equal(await run("document.querySelectorAll('.generated-file').length"),1);
  assert.deepEqual((await getScoped())[0].messages.at(-1).fileIds,[card.id]);
  await changeAccount(user('second@example.invalid'));
  commit('output','2','stale across account switch');await delay(60);
  assert.equal(protectedGui.read(voiceId),null,'other owner cannot open private transcript');
  assert.deepEqual(await getScoped(),[]);assert.ok(!(await run('document.body.textContent')).includes(card.name));
  await start();commit('input','1','Second account retained');
  await wait("conversations.some(c=>c.title==='Second account retained')");
  await run("document.getElementById('voice-end').click()");await wait("liveVoiceState==='idle'");
  await changeAccount(user('first@example.invalid'));
  assert.equal(protectedGui.read(voiceId).messages.length,6);assert.deepEqual(protectedGui.read(voiceId).messages.at(-1).fileIds,[card.id]);await run('openConversation('+JSON.stringify(voiceId)+')');await wait("document.querySelector('.generated-file strong')?.textContent==="+JSON.stringify(card.name));assert.equal(await run("document.querySelectorAll('.generated-file').length"),1);
  // A typed conversation must remain the same scoped conversation when
  // today's Live session starts. Shared workflow events render exactly like
  // typed activity/files and persist independently of the native captions.
  const typedId=require('node:crypto').randomUUID();
  protectedGui.seed({id:typedId,title:'Typed Java',messages:[{role:'user',text:'Typed prior request'},{role:'model',text:'Typed prior answer'}]});await w.loadFile(path.join(root,'index.html'));await wait('privateHistoryReadable&&conversations.some(c=>c.id==='+JSON.stringify(typedId)+')');await run('openConversation('+JSON.stringify(typedId)+')');await wait('chatHistory.length===2');
  await start();
  assert.equal(await run('activeConversationId'),typedId);assert.equal(requestedIds.at(-1),typedId);
  assert.equal(requestedHistory.at(-1),null,'renderer must not relay prior raw history');
  const prompt='Create a detailed Java Streams PDF';
  caption('input','10',prompt);send({type:'transcript-committed',chatId:callId,role:'input',id:'10',turnId:'1:10',text:prompt});
  const workflowId=require('node:crypto').randomUUID();
  send({type:'workflow-start',chatId:callId,id:workflowId,entryId:'10',turnId:'1:10',text:prompt});
  await wait("pendingChat?.voiceWorkflow==="+JSON.stringify(workflowId));
  const wf=(channel,value,id=workflowId)=>send({type:'workflow-event',chatId:callId,id,channel,value});
  wf('chat:tool-activity',{id:'skill-pdf',label:'Skill selected: PDF',kind:'skill',phase:'finish',status:'done'});
  wf('chat:tool-activity',{id:'build-pdf',label:'Create PDF file',phase:'start'});
  wf('chat:tool-activity',{id:'build-pdf',label:'Create PDF file',phase:'finish',status:'done',durationMs:1200});
  wf('chat:chunk','Created PDF.');
  wf('chat:file',card,'stale-workflow');
  wf('chat:file',card);
  const exact=await run('pendingChat.voiceIdentity');
  assert.equal(exact.runId,protectedGui.read(typedId).messages.at(-1).run.id);
  assert.equal(exact.assistantMessageId,protectedGui.read(typedId).messages.at(-1).run.assistantMessageId);
  await run("document.getElementById('voice-end').click()");await wait("liveVoiceState==='idle'");
  wf('chat:done','Created PDF.');
  await wait("chatStreaming===false&&conversations.find(c=>c.id==="+JSON.stringify(typedId)+")?.messages.length===4");
  const saved=(await getScoped()).find(c=>c.id===typedId);
  assert.deepEqual(saved.messages.map(m=>m.text),['Typed prior request','Typed prior answer',prompt,'Created PDF.']);
  assert.deepEqual(saved.messages.at(-1).fileIds,[card.id]);assert.equal(saved.messages.at(-1).activity.steps.length,2);assert.equal(saved.messages.at(-1).id,exact.assistantMessageId);
  assert.equal(await run("document.querySelectorAll('.generated-file').length"),1);
  await run("document.getElementById('voice-end').click()");await wait("liveVoiceState==='idle'");
  await run('openConversation('+JSON.stringify(typedId)+')');
  await wait("document.querySelector('.generated-file strong')?.textContent==="+JSON.stringify(card.name));
  assert.equal(await run("document.querySelectorAll('.generated-file').length"),1);
  // A verified spoken schedule reaches the actual Tasks view from the main
  // terminal receipt; streamed/forged preview alone cannot open or create it.
  await run('startNewChat()');await start();
  const schedulePrompt='Check my job application emails every day at 8 PM',scheduleRequest=require('node:crypto').randomUUID(),scheduleChat=conversationId;
  send({type:'transcript-committed',chatId:callId,role:'input',id:'11',turnId:'1:11',text:schedulePrompt});
  send({type:'workflow-start',chatId:callId,id:scheduleRequest,entryId:'11',turnId:'1:11',text:schedulePrompt});
  await wait("pendingChat?.voiceWorkflow==="+JSON.stringify(scheduleRequest));
  const preview={id:'voice-preview-fixture',digest:'b'.repeat(64),policyVersion:1,expiresAt:new Date(Date.now()+300000).toISOString(),title:'Job check',instruction:schedulePrompt,timezone:'Asia/Kolkata',schedule:{kind:'daily',time:'20:00'},scope:{kind:'cloud_read',app:'gmail',operation:'check_job_application_emails',query:'newer_than:1d {subject:application subject:interview subject:assessment subject:recruiter}',limit:25},nextRunAt:new Date(Date.now()+3600000).toISOString(),warnings:[]};
  verifiedPreview=preview;send({type:'workflow-event',chatId:callId,id:scheduleRequest,channel:'chat:task-preview',value:preview});
  await delay(40);assert.equal(await run("pageIsActive('tasks')"),false);assert.equal(taskPreviewCalls,0);assert.equal(taskCreateCalls,0);
  send({type:'workflow-event',chatId:callId,id:scheduleRequest,channel:'chat:done',value:'Review schedule. Nothing was scheduled.'});
  await wait("!chatStreaming&&!!document.querySelector('.flow-schedule-review')");
  assert.equal(await run("pageIsActive('chat')"),true);assert.equal(taskVerifyCalls,0);
  await run("document.querySelector('.flow-schedule-review').click()");
  await wait("pageIsActive('tasks')&&document.getElementById('tasks-preview').checkVisibility()");assert.equal(taskVerifyCalls,1);
  assert.equal(taskPreviewCalls,0);assert.equal(taskCreateCalls,0);assert.equal(await run('liveVoiceState'),'listening');
  assert.deepEqual(protectedGui.read(scheduleChat).messages.at(-1).schedulePreview,preview);
  await run("navigateToPage('chat')");await run("document.getElementById('voice-end').click()");await wait("liveVoiceState==='idle'");
  await run("window.confirmFlowAction=async()=>true;document.getElementById('chat-history-clear').click()");
  try{await wait("conversations.length===0");}catch(e){console.error('clear state',await run("JSON.stringify({status:document.getElementById('chat-history-status').textContent,rows:conversations.map(c=>({id:c.id,revision:c.revision,writer:historyWriters.get(c.id)?.revision}))})"),protectedGui.list().map(c=>({id:c.id,revision:c.revision})));throw e;}
  assert.deepEqual(protectedGui.list(),[]);await changeAccount(user('second@example.invalid'));assert.equal(protectedGui.list()[0].title,'Second account retained');
  w.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
