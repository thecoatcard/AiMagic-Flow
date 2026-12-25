'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session');
const {createOwnerStore}=require('../flow-owner-store');
const {createPrivateConnectedHost}=require('../flow-private-connected-host');
const {createFlowApps}=require('../flow-apps');
const ISSUER='https://connected-stage.example.invalid', A='abcdefabcdefabcdefabcdef', B='fedcbafedcbafedcbafedcba';
const CAP='/v1/composio/staging-capabilities', CONNECT='/v1/composio/connect-attempt', REVIEW='/v2/composio/actions';
const PIN=Object.freeze({stageId:'p0-stage1',issuer:ISSUER,reviewOrigin:ISSUER,rpId:'connected-stage.example.invalid'});
const LINK='https://connect.composio.dev/link/synthetic_fixture';
function setup(t,{stagingPin=PIN,receiptPatch={},handler,legacy,opener}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-stage1-host-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let identity={issuer:ISSUER,accountId:A,installationId:'fixture_install_1'},enabled=true,patch=receiptPatch;
 let token='synthetic-native-a',refreshes=0,changedToken=false;
 const session=createOwnerSession({identity:()=>identity});session.sync();
 const crypto={isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v).reverse(),decryptString:v=>Buffer.from(v).reverse().toString()};
 const storage=createOwnerStore({root,session,crypto}),calls=[],opened=[];
 const attemptId=randomUUID(),actionId=randomUUID(),expiresAt=new Date(Date.now()+120000).toISOString();
 const receipt=()=>({version:1,...PIN,accountId:identity.accountId,installationId:identity.installationId,product:'flow',connectionAttempts:true,reviewedActions:true,...patch});
 const sendApi=async args=>{
  calls.push(args);
  if(handler){const result=await handler(args,receipt);if(result!==undefined)return result;}
  if(args.path===CAP)return receipt();
  if(args.path===CONNECT)return {state:'callback_ready',toolkit:'gmail',attemptId,expiresAt,redirectUrl:LINK};
  if(args.path.startsWith(CONNECT+'?'))return {state:'verified_active',attemptId,expiresAt};
  if(args.path===REVIEW+'/prepare')return {state:'PROPOSED',actionId,expiresAt,reviewUrl:ISSUER+REVIEW+'/review/'+actionId};
  if(args.path.endsWith('/status'))return {state:'APPROVED',actionId,expiresAt};
  if(args.path.endsWith('/execute'))return {state:'SUCCEEDED',reason:'verified_completed',actionId,expiresAt};
  if(args.path.endsWith('/cancel'))return {state:'CANCELLED',actionId,expiresAt};
  return {items:[{slug:'gmail',name:'Gmail'}]};
 };
 const host=createPrivateConnectedHost({session,storage,getAuth:()=>({gatewayUrl:identity.issuer,user:{accountId:identity.accountId},installationId:identity.installationId,accessToken:token,onUnauthorizedRefresh:async()=>{refreshes++;return token;}}),isAppsAvailable:()=>enabled,
  sendApi,openExternal:async url=>{opened.push(url);return opener?.(url);},stagingPin,...(legacy&&{capabilities:legacy})});
 const apps=createFlowApps({request:host.request,getAccountKey:host.accountKey,store:{read:()=>[],write(){}},connectionAttempts:host.connectionAttempts});
 function switchTo(accountId=B,installationId='fixture_install_2',issuer=ISSUER){session.revoke();identity={issuer,accountId,installationId};token='synthetic-native-b';changedToken=true;session.sync();}
 return {host,apps,session,storage,calls,opened,attemptId,actionId,expiresAt,receipt,switchTo,setPatch:value=>patch=value,setEnabled:value=>enabled=value,refreshes:()=>refreshes,changedToken:()=>changedToken,root};
}
const effects=h=>h.calls.filter(c=>c.path!==CAP&&!c.path.startsWith('/v1/composio/toolkits'));
const forReview=()=>({tool:'GMAIL_SEND_EMAIL',args:{recipient_email:'fixture@example.invalid',body:'synthetic'},account:A,guard:()=>true});
test('default or legacy static capability cannot activate staging, even when server would claim enabled',async t=>{
 const h=setup(t,{stagingPin:null,legacy:{connectionAttempts:true,reviewOrigin:ISSUER}});
 await assert.rejects(()=>h.apps.connect('gmail'),/not available|unavailable/);
 assert.equal(h.host.reviewClient.available('GMAIL_SEND_EMAIL',A),false);
 assert.equal(h.calls.length,0);assert.deepEqual(h.opened,[]);
 await h.apps.page();assert.equal(h.calls.length,1);assert.equal(h.calls[0].path,'/v1/composio/toolkits');
});
test('explicit trusted stage pin and exact native owner receipt enable only exact supported OAuth, no URL or bearer in card',async t=>{
 const h=setup(t);
 const page=await h.apps.page();assert.equal(page.items[0].connectReady,true);
 const r=await h.apps.connect('gmail');assert.equal(r.state,'awaiting_authorization');assert.equal(h.opened[0],LINK);
 const row=h.storage.bind(h.session.capture(),'connect-attempt-journal').get()[0];assert.equal(row.attemptId,h.attemptId);
 assert.ok(!JSON.stringify({r,row}).includes(LINK));assert.ok(!JSON.stringify({r,row}).includes('synthetic-native'));
 assert.equal((await h.apps.connect('gmail')).handle,r.handle);assert.equal(h.opened.length,1);
 assert.equal(effects(h).filter(c=>c.path===CONNECT).length,1);
 assert.ok(h.calls.filter(c=>c.path===CAP).length>=2);assert.ok(h.calls.filter(c=>c.path===CAP||c.path===CONNECT).every(c=>!c.onUnauthorizedRefresh));
 assert.equal((await h.apps.connectionStatus(r.handle)).state,'verified_active');
});
test('wrong or incomplete stage authority refuses all protected effects before journal or browser launch',async t=>{
 for(const patch of [{version:2},{stageId:'different'},{issuer:'https://other.invalid'},{reviewOrigin:'https://other.invalid'},{rpId:'other.invalid'},{accountId:B},{installationId:'wrong'},{product:'dictation'},{connectionAttempts:false,reviewedActions:false},{accessToken:'untrusted'},{reviewedActions:undefined}]){
  const h=setup(t,{receiptPatch:patch});
  const page=await h.apps.page();assert.equal(page.items[0].connectReady,false,JSON.stringify(patch));
  await assert.rejects(()=>h.apps.connect('gmail'),/not available|unavailable/);
  assert.equal(await h.host.reviewClient.prepareCapability(forReview()),false);
  assert.equal(h.host.reviewClient.reserve(forReview()),null);assert.deepEqual(effects(h),[]);assert.deepEqual(h.opened,[]);
  assert.equal(h.storage.bind(h.session.capture(),'connect-attempt-journal').get(),null);
 }
});
test('wrong issuer, invalid/production pin and arbitrary capability route cannot reach the server',async t=>{
 for(const pin of [{...PIN,issuer:'http://connected-stage.example.invalid'},{...PIN,issuer:'https://production.example.com',reviewOrigin:'https://production.example.com',rpId:'production.example.com'},{...PIN,rpId:'different.invalid'},{...PIN,issuer:ISSUER+'/path'},{...PIN,reviewOrigin:ISSUER+':444'}]){
  const h=setup(t,{stagingPin:pin});await assert.rejects(()=>h.apps.connect('gmail'),/not available|unavailable/);assert.deepEqual(h.calls,[]);
 }
 const h=setup(t);h.switchTo(A,'fixture_install_1','https://other.example.invalid');
 await assert.rejects(()=>h.apps.connect('gmail'),/not available|unavailable/);
 await assert.rejects(()=>h.host.request(CAP));assert.deepEqual(h.calls,[]);
});
test('exact staged review requires fresh capability, manual review and one dispatch; capability revoke before execute denies',async t=>{
 const h=setup(t),client=h.host.reviewClient;
 assert.equal(client.reserve(forReview()),null);assert.equal(await client.prepareCapability(forReview()),true);
 let launch=client.reserve(forReview());assert.ok(launch);
 let result=await client.begin(launch,{decision:'approved',automatic:true});assert.equal(result.status,'not_run');
 assert.deepEqual(effects(h),[]);
 launch=client.reserve(forReview());result=await client.begin(launch,{decision:'approved'});
 assert.equal(result.status,'reviewed');assert.deepEqual(h.opened,[ISSUER+REVIEW+'/review/'+h.actionId]);
 assert.equal((await client.execute(result.ticket)).status,'done');
 assert.equal((await client.execute(result.ticket)).status,'not_run');
 assert.equal(effects(h).filter(c=>c.path.endsWith('/execute')).length,1);assert.equal(h.refreshes(),0);
 const h2=setup(t),c2=h2.host.reviewClient;assert.equal(await c2.prepareCapability(forReview()),true);
 const r2=await c2.begin(c2.reserve(forReview()),{decision:'approved'});assert.equal(r2.status,'reviewed');
 h2.setPatch({reviewedActions:false});assert.notEqual((await c2.execute(r2.ticket)).status,'done');
 assert.equal(effects(h2).filter(c=>c.path.endsWith('/execute')).length,0);
});
test('owner switch during delayed capability or after issued attempt never launches under new account',async t=>{
 let entered,release;const started=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
 const h=setup(t,{handler:async(args,receipt)=>{if(args.path===CAP){const captured=receipt();entered();await wait;return captured;}}});
 const task=h.apps.connect('gmail');await started;h.switchTo();release();await assert.rejects(task);
 assert.deepEqual(effects(h),[]);assert.deepEqual(h.opened,[]);
 let entered2,release2;const started2=new Promise(r=>entered2=r),wait2=new Promise(r=>release2=r);
 const h2=setup(t,{handler:async args=>{if(args.path===CONNECT){entered2();await wait2;return {state:'callback_ready',attemptId:randomUUID(),expiresAt:new Date(Date.now()+120000).toISOString(),redirectUrl:LINK};}}});
 const task2=h2.apps.connect('gmail');await started2;h2.switchTo(A,'fixture_install_2');release2();await assert.rejects(task2);
 assert.deepEqual(h2.opened,[]);assert.equal(effects(h2).filter(c=>c.path===CONNECT).length,1);
 assert.equal(h2.calls.filter(c=>c.path===CAP).every(c=>c.accessToken==='synthetic-native-a'),true);
});
test('fresh stage receipt is rechecked before tracked native shell handoff; gate revoke and invalid browser URL fail closed',async t=>{
 const h=setup(t,{handler:args=>args.path===CONNECT?{state:'callback_ready',attemptId:randomUUID(),expiresAt:new Date(Date.now()+120000).toISOString(),redirectUrl:'https://evil.example.invalid/link/fixture'}:undefined});
 const r=await h.apps.connect('gmail');assert.equal(r.state,'unknown');assert.deepEqual(h.opened,[]);
 const h2=setup(t);let release,entered;const waiting=new Promise(r=>release=r),started=new Promise(r=>entered=r),original=h2.session.effect;
 h2.session.effect=(predicate,work)=>original(predicate,async()=>{entered();await waiting;return work();});
 const task=h2.apps.connect('gmail');await started;h2.setEnabled(false);release();await assert.rejects(task);
 assert.deepEqual(h2.opened,[]);
});

