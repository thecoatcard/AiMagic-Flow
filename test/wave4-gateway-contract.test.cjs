'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createFlowLiveSession,fetchFlowCapabilities}=require('../gateway-client');
const {load}=require('../flow-engine-src/test-support/load.cjs');
const {createGatewayLiveConnect,createGatewayCleanupClient,checkGatewayStatus}=load('src/core/gateway.ts');
const expiry=()=>new Date(Date.now()+60000).toISOString();
const valid=()=>({session_id:'s1',installation_id:'install-A',ticket:'opaque-ticket-fixture',ticket_expires_at:expiry(),connect_path:'/v1/ai/live/connect',subprotocol:'aimagic-live.v1'});
function both(fetch,ws,current=()=>true,refresh){
 return [
  ()=>createFlowLiveSession({gatewayUrl:'https://fixture.invalid',accessToken:'token-A',installationId:'install-A',fetchImpl:fetch,WebSocketImpl:ws,isCurrent:current,onUnauthorizedRefresh:refresh}),
  ()=>createGatewayLiveConnect({baseUrl:'https://fixture.invalid',getAccessToken:()=> 'token-A',installationId:'install-A',fetch,createWebSocket:(...args)=>new ws(...args),isCurrent:current,onUnauthorizedRefresh:refresh},{connectTimeoutMs:100})({onmessage(){},onerror(){},onclose(){}})
 ];
}
test('ambiguous live allocation does not retry on either adapter',async()=>{
 for(const i of [0,1]){
  let posts=0;const fetch=async(_,init)=>{if(init.method==='POST'){posts++;throw Error('network lost');}return Response.json({});};
  await assert.rejects(both(fetch,class{})[i]());assert.equal(posts,1);
 }
});
test('wrong installation, path, protocol or expired ticket never opens websocket',async()=>{
 for(const bad of [{installation_id:'install-B'},{connect_path:'/not-live'},{subprotocol:'untrusted-v2'},{ticket_expires_at:new Date(0).toISOString()}]){
  for(const i of [0,1]){
   let sockets=0;const fetch=async(_,init)=>init.method==='POST'?Response.json({...valid(),...bad}):Response.json({});
   await assert.rejects(both(fetch,class{constructor(){sockets++;throw Error('unexpected socket');}})[i]());assert.equal(sockets,0);
  }
 }
});
test('token acquisition crossing retired owner aborts before transport',async()=>{
 let release,active=true,calls=0;
 const pending=createGatewayCleanupClient({baseUrl:'https://fixture.invalid',getAccessToken:()=>new Promise(r=>release=r),fetch:async()=>{calls++;return Response.json({text:'wrong'});},isCurrent:()=>active}).generate('','hello');
 active=false;release('stale-token');await assert.rejects(pending);assert.equal(calls,0);
});
test('capability and engine status reject credential redirects at real fetch boundary',async()=>{
 const checks=[
  fetch=>fetchFlowCapabilities({gatewayUrl:'https://fixture.invalid',accessToken:'token',fetchImpl:fetch}),
  fetch=>checkGatewayStatus({baseUrl:'https://fixture.invalid',getAccessToken:()=> 'token',fetch})
 ];
 for(const check of checks){let redirect;await check(async(_,init)=>{redirect=init.redirect;return Response.json({policy_version:'2026-12-22.1',product:'flow',operations:[],status:'available',capabilities:{http:true,live:false}});});assert.equal(redirect,'error');}
});

