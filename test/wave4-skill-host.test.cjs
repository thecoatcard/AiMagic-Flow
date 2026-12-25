'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{randomUUID}=require('node:crypto');
const {createSkills,createSkillReceiptTracker}=require('./support/skill-fixture.cjs');
test('actual measured stream attaches only trusted completed attempt receipt and never accepts caller run/attempt substitution',async()=>{
 const source=fs.readFileSync(require.resolve('../main.js'),'utf8');
 const begin=source.indexOf('const skillMode=voice?'),end=source.indexOf('if (!hasGatewayAuth())',begin);assert.ok(begin>=0&&end>begin);
 const r=createSkills({getAccount:()=> 'fixture',isSignedIn:()=>true,store:{read:()=>({})}}),runId=randomUUID(),attemptId=randomUUID(),requestId=randomUUID(),claimed=[],calls=[];
 let current=true,answer,release;const host={runId,attemptId,stream:async params=>{calls.push(params);return answer;}};
 const context={voice:null,quick:null,host,createSkillReceiptTracker,telemetry:{appliedSkill:id=>claimed.push(id),measureStream:(fn,params)=>fn(params)},runCurrent:()=>current,send:()=>{},streamFlowChat:()=>{throw Error('not used');}};
 const bound=Function(...Object.keys(context),source.slice(begin,end)+'\nreturn {measured:measuredStream,tracker:skillReceipts};')(...Object.values(context));Object.assign(context,bound);
 const text=context.tracker.remember(r.guidanceDetails('Create a PDF','pdf'));
 answer={state:'FAILED',requestId};await context.measured({systemInstruction:text,runId:randomUUID(),attemptId:randomUUID()});assert.equal(context.tracker.receipts().length,0);
 answer={state:'SUCCEEDED',requestId};await context.measured({systemInstruction:text});assert.equal(context.tracker.receipts().length,0);
 const idempotencyKey=randomUUID(),valid={version:1,requestId,state:'SUCCEEDED',eventCount:3,idempotencyKey};answer={state:'SUCCEEDED',requestId,idempotencyKey,verifiedCompletion:{...valid,requestId:randomUUID()}};await context.measured({systemInstruction:text});assert.equal(context.tracker.receipts().length,0);
 answer={state:'SUCCEEDED',requestId,idempotencyKey,verifiedCompletion:{...valid,idempotencyKey:randomUUID()}};await context.measured({systemInstruction:text});assert.equal(context.tracker.receipts().length,0);
 answer={state:'SUCCEEDED',requestId,idempotencyKey,verifiedCompletion:valid};await context.measured({systemInstruction:text,runId:randomUUID(),attemptId:randomUUID()});const receipts=context.tracker.receipts();assert.ok(receipts.length);assert.ok(receipts.every(x=>x.runId===runId&&x.attemptId===attemptId&&x.requestId===requestId));
 const other=()=>new Promise(resolve=>release=resolve);context.host.stream=other;const pending=context.measured({systemInstruction:text});current=false;release({state:'SUCCEEDED',requestId:randomUUID()});await pending;assert.equal(context.tracker.receipts().length,0);assert.equal(claimed.length,receipts.length);
});
