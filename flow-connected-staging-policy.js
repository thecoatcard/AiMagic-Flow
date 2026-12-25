'use strict';

// Stage 1 has no production or reachable staging origin. A future reviewed
// stage-only build may replace this source-controlled pin after separate
// approval. No environment, account URL, preference, model or IPC value can
// populate it. Synthetic .invalid pins are used solely by local fixtures.
const TRUSTED_CONNECTED_STAGING_PIN=null;
const STAGING_CAPABILITY_PATH='/v1/composio/staging-capabilities';
const TTL=30_000;
const PIN_KEYS=['stageId','issuer','reviewOrigin','rpId'];
const RECEIPT_KEYS=['version',...PIN_KEYS,'accountId','installationId','product','connectionAttempts','reviewedActions'];
const exactKeys=(value,keys)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).length===keys.length&&
  keys.every(key=>Object.hasOwn(value,key));

function stagePin(value){
  if(!exactKeys(value,PIN_KEYS)||typeof value.stageId!=='string'||!(/^[a-z][a-z0-9-]{2,63}$/.test(value.stageId)))return null;
  try{
    const url=new URL(value.issuer);
    // Local-only Stage 1: a reachable host cannot be selected in this source.
    // Exact same dedicated HTTPS origin for native backend, review and callback.
    if(url.protocol!=='https:'||url.origin!==value.issuer||!url.hostname.endsWith('.invalid')||!(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(url.hostname))||
      url.port||url.username||url.password||value.reviewOrigin!==value.issuer||value.rpId!==url.hostname)return null;
    return Object.freeze({stageId:value.stageId,issuer:value.issuer,reviewOrigin:value.reviewOrigin,rpId:value.rpId});
  }catch{return null;}
}
function verifiedReceipt(value,pin,lease){
  if(!exactKeys(value,RECEIPT_KEYS)||value.version!==1||value.product!=='flow'||
    PIN_KEYS.some(key=>value[key]!==pin[key])||value.accountId!==lease.accountId||value.installationId!==lease.installationId||
    typeof value.connectionAttempts!=='boolean'||typeof value.reviewedActions!=='boolean')return null;
  return Object.freeze({connectionAttempts:value.connectionAttempts,reviewedActions:value.reviewedActions});
}
function createStagingCapabilityGate({stagingPin,ownerCurrent,enabled,requestCapability,now=Date.now}){
  const pin=stagePin(stagingPin),records=new WeakMap(),requests=new WeakMap();
  const eligible=lease=>!!pin&&!!lease&&lease.issuer===pin.issuer&&!lease.signal?.aborted&&
    ownerCurrent(lease)===true&&enabled()===true;
  const current=(lease,kind)=>{const record=eligible(lease)?records.get(lease):null;
    const age=record?now()-record.at:Infinity;return !!record&&age>=0&&age<TTL&&record.flags[kind]===true;};
  async function refresh(lease,kind,signal,{force=true}={}){
    if(!eligible(lease)||signal?.aborted)return false;
    if(!force&&current(lease,kind))return true;
    // Most recent exact receipt wins. A delayed earlier capability result may
    // not overwrite a more recent denial, or resurrect a switched owner.
    const attempt=Object.freeze({});requests.set(lease,attempt);records.delete(lease);
    try{
      const response=await requestCapability(lease,signal);
      if(!eligible(lease)||signal?.aborted||requests.get(lease)!==attempt)return false;
      const flags=verifiedReceipt(response,pin,lease);
      if(!flags)return false;
      records.set(lease,{flags,at:now()});
      return flags[kind]===true;
    }catch{return false;}
  }
  return Object.freeze({pin,eligible,current,refresh});
}
module.exports={TRUSTED_CONNECTED_STAGING_PIN,STAGING_CAPABILITY_PATH,createStagingCapabilityGate};
