'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHash}=require('node:crypto');
const {createWorkflowCoordinator,createEventCursor}=require('../workflow-run');
const {createOwnerSession}=require('../flow-owner-session');
const hash=x=>createHash('sha256').update(x).digest('hex');
const delay=()=>new Promise(r=>setImmediate(r));
const cloneFixture=structuredClone;
const step=(id,dependsOn=[],kind='model')=>({id,kind,dependsOn,inputDigest:hash(id),capability:kind});
const receipt=(id,kind='model')=>({kind,id,digest:hash(id),bytes:1});
function fixture({execute,reconcile=async()=>null,limits={maxConcurrent:2,maxDispatches:12,maxAttemptsPerStep:3,maxDurationMs:60000},authorize=()=>true,beforeCas}={}){
 let identity={issuer:'https://fixture.invalid',accountId:'a'.repeat(24),installationId:'fixture-install'},tombstone=false;
 const session=createOwnerSession({identity:()=>identity}),lease=session.sync(),records=new Map(),events=[],calls=[];
 const store={async load(l,id){session.requireCurrent(l);return records.has(id)?structuredClone(records.get(id)):null;},async compareAndSet(l,id,rev,value){session.requireCurrent(l);assert.equal(records.get(id)?.revision||0,rev,'CAS');await beforeCas?.(cloneFixture(value));session.requireCurrent(l);records.set(id,{revision:rev+1,value:structuredClone(value)});return rev+1;}};
 const create=()=>createWorkflowCoordinator({store,session,authorizeStep:authorize,isTombstoned:()=>tombstone,validateReceipt:(_step,r)=>!!r,executeStep:async(s,c)=>{calls.push({id:s.id,key:c.idempotencyKey,attempt:c.attemptId});return execute?execute(s,c):{status:'validated',receipt:receipt(s.id)};},reconcileAttempt:reconcile,emit:e=>events.push(e),limits});
 const coordinator=create(),input={lease,chatId:randomUUID(),userMessageId:randomUUID(),assistantMessageId:randomUUID(),requestDigest:hash('request')};
 return {coordinator,create,input,records,events,calls,session,lease,
  switchTo(id){identity={...identity,accountId:id};return session.sync();},tombstone(){tombstone=true;}};
}
test('generic DAG actual independent overlap, dependent barrier, durable unique attempt and ordered events',async()=>{
 let release,started;const barrier=new Promise(r=>release=r),both=new Promise(r=>started=r);let running=0;
 const f=fixture({execute:async(s,c)=>{if(s.id==='c'){assert.deepEqual(c.dependencyReceipts.map(r=>r.id),['a','b']);return {status:'validated',receipt:receipt('c','verification')};}running++;if(running===2)started();await barrier;return {status:'validated',receipt:receipt(s.id)};}});
 const run=await f.coordinator.create({...f.input,steps:[step('a'),step('b'),step('c',['a','b'],'assemble')]});
 const task=f.coordinator.start({...f.input,runId:run.runId});await both;assert.equal(f.calls.length,2);assert.equal(f.records.get(run.runId).value.steps.a.state,'dispatching');release();
 const done=await task;assert.equal(done.state,'completed');assert.equal(f.calls.length,3);assert.equal(new Set(f.calls.map(c=>c.key)).size,3);
 assert.deepEqual(f.events.map(e=>e.seq),f.events.map((_,i)=>i+1));assert.ok(f.events.every(e=>e.runId===run.runId));assert.equal(JSON.stringify(f.events).includes('inputDigest'),false);
});
test('unknown sibling survives completion and new process resumes only positively reconciled missing step with same key',async()=>{
 let releaseB,entered;const bGate=new Promise(r=>releaseB=r),started=new Promise(r=>entered=r);
 let fail=true;const f=fixture({execute:async(s)=>{if(s.id==='a'&&fail){await started;return {status:'unknown'};}if(s.id==='b'){entered();await bGate;}return {status:'validated',receipt:receipt(s.id)};},reconcile:async()=>({status:'not_dispatched',proofRef:receipt('no-dispatch','verification')})});
 const run=await f.coordinator.create({...f.input,steps:[step('a'),step('b'),step('c',['a','b'])]});
 const task=f.coordinator.start({...f.input,runId:run.runId});await started;await delay();releaseB();const first=await task;assert.equal(first.state,'unknown');assert.equal(first.steps.b.state,'validated');assert.equal(first.steps.a.state,'unknown');
 fail=false;const done=await f.create().resume({...f.input,runId:run.runId});assert.equal(done.state,'completed');assert.equal(f.calls.filter(c=>c.id==='b').length,1);assert.equal(f.calls.filter(c=>c.id==='a').length,2);assert.equal(f.calls[0].key,f.calls.findLast(c=>c.id==='a').key);
});
test('unknown reviewed action cannot replay on resume even with supposed not-dispatched proof',async()=>{
 const f=fixture({execute:async()=>({status:'unknown'}),reconcile:async()=>({status:'not_dispatched',proofRef:receipt('proof','verification')})});
 const run=await f.coordinator.create({...f.input,steps:[step('send',[],'reviewed_action')]});
 const state=await f.coordinator.start({...f.input,runId:run.runId});assert.equal(state.state,'unknown');
 const resumed=await f.create().resume({...f.input,runId:run.runId});assert.equal(resumed.state,'unknown');assert.equal(f.calls.length,1);
});
test('cancel stops new work; account switch and tombstone prevent stale results/resume',async()=>{
 let release,entered;const gate=new Promise(r=>release=r),start=new Promise(r=>entered=r);
 const f=fixture({execute:async()=>{entered();await gate;return {status:'validated',receipt:receipt('a')};}});
 const run=await f.coordinator.create({...f.input,steps:[step('a'),step('b',['a'])]});
 const p=f.coordinator.start({...f.input,runId:run.runId});await start;
 await f.coordinator.cancel({lease:f.lease,runId:run.runId});release();await p;assert.equal(f.calls.length,1);
 const b=f.switchTo('b'.repeat(24));await assert.rejects(f.coordinator.resume({lease:b,runId:run.runId,requestDigest:f.input.requestDigest}),/owner|scope/i);
 const a2=f.switchTo('a'.repeat(24));await assert.rejects(f.coordinator.resume({...f.input,runId:run.runId}),/session/i);f.tombstone();
 await assert.rejects(f.coordinator.resume({lease:a2,runId:run.runId,requestDigest:f.input.requestDigest}),/deleted|tombstone/i);
});
test('durable total dispatch budget survives resume and same run never receives a different request digest',async()=>{
 const f=fixture({limits:{maxConcurrent:1,maxDispatches:1,maxAttemptsPerStep:1,maxDurationMs:60000},execute:async()=>({status:'unknown'}),reconcile:async()=>({status:'not_dispatched',proofRef:receipt('proof','verification')})});
 const run=await f.coordinator.create({...f.input,steps:[step('a')]});await f.coordinator.start({...f.input,runId:run.runId});
 await assert.rejects(f.create().resume({...f.input,requestDigest:hash('changed'),runId:run.runId}),/digest/i);
 const result=await f.create().resume({...f.input,runId:run.runId});assert.notEqual(result.state,'completed');assert.equal(f.calls.length,1);
});
test('event cursor ignores identical duplicate but blocks conflicting or gapped stream',()=>{
 const runId=randomUUID(),chatId=randomUUID(),event={v:1,runId,chatId,seq:1,kind:'run',state:'ready',at:1};
 const c=createEventCursor({runId,chatId});
 assert.equal(c.accept(event),'accepted');assert.equal(c.accept({...event}),'duplicate');assert.throws(()=>c.accept({...event,state:'completed'}),/conflict/i);
 const other=createEventCursor({runId,chatId});assert.throws(()=>other.accept({...event,seq:2}),/gap/i);assert.throws(()=>other.accept(event),/blocked/i);
});
test('gateway request digest and first confirmed request identity are durably immutable before receiving a step receipt',async()=>{
 const gatewayId=randomUUID(),payloadDigest=hash('normalized');
 const f=fixture({execute:async(s,c)=>{assert.equal(await c.recordAttemptMetadata({payloadDigest}),true);assert.equal(await c.recordAttemptMetadata({payloadDigest,requestId:gatewayId}),true);
  await assert.rejects(c.recordAttemptMetadata({payloadDigest:hash('changed'),requestId:gatewayId}),/conflict/i);
  return {status:'validated',receipt:receipt(s.id)};}});
 const run=await f.coordinator.create({...f.input,steps:[step('a')]});const done=await f.coordinator.start({...f.input,runId:run.runId});
 assert.equal(done.state,'completed');assert.equal(done.steps.a.attempt.payloadDigest,payloadDigest);assert.equal(done.steps.a.attempt.requestId,gatewayId);
});
test('terminal predispatch proof can allocate a fresh key only on explicit safe pure-step resume',async()=>{
 let first=true;const f=fixture({execute:async s=>first?(first=false,{status:'unknown'}):{status:'validated',receipt:receipt(s.id)},reconcile:async()=>({status:'not_dispatched',replay:'new_attempt',proofRef:receipt('terminal-no-dispatch','verification')})});
 const run=await f.coordinator.create({...f.input,steps:[step('a')]});await f.coordinator.start({...f.input,runId:run.runId});
 const completed=await f.create().resume({...f.input,runId:run.runId});assert.equal(completed.state,'completed');assert.notEqual(f.calls[0].key,f.calls[1].key);
});
test('caller abort while work is active cancels durable run without beginning a dependent step',async()=>{
 let entered,release;const start=new Promise(r=>entered=r),gate=new Promise(r=>release=r);const controller=new AbortController();
 const f=fixture({execute:async()=>{entered();await gate;return {status:'validated',receipt:receipt('a')};}});
 const run=await f.coordinator.create({...f.input,steps:[step('a'),step('b',['a'])]});
 const work=f.coordinator.start({...f.input,runId:run.runId,signal:controller.signal});await start;controller.abort();release();
 const out=await work;assert.equal(out.state,'cancelled');assert.equal(f.calls.length,1);assert.equal(out.steps.a.state,'dispatching');
});

