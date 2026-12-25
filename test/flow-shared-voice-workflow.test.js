'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {createLiveVoiceService}=require('../flow-voice-wiring');
const {createFlowGates}=require('../flow-gates');
const {createApprovals}=require('../flow-approvals');
const {scheduleIntent,scheduleText}=require('../flow-schedule-intent');
const turn=(session,text)=>{session.h.onTranscript({role:'input',text,final:true,finished:true});};
const tick=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};
function fixture(execute,{native=()=>true,getWorkflowTools,speak=async()=>null,ownerRevisionCurrent=()=>true,trustedHistory=[],failPersist=false,prepareFailure=false,loadHistoryFailure=false,onEvent=()=>{},verifyTerminal=(_p,_channel,value)=>value!=='Unconfirmed',refreshToken,connectHook}={}){
 const events=[],sessions=[],ipc=new Map(),runs=[],plays=[],rows=trustedHistory.slice();const preparedRecords=new WeakMap();let owner='fixture',generation=1,audioStarts=0,lease={epoch:generation},revision=0;
 const service=createLiveVoiceService({isOwnerRevisionCurrent:ownerRevisionCurrent,captureOwner:()=>lease,isOwnerCurrent:value=>value===lease&&!!owner,
   loadVoiceHistory:()=>loadHistoryFailure?null:rows.map(row=>({role:row.role})),
   persistHistoryEvent:(_lease,scope,e)=>{if(failPersist)throw Error('Fixture persistence failed');if(e.type!=='transcript-committed')return null;const row={id:'voice-'+createHash('sha256').update(JSON.stringify([scope.chatId,e.role,e.id])).digest('hex'),voiceCommit:scope.chatId+':'+e.role+':'+e.id,voiceTurn:scope.chatId+':'+e.turnId,role:e.role==='input'?'user':'model',text:e.text};rows.push(row);return {id:scope.conversationId,revision:++revision,row};},
   prepareWorkflow:({lease,conversationId,voiceChatId,turnId,finalizedEventId,text,historyReceipt})=>{if(prepareFailure)return null;const prepared=Object.freeze({identity:Object.freeze({ownerRevision:lease.epoch,conversationId,voiceChatId,turnId,finalizedEventId,userMessageId:historyReceipt.row.id,runId:randomUUID(),assistantMessageId:randomUUID(),requestId:randomUUID()}),binding:Object.freeze({text,history:rows.slice(0,-1).map(r=>({role:r.role,text:r.text}))}),ordinarySpeechSafe:rows.length===1});preparedRecords.set(prepared,{lease,used:false});return prepared;},
   verifyWorkflowTerminal:(prepared,channel,value)=>{if(!verifyTerminal(prepared,channel,value))return false;if(channel==='chat:done'&&typeof value==='string')rows.push({role:'model',text:value});return true;},
   runWorkflow:async ctx=>{runs.push(ctx);await execute(ctx);},shouldUseWorkflow:native,getWorkflowTools,
   workflowReviewCount:()=>0,speakWorkflow:speak,
   ipcMain:{handle:(name,fn)=>ipc.set(name,fn)},fromMainWindow:e=>e===true,
   getEngine:()=>({startLiveVoice:async()=>{audioStarts++;return {ok:true};},stopLiveVoice:async()=>{},playLiveVoice:b=>plays.push(b),interruptLiveVoice(){}}),
   gates:createFlowGates({initial:{liveVoice:true,apps:true}}),
   approvals:createApprovals({getAccount:()=>owner,send:()=>{}}),composioTools:{handle:async()=>{throw Error('Provider native tool must not execute');}},
   getAuth:()=>({gatewayUrl:'https://fixture.invalid',onUnauthorizedRefresh:refreshToken}),refreshToken,hasAuth:()=>!!owner,getAccount:()=>owner,getGeneration:()=>generation,
   createLiveSession:async h=>{
      const session={h,frames:[],reauths:[],fileAttachment:true,sendAudio(){},sendAudioEnd(){},ping(){},close(){this.closed=true;},reauth(token){this.reauths.push(token);},
      sendAttachment(id){queueMicrotask(()=>h.onAttachmentResult({id,status:'sent'}));},
      sendToolResult(id,name,response){this.frames.push({id,name,response});}};
      sessions.push(session);await connectHook?.(session);return session;
   },
   send:(_,event)=>{events.push(event);onEvent(event);},controlStart:async()=>({ok:true}),retryDelaysMs:[0],progressSpeech:async()=>null,
 });
 return {take(prepared){const entry=preparedRecords.get(prepared);if(!entry||entry.used||entry.lease!==lease)return null;entry.used=true;return prepared.binding;},service,events,sessions,runs,plays,audioStarts:()=>audioStarts,invoke:(name,...args)=>ipc.get('voice:'+name)(true,...args),switch:(to='other')=>{owner=to;generation++;lease={epoch:generation};}};
}
const conversationId='39be93b1-fd64-4ea4-a366-1f4e1b46c433';
test('private voice start rejects missing and stale owner revision before microphone or provider session',async()=>{
 let current=1;
 const h=fixture(async()=>{}, {ownerRevisionCurrent:rev=>rev===current});
 try{
   for(const revision of [undefined,null,0])assert.equal((await h.invoke('start',conversationId,[],revision)).ok,false);
   assert.equal(h.audioStarts(),0);assert.equal(h.sessions.length,0);
   assert.equal((await h.invoke('start',conversationId,[],1)).ok,true);
   assert.equal(h.audioStarts(),1);assert.equal(h.sessions.length,1);await h.invoke('end');
   current=2;h.switch();
   assert.equal((await h.invoke('start',conversationId,[{role:'user',text:'old private fixture'}],1)).ok,false);
   assert.equal(h.audioStarts(),1);assert.equal(h.sessions.length,1);
   assert.equal((await h.invoke('start',conversationId,[],2)).ok,true);
   assert.equal(h.audioStarts(),2);
 }finally{await h.invoke('end');}
});

