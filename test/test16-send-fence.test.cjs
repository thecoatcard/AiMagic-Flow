'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {vault}=require('../flow-vault');
const {createComposioTools,createWriteAttemptFence,createReviewedDraftStore}=require('../flow-composio-tools');
const {syntheticReviewedClient}=require('./reviewed-action-fixture.cjs');
const DRAFT='GMAIL_CREATE_EMAIL_DRAFT',SEND='GMAIL_SEND_EMAIL',SEND_DRAFT='GMAIL_SEND_DRAFT';
const args={recipient_email:'recipient@example.test',subject:'Synthetic',body:'Fixture',extra_recipients:['cc@example.test'],is_html:false,include_signature:false};
const str={type:'string'},bool={type:'boolean'};
const inputSchema={type:'object',properties:{recipient_email:str,subject:str,body:str,extra_recipients:{type:'array',items:str},is_html:bool,include_signature:bool},required:['recipient_email','subject','body']};
const draftSchema={type:'object',properties:{draft_id:str,user_id:str},required:['draft_id']};
const adapter=()=>{const map=new Map();return {map,get:key=>map.get(key)??null,put:(key,val)=>map.set(key,JSON.parse(JSON.stringify(val))),remove:key=>map.delete(key)};};
function fixture({draftStore,writeFence,approval,execute,version='v1'}={}){
 const calls=[],cards=[],executionOptions=[];
 const reviewClient=syntheticReviewedClient({execute:async input=>{const body={tool:input.tool,arguments:input.args};calls.push(body);executionOptions.push({noAuthRetry:true});return execute?execute(body):{successful:true,resultType:'completed'};}});
 const tools=createComposioTools({apps:{isDisabled:()=>false},getAccount:()=> 'owner-a',draftStore,writeFence,
  reviewClient,
  requestApproval:async proof=>{cards.push(proof);return approval?approval(proof):{decision:'approved'};},
  request:async (url,opts)=>{
   if(url.startsWith('/v1/composio/search'))return {results:[{primaryToolSlugs:[DRAFT,SEND,SEND_DRAFT]}],toolSchemas:{[DRAFT]:{inputSchema},[SEND]:{inputSchema},[SEND_DRAFT]:{inputSchema:draftSchema}}};
   if(url.startsWith('/v1/composio/tool-meta')){
    const tool=new URL('http://local'+url).searchParams.get('tool');
    return {tool,readOnly:false,version:typeof version==='function'?version(tool):version,schemaStatus:'available',inputSchema:tool===SEND_DRAFT?draftSchema:inputSchema};
   }
   if(url==='/v1/composio/execute')throw Error('Legacy mutation dispatch forbidden in fixture');
   throw Error('Unexpected fixture route');
  }});
 const ctx=(chatId,userRequest='Send an email to recipient@example.test with subject Synthetic and body Fixture.',conversationId=chatId)=>({chatId,userRequest,conversationId,signal:new AbortController().signal});
 const search=()=>tools.handle({id:'search',name:'composio_search',args:{query:'Gmail send email'}},ctx('search'));
 const run=(tool,fields,context)=>tools.handle({id:crypto.randomUUID(),name:'composio_propose_action',args:{tool,arguments:fields}},context);
 return {calls,cards,ctx,search,run,executionOptions};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('two approved chats cannot both dispatch even when the first completes before the second review resolves',async()=>{
 for(const firstCompletes of [false,true]){
  const shared=adapter(),approvals=[],pendingExecute=[];
  const f=fixture({writeFence:createWriteAttemptFence({store:shared}),approval:()=>new Promise(resolve=>approvals.push(resolve)),
   execute:()=>new Promise(resolve=>pendingExecute.push(resolve))});
  await f.search();
  const p1=f.run(SEND,args,f.ctx('one')),p2=f.run(SEND,args,f.ctx('two'));
  await flush();assert.equal(approvals.length,2);
  approvals[0]({decision:'approved'});await flush();assert.equal(f.calls.length,1);
  if(firstCompletes){pendingExecute[0]({successful:true,resultType:'completed'});assert.equal((await p1).status,'done');}
  approvals[1]({decision:'approved'});const second=await p2;
  assert.equal(second.reason,'write_fenced');assert.equal(f.calls.length,1);
  if(!firstCompletes){pendingExecute[0]({successful:true,resultType:'completed'});assert.equal((await p1).status,'done');}
  const third=await f.run(SEND,args,f.ctx('three'));assert.equal(third.reason,'write_fenced');assert.equal(approvals.length,2);
 }
});

test('failed or silently dropped storage claim and malformed records prevent dispatch',async()=>{
 for(const mutate of [
  store=>{store.get=()=>{throw Error('unavailable');};},
  store=>{store.get=()=>({checkpoint:{blocked:true}});},
  store=>{store.put=()=>{throw Error('disk full');};},
  store=>{store.put=()=>{};},
  store=>{const prior=store.put;store.put=(k,v)=>prior(k,{...v,claimId:'wrong'});},
 ]){
  const store=adapter();mutate(store);
  const f=fixture({writeFence:createWriteAttemptFence({store})});
  await f.search();const result=await f.run(SEND,args,f.ctx('one'));
  assert.equal(result.status,'not_run');assert.equal(result.reason,'secure_storage_unavailable');assert.equal(f.calls.length,0);
 }
});

test('actual strict vault read distinguishes absent/unavailable/corrupt and retains pending across new instances',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'send-fence-fixture-'));
 let enabled=true,owner='owner-a';
 const key=crypto.randomBytes(32);
 const codec={isEncryptionAvailable:()=>enabled,encryptString:value=>{const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(value,'utf8'),c.final(),c.getAuthTag()]);},
  decryptString:data=>{const d=crypto.createDecipheriv('aes-256-gcm',key,data.subarray(0,12));d.setAuthTag(data.subarray(data.length-16));return Buffer.concat([d.update(data.subarray(12,data.length-16)),d.final()]).toString('utf8');}};
 const makeStore=()=>{const v=vault({root,owner:()=>owner,crypto:codec});return {
  get:k=>v.get('task','wf:'+k,{strict:true}),put:(k,val)=>v.put('task','wf:'+k,val,{strict:true}),remove:k=>v.remove('task','wf:'+k,{strict:true})};};
 try{
  const info={account:'owner-a',tool:SEND,chatId:'first',exactArgs:args};
  const first=createWriteAttemptFence({store:makeStore()});assert.equal(first.check(info),null);
  const claim=first.claim(info);assert.equal(claim.ok,true);
  const restarted=createWriteAttemptFence({store:makeStore()});assert.equal(restarted.check(info).status,'pending');
  assert.equal(restarted.claim(info).ok,false);
  enabled=false;assert.throws(()=>restarted.check(info),/storage/i);enabled=true;
  owner='owner-b';assert.equal(createWriteAttemptFence({store:makeStore()}).check({...info,account:'owner-b'}),null);owner='owner-a';
  const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
  const record=path.join(root,digest(owner),'task-'+digest(JSON.stringify([owner,'task','wf:'+claim.entry.actionKey]))+'.bin');
  fs.writeFileSync(record,Buffer.from('corrupt fixture'));
  const f=fixture({writeFence:createWriteAttemptFence({store:makeStore()})});
  await f.search();const result=await f.run(SEND,args,f.ctx('restart'));
  assert.equal(result.reason,'secure_storage_unavailable');assert.equal(f.calls.length,0);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('reviewed draft binds every relevant field and provider ID/version, blocks vague unbound send and cross-route replay',async()=>{
 const draft=createReviewedDraftStore({store:adapter()}),fence=createWriteAttemptFence({store:adapter()});
 const f=fixture({draftStore:draft,writeFence:fence});
 await f.search();
 const create=await f.run(DRAFT,args,f.ctx('draft','Prepare a draft.','conv'));assert.equal(create.status,'done');
 assert.equal(draft.get('owner-a','conv'),null);assert.match(create.message,/cannot safely continue/i);
 // The secure server receipt no longer contains a verified draft reference.
 // Seed a historical, explicitly verified fixture only to exercise the retained local binding/fence invariants.
 draft.save({account:'owner-a',conversationId:'conv',args,draftId:'draft-fixture-id',schemaVersion:'v1'});
 for(const [changed,field] of [[{...args,extra_recipients:['other@example.test']},'extra_recipients'],[{...args,is_html:true},'is_html'],[{...args,include_signature:true},'include_signature']]){
  const r=await f.run(SEND,changed,f.ctx('drift','Fine send it','conv'));assert.equal(r.reason,'draft_mismatch');assert.ok(r.mismatchedFields.includes(field));
 }
 const wrong=await f.run(SEND_DRAFT,{draft_id:'arbitrary-id'},f.ctx('draft-send','Fine send it','conv'));assert.equal(wrong.reason,'draft_mismatch');
 const stale=fixture({draftStore:draft,writeFence:fence,version:'v2'});await stale.search();
 assert.ok((await stale.run(SEND,args,stale.ctx('stale','Fine send it','conv'))).mismatchedFields.includes('schemaVersion'));
 const noBinding=await f.run(SEND,args,f.ctx('missing','Fine send it','unbound'));assert.equal(noBinding.reason,'draft_unverified');
 const noId=createReviewedDraftStore({store:adapter()});noId.save({account:'owner-a',conversationId:'conv',args,schemaVersion:'v1'});
 const absent=fixture({draftStore:noId});await absent.search();
 assert.equal((await absent.run(SEND_DRAFT,{draft_id:'arbitrary-id'},absent.ctx('missing-id','Fine send it','conv'))).reason,'draft_mismatch');
 const exact=await f.run(SEND_DRAFT,{draft_id:'draft-fixture-id'},f.ctx('approved','Fine send it','conv'));assert.equal(exact.status,'done');
 assert.equal(f.cards.at(-1).forceManual,true);
 const replay=await f.run(SEND,args,f.ctx('alternate','Fine send it','conv'));assert.equal(replay.reason,'write_fenced');
 const other=await f.run(SEND,args,f.ctx('separate'));assert.equal(other.reason,'write_fenced');
 assert.equal(f.calls.length,2);
 const fresh={...args,subject:'Distinct subject',body:'Distinct content'};
 const explicit=await f.run(SEND,fresh,f.ctx('fresh-distinct','Send a new email to recipient@example.test with subject Distinct subject and body Distinct content.','conv'));
 assert.equal(explicit.status,'done');assert.equal(f.cards.at(-1).forceManual,true);assert.equal(f.calls.length,3);
});

test('reviewed draft changes while approval is open and post-dispatch storage failure stays fenced',async()=>{
 const drafts=createReviewedDraftStore({store:adapter()}),store=adapter(),writeFence=createWriteAttemptFence({store});
 drafts.save({account:'owner-a',conversationId:'conv',args,draftId:'id-a',schemaVersion:'v1'});
 let approve;
 const f=fixture({draftStore:drafts,writeFence,approval:()=>new Promise(resolve=>approve=resolve)});
 await f.search();const sending=f.run(SEND,args,f.ctx('send','Fine send it','conv'));await flush();
 drafts.save({account:'owner-a',conversationId:'conv',args:{...args,body:'Different'},draftId:'id-b',schemaVersion:'v1'});
 approve({decision:'approved'});assert.equal((await sending).reason,'draft_mismatch');assert.equal(f.calls.length,0);
 const broken=fixture({writeFence,execute:()=>{store.put=()=>{throw Error('write failed after dispatch');};throw new TypeError('network lost');}});
 await broken.search();const result=await broken.run(SEND,args,broken.ctx('fresh'));
 assert.equal(result.status,'unknown');assert.equal(result.verification.autoReplayAllowed,false);
 const restarted=fixture({writeFence:createWriteAttemptFence({store})});await restarted.search();
 assert.equal((await restarted.run(SEND,args,restarted.ctx('retry'))).reason,'write_fenced');assert.equal(restarted.calls.length,0);
});


test('explicit provider failure still leaves an uncertain transmission fence and default hold survives 16 minutes',async()=>{
 let time=0;
 const store=adapter(),f=fixture({writeFence:createWriteAttemptFence({store,now:()=>time}),execute:()=>({successful:false,resultType:'failed'})});
 await f.search();const failed=await f.run(SEND,args,f.ctx('send'));
 assert.equal(failed.status,'unknown');assert.equal(failed.verification.autoReplayAllowed,false);
 time=16*60_000;
 const restarted=fixture({writeFence:createWriteAttemptFence({store,now:()=>time})});await restarted.search();
 assert.equal((await restarted.run(SEND,args,restarted.ctx('other'))).reason,'write_fenced');
 assert.equal(restarted.calls.length,0);
});


test('a superseded manual review never dispatches a send',async()=>{
 let current=true,approve;
 const f=fixture({approval:()=>new Promise(resolve=>approve=resolve)});
 await f.search();
 const context={...f.ctx('superseded'),isUserRequestCurrent:()=>current};
 const pending=f.run(SEND,args,context);await flush();assert.equal(f.cards.length,1);
 current=false;approve({decision:'approved'});assert.equal((await pending).reason,'cancelled');
 assert.equal(f.calls.length,0);
});


test('normalized secondary claims block case, whitespace, recipient aliases and optional default drift across restart',async()=>{
 const shared=adapter(),original={recipient_email:'Recipient@Example.Test',subject:'Synthetic  Subject ',body:'Fixture\r\nBody  ',extra_recipients:['CC@Example.Test'],is_html:false};
 const first=fixture({writeFence:createWriteAttemptFence({store:shared}),execute:()=>{throw new TypeError('connection lost');}});
 await first.search();
 assert.equal((await first.run(SEND,original,first.ctx('first'))).status,'unknown');
 assert.equal(first.executionOptions[0].noAuthRetry,true);
 const restarted=fixture({writeFence:createWriteAttemptFence({store:shared})});await restarted.search();
 for(const variant of [
  {...original,recipient_email:' recipient@example.test ',subject:' synthetic subject',body:'Fixture\nBody',extra_recipients:[' cc@example.test '],include_signature:null},
  {recipient_email:'recipient@example.test',subject:'Synthetic Subject',body:'Fixture\nBody',extra_recipients:null,is_html:null,include_signature:false},
  {to:'recipient@example.test',subject:'SYNTHETIC SUBJECT',body:'Fixture\nBody',cc:'cc@example.test'},
 ]){
  const result=await restarted.run(SEND,variant,restarted.ctx('near-duplicate'));
  assert.equal(result.reason,'write_fenced',JSON.stringify(result));
  assert.equal(result.verification.autoReplayAllowed,false);
 }
 assert.equal(restarted.calls.length,0);assert.equal(restarted.cards.length,0);
 const distinct={...original,body:'Genuinely different content'};
 assert.equal((await restarted.run(SEND,distinct,restarted.ctx('different'))).status,'done');
 assert.equal(restarted.cards.length,1);assert.equal(restarted.cards[0].forceManual,true);
});

test('a near-duplicate confirmed send is not described as an exact match',async()=>{
 const shared=adapter(),f=fixture({writeFence:createWriteAttemptFence({store:shared})});
 await f.search();assert.equal((await f.run(SEND,args,f.ctx('original'))).status,'done');
 const repeat=await f.run(SEND,{...args,recipient_email:' RECIPIENT@EXAMPLE.TEST '},f.ctx('duplicate'));
 assert.equal(repeat.reason,'write_fenced');assert.match(repeat.message,/similar recent send was confirmed/i);
 assert.equal(f.calls.length,1);
});

test('no dispatch replay after ambiguous provider 429, 422, 400 or 401; exact broker preflight may release',async()=>{
 const failure=(status,code)=>Object.assign(Error('synthetic provider error'),{status,code});
 for(const [status,code] of [[429,'COMPOSIO_LIMIT'],[422,'COMPOSIO_ACTION_REJECTED'],[400,'GATEWAY_ERROR'],[401,'UNAUTHORIZED'],[403,'FORBIDDEN']]){
  const shared=adapter(),first=fixture({writeFence:createWriteAttemptFence({store:shared}),execute:()=>{throw failure(status,code);}});
  await first.search();const result=await first.run(SEND,args,first.ctx('first'));
  assert.equal(result.status,'unknown',JSON.stringify(result));assert.equal(result.verification.autoReplayAllowed,false);
  assert.equal(first.executionOptions[0].noAuthRetry,true);
  const retry=fixture({writeFence:createWriteAttemptFence({store:shared})});await retry.search();
  assert.equal((await retry.run(SEND,{...args,recipient_email:' RECIPIENT@EXAMPLE.TEST '},retry.ctx('retry'))).reason,'write_fenced');
  assert.equal(retry.calls.length,0);
 }
 const shared=adapter(),first=fixture({writeFence:createWriteAttemptFence({store:shared}),execute:()=>({status:'server-not-dispatched',reason:'connection_required',message:'The synthetic ledger confirmed predispatch denial.'})});
 await first.search();const blocked=await first.run(SEND,args,first.ctx('first'));
 assert.equal(blocked.status,'not_run');assert.equal(blocked.reason,'connection_required');
 const fresh=fixture({writeFence:createWriteAttemptFence({store:shared})});await fresh.search();
 assert.equal((await fresh.run(SEND,args,fresh.ctx('fresh'))).status,'done');
 assert.equal(fresh.cards.length,1);assert.equal(fresh.cards[0].forceManual,true);
 const main=fs.readFileSync(path.join(__dirname,'..','main.js'),'utf8');
 assert.match(main,/request: connectedHost\.request/);
 const host=fs.readFileSync(path.join(__dirname,'..','flow-private-connected-host.js'),'utf8');
 assert.match(host,/const refresh=verb==='GET'&&!noAuthRetry\?async/);
 assert.match(host,/onUnauthorizedRefresh:refresh/);
});
