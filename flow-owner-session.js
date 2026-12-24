'use strict';
const ID=/^[A-Za-z0-9_-]{1,128}$/;
function normalizeAccountId(value){return typeof value==='string'&&ID.test(value)?value:null;}
function normalizedIdentity(value){
  const accountId=normalizeAccountId(value?.accountId),installationId=normalizeAccountId(value?.installationId);
  if(!accountId||!installationId||typeof value?.issuer!=='string')return null;
  try{
    const url=new URL(value.issuer);
    if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)return null;
    return Object.freeze({issuer:url.href.replace(/\/+$/,''),accountId,installationId});
  }catch{return null;}
}
function createOwnerSession({identity}){
  let active=null,controller=null,epoch=0,draining=false;
  const effects=new Set();
  const equal=(a,b)=>!!a&&!!b&&a.issuer===b.issuer&&a.accountId===b.accountId&&a.installationId===b.installationId;
  function revoke(){controller?.abort();controller=null;active=null;epoch++;draining=effects.size>0;}
  function sync(){
    const next=normalizedIdentity(identity());
    if(equal(active,next)&&!active.signal.aborted)return active;
    revoke();
    if(next&&!effects.size){controller=new AbortController();active=Object.freeze({...next,epoch,signal:controller.signal});}
    return active;
  }
  function isCurrent(lease){return !!lease&&lease===active&&!lease.signal.aborted&&equal(lease,normalizedIdentity(identity()));}
  function capture(){return isCurrent(active)?active:null;}
  function requireCurrent(lease){if(!isCurrent(lease))throw Object.assign(Error('Private storage session is unavailable or changed.'),{code:'FLOW_OWNER_CHANGED'});return lease;}
  function track(work){
    // The promise is registered before dispatch. Native side effects may not be
    // cancellable; do not activate a later owner while their commit/cleanup is pending.
    const pending=Promise.resolve().then(work);
    effects.add(pending);
    const release=()=>{effects.delete(pending);if(!effects.size)draining=false;};
    pending.then(release,release);return pending;
  }
  function effect(current,work){
    if(draining||!current())return Promise.reject(Error('Private storage session changed.'));
    return track(()=>{if(!current())throw Error('Private storage session changed.');return work();});
  }
  function cleanup(work){return track(work);}
  return {sync,revoke,capture,isCurrent,requireCurrent,revision:()=>capture()?.epoch??null,matchesRevision:value=>Number.isSafeInteger(value)&&capture()?.epoch===value,effect,cleanup,
    transitioning:()=>draining,hasEffects:()=>effects.size>0,drain:()=>Promise.allSettled([...effects])};
}
module.exports={createOwnerSession,normalizeAccountId,normalizedIdentity};
