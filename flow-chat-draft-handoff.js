'use strict';
// Main-only draft handoff. This broker has no persistence, chat preparation,
// send, tool, clipboard, speech, provider, or renderer text source. All source
// and destination authority comes from the captured native host callbacks.
const {createHash,randomBytes}=require('node:crypto');
const {types}=require('node:util');
const TTL_MS=30000,MAX_TEXT_BYTES=8192,MAX_CAPTURE_MARKERS=256;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const CALL=/^voice-[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MODES=new Set(['continue','end-and-continue','reselect']);
const PROOFS=new Set(['never_dispatched','pure_text_settled']);
const int=v=>Number.isSafeInteger(v)&&v>=0&&!Object.is(v,-0);
const uuid=v=>typeof v==='string'&&UUID.test(v);
const callId=v=>typeof v==='string'&&CALL.test(v);
function opaque(v){return typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').length===32&&Buffer.from(v,'base64url').toString('base64url')===v;}
function fail(){throw Error('Draft handoff unavailable.');}
function requireValid(v){if(!v)fail();}
function ownRecord(value,names){
  requireValid(value!==null&&typeof value==='object'&&!types.isProxy(value)&&!Array.isArray(value));
  const prototype=Object.getPrototypeOf(value);requireValid(prototype===Object.prototype||prototype===null);
  const descriptors=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(descriptors);
  requireValid(keys.length===names.length&&keys.every(k=>typeof k==='string'&&names.includes(k)));
  const out={};
  for(const name of names){const d=descriptors[name];requireValid(!!d&&d.enumerable===true&&Object.hasOwn(d,'value'));out[name]=d.value;}
  return out;
}
function ownTuple(value){
  requireValid(Array.isArray(value)&&!types.isProxy(value)&&Object.getPrototypeOf(value)===Array.prototype&&value.length<=9);
  const descriptors=Object.getOwnPropertyDescriptors(value);requireValid(Reflect.ownKeys(descriptors).length===value.length+1);
  const result=[];
  for(let i=0;i<value.length;i++){
    const d=descriptors[String(i)];requireValid(!!d&&d.enumerable===true&&Object.hasOwn(d,'value')&&(typeof d.value==='string'||typeof d.value==='number'));result.push(d.value);
  }
  return result;
}
function sourceIdentity(value){
  const identity=ownTuple(value);requireValid(identity[0]===1);
  if(identity[1]==='quick_ask')requireValid(identity.length===6&&uuid(identity[2])&&identity.slice(3).every(int));
  else if(identity[1]==='voice')requireValid(identity.length===9&&callId(identity[2])&&int(identity[3])&&typeof identity[4]==='string'&&/^\d{1,12}:\d{1,12}$/.test(identity[4])&&typeof identity[5]==='string'&&/^\d{1,12}$/.test(identity[5])&&uuid(identity[6])&&typeof identity[7]==='string'&&/^voice-[a-f0-9]{64}$/.test(identity[7])&&int(identity[8]));
  else if(identity[1]==='voice_reselect')requireValid(identity.length===6&&callId(identity[2])&&int(identity[3])&&int(identity[4])&&['before_relay','settled_file_discussion'].includes(identity[5]));
  else fail();
  return identity;
}
function exactText(text,blank){
  requireValid(typeof text==='string'&&text.isWellFormed()&&Buffer.byteLength(text,'utf8')<=MAX_TEXT_BYTES&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text));
  requireValid(blank?text==='':text.trim().length>0);
  return text;
}
function assertJsonPrototypes(){
  // Inspect own descriptors without invoking potentially inherited hooks.
  requireValid(Object.getPrototypeOf(Array.prototype)===Object.prototype&&Object.getPrototypeOf(Object.prototype)===null&&!Object.getOwnPropertyDescriptor(Array.prototype,'toJSON')&&!Object.getOwnPropertyDescriptor(Object.prototype,'toJSON'));
}
function sameIdentity(a,b){if(a.length!==b.length)return false;for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;return true;}
function draftInputDigest(identity,text){
  assertJsonPrototypes();const id=sourceIdentity(identity);exactText(text,id[1]==='voice_reselect');
  return createHash('sha256').update('aimagic-g3/v1/draft-input\0','ascii').update(JSON.stringify([1,id,text]),'utf8').digest('hex');
}
function checkedCandidate(raw,request){
  const candidate=ownRecord(raw,['v','sourceIdentity','sourceRevision','disposition','text','needsReselect','proof']);
  const identity=sourceIdentity(candidate.sourceIdentity),kind=identity[1],revision=kind==='voice'?identity[8]:kind==='quick_ask'?identity[5]:identity[4];
  requireValid(candidate.v===1&&candidate.sourceRevision===request.sourceRevision&&candidate.sourceRevision===revision&&identity[2]===request.sourceRef);
  if(kind==='voice_reselect')requireValid(request.mode==='reselect'&&candidate.disposition==='blank_reselect'&&candidate.needsReselect===true&&candidate.proof==='blank_reselect');
  else requireValid((kind==='quick_ask'?request.mode==='continue':request.mode==='end-and-continue')&&candidate.disposition==='original_no_effect'&&candidate.needsReselect===false&&PROOFS.has(candidate.proof));
  const text=exactText(candidate.text,kind==='voice_reselect');
  return Object.freeze({...candidate,sourceIdentity:Object.freeze(identity),text,digest:draftInputDigest(identity,text)});
}
function createDraftHandoffBroker({session,now=Date.now,readSource,isSourceCurrent,canTransfer,sendProbe,sendDraft}){
  requireValid(typeof session?.requireCurrent==='function'&&[now,readSource,isSourceCurrent,canTransfer,sendProbe,sendDraft].every(fn=>typeof fn==='function'));
  let pending=null,activeLease=null,abortListener=null,generation=0;
  const used=new Set();
  function clearPending(){if(pending?.timer)clearTimeout(pending.timer);pending=null;}
  function revoke(_reason){generation++;clearPending();return true;}
  function detachLease(){if(activeLease&&abortListener)activeLease.signal.removeEventListener('abort',abortListener);activeLease=null;abortListener=null;used.clear();revoke();}
  function current(lease){try{return !!lease&&Object.isFrozen(lease)&&session.requireCurrent(lease)===lease&&!lease.signal.aborted&&int(lease.epoch)&&typeof lease.issuer==='string'&&typeof lease.accountId==='string'&&typeof lease.installationId==='string';}catch{return false;}}
  function bindLease(lease){
    requireValid(current(lease));
    if(activeLease===lease)return;
    detachLease();activeLease=lease;abortListener=()=>{if(activeLease===lease)detachLease();};lease.signal.addEventListener('abort',abortListener,{once:true});
    requireValid(current(lease));
  }
  function exactLease(record,lease){
    return activeLease===lease&&record.lease===lease&&current(lease)&&record.ownerRevision===lease.epoch&&record.issuer===lease.issuer&&record.accountId===lease.accountId&&record.installationId===lease.installationId;
  }
  function live(record,lease){const t=now();return exactLease(record,lease)&&generation===record.generation&&int(t)&&t>=record.issuedAt&&t<record.expiresAt;}
  function sourceCurrent(lease,record,phase){
    const actual=checkedCandidate(readSource(lease,record.request),record.request);
    return actual.text===record.text&&sameIdentity(actual.sourceIdentity,record.sourceIdentity)&&actual.digest===record.digest&&actual.proof===record.proof&&actual.disposition===record.disposition&&actual.needsReselect===record.needsReselect&&isSourceCurrent(lease,record.sourceIdentity,record.request.mode,phase)===true;
  }
  function targetCurrent(lease,record,targetRevision,phase){
    return canTransfer(lease,{sourceIdentity:record.sourceIdentity,mode:record.request.mode,ownerRevision:record.ownerRevision,targetRevision,phase})===true;
  }
  function issue(lease,rawRequest){
    try{
      bindLease(lease);
      const request=ownRecord(rawRequest,['sourceRef','sourceRevision','mode']);
      requireValid((uuid(request.sourceRef)||callId(request.sourceRef))&&int(request.sourceRevision)&&MODES.has(request.mode));
      // A second click cannot renew an existing token or mint another for the
      // same finalized input. We retain only bounded hashes per current lease.
      if(pending){if(live(pending,lease))return false;revoke();}
      const candidate=checkedCandidate(readSource(lease,Object.freeze(request)),request);
      const identity=candidate.sourceIdentity;assertJsonPrototypes();
      // All marker components have validated fixed character grammars, with
      // no delimiter character. No inherited JSON/array method influences it.
      const marker=identity[1]+'|'+identity[2]+(identity[1]==='voice'?'|'+identity[4]+'|'+identity[5]:'');requireValid(!used.has(marker)&&used.size<MAX_CAPTURE_MARKERS&&current(lease));
      const issuedAt=now();requireValid(int(issuedAt)&&issuedAt<=Number.MAX_SAFE_INTEGER-TTL_MS);
      const token=randomBytes(32).toString('base64url');requireValid(opaque(token));
      const record={lease,issuer:lease.issuer,accountId:lease.accountId,installationId:lease.installationId,ownerRevision:lease.epoch,request:Object.freeze(request),sourceIdentity:candidate.sourceIdentity,digest:candidate.digest,proof:candidate.proof,disposition:candidate.disposition,needsReselect:candidate.needsReselect,text:candidate.text,issuedAt,expiresAt:issuedAt+TTL_MS,token,generation:++generation,ready:false,timer:null};
      used.add(marker);
      requireValid(isSourceCurrent(lease,record.sourceIdentity,request.mode,'issue')===true&&targetCurrent(lease,record,null,'issue')&&live(record,lease));
      pending=record;
      record.timer=setTimeout(()=>{if(pending===record)revoke();},TTL_MS);record.timer.unref?.();
      const delivered=sendProbe(Object.freeze({v:1,token,ownerRevision:record.ownerRevision,mode:request.mode}));
      if(delivered!==true||pending!==record||!live(record,lease)){if(pending===record)revoke();return false;}
      record.ready=true;return true;
    }catch{if(pending&&pending.lease===lease&&!pending.ready)revoke();return false;}
  }
  function acceptTarget(lease,raw){
    // Discover the token without invoking getters. A matched token is retired
    // before any further validation, including a nonempty/busy target reply.
    let token;
    try{if(!raw||typeof raw!=='object'||types.isProxy(raw))return false;const d=Object.getOwnPropertyDescriptor(raw,'token');if(!d||!Object.hasOwn(d,'value'))return false;token=d.value;}catch{return false;}
    const record=pending;
    if(!record||!opaque(token)||token!==record.token)return false;
    clearPending();
    try{
      const target=ownRecord(raw,['v','token','ownerRevision','targetRevision','empty']);
      requireValid(record.ready&&target.v===1&&target.ownerRevision===record.ownerRevision&&int(target.targetRevision)&&target.empty===true&&live(record,lease));
      requireValid(sourceCurrent(lease,record,'consume')&&targetCurrent(lease,record,target.targetRevision,'consume')&&sourceCurrent(lease,record,'consume')&&live(record,lease));
      // No await or tool capability is created. Renderer must independently
      // recheck its actual empty composer/current revision before inserting.
      const payload=Object.freeze({v:1,draftId:randomBytes(32).toString('base64url'),ownerRevision:record.ownerRevision,targetRevision:target.targetRevision,text:record.text,needsReselect:record.needsReselect});
      requireValid(live(record,lease));return sendDraft(payload)===true;
    }catch{return false;}
  }
  return Object.freeze({issue,acceptTarget,revoke});
}
module.exports={createDraftHandoffBroker,draftInputDigest};
