'use strict';
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,generateKeyPairSync,sign,verify}=require('node:crypto');
const {createReviewedActionClient}=require('../../flow-reviewed-action-client');
const ACCOUNT='a'.repeat(24),SEND='GMAIL_SEND_EMAIL',UNSUPPORTED_REPLY='GMAIL_REPLY_TO_THREAD';
const ARGS=Object.freeze({recipient_email:'ravi@example.invalid',subject:'Hello',body:'Hello Ravi'});
const PROMPT='Send a new email to ravi@example.invalid with subject Hello and body Hello Ravi';
const SCHEMA={type:'object',properties:{recipient_email:{type:'string'},subject:{type:'string'},body:{type:'string'}},required:['recipient_email','subject','body']};
const REPLY_SCHEMA={type:'object',properties:{thread_id:{type:'string'},message_body:{type:'string'}},required:['thread_id','message_body']};
function reviewedFixture({getAccount,executes,executeFn,autoReview=true}){
 const origin='https://review.example.invalid',base='/v2/composio/actions',actions=new Map(),prepares=[],opened=[];
 const lease={issuer:'https://gateway.example.invalid',accountId:ACCOUNT,installationId:'fixture-installation',epoch:1,signal:new AbortController().signal};
 const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 let releasePoll;
 const independentApprove=()=>{const item=actions.get(opened.at(-1));assert.ok(item);assert.equal(item.state,'PROPOSED');
  const proof=sign('sha256',item.challenge,keys.privateKey);assert.ok(verify('sha256',item.challenge,keys.publicKey,proof));item.state='APPROVED';releasePoll?.();};
 const request=async(path,opts={})=>{
  assert.equal(opts.noAuthRetry,true);
  if(path===base+'/prepare'){
   const {tool,arguments:args,clientActionId}=opts.body;
   assert.equal(tool,SEND);assert.ok(clientActionId);
   const actionId=randomUUID(),expiresAt=new Date(Date.now()+5*60_000).toISOString();
   const item={actionId,expiresAt,state:'PROPOSED',tool,args,challenge:randomBytes(32)};actions.set(actionId,item);prepares.push({tool,arguments:args});
   return {actionId,expiresAt,state:item.state,reviewUrl:origin+base+'/review/'+actionId};
  }
  const [,id,operation]=path.slice(base.length).split('/');const item=actions.get(id);assert.ok(item,'unknown action fixture');
  const receipt=()=>({actionId:id,expiresAt:item.expiresAt,state:item.state,...(item.reason&&{reason:item.reason})});
  if(operation==='status')return receipt();
  if(operation==='cancel'){item.state='CANCELLED';releasePoll?.();return receipt();}
  if(operation==='execute'){
   assert.equal(opts.method,'POST');assert.equal(opts.body,undefined);assert.equal(item.state,'APPROVED','only independent approval can execute');
   item.state='EXECUTING';executes.push({tool:item.tool,arguments:item.args});
   try{const out=await executeFn?.(item.args);if(out&&out.successful!==true){item.state='UNCERTAIN';item.reason='outcome_uncertain';}
    else{item.state='SUCCEEDED';item.reason='verified_completed';}return receipt();
   }catch(e){item.state='UNCERTAIN';item.reason='outcome_uncertain';throw e;}
  }
  throw Error('Unexpected secure action route');
 };
 const client=createReviewedActionClient({request,getOwnerLease:()=>lease,isOwnerCurrent:value=>value===lease&&getAccount()===ACCOUNT,trustedReviewOrigin:origin,
  openReview:async url=>{const id=url.split('/').at(-1);assert.equal(url,origin+base+'/review/'+id);opened.push(id);if(autoReview)independentApprove();return true;},
  // No real browser, network or passkey enrollment. Wait for this explicitly
  // independent synthetic actor when a test wants to hold the PROPOSED state.
  sleep:(_ms,signal)=>new Promise(resolve=>{releasePoll=resolve;signal.addEventListener('abort',resolve,{once:true});}),pollIntervalMs:1,maxPolls:3});
 return {client,prepares,opened,independentApprove};
}
module.exports={reviewedFixture,ACCOUNT,SEND,UNSUPPORTED_REPLY,ARGS,PROMPT,SCHEMA,REPLY_SCHEMA};