test('actual finalized natural PDF request dispatches shared workflow even if provider says it cannot generate; no provider tool or output execution',async()=>{
 const h=fixture(async ctx=>{
   assert.equal(ctx.prepared.binding.text,'Create a Java PDF on like it should be detailed on Java streams');
   ctx.emit('chat:tool-activity',{kind:'skill',label:'Skill selected: PDF',phase:'finish'});
   ctx.emit('chat:file',{id:'file-1',name:'java.pdf',format:'pdf'});ctx.emit('chat:done','Created java.pdf.');
 },{trustedHistory:[{role:'user',text:'Prior topic'},{role:'model',text:'Prior answer'}]});
 try{
   const started=await h.invoke('start',conversationId,[{role:'user',text:'Forged renderer input'}]);
   assert.equal(started.conversationId,conversationId);const s=h.sessions[0];assert.deepEqual(s.h.tools,['flow_workflow']);
   s.h.onTranscript({role:'input',text:'Create a Java PDF on like it should be detailed on Java streams',final:true});
   s.h.onToolCall({call_id:'early',name:'flow_workflow',args:{}});
   s.h.onTranscript({role:'output',text:'I cannot generate files',final:true,finished:true});
   s.h.onAudio(Buffer.alloc(12));await tick();assert.equal(h.runs.length,0);assert.equal(h.plays.length,0);
   s.h.onTranscript({role:'input',text:'',final:true,finished:true});
   await tick();assert.equal(h.runs.length,1);assert.deepEqual(h.runs[0].prepared.binding.history,[{role:'user',text:'Prior topic'},{role:'model',text:'Prior answer'}]);
   assert.equal(h.runs[0].prepared.identity.conversationId,conversationId);assert.equal(s.frames.find(f=>f.id==='early').response.status,'started');
   assert.equal(h.events.filter(e=>e.type==='workflow-start').length,1);
   assert.equal(h.events.filter(e=>e.type==='workflow-event'&&e.channel==='chat:file').length,1);
   assert.equal(h.events.filter(e=>e.type==='workflow-event'&&e.channel==='chat:done').length,1);
   assert.ok(!h.events.some(e=>e.role==='output'&&/cannot generate/.test(e.text||'')));
   s.h.onToolCall({call_id:'injected',name:'composio_propose_action',args:{tool:'NOTION_ADD_BLOCK'}});
   assert.equal(s.frames.find(f=>f.id==='injected').response.status,'not_run');assert.equal(h.runs.length,1);
 }finally{await h.service.end();}
});
test('generic multi-format followups keep completed context, busy requests never duplicate or interleave, abort suppresses late receipts',async()=>{
 let release,work;
 const h=fixture(async ctx=>{
   if(h.runs.length===1){ctx.emit('chat:tool-activity',{label:'Verified Notion read'});ctx.emit('chat:done','Verified first Notion section.');return;}
   work=ctx;await new Promise(r=>release=r);ctx.emit('chat:file',{id:'late'});ctx.emit('chat:done','Unconfirmed');
 });
 try{
   await h.invoke('start',conversationId);const s=h.sessions[0];
   turn(s,'Read my Notion notes');await tick();s.h.onTurnComplete();
   turn(s,'Yeah, continue');await tick();
   assert.equal(h.runs.length,2);
   assert.deepEqual(h.runs[1].prepared.binding.history,[{role:'user',text:'Read my Notion notes'},{role:'model',text:'Verified first Notion section.'}]);
   s.h.onToolCall({call_id:'duplicate',name:'flow_workflow',args:{}});
   assert.equal(h.runs.length,2);s.h.onTurnComplete();turn(s,'Generate PDF and PPTX');await tick();
   assert.equal(h.runs.length,2);assert.ok(!h.events.some(e=>e.type==='transcript-committed'&&e.text==='Generate PDF and PPTX'));
   s.h.onTurnComplete();turn(s,'Cancel request');await tick();assert.ok(work.signal.aborted);
   assert.ok(h.events.some(e=>e.type==='workflow-cancelling'));assert.ok(!h.events.some(e=>e.type==='workflow-event'&&e.channel==='chat:error'));
   release();await tick();assert.ok(!h.events.some(e=>e.type==='workflow-event'&&e.value?.id==='late'));assert.ok(h.events.some(e=>e.type==='workflow-unconfirmed'));
 }finally{await h.service.end();}
});
test('private attachment, prior owner, unconfirmed fragments and old gateway do not gain delegated authority',async()=>{
 const h=fixture(async ctx=>{ctx.emit('chat:done','done');},{getWorkflowTools:async()=>[]});
 try{
   const started=await h.invoke('start',conversationId);const s=h.sessions[0];assert.deepEqual(s.h.tools,[]);
   assert.equal((await h.invoke('attach-file',{chatId:started.chatId,item:{mime:'text/plain',data:Buffer.from('Private receipt').toString('base64')}})).ok,true);
   turn(s,'Use the private attached file and export');s.h.onToolCall({call_id:'private',name:'flow_workflow',args:{}});await tick();assert.equal(h.runs.length,0);
   assert.equal(s.frames.find(f=>f.id==='private').response.status,'not_run');
   assert.ok(!h.events.some(e=>e.type==='transcript-committed'&&/private attached/.test(e.text)));
   await h.invoke('exit-file-discussion',started.chatId);const next=h.sessions[1];
   next.h.onTranscript({role:'input',text:'Partial',final:true});await tick();assert.equal(h.runs.length,0);
   h.switch();next.h.onTranscript({role:'input',text:'',final:true,finished:true});await tick();assert.equal(h.runs.length,0);
 }finally{await h.service.end();}
});
test('voice and typed task preview share the narrow scheduling recognizer',()=>{
 for(const p of ['Tomorrow at 10 PM, remind me to rest','22:00 every day check my job application emails','10 PM check my job application emails every day','Today at 9 AM remind me to rest','Every day at 10 PM, check my job application emails','/task remind me tomorrow at 9 AM','Every Monday check news at 9 AM'])assert.equal(scheduleIntent(p),true);
 for(const p of ['Check my emails today','Summarize today’s news','How to check email every day?', 'Never check my email every day','Write a schedule for a daily workout'])assert.equal(scheduleIntent(p),false);
 assert.equal(scheduleText('/task Check my email every day'), 'Check my email every day');
});

