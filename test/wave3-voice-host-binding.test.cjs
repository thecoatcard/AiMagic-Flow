'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session');
const {createHistoryStore}=require('../flow-history-store');
const {createPreparedChat}=require('../flow-prepared-chat');
const {createVoiceHostBinding}=require('../flow-voice-host-binding');
const crypto={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t).reverse(),decryptString:b=>Buffer.from(b).reverse().toString()};
function fixture(t,{denyPrepare=false}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-wave3-voice-host-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let owner={issuer:'https://fixture.invalid',accountId:'fixture-owner-a',installationId:'installation-a'};
 const session=createOwnerSession({identity:()=>owner});const lease=session.sync();
 const records=new Map();
 const privateWorkflows={bind:l=>{session.requireCurrent(l);return {get:(kind,id)=>records.get(JSON.stringify([l.accountId,l.installationId,kind,id]))??null,put:(kind,id,v)=>{if(denyPrepare)throw Error('fixture storage unavailable');session.requireCurrent(l);records.set(JSON.stringify([l.accountId,l.installationId,kind,id]),structuredClone(v));}};}};
 const historyStore=createHistoryStore({root,session,crypto}),preparedChat=createPreparedChat({session,historyStore,privateWorkflows});
 const create=()=>createVoiceHostBinding({session,historyStore,preparedChat,canPrepare:()=>true}),host=create();
 const conversationId=randomUUID(),voiceChatId='voice-'+randomUUID();
 const event=(finalizedEventId='1',turnId='1:1',text='Explain Java streams')=>({chatId:conversationId,voiceChatId,eventId:finalizedEventId,role:'input',turnId,text});
 function append(e=event()){const historyReceipt=historyStore.appendVoice(lease,e);return {lease,conversationId,voiceChatId,turnId:e.turnId,finalizedEventId:e.eventId,text:e.text,historyReceipt};}
 function switchTo(accountId,installationId){session.revoke();owner={...owner,accountId,installationId};return session.sync();}
 function terminal(p,{state='completed',text='Streams process elements.',fileIds=[],sources,activity}={}){
  const i=p.identity;return historyStore.projectTerminal(lease,{chatId:i.conversationId,runId:i.runId,userMessageId:i.userMessageId,assistantMessageId:i.assistantMessageId,seq:7,terminalState:state,text,fileIds,sources,activity});
 }
 return {root,session,lease,historyStore,preparedChat,records,host,create,conversationId,voiceChatId,event,append,switchTo,terminal};
}
test('main prebinds durable finalized input and immutable exact assistant/run/request IDs before start; duplicate/replay never rebinds',t=>{
 const f=fixture(t);const req=f.append();const p=f.host.prepare(req);
 assert.ok(p);assert.equal(p.identity.ownerRevision,f.lease.epoch);assert.equal(p.identity.userMessageId,req.historyReceipt.row.id);
 assert.equal(p.identity.conversationId,f.conversationId);assert.equal(p.identity.finalizedEventId,'1');assert.equal(p.identity.turnId,'1:1');
 assert.ok(Object.isFrozen(p)&&Object.isFrozen(p.identity));assert.notEqual(p.identity.runId,p.identity.assistantMessageId);
 const running=f.historyStore.input(f.lease,f.conversationId,p.identity.userMessageId,p.identity.runId,p.identity.assistantMessageId);
 assert.equal(running.run.seq,1);assert.equal(running.voiceTurn,f.voiceChatId+':1:1');assert.equal(f.records.size,1);
 assert.equal(f.host.take({...p}),null);assert.equal(f.host.take(p).lease,f.lease);assert.equal(f.host.take(p),null);
 assert.equal(f.host.prepare(req),null);assert.equal(f.create().prepare(f.append()),null);
 const next=f.host.prepare(f.append(f.event('2','1:2','Explain Java streams')));assert.ok(next);assert.notEqual(next.identity.userMessageId,p.identity.userMessageId);assert.notEqual(next.identity.runId,p.identity.runId);
});
test('wrong receipt, missing durable input, stale turn and failed protected preparation cannot dispatch',t=>{
 const f=fixture(t);const req=f.append();
 for(const patch of [{text:'forged'},{turnId:'1:2'},{finalizedEventId:'2'},{conversationId:randomUUID()},{historyReceipt:{...req.historyReceipt,revision:99}},{historyReceipt:{...req.historyReceipt,row:{...req.historyReceipt.row,id:'forged'}}}])
  assert.equal(f.host.prepare({...req,...patch}),null);
 assert.equal(f.records.size,0);assert.equal(f.historyStore.read(f.lease,f.conversationId).messages[0].run,undefined);
 const p=f.host.prepare(req);assert.ok(p);
 const b=f.switchTo('fixture-owner-b','installation-b');assert.ok(b);assert.equal(f.host.take(p),null);assert.equal(f.host.verifyTerminal(p,'chat:done','forged',f.lease),false);
 assert.equal(f.host.loadHistory(f.lease,f.conversationId),null);
 const g=fixture(t,{denyPrepare:true});assert.equal(g.host.prepare(g.append()),null);assert.equal(g.records.size,0);
});
test('exact durable terminal verification and neutral speech are bound to owner, IDs and confirmed receipt, not caller text',t=>{
 const f=fixture(t);const p=f.host.prepare(f.append());assert.ok(f.host.take(p));assert.equal(f.host.verifyTerminal(p,'chat:done','Streams process elements.',f.lease),false);
 f.terminal(p);assert.equal(f.host.verifyTerminal(p,'chat:done','Streams process elements.',f.lease),true);
 assert.equal(f.host.verifyTerminal(p,'chat:done','Altered text',f.lease),false);assert.equal(f.host.verifyTerminal({...p},'chat:done','Streams process elements.',f.lease),false);
 assert.equal(f.host.speechText(p,{ordinary:true},new AbortController().signal),'Streams process elements.');
 const q=f.host.prepare(f.append(f.event('2','1:2','Find my private account message')));assert.ok(f.host.take(q));
 f.terminal(q,{text:'private account content',sources:[{url:'https://fixture.invalid'}]});
 assert.equal(f.host.speechText(q,{ordinary:true},new AbortController().signal),'Your response is ready in chat.');
 const canceled=new AbortController();canceled.abort();assert.equal(f.host.speechText(q,{ordinary:true},canceled.signal),null);
 f.switchTo('fixture-owner-b','installation-b');assert.equal(f.host.speechText(p,{ordinary:true},new AbortController().signal),null);
});
test('trusted routing history is metadata only; exact saved assistant projection preserves file/source evidence without caller contents',t=>{
 const f=fixture(t);assert.deepEqual(f.host.loadHistory(f.lease,undefined),[]);
 assert.equal(f.host.loadHistory(f.lease,randomUUID()),null);
 const p=f.host.prepare(f.append());assert.ok(f.host.take(p));
 f.terminal(p,{text:'Verified fixture file',fileIds:['artifact-one'],sources:[{url:'https://fixture.invalid',title:'fixture source'}]});
 assert.deepEqual(f.host.loadHistory(f.lease,f.conversationId),[{role:'user'},{role:'model'}]);
 const exact=f.historyStore.terminal(f.lease,{chatId:f.conversationId,runId:p.identity.runId,userMessageId:p.identity.userMessageId,assistantMessageId:p.identity.assistantMessageId});
 assert.equal(exact.id,p.identity.assistantMessageId);assert.equal(exact.receiptSeq,7);assert.deepEqual(exact.fileIds,['artifact-one']);assert.equal(exact.sources[0].url,'https://fixture.invalid');
 assert.equal(f.host.speechText(p,{ordinary:true},new AbortController().signal),'Your response is ready in chat.');
 assert.equal(f.historyStore.terminal(f.lease,{chatId:f.conversationId,runId:p.identity.runId,userMessageId:p.identity.userMessageId,assistantMessageId:randomUUID()}),null);
});

