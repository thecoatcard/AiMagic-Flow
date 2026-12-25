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

test('actual Live wiring preserves opaque prepared object through durable host entry and exact terminal; no forged copy dispatch',async t=>{
 const {createLiveVoiceService}=require('../flow-voice-wiring'),{createFlowGates}=require('../flow-gates'),{createApprovals}=require('../flow-approvals');
 const {createPrivateWorkflowScope}=require('../flow-private-workflows'),{createHostWorkflow}=require('../flow-host-workflow');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-wave3-voice-integrated-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const owner=createOwnerSession({identity:()=>({issuer:'https://fixture.invalid',accountId:'account-A',installationId:'device-A'})}),lease=owner.sync();
 const historyStore=createHistoryStore({root:path.join(root,'history'),session:owner,crypto});
 const privateWorkflows=createPrivateWorkflowScope({root:path.join(root,'workflow'),session:owner,crypto});
 const preparedChat=createPreparedChat({session:owner,historyStore,privateWorkflows});
 const binding=createVoiceHostBinding({session:owner,historyStore,preparedChat});
 const events=[],ipc=new Map();let live,preparedResult,dispatch=0,invocation;
 const host=createHostWorkflow({session:owner,historyStore,privateWorkflows,requirePrepared:true,verifyArtifact:async()=>null,
   runRuntime:async(req,h)=>{dispatch++;assert.equal(req.prompt,'Explain Java streams');h.emit('chat:done','Streams process elements.');},
   stream:async()=>{throw Error('No external provider expected');},lookupStatus:async()=>null,recoverText:async()=>null});
 const service=createLiveVoiceService({
   isOwnerRevisionCurrent:revision=>owner.matchesRevision(revision),captureOwner:()=>owner.capture(),isOwnerCurrent:value=>owner.isCurrent(value),
   loadVoiceHistory:(l,id)=>binding.loadHistory(l,id),
   persistHistoryEvent:(l,scope,e)=>e.type==='transcript-committed'?historyStore.appendVoice(l,{chatId:scope.conversationId,voiceChatId:scope.chatId,eventId:e.id,role:e.role,text:e.text,turnId:e.turnId}):null,
   prepareWorkflow:input=>preparedResult=binding.prepare(input),
   verifyWorkflowTerminal:(p,c,v,l)=>binding.verifyTerminal(p,c,v,l),
   runWorkflow:async ctx=>{invocation=ctx.prepared;assert.equal(ctx.prepared,preparedResult);assert.equal(binding.take({...ctx.prepared}),null);const bound=binding.take(ctx.prepared);assert.ok(bound);assert.equal(binding.take(ctx.prepared),null);const i=ctx.prepared.identity;
     await host({lease:bound.lease,chatId:i.conversationId,runId:i.runId,userMessageId:i.userMessageId,assistantMessageId:i.assistantMessageId,request:bound.request,prompt:bound.request.prompt,preparedDigest:bound.bindingDigest,signal:ctx.signal,abort:()=>ctx.controller.abort(),emit:ctx.emit});},
   shouldUseWorkflow:()=>true,workflowReviewCount:()=>0,speakWorkflow:async()=>null,
   ipcMain:{handle:(name,fn)=>ipc.set(name,fn)},fromMainWindow:e=>e===true,
   getEngine:()=>({startLiveVoice:async()=>({ok:true}),stopLiveVoice:async()=>{},playLiveVoice(){},interruptLiveVoice(){}}),
   gates:createFlowGates({initial:{liveVoice:true,apps:true}}),approvals:createApprovals({getAccount:()=>lease.accountId,send:()=>{}}),composioTools:{handle:async()=>{throw Error('No connected provider expected');}},
   hasAuth:()=>true,getAuth:()=>({gatewayUrl:lease.issuer}),getAccount:()=>lease.accountId,getGeneration:()=>lease.epoch,
   createLiveSession:async h=>{live=h;return {sendAudio(){},sendAudioEnd(){},ping(){},close(){},sendToolResult(){}};},
   send:(_ch,e)=>events.push(e),retryDelaysMs:[0],progressSpeech:async()=>null
 });
 try{
  assert.equal((await ipc.get('voice:start')(true,undefined,undefined,lease.epoch)).ok,true);
  live.onTranscript({role:'input',text:'Explain Java streams',final:true,finished:true});
  const deadline=Date.now()+5000;while(!events.some(e=>e.type==='workflow-event'&&e.channel==='chat:done')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
  assert.equal(dispatch,1);assert.equal(invocation,preparedResult);
  const start=events.find(e=>e.type==='workflow-start'),done=events.find(e=>e.type==='workflow-event'&&e.channel==='chat:done');
  assert.ok(start&&done);assert.deepEqual(start.identity,done.identity);assert.equal(start.identity.runId,preparedResult.identity.runId);
  assert.equal(historyStore.terminal(lease,{chatId:start.identity.conversationId,runId:start.identity.runId,userMessageId:start.identity.userMessageId,assistantMessageId:start.identity.assistantMessageId}).text,'Streams process elements.');
  assert.equal(events.some(e=>Object.hasOwn(e,'binding')),false);
 }finally{await service.end();}
});
