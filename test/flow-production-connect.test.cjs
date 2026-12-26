'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session'),{createOwnerStore}=require('../flow-owner-store');
const {createPrivateConnectedHost}=require('../flow-private-connected-host'),{createFlowApps}=require('../flow-apps');
const {ORIGIN,safeSetupUrl}=require('../flow-production-connect');
const BASE='/v3/composio/project-verifier',A='abcdefabcdefabcdefabcdef',B='fedcbafedcbafedcbafedcba';
const SETUP=ORIGIN+BASE+'/setup/'+'x'.repeat(43);
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-prod-connect-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let identity={issuer:ORIGIN,accountId:A,installationId:'install_a'},enabled=true,proof='disconnected',advertised=['gmail'],url=SETUP,state='prepared',cap=true,hold;
 const attemptId=randomUUID(),expiresAtMs=Date.now()+600000;
 const session=createOwnerSession({identity:()=>identity});session.sync();
 const storage=createOwnerStore({root,session,crypto:{isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v).reverse(),decryptString:v=>Buffer.from(v).reverse().toString()}});
 const calls=[],opened=[];let freshProof=false;
 const host=createPrivateConnectedHost({session,storage,getAuth:()=>({gatewayUrl:identity.issuer,user:{accountId:identity.accountId},installationId:identity.installationId,accessToken:'synthetic-native',onUnauthorizedRefresh:()=>{throw Error('not allowed');}}),isAppsAvailable:()=>enabled,
   sendApi:async args=>{calls.push(args);if(args.path===BASE+'/capabilities?clientCapabilityVersion=2'){if(!cap)throw Error('503');return {version:1,readOnlyConnect:true,toolkits:advertised};}
    if(args.path===BASE+'/start'){if(hold)await hold;return {state:'prepared',toolkit:args.body.toolkit,attemptId,expiresAtMs,setupUrl:url};}
    if(args.path===BASE+'/status/'+attemptId)return {state,toolkit:'gmail',attemptId,expiresAtMs};
    if(args.path.startsWith('/v1/composio/toolkits')){if(args.path.includes('slugs=gmail'))freshProof=true;return {items:[{slug:'gmail',name:'Gmail',connected:proof==='connected',connectionState:proof},{slug:'slack',name:'Slack',connected:false,connectionState:'disconnected'}]};}
    throw Error('Unexpected route');},openExternal:async value=>{const row=storage.bind(session.capture(),'connect-attempt-journal').get()[0];assert.equal(row.attemptId,attemptId);assert.ok(!JSON.stringify(row).includes('https://'));opened.push(value);},fetchImpl:async()=>({ok:true})});
 const apps=createFlowApps({request:host.request,getAccountKey:host.accountKey,store:{read:()=>[],write(){}},connectionAttempts:host.connectionAttempts});
 return {host,apps,calls,opened,attemptId,session,storage,setProof:v=>proof=v,setState:v=>state=v,setCap:v=>cap=v,setUrl:v=>url=v,setAdvertised:v=>advertised=v,setEnabled:v=>enabled=v,setHold:v=>hold=v,freshProof:()=>freshProof,switchOwner:()=>{session.revoke();identity={...identity,accountId:B,installationId:'install_b'};session.sync();}};
}
test('verified production capability is per-toolkit, native URL and durable attempt are exact, completion requires fresh proof',async t=>{
 const h=fixture(t);
 let {items}=await h.apps.page();assert.ok(h.calls.some(x=>x.path===BASE+'/capabilities?clientCapabilityVersion=2'));assert.equal(h.calls.some(x=>x.path===BASE+'/capabilities'),false);assert.equal(items[0].connectReady,true);assert.equal(items[1].connectReady,false);assert.equal(items[1].connectBlockReason,'toolkit_unsupported');
 await assert.rejects(()=>h.apps.connect('slack'),/authorization is not available/i);
 for(const route of [BASE+'/capabilities',BASE+'/capabilities?clientCapabilityVersion=2',BASE+'/start',BASE+'/status/'+h.attemptId,'/v1/composio/connect-attempt'])await assert.rejects(()=>h.host.request(route,{method:'POST'}),/unavailable/i);
 const [a,b]=await Promise.all([h.apps.connect('gmail'),h.apps.connect('gmail')]);assert.equal(a.handle,b.handle);assert.equal(a.state,'awaiting_authorization');assert.deepEqual(h.opened,[SETUP]);
 assert.equal(h.calls.filter(x=>x.path===BASE+'/start').length,1);
 const post=h.calls.find(x=>x.path===BASE+'/start');assert.deepEqual(Object.keys(post.body).sort(),['clientRequestId','toolkit']);assert.equal(post.onUnauthorizedRefresh,undefined);
 assert.equal((await h.apps.cancelConnection(a.handle)).state,'paused');h.setState('setup_bound');assert.equal((await h.apps.resumeConnection(a.handle)).state,'preparing');
 h.setState('verified_active');assert.equal((await h.apps.connectionStatus(a.handle)).state,'unknown');assert.equal(h.freshProof(),true);
 h.setProof('connected');assert.equal((await h.apps.connectionStatus(a.handle)).state,'verified_active');
 ({items}=await h.apps.page());assert.equal(items[0].connected,true);
 h.switchOwner();assert.equal(h.apps.connectionAttempt('gmail'),null);assert.equal((await h.apps.connectionStatus(a.handle)).state,'not_found');
 assert.equal(h.host.reviewClient.available('GMAIL_SEND_EMAIL',B),false);
});
test('production unavailable or unsupported capability cannot dispatch; invalid native setup URL never opens',async t=>{
 const h=fixture(t);h.setCap(false);assert.equal((await h.apps.page()).items[0].connectReady,false);
 await assert.rejects(()=>h.apps.connect('gmail'),/authorization is not available/i);assert.ok(!h.calls.some(x=>x.path===BASE+'/start'));
 h.setCap(true);h.setAdvertised(['gmail','slack']);assert.equal((await h.apps.page({refresh:true})).items[0].connectReady,false);
 h.setAdvertised(['gmail','outlook']);assert.equal((await h.apps.page({refresh:true})).items[0].connectReady,false);
 h.setAdvertised(['gmail']);h.setUrl('https://connect.composio.dev/link/provider');
 const r=await h.apps.connect('gmail');assert.equal(r.state,'unknown');assert.deepEqual(h.opened,[]);
 for(const bad of [SETUP+'?x=1',SETUP+'#x',SETUP.replace('https:','http:'),SETUP.replace('aimagicbackend.onrender.com','evil.example.invalid'),SETUP.replace('/setup/','/setup/%2f'),SETUP+'x',SETUP.replace('onrender.com','onrender.com:443')])assert.equal(safeSetupUrl(bad),'');
 assert.equal(safeSetupUrl(SETUP),SETUP);
});
test('owner switch during production start cannot open browser or replay protected request',async t=>{
 const h=fixture(t);let release;h.setHold(new Promise(r=>release=r));const p=h.apps.connect('gmail');
 while(!h.calls.some(x=>x.path===BASE+'/start'))await new Promise(r=>setImmediate(r));
 h.switchOwner();release();await assert.rejects(p,/account changed/i);assert.deepEqual(h.opened,[]);assert.equal(h.calls.filter(x=>x.path===BASE+'/start').length,1);
});

