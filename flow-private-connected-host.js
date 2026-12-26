'use strict';
const {createHash}=require('node:crypto');
const {normalizedIdentity}=require('./flow-owner-session');
const {createReviewedActionClient}=require('./flow-reviewed-action-client');
const {safeConnectUrl}=require('./flow-app-connect-attempt');
const {createProductionConnect,safeSetupUrl,ORIGIN}=require('./flow-production-connect');
const {STAGING_CAPABILITY_PATH,createStagingCapabilityGate}=require('./flow-connected-staging-policy');

// There is no release-configured callback verifier or independent review
// origin yet. Only host/test construction can supply a trusted capability;
// neither renderer preferences, model text, nor server links enable it.
// Compatibility status sentinel only, never accepted as enabling input.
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
  'GOOGLECALENDAR_LIST_CALENDARS','GOOGLECALENDAR_EVENTS_LIST','GOOGLECALENDAR_EVENTS_GET',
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

function createPrivateConnectedHost({session,storage,getAuth,isAppsAvailable=()=>false,sendApi,openExternal,stagingPin=null,fetchImpl=globalThis.fetch,now=Date.now}){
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
  const stage=createStagingCapabilityGate({stagingPin,ownerCurrent:isCurrent,enabled:()=>isAppsAvailable()===true,now,
    requestCapability:(lease,signal)=>transport(STAGING_CAPABILITY_PATH,{lease,verb:'GET',signal:AbortSignal.any([signal,AbortSignal.timeout(5000)].filter(Boolean)),noAuthRetry:true,privileged:true})});
  function routeKind(apiPath,verb,body){
    if(typeof apiPath!=='string'||apiPath.length>4096||!apiPath.startsWith('/')||apiPath.includes('\\')||apiPath.includes('#'))return null;
    const pathname=apiPath.split('?')[0];
    if(verb==='GET'&&/^\/v1\/composio\/(?:toolkits|toolkit-status|search|tool-meta|tool-schema|github-repository-summary)$/.test(pathname))return 'read';
    if(verb==='POST'&&apiPath==='/v1/composio/execute')return legacyReadEnvelope(body)?'read':null;
    // The capability discovery endpoint itself is internal-only, never a tool.
    if(pathname==='/v1/composio/connect-attempt'){
      if(verb==='POST'&&apiPath===pathname&&plain(body)&&Object.keys(body).length===2&&TOOLKIT.test(body.toolkit??'')&&UUID.test(body.clientRequestId??''))return 'connectionAttempts';
      if(verb==='GET'&&body===undefined&&apiPath!==pathname){
        const query=new URLSearchParams(apiPath.slice(pathname.length+1));
        if([...query.keys()].length===2&&query.getAll('toolkit').length===1&&query.getAll('attemptId').length===1&&
          TOOLKIT.test(query.get('toolkit')??'')&&UUID.test(query.get('attemptId')??''))return 'connectionAttempts';
      }
      return null;
    }
    if(apiPath===pathname){
      if(verb==='POST'&&pathname==='/v2/composio/actions/prepare'&&plain(body)&&Object.keys(body).length===3&&
        UUID.test(body.clientActionId??'')&&['GMAIL_CREATE_EMAIL_DRAFT','GMAIL_SEND_EMAIL'].includes(body.tool)&&plain(body.arguments))return 'reviewedActions';
      const match=pathname.match(/^\/v2\/composio\/actions\/([^/]+)\/(status|cancel|execute)$/);
      if(match&&UUID.test(match[1])&&body===undefined&&(match[2]==='status'?verb==='GET':verb==='POST'))return 'reviewedActions';
    }
    return null;
  }
  async function transport(apiPath,{lease,verb,body,signal,noAuthRetry=false,privileged=true,capabilityKind}){
    const current=()=>isCurrent(lease)&&(!privileged||isAppsAvailable())&&!signal?.aborted&&(!capabilityKind||stage.current(lease,capabilityKind));
    if(!current())throw fail();
    const auth=authFor(lease);
    const requestSignal=AbortSignal.any([lease.signal,signal,AbortSignal.timeout(65_000)].filter(Boolean));
    const scopedFetch=(url,init)=>{
      if(!current()||requestSignal.aborted||new URL(url).href!==new URL(lease.issuer+apiPath).href)throw fail();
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
  async function boundRequest(apiPath,{method='GET',body,signal,noAuthRetry=false,ownerLease}={},capabilityScope=null){
    const lease=ownerLease??session.capture(),verb=String(method).toUpperCase();
    const kind=routeKind(apiPath,verb,body);
    if(!kind||(kind!=='read'&&capabilityScope!==kind)||(kind==='read'&&capabilityScope!==null))throw fail();
    const privileged=!/^\/v1\/composio\/(?:toolkits)(?:\?|$)/.test(apiPath);
    if(kind!=='read'){
      // Revalidate the exact bound capability before every mutation/launch
      // preparation. Status polls may use a <=30s same-lease receipt.
      if(!await stage.refresh(lease,kind,signal,{force:verb==='POST'})||!stage.current(lease,kind))throw fail();
      noAuthRetry=true;
    }
    return transport(apiPath,{lease,verb,body,signal,noAuthRetry,privileged,capabilityKind:kind==='read'?null:kind});
  }
  // Generic connected-tool transport remains read-only even in an explicitly
  // pinned stage. Only the two protected internal clients reach their route family.
  const request=(apiPath,options)=>boundRequest(apiPath,options,null);
  async function trackedOpen(lease,url,canOpen,kind,authorizeUrl){
    const allowed=()=>isAppsAvailable()&&isCurrent(lease)&&typeof canOpen==='function'&&canOpen()===true&&authorizeUrl(url);
    if(!allowed())return false;
    return session.effect(allowed,async()=>{
      if(!allowed()||!await stage.refresh(lease,kind,null,{force:true})||!allowed()||!stage.current(lease,kind))return false;
      // The browser receives only the exact independent review/provider URL,
      // never the native bearer, identity or user-supplied URL.
      await openExternal(url);
      return true;
    });
  }
  const stagedLease=()=>{const lease=enabledLease();return stage.eligible(lease)?lease:null;};
  const production=createProductionConnect({current:isCurrent,enabled:isAppsAvailable,transport,openExternal,effect:(guard,work)=>session.effect(guard,work),now});
  const productionScope=lease=>lease?.issuer===ORIGIN;
  const attemptLease=()=>{const lease=enabledLease();return production.eligible(lease)?lease:stagedLease();};
  const connectionAttempts={
    getScope:()=>{const lease=attemptLease();return lease?{...lease,verified:true,lease}:null;},
    isCapabilityReady:(scope,toolkit)=>productionScope(scope?.lease)?production.ready(scope.lease,toolkit):stage.current(scope?.lease,'connectionAttempts'),
    validateLaunchUrl:(value,scope)=>productionScope(scope?.lease)?safeSetupUrl(value):safeConnectUrl(value),
    // A small local enum only; the renderer never gets provider secrets or
    // claims that an unavailable verifier means a user has disconnected.
    unavailableReason:toolkit=>productionScope(session.capture())?production.reason(session.capture(),toolkit):!isAppsAvailable()?'apps_disabled':!stage.pin?'authorization_not_configured':!stagedLease()?'account_unverified':'authorization_unavailable',
    getCapabilities:()=>{const lease=attemptLease();return productionScope(lease)?production.capabilities(lease):null;},
    refreshCapability:()=>{const lease=attemptLease();return productionScope(lease)?production.refresh(lease):stage.refresh(lease,'connectionAttempts',null,{force:true});},
    requestForScope:(scope,path,options)=>{if(!isCurrent(scope?.lease)||scope.binding!==bindingFor(scope.lease))throw fail();return productionScope(scope.lease)?production.request(scope.lease,path,options):boundRequest(path,{...options,ownerLease:scope.lease,noAuthRetry:true},'connectionAttempts');},
    journal:{
      read(scope){if(!isCurrent(scope.lease)||scope.binding!==bindingFor(scope.lease))throw fail();return storage.bind(scope.lease,'connect-attempt-journal',rows=>validRows(scope.lease,rows)).get()??[];},
      write(scope,rows){if(!isCurrent(scope.lease)||scope.binding!==bindingFor(scope.lease))throw fail();return storage.bind(scope.lease,'connect-attempt-journal',value=>validRows(scope.lease,value)).put(rows);},
    },
    openTrustedUrl:(scope,url,canOpen,toolkit)=>productionScope(scope.lease)?production.open(scope.lease,url,canOpen,toolkit):trackedOpen(scope.lease,url,canOpen,'connectionAttempts',value=>{try{return safeConnectUrl(value)===value&&!new URL(value).search;}catch{return false;}}),
  };
  const reviewLease=()=>{const lease=stagedLease();return stage.current(lease,'reviewedActions')?lease:null;};
  const client=createReviewedActionClient({request:(path,options)=>boundRequest(path,options,'reviewedActions'),getOwnerLease:reviewLease,isOwnerCurrent:isCurrent,trustedReviewOrigin:stage.pin?.reviewOrigin,
    openReview:(url,lease,canOpen)=>trackedOpen(lease,url,canOpen,'reviewedActions',value=>{try{const u=new URL(value);return !!stage.pin&&u.origin===stage.pin.reviewOrigin&&!u.username&&!u.password&&!u.hash&&!u.search&&u.pathname.startsWith('/v2/composio/actions/review/')&&UUID.test(u.pathname.slice('/v2/composio/actions/review/'.length));}catch{return false;}}),
  });
  const reviewClient=Object.freeze({...client,prepareCapability:async({account,guard,signal}={})=>{
    const lease=stagedLease();
    const current=()=>lease?.accountId===String(account)&&!signal?.aborted&&guard?.()===true&&isCurrent(lease);
    return current()&&await stage.refresh(lease,'reviewedActions',signal,{force:true})&&current()&&stage.current(lease,'reviewedActions');
  }});
  return Object.freeze({request,accountKey,connectedAccount:()=>{const lease=session.capture();return isCurrent(lease)?lease.accountId:'';},connectionAttempts,reviewClient});
}
module.exports={createPrivateConnectedHost,DEFAULT_CONNECTED_CAPABILITIES};
