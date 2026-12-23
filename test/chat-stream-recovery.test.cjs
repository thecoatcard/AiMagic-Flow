'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chatFailureMessage,resolveChatOutcome}=require('../chat-error-policy');
const {fetchFlowRequestStatus}=require('../gateway-client');
const ID='11111111-1111-4111-8111-111111111111';
const partial=()=>({code:'OUTCOME_UNKNOWN',requestId:ID,partialText:'The transaction must be atomic.',textResumeAllowed:true});
test('ambiguous text-only stream verifies one scoped GET and offers an explicit continuation, not a POST',async()=>{
 const calls=[];const error=partial();
 await resolveChatOutcome(error,{lookup:(requestId,signal)=>fetchFlowRequestStatus({gatewayUrl:'https://gateway.example.test',accessToken:'fixture-token',requestId,signal,fetchImpl:async(url,init)=>{calls.push({url,method:init.method,body:init.body,headers:init.headers});return Response.json({request_id:ID,operation:'flow_chat',state:'UNRESOLVED'});}})});
 assert.equal(error.verifiedState,'UNRESOLVED');assert.equal(calls.length,1);assert.equal(calls[0].method,'GET');assert.equal(calls[0].body,undefined);assert.equal(calls[0].headers['Idempotency-Key'],undefined);assert.ok(calls[0].url.endsWith('/v1/ai/requests/'+ID));
 const result=chatFailureMessage(error,'raw');assert.equal(result.resumeSafe,true);assert.equal(result.retrySafe,true);assert.match(result.message,/new text-only request/);
});
test('confirmed pending status blocks all automatic retry or continuation hints',async()=>{
 const error=partial();await resolveChatOutcome(error,{lookup:async()=>({request_id:ID,operation:'flow_chat',state:'DISPATCHING'})});
 const result=chatFailureMessage(error,'raw');assert.equal(result.retrySafe,false);assert.equal(result.resumeSafe,undefined);assert.match(result.message,/still running/);
});
test('same-account terminal status distinguishes success receipt from missing content, not success UI',async()=>{
 for(const state of ['FAILED','CANCELLED','SUCCEEDED']){
  const error=partial();await resolveChatOutcome(error,{lookup:async()=>({request_id:ID,operation:'flow_chat',state})});
  const result=chatFailureMessage(error,'raw');assert.equal(result.resumeSafe,true);assert.match(result.message,/complete answer/);assert.match(result.message,/not repeated/);
 }
});
test('never trust mismatched ids, wrong operation, malformed status or unavailable receipts',async()=>{
 for(const status of [{request_id:'22222222-2222-4222-8222-222222222222',operation:'flow_chat',state:'SUCCEEDED'},{request_id:ID,operation:'flow_speak',state:'SUCCEEDED'},{request_id:123,operation:'flow_chat',state:'SUCCEEDED'},{request_id:ID,operation:'flow_chat',state:'INVALID'},null]){
  const e=partial();await resolveChatOutcome(e,{lookup:async()=>status});assert.equal(e.verifiedState,undefined);
 }
 const error=partial();await resolveChatOutcome(error,{lookup:async()=>{throw Error('offline')}});assert.equal(error.verifiedState,undefined);
});
test('a cancelled status lookup never changes terminal or resume state even if it resolves later',async()=>{
 const controller=new AbortController();const error=partial();let late;const promise=resolveChatOutcome(error,{signal:controller.signal,lookup:()=>new Promise(resolve=>{late=resolve})});await new Promise(resolve=>setImmediate(resolve));controller.abort();await promise;late({request_id:ID,operation:'flow_chat',state:'SUCCEEDED'});assert.equal(error.verifiedState,undefined);
});
test('unknown write, attachment, empty response and caller abort do not get a text resume option',async()=>{
 assert.equal(chatFailureMessage(partial(),'raw',true).retrySafe,false);assert.equal(chatFailureMessage(partial(),'raw',true).resumeSafe,undefined);
 assert.equal(chatFailureMessage({...partial(),textResumeAllowed:false},'raw').resumeSafe,undefined);assert.equal(chatFailureMessage({...partial(),partialText:''},'raw').resumeSafe,undefined);
 let calls=0;const controller=new AbortController();controller.abort();await resolveChatOutcome(partial(),{signal:controller.signal,lookup:async()=>{calls++}});await resolveChatOutcome({...partial(),requestId:'not-an-id'},{lookup:async()=>{calls++}});assert.equal(calls,0);
 const main=fs.readFileSync(require.resolve('../main.js'),'utf8');const renderer=fs.readFileSync(require.resolve('../renderer.js'),'utf8');
 assert.match(main,/!unsafeReplay&&!documentAttachments&&!images\.length/);assert.match(main,/resolveChatOutcome\(e,\{signal:controller\.signal/);assert.match(main,/continuation\?\.mode==='text_only'/);assert.match(renderer,/inputEl\.value=resumeSafe&&!chatLastHadFiles\?'Continue':chatLastPrompt/);
});
