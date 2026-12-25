'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{createOwnerSession}=require('../flow-owner-session'),{createRunRegistry}=require('../flow-run-registry');
function fixture(max=1){
 let owner={issuer:'https://fixture.invalid',accountId:'A',installationId:'device-A'};
 const session=createOwnerSession({identity:()=>owner}),lease=session.sync(),registry=createRunRegistry({session,max});
 const req=className=>({lease,chatId:randomUUID(),runId:randomUUID(),requestId:randomUUID(),assistantMessageId:randomUUID(),userMessageId:randomUUID(),source:'chat',admissionClass:className,controller:new AbortController()});
 return {session,lease,registry,req,switchTo:id=>{session.revoke();owner={...owner,accountId:id,installationId:'device-'+id};return session.sync();}};
}
test('exact run slot reserved synchronously before effects, duplicate same chat rejected, abort retains until known cleanup',()=>{
 const f=fixture(),a=f.req('pure_text');assert.equal(f.registry.reserve({...a,userMessageId:[a.userMessageId]}),null);const entry=f.registry.reserve(a);assert.ok(entry);assert.equal(f.registry.reserve({...a,requestId:randomUUID()}),null);assert.equal(f.registry.reserve(f.req('pure_text')),null);
 assert.equal(f.registry.cancel({...entry.identity,requestId:randomUUID()},f.lease),false);assert.equal(f.registry.cancel(entry.identity,f.lease),true);assert.ok(a.controller.signal.aborted);assert.equal(f.registry.reserve(f.req('pure_text')),null);
 assert.equal(f.registry.release({...entry}),false);assert.equal(f.registry.release(entry),true);assert.ok(f.registry.reserve(f.req('exclusive')));
});
test('test-only max2 accepts only independently classified pure text, never exclusive/third/same chat or stale owner',()=>{
 const f=fixture(2),a=f.req('pure_text'),b=f.req('pure_text'),entry=f.registry.reserve(a);assert.ok(entry);assert.equal(f.registry.reserve({...b,chatId:a.chatId}),null);assert.equal(f.registry.reserve(f.req('exclusive')),null);const second=f.registry.reserve(b);assert.ok(second);assert.equal(f.registry.reserve(f.req('pure_text')),null);
 const first=f.registry.packet(entry,'chat:chunk','a');assert.equal(first.seq,1);assert.equal(first.chatId,a.chatId);assert.equal(f.registry.packet(second,'chat:chunk','b').seq,1);
 assert.equal(f.registry.cancel(entry.identity,f.lease),true);assert.equal(b.controller.signal.aborted,false);
 assert.equal(f.registry.packet(entry,'chat:done',null).seq,2);assert.equal(f.registry.packet(entry,'chat:chunk','late'),null);
 const next=f.switchTo('B');assert.equal(f.registry.packet(second,'chat:done','stale'),null);assert.equal(f.registry.cancel(second.identity,next),false);assert.equal(f.registry.reserve({...f.req('pure_text'),lease:next}),null);
 f.registry.abortAll();assert.ok(b.controller.signal.aborted);f.registry.release(entry);f.registry.release(second);assert.ok(f.registry.reserve({...f.req('pure_text'),lease:next}));
});

test('actual main protected host reserves before async workflow, exact stop drains and owner switch blocks stale delivery',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),f=fixture(),msgs=[],calls=[],pending=[];
 const main=fs.readFileSync(require.resolve('../main.js'),'utf8');
 const src=main.slice(main.indexOf('async function startChat(req,quick='),main.indexOf('async function startChatRuntime('));
 assert.ok(src.includes('protectedRuns.reserve'));
 const {createTraceRing,createRunTrace}=require('../flow-trace'),localRunTrace=createTraceRing({session:f.session});
 const sandbox={AbortController,createRunTrace,localRunTrace,engineOwnerSession:f.session,protectedRuns:f.registry,historyStore:{input:()=>({text:'hello'}),isTombstoned:()=>false},quickAsk:null,liveVoiceService:null,sessionGuard:{current:()=>5},sendWindowMessage:(ch,data)=>msgs.push([ch,data]),isBareChatGreeting:()=>true,protectedHostWorkflow:ctx=>{calls.push(ctx);return new Promise(resolve=>pending.push(resolve));}};
 vm.runInNewContext(src+'\nthis.start=startChat;',sandbox);
 const request=()=>{const a=f.req('exclusive');return {conversationId:a.chatId,historyRunId:a.runId,requestId:a.requestId,historyUserMessageId:a.userMessageId,historyAssistantMessageId:a.assistantMessageId,prompt:'hello'};};
 const a=request(),running=sandbox.start(a,null,null,'bound');assert.equal(calls.length,1);const entry=f.registry.get(a.requestId);assert.ok(entry);
 await sandbox.start({...a,requestId:randomUUID()},null,null,'bound');await sandbox.start(request(),null,null,'bound');assert.equal(calls.length,1);assert.equal(msgs.filter(m=>m[0]==='chat:rejected').length,2);
 calls[0].emit('chat:chunk','first');assert.equal(msgs.at(-1)[1].seq,1);assert.equal(f.registry.cancel({...entry.identity,runId:randomUUID()},f.lease),false);assert.equal(f.registry.cancel(entry.identity,f.lease),true);assert.ok(calls[0].signal.aborted);
 await sandbox.start(request(),null,null,'bound');assert.equal(calls.length,1);calls[0].emit('chat:chunk','late');assert.equal(msgs.at(-1)[0],'chat:rejected');
 const before=msgs.length;f.switchTo('B');calls[0].emit('chat:done','old owner');assert.equal(msgs.length,before);pending.shift()();await running;assert.equal(f.registry.entries().length,0);
 const b=request(),next=sandbox.start(b,null,null,'bound');assert.equal(calls.length,2);calls[1].emit('chat:done','new owner');assert.equal(msgs.at(-1)[1].requestId,b.requestId);assert.equal(msgs.at(-1)[1].seq,1);pending.shift()();await next;
});
