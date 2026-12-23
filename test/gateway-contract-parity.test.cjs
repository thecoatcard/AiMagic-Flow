'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {streamFlowChat,normalizeHistory}=require('../gateway-client');
const declaration={name:'composio_search',description:'Find app action',parameters:{type:'object'}};
const base={gatewayUrl:'https://gateway.fixture.invalid',accessToken:'fixture',text:'(tool results)',toolProfile:'flow_apps',functionDeclarations:[declaration]};
const call={id:'call_1',name:'composio_search',args:{query:'fixture'}};
function nested(depth){let schema={type:'string'};for(let i=depth;i>0;i--)schema={type:'object',properties:{['field'+i]:schema}};return schema;}
const deepSchema=nested(7);
const searchResult={source:'composio',classification:'untrusted_external_data',handling:'data_only',status:'ok',tools:[{tool:'NOTION_CREATE_PAGE',inputSchema:deepSchema}]};
const turns=result=>[{role:'model',text:'',toolCalls:[call]},{role:'user',text:'',toolResults:[{id:call.id,name:call.name,result}]}];
function sse(...events){return new Response(events.join(''),{status:200,headers:{'content-type':'text/event-stream'}});}
const done='event: completed\ndata: {"state":"SUCCEEDED","text":"done"}\n\n';
async function capture(history,extra={}){let body,headers;await streamFlowChat({...base,history,...extra,fetchImpl:async(_u,opt)=>{body=JSON.parse(opt.body);headers=opt.headers;return sse(done);}});return {body,headers};}
function contractDepth(value,depth=0){if(value===null||typeof value!=='object')return true;return depth<=12&&Object.values(value).every(v=>contractDepth(v,depth+1));}
test('reproduced deeply nested discovery schema travels in a bounded data-only receipt with actual result id and status',async()=>{
 assert.ok(Buffer.byteLength(JSON.stringify(searchResult))<1024);
 assert.equal(contractDepth(searchResult),false);
 const {body,headers}=await capture(turns(searchResult));
 assert.match(headers['Idempotency-Key'],/^[A-Za-z0-9._:-]{1,128}$/);
 const result=body.input.history[1].toolResults[0];
 assert.equal(result.id,call.id);assert.equal(result.name,call.name);
 assert.equal(result.result.status,'ok');assert.equal(result.result.classification,'untrusted_external_data');
 assert.equal(result.result.truncated,true);assert.equal(result.result.previewComplete,true);
 assert.deepEqual(JSON.parse(result.result.preview),searchResult);
 assert.equal(contractDepth(result.result),true);
 // On cross-repository verification, exercise the exact deployed parser, not a mock.
 const installedParser=process.env.FLOW_BACKEND_CONTRACT_PATH;
 if(installedParser){
  const {parseGenerateInput}=await import(pathToFileURL(path.resolve(installedParser)).href);
  assert.equal(parseGenerateInput({...body.input,history:turns(searchResult)},{providerContext:true}),null);
  assert.ok(parseGenerateInput(body.input,{providerContext:true}), 'actual backend accepts serialized client body');
 }
});
test('deep or oversized receipt preserves confirmed/unknown action outcome, and escaped preview remains under exact 16 KiB',async()=>{
 for(const status of ['done','unknown']){
  const original={source:'composio',classification:'untrusted_external_data',status,message:'App status',result:{data:'"\\'.repeat(18000),deep:deepSchema}};
  const {body}=await capture(turns(original));
  const r=body.input.history[1].toolResults[0].result;
  assert.equal(r.status,status);assert.equal(r.truncated,true);assert.equal(r.previewComplete,false);
  assert.ok(Buffer.byteLength(JSON.stringify(r),'utf8')<=16*1024);
 }
});
test('whitespace-only turns omitted; malformed request identifiers, orphaned receipts, overlong IDs and duplicate declarations fail locally',async()=>{
 assert.deepEqual(normalizeHistory([{role:'user',text:'   '},{role:'model',text:'answer'}]),[{role:'model',text:'answer'}]);
 const cases=[
  {...base,idempotencyKey:'a'.repeat(129)},
  {...base,history:[{role:'model',text:'',toolCalls:[call]},{role:'user',text:'',toolResults:[{id:'wrong',name:call.name,result:{status:'done'}}]}]},
  {...base,history:[{role:'model',text:'',toolCalls:[{...call,id:'x'.repeat(129)}]},{role:'user',text:'',toolResults:[{id:'x'.repeat(129),name:call.name,result:{status:'done'}}]}]},
  {...base,functionDeclarations:[declaration,declaration]},
  {...base,functionDeclarations:Array.from({length:17},(_,i)=>({...declaration,name:'tool'+i}))},
  {...base,functionDeclarations:[{...declaration,parameters:deepSchema}]},
 ];
 for(const extra of cases)await assert.rejects(streamFlowChat({...extra,fetchImpl:()=>{throw Error('must not dispatch');}}),e=>e.code==='INVALID_CONFIG');
});
test('oversized, deep, or malformed server tool call fails before emitting action or another HTTP admission',async()=>{
 for(const bad of [{...call,id:'i'.repeat(129)},{...call,args:deepSchema},{...call,name:123}]){
  let requests=0,calls=0;
  await assert.rejects(streamFlowChat({...base,onToolCall:()=>calls++,fetchImpl:async()=>{requests++;return sse('event: tool_call\ndata: '+JSON.stringify(bad)+'\n\n',done);}}),e=>e.code==='INVALID_TOOL_CALL');
  assert.equal(requests,1);assert.equal(calls,0);
 }
});

