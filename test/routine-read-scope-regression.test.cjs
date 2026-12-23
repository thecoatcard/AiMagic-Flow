'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {withinUserRequest,preApprovalKind,createAutoApprovalPolicy}=require('../flow-auto-approval');
const {createComposioTools}=require('../flow-composio-tools');
const readCases=[
 ['GMAIL_LIST_EMAILS',{user_id:'me',max_results:5},'List my Gmail'],
 ['GMAIL_LIST_THREADS',{user_id:'me',max_results:5},'List my Gmail threads'],
 ['GMAIL_LIST_LABELS',{user_id:'me'},'List my Gmail labels'],
 ['GMAIL_FETCH_EMAILS',{user_id:'me',query:'in:inbox',include_payload:true,max_results:5},'Check my Gmail'],
 ['GMAIL_FETCH_EMAILS',{user_id:'me',query:'WANotifier',include_payload:true,max_results:5},'Check my Gmail for WANotifier'],
 ['NOTION_SEARCH_NOTION_PAGE',{query:'Java',page_size:10},'Create detailed notes on Java in my Notion'],
];
const negative=[
 ['GMAIL_LIST_EMAILS',{user_id:'other@example.net',max_results:5},'List my Gmail'],
 ['GMAIL_LIST_EMAILS',{user_id:'me',max_results:5},'Find Gmail emails from WANotifier'],
 ['GMAIL_LIST_THREADS',{user_id:'me',max_results:5},'Find Gmail threads from WANotifier'],
 ['GMAIL_LIST_THREADS',{user_id:'me',query:'other',max_results:5},'Find Gmail threads from WANotifier'],
 ['GMAIL_LIST_LABELS',{user_id:'me'},'Read my Gmail from WANotifier'],
 ['GMAIL_FETCH_EMAILS',{user_id:'me',query:'in:inbox',include_payload:true,max_results:11},'Check my Gmail'],
 ['GMAIL_FETCH_EMAILS',{user_id:'me',query:'in:inbox',include_payload:true,max_results:5},'Check my Gmail count'],
 ['GMAIL_FETCH_EMAILS',{user_id:'me',query:'other',include_payload:true,max_results:5},'Check my Gmail for WANotifier'],
 ['GMAIL_FETCH_EMAILS',{user_id:'me',query:'in:inbox',include_payload:true,max_results:5},'Do not check my Gmail'],
 ['GMAIL_FETCH_EMAILS',{user_id:'me',query:'password',include_payload:true,max_results:5},'Check my Gmail for password'],
 ['GMAIL_SEND_EMAIL',{user_id:'me',recipient_email:'a@example.net'},'Send my Gmail'],
 ['NOTION_SEARCH_NOTION_PAGE',{query:'Other',page_size:10},'Create detailed notes on Java in my Notion'],
 ['NOTION_SEARCH_NOTION_PAGE',{query:'Java',page_size:51},'Create detailed notes on Java in my Notion'],
 ['NOTION_SEARCH_NOTION_PAGE',{query:'Java',page_size:10,start_cursor:'x'},'Create detailed notes on Java in my Notion'],
];
function schemaFor(args){
 const properties=Object.fromEntries(Object.entries(args).map(([k,v])=>[k,{type:typeof v==='number'?'integer':typeof v}]));
 return {type:'object',properties,required:Object.keys(args),additionalProperties:false};
}
async function runFixture(source,tool,args,text,{connection='connected',readOnly=true}={}){
 const policy=createAutoApprovalPolicy({getAccount:()=> 'owner'});
 const dispatched=[],proofs=[];
 const schema=schemaFor(args),toolkit=tool.split('_')[0].toLowerCase();
 const request=async (route,opts={})=>{
  if(route.startsWith('/v1/composio/search'))return {items:[{tool,inputSchema:schema}]};
  if(route.startsWith('/v1/composio/tool-meta'))return {tool,version:'v1',readOnly,schemaStatus:'available',inputSchema:schema};
  if(route.startsWith('/v1/composio/toolkit-status'))return {toolkit,connectionState:connection,readConnectionMarker:'a'.repeat(64)};
  if(route==='/v1/composio/execute'){dispatched.push(opts.body);return {resultType:'completed',successful:true,data:{ok:true},readConnectionMarker:'a'.repeat(64)};}
  throw Error('unexpected route');
 };
 const tools=createComposioTools({request,isAppsAvailable:()=>true,apps:{isDisabled:()=>false},getAccount:()=> 'owner',getAccountLabel:()=> 'fixture',requestApproval:async proof=>{
  proofs.push(proof);
  return policy.shouldApprove(proof)?{decision:'approved',automatic:true}:{decision:'cancelled'};
 }});
 const ctx={chatId:'chat',readScopeId:'turn',source,userRequest:text,signal:new AbortController().signal,isUserRequestCurrent:()=>true};
 await tools.handle({name:'composio_search',id:'find',args:{query:toolkit+' read'}},ctx);
 const out=await tools.handle({name:'composio_propose_action',id:'act',args:{tool,arguments:args,summary:'fixture'}},ctx);
 return {out,proofs,dispatched};
}
test('verified self-mail reads and narrowly matched Notion note title search can be routine without write consent',()=>{
 for(const [op,args,text] of readCases)assert.equal(withinUserRequest(op,args,text,'read'),true,op+' '+text);
 for(const [op,args,text] of negative)assert.equal(withinUserRequest(op,args,text,'read'),false,op+' '+text);
});
test('same narrow reads run with no manual approval in typed and native Live tool adapters only when metadata/schema/owner proof succeeds',async()=>{
 for(const source of ['text','voice'])for(const [op,args,text]of readCases){
  const passed=await runFixture(source,op,args,text);
  assert.equal(passed.out.status,'done',source+' '+op);
  assert.equal(preApprovalKind(passed.proofs[0]),'verified_read',source+' '+op);
  assert.equal(passed.dispatched.length,1);
  const noOwner=await runFixture(source,op,args,text,{connection:'disconnected'});
  assert.equal(noOwner.dispatched.length,0);
  const noRead=await runFixture(source,op,args,text,{readOnly:false});
  assert.equal(noRead.dispatched.length,0);
 }
});
