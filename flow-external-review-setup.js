'use strict';
// Unmounted source-only fixture. No account preference, model, environment,
// reachable host or dynamic server URL can enable external review setup.
const TRUSTED_EXTERNAL_REVIEW_SETUP_PIN=null;
const SETUP_PATH='/v2/composio/review-setup/';
const PIN_KEYS=['v','realm','issuer','reviewOrigin','rpId','projectId','authorityIssuer','authorityAudience','authorityKeySha256'];
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const cid=v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const token=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
const fixtureOrigin=v=>{try{const u=new URL(v);return typeof v==='string'&&u.origin===v&&u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&u.hostname.endsWith('.invalid')?u:null;}catch{return null;}};
const unavailable=()=>({state:'unavailable'});
const unknown=()=>({state:'unknown'});
function parsePin(v){
 if(!exact(v,PIN_KEYS)||v.v!==1||v.realm!=='local-fixture'||!id(v.projectId)||!id(v.authorityAudience)||!hex(v.authorityKeySha256))return null;
 const api=fixtureOrigin(v.issuer),review=fixtureOrigin(v.reviewOrigin),authority=fixtureOrigin(v.authorityIssuer);
 if(!api||!review||!authority||review.hostname!==v.rpId||authority.origin===review.origin||authority.origin===api.origin)return null;
 return Object.freeze({...v});
}
function validSource(source){return exact(source,['kind','sourceRef','sourceRevision'])&&['connection','action','review_setup'].includes(source.kind)&&id(source.sourceRef)&&Number.isSafeInteger(source.sourceRevision)&&source.sourceRevision>=0;}
// Only a future explicit trusted main click can call open. The renderer never
// supplies a URL, native bearer, identity proof, or source contents.
function createTrustedReviewSetupUX({pin=TRUSTED_EXTERNAL_REVIEW_SETUP_PIN,session,requestCapability,requestContinuation,openExternal,now=Date.now}={}){
 const trusted=parsePin(pin),used=new WeakMap();
 function eligible(lease){
  try{return !!trusted&&!!lease&&cid(lease.accountId)&&id(lease.installationId)&&Number.isSafeInteger(lease.epoch)&&
   lease.issuer===trusted.issuer&&!lease.signal?.aborted&&session.capture()===lease&&session.isCurrent(lease)===true&&
   typeof requestCapability==='function'&&typeof requestContinuation==='function'&&typeof openExternal==='function'&&typeof session.effect==='function';}
  catch{return false;}
 }
 async function capability(lease,guard=()=>true){
  if(!eligible(lease)||guard()!==true)return null;
  const v=await requestCapability(lease,lease.signal);
  if(!eligible(lease)||guard()!==true||!exact(v,[...PIN_KEYS,'accountId','installationId','product','setupAvailable','expiresAtMs'])||
     PIN_KEYS.some(k=>v[k]!==trusted[k])||v.accountId!==lease.accountId||v.installationId!==lease.installationId||v.product!=='flow'||
     v.setupAvailable!==true||!Number.isSafeInteger(v.expiresAtMs)||v.expiresAtMs<=now()||v.expiresAtMs>now()+60_000)return null;
  return Object.freeze({expiresAtMs:v.expiresAtMs});
 }
 async function status(lease){try{return {available:!!await capability(lease)};}catch{return {available:false};}}
 async function open({lease,ownerRevision,source,guard}={}){
  const valid=()=>{try{return eligible(lease)&&lease.epoch===ownerRevision&&typeof guard==='function'&&guard()===true;}catch{return false;}};
  if(!valid()||!validSource(source))return unavailable();
  const original=Object.freeze({...source}),sourceKey=JSON.stringify([original.kind,original.sourceRef,original.sourceRevision]);
  let seen=used.get(lease);if(!seen){seen=new Set();used.set(lease,seen);}
  if(seen.has(sourceKey)||seen.size>=64)return unavailable();seen.add(sourceKey);
  try{
   const cap=await capability(lease,valid);if(!cap||!valid())return unavailable();
   const result=await requestContinuation(lease,original,lease.signal);
   if(!valid()||now()>=cap.expiresAtMs||!exact(result,['v','state','intentRef','expiresAtMs'])||result.v!==1||result.state!=='setup_required'||
     !token(result.intentRef)||!Number.isSafeInteger(result.expiresAtMs)||result.expiresAtMs<=now()||result.expiresAtMs>now()+5*60_000)return unavailable();
   // Only the opaque one-use setup handle crosses the browser boundary.
   // Construct the URL locally, not from a returned or caller-provided URL.
   const url=trusted.reviewOrigin+SETUP_PATH+result.intentRef;
   const allowed=()=>valid()&&now()<result.expiresAtMs&&now()<cap.expiresAtMs;
   if(!allowed())return unavailable();
   let attempted=false;
   try{
    const opened=await session.effect(allowed,async()=>{if(!allowed())return false;attempted=true;return await openExternal(url)!==false;});
    if(!attempted)return unavailable();
    return opened===true&&allowed()?{state:'opened'}:unknown();
   }catch{return attempted?unknown():unavailable();}
  }catch{return unavailable();}
 }
 return Object.freeze({status,open});
}
module.exports={createTrustedReviewSetupUX,TRUSTED_EXTERNAL_REVIEW_SETUP_PIN,SETUP_PATH};
