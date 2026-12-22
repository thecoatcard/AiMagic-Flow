'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createLiveVoice}=require('../flow-live-voice');
const {createNativeVoiceTools,responseFor}=require('../flow-live-tools');
const settle=async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function lifecycle(opts={}){
 let hooks,starts=0,stops=0,connects=0;const frames=[],events=[];
 const session={close(){},sendToolResult(id,name,r){frames.push({id,name,r})},sendAudio(){},ping(){}};
 const voice=createLiveVoice({
   connect:async h=>{hooks=h;connects++;return opts.connect?opts.connect(h,session,connects):session;},
   audio:{start:async()=>{starts++;return opts.start?opts.start():{ok:true}},stop:async()=>{stops++;return opts.stop?.()},flush(){},play(){},setMuted(){}},
   delegate:{begin(){},call:async()=>({status:'ok',outcome:'answered'}),pendingCount:()=>0,awaitingReview:()=>0,cancelCall(){},cancelReviews(){},endAll(){}},
   retryDelaysMs:[0,0],emit:e=>events.push(e),synthesizeProgress:async()=>null,
 });
 return {voice,frames,events,get hooks(){return hooks;},get starts(){return starts;},get stops(){return stops;},get connects(){return connects;}};
}
test('ready output coalesced before connect promise is attached preserves early tool result',async()=>{
 const h=lifecycle({connect:async(h,session)=>{
   h.onTranscript({role:'input',text:'Check Gmail',final:true,finished:true});
   h.onToolCall({call_id:'early',name:'composio_search',args:{query:'Gmail'}});
   await sleep(10);return session;
 }});
 assert.equal((await h.voice.start()).ok,true);await settle();assert.deepEqual(h.frames.map(f=>f.id),['early']);await h.voice.end();
});
test('close before initial attach refuses closed connection instead of launching duplicate reconnect',async()=>{
 const h=lifecycle({connect:async(h,session)=>{h.onClose({code:4403});await sleep(5);return session;}});
 assert.equal((await h.voice.start()).ok,false);await sleep(10);assert.equal(h.connects,1);assert.equal(h.voice.snapshot().state,'idle');
});
test('hard server quota and idle closes do not silently reserve more Live sessions',async()=>{
 for(const code of [4429,4408,4401]){
   const h=lifecycle();await h.voice.start();h.hooks.onClose({code});await settle();assert.equal(h.connects,1);assert.equal(h.voice.snapshot().state,'idle');
 }
});
test('end during asynchronous microphone startup prevents new capture until the old microphone is fully released',async()=>{
 let releaseStart,releaseStop;
 const h=lifecycle({start:()=>new Promise(r=>releaseStart=r),stop:()=>new Promise(r=>releaseStop=r)});
 const begin=h.voice.start();await settle();assert.equal(h.starts,1);
 const end=h.voice.end();await settle();assert.equal(h.stops,1);
 assert.equal((await h.voice.start()).ok,false);releaseStop();await settle();
 assert.equal((await h.voice.start()).ok,false);releaseStart({ok:true});await settle();assert.equal(h.stops,2);
 releaseStop();await end;assert.equal((await begin).ok,false);assert.equal(h.voice.snapshot().state,'idle');
});
function toolsFixture({handle,deadlines={composio_propose_action:10,composio_search:10},pending=[]}={}){
 let changed=false;
 const tools=createNativeVoiceTools({gates:{isOn:()=>true},approvals:{listPending:()=>pending,cancelChat(){}},composioTools:{handle},
   control:{declarations:()=>[],noteDeclined:()=>{changed=true}},hasAuth:()=>true,getAccount:()=> 'owner',deadlines});
 tools.begin('chat');
 const auth={connectionSeq:1,turnEpoch:1,text:'Reply to Alice',hasUserInput:true,isCurrent:()=>true};
 return {tools,auth,changed:()=>changed};
}
test('hard deadline releases hung action adapters, marks uncertain and blocks duplicate/fallback',async()=>{
 let captured,resolveLate;
 const f=toolsFixture({handle:(_call,ctx)=>{captured=ctx.signal;return new Promise(r=>resolveLate=r)}});
 const frame={id:'hang',name:'composio_propose_action',args:{tool:'GMAIL_REPLY_TO_THREAD',arguments:{thread_id:'id',message_body:'hi'}}};
 const task=f.tools.call(frame,f.auth);await sleep(300);const result=await task;
 assert.equal(captured.aborted,true);assert.equal(result.status,'unknown');assert.equal(result.confirmed,false);assert.equal(f.tools.pendingCount(),0);
 const retry=await f.tools.call({...frame,id:'retry'},f.auth);assert.equal(retry.status,'unknown');assert.equal(retry.replayed,true);
 const changed=await f.tools.call({...frame,id:'changed',args:{...frame.args,arguments:{thread_id:'id',message_body:'again'}}},f.auth);
 assert.equal(changed.status,'not_run');assert.equal(f.changed(),true);
 resolveLate({source:'composio',status:'done',result:{secret:'stale'}});await settle();f.tools.endAll();
});
test('waiting review deadline is a cancellation, not execution or a claimed success',async()=>{
 const pending=[{chatId:'chat',callId:'1.review'}];
 const f=toolsFixture({pending,handle:()=>new Promise(()=>{})});
 const promise=f.tools.call({id:'review',name:'composio_propose_action',args:{tool:'GMAIL_REPLY_TO_THREAD',arguments:{}}},f.auth);
 await sleep(20);assert.equal((await promise).status,'not_run');assert.equal(f.tools.pendingCount(),0);f.tools.endAll();
});
test('native result adapter refuses invented status and bounds heavily escaped response previews',()=>{
 assert.equal(responseFor({status:'success',result:{x:1}},'composio_propose_action').confirmed,false);
 const result=responseFor({status:'done',result:{body:'\\\u0000\"'.repeat(15000)}},'composio_propose_action');
 assert.equal(result.truncated,true);assert.ok(Buffer.byteLength(JSON.stringify(result))<32*1024);assert.equal(result.status,'done');
});