test('extended capabilities payload with capabilities and unsupportedReasons enables the six reviewed read toolkits only when advertised',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-prod-ext-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const identity={issuer:ORIGIN,accountId:A,installationId:'install_ext'};
 const session=createOwnerSession({identity:()=>identity});session.sync();
 const storage=createOwnerStore({root,session,crypto:{isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v).reverse(),decryptString:v=>Buffer.from(v).reverse().toString()}});
 const toolkits=['gmail','github','notion','googlesheets','googledrive','googlecalendar'];
 const host=createPrivateConnectedHost({session,storage,getAuth:()=>({gatewayUrl:identity.issuer,user:{accountId:identity.accountId},installationId:identity.installationId,accessToken:'synthetic-native'}),isAppsAvailable:()=>true,
  sendApi:async args=>{
   if(args.path===BASE+'/capabilities?clientCapabilityVersion=2')return {version:1,readOnlyConnect:true,toolkits,capabilities:{readOnlyConnect:true,reconnect:false,disconnect:false,cloudWrites:false,gmailDraft:false,gmailSend:false},unsupportedReasons:{reconnect:'Reconnect disabled.',disconnect:'Disconnect requires approval.',cloudWrites:'Writes disabled.',gmailDraft:'Draft disabled.',gmailSend:'Send disabled.'}};
   if(args.path.startsWith('/v1/composio/toolkits'))return {items:toolkits.map(slug=>({slug,name:slug,connected:false,connectionState:'disconnected'}))};
   throw Error('Unexpected route '+args.path);
  },openExternal:async()=>{},fetchImpl:async()=>({ok:true})});
 const apps=createFlowApps({request:host.request,getAccountKey:host.accountKey,store:{read:()=>[],write(){}},connectionAttempts:host.connectionAttempts});
 const {items}=await apps.page();
 assert.equal(items.length,6);
 assert.ok(items.every(i=>i.connectReady===true),JSON.stringify(items));
 const caps=await apps.capabilities();
 assert.equal(caps.readOnlyConnect,true);
 assert.deepEqual(caps.toolkits,toolkits);
 assert.equal(caps.capabilities.reconnect,false);
 assert.equal(caps.unsupportedReasons.disconnect,'Disconnect requires approval.');
});
