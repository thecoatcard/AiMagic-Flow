'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createLiveVoiceService}=require('../flow-voice-wiring');
const {createFlowGates}=require('../flow-gates');
const {createApprovals}=require('../flow-approvals');
const {scheduleIntent,scheduleText}=require('../flow-schedule-intent');
const turn=(session,text)=>{session.h.onTranscript({role:'input',text,final:true,finished:true});};
const tick=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};
function fixture(execute,{native=()=>true,getWorkflowTools,speak=async()=>null,ownerRevisionCurrent=()=>true}={}){
 const events=[],sessions=[],ipc=new Map(),runs=[],plays=[];let owner='fixture',generation=1,audioStarts=0;
 const service=createLiveVoiceService({isOwnerRevisionCurrent:ownerRevisionCurrent,
   runWorkflow:async ctx=>{runs.push(ctx);await execute(ctx);},shouldUseWorkflow:native,getWorkflowTools,
   workflowReviewCount:()=>0,speakWorkflow:speak,
   ipcMain:{handle:(name,fn)=>ipc.set(name,fn)},fromMainWindow:e=>e===true,
   getEngine:()=>({startLiveVoice:async()=>{audioStarts++;return {ok:true};},stopLiveVoice:async()=>{},playLiveVoice:b=>plays.push(b),interruptLiveVoice(){}}),
   gates:createFlowGates({initial:{liveVoice:true,apps:true}}),
   approvals:createApprovals({getAccount:()=>owner,send:()=>{}}),composioTools:{handle:async()=>{throw Error('Provider native tool must not execute');}},
   getAuth:()=>({gatewayUrl:'https://fixture.invalid'}),hasAuth:()=>!!owner,getAccount:()=>owner,getGeneration:()=>generation,
   createLiveSession:async h=>{
      const session={h,frames:[],fileAttachment:true,sendAudio(){},sendAudioEnd(){},ping(){},close(){},
      sendAttachment(id){queueMicrotask(()=>h.onAttachmentResult({id,status:'sent'}));},
      sendToolResult(id,name,response){this.frames.push({id,name,response});}};
      sessions.push(session);return session;
   },
   send:(_,event)=>events.push(event),controlStart:async()=>({ok:true}),retryDelaysMs:[0],progressSpeech:async()=>null,
 });
 return {service,events,sessions,runs,plays,audioStarts:()=>audioStarts,invoke:(name,...args)=>ipc.get('voice:'+name)(true,...args),switch:()=>{owner='other';generation++;}};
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
   assert.equal(ctx.prompt,'Create a Java PDF on like it should be detailed on Java streams');
   ctx.emit('chat:tool-activity',{kind:'skill',label:'Skill selected: PDF',phase:'finish'});
   ctx.emit('chat:file',{id:'file-1',name:'java.pdf',format:'pdf'});ctx.emit('chat:done','Created java.pdf.');
 });
 try{
   const started=await h.invoke('start',conversationId,[{role:'user',text:'Prior topic'},{role:'model',text:'Prior answer'}]);
   assert.equal(started.conversationId,conversationId);const s=h.sessions[0];assert.deepEqual(s.h.tools,['flow_workflow']);
   s.h.onTranscript({role:'input',text:'Create a Java PDF on like it should be detailed on Java streams',final:true});
   s.h.onToolCall({call_id:'early',name:'flow_workflow',args:{}});
   s.h.onTranscript({role:'output',text:'I cannot generate files',final:true,finished:true});
   s.h.onAudio(Buffer.alloc(12));await tick();assert.equal(h.runs.length,0);assert.equal(h.plays.length,0);
   s.h.onTranscript({role:'input',text:'',final:true,finished:true});
   await tick();assert.equal(h.runs.length,1);assert.deepEqual(h.runs[0].history,[{role:'user',text:'Prior topic'},{role:'model',text:'Prior answer'}]);
   assert.equal(h.runs[0].conversationId,conversationId);assert.equal(s.frames.find(f=>f.id==='early').response.status,'started');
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
   assert.deepEqual(h.runs[1].history,[{role:'user',text:'Read my Notion notes'},{role:'model',text:'Verified first Notion section.'}]);
   s.h.onToolCall({call_id:'duplicate',name:'flow_workflow',args:{}});
   assert.equal(h.runs.length,2);s.h.onTurnComplete();turn(s,'Generate PDF and PPTX');await tick();
   assert.equal(h.runs.length,2);assert.ok(!h.events.some(e=>e.type==='transcript-committed'&&e.text==='Generate PDF and PPTX'));
   s.h.onTurnComplete();turn(s,'Cancel request');await tick();assert.ok(work.signal.aborted);
   assert.ok(h.events.some(e=>e.type==='workflow-event'&&e.channel==='chat:error'));
   release();await tick();assert.ok(!h.events.some(e=>e.type==='workflow-event'&&e.value?.id==='late'));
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
   s.h.onTurnComplete();await tick();assert.equal(h.runs.length,1);assert.equal(h.runs[0].prompt,'Create a report PDF');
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
   {speak:(text,signal,provenance)=>{speeches.push(provenance);return null;}});
 try{
   await h.invoke('start',conversationId,[{role:'user',text:'Earlier read'},{role:'model',text:'Earlier private data'}]);turn(h.sessions[0],'Explain that');await tick();
   assert.equal(speeches.length,1);assert.equal(speeches[0].ordinary,false);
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