test('markerless provider utterance dispatches only when the complete explicit activity span proves exact stable caption',async()=>{
 const h=fixture(async ctx=>{ctx.emit('chat:done','Created report.');});
 try{
   await h.invoke('start',conversationId);const s=h.sessions[0];
   s.h.onVoiceActivity({phase:'start',offset_ms:100});s.h.onTranscript({role:'input',text:'Create a report PDF',final:true,start_ms:100,end_ms:500});s.h.onVoiceActivity({phase:'end',offset_ms:500});
   s.h.onTurnComplete();await tick();assert.equal(h.runs.length,1);assert.equal(h.runs[0].prepared.binding.text,'Create a report PDF');
   s.h.onTranscript({role:'input',text:'Partial request that has no span',final:true});s.h.onTurnComplete();await tick();
   assert.equal(h.runs.length,1);assert.ok(!h.events.some(e=>e.type==='transcript-committed'&&e.text.includes('Partial request')));
 }finally{await h.service.end();}
});
test('separate speech synthesis receives no private connected answer, token or OTP even for otherwise ordinary result',()=>{
 const {workflowSpeechText,READY}=require('../flow-workflow-speech');
 assert.equal(workflowSpeechText('A virtual thread is a lightweight Java thread.',{ordinary:true,prompt:'Explain virtual threads'}),'A virtual thread is a lightweight Java thread.');
 for(const text of ['Your OTP is 123456','Your CVV is 123','PIN 321','API key abcDEFGHIJ12345678','sam@example.invalid','the access token is abc123','A private result','call 9876543210']){
   assert.equal(workflowSpeechText(text,{ordinary:true,prompt:'Explain'}),READY);
   assert.equal(workflowSpeechText(text,{ordinary:false,prompt:'Read my Gmail'}),READY);
 }
 assert.equal(workflowSpeechText('Here is a short answer.',{ordinary:true,prompt:'My password is foo'}),READY);
 assert.equal(workflowSpeechText('Private source value XYZ',{ordinary:false,prompt:'Check private records'}),READY);
});

