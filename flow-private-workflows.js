'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const {vault}=require('./flow-vault');
const RUN_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const invalid=()=>Object.assign(Error('Verified private workflow storage is unavailable or changed.'),{code:'FLOW_PRIVATE_WORKFLOW'});
function createPrivateWorkflowScope({root,session,crypto,now=Date.now}){
 const context=new AsyncLocalStorage(),bound=new WeakMap();
 function ownerKey(lease){session.requireCurrent(lease);return JSON.stringify(['owner-v2',lease.issuer,lease.accountId]);}
 function bind(lease){
  session.requireCurrent(lease);
  if(bound.has(lease))return bound.get(lease);
  const raw=vault({root,crypto,now,owner:()=>ownerKey(lease)});
  const get=(kind,id)=>{session.requireCurrent(lease);const v=raw.get(kind,id,{strict:true});session.requireCurrent(lease);if(v===undefined)throw invalid();return v;};
  const put=(kind,id,value)=>{session.requireCurrent(lease);raw.put(kind,id,value,{strict:true});session.requireCurrent(lease);if(JSON.stringify(get(kind,id))!==JSON.stringify(value))throw invalid();};
  const putNew=(kind,id,value)=>{try{session.requireCurrent(lease);raw.putNew(kind,id,value,{beforeCommit:()=>session.isCurrent(lease)});session.requireCurrent(lease);if(JSON.stringify(get(kind,id))!==JSON.stringify(value))throw invalid();session.requireCurrent(lease);return true;}catch{throw invalid();}};
  const remove=(kind,id)=>{session.requireCurrent(lease);raw.remove(kind,id,{strict:true});session.requireCurrent(lease);};
  const scoped=Object.freeze({get,put,putNew,remove,owner:()=>ownerKey(lease)});bound.set(lease,scoped);return scoped;
 }
 function withLease(lease,work){session.requireCurrent(lease);return context.run(lease,work);}
 function currentLease(){return session.requireCurrent(context.getStore());}
 function current(){return bind(currentLease());}
 function load(lease,runId){
  if(typeof runId!=='string'||!RUN_ID.test(runId))throw invalid();
  const v=bind(lease).get('workflow-run',runId);
  if(v===null)return null;
  if(v?.version!==1||v.runId!==runId||!Number.isSafeInteger(v.revision)||v.revision<1||!v.value||typeof v.value!=='object'||Array.isArray(v.value))throw invalid();
  return {revision:v.revision,value:structuredClone(v.value)};
 }
 function compareAndSet(lease,runId,expectedRevision,value){
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||!value||typeof value!=='object'||Array.isArray(value))throw invalid();
  const old=load(lease,runId),revision=(old?.revision??0)+1;
  if((old?.revision??0)!==expectedRevision||!Number.isSafeInteger(revision))throw invalid();
  bind(lease).put('workflow-run',runId,{version:1,runId,revision,value});return revision;
 }
 return Object.freeze({bind,ownerKey,withLease,current,currentLease,workflowStore:Object.freeze({load,compareAndSet})});
}
module.exports={createPrivateWorkflowScope};