test('actual host refresh source rejects stale A→B→A lease before dispatch and after network, current refresh succeeds',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),{createOwnerSession}=require('../flow-owner-session');
 let account='A',generation=1,calls=0,notifications=0,revocations=0;const owner=createOwnerSession({identity:()=>({issuer:'https://fixture.invalid',accountId:account,installationId:'device-'+account})});
 const initial=owner.sync(),ctx={signingOut:false,engineOwnerSession:owner,sessionGuard:{current:()=>generation,isCurrent:g=>generation===g},refreshInFlight:null,gatewayAuth:{baseUrl:'https://fixture.invalid',refreshToken:'fixture-A',accessToken:'old-A',installationId:'device-A',user:{accountId:'A'}},verifiedEngineIdentity:initial,refreshFlowSession:async()=>{calls++;await gate;return {gatewayUrl:'https://fixture.invalid',installationId:'device-A',accessToken:'new-A',refreshToken:'refresh-A',user:{accountId:'A'}};},saveGatewaySession:()=>{},acceptEngineIdentity:()=>{},scheduleGatewayRefresh:()=>{},notifySessionChanged:()=>{notifications++;},revokeLocalSession:()=>{revocations++;},invalidateEngineIdentityForRefresh:()=>{}};
 let release,gate=new Promise(r=>release=r);const main=fs.readFileSync(require.resolve('../main.js'),'utf8');const source=main.slice(main.indexOf('async function refreshGatewayAccessToken('),main.indexOf('function getGatewayAuth()'));
 vm.runInNewContext(source,ctx);
 const pending=ctx.refreshGatewayAccessToken(initial);assert.equal(calls,1);account='B';owner.sync();account='A';const newLease=owner.sync();release();
 assert.equal(await pending,null);assert.equal(ctx.gatewayAuth.accessToken,'old-A');assert.equal(notifications,0);assert.equal(revocations,0);
 assert.equal(await ctx.refreshGatewayAccessToken(initial),null);assert.equal(calls,1);
 assert.equal(await ctx.refreshGatewayAccessToken(newLease),'new-A');assert.equal(calls,2);assert.equal(notifications,1);
});