test('same-lease receipt expires at 30s, wall-clock rollback and delayed stale positive cannot restore a newer denial',async()=>{
 const {createStagingCapabilityGate}=require('../flow-connected-staging-policy');
 let now=1000,active=true,requests=[];
 const lease={...PIN,accountId:A,installationId:'fixture_install_1',signal:new AbortController().signal};
 const row={version:1,...PIN,accountId:A,installationId:lease.installationId,product:'flow',connectionAttempts:true,reviewedActions:true};
 const gate=createStagingCapabilityGate({stagingPin:PIN,ownerCurrent:l=>active&&l===lease,enabled:()=>true,now:()=>now,requestCapability:()=>new Promise(r=>requests.push(r))});
 let p=gate.refresh(lease,'connectionAttempts');requests.shift()(row);assert.equal(await p,true);assert.equal(gate.current(lease,'reviewedActions'),true);
 now+=30_000;assert.equal(gate.current(lease,'connectionAttempts'),false);
 p=gate.refresh(lease,'connectionAttempts');requests.shift()(row);assert.equal(await p,true);
 now--;assert.equal(gate.current(lease,'connectionAttempts'),false);
 const older=gate.refresh(lease,'connectionAttempts'),newer=gate.refresh(lease,'connectionAttempts');
 const first=requests.shift(),second=requests.shift();second({...row,connectionAttempts:false,reviewedActions:false});assert.equal(await newer,false);
 first(row);assert.equal(await older,false);assert.equal(gate.current(lease,'connectionAttempts'),false);
 active=false;assert.equal(await gate.refresh(lease,'connectionAttempts'),false);assert.equal(requests.length,0);
});
test('provider link query, mismatched review URL and unknown native route never cause external browser navigation',async t=>{
 for(const url of [LINK+'?redirect=https://evil.example.invalid',LINK+'#fragment','https://connect.composio.dev.evil.invalid/link/fixture']){
  const h=setup(t,{handler:args=>args.path===CONNECT?{state:'callback_ready',attemptId:randomUUID(),expiresAt:new Date(Date.now()+120000).toISOString(),redirectUrl:url}:undefined});
  assert.equal((await h.apps.connect('gmail')).state,'unknown');assert.deepEqual(h.opened,[]);
 }
 const h=setup(t,{handler:args=>args.path===REVIEW+'/prepare'?{state:'PROPOSED',actionId:randomUUID(),expiresAt:new Date(Date.now()+120000).toISOString(),reviewUrl:ISSUER+REVIEW+'/review/'+randomUUID()+'?token=synthetic'}:undefined});
 assert.equal(await h.host.reviewClient.prepareCapability(forReview()),true);
 const result=await h.host.reviewClient.begin(h.host.reviewClient.reserve(forReview()),{decision:'approved'});assert.equal(result.status,'not_run');assert.deepEqual(h.opened,[]);
 for(const [route,body] of [[CONNECT,{toolkit:'gmail',clientRequestId:randomUUID(),accountId:B}],[REVIEW+'/prepare',{clientActionId:randomUUID(),tool:'UNKNOWN',arguments:{}}],[REVIEW+'/'+randomUUID()+'/execute',{accountId:B}],['/v1/composio/connect',{toolkit:'gmail'}],['/v1/composio/execute',{tool:'GMAIL_SEND_EMAIL',arguments:{}}]])
  await assert.rejects(()=>h.host.request(route,{method:'POST',body}));
 assert.equal(effects(h).filter(c=>c.path.endsWith('/execute')).length,0);
});
test('actual gateway API transport sends only bound native bearer to exact pinned origin, never to shell and no redirect/refresh',async t=>{
 const {requestFlowApi}=require('../gateway-client');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-stage1-transport-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const identity={issuer:ISSUER,accountId:A,installationId:'fixture_install_1'},session=createOwnerSession({identity:()=>identity});session.sync();
 const crypto={isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v).reverse(),decryptString:v=>Buffer.from(v).reverse().toString()},storage=createOwnerStore({root,session,crypto});
 const calls=[],opened=[],attemptId=randomUUID(),expiresAt=new Date(Date.now()+120000).toISOString();
 const fetchImpl=async(url,init)=>{
  calls.push({url,authorization:new Headers(init.headers).get('authorization'),redirect:init.redirect,body:init.body});
  const data=url===ISSUER+CAP?{version:1,...PIN,accountId:A,installationId:identity.installationId,product:'flow',connectionAttempts:true,reviewedActions:false}:
   url===ISSUER+CONNECT?{state:'callback_ready',attemptId,expiresAt,redirectUrl:LINK}:{items:[]};
  return new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});
 };
 const host=createPrivateConnectedHost({session,storage,getAuth:()=>({gatewayUrl:ISSUER,user:{accountId:A},installationId:identity.installationId,accessToken:'synthetic-stage-native',onUnauthorizedRefresh:()=>{throw Error('refresh forbidden');}}),isAppsAvailable:()=>true,sendApi:requestFlowApi,fetchImpl,openExternal:async url=>opened.push(url),stagingPin:PIN});
 const apps=createFlowApps({request:host.request,getAccountKey:host.accountKey,store:{read:()=>[],write(){}},connectionAttempts:host.connectionAttempts});
 assert.equal((await apps.connect('gmail')).state,'awaiting_authorization');assert.deepEqual(opened,[LINK]);
 assert.ok(calls.length>=3&&calls.every(x=>x.url.startsWith(ISSUER+'/v1/composio/')&&x.authorization==='Bearer synthetic-stage-native'&&x.redirect==='error'));
 assert.equal(calls.filter(x=>x.url===ISSUER+CONNECT).length,1);assert.ok(!JSON.stringify(opened).includes('synthetic-stage-native'));
});

test('even a valid stage capability never lets generic tool transport call raw connection or reviewed mutations',async t=>{
 const h=setup(t);assert.equal(await h.host.reviewClient.prepareCapability(forReview()),true);
 const before=h.calls.length;
 for(const [route,body] of [[CONNECT,{toolkit:'gmail',clientRequestId:randomUUID()}],[REVIEW+'/prepare',{clientActionId:randomUUID(),tool:'GMAIL_SEND_EMAIL',arguments:{recipient_email:'fixture@example.invalid',body:'test'}}],[REVIEW+'/'+randomUUID()+'/execute',undefined]])
  await assert.rejects(()=>h.host.request(route,{method:'POST',body}));
 assert.equal(h.calls.length,before);assert.deepEqual(h.opened,[]);
});
