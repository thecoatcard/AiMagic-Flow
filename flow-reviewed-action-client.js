'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: sleepDefault } = require('node:timers/promises');
const SUPPORTED=new Set(['GMAIL_CREATE_EMAIL_DRAFT','GMAIL_SEND_EMAIL']);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROUTE='/v2/composio/actions';
const TTL=5*60_000;
const notRun=(reason,message)=>({status:'not_run',reason,message});
const unknown=()=>({status:'unknown',reason:'status_unknown',message:'The connected action outcome could not be confirmed. Do not retry automatically; verify the destination.'});
const unavailable=()=>notRun('review_protocol_unavailable','Independent connected-app approval is not available. Nothing was changed. Sign in again if needed or contact support.');
const expired=()=>notRun('review_expired','The secure action review expired. Nothing was dispatched by this request.');
const cancelled=()=>notRun('cancelled','The secure action was cancelled before dispatch. Nothing was changed by this request.');
const validLease=lease=>!!lease&&typeof lease.accountId==='string'&&/^[a-f0-9]{24}$/.test(lease.accountId)&&typeof lease.installationId==='string'&&lease.installationId.length>0&&Number.isSafeInteger(lease.epoch)&&typeof lease.issuer==='string'&&lease.issuer.startsWith('https://');
function originValue(text){
  try{const u=new URL(text);return u.protocol==='https:'&&u.origin===text&&!u.username&&!u.password?u.origin:null;}catch{return null;}
}
function reviewUrlValid(url,origin,actionId){
  try{const u=new URL(url); return u.origin===origin&&u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname===ROUTE+'/review/'+actionId&&u.href===origin+ROUTE+'/review/'+actionId;}
  catch{return false;}
}
function deadline(value,now){const t=typeof value==='string'?Date.parse(value):NaN;return Number.isFinite(t)&&t>now&&t<=now+TTL+5000?t:null;}
function statusMatches(value,entry){
  return value&&typeof value==='object'&&!Array.isArray(value)&&value.actionId===entry.actionId&&Date.parse(value.expiresAt)===entry.expiresAt&&typeof value.state==='string';
}
function responseOutcome(value,entry){
  if(!statusMatches(value,entry))return null;
  if(value.state==='SUCCEEDED'&&value.reason==='verified_completed')return {status:'done',reason:'server_receipt_confirmed'};
  if(value.state==='NOT_DISPATCHED'&&value.reason==='broker_preflight')return notRun('broker_preflight','The server confirmed this action was not dispatched. Nothing was changed.');
  if(value.state==='UNCERTAIN')return unknown();
  return null;
}
function beforeDispatchProblem(error){
  const code=String(error?.code||'');
  if(['ACTION_PRINCIPAL_REQUIRED','ACTION_PRINCIPAL_REVOKED','COMPOSIO_IDENTITY_UPGRADE_REQUIRED','UNAUTHORIZED'].includes(code)||error?.status===401)return notRun('auth_expired','Sign in again with a verified installation before requesting this connected action. Nothing was changed.');
  if(code==='ACTION_REVIEW_ENROLLMENT_REQUIRED')return notRun('review_enrollment_required','Independent passkey enrollment is required before connected-app writes. Nothing was changed.');
  if(['ACTION_POLICY_UNSUPPORTED','ACTION_SCHEMA_UNAVAILABLE','ACTION_INPUT_INVALID','ACTION_BINDING_MISMATCH'].includes(code))return notRun('review_action_unsupported','The server could not verify this exact connected action for secure approval. Nothing was changed.');
  return unavailable();
}