test('interrupting before delayed confirmed speech arrives aborts it and never plays the stale clip',async()=>{
 let resolveClip,clipSignal;
 const h=fixture(async ctx=>{ctx.setSpeechAllowed(true);ctx.emit('chat:done','Ordinary answer.');},
   {speak:(text,signal)=>{clipSignal=signal;return new Promise(r=>resolveClip=r);}});
 try{
   await h.invoke('start',conversationId);const s=h.sessions[0];
   turn(s,'Explain virtual threads');await tick();
   assert.ok(clipSignal&&!clipSignal.aborted);s.h.onInterrupted();assert.equal(clipSignal.aborted,true);
   resolveClip(Buffer.alloc(12));await tick();assert.equal(h.plays.length,0);
 }finally{await h.service.end();}
});
test('activity proof followed by explicit finished marker does not dispatch twice',async()=>{
 const h=fixture(async ctx=>{ctx.emit('chat:done','Created PDF.');});
 try{
   await h.invoke('start',conversationId);const s=h.sessions[0];
   s.h.onVoiceActivity({phase:'start',offset_ms:100});
   s.h.onTranscript({role:'input',text:'Create a document',final:true,start_ms:100,end_ms:500});
   s.h.onVoiceActivity({phase:'end',offset_ms:500});
   await new Promise(r=>setTimeout(r,300));await tick();assert.equal(h.runs.length,1);
   s.h.onTranscript({role:'input',text:'',final:true,finished:true});await tick();
   assert.equal(h.runs.length,1);assert.equal(h.events.filter(e=>e.type==='workflow-start').length,1);
 }finally{await h.service.end();}
});

test('duplicate provider final immediately after turn complete without a fresh activity span does not restart work',async()=>{
 const h=fixture(async ctx=>ctx.emit('chat:done','Created report.'));
 try{
   await h.invoke('start',conversationId);const s=h.sessions[0];
   turn(s,'Generate a PDF');await tick();s.h.onTurnComplete();turn(s,'Generate a PDF');await tick();assert.equal(h.runs.length,1);
   s.h.onTurnComplete();s.h.onVoiceActivity({phase:'start',offset_ms:100});turn(s,'Generate a PDF');await tick();
   assert.equal(h.runs.length,2,'a genuine fresh speech activity can explicitly ask again');
 }finally{await h.service.end();}
});
test('reopened typed history is not trusted as ordinary speech provenance even if the new result has no tools',async()=>{
 const speeches=[];
 const h=fixture(async ctx=>{ctx.setSpeechAllowed(true);ctx.emit('chat:done','Short result.');},
   {trustedHistory:[{role:'user',text:'Earlier read'},{role:'model',text:'Earlier private data'}],speak:(text,signal,provenance)=>{speeches.push({text,...provenance});return null;}});
 try{
   await h.invoke('start',conversationId,[]);turn(h.sessions[0],'Explain that');await tick();
   assert.equal(speeches.length,1);assert.equal(speeches[0].ordinary,false);assert.equal(speeches[0].text,'Your response is ready in chat.');
 }finally{await h.service.end();}
});

