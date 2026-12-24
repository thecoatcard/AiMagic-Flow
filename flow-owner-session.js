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
  let active=null,controller=null,epoch=0;
  const equal=(a,b)=>!!a&&!!b&&a.issuer===b.issuer&&a.accountId===b.accountId&&a.installationId===b.installationId;
  function revoke(){controller?.abort();controller=null;active=null;epoch++;}
  function sync(){
    const next=normalizedIdentity(identity());
    if(equal(active,next)&&!active.signal.aborted)return active;
    revoke();
    if(next){controller=new AbortController();active=Object.freeze({...next,epoch,signal:controller.signal});}
    return active;
  }
  function isCurrent(lease){return !!lease&&lease===active&&!lease.signal.aborted&&equal(lease,normalizedIdentity(identity()));}
  function capture(){return isCurrent(active)?active:null;}
  function requireCurrent(lease){if(!isCurrent(lease))throw Object.assign(Error('Private storage session is unavailable or changed.'),{code:'FLOW_OWNER_CHANGED'});return lease;}
  return {sync,revoke,capture,isCurrent,requireCurrent,revision:()=>capture()?.epoch??null};
}
module.exports={createOwnerSession,normalizeAccountId,normalizedIdentity};
