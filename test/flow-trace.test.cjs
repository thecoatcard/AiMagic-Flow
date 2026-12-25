'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {validateTraceEvent,traceMetricLabels,summarizeTraceDurations,createTraceRing}=require('../flow-trace');
const {createOwnerSession}=require('../flow-owner-session');
const base={v:1,traceId:randomUUID(),spanId:randomUUID(),runRef:randomUUID(),attemptRef:randomUUID(),component:'workflow',stage:'prepare',outcome:'started',seq:1,timestamp:1000};
test('trace contract allows only opaque bounded metadata and never inspects getters',()=>{
 assert.deepEqual(validateTraceEvent(base),base);
 for(const field of ['prompt','email','ownerId','url','headers','providerResponse','idempotencyKey','payloadDigest','toolResult','attachment'])assert.equal(validateTraceEvent({...base,[field]:'PRIVATE-CANARY'}),null,field);
 assert.equal(validateTraceEvent({...base,reasonCode:'PRIVATE-CANARY'}),null);
 assert.equal(validateTraceEvent({...base,durationMs:5}),null);
 let calls=0;const e={...base};Object.defineProperty(e,'component',{enumerable:true,get(){calls++;return 'main';}});assert.equal(validateTraceEvent(e),null);assert.equal(calls,0);
 assert.deepEqual(traceMetricLabels(base),{component:'workflow',stage:'prepare',outcome:'started'});
 const stats=summarizeTraceDurations(Array.from({length:100},(_,n)=>({...base,outcome:'succeeded',durationMs:n+1})));
 assert.deepEqual(stats,{count:100,p50:50,p95:95,p99:99,method:'nearest_rank'});
 assert.equal(summarizeTraceDurations([{...base,outcome:'succeeded',durationMs:2}]).p95,null);
});
test('actual immutable owner session ring denies stale/duplicate/gap and evicts bounded metadata',()=>{
 let t=1000,identity={issuer:'https://fixture.invalid',accountId:'A',installationId:'fixture'},session=createOwnerSession({identity:()=>identity});session.sync();const a=session.capture();
 const ring=createTraceRing({session,now:()=>t,maxEvents:2,ttlMs:100});
 assert.equal(ring.append(a,base),true);
 assert.equal(ring.append(a,base),false);
 assert.equal(ring.append(a,{...base,seq:3}),false);
 assert.equal(ring.append(a,{...base,seq:2,outcome:'succeeded',durationMs:4}),true);
 identity={...identity,accountId:'B'};session.sync();const b=session.capture();assert.deepEqual(ring.read(b),[]);assert.equal(ring.append(a,base),false);
 identity={...identity,accountId:'A'};session.sync();const a2=session.capture();assert.deepEqual(ring.read(a2),[]);assert.equal(ring.append(a,base),false);
 assert.equal(ring.append(a2,base),true);t+=200;assert.deepEqual(ring.read(a2),[]);
});

test('host span recorder correlates actual preparation, tool and terminal outcomes without fabricated completion or cross-owner events',()=>{
 const {createRunTrace}=require('../flow-trace');let t=1000,current=true;const rows=[];
 const trace=createRunTrace({runRef:randomUUID(),attemptRef:randomUUID(),now:()=>t,monotonic:()=>t,isCurrent:()=>current,emit:e=>rows.push(e)});
 const prep=trace.begin({component:'main',stage:'prepare'});t+=5;assert.ok(prep.finish('succeeded'));
 const tool=trace.begin({component:'composio',stage:'tool',parentSpanId:prep.spanId});t+=10;assert.ok(tool.finish('unknown','outcome_unknown'));assert.equal(tool.finish('succeeded'),false);
 const pending=trace.begin({component:'workflow',stage:'terminal'});current=false;assert.equal(pending.finish('succeeded'),false);
 assert.deepEqual(rows.map(x=>x.seq),[1,2,3,4,5]);assert.deepEqual(rows.filter(x=>x.durationMs!==undefined).map(x=>x.durationMs),[5,10]);assert.ok(rows.every(x=>x.traceId===trace.traceId&&validateTraceEvent(x)));
});