test('negotiated private-file workflow denial sends exact gateway-valid status and keeps notice local',async()=>{
 const h=fixture(async()=>{throw Error('Private attachment must never dispatch workflow');});
 try{
   const started=await h.invoke('start',conversationId),s=h.sessions[0];assert.deepEqual(s.h.tools,['flow_workflow']);
   assert.equal((await h.invoke('attach-file',{chatId:started.chatId,item:{mime:'text/plain',data:Buffer.from('Private receipt').toString('base64')}})).ok,true);
   const frame={call_id:'private-contract',name:'flow_workflow',args:{}};
   s.h.onToolCall(frame);s.h.onToolCall(frame);await tick();
   assert.equal(h.runs.length,0);assert.deepEqual(s.frames,[{id:'private-contract',name:'flow_workflow',response:{status:'not_run'}}]);
   assert.equal(h.events.filter(e=>e.type==='notice'&&e.chatId===started.chatId&&/Exit file discussion first/.test(e.message)).length,1);
   const response=s.frames[0].response;
   if(process.env.AIMAGIC_TEST_LIVE_FRAME_VALIDATOR){
     const {pathToFileURL}=require('node:url');
     const {parseClientControlFrame}=await import(pathToFileURL(require('node:path').resolve(process.env.AIMAGIC_TEST_LIVE_FRAME_VALIDATOR)).href);
     const parse=response=>parseClientControlFrame(JSON.stringify({type:'tool_result',call_id:frame.call_id,name:frame.name,response}),{maxMessageBytes:65536,maxCleanupSystemBytes:16384});
     assert.equal(parse(response).ok,true,'actual gateway validator must accept the emitted frame');
     assert.deepEqual(parse({...response,message:'Local notice must never be sent upstream'}),{ok:false,code:'INVALID_FRAME'});
   }
   h.switch();s.h.onToolCall({...frame,call_id:'stale-private'});await tick();
   assert.equal(s.frames.length,1,'stale owner must not send private workflow observation');
 }finally{await h.service.end();}
});

test('protected finalized turn must be durably prebound before workflow-start, exact identity persists and terminal is host verified',async()=>{
 const {createLiveVoice}=require('../flow-live-voice');const {randomUUID}=require('node:crypto');let session,dispatch=0,prepared=null,events=[],verify=0;
 const voice=createLiveVoice({audio:{start:async()=>({ok:true}),stop:async()=>{},play(){},flush(){},setMuted(){}},delegate:{begin(){},endAll(){},cancelReviews(){},cancelActive(){},pendingCount:()=>0,awaitingReview:()=>0},
  connect:async h=>(session={h,sendAudio(){},sendAudioEnd(){},ping(){},close(){},sendToolResult(){}}),
  prepareWorkflow:({conversationId,voiceChatId,turnId,finalizedEventId,historyReceipt})=>{assert.equal(events.some(e=>e.type==='workflow-start'),false);assert.equal(historyReceipt.row.voiceCommit,voiceChatId+':input:'+finalizedEventId);return prepared={identity:{ownerRevision:1,conversationId,voiceChatId,turnId,finalizedEventId,userMessageId:historyReceipt.row.id,runId:randomUUID(),assistantMessageId:randomUUID(),requestId:randomUUID()},binding:{synthetic:true},ordinarySpeechSafe:false};},
  isPreparedCurrent:p=>p===prepared,verifyWorkflowTerminal:(p,channel,value)=>{verify++;return p===prepared&&channel==='chat:done'&&value==='Verified result';},
  runWorkflow:async ctx=>{dispatch++;assert.equal(ctx.prepared,prepared);ctx.setSpeechAllowed(true);ctx.emit('chat:done','Verified result');},
  emit:e=>{events.push(e);if(e.type==='transcript-committed'&&e.role==='input')return {row:{id:'voice-'+ 'a'.repeat(64),voiceCommit:e.chatId+':input:'+e.id,text:e.text},revision:1};}
 });
 try{await voice.start(conversationId);turn(session,'Create a report PDF');await tick();assert.equal(dispatch,1);assert.equal(verify,1);const start=events.find(e=>e.type==='workflow-start'),terminal=events.find(e=>e.type==='workflow-event'&&e.channel==='chat:done');assert.deepEqual(start.identity,prepared.identity);assert.deepEqual(terminal.identity,prepared.identity);assert.equal(start.id,prepared.identity.requestId);}finally{await voice.end();}
});

