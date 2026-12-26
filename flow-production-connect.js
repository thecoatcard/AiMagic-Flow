'use strict';
const ORIGIN='https://aimagicbackend.onrender.com';
const BASE='/v3/composio/project-verifier';
const SUPPORTED=new Set(['gmail','github','notion','googlesheets','googledrive','googlecalendar']);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const exact=(value,keys)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const extra=['reconnect','disconnect','cloudWrites','gmailDraft','gmailSend'];
function validCapability(value){
  if(exact(value,['version','readOnlyConnect','toolkits']))return true;
  if(!exact(value,['version','readOnlyConnect','toolkits','capabilities','unsupportedReasons']))return false;
  return exact(value.capabilities,['readOnlyConnect',...extra])&&value.capabilities.readOnlyConnect===true&&extra.every(k=>value.capabilities[k]===false)&&
    exact(value.unsupportedReasons,extra)&&extra.every(k=>typeof value.unsupportedReasons[k]==='string'&&value.unsupportedReasons[k].length>0&&value.unsupportedReasons[k].length<=500);
}
const states=Object.freeze({prepared:'claimed',setup_bound:'link_requested',link_issued:'link_issued',callback_staged:'callback_processing',callback_bound:'callback_processing',verified_active:'verified_active',not_run:'not_run',closed_verified:'closed_verified',unknown:'unknown',busy:'busy',unavailable:'unavailable'});
function safeSetupUrl(value){
  return typeof value==='string'&&/^https:\/\/aimagicbackend\.onrender\.com\/v3\/composio\/project-verifier\/setup\/[A-Za-z0-9_-]{43}$/.test(value)?value:'';
}
function createProductionConnect({current,enabled,transport,openExternal,effect,now=Date.now}){
  const records=new WeakMap(),pending=new WeakMap();
  const eligible=lease=>!!lease&&lease.issuer===ORIGIN&&current(lease)&&enabled()===true&&!lease.signal?.aborted;
  function ready(lease,toolkit){
    const record=eligible(lease)?records.get(lease):null,age=record?now()-record.at:Infinity;
    return !!record&&age>=0&&age<30000&&(toolkit?record.toolkits.has(toolkit):record.toolkits.size>0);
  }
  function refresh(lease){
    if(!eligible(lease))return Promise.resolve(false);
    if(pending.has(lease))return pending.get(lease);
    records.delete(lease);
    const request=Promise.resolve().then(async()=>{
      try{
        const value=await transport(BASE+'/capabilities?clientCapabilityVersion=2',{lease,verb:'GET',noAuthRetry:true,signal:AbortSignal.timeout(5000)});
        if(!eligible(lease)||!validCapability(value)||value.version!==1||value.readOnlyConnect!==true||!Array.isArray(value.toolkits)||value.toolkits.length>SUPPORTED.size||!value.toolkits.every(x=>SUPPORTED.has(x))||new Set(value.toolkits).size!==value.toolkits.length)return false;
        records.set(lease,{at:now(),toolkits:new Set(value.toolkits),unsupportedReasons:value.unsupportedReasons?Object.freeze({...value.unsupportedReasons}):null});
        return value.toolkits.length>0;
      }catch{return false;}
    }).finally(()=>{if(pending.get(lease)===request)pending.delete(lease);});
    pending.set(lease,request);return request;
  }
  const validReceipt=(v,toolkit,attemptId)=>v.toolkit===toolkit&&UUID.test(v.attemptId??'')&&(!attemptId||v.attemptId===attemptId)&&Number.isSafeInteger(v.expiresAtMs)&&v.expiresAtMs>0&&v.expiresAtMs<=now()+630000&&Object.hasOwn(states,v.state);
  async function request(lease,path,{method,body,signal}){
    if(!eligible(lease))throw Error('Authorization unavailable.');
    let toolkit,attemptId,start=false;
    if(path==='/v1/composio/connect-attempt'&&method==='POST'&&exact(body,['toolkit','clientRequestId'])&&UUID.test(body.clientRequestId)&&SUPPORTED.has(body.toolkit)){
      toolkit=body.toolkit;start=true;path=BASE+'/start';
    }else if(method==='GET'&&path.startsWith('/v1/composio/connect-attempt?')&&body===undefined){
      const query=new URLSearchParams(path.slice('/v1/composio/connect-attempt?'.length));
      toolkit=query.get('toolkit');attemptId=query.get('attemptId');
      if([...query.keys()].length!==2||!SUPPORTED.has(toolkit)||!UUID.test(attemptId??''))throw Error('Invalid authorization status request.');
      path=BASE+'/status/'+attemptId;
    }else throw Error('Invalid authorization request.');
    if(!await refresh(lease)||!ready(lease,toolkit)||signal?.aborted)throw Error('Authorization unavailable.');
    const value=await transport(path,{lease,verb:method,body,signal,noAuthRetry:true});
    if(!eligible(lease)||signal?.aborted)throw Error('Authorization unavailable.');
    if(exact(value,['state'])&&['unavailable','busy','unknown'].includes(value.state))return {state:value.state};
    const hasUrl=Object.hasOwn(value??{},'setupUrl');
    if(!exact(value,hasUrl?['state','attemptId','toolkit','expiresAtMs','setupUrl']:['state','attemptId','toolkit','expiresAtMs'])||!validReceipt(value,toolkit,attemptId))return {state:'unknown'};
    const receipt={toolkit,attemptId:value.attemptId,expiresAt:new Date(value.expiresAtMs).toISOString()};
    if(hasUrl){
      const url=safeSetupUrl(value.setupUrl);
      return start&&value.state==='prepared'&&url&&value.expiresAtMs>now()?{...receipt,state:'callback_ready',redirectUrl:url}:{...receipt,state:'unknown'};
    }
    let state=states[value.state];
    if(state==='verified_active'){
      // Completion is not merely a provider callback. The ordinary account-scoped
      // catalog must independently confirm the current connection.
      try{
        const proof=await transport('/v1/composio/toolkits?slugs='+toolkit,{lease,verb:'GET',signal,noAuthRetry:true});
        if(!eligible(lease)||!Array.isArray(proof?.items)||proof.items.filter(x=>x?.slug===toolkit).length!==1||!proof.items.some(x=>x.slug===toolkit&&x.connected===true&&x.connectionState==='connected'&&x.isNoAuth!==true))state='unknown';
      }catch{state='unknown';}
    }
    return {...receipt,state};
  }
  async function open(lease,url,canOpen,toolkit){
    const allowed=()=>eligible(lease)&&ready(lease,toolkit)&&typeof canOpen==='function'&&canOpen()===true&&safeSetupUrl(url)===url;
    if(!allowed())return false;
    return effect(allowed,async()=>{
      if(!await refresh(lease)||!allowed())return false;
      await openExternal(url);return true;
    });
  }
  const capabilities=lease=>{
    const record=eligible(lease)?records.get(lease):null;
    if(!record||now()-record.at<0||now()-record.at>=30000)return null;
    return {version:1,readOnlyConnect:record.toolkits.size>0,toolkits:[...record.toolkits],capabilities:{readOnlyConnect:record.toolkits.size>0,...Object.fromEntries(extra.map(k=>[k,false]))},...(record.unsupportedReasons&&{unsupportedReasons:{...record.unsupportedReasons}})};
  };
  const reason=(lease,toolkit)=>!enabled()?'apps_disabled':!eligible(lease)?'account_unverified':!SUPPORTED.has(toolkit)||records.has(lease)&&!ready(lease,toolkit)?'toolkit_unsupported':'authorization_unavailable';
  return Object.freeze({eligible,refresh,ready,request,open,reason,capabilities});
}
module.exports={createProductionConnect,safeSetupUrl,ORIGIN};
