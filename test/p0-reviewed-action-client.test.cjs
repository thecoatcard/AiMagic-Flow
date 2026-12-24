'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const { generateKeyPairSync,sign,verify,randomBytes,randomUUID }=require('node:crypto');
const { createReviewedActionClient }=require('../flow-reviewed-action-client');
const { createComposioTools,createWriteAttemptFence }=require('../flow-composio-tools');
const BASE='/v2/composio/actions',ORIGIN='https://approved-review.example.invalid';
const ACCOUNT='a'.repeat(24),SEND='GMAIL_SEND_EMAIL',DRAFT='GMAIL_CREATE_EMAIL_DRAFT';
const args={recipient_email:'fixture@example.invalid',subject:'Synthetic',body:'Fixture only'};
const schema={type:'object',properties:{recipient_email:{type:'string'},subject:{type:'string'},body:{type:'string'}},required:['recipient_email','subject','body']};
function fixture({origin=ORIGIN,reviewUrl,executeError=false,terminal='SUCCEEDED',approve=true,wrongStatus=false,delayedOpen}={}){
  let clock=Date.now(),lease=newLease(),current=true,opened=0,executeCount=0,actionId,expiry,state='PROPOSED',reason;
  const calls=[],keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),challenge=randomBytes(32);
  function newLease(){return {issuer:'https://gateway.example.invalid',accountId:ACCOUNT,installationId:randomUUID(),epoch:1,signal:new AbortController().signal};}
  const approvalSignature=()=>sign('sha256',challenge,keys.privateKey);
  const independentReview=proof=>{if(verify('sha256',challenge,keys.publicKey,proof))state='APPROVED';};
  const request=async(path,opts={})=>{
    calls.push({path,...opts});
    assert.equal(opts.noAuthRetry,true);assert.equal(opts.ownerLease,lease);
    if(path===BASE+'/prepare'){
      actionId=randomUUID();expiry=new Date(clock+5*60_000).toISOString();
      assert.deepEqual(Object.keys(opts.body).sort(),['arguments','clientActionId','tool']);
      return {actionId,expiresAt:expiry,state:'PROPOSED',reviewUrl:reviewUrl?.(actionId)||ORIGIN+BASE+'/review/'+actionId};
    }
    if(path===BASE+'/'+actionId+'/status')return {actionId:wrongStatus?randomUUID():actionId,expiresAt:expiry,state,...(reason&&{reason})};
    if(path===BASE+'/'+actionId+'/cancel'){state='CANCELLED';return {actionId,expiresAt:expiry,state};}
    if(path===BASE+'/'+actionId+'/execute'){
      executeCount++;assert.equal(opts.body,undefined);assert.equal(state,'APPROVED');
      state=terminal;reason=state==='SUCCEEDED'?'verified_completed':state==='NOT_DISPATCHED'?'broker_preflight':'outcome_uncertain';
      if(executeError)throw Object.assign(Error('fixture lost acknowledgement'),{status:502});
      return {actionId,expiresAt:expiry,state,reason};
    }
    throw Error('Unexpected reviewed action path');
  };
  const client=createReviewedActionClient({request,getOwnerLease:()=>lease,isOwnerCurrent:l=>current&&l===lease,trustedReviewOrigin:origin,
    openReview:async (url,ownerLease,canOpen)=>{assert.equal(ownerLease,lease);if(delayedOpen)await delayedOpen();if(!canOpen())return false;opened++;assert.equal(url,ORIGIN+BASE+'/review/'+actionId);if(approve)independentReview(approvalSignature());},
    now:()=>clock,pollIntervalMs:1,maxPolls:3,sleep:async()=>{clock+=1;}});
  const reserve=(tool=SEND,account=ACCOUNT,guard=()=>true,signal)=>client.reserve({tool,args,account,guard,signal});
  const begin=ticket=>client.begin(ticket,{decision:'approved'});
  return {client,reserve,begin,calls,request,get opened(){return opened;},get executeCount(){return executeCount;},
    switchSameAccount(){lease=newLease();},invalidate(){current=false;},independentReview};
}
test('without independent review origin no action proposal or legacy write can start',()=>{
  const f=fixture({origin:''});
  assert.equal(f.reserve(),null);assert.equal(f.client.available(SEND,ACCOUNT),false);assert.equal(f.calls.length,0);
  assert.equal(fixture().reserve('GMAIL_REPLY_TO_THREAD'),null);
});
test('manual local review can only open exact trusted URL; signed independent fixture proof gates one opaque execute',async()=>{
  const f=fixture(),launch=f.reserve();
  assert.ok(launch);
  assert.equal((await f.client.begin(launch,{decision:'approved',automatic:true})).status,'not_run');
  assert.equal(f.calls.length,0);
  // A plain object/model value cannot manufacture the one-use ticket.
  assert.equal((await f.client.execute({})).reason,'review_ticket_invalid');
  const review=await f.begin(launch);
  assert.equal(review.status,'reviewed');assert.equal(f.opened,1);assert.equal(f.executeCount,0);
  assert.deepEqual(Object.keys(review.ticket),[]);
  const result=await f.client.execute(review.ticket);
  assert.deepEqual(result,{status:'done',reason:'server_receipt_confirmed'});
  assert.equal((await f.client.execute(review.ticket)).status,'not_run');assert.equal(f.executeCount,1);
});
for(const bad of [
  id=>'https://evil.example.invalid'+BASE+'/review/'+id,
  id=>ORIGIN+BASE+'/review/'+id+'?token=secret',
  id=>ORIGIN+BASE+'/review/'+id+'#ignored',
  id=>ORIGIN+'/elsewhere/'+id,
  id=>'https://approved-review.example.invalid.evil.test'+BASE+'/review/'+id,
])test('foreign or altered review URLs never open or execute',async()=>{
  const f=fixture({reviewUrl:bad});const result=await f.begin(f.reserve());assert.equal(result.status,'not_run');assert.equal(f.opened,0);assert.equal(f.executeCount,0);assert.equal(f.calls.filter(c=>c.path.endsWith('/cancel')).length,1);
});
test('same-account new installation invalidates old launch and old approved ticket',async()=>{
  const first=fixture(),old=first.reserve();first.switchSameAccount();assert.equal((await first.begin(old)).status,'not_run');assert.equal(first.calls.length,0);
  const f=fixture(),review=await f.begin(f.reserve());f.switchSameAccount();assert.equal((await f.client.execute(review.ticket)).status,'not_run');assert.equal(f.executeCount,0);assert.equal(f.calls.filter(c=>c.path.endsWith('/cancel')).length,0);
});
test('delayed native browser launch rechecks same workflow guard before opening',async()=>{
  let release,entered,current=true;
  const started=new Promise(resolve=>entered=resolve);
  const f=fixture({delayedOpen:()=>{entered();return new Promise(resolve=>release=resolve);}});
  const launch=f.reserve(SEND,ACCOUNT,()=>current);
  const pending=f.begin(launch);await started;current=false;release();
  assert.equal((await pending).status,'not_run');assert.equal(f.opened,0);assert.equal(f.executeCount,0);
  assert.equal(f.calls.filter(c=>c.path.endsWith('/cancel')).length,1);
});
test('no separate browser approval or wrong action status never executes',async()=>{
  for(const f of [fixture({approve:false}),fixture({wrongStatus:true})]){
    f.independentReview(Buffer.from('forged'));const review=await f.begin(f.reserve());assert.equal(review.status,'not_run');assert.equal(f.executeCount,0);
  }
});
test('lost execute acknowledgement reconciles exact ledger receipt or retains unknown, never retries',async()=>{
  for(const [terminal,status] of [['SUCCEEDED','done'],['NOT_DISPATCHED','not_run'],['UNCERTAIN','unknown']]){
    const f=fixture({executeError:true,terminal}),review=await f.begin(f.reserve());
    assert.equal((await f.client.execute(review.ticket)).status,status);
    assert.equal((await f.client.execute(review.ticket)).status,'not_run');
    assert.equal(f.executeCount,1);
  }
});
function toolFixture({reviewClient,manual=async()=>({decision:'approved'}),fixtureServer}={}){
  const calls=[],cards=[];
  const tools=createComposioTools({getAccount:()=>ACCOUNT,apps:{isDisabled:()=>false},reviewClient,writeFence:createWriteAttemptFence(),
    requestApproval:async proof=>{cards.push(proof);return manual(proof);},request:async(path,opts)=>{
      calls.push(path);
      if(path.startsWith('/v1/composio/search'))return {results:[{primaryToolSlugs:[SEND,DRAFT,'GMAIL_FETCH_EMAILS']}],toolSchemas:{[SEND]:{inputSchema:schema},[DRAFT]:{inputSchema:schema},GMAIL_FETCH_EMAILS:{inputSchema:{type:'object',properties:{query:{type:'string'}}}}}};
      if(path.startsWith('/v1/composio/tool-meta')){const tool=new URL('https://fixture.invalid'+path).searchParams.get('tool');return {tool,version:'v1',readOnly:tool==='GMAIL_FETCH_EMAILS',schemaStatus:'available',inputSchema:tool==='GMAIL_FETCH_EMAILS'?{type:'object',properties:{query:{type:'string'}}}:schema};}
      if(path.startsWith('/v1/composio/toolkit-status'))return {toolkit:'gmail',connectionState:'connected'};
      if(path==='/v1/composio/execute'){assert.equal(opts.body.tool,'GMAIL_FETCH_EMAILS');return {successful:true,resultType:'completed',data:{ok:true}};}
      throw Error('unexpected legacy route');
    }});
  const ctx={chatId:'fixture',userRequest:'Send an email to fixture@example.invalid',signal:new AbortController().signal};
  const search=()=>tools.handle({id:'search',name:'composio_search',args:{query:'Gmail send email'}},ctx);
  const run=(tool,arguments_)=>tools.handle({id:randomUUID(),name:'composio_propose_action',args:{tool,arguments:arguments_}},ctx);
  return {calls,cards,search,run,ctx};
}
test('flow mutation gate default denies before card and verified read still uses read broker',async()=>{
  const f=toolFixture();await f.search();
  assert.equal((await f.run(SEND,args)).reason,'review_protocol_unavailable');assert.equal(f.cards.length,0);
  assert.equal((await f.run('GMAIL_FETCH_EMAILS',{query:'fixture'})).status,'done');
  assert.equal(f.calls.filter(x=>x==='/v1/composio/execute').length,1);
});
test('flow independent reviewed send uses server ticket; confirmed draft never invents draft binding',async()=>{
  for(const tool of [SEND,DRAFT]){
    const server=fixture(),f=toolFixture({reviewClient:server.client});await f.search();
    const outcome=await f.run(tool,args);assert.equal(outcome.status,'done');
    assert.equal(server.executeCount,1);assert.equal(f.calls.filter(x=>x==='/v1/composio/execute').length,0);
    assert.equal(f.cards.length,1);assert.equal(f.cards[0].forceManual,true);assert.equal(f.cards[0].canTrust,false);
    assert.equal(outcome.result.confirmed,true);
    if(tool===DRAFT)assert.match(outcome.message,/cannot safely continue/i);
  }
});
test('legacy automatic consent cannot open independent write review',async()=>{
  const server=fixture(),f=toolFixture({reviewClient:server.client,manual:async()=>({decision:'approved',automatic:true})});await f.search();
  assert.equal((await f.run(SEND,args)).status,'not_run');assert.equal(server.calls.length,0);
});

test('superseded same-owner workflow cannot launch or execute after delayed local approval',async()=>{
  let release,entered,current=true;
  const started=new Promise(resolve=>entered=resolve);
  const server=fixture(),f=toolFixture({reviewClient:server.client,manual:()=>{entered();return new Promise(resolve=>release=resolve);}});
  f.ctx.isWorkflowCurrent=()=>current;
  await f.search();
  const pending=f.run(SEND,args);await started;current=false;release({decision:'approved'});
  const outcome=await pending;assert.equal(outcome.status,'not_run');assert.equal(outcome.reason,'cancelled');
  assert.equal(f.cards.length,1);assert.equal(server.calls.length,0);assert.equal(f.calls.filter(x=>x==='/v1/composio/execute').length,0);
});