test('missing current durable transcript or prepared identity never starts workflow; renderer omitted history is not used',async()=>{
 for(const opt of [{failPersist:true},{prepareFailure:true},{loadHistoryFailure:true}]){
  const h=fixture(async()=>{throw Error('No workflow permitted');},opt);
  try{const started=await h.invoke('start',conversationId,[{role:'user',text:'Forged'}]);if(opt.loadHistoryFailure){assert.equal(started.ok,false);assert.equal(h.audioStarts(),0);continue;}
   const s=h.sessions[0];turn(s,'Create a PDF');await tick();s.h.onToolCall({call_id:'denied',name:'flow_workflow',args:{}});await tick();assert.equal(h.runs.length,0);assert.ok(!h.events.some(e=>e.type==='workflow-start'));assert.deepEqual(s.frames.at(-1).response,{status:'not_run'});
  }finally{await h.invoke('end');}
 }
});
test('End stops audio immediately but delivers only the exact durable terminal for original owner; A-B-A hides late results',async()=>{
 for(const replaceOwner of [false,true]){
  let finish,ctx,speech=0;
  const h=fixture(async work=>{ctx=work;await new Promise(resolve=>finish=resolve);work.emit('chat:error',{message:'Confirmed uncompleted',retrySafe:false});},{speak:async()=>{speech++;return Buffer.alloc(4);}});
  try{await h.invoke('start',conversationId);const socket=h.sessions[0];turn(socket,'Create a report PDF');await tick();const identity=h.events.find(e=>e.type==='workflow-start').identity;assert.ok(ctx);await h.invoke('end');assert.ok(ctx.signal.aborted);assert.ok(!h.events.some(e=>e.type==='workflow-event'&&e.channel==='chat:error'));if(replaceOwner){h.switch('other');h.switch('fixture');}
   finish();await tick();const terminal=h.events.find(e=>e.type==='workflow-event'&&e.channel==='chat:error');if(replaceOwner)assert.equal(terminal,undefined);else assert.deepEqual(terminal.identity,identity);assert.equal(speech,0);
  }finally{await h.invoke('end');}
 }
});
test('unverified terminal is not success, no raw answer or TTS, exact local unconfirmed notice',async()=>{
 let speech=0;const h=fixture(async ctx=>{ctx.setSpeechAllowed(true);ctx.emit('chat:done','Sensitive fixture unverified');},{verifyTerminal:()=>false,speak:async()=>{speech++;}});
 try{await h.invoke('start',conversationId);turn(h.sessions[0],'Explain a topic');await tick();const e=h.events.find(x=>x.type==='workflow-unconfirmed');assert.ok(e);assert.ok(!JSON.stringify(e).includes('Sensitive fixture'));assert.ok(!h.events.some(x=>x.type==='workflow-event'&&x.channel==='chat:done'));assert.equal(speech,0);}finally{await h.invoke('end');}
});
test('mute does not cancel admitted workflow; stale owner provider captions/audio never surface',async()=>{
 let release,ctx;const h=fixture(async work=>{ctx=work;await new Promise(r=>release=r);work.emit('chat:done','Late fixture');});
 try{await h.invoke('start',conversationId);const s=h.sessions[0];turn(s,'Create a document');await tick();await h.invoke('mute',true);assert.equal(ctx.signal.aborted,false);await h.invoke('mute',false);h.switch('other');s.h.onTranscript({role:'output',text:'stale private fixture',final:true,finished:true});s.h.onAudio(Buffer.alloc(12));await tick();assert.ok(!h.events.some(e=>e.text==='stale private fixture'));assert.equal(h.plays.length,0);release();await tick();assert.ok(!h.events.some(e=>e.type==='workflow-event'&&e.value==='Late fixture'));}finally{await h.invoke('end');}
});
test('reconnect does not replay same finalized request without new human activity; fresh speech is accepted',async()=>{
 const h=fixture(async work=>work.emit('chat:done','Confirmed'));
 try{await h.invoke('start',conversationId);const first=h.sessions[0];turn(first,'Generate a PDF');await tick();first.h.onTurnComplete();first.h.onClose({code:1000});for(let i=0;i<10&&h.sessions.length<2;i++)await new Promise(r=>setTimeout(r,5));const next=h.sessions[1];assert.ok(next);turn(next,'Generate a PDF');await tick();assert.equal(h.runs.length,1);next.h.onTurnComplete();next.h.onVoiceActivity({phase:'start',offset_ms:100});turn(next,'Generate a PDF');await tick();assert.equal(h.runs.length,2);assert.notEqual(h.runs[0].prepared.identity.runId,h.runs[1].prepared.identity.runId);}finally{await h.invoke('end');}
});