test('owner lease revocation aborts an active worker immediately, leaves dispatch uncertain and rejects late output',async()=>{
 let entered,observed;const started=new Promise(r=>entered=r),aborted=new Promise(r=>observed=r);
 const f=fixture({execute:async(_s,c)=>{entered();await new Promise(resolve=>c.signal.addEventListener('abort',()=>{observed();resolve();},{once:true}));return {status:'validated',receipt:receipt('old')};}});
 const run=await f.coordinator.create({...f.input,steps:[step('a')]});
 const work=f.coordinator.start({...f.input,runId:run.runId});await started;const rejects=assert.rejects(work,/session/i);f.switchTo('b'.repeat(24));
 await Promise.race([aborted,new Promise((_,reject)=>setTimeout(()=>reject(Error('lease signal did not abort transport')),100))]);await rejects;
 assert.equal(f.records.get(run.runId).value.steps.a.state,'dispatching');assert.ok(!f.events.some(e=>e.state==='validated'));
});
test('a known sibling unknown during another durable dispatch CAS suppresses that not-yet-invoked adapter',async()=>{
 let releaseA,releaseB,enteredB;const aGate=new Promise(r=>releaseA=r),bGate=new Promise(r=>releaseB=r),bStarted=new Promise(r=>enteredB=r);let held=false;
 const f=fixture({beforeCas:async record=>{if(!held&&record.lastEvent?.stepId==='b'&&record.lastEvent.state==='dispatching'){held=true;enteredB();await bGate;}},
  execute:async s=>{if(s.id==='a'){await aGate;return {status:'unknown'};}return {status:'validated',receipt:receipt(s.id)};}});
 const run=await f.coordinator.create({...f.input,steps:[step('a'),step('b')]});
 const work=f.coordinator.start({...f.input,runId:run.runId});await bStarted;releaseA();await delay();await delay();releaseB();const result=await work;
 assert.equal(result.state,'unknown');assert.deepEqual(f.calls.map(x=>x.id),['a']);assert.notEqual(result.steps.b.state,'validated');
});
test('cancel after irreversible dispatch keeps an unresolved effect, never reports confirmed cancellation or replays',async()=>{
 for(const kind of ['reviewed_action','local_publish']){
  let entered,release;const start=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
  const f=fixture({execute:async()=>{entered();await gate;return {status:'unknown'};},reconcile:async()=>({status:'not_dispatched',proofRef:receipt('proof','verification')})});
  const run=await f.coordinator.create({...f.input,steps:[step('effect',[],kind)]});
  const work=f.coordinator.start({...f.input,runId:run.runId});await start;
  const cancel=await f.coordinator.cancel({lease:f.lease,runId:run.runId});assert.equal(cancel.state,'unknown');release();
  assert.equal((await work).state,'unknown');assert.notEqual((await f.create().resume({...f.input,runId:run.runId})).state,'completed');assert.equal(f.calls.length,1);
 }
});
test('synchronous pretransport guard detects deletion while a worker is between preparation and invoke',async()=>{
 let entered,release;const start=new Promise(r=>entered=r),gate=new Promise(r=>release=r);let dispatched=false;
 const f=fixture({execute:async(_s,c)=>{entered();await gate;if(c.isCurrent())dispatched=true;return {status:'unknown'};}});
 const run=await f.coordinator.create({...f.input,steps:[step('a')]});const work=f.coordinator.start({...f.input,runId:run.runId});
 await start;const rejected=assert.rejects(work,/deleted|tombstone/i);f.tombstone();release();await rejected;assert.equal(dispatched,false);
});
