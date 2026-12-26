'use strict';

const {createHash,randomUUID}=require('node:crypto');
const TOOLKIT=/^[a-z][a-z0-9_-]{0,63}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ID=/^[A-Za-z0-9_-]{1,160}$/;
const STATES=new Set(['submitting','claimed','link_requested','link_issued','callback_ready','callback_processing',
  'verified_active','already_connected','no_auth','unknown','busy','unavailable','callback_not_run',
  'expired_unconfirmed','not_run','closed_verified','unverified']);
const RETRYABLE_TERMINAL=new Set(['not_run','closed_verified']);
const STATUS_STATES=new Set(['claimed','link_requested','link_issued','callback_ready','callback_processing',
  'verified_active','unknown','callback_not_run','expired_unconfirmed','not_run','closed_verified']);
const ACTIVE=new Set(['submitting','claimed','link_requested','link_issued','callback_ready','callback_processing']);
const MESSAGES=Object.freeze({
  awaiting_authorization:'Check this exact browser authorization attempt. If the browser did not open, reconnecting is not yet safe.',
  preparing:'Connection setup is pending. Check this exact attempt; do not start another link.',
  verifying:'Verifying authorization for this exact connection attempt.',
  verified_active:'Connection verified. Refresh your apps.',
  already_connected:'Your app is already connected. Refresh your apps.',
  no_auth:'This app does not require an account.',
  unknown:'Connection setup could not be confirmed. Contact support before starting another attempt.',
  unavailable:'Verified connected-app authorization is not available. Contact support before reconnecting.',
  busy:'Another connection attempt is unresolved. Contact support before reconnecting.',
  paused:'Connection status paused. Resume to check the same attempt; this does not revoke browser authorization.',
  expired_unconfirmed:'Authorization expired or remains unconfirmed. Check status or contact support before reconnecting.',
  not_run:'The server verified that this connection attempt did not start. You may request a new connection.',
  closed_verified:'The previous connection attempt is confirmed closed. You may request a new connection.',
  account_changed:'The signed-in account changed. Refresh connected apps.',
  not_found:'This connection attempt is not available for the current account.',
});
const publicResult=(state,handle)=>Object.freeze({state,...(handle&&{handle}),message:MESSAGES[state]??MESSAGES.unknown});

function safeConnectUrl(value){
  if(typeof value!=='string'||value.length>4096)return '';
  try{
    const url=new URL(value);
    // Exact documented provider-hosted origin and path. No arbitrary URL,
    // locally supplied redirect, credentials, non-default port, or fragment.
    return url.origin==='https://connect.composio.dev'&&!url.username&&!url.password&&!url.hash&&
      /^\/link\/[A-Za-z0-9_-]{1,200}\/?$/.test(url.pathname)?url.href:'';
  }catch{return '';}
}
function normalizedScope(raw){
  if(raw?.verified!==true||!(/^[a-f0-9]{24}$/.test(raw.accountId??''))||!ID.test(raw.installationId??'')||
     !Number.isSafeInteger(raw.epoch)||raw.epoch<0||raw.signal?.aborted)return null;
  try{
    const uri=new URL(raw.issuer);
    if(uri.protocol!=='https:'||uri.username||uri.password||uri.search||uri.hash)return null;
    const issuer=uri.href.replace(/\/+$/,'');
    const lease=raw.lease??raw;
    if(lease!==raw&&(lease.accountId!==raw.accountId||lease.installationId!==raw.installationId||
      lease.epoch!==raw.epoch||lease.issuer?.replace(/\/+$/,'')!==issuer||lease.signal?.aborted))return null;
    const binding=createHash('sha256').update(JSON.stringify([issuer,raw.accountId,raw.installationId])).digest('hex');
    return Object.freeze({issuer,accountId:raw.accountId,installationId:raw.installationId,sessionEpoch:raw.installationId,
      epoch:raw.epoch,binding,lease});
  }catch{return null;}
}
function date(value){return typeof value==='string'&&value.length<=80&&Number.isFinite(Date.parse(value));}
function recordValid(r,scope){
  return r&&typeof r==='object'&&!Array.isArray(r)&&Object.keys(r).every(k=>
    ['binding','handle','toolkit','clientRequestId','attemptId','expiresAt','state','paused'].includes(k))&&
    r.binding===scope.binding&&UUID.test(r.handle??'')&&TOOLKIT.test(r.toolkit??'')&&UUID.test(r.clientRequestId??'')&&
    (r.attemptId===null||UUID.test(r.attemptId??''))&&(r.expiresAt===null||date(r.expiresAt))&&
    STATES.has(r.state)&&typeof r.paused==='boolean';
}
function badReceipt(res){
  return !res||typeof res!=='object'||Array.isArray(res)||
    ['callbackNonce','nonce','token','accessToken','access_token','session_uri'].some(k=>Object.hasOwn(res,k));
}
function viewRecord(record,now){
  let state=record.state;
  if(record.paused)return publicResult('paused',record.handle);
  if(state==='submitting'||state==='unverified')state='unknown';
  else if(ACTIVE.has(state)){
    if(record.attemptId&&date(record.expiresAt)&&Date.parse(record.expiresAt)<=now())state='expired_unconfirmed';
    else state=state==='callback_ready'?'awaiting_authorization':state==='callback_processing'?'verifying':'preparing';
  }
  else if(state==='callback_not_run')state='unknown';
  return publicResult(state,record.handle);
}

