'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('real chat runs survive navigation, persist origin/attachment metadata, reject stale replies across reload and account switch',{skip:process.platform!=='win32'},()=>{
 const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-background-chat-'));const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
 finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-background-chat-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  const root=path.resolve(__dirname,'..'),win=new BrowserWindow({show:false,width:1000,height:760,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  let external=0,stops=0,account={authenticated:true,phase:'authenticated',email:'first@example.invalid',user:{accountId:'fixture-first'},privateStorageRevision:1,baseUrl:'https://fixture.invalid',baseUrl:'https://fixture.invalid'};
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true},requests=[],approvals=[],stopTargets=[];
  for(const[ch,fn] of Object.entries({
   'auth:session-status':()=>account,'owner:revision':()=>null,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),
   'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),
   'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]}), 'chat:generate-title':()=>({title:'Fixture'}),
   'approval:resolve':p=>{approvals.push(p);return{ok:true}},
  }))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  ipcMain.on('chat:start',(_e,req)=>requests.push(protectedGui.accept(_e,req)));ipcMain.on('chat:stop',(_e,target)=>{stops++;stopTargets.push(target);protectedGui.stop(target);});
  const run=s=>win.webContents.executeJavaScript(s),wait=async s=>{const end=Date.now()+7000;while(!await run(s)){assert.ok(Date.now()<end,s);await delay(15);}};
  const request=async n=>{const end=Date.now()+7000;while(requests.length<n){assert.ok(Date.now()<end);await delay(15);}return requests[n-1];};
  const send=(id,ch,value)=>protectedGui.send(id,ch,value);
  const ready="historyReady&&privateHistoryReadable&&acctSession?.authenticated&&document.getElementById('aiMagic-chat-input').checkVisibility()";
  const say=async text=>run("document.getElementById('aiMagic-chat-input').value="+JSON.stringify(text)+";chatSend()");
  const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:win,getStatus:()=>account,useHost:req=>['Review my attachment','Background cancellation fixture','Second in-flight fixture'].includes(req.prompt)});
  await win.loadFile(path.join(root,'index.html'));await wait(ready);
  await run("(()=>{const dt=new DataTransfer();dt.items.add(new File(['private fixture bytes'],'private-fixture.txt',{type:'text/plain'}));const c=document.querySelector('.aimagic-composer');c.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()");
  await wait("document.querySelector('.flow-attachment-chip .flow-attachment-name')?.textContent==='private-fixture.txt'");
  await say('Review my attachment');const first=await request(1),origin=first.conversationId;
  assert.ok(origin&&first.attachments?.length===1);
  send(first.requestId,'chat:activity',{message:'Waiting for available AI capacity',admissionWait:true});
  await wait("chatActivityView?.head.textContent.includes('Waiting for available AI capacity')");
  assert.equal(await run("chatActivityView.model.steps.length"),0);
  assert.equal(await run("document.getElementById('aiMagic-chat-stop-btn').checkVisibility()"),true);
  send(first.requestId,'chat:activity',{message:null,admissionWait:true});
  await wait("!chatActivityView.head.textContent.includes('Waiting for available AI capacity')");
  send(first.requestId,'chat:chunk','FIRST PARTIAL');
  send(first.requestId,'chat:tool-activity',{id:'tool1',phase:'start',label:'Reading fixture'});
  await wait("chatStreamEl?.textContent.includes('FIRST PARTIAL')");
  await run("navigateToPage('tasks')");await wait("pageIsActive('tasks')");
  send(first.requestId,'chat:chunk',' WHILE TASKS OPEN');
  await run("openConversation("+JSON.stringify(origin)+")");await wait("pageIsActive('chat')&&chatStreamEl?.textContent.includes('WHILE TASKS OPEN')");
  assert.equal(stops,0);
  send(first.requestId,'chat:tool-activity',{id:'tool1',phase:'finish',label:'Reading fixture',status:'done',durationMs:1200});
  await wait("chatActivityView?.model?.steps[0]?.status==='done'");
  send('stale-id','chat:activity',{message:'Synthesizing retrieved sources'});await delay(40);
  assert.equal(await run("chatActivityView.head.textContent.includes('Synthesizing retrieved sources')"),false);
  await run("startNewChat()");await wait("chatStreaming&&document.getElementById('background-chat-banner').checkVisibility()");
  send(first.requestId,'chat:activity',{message:'Synthesizing retrieved sources'});
  await delay(1250);
  await say('Draft another chat');
  assert.equal(requests.length,1);assert.equal(stops,0);
  assert.equal(await run("document.getElementById('aiMagic-chat-send-btn').disabled"),true);
  send(first.requestId,'chat:chunk',' BACKGROUND');
  protectedGui.send(first.requestId,'approval:event',{type:'request',id:'review1',chatId:origin,callId:'c1',kind:'composio',title:'Review fixture',app:'gmail',account:'first@example.invalid',operation:'GMAIL_SEND_EMAIL',details:{risk:'write',fields:[]}});
  await delay(750);
  assert.equal(await run("document.querySelector('#aiMagic-chat-messages .aiMagic-approval-card')===null"),true);
  const stored=JSON.stringify(protectedGui.read(origin));const partial=protectedGui.readPartial(protectedGui.activeRuns.get(first.requestId));assert.ok(partial?.text.includes('FIRST PARTIAL')&&partial.text.includes('BACKGROUND')&&stored.includes('"attachmentCount":1'));assert.ok(!(await run('JSON.stringify(localStorage)')).includes('FIRST PARTIAL'));
  // Sanitized metadata is persisted; raw bytes and base64 content are never stored.
  assert.ok(stored.includes('"name":"private-fixture.txt"')&&stored.includes('"persisted":false')&&!stored.includes('private fixture bytes')&&!stored.includes(Buffer.from('private fixture bytes').toString('base64')));
  await run("document.getElementById('background-chat-return').click()");await wait("activeConversationId==="+JSON.stringify(origin)+"&&!!document.querySelector('#aiMagic-chat-messages .aiMagic-approval-card')&&chatStreamEl.textContent.includes('BACKGROUND')");
  assert.equal(await run("chatActivityView.head.textContent.includes('Synthesizing retrieved sources')"),true);
  assert.equal(await run("chatActivityView.model.steps.length"),1);
  assert.ok(await run("chatActivityView.elapsedTimer!==undefined"));

  await run("startNewChat()");await say('Preserve my draft');
  send(first.requestId,'chat:tool-activity',{id:'tool1',phase:'finish',label:'Reading fixture',status:'done',durationMs:1200});
  protectedGui.send(first.requestId,'approval:event',{type:'resolved',id:'review1',decision:'declined'});
  send(first.requestId,'chat:done','FIRST FINISHED');
  await wait("!chatStreaming&&document.getElementById('aiMagic-chat-input').value==='Preserve my draft'");
  assert.equal(await run("document.getElementById('aiMagic-chat-messages').textContent.includes('FIRST FINISHED')"),false);
  assert.equal(await run("document.getElementById('aiMagic-chat-send-btn').disabled"),false);
  await run("openConversation("+JSON.stringify(origin)+")");
  await wait("document.getElementById('aiMagic-chat-messages').textContent.includes('FIRST FINISHED')");
  assert.equal(await run("document.querySelector('.flow-attachment-sent').textContent"),'1 file attached');
  assert.equal(await run("chatHistory[0].run.state"),'completed');
  assert.equal(await run("document.querySelectorAll('.wl-step').length"),1);
  assert.equal(await run("document.querySelector('.wl-head').textContent.includes('Synthesizing retrieved sources')"),false);
  await run("startNewChat()");await say('Background cancellation fixture');const cancelled=await request(2);
  send(cancelled.requestId,'chat:chunk','STOP PARTIAL');await wait("chatStreamEl?.textContent.includes('STOP PARTIAL')");
  await run("startNewChat()");await say('Keep this other draft');
  await run("document.getElementById('background-chat-stop').click()");await delay(25);assert.equal(stops,1);assert.deepEqual(stopTargets.at(-1),{ownerRevision:protectedGui.owner.revision(),chatId:cancelled.conversationId,runId:cancelled.historyRunId,requestId:cancelled.requestId,assistantMessageId:cancelled.historyAssistantMessageId,userMessageId:cancelled.historyUserMessageId});
  await wait("!chatStreaming&&document.getElementById('aiMagic-chat-input').value==='Keep this other draft'");
  await run("openConversation("+JSON.stringify(cancelled.conversationId)+")");
  await wait("document.getElementById('aiMagic-chat-messages').textContent.includes('STOP PARTIAL')&&document.getElementById('aiMagic-chat-messages').textContent.includes('outcome unconfirmed')");
  assert.equal(await run("chatHistory[0].run.state"),'unknown','an admitted request without cancellation receipt must not claim stopped');assert.ok(protectedGui.read(cancelled.conversationId).messages.at(-1).text.includes('STOP PARTIAL'));
  await run("startNewChat()");await say('Second in-flight fixture');const second=await request(3);
  send(first.requestId,'chat:chunk','STALE FIRST');send(second.requestId,'chat:chunk','SECOND PARTIAL');
  await wait("chatStreamEl?.textContent.includes('SECOND PARTIAL')");assert.equal(await run("chatStreamEl.textContent.includes('STALE FIRST')"),false);
  await delay(850);
  win.reload();await wait(ready);await wait("!!conversations.find(c=>c.id==="+JSON.stringify(second.conversationId)+")");
  await run("openConversation("+JSON.stringify(second.conversationId)+")");await wait("document.getElementById('aiMagic-chat-messages').textContent.includes('outcome unconfirmed')");
  assert.equal(await run("chatHistory[0].run.state"),'running');assert.ok(await run("chatHistory[0].run.partialPreview.includes('SECOND PARTIAL')"));
  assert.ok(stops>=1);assert.equal(requests.length,3);
  await run("startNewChat()");await say('Third private fixture');const third=await request(4);assert.notEqual(third.requestId,first.requestId);assert.notEqual(third.requestId,second.requestId);
  send(second.requestId,'chat:chunk','STALE SECOND');send(third.requestId,'chat:chunk','THIRD PARTIAL');await wait("chatStreamEl?.textContent.includes('THIRD PARTIAL')");assert.equal(await run("chatStreamEl.textContent.includes('STALE SECOND')"),false);
  account={...account,email:'second@example.invalid',user:{accountId:'fixture-second'},privateStorageRevision:(account.privateStorageRevision??0)+1};win.webContents.send('auth:session-changed',protectedGui.status());await wait("acctSession?.email==='second@example.invalid'&&!chatStreaming");
  send(third.requestId,'chat:done','LEAK PRIVATE');await delay(50);
  assert.equal(await run("conversations.some(c=>c.id==="+JSON.stringify(origin)+")"),false);assert.equal(await run("document.getElementById('aiMagic-chat-messages').textContent.includes('LEAK PRIVATE')"),false);
  // Unowned legacy device history may mix accounts. Never assign it,
  // even after a generic confirmation or interrupted old recovery claim.
  const legacy={id:'legacy-fixture',title:'Old local conversation',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[{role:'user',text:'Legacy unassigned contents'}]};
  await run("localStorage.setItem(CONVERSATIONS_KEY,"+JSON.stringify(JSON.stringify([legacy]))+");localStorage.setItem(HISTORY_KEY,'legacy-unowned-fixture')");
  win.reload();await wait(ready);
  assert.equal(await run("conversations.some(c=>c.id==='legacy-fixture')"),false);
  assert.equal(await run("localStorage.getItem(CONVERSATIONS_KEY)"),JSON.stringify([legacy]));
  await run("navigateToPage('chat-history');window.confirmFlowAction=async()=>true;recoverUnassignedHistory()");
  assert.equal(await run("document.getElementById('chat-history-recover').hidden"),true);
  assert.equal(await run("conversations.some(c=>c.id==='legacy-fixture')"),false);
  account={...account,email:'first@example.invalid',user:{accountId:'fixture-first'},privateStorageRevision:(account.privateStorageRevision??0)+1};win.webContents.send('auth:session-changed',protectedGui.status());
  await wait("acctSession?.email==='first@example.invalid'&&conversations.some(c=>c.id==="+JSON.stringify(origin)+")");
  await run("localStorage.setItem(LEGACY_RECOVERY_KEY,historyOwner);recoverUnassignedHistory()");
  assert.equal(await run("conversations.some(c=>c.id==='legacy-fixture')"),false);
  assert.equal(await run("localStorage.getItem(CONVERSATIONS_KEY)"),JSON.stringify([legacy]));
  assert.equal(await run("localStorage.getItem(HISTORY_KEY)"),'legacy-unowned-fixture');
  account={...account,email:'second@example.invalid',user:{accountId:'fixture-second'},privateStorageRevision:(account.privateStorageRevision??0)+1};win.webContents.send('auth:session-changed',protectedGui.status());await wait("acctSession?.email==='second@example.invalid'");
  assert.equal(await run("conversations.some(c=>c.id==='legacy-fixture')"),false);
  // An unrelated new account with the same email may NOT open the old
  // email-derived owner partition or the previous stable account partition.
  const prior={...account},oldEmailKey=await run("CONVERSATIONS_KEY+':'+encodeURIComponent('voice:'+acctSession.baseUrl+'|'+acctSession.email)");
  await run("localStorage.setItem("+JSON.stringify(oldEmailKey)+","+JSON.stringify(JSON.stringify([{...legacy,chatOwner:'voice:'+account.baseUrl+'|'+account.email}]))+")");
  const priorKey=await run('ownerHistoryKey(historyOwner)');
  account={...prior,user:{accountId:'fixture-reissued-same-email'},privateStorageRevision:prior.privateStorageRevision+1};
  win.webContents.send('auth:session-changed',protectedGui.status());await wait("acctSession.user.accountId==='fixture-reissued-same-email'");
  assert.notEqual(await run('ownerHistoryKey(historyOwner)'),priorKey);
  assert.equal(await run("conversations.some(c=>c.id==='legacy-fixture')"),false);
  assert.ok(await run("localStorage.getItem("+JSON.stringify(oldEmailKey)+").includes('Legacy unassigned contents')"));
  // A legacy backend reply with no authoritative id leaves private Chat locked.
  account={...account,user:{email:account.email},privateStorageRevision:null};
  win.webContents.send('auth:session-changed',protectedGui.status());await wait("!historyOwner&&acctSession.authenticated");
  const beforeLocked=requests.length;await say('Private request must not start without proof');await delay(50);assert.equal(requests.length,beforeLocked);
  account={...prior,privateStorageRevision:prior.privateStorageRevision+3};
  win.webContents.send('auth:session-changed',protectedGui.status());await wait("!!historyOwner&&acctSession.user.accountId==="+JSON.stringify(prior.user.accountId));
  // A manual visual repair appends its own turn. The earlier failed card
  // must leave transient Regenerating state on completed, failed or stopped.
  for(const terminal of ['completed','failed','stopped']){
   await run("startNewChat()");const sendIndex=requests.length+1;await say('Draw a generic SVG diagram');const failed=await request(sendIndex);
   send(failed.requestId,'chat:done','```flow-svg\n{"type":"diagram"}\n```');
   await wait("!chatStreaming&&!!document.querySelector('.flow-visual-regenerate')");
   const retryIndex=requests.length+1;await run("document.querySelector('.flow-visual-regenerate').click()");
   const retry=await request(retryIndex);assert.ok(retry.visualRepair);
   await wait("!!document.querySelector('.aiMagic-vector-fallback[data-regeneration-pending]')");
   if(terminal==='completed')send(retry.requestId,'chat:done','The visual could not be safely rebuilt.');
   else if(terminal==='failed')send(retry.requestId,'chat:error',{message:'Recovery provider unavailable',retrySafe:false});
   else{await run("document.getElementById('aiMagic-chat-stop-btn').click()");send(retry.requestId,'chat:done',null);}
   await wait("!chatStreaming&&!document.querySelector('.aiMagic-vector-fallback[data-regeneration-pending]')");
   const visual=await run("document.querySelector('.aiMagic-vector-fallback [role=status]').textContent");
   assert.doesNotMatch(visual,/Regenerating visual/);
   assert.match(visual,/Regeneration attempt finished|Regeneration ended without a confirmed replacement/);
   const retryTitle=await run("document.querySelector('.flow-visual-regenerate').title");
   assert.match(retryTitle,/single.*attempt/i);
  }
  // Per-conversation unsent composer draft + attachment metadata chips survive switching chats.
  const idxA=requests.length+1;await run("startNewChat()");await say('Chat A base');const ca=await request(idxA);send(ca.requestId,'chat:done','Done A');await wait("!chatStreaming");
  const idxB=requests.length+1;await run("startNewChat()");await say('Chat B base');const cb=await request(idxB);send(cb.requestId,'chat:done','Done B');await wait("!chatStreaming");
  await run("openConversation("+JSON.stringify(ca.conversationId)+")");
  await run("(()=>{document.getElementById('aiMagic-chat-input').value='Unsent draft for A';const dt=new DataTransfer();dt.items.add(new File(['unsent bytes'],'draft-note.txt',{type:'text/plain'}));document.querySelector('.aimagic-composer').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()");
  await wait("document.querySelector('.flow-attachment-chip .flow-attachment-name')?.textContent==='draft-note.txt'");
  await run("openConversation("+JSON.stringify(cb.conversationId)+")");
  assert.equal(await run("document.getElementById('aiMagic-chat-input').value"),'');
  await run("openConversation("+JSON.stringify(ca.conversationId)+")");
  await wait("document.getElementById('aiMagic-chat-input').value==='Unsent draft for A'");
  assert.equal(await run("document.querySelector('.flow-attachment-chip.flow-attachment-restored .flow-attachment-name')?.textContent"),'draft-note.txt');
  assert.equal(await run("document.querySelector('.flow-attachment-chip.flow-attachment-restored')?.dataset.persisted"),'false');
  // Deleting an active run abandons it immediately, before its main-process
  // cancellation terminal arrives. Stale chunks and artifact receipts must
  // never be forwarded to the next chat's single renderer buffer.
  await run("startNewChat()");let old=await (async()=>{const n=requests.length+1;await say('Retire deleted run');return request(n)})();
  send(old.requestId,'chat:chunk','OLD PARTIAL');await wait("chatStreamEl?.textContent.includes('OLD PARTIAL')");
  await run("window.confirmFlowAction=async()=>true;deleteConversation("+JSON.stringify(old.conversationId)+")");
  await wait("!chatStreaming&&!conversations.some(c=>c.id==="+JSON.stringify(old.conversationId)+")");
  await delay(25);assert.equal(stopTargets.at(-1).requestId,old.requestId);
  const nextIdx=requests.length+1;await say('New run after deletion');const current=await request(nextIdx);
  send(old.requestId,'chat:chunk','STALE DELETE PRIVATE');
  send(old.requestId,'chat:tool-activity',{id:'old-tool',phase:'start',label:'STALE TOOL'});
  send(old.requestId,'chat:metrics',{tokensPerSecond:9999});
  send(old.requestId,'chat:sources',[{title:'STALE SOURCE',url:'https://fixture.invalid/stale'}]);
  send(old.requestId,'chat:file',{id:'stale-file',name:'STALE FILE',format:'pdf'});
  win.webContents.send('approval:event',{type:'request',requestId:old.requestId,id:'stale-ap',chatId:old.conversationId,kind:'composio',operation:'GMAIL_SEND_EMAIL'});
  send(old.requestId,'chat:error','STALE ERROR');send(old.requestId,'chat:done','STALE DONE');
  send(current.requestId,'chat:chunk','NEW CURRENT');await wait("chatStreamEl?.textContent.includes('NEW CURRENT')");
  assert.equal(await run("chatStreaming&&chatStreamBuffer==='NEW CURRENT'&&generatedFiles.length===0&&chatStreamSources.length===0&&!approvalCards.has('stale-ap')"),true);
  assert.doesNotMatch(await run("document.getElementById('aiMagic-chat-messages').textContent"),/STALE DELETE|STALE TOOL|STALE SOURCE|STALE FILE|STALE ERROR|STALE DONE/);
  send(current.requestId,'chat:done','NEW COMPLETED');await wait("!chatStreaming&&document.getElementById('aiMagic-chat-messages').textContent.includes('NEW COMPLETED')");
  // Repeat the sequence across a real account change before the old terminal.
  await run("startNewChat()");const oldAccIdx=requests.length+1;await say('Old account running');old=await request(oldAccIdx);
  send(old.requestId,'chat:chunk','OLD ACCOUNT PARTIAL');await wait("chatStreamEl?.textContent.includes('OLD ACCOUNT PARTIAL')");
  const stopCountBeforeOwnerSwitch=stops,retiredLease=protectedGui.activeRuns.get(old.requestId).lease;account={...account,email:'first@example.invalid',user:{accountId:'fixture-first'},privateStorageRevision:(account.privateStorageRevision??0)+1};win.webContents.send('auth:session-changed',protectedGui.status());await wait("acctSession?.email==='first@example.invalid'&&!chatStreaming");
  await delay(25);assert.equal(stops,stopCountBeforeOwnerSwitch,'stale renderer Stop must not cross owner revision');assert.equal(retiredLease.signal.aborted,true);
  const newAccIdx=requests.length+1;await say('Current account run');const nextAcc=await request(newAccIdx);
  send(old.requestId,'chat:chunk','STALE ACCOUNT PRIVATE');send(old.requestId,'chat:file',{id:'other-owner',name:'STALE OWNER FILE',format:'pdf'});send(old.requestId,'chat:done','STALE OWNER DONE');
  send(nextAcc.requestId,'chat:chunk','CURRENT ACCOUNT');await wait("chatStreaming&&chatStreamBuffer==='CURRENT ACCOUNT'");
  assert.equal(await run("generatedFiles.length===0"),true);send(nextAcc.requestId,'chat:done','CURRENT ACCOUNT DONE');await wait("!chatStreaming");
  assert.doesNotMatch(await run("document.getElementById('aiMagic-chat-messages').textContent"),/STALE ACCOUNT PRIVATE|STALE OWNER/);
  assert.equal(external,0);console.log('Real navigation, busy draft, review isolation, original completion, scoped file count, restart interruption and cross-account stale event checks passed.');
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