test('exact server token-expired challenge refreshes same owner once, generic post-admission 401 never repeats',async()=>{
 for(const i of [0,1]){
  for(const error of ['token_expired','Installation session required']){
   let posts=0,refreshes=0;const fetch=async(_,init)=>{if(init.method!=='POST')return Response.json({});posts++;return posts===1?Response.json({code:'UNAUTHORIZED',error},{status:401}):Response.json({code:'CAPABILITY_DENIED',error:'test denied'},{status:403});};
   await assert.rejects(both(fetch,class{},()=>true,async()=>{refreshes++;return 'same-owner';})[i]());
   assert.equal(refreshes,error==='token_expired'?1:0);assert.equal(posts,error==='token_expired'?2:1);
  }
 }
});
test('delayed challenged refresh across owner epoch never sends new bearer',async()=>{
 for(const i of [0,1]){
  let posts=0,epoch=1,release;
  const request=both(async()=>{posts++;return Response.json({code:'UNAUTHORIZED',error:'token_expired'},{status:401});},class{},()=>epoch===1,()=>new Promise(r=>release=r))[i]();
  await new Promise(setImmediate);while(!release)await new Promise(setImmediate);
  epoch=2;epoch=3;release('other-owner-epoch');await assert.rejects(request);assert.equal(posts,1);
 }
});
test('both adapters refuse mismatched ready and never expose a session',async()=>{
 for(const i of [0,1]){
  let closed=0;
  class BadSocket extends EventTarget{
   readyState=1;
   constructor(){super();queueMicrotask(()=>{const event=new MessageEvent('message',{data:JSON.stringify({type:'ready',session_id:'foreign',expires_at:expiry(),auth_expires_at:expiry()})});if(i===0)this.dispatchEvent(event);else this.onmessage(event);});}
   send(){}close(){closed++;this.readyState=3;}
  }
  const fetch=async(_,init)=>init.method==='POST'?Response.json(valid()):Response.json({});
  await assert.rejects(both(fetch,BadSocket)[i](),e=>e.code==='OUTCOME_UNKNOWN');
  assert.equal(closed,1);
 }
});
test('validated advertised capability metadata is product-scoped, never a permission grant',async()=>{
 const {normalizeCapabilitySnapshot}=require('../gateway-wire-contract');
 const original={policy_version:'2026-12-22.1',product:'flow',operations:[{operation:'flow_chat',kind:'stream',enabled:true,models:['text_fast'],tools:['google_search'],limits:{max_output_tokens:null,max_input_bytes:Number.MAX_SAFE_INTEGER,max_history_turns:0}},{operation:'flow_voice',kind:'live',enabled:true,models:['live_voice'],tools:['flow_workflow'],exclusive_tools:['flow_workflow'],limits:{max_message_bytes:262144}}]};
 const snapshot=normalizeCapabilitySnapshot(original,'flow');assert.equal(snapshot.version,1);assert.equal(snapshot.operations[0].limits.max_output_tokens,null);
 for(const bad of [{...original,product:'web'},{...original,policy_version:'unknown'},{...original,operations:[{...original.operations[0],tools:['someUrl.invalid']}]},{...original,operations:[{...original.operations[1],exclusive_tools:['mutate']}] }]){
  assert.equal(normalizeCapabilitySnapshot(bad,'flow'),null);
  await assert.rejects(fetchFlowCapabilities({gatewayUrl:'https://fixture.invalid',accessToken:'tok',fetchImpl:async()=>Response.json(bad)}),e=>e.code==='INVALID_RESPONSE');
 }
});
test('shared error classification strips raw provider payload and preserves exact quota/recovery semantics',async()=>{
 const {normalizeProblem}=require('../gateway-wire-contract');
 const privateText='api-secret@example.invalid fixture';
 const p=normalizeProblem(503,{code:'PROVIDER_FAILED',error:privateText});
 assert.equal(p.code,'PROVIDER_FAILED');assert.ok(!JSON.stringify(p).includes(privateText));assert.equal(p.preAdmissionStarting,false);
 assert.equal(normalizeProblem(429,{code:'QUOTA_EXCEEDED',error:'limit',quota_reason:'concurrent'},new Headers({'Retry-After':'1'})).preAdmissionConcurrent,true);
 assert.equal(normalizeProblem(429,{code:'QUOTA_EXCEEDED',error:'limit',quota_reason:'concurrent',request_id:'assigned'},new Headers({'Retry-After':'1'})).preAdmissionConcurrent,false);
 const {generateFlow}=require('../gateway-client');
 for(const doCall of [fetch=>generateFlow({gatewayUrl:'https://fixture.invalid',accessToken:'tok',text:'fixture',operation:'flow_ask',fetchImpl:fetch}),fetch=>createGatewayCleanupClient({baseUrl:'https://fixture.invalid',getAccessToken:()=> 'tok',fetch},{operation:'flow_ask'}).generate('','fixture')]){
  let posts=0;await assert.rejects(doCall(async()=>{posts++;return Response.json({code:'OUTCOME_UNKNOWN',error:privateText,request_id:'fixture-request'},{status:409});}),e=>e.code==='OUTCOME_UNKNOWN'&&!e.message.includes(privateText)&&e.requestId==='fixture-request');assert.equal(posts,1);
 }
});