// Main-process only. The trusted origin and immutable owner lease are supplied
// by independently configured host code, not model arguments, server-returned
// URLs, local approval flags or a provider's arbitrary link. No production
// configuration is implied; an absent capability never falls back to /execute.
function createReviewedActionClient({request,getOwnerLease,isOwnerCurrent,trustedReviewOrigin,openReview,now=Date.now,
  sleep=(ms,signal)=>sleepDefault(ms,undefined,{signal}),pollIntervalMs=500,maxPolls=610}={}){
  const origin=originValue(trustedReviewOrigin);
  const entries=new WeakMap(),launches=new WeakMap();
  const configured=!!origin&&[request,getOwnerLease,isOwnerCurrent,openReview].every(fn=>typeof fn==='function');
  const current=(lease,account,guard,signal)=>configured&&validLease(lease)&&lease.accountId===String(account)&&!lease.signal?.aborted&&!signal?.aborted&&isOwnerCurrent(lease)===true&&guard?.()===true;
  function available(tool,account){
    try{const lease=getOwnerLease?.();return configured&&SUPPORTED.has(tool)&&validLease(lease)&&lease.accountId===String(account)&&isOwnerCurrent(lease)===true;}
    catch{return false;}
  }
  function transportSignal(lease,signal,maxMs=15_000){
    const signals=[AbortSignal.timeout(maxMs),lease.signal,signal].filter(Boolean);
    return AbortSignal.any(signals);
  }
  async function cancelEntry(entry){
    if(!entry||entry.consumed||entry.cancelled)return;
    entry.cancelled=true;
    // Best-effort cancel only while the original verified owner/installation
    // is still current. Never reuse newly active credentials after a switch.
    try{if(isOwnerCurrent(entry.lease)===true&&!entry.lease.signal?.aborted)
      await request(ROUTE+'/'+entry.actionId+'/cancel',{method:'POST',signal:transportSignal(entry.lease,null,4000),ownerLease:entry.lease,noAuthRetry:true});}
    catch{}
  }
  function reserve({tool,args,account,guard,signal}={}){
    if(!available(tool,account))return null;
    const lease=getOwnerLease();
    if(!current(lease,account,guard,signal))return null;
    const ticket=Object.freeze({});
    // Capture the original installation before displaying a local review.
    // Even a same-account sign-in on a new installation invalidates this card.
    launches.set(ticket,{tool,args:structuredClone(args),account:String(account),guard,signal,lease});
    return ticket;
  }
  async function begin(launchTicket,decision){
    const launch=launches.get(launchTicket);
    if(!launch||decision?.decision!=='approved'||decision.automatic===true)return unavailable();
    launches.delete(launchTicket);
    const {tool,args,account,guard,signal,lease}=launch;
    if(!current(lease,account,guard,signal))return cancelled();
    let entry=null;
    try{
      const response=await request(ROUTE+'/prepare',{method:'POST',body:{clientActionId:randomUUID(),tool,arguments:args},
        signal:transportSignal(lease,signal),ownerLease:lease,noAuthRetry:true});
      const actionId=response?.actionId,expiresAt=deadline(response?.expiresAt,now());
      if(!UUID.test(actionId??'')||!expiresAt||response.state!=='PROPOSED')return unavailable();
      entry={lease,account:String(account),guard,signal,actionId,expiresAt,consumed:false,cancelled:false};
      if(!current(lease,account,guard,signal)){await cancelEntry(entry);return cancelled();}
      if(!reviewUrlValid(response.reviewUrl,origin,actionId)){await cancelEntry(entry);return unavailable();}
      // The local card authorizes opening the independent review UI, never
      // the mutation itself. The official browser UI shows canonical effects.
      const canOpen=()=>current(lease,account,guard,signal)&&now()<entry.expiresAt&&!entry.cancelled;
      if(!canOpen()){await cancelEntry(entry);return cancelled();}
      const opened=await openReview(response.reviewUrl,lease,canOpen);
      if(opened===false){await cancelEntry(entry);return cancelled();}
      for(let i=0;i<maxPolls;i++){
        if(!current(lease,account,guard,signal)){await cancelEntry(entry);return cancelled();}
        if(now()>=expiresAt){await cancelEntry(entry);return expired();}
        const status=await request(ROUTE+'/'+actionId+'/status',{signal:transportSignal(lease,signal),ownerLease:lease,noAuthRetry:true});
        if(!current(lease,account,guard,signal)){await cancelEntry(entry);return cancelled();}
        if(!statusMatches(status,entry)){await cancelEntry(entry);return unavailable();}
        if(status.state==='APPROVED'){
          if(now()>=expiresAt){await cancelEntry(entry);return expired();}
          const ticket=Object.freeze({});entries.set(ticket,entry);return {status:'reviewed',ticket};
        }
        if(status.state==='CANCELLED'||status.state==='EXPIRED')return status.state==='EXPIRED'?expired():cancelled();
        if(status.state!=='PROPOSED')return unknown();
        await sleep(pollIntervalMs,transportSignal(lease,signal,Math.max(pollIntervalMs+1000,2000)));
      }
      await cancelEntry(entry);return expired();
    }catch(e){await cancelEntry(entry);return signal?.aborted||!current(lease,account,guard,signal)?cancelled():beforeDispatchProblem(e);}
  }
  async function cancel(ticket){const entry=entries.get(ticket);if(entry)await cancelEntry(entry);}
  async function execute(ticket){
    const entry=entries.get(ticket);
    if(!entry||entry.consumed||entry.cancelled)return notRun('review_ticket_invalid','This secure review is no longer current. No action was dispatched.');
    const {lease,account,guard,signal,actionId,expiresAt}=entry;
    if(!current(lease,account,guard,signal)){await cancelEntry(entry);return cancelled();}
    if(now()>=expiresAt){await cancelEntry(entry);return expired();}
    entry.consumed=true; // One attempt, no automatic replay even after an HTTP error.
    try{
      const response=await request(ROUTE+'/'+actionId+'/execute',{method:'POST',signal:transportSignal(lease,signal,60_000),ownerLease:lease,noAuthRetry:true});
      if(!current(lease,account,guard,signal))return unknown();
      const final=responseOutcome(response,entry);if(final)return final;
    }catch{}
    // An error status, timeout, abort or provider response is not proof of
    // non-dispatch. A fresh exact server ledger status may reconcile it; never
    // reissue the execution call. No status read under a replacement identity.
    if(current(lease,account,guard,signal)){
      try{const state=await request(ROUTE+'/'+actionId+'/status',{signal:transportSignal(lease,signal),ownerLease:lease,noAuthRetry:true});
        if(current(lease,account,guard,signal)){const final=responseOutcome(state,entry);if(final)return final;}}
      catch{}
    }
    return unknown();
  }
  return Object.freeze({available,reserve,begin,execute,cancel});
}

module.exports={createReviewedActionClient};