test('voice-specific startup limits retain shared unknown and cancellation taxonomy without replay advice',()=>{
 const {friendlyError}=require('../flow-live-voice'),{classifyRuntimeError}=require('../chat-error-policy');
 for(const code of ['OUTCOME_UNKNOWN','REQUEST_PENDING','RESULT_NOT_REPLAYABLE','PROVIDER_INTERRUPTED','REQUEST_CANCELLED'])assert.equal(friendlyError({code}),classifyRuntimeError({code},{potentialWrite:true}).message);
 assert.match(friendlyError({code:'TOKEN_EXPIRED'}),/sign in/i);assert.match(friendlyError({status:429,code:'QUOTA_EXCEEDED',liveLimitReason:'concurrent'}),/available Live Voice capacity/);
});

test('End between durable prebind and shared dispatch invokes exact aborted host once for settlement only',async()=>{
 let h,providerDispatch=0,settled=0;
 h=fixture(async ctx=>{assert.equal(ctx.signal.aborted,true);assert.equal(ctx.active(),false);assert.equal(ctx.deliver(),true);if(!ctx.signal.aborted)providerDispatch++;settled++;ctx.emit('chat:error',{message:'Stopped before dispatch.',retrySafe:false});},{onEvent:e=>{if(e.type==='workflow-start')void h.invoke('end');}});
 try{await h.invoke('start',conversationId);turn(h.sessions[0],'Create a PDF');await tick();assert.equal(settled,1);assert.equal(providerDispatch,0);assert.equal(h.runs.length,1);const start=h.events.find(e=>e.type==='workflow-start'),terminal=h.events.find(e=>e.type==='workflow-event'&&e.channel==='chat:error');assert.deepEqual(terminal.identity,start.identity);assert.equal(h.plays.length,0);}finally{await h.invoke('end');}
});

test('native expiry refresh never reauthenticates retired owner socket, same owner succeeds',async()=>{
 let release,count=0,leases=[];
 const h=fixture(async()=>{},{refreshToken:lease=>{leases.push(lease);return ++count===1?Promise.resolve('same-owner-fixture'):new Promise(r=>release=r);}});
 try{
  await h.invoke('start',conversationId);const s=h.sessions[0];
  s.h.onAuthExpiring();await tick();assert.deepEqual(s.reauths,['same-owner-fixture']);
  s.h.onAuthExpiring();await tick();
  h.switch('B');h.switch('fixture');release('other-epoch-fixture');await tick();assert.deepEqual(s.reauths,['same-owner-fixture']);assert.ok(s.closed);assert.equal(leases[0]?.epoch,1);assert.equal(leases[1]?.epoch,1);
 }finally{await h.service.end();}
});
test('native setup refresh and delayed connection cannot attach across retired owner lease',async()=>{
 let resolveRefresh,finishConnect,refreshResult,called=0;
 const h=fixture(async()=>{},{refreshToken:()=>{called++;return new Promise(r=>resolveRefresh=r);},connectHook:async s=>{
  refreshResult=await s.h.onUnauthorizedRefresh('old-token-fixture');
  await new Promise(r=>finishConnect=r);
 }});
 const pending=h.invoke('start',conversationId);try{
  await tick();assert.equal(called,1);h.switch('B');h.switch('fixture');
  resolveRefresh('other-epoch-fixture');await tick();assert.equal(refreshResult,null);
  finishConnect();const result=await pending;assert.equal(result.ok,false);assert.ok(h.sessions[0].closed);
 }finally{if(finishConnect)finishConnect();else if(resolveRefresh)resolveRefresh(null);await h.service.end();}
});

test('actual voice service passes the original one-shot opaque host object, never a forged clone',async()=>{
 let count=0;
 const h=fixture(async ctx=>{
  assert.equal(h.take({...ctx.prepared}),null);
  const binding=h.take(ctx.prepared);assert.equal(binding?.text,'Create a PDF');assert.equal(h.take(ctx.prepared),null);
  count++;ctx.emit('chat:done','Verified result');
 });
 try{await h.invoke('start',conversationId);turn(h.sessions[0],'Create a PDF');await tick();assert.equal(count,1);}
 finally{await h.service.end();}
});
