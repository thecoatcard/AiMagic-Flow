'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHash}=require('node:crypto');
const {streamFlowChat,fetchFlowRecoveryStatus}=require('../gateway-client');
const id=randomUUID(),key=randomUUID(),endpoint='https://fixture.invalid',text='Fixture output';
const event=(n,kind,data,requestId=id)=>'id: '+n+'\nevent: '+kind+'\ndata: '+JSON.stringify({event_id:n,request_id:requestId,...data})+'\n\n';
const started=event(1,'started',{model_used:'text_fast'}),delta=event(2,'delta',{text});
const proof={version:1,kind:'text',digest:createHash('sha256').update(JSON.stringify([id,2,text])+'\n').digest('hex'),event_count:2,byte_count:Buffer.byteLength(text)};
const finish=event(3,'completed',{state:'SUCCEEDED',output_proof:proof});
function setup(frames,{preflightCode='RECOVERY_UNAVAILABLE',preflightStatus=404,existing=null,prepare=true,current=true}={}){
 const calls=[],chunks=[],durableFrames=[],prepared=[];
 const options={gatewayUrl:endpoint,accessToken:'synthetic-token',text:'Prompt',idempotencyKey:key,
  recovery:{version:1,isCurrent:()=>current,onPrepared:async p=>{prepared.push(p);return prepare;},onFrame:async f=>{durableFrames.push(f);return true;}},
  onChunk:t=>chunks.push(t),fetchImpl:async(url,init)=>{
   calls.push({url,method:init.method,headers:init.headers,body:init.body,redirect:init.redirect});
   if(init.method==='GET')return Response.json(existing??{code:preflightCode},{status:preflightStatus});
   return new Response(frames.join(''),{headers:{'content-type':'text/event-stream','x-flow-recovery':'1','x-request-id':id}});
  }};
 return {options,calls,chunks,durableFrames,prepared};
}
test('negotiated recovery persists exact request before dispatch, validates duplicate ordered frames and terminal digest',async()=>{
 const f=setup([started,delta,delta,finish]);const r=await streamFlowChat(f.options);
 assert.equal(r.text,text);assert.deepEqual(r.recoveryProof,proof);assert.equal(f.chunks.length,1);assert.equal(f.durableFrames.length,3);
 assert.equal(f.calls.length,2);assert.equal(f.calls[0].method,'GET');assert.equal(f.calls[1].method,'POST');assert.equal(f.prepared[0].idempotencyKey,key);
 assert.equal(f.calls[1].headers['X-Flow-Recovery'],'1');assert.ok(f.calls.every(call=>call.redirect==='error'));assert.equal(f.calls[0].headers['X-Flow-Request-Digest'],f.prepared[0].payloadDigest);
});
test('conflicting, gapped and foreign frames never publish a complete answer or duplicate delta',async()=>{
 for(const frames of [[started,delta,event(2,'delta',{text:'different'}),finish],[started,event(3,'delta',{text}),finish],[started,event(2,'delta',{text},randomUUID()),finish],[started,delta,event(3,'completed',{state:'SUCCEEDED',output_proof:{...proof,digest:'b'.repeat(64)}})],[started,delta]]){
  const f=setup(frames);await assert.rejects(streamFlowChat(f.options),/sequence|identity|conflict|digest|final response|interrupted/i);assert.equal(f.calls.filter(c=>c.method==='POST').length,1);assert.ok(f.chunks.length<=1);
 }
});
test('without fresh bound support, durable prepare, or when an earlier receipt exists, no model POST',async()=>{
 for(const opts of [{preflightCode:'NOT_FOUND'},{prepare:false},{current:false},{preflightStatus:200,existing:{version:1,request_id:id,state:'SUCCEEDED',operation:'flow_chat',output_proof:proof,usage:null}}]){
  const f=setup([started,delta,finish],opts);await assert.rejects(streamFlowChat(f.options));assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
 }
});
test('status receipt lookup is exact immutable-key metadata request and rejects wrong request identity',async()=>{
 const args={gatewayUrl:endpoint,accessToken:'token',idempotencyKey:key,payloadDigest:'b'.repeat(64),requestId:id};
 const receipt={version:1,request_id:id,operation:'flow_chat',state:'SUCCEEDED',output_proof:proof,usage:null};
 const result=await fetchFlowRecoveryStatus({...args,fetchImpl:async(url,init)=>{assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.headers['X-Flow-Request-Id'],id);return Response.json(receipt);}});
 assert.equal(result.request_id,id);await assert.rejects(fetchFlowRecoveryStatus({...args,fetchImpl:async()=>Response.json({...receipt,request_id:randomUUID()})}),/identity/i);
});
test('complete local verified text frames recover only from exact authoritative digest; missing content stays unavailable',async()=>{
 const {recoverFlowText}=require('../gateway-client');const f=setup([started,delta,finish]);await streamFlowChat(f.options);
 const status={version:1,request_id:id,state:'SUCCEEDED',operation:'flow_chat',output_proof:proof,usage:{total_tokens:12}};
 const frames=f.durableFrames.slice(0,-1);
 assert.equal(recoverFlowText({requestId:id,status,frames}).text,text);
 for(const bad of [[],frames.slice(0,1),[frames[0],{...frames[1],text:'different'}],[{...frames[0],eventId:2},frames[1]]])
  assert.equal(recoverFlowText({requestId:id,status,frames:bad}),null);
 assert.equal(recoverFlowText({requestId:id,status:{...status,output_proof:null},frames}),null);
});

test('recovery GET/POST rejects redirect and never retries bearer or request body to another origin',async()=>{
 for(const phase of ['GET','POST']){
  const f=setup([started,delta,finish]);const calls=[];
  f.options.fetchImpl=async(url,init)=>{calls.push({url,method:init.method});assert.equal(init.redirect,'error');
   if(init.method===phase)throw new TypeError('redirect disallowed');
   return Response.json({code:'RECOVERY_UNAVAILABLE'},{status:404});
  };
  await assert.rejects(streamFlowChat(f.options),/redirect disallowed/);
  assert.equal(calls.length,phase==='GET'?1:2);assert.ok(calls.every(call=>call.url.startsWith(endpoint)));
 }
});