test('oversized error body is stopped, cannot become retry authority or disclose provider text',async()=>{
 const {boundedJson}=require('../gateway-wire-contract');
 const tooLong=Response.json({code:'UNAUTHORIZED',error:'token_expired',padding:'x'.repeat(100000)});assert.equal(await boundedJson(tooLong.clone()),null);
 let posts=0,refreshes=0;
 const call=both(async()=>{posts++;return Response.json({code:'UNAUTHORIZED',error:'token_expired',padding:'x'.repeat(100000)},{status:401});},class{},()=>true,async()=>{refreshes++;return 'new';})[0];
 await assert.rejects(call());assert.equal(posts,1);assert.equal(refreshes,0);
});
// No automatic challenge retry for generic non-idempotent account actions.
const {requestFlowApi}=require('../gateway-client');
test('generic account mutation does not replay even an exact expired-token challenge',async()=>{
 let calls=0,refreshes=0;
 await assert.rejects(requestFlowApi({gatewayUrl:'https://fixture.invalid',accessToken:'old',path:'/v1/example',method:'POST',body:{fixture:true},fetchImpl:async(_,init)=>{calls++;assert.equal(init.redirect,'error');return Response.json({code:'UNAUTHORIZED',error:'token_expired'},{status:401});},onUnauthorizedRefresh:async()=>{refreshes++;return 'new';}}),{status:401});
 assert.equal(calls,1);assert.equal(refreshes,0);
});
test('malformed array/object wire IDs or tickets never become authentic fields or open socket',async()=>{
 const {normalizeProblem,validTicket,validReady}=require('../gateway-wire-contract');
 for(const patch of [{session_id:['s1']},{ticket:['opaque-ticket-fixture']},{session_id:{id:'s1'}},{ticket:{id:'opaque-ticket-fixture'}},{installation_id:['install-A']}]){
  for(const i of [0,1]){
   let sockets=0,posts=0,deletes=0;
   const fetch=async(_,init)=>{if(init.method==='POST'){posts++;return Response.json({...valid(),...patch});}deletes++;return Response.json({});};
   await assert.rejects(both(fetch,class{constructor(){sockets++;throw Error('Unexpected socket');}})[i]());
   assert.equal(sockets,0);assert.equal(posts,1);
   if('session_id' in patch||'installation_id' in patch)assert.equal(deletes,0);
  }
  assert.equal(validTicket({...valid(),...patch},'install-A'),false);
 }
 for(const value of [['s1'],{id:'s1'},['opaque-ticket-fixture'],{ticket:'opaque-ticket-fixture'}]){
  assert.equal(normalizeProblem(409,{code:'OUTCOME_UNKNOWN',request_id:value,session_id:value}).requestId,null);
  assert.equal(validReady({type:'ready',session_id:value,expires_at:expiry(),auth_expires_at:expiry()},value),false);
 }
 assert.equal(validTicket(valid(),'install-A'),true);
});
test('malformed caller bearer, installation and refreshed bearer cannot reach transport',async()=>{
 for(const value of [['token-A'],{token:'token-A'},'x\r\ny','x'.repeat(16385)]){
  let calls=0;const mock=async()=>{calls++;return Response.json({});};
  await assert.rejects(createFlowLiveSession({gatewayUrl:'https://fixture.invalid',accessToken:value,installationId:'install-A',fetchImpl:mock,WebSocketImpl:class{}}));
  await assert.rejects(createGatewayLiveConnect({baseUrl:'https://fixture.invalid',getAccessToken:()=>value,installationId:'install-A',fetch:mock,createWebSocket:assert.fail})({}));
  assert.equal(calls,0);
 }
 for(const i of [0,1]){
  let calls=0;const request=both(async()=>{calls++;return Response.json({code:'UNAUTHORIZED',error:'token_expired'},{status:401});},class{},()=>true,async()=>['token-B'])[i];
  await assert.rejects(request());assert.equal(calls,1);
 }
 for(const value of [['install-A'],{installation:'install-A'}]){
  let calls=0;const mock=async()=>{calls++;return Response.json({});};
  await assert.rejects(createFlowLiveSession({gatewayUrl:'https://fixture.invalid',accessToken:'token-A',installationId:value,fetchImpl:mock,WebSocketImpl:class{}}));
  await assert.rejects(createGatewayLiveConnect({baseUrl:'https://fixture.invalid',getAccessToken:()=> 'token-A',installationId:value,fetch:mock,createWebSocket:assert.fail})({}));
  assert.equal(calls,0);
 }
});
test('only exact ordered server completion is a verified skill-use receipt; legacy answer display is independent',async()=>{
 const {streamFlowChat}=require('../gateway-client');
 const ID='11111111-1111-4111-8111-111111111111',OTHER='22222222-2222-4222-8222-222222222222',KEY='33333333-3333-4333-8333-333333333333';
 const frame=(seq,event,body)=>'id: '+seq+'\nevent: '+event+'\ndata: '+JSON.stringify({event_id:seq,request_id:ID,...body})+'\n\n';
 const start=frame(1,'started',{}),delta=frame(2,'delta',{text:'fixture answer'}),done=frame(3,'completed',{state:'SUCCEEDED'});
 const run=(frames,header=ID,opts={})=>streamFlowChat({gatewayUrl:'https://fixture.invalid',accessToken:'token',text:'fixture',idempotencyKey:KEY,isCurrent:()=>true,fetchImpl:async()=>new Response(frames.join(''),{headers:{'content-type':'text/event-stream','x-request-id':header}}),...opts});
 const yes=await run([start,delta,done]);
 assert.equal(yes.text,'fixture answer');
 assert.deepEqual(yes.verifiedCompletion,{version:1,requestId:ID,state:'SUCCEEDED',eventCount:3,idempotencyKey:KEY});
 for(const frames of [
  [delta,done],[start,delta,frame(3,'completed',{request_id:OTHER,state:'SUCCEEDED'})],
  [start,delta,frame(3,'completed',{state:null})],[start,delta,frame(3,'completed',{request_id:[ID],state:'SUCCEEDED'})],
  [start,delta,frame(3,'completed',{event_id:4,state:'SUCCEEDED'})],[start,start,delta,done],
  [start,delta,frame(3,'completed',{state:'FAILED'})],[start,delta,done,done],
  [start,delta,frame(3,'completed',{state:'SUCCEEDED',truncated:true})],
  [start,frame(2,'delta',{request_id:OTHER,text:'fixture answer'}),done]
 ]){
  const value=await run(frames);assert.equal(value.text,'fixture answer');assert.equal(value.verifiedCompletion,undefined);
 }
 assert.equal((await run([start,delta,done],OTHER)).verifiedCompletion,undefined);
});
test('completion proof waits for bounded clean EOF, rejects trailing duplicate and stale owner',async()=>{
 const {streamFlowChat}=require('../gateway-client');
 const ID='11111111-1111-4111-8111-111111111111';
 const frame=(seq,event,body)=>'id: '+seq+'\nevent: '+event+'\ndata: '+JSON.stringify({event_id:seq,request_id:ID,...body})+'\n\n';
 const terminal=frame(3,'completed',{state:'SUCCEEDED'}),prefix=frame(1,'started',{})+frame(2,'delta',{text:'fixture answer'}),enc=new TextEncoder();
 for(const mode of ['good','duplicateLater','neverCloses','staleAtTerminal','noOwner']){
  let epoch=1,step=0,cancelled=false;
  const body=new ReadableStream({
   pull(c){if(step++===0)c.enqueue(enc.encode(prefix+terminal));else if(mode==='duplicateLater'){c.enqueue(enc.encode(terminal));c.close();}else if(mode!=='neverCloses')c.close();else return new Promise(()=>{});},
   cancel(){cancelled=true;}
  });
  const start=Date.now();
  const value=await streamFlowChat({gatewayUrl:'https://fixture.invalid',accessToken:'token',text:'fixture',...(mode!=='noOwner'&&{isCurrent:()=>epoch===1}),onEvent:e=>{if(mode==='staleAtTerminal'&&e.event==='completed')epoch=2;},fetchImpl:async()=>new Response(body,{headers:{'content-type':'text/event-stream','x-request-id':ID}})});
  assert.equal(value.text,'fixture answer');
  assert.equal(!!value.verifiedCompletion,mode==='good');
  if(mode==='neverCloses'){assert.ok(Date.now()-start<2000);assert.ok(cancelled);}
 }
});
