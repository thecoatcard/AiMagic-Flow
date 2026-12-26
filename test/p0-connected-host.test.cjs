'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session');
const {createOwnerStore}=require('../flow-owner-store');
const {createPrivateConnectedHost,DEFAULT_CONNECTED_CAPABILITIES}=require('../flow-private-connected-host');
const {createFlowApps}=require('../flow-apps');
const ACCOUNT='abcdefabcdefabcdefabcdef',SECOND='fedcbafedcbafedcbafedcba',ISSUER='https://backend.example.invalid';
const REVIEW=ISSUER,URL='https://connect.composio.dev/link/fixture_link',CAP='/v1/composio/staging-capabilities';
const PIN=Object.freeze({stageId:'p0-stage1',issuer:ISSUER,reviewOrigin:ISSUER,rpId:'backend.example.invalid'});
function setup(t,{capabilities=DEFAULT_CONNECTED_CAPABILITIES,handler,opener}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-p0-host-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let identity={issuer:ISSUER,accountId:ACCOUNT,installationId:'fixture_install_1'},enabled=true;
  let auth={gatewayUrl:ISSUER,user:{accountId:ACCOUNT},installationId:identity.installationId,accessToken:'synthetic-token-a',onUnauthorizedRefresh:async()=>{refreshes++;return 'synthetic-refreshed';}};
  let refreshes=0;
  const session=createOwnerSession({identity:()=>identity});session.sync();
  const crypto={isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v).reverse(),decryptString:v=>Buffer.from(v).reverse().toString()};
  const storage=createOwnerStore({root,session,crypto}),calls=[],capCalls=[],opened=[];
  const stage=capabilities.connectionAttempts||capabilities.reviewOrigin===REVIEW;
  const sendApi=async args=>{if(args.path===CAP){capCalls.push(args);return {version:1,...PIN,accountId:identity.accountId,installationId:identity.installationId,product:'flow',connectionAttempts:capabilities.connectionAttempts===true,reviewedActions:capabilities.reviewOrigin===REVIEW};}calls.push(args);return handler?handler(args):{items:[]};};
  const host=createPrivateConnectedHost({session,storage,getAuth:()=>auth,isAppsAvailable:()=>enabled,
    stagingPin:stage?PIN:null,sendApi,openExternal:async url=>{opened.push(url);return opener?.(url);},fetchImpl:async()=>({ok:true})});
  const apps=createFlowApps({request:host.request,getAccountKey:host.accountKey,store:{read:()=>[],write(){}},connectionAttempts:host.connectionAttempts});
  const switchTo=(accountId=SECOND,installationId='fixture_install_2')=>{session.revoke();identity={issuer:ISSUER,accountId,installationId};auth={...auth,user:{accountId},installationId,accessToken:'synthetic-other-token'};session.sync();};
  return {session,storage,host,apps,calls,capCalls,opened,switchTo,refreshes:()=>refreshes,setEnabled:v=>enabled=v,setAuthPatch:p=>auth={...auth,...p}};
}
test('default host keeps verified read catalogue, but old OAuth/mutation and independent review capability are disabled',async t=>{
 const h=setup(t);
 assert.deepEqual(DEFAULT_CONNECTED_CAPABILITIES,{connectionAttempts:false,reviewOrigin:null});
 assert.equal(h.host.connectedAccount(),ACCOUNT);
 assert.equal(h.host.reviewClient.available('GMAIL_SEND_EMAIL',ACCOUNT),false);
 assert.equal(h.host.reviewClient.reserve({tool:'GMAIL_SEND_EMAIL',account:ACCOUNT,guard:()=>true,args:{}}),null);
 await assert.rejects(()=>h.apps.connect('gmail'),/Verified connected-app authorization/);
 await assert.rejects(()=>h.apps.disconnect(),/independently verified/);
 for(const p of ['/v1/composio/connect','/v1/composio/disconnect-confirmed','/v1/composio/connect-attempt','/v2/composio/actions/prepare'])await assert.rejects(()=>h.host.request(p,{method:'POST'}),/unavailable/);
 for(const body of [
   {tool:'GMAIL_SEND_EMAIL',arguments:{recipient_email:'fixture@example.invalid'}},
   {tool:'UNKNOWN_PROVIDER_ACTION',arguments:{}},
   {tool:'GMAIL_FETCH_EMAILS',arguments:{query:'fixture'},accountId:'wrong'},
   {tool:'GMAIL_FETCH_EMAILS',arguments:{connectedAccountId:'wrong'}},
   {tool:'GMAIL_FETCH_EMAILS',arguments:{user_id:'other@example.invalid'}},
   {tool:'GMAIL_FETCH_EMAILS',arguments:{nested:{session_id:'wrong'}}},
   {tool:'GMAIL_FETCH_EMAILS',arguments:{installation_id:'wrong'}},
 ])await assert.rejects(()=>h.host.request('/v1/composio/execute',{method:'POST',body}),/unavailable/);
 assert.equal(h.calls.length,0);assert.equal(h.opened.length,0);
 await h.apps.page();assert.equal(h.calls[0].path,'/v1/composio/toolkits');
 h.setEnabled(false);await h.apps.page();assert.equal(h.calls.length,2);
 await assert.rejects(()=>h.host.request('/v1/composio/tool-meta?tool=GMAIL_FETCH_EMAILS'),/unavailable/);
});
test('captured transport rejects wrong auth owner/install/issuer and no mutation has a refresh callback',async t=>{
 const h=setup(t),lease=h.session.capture();
 await h.host.request('/v1/composio/execute',{method:'POST',body:{tool:'GMAIL_FETCH_EMAILS',arguments:{query:'fixture'}},ownerLease:lease});
 assert.equal(h.calls[0].accessToken,'synthetic-token-a');assert.equal(h.calls[0].onUnauthorizedRefresh,undefined);
 await h.host.request('/v1/composio/tool-meta?tool=GMAIL_FETCH_EMAILS',{ownerLease:lease});
 assert.equal(typeof h.calls[1].onUnauthorizedRefresh,'function');assert.equal(await h.calls[1].onUnauthorizedRefresh(),'synthetic-refreshed');
 h.setAuthPatch({installationId:'wrong'});await assert.rejects(()=>h.host.request('/v1/composio/toolkits',{ownerLease:lease}),/unavailable/);
 h.switchTo();await assert.rejects(()=>h.host.request('/v1/composio/execute',{method:'POST',ownerLease:lease}),/unavailable/);
 assert.equal(h.calls.length,2);assert.equal(await h.calls[1].onUnauthorizedRefresh(),null);
});
test('explicit test capability opens only the exact persisted opaque attempt and partitions owner/install journal',async t=>{
 const attemptId=randomUUID(),expiresAt=new Date(Date.now()+120000).toISOString();
 let seen;
 const h=setup(t,{capabilities:{connectionAttempts:true,reviewOrigin:null},handler:args=>{
  if(args.path==='/v1/composio/connect-attempt')return {state:'callback_ready',attemptId,expiresAt,redirectUrl:URL};
  if(args.path.startsWith('/v1/composio/connect-attempt?'))return {state:'verified_active',attemptId,expiresAt};
  return {items:[]};
 },opener:()=>{seen=h.storage.bind(h.session.capture(),'connect-attempt-journal').get();}});
 const r=await h.apps.connect('gmail');assert.equal(r.state,'awaiting_authorization');assert.ok(r.handle);assert.equal(h.opened[0],URL);assert.equal(seen[0].attemptId,attemptId);assert.ok(!JSON.stringify(seen).includes(URL));
 assert.equal(h.calls[0].onUnauthorizedRefresh,undefined);
 const blocked=await h.apps.connect('gmail');assert.equal(blocked.handle,r.handle);assert.equal(h.opened.length,1);
 const paused=h.apps.cancelConnection(r.handle);assert.equal(paused.state,'paused');
 assert.equal((await h.apps.connectionStatus(r.handle)).state,'paused');assert.equal(h.calls.length,1);
 assert.equal((await h.apps.resumeConnection(r.handle)).state,'verified_active');
 assert.ok(h.calls[1].path.includes('attemptId='+attemptId));assert.equal(h.calls[1].onUnauthorizedRefresh,undefined);
 h.switchTo(ACCOUNT,'fixture_install_2');assert.equal(h.apps.connectionAttempt('gmail'),null);assert.equal((await h.apps.connectionStatus(r.handle)).state,'not_found');
 h.switchTo(ACCOUNT,'fixture_install_1');assert.equal(h.apps.connectionAttempt('gmail').handle,r.handle);
});
test('delayed OAuth receipt after account switch cannot open browser or poll under new token',async t=>{
 let release;const slow=new Promise(r=>release=r);
 const h=setup(t,{capabilities:{connectionAttempts:true,reviewOrigin:null},handler:()=>slow});
 const pending=h.apps.connect('gmail');await new Promise(r=>setImmediate(r));assert.equal(h.calls.length,1);
 h.switchTo();release({state:'callback_ready',attemptId:randomUUID(),expiresAt:new Date(Date.now()+120000).toISOString(),redirectUrl:URL});
 await assert.rejects(pending,/account changed/i);assert.deepEqual(h.opened,[]);assert.equal(h.calls.length,1);
});
test('explicit test review runs only guarded exact current lease; no old mutation transport or retry',async t=>{
 const actionId=randomUUID(),expiresAt=new Date(Date.now()+120000).toISOString(),reviewURL=REVIEW+'/v2/composio/actions/review/'+actionId;
 const h=setup(t,{capabilities:{connectionAttempts:false,reviewOrigin:REVIEW},handler:args=>{
  if(args.path.endsWith('/prepare'))return {state:'PROPOSED',actionId,expiresAt,reviewUrl:reviewURL};
  if(args.path.endsWith('/status'))return {state:'APPROVED',actionId,expiresAt};
  if(args.path.endsWith('/execute'))return {state:'SUCCEEDED',reason:'verified_completed',actionId,expiresAt};
  throw Error('unexpected');
 }});
 const client=h.host.reviewClient;assert.equal(await client.prepareCapability({account:ACCOUNT,guard:()=>true}),true);const launch=client.reserve({tool:'GMAIL_SEND_EMAIL',args:{recipient_email:'fixture@example.invalid',body:'synthetic'},account:ACCOUNT,guard:()=>true});
 const review=await client.begin(launch,{decision:'approved'});assert.equal(review.status,'reviewed');assert.deepEqual(h.opened,[reviewURL]);
 const final=await client.execute(review.ticket);assert.equal(final.status,'done');
 assert.equal((await client.execute(review.ticket)).status,'not_run');
 assert.equal(h.calls.length,3);assert.ok(h.calls.every(x=>x.path.startsWith('/v2/composio/actions')&&!x.onUnauthorizedRefresh));
});
test('tracked native launch rechecks app permission immediately before shell invocation',async t=>{
 const attemptId=randomUUID(),expiresAt=new Date(Date.now()+120000).toISOString();
 const h=setup(t,{capabilities:{connectionAttempts:true,reviewOrigin:null},handler:()=>({state:'callback_ready',attemptId,expiresAt,redirectUrl:URL})});
 const original=h.session.effect;let release,entered;const waiting=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 h.session.effect=(predicate,work)=>original(predicate,async()=>{entered();await waiting;return work();});
 const running=h.apps.connect('gmail');await started;h.setEnabled(false);release();
 await assert.rejects(running,/account changed/i);
 assert.deepEqual(h.opened,[]);assert.equal(h.calls.length,1);
});
test('tracked secure review rechecks the original workflow before shell invocation and cancels without dispatch',async t=>{
 const actionId=randomUUID(),expiresAt=new Date(Date.now()+120000).toISOString(),reviewURL=REVIEW+'/v2/composio/actions/review/'+actionId;
 const h=setup(t,{capabilities:{connectionAttempts:false,reviewOrigin:REVIEW},handler:args=>args.path.endsWith('/prepare')?{state:'PROPOSED',actionId,expiresAt,reviewUrl:reviewURL}:{state:'CANCELLED',actionId,expiresAt}});
 let current=true,release,entered;const waiting=new Promise(r=>release=r),started=new Promise(r=>entered=r),original=h.session.effect;
 h.session.effect=(predicate,work)=>original(predicate,async()=>{entered();await waiting;return work();});
 assert.equal(await h.host.reviewClient.prepareCapability({account:ACCOUNT,guard:()=>current}),true);
 const launch=h.host.reviewClient.reserve({tool:'GMAIL_SEND_EMAIL',account:ACCOUNT,args:{},guard:()=>current});
 const running=h.host.reviewClient.begin(launch,{decision:'approved'});await started;current=false;release();
 const result=await running;assert.equal(result.status,'not_run');assert.deepEqual(h.opened,[]);
 assert.ok(h.calls.every(c=>!c.path.endsWith('/execute')&&!c.onUnauthorizedRefresh));
});
test('shared host is the actual main/preload route, static default absent and renderer no longer polls catalogue by slug',()=>{
 const root=path.resolve(__dirname,'..'),read=f=>fs.readFileSync(path.join(root,f),'utf8');
 const main=read('main.js'),preload=read('preload.js'),ui=read('renderer.js'),host=read('flow-private-connected-host.js');
 assert.match(main,/createPrivateConnectedHost\(\{/);assert.match(main,/session:engineOwnerSession,storage:engineOwnerStore/);
 assert.match(main,/connectionAttempts: connectedHost\.connectionAttempts/);assert.match(main,/reviewClient: connectedHost\.reviewClient/);assert.match(main,/request: connectedHost\.request/);
 assert.match(main,/scopedAppsCall=\(e,revision,fn\)=>fromMainWindow\(e\)&&engineOwnerSession\.matchesRevision\(revision\)/);
 assert.doesNotMatch(main,/const \{ url \} = await flowApps\.connect/);
 assert.match(preload,/appsConnectionStatus: \(handle,ownerRevision\)=>ipcRenderer\.invoke\('apps:connection-status',\{handle,ownerRevision\}\)/);
 assert.match(ui,/appsConnectionStatus\(handle,revision\)/);assert.doesNotMatch(ui,/appsList\(\{ search: slug/);
 assert.match(host,/DEFAULT_CONNECTED_CAPABILITIES=Object\.freeze\(\{connectionAttempts:false,reviewOrigin:null\}\)/);
 assert.match(main,/stagingPin:require\('\.\/flow-connected-staging-policy'\)\.TRUSTED_CONNECTED_STAGING_PIN/);
 assert.match(read('flow-connected-staging-policy.js'),/const TRUSTED_CONNECTED_STAGING_PIN=null/);
});
test('exact server-reviewed Calendar operation names reach owner-bound read transport, while unknown aliases and external account selectors are denied',async t=>{
 const h=setup(t);
 for(const tool of ['GOOGLECALENDAR_LIST_CALENDARS','GOOGLECALENDAR_EVENTS_LIST','GOOGLECALENDAR_EVENTS_GET']){
   await h.host.request('/v1/composio/execute',{method:'POST',body:{tool,arguments:{calendar_id:'primary'}}});
   assert.equal(h.calls.at(-1).body.tool,tool);
   assert.equal(h.calls.at(-1).onUnauthorizedRefresh,undefined);
 }
 for(const tool of ['GOOGLECALENDAR_CREATE_EVENT','GOOGLECALENDAR_LIST_EVENTS','GOOGLECALENDAR_GET_EVENT']){
   await assert.rejects(()=>h.host.request('/v1/composio/execute',{method:'POST',body:{tool,arguments:{calendar_id:'primary'}}}),/unavailable/);
 }
 await assert.rejects(()=>h.host.request('/v1/composio/execute',{method:'POST',body:{tool:'GOOGLECALENDAR_EVENTS_LIST',arguments:{calendar_id:'primary',accountId:'foreign'}}}),/unavailable/);
 for(const tool of ['GOOGLECALENDAR_LIST_CALENDARS','GOOGLECALENDAR_EVENTS_LIST','GOOGLECALENDAR_EVENTS_GET'])assert.equal(require('../flow-auto-approval').safeReadName(tool),false,'Calendar remains manual review without a proven bounded exact read scope');
});
