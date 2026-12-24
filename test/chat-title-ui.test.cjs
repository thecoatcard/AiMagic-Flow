const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){require('node:test')('real Electron AI conversation title lifecycle is asynchronous, scoped and persistent',{skip:process.platform!=='win32'},()=>{const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-title-fixture-'));const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);}finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-title-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}})}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
 session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,reply)=>reply({cancel:true}));
 const root=path.resolve(__dirname,'..'),w=new BrowserWindow({show:false,width:900,height:700,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,backgroundThrottling:false}});
 const user=email=>({authenticated:true,phase:'authenticated',email,user:{accountId:'fixture-'+email.split('@')[0]},privateStorageRevision:1,baseUrl:'https://gateway.example.invalid'});let account=user('first@example.invalid'),serial=0,callId='';const requests=[],titles=[];
 const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
 const sendVoice=e=>protectedGui.sendVoice({chatId:callId,...e});
 const handlers={'auth:session-status':()=>account,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,enabled:false,available:true}),'dictation:status':()=>({state:'hidden'}),'chat:generate-title':prompt=>new Promise(resolve=>titles.push({prompt,resolve})), 'voice:start':(requested,_history,revision)=>{callId='voice-title-'+(++serial);const result=protectedGui.voiceStart(callId,requested,revision);sendVoice({type:'state',state:'listening',muted:false,busy:false});return result;},'voice:end':()=>{sendVoice({type:'state',state:'idle',muted:false,busy:false});return {ok:true};}};
 for(const [ch,fn] of Object.entries(handlers))ipcMain.handle(ch,(_e,...args)=>fn(...args));ipcMain.on('chat:start',(_e,req)=>requests.push(protectedGui.accept(_e,req)));ipcMain.on('chat:stop',()=>{});
 const run=code=>w.webContents.executeJavaScript(code);const wait=async code=>{const until=Date.now()+5000;while(!await run(code)){assert.ok(Date.now()<until,code);await delay(20)}};const count=async(list,n)=>{const until=Date.now()+5000;while(list.length<n){assert.ok(Date.now()<until,'request '+n);await delay(20)}};
 const start=async(prompt,fresh=true)=>{const n=requests.length+1;await run((fresh?'startNewChat();':'')+"document.getElementById('aiMagic-chat-input').value="+JSON.stringify(prompt)+';chatSend()');await count(requests,n);return requests[n-1].requestId;};
 const send=(id,ch,value)=>protectedGui.send(id,ch,value);const finish=async(id,text='Answer containing PRIVATE_PROVIDER_DATA')=>{send(id,'chat:chunk',text);send(id,'chat:done',text);await wait('!chatStreaming')};
 const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:w,getStatus:()=>account});
  await w.loadFile(path.join(root,'index.html'));await wait("acctSession?.authenticated===true&&historyReady&&privateHistoryReadable&&document.getElementById('aiMagic-chat-input').checkVisibility()");
 const id=await start('As a frontend design expert, please create a responsive storefront for alice@example.com with a detailed shopping layout');const firstId=await run('activeConversationId');assert.equal(titles.length,0);assert.ok((await run("document.getElementById('flow-chat-title').textContent")).length<=56);
 send(id,'chat:chunk','Partial');await delay(30);assert.equal(titles.length,0);await finish(id);await count(titles,1);assert.equal(await run('chatStreaming'),false);assert.doesNotMatch(titles[0].prompt,/alice|PRIVATE_PROVIDER_DATA/);assert.ok(titles[0].prompt.length<=600);titles[0].resolve('Responsive Storefront Design');await wait("document.getElementById('flow-chat-title').textContent==='Responsive Storefront Design'");assert.ok(await run("document.querySelector('.sidebar-chat-open').textContent==='Responsive Storefront Design'"));assert.equal(await run("document.querySelectorAll('.wl-step').length"),0);
 const second=await start('Add another panel',false);await finish(second);await delay(80);assert.equal(titles.length,1);assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'Responsive Storefront Design');
 const rename=await start('Create Java study notes');await finish(rename);await count(titles,2);await run("conversations.find(c=>c.id===activeConversationId).title='My manual title';saveChatHistory()");titles[1].resolve('Java Notes');await delay(80);assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'My manual title');
 const deleted=await start('Plan a travel itinerary');await finish(deleted);await count(titles,3);const deletedId=await run('activeConversationId');await run('window.confirmFlowAction=async()=>true;deleteConversation('+JSON.stringify(deletedId)+')');await wait('!conversations.some(c=>c.id==='+JSON.stringify(deletedId)+')');titles[2].resolve('Travel Plan');await delay(80);assert.equal(await run('conversations.some(c=>c.id==='+JSON.stringify(deletedId)+')'),false);
 const stopped=await start('Long interrupted answer');send(stopped,'chat:chunk','Partial');await wait("chatStreamEl?.textContent.includes('Partial')");await run("document.getElementById('aiMagic-chat-stop-btn').click()");send(stopped,'chat:done',null);await wait('!chatStreaming');await delay(80);assert.equal(titles.length,3);
 const stale=await start('Explain private research project');await finish(stale);await count(titles,4);const staleId=await run('activeConversationId');account=user('second@example.invalid');w.webContents.send('auth:session-changed',protectedGui.status());await wait("acctSession?.email==='second@example.invalid'");titles[3].resolve('Stale Account Title');await delay(80);assert.equal(await run('conversations.find(c=>c.id==='+JSON.stringify(staleId)+')?.title==="Stale Account Title"'),false);
 await run('startNewChat();document.getElementById("aiMagic-live-voice-btn").click()');await wait('!!voiceBinding?.chatId');sendVoice({type:'transcript-committed',role:'input',id:'1',text:'Explain Java threads'});await delay(30);assert.equal(titles.length,4);sendVoice({type:'transcript-committed',role:'output',id:'2',text:'private spoken output'});await count(titles,5);assert.equal(titles[4].prompt,'Explain Java threads');titles[4].resolve('Java Threading Basics');await wait("document.getElementById('flow-chat-title').textContent==='Java Threading Basics'");await run("document.getElementById('voice-end').click()");await wait("liveVoiceState==='idle'");
 await w.loadFile(path.join(root,'index.html'));await wait("historyReady&&privateHistoryReadable&&acctSession?.email==='second@example.invalid'");assert.equal(await run('conversations.some(c=>c.id==='+JSON.stringify(firstId)+')'),false);account=user('first@example.invalid');w.webContents.send('auth:session-changed',protectedGui.status());await wait("acctSession?.email==='first@example.invalid'&&conversations.some(c=>c.id==="+JSON.stringify(firstId)+")");await run('openConversation('+JSON.stringify(firstId)+')');assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'Responsive Storefront Design');assert.equal(titles.length,5);
 const greeting=await start('Hello');await finish(greeting,'Hi there');await delay(60);assert.equal(titles.length,5);assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'New conversation');
 const topic=await start('Explain distributed systems with examples',false);assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'Distributed systems');await finish(topic);await count(titles,6);assert.equal(titles[5].prompt,'Explain distributed systems with examples');titles[5].resolve('Distributed Systems Concepts');await wait("document.getElementById('flow-chat-title').textContent==='Distributed Systems Concepts'");
 const failed=await start('Prepare a Java roadmap with detailed examples');await finish(failed);await count(titles,7);titles[6].resolve(null);await wait("conversations.find(c=>c.id===activeConversationId)?.titleState==='fallback'");assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'Java roadmap');assert.equal(await run("document.querySelector('.aiMagic-error')===null&&document.querySelectorAll('.wl-step').length===0"),true);
 // Exact reported QA shape: a checkpointed first attempt and an exact
 // retry must never leave the redaction marker or page count in the title.
 const guide='Create a downloadable 8-10 page PDF titled \u201cSoftware Testing Study Guide\u201d. Write substantive notes and include code.';
 const firstAttempt=await start(guide);const guideId=await run('activeConversationId');
 assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'Software Testing Study Guide');
 send(firstAttempt,'chat:artifact-recovery','resume');
 await finish(firstAttempt,'Could not finish part 2. Retry the exact request to resume one validated group.');
 await wait("document.querySelector('.flow-artifact-retry')");
 await run('startNewChat();openConversation('+JSON.stringify(guideId)+')');
 await wait("document.querySelector('.flow-artifact-retry')");
 await run("document.getElementById('aiMagic-chat-input').value='draft';document.querySelector('.flow-artifact-retry').click()");
 assert.equal(await run("document.getElementById('aiMagic-chat-input').value"),'draft');
 await run("document.getElementById('aiMagic-chat-input').value='';document.querySelector('.flow-artifact-retry').click()");
 assert.equal(await run("document.getElementById('aiMagic-chat-input').value"),guide);
 await delay(80);assert.equal(titles.length,7);
 const exactRetry=await start(guide,false);assert.equal(requests.at(-1).artifactResumeOnly,true);assert.equal(requests.at(-1).conversationId,guideId);assert.equal(requests.at(-1).prompt,guide);await finish(exactRetry,'Created completed merged PDF.');await delay(80);
 assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'Software Testing Study Guide');
 assert.equal(await run("conversations.find(c=>c.id===activeConversationId).titleState"),'fallback');
 assert.equal(titles.length,7); // No unnecessary background model call for an explicit title.
 // Simulate a Test7 persisted automatic fallback with the reported quote
 // marker, then exercise real account-scoped UI reload and local persistence.
 {const row=protectedGui.read(guideId);protectedGui.historyStore.commit(protectedGui.owner.capture(),{chatId:guideId,opId:require('node:crypto').randomUUID(),expectedRevision:row.revision,metadata:{title:'Downloadable 8-10 page PDF titled [quoted',titleState:row.titleState,createdAt:row.createdAt,updatedAt:row.updatedAt}});}
 await w.loadFile(path.join(root,'index.html'));await wait("historyReady&&privateHistoryReadable&&acctSession?.email==='first@example.invalid'&&conversations.some(c=>c.id==="+JSON.stringify(guideId)+")");
 await run('openConversation('+JSON.stringify(guideId)+')');
 assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'Software Testing Study Guide');
 assert.equal(await run("document.querySelector('.sidebar-chat-open[aria-current=page]').textContent"),'Software Testing Study Guide');
 assert.equal(protectedGui.read(guideId).title,'Software Testing Study Guide');
 assert.equal(titles.length,7);
 // A busy/cancelled-before-dispatch response schedules real bounded retries.
 // Generic null remains terminal and the original failure assertion stays intact.
 const deferred=await start('Prepare a concurrency study guide');await finish(deferred);await count(titles,8);
 const deferredId=await run('activeConversationId');titles[7].resolve({status:'deferred'});
 await wait("conversations.find(c=>c.id===activeConversationId)?.titleRetries===1");
 assert.equal(protectedGui.read(deferredId).titleRetries,1);
 await count(titles,9);titles[8].resolve({status:'deferred'});await wait("conversations.find(c=>c.id===activeConversationId)?.titleRetries===2");
 await count(titles,10);titles[9].resolve({status:'deferred'});await wait("conversations.find(c=>c.id===activeConversationId)?.titleState==='fallback'");
 await delay(1150);assert.equal(titles.length,10);
 await w.loadFile(path.join(root,'index.html'));await wait("historyReady&&privateHistoryReadable&&acctSession?.email==='first@example.invalid'&&conversations.some(c=>c.id==="+JSON.stringify(deferredId)+")");
 assert.equal(await run('conversations.find(c=>c.id==='+JSON.stringify(deferredId)+').titleRetries'),2);
 assert.equal(await run('conversations.find(c=>c.id==='+JSON.stringify(deferredId)+').titleState'),'fallback');assert.equal(titles.length,10);
 const recovered=await start('Explain Java concurrency');await finish(recovered);await count(titles,11);titles[10].resolve({status:'deferred'});await count(titles,12);titles[11].resolve('Java Concurrency Basics');await wait("document.getElementById('flow-chat-title').textContent==='Java Concurrency Basics'");
 w.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