/**
 * Main-process only. All four adapters are required: verified current owner
 * lease, generation-bound HTTP, encrypted durable owner journal, and the
 * trusted native external-browser opener. No renderer/model supplies a URL,
 * provider attempt ID, owner, installation, token or callback nonce.
 */
function createFlowAppConnectAttempts({getScope,requestForScope,journal,openTrustedUrl,isCapabilityReady,validateLaunchUrl=safeConnectUrl,now=Date.now}={}){
  let generation=0;
  const pending=new Map(),polling=new Map();
  const configured=typeof getScope==='function'&&typeof requestForScope==='function'&&
    typeof journal?.read==='function'&&typeof journal?.write==='function'&&typeof openTrustedUrl==='function';
  const capture=()=>{if(!configured)return null;try{return normalizedScope(getScope());}catch{return null;}};
  const currentScope=(scope,gen=generation)=>{
    if(!scope||gen!==generation)return false;
    const next=capture();
    return !!next&&next.binding===scope.binding&&next.epoch===scope.epoch&&!scope.lease?.signal?.aborted;
  };
  function requireCurrent(scope,gen){if(!currentScope(scope,gen))throw new Error('account_changed');}
  function read(scope,gen){
    requireCurrent(scope,gen);
    const rows=journal.read(scope)??[];
    if(!Array.isArray(rows)||rows.length>64||rows.some(r=>!recordValid(r,scope))||
      new Set(rows.map(r=>r.toolkit)).size!==rows.length||new Set(rows.map(r=>r.handle)).size!==rows.length)throw new Error('private_journal_unavailable');
    requireCurrent(scope,gen);
    return rows.map(r=>({...r}));
  }
  function put(scope,gen,record){
    const rows=read(scope,gen),next=rows.filter(r=>r.handle!==record.handle&&r.toolkit!==record.toolkit);
    next.push(record);
    if(next.length>64||!recordValid(record,scope))throw new Error('private_journal_unavailable');
    requireCurrent(scope,gen);
    // Adapter must durably commit encrypted owner-scoped metadata. Read back
    // before any provider request or native browser launch. Never store URLs.
    journal.write(scope,next);
    requireCurrent(scope,gen);
    const persisted=read(scope,gen).find(r=>r.handle===record.handle);
    if(!persisted||JSON.stringify(persisted)!==JSON.stringify(record))throw new Error('private_journal_unavailable');
    return persisted;
  }
  const find=(scope,gen,handle)=>read(scope,gen).find(r=>r.handle===handle);
  function patch(scope,gen,handle,fields){
    const record=find(scope,gen,handle);
    if(!record)throw new Error('account_changed');
    return put(scope,gen,{...record,...fields});
  }
  function current(toolkit){
    const scope=capture(),gen=generation;
    if(!scope||!TOOLKIT.test(toolkit??''))return null;
    try{const row=read(scope,gen).find(r=>r.toolkit===toolkit);return row?viewRecord(row,now):null;}
    catch{return publicResult(currentScope(scope,gen)?'unavailable':'account_changed');}
  }
  function connect(toolkit){
    const scope=capture(),gen=generation;
    if(!scope||typeof isCapabilityReady==='function'&&isCapabilityReady(scope,toolkit)!==true)return Promise.resolve(publicResult('unavailable'));
    if(!TOOLKIT.test(toolkit??''))return Promise.resolve(publicResult('not_found'));
    const key=JSON.stringify([scope.binding,scope.epoch,toolkit,gen]);
    if(pending.has(key))return pending.get(key);
    // Register the single-flight before dispatch; duplicate clicks share the
    // same receipt, while the durable backend CAS handles separate installs.
    const task=Promise.resolve().then(()=>start(scope,gen,toolkit)).finally(()=>{if(pending.get(key)===task)pending.delete(key);});
    pending.set(key,task);
    return task;
  }
  async function start(scope,gen,toolkit){
    let local;
    try{
      const previous=read(scope,gen).find(r=>r.toolkit===toolkit);
      if(previous&&(previous.paused||!RETRYABLE_TERMINAL.has(previous.state)))return viewRecord(previous,now);
      local=put(scope,gen,{binding:scope.binding,handle:randomUUID(),toolkit,clientRequestId:randomUUID(),
        attemptId:null,expiresAt:null,state:'submitting',paused:false});
    }catch{return publicResult(currentScope(scope,gen)?'unavailable':'account_changed');}
    let result;
    try{
      requireCurrent(scope,gen);
      result=await requestForScope(scope,'/v1/composio/connect-attempt',{method:'POST',body:{toolkit,clientRequestId:local.clientRequestId}});
      requireCurrent(scope,gen);
    }catch(error){
      if(!currentScope(scope,gen))return publicResult('account_changed');
      // A verifier-required error can also follow a link whose registration
      // failed. Never infer not-run from HTTP status; retain this local fence.
      const state=error?.code==='COMPOSIO_CONNECTION_VERIFIER_REQUIRED'&&!error?.state?'unavailable':'unknown';
      try{return viewRecord(patch(scope,gen,local.handle,{state}),now);}catch{return publicResult(state);}
    }
    try{
      if(badReceipt(result)||!STATES.has(result.state)||result.state==='submitting'||
        (result.toolkit!==undefined&&result.toolkit!==toolkit))return viewRecord(patch(scope,gen,local.handle,{state:'unknown'}),now);
      const state=result.state;
      if(state==='already_connected'||state==='no_auth'){
        if(result.redirectUrl!==undefined)return viewRecord(patch(scope,gen,local.handle,{state:'unknown'}),now);
        return viewRecord(patch(scope,gen,local.handle,{state}),now);
      }
      if(!UUID.test(result.attemptId??'')||!date(result.expiresAt)){
        const safe=state==='unavailable'?'unavailable':state==='busy'?'busy':'unknown';
        return viewRecord(patch(scope,gen,local.handle,{state:safe}),now);
      }
      const receipt={attemptId:result.attemptId,expiresAt:result.expiresAt};
      if(state!=='callback_ready'){
        if(result.redirectUrl!==undefined)return viewRecord(patch(scope,gen,local.handle,{...receipt,state:'unknown'}),now);
        return viewRecord(patch(scope,gen,local.handle,{...receipt,state}),now);
      }
      const url=validateLaunchUrl(result.redirectUrl,scope),expires=Date.parse(result.expiresAt);
      if(!url||expires<=now()||expires>now()+630000)return viewRecord(patch(scope,gen,local.handle,{...receipt,state:'unknown'}),now);
      const saved=patch(scope,gen,local.handle,{...receipt,state:'callback_ready'});
      // Persist the exact provider attempt before the only native URL launch.
      // A restart or repeated click will never re-open the lost URL.
      if(saved.paused)return viewRecord(saved,now);
      requireCurrent(scope,gen);
      let opened=false;
      const canOpen=()=>{
        if(!currentScope(scope,gen))return false;
        try{const row=find(scope,gen,local.handle);return !!row&&row.state==='callback_ready'&&!row.paused&&
          row.attemptId===saved.attemptId&&Date.parse(row.expiresAt)>now();}catch{return false;}
      };
      try{if(canOpen())opened=await openTrustedUrl(scope,url,canOpen,toolkit)===true;}catch{}
      if(!currentScope(scope,gen))return publicResult('account_changed');
      if(!opened)return viewRecord(patch(scope,gen,local.handle,{state:'unknown'}),now);
      return viewRecord(find(scope,gen,local.handle),now);
    }catch{
      // A durable submitting/issued fence remains if storage fails. Never
      // launch/retry on an ambiguous local commit or account transition.
      return publicResult(currentScope(scope,gen)?'unknown':'account_changed');
    }
  }
  function status(handle){
    const scope=capture(),gen=generation;
    if(!scope||!UUID.test(handle??''))return Promise.resolve(publicResult('not_found'));
    const key=JSON.stringify([scope.binding,scope.epoch,handle,gen]);
    if(polling.has(key))return polling.get(key);
    const task=Promise.resolve().then(()=>poll(scope,gen,handle)).finally(()=>{if(polling.get(key)===task)polling.delete(key);});
    polling.set(key,task);
    return task;
  }
  async function poll(scope,gen,handle){
    let record;
    try{record=find(scope,gen,handle);}catch{return publicResult(currentScope(scope,gen)?'unavailable':'account_changed');}
    if(!record)return publicResult('not_found');
    if(record.paused||!record.attemptId||RETRYABLE_TERMINAL.has(record.state)||record.state==='verified_active')return viewRecord(record,now);
    const query=new URLSearchParams({toolkit:record.toolkit,attemptId:record.attemptId});
    try{
      requireCurrent(scope,gen);
      const res=await requestForScope(scope,'/v1/composio/connect-attempt?'+query,{method:'GET'});
      requireCurrent(scope,gen);
      const latest=find(scope,gen,handle);
      if(!latest||latest.paused||latest.attemptId!==record.attemptId)return latest?viewRecord(latest,now):publicResult('not_found');
      if(badReceipt(res)||res.redirectUrl!==undefined||res.attemptId!==record.attemptId||res.expiresAt!==record.expiresAt||
         (res.toolkit!==undefined&&res.toolkit!==record.toolkit)||!STATUS_STATES.has(res.state))
        return viewRecord(patch(scope,gen,handle,{state:'unknown'}),now);
      return viewRecord(patch(scope,gen,handle,{state:res.state}),now);
    }catch{
      if(!currentScope(scope,gen))return publicResult('account_changed');
      // A failed poll is not a provider outcome. Keep the exact attempt and
      // existing fence; never interpret 404/timeout as permission to reconnect.
      try{const latest=find(scope,gen,handle);return latest?.paused?viewRecord(latest,now):viewRecord(patch(scope,gen,handle,{state:'unknown'}),now);}
      catch{return publicResult('unknown');}
    }
  }
  function cancel(handle){
    const scope=capture(),gen=generation;
    if(!scope||!UUID.test(handle??''))return publicResult('not_found');
    try{const row=find(scope,gen,handle);return row?viewRecord(patch(scope,gen,handle,{paused:true}),now):publicResult('not_found');}
    catch{return publicResult('unavailable');}
  }
  function resume(handle){
    const scope=capture(),gen=generation;
    if(!scope||!UUID.test(handle??''))return Promise.resolve(publicResult('not_found'));
    try{const row=find(scope,gen,handle);if(!row)return Promise.resolve(publicResult('not_found'));patch(scope,gen,handle,{paused:false});}
    catch{return Promise.resolve(publicResult('unavailable'));}
    return status(handle);
  }
  function clear(){generation++;pending.clear();polling.clear();} // durable records survive sign-out/restart
  return Object.freeze({connect,status,cancel,resume,current,clear,isReady:toolkit=>{const scope=capture();return !!scope&&(typeof isCapabilityReady!=='function'||isCapabilityReady(scope,toolkit)===true);}});
}

module.exports={createFlowAppConnectAttempts,safeConnectUrl};
