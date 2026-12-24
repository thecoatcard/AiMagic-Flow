'use strict';
const {createHash}=require('node:crypto');
const {normalizedIdentity}=require('./flow-owner-session');
const {createReviewedActionClient}=require('./flow-reviewed-action-client');
const {safeConnectUrl}=require('./flow-app-connect-attempt');

// There is no release-configured callback verifier or independent review
// origin yet. Only host/test construction can supply a trusted capability;
// neither renderer preferences, model text, nor server links enable it.
const DEFAULT_CONNECTED_CAPABILITIES=Object.freeze({connectionAttempts:false,reviewOrigin:null});
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ACCOUNT=/^[a-f0-9]{24}$/;
// Keep this narrow legacy read transport contract aligned with the verified
// server read policy. It is not a substitute for fresh metadata/schema,
// private connection proof or user intent checks in the tool and server.
const LEGACY_READS=new Set([
  'GMAIL_FETCH_EMAILS','GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID','GMAIL_FETCH_MESSAGE_BY_THREAD_ID',
  'GMAIL_FETCH_THREAD_BY_THREAD_ID','GMAIL_GET_MESSAGE','GMAIL_GET_EMAIL','GMAIL_GET_THREAD',
  'NOTION_SEARCH','NOTION_SEARCH_NOTION_PAGE','NOTION_RETRIEVE_PAGE','NOTION_GET_PAGE','NOTION_GET_PAGE_MARKDOWN',
  'NOTION_FETCH_BLOCK_CONTENTS','NOTION_LIST_BLOCK_CHILDREN','NOTION_FETCH_BLOCK_METADATA','NOTION_GET_BLOCK',
  'GITHUB_GET_REPOSITORY_CONTENT','GITHUB_GET_REPOSITORY','GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER',
  'GOOGLESHEETS_SEARCH_SPREADSHEETS','GOOGLESHEETS_GET_SHEET_NAMES','GOOGLESHEETS_VALUES_GET',
  'GOOGLEDRIVE_FIND_FILE','GOOGLEDRIVE_LIST_FILES','GOOGLEDRIVE_GET_FILE_METADATA',
]);
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
function legacyReadEnvelope(body){
  if(!plain(body)||!LEGACY_READS.has(body.tool)||!plain(body.arguments)||
    !Object.keys(body).every(key=>['tool','arguments','readConnectionMarker'].includes(key)))return false;
  const walk=(value,depth=0)=>{
    if(depth>12)return false;
    if(Array.isArray(value))return value.length<=100&&value.every(item=>walk(item,depth+1));
    if(plain(value))return Object.entries(value).every(([name,item])=>{
      const key=name.replace(/[_-]/g,'').toLowerCase();
      if(['accountid','connectedaccountid','connectedaccount','composioaccountid','composioaccount','sessionid','installationid','authconfig','authconfigid','owner','ownerid'].includes(key))return false;
      if(key==='userid'&&!(depth===0&&body.tool.startsWith('GMAIL_')&&name==='user_id'&&item==='me'))return false;
      return walk(item,depth+1);
    });
    return value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value);
  };
  return walk(body.arguments);
}
const TOOLKIT=/^[a-z][a-z0-9_-]{0,63}$/;
const STATES=new Set(['submitting','claimed','link_requested','link_issued','callback_ready','callback_processing','verified_active','already_connected','no_auth','unknown','busy','unavailable','callback_not_run','expired_unconfirmed','not_run','closed_verified','unverified']);
const fail=()=>Object.assign(Error('Verified connected-app account or capability is unavailable or changed.'),{code:'COMPOSIO_IDENTITY_UPGRADE_REQUIRED'});
const bindingFor=lease=>createHash('sha256').update(JSON.stringify([lease.issuer,lease.accountId,lease.installationId])).digest('hex');
function validRows(lease,rows){
  const keys=['binding','handle','toolkit','clientRequestId','attemptId','expiresAt','state','paused'];
  return Array.isArray(rows)&&rows.length<=64&&rows.every(r=>r&&typeof r==='object'&&!Array.isArray(r)&&Object.keys(r).length===keys.length&&Object.keys(r).every(k=>keys.includes(k))&&
    r.binding===bindingFor(lease)&&UUID.test(r.handle??'')&&TOOLKIT.test(r.toolkit??'')&&UUID.test(r.clientRequestId??'')&&
    (r.attemptId===null||UUID.test(r.attemptId??''))&&(r.expiresAt===null||typeof r.expiresAt==='string'&&r.expiresAt.length<=80&&Number.isFinite(Date.parse(r.expiresAt)))&&STATES.has(r.state)&&typeof r.paused==='boolean')&&
    new Set(rows.map(r=>r.handle)).size===rows.length&&new Set(rows.map(r=>r.toolkit)).size===rows.length;
}

function createPrivateConnectedHost({session,storage,getAuth,isAppsAvailable=()=>false,sendApi,openExternal,capabilities=DEFAULT_CONNECTED_CAPABILITIES,fetchImpl=globalThis.fetch}){
  const allowedConnect=capabilities?.connectionAttempts===true;
  const reviewOrigin=capabilities?.reviewOrigin??undefined;
  function authFor(lease){
    if(!lease||!ACCOUNT.test(lease.accountId??'')||!session.isCurrent(lease)||lease.signal?.aborted)throw fail();
    const auth=getAuth();
    const identity=normalizedIdentity({issuer:auth.gatewayUrl,accountId:auth.user?.accountId,installationId:auth.installationId});
    if(!identity||identity.issuer!==lease.issuer||identity.accountId!==lease.accountId||identity.installationId!==lease.installationId||
      typeof auth.accessToken!=='string'||!auth.accessToken)throw fail();
    return auth;
  }
  const isCurrent=lease=>{try{authFor(lease);return true;}catch{return false;}};
  const enabledLease=()=>{const lease=session.capture();return isAppsAvailable()&&isCurrent(lease)?lease:null;};
  const accountKey=()=>{const lease=session.capture();return isCurrent(lease)?JSON.stringify([lease.issuer,lease.accountId,lease.installationId]):'';};
  function routeAllowed(apiPath,verb,body){
    if(typeof apiPath!=='string'||apiPath.length>4096||!apiPath.startsWith('/')||apiPath.includes('\\')||apiPath.includes('#'))return false;
    const pathname=apiPath.split('?')[0];
    if(verb==='GET'&&/^\/v1\/composio\/(?:toolkits|toolkit-status|search|tool-meta|tool-schema|github-repository-summary)$/.test(pathname))return true;
    // The tool layer exposes this legacy endpoint only after its verified-read
    // branch; the backend independently rejects every mutation at the route.
    if(verb==='POST'&&apiPath==='/v1/composio/execute')return legacyReadEnvelope(body);
    if(allowedConnect&&pathname==='/v1/composio/connect-attempt'&&(verb==='GET'||verb==='POST'&&apiPath===pathname))return true;
    if(reviewOrigin&&apiPath===pathname){
      if(verb==='POST'&&pathname==='/v2/composio/actions/prepare')return true;
      const match=pathname.match(/^\/v2\/composio\/actions\/([^/]+)\/(status|cancel|execute)$/);
      if(match&&UUID.test(match[1])&&(match[2]==='status'?verb==='GET':verb==='POST'))return true;
    }
    return false;
  }
  async function request(apiPath,{method='GET',body,signal,noAuthRetry=false,ownerLease}={}){
    const lease=ownerLease??session.capture(),verb=String(method).toUpperCase();
    if(!routeAllowed(apiPath,verb,body))throw fail();
    const privileged=!/^\/v1\/composio\/(?:toolkits)(?:\?|$)/.test(apiPath);
    const current=()=>isCurrent(lease)&&(!privileged||isAppsAvailable())&&!signal?.aborted;
    if(!current())throw fail();
    const auth=authFor(lease);
    const requestSignal=AbortSignal.any([lease.signal,signal,AbortSignal.timeout(65_000)].filter(Boolean));
    const scopedFetch=(url,init)=>{
      if(!current()||requestSignal.aborted||new URL(url).origin!==new URL(lease.issuer).origin)throw fail();
      return fetchImpl(url,{...init,signal:requestSignal,redirect:'error'});
    };
    const refresh=verb==='GET'&&!noAuthRetry?async()=>{
      if(!current()||requestSignal.aborted)return null;
      const token=await auth.onUnauthorizedRefresh?.();
      return current()&&!requestSignal.aborted&&typeof token==='string'?token:null;
    }:undefined;
    const result=await sendApi({gatewayUrl:lease.issuer,accessToken:auth.accessToken,path:apiPath,method:verb,body,signal:requestSignal,onUnauthorizedRefresh:refresh,fetchImpl:scopedFetch});
    if(!current()||requestSignal.aborted)throw fail();
    return result;
  }
  function trackedOpen(lease,url,canOpen,authorizeUrl){
    const permitted=()=>isAppsAvailable()&&isCurrent(lease)&&typeof canOpen==='function'&&canOpen()===true&&authorizeUrl(url);
    if(!permitted())return Promise.resolve(false);
    return session.effect(permitted,async()=>{
      if(!permitted())return false;
      await openExternal(url);
      return true;
    });
  }
  const connectionAttempts={
    getScope:()=>{const lease=allowedConnect?enabledLease():null;return lease?{...lease,verified:true,lease}:null;},
    requestForScope:(scope,path,options)=>request(path,{...options,ownerLease:scope.lease,noAuthRetry:true}),
    journal:{
      read(scope){if(!isCurrent(scope.lease)||scope.binding!==bindingFor(scope.lease))throw fail();return storage.bind(scope.lease,'connect-attempt-journal',rows=>validRows(scope.lease,rows)).get()??[];},
      write(scope,rows){if(!isCurrent(scope.lease)||scope.binding!==bindingFor(scope.lease))throw fail();return storage.bind(scope.lease,'connect-attempt-journal',value=>validRows(scope.lease,value)).put(rows);},
    },
    openTrustedUrl:(scope,url,canOpen)=>trackedOpen(scope.lease,url,canOpen,value=>safeConnectUrl(value)===value),
  };
  const reviewClient=createReviewedActionClient({request,getOwnerLease:enabledLease,isOwnerCurrent:isCurrent,trustedReviewOrigin:reviewOrigin,
    openReview:(url,lease,canOpen)=>trackedOpen(lease,url,canOpen,value=>{try{const u=new URL(value);return !!reviewOrigin&&u.origin===reviewOrigin&&!u.username&&!u.password&&!u.hash&&!u.search&&/^\/v2\/composio\/actions\/review\/[0-9a-f-]{36}$/i.test(u.pathname);}catch{return false;}}),
  });
  return Object.freeze({request,accountKey,connectedAccount:()=>{const lease=session.capture();return isCurrent(lease)?lease.accountId:'';},connectionAttempts,reviewClient});
}
module.exports={createPrivateConnectedHost,DEFAULT_CONNECTED_CAPABILITIES};
