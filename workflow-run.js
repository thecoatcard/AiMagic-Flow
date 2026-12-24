'use strict';
// Host-only workflow lifecycle. No model content, provider credentials,
// approval arguments, or result payloads are stored in this metadata journal.
const {randomUUID,createHash}=require('node:crypto');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const USER_MESSAGE=/^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|voice-[a-f0-9]{64})$/i;
const DIGEST=/^[a-f0-9]{64}$/;
const TOKEN=/^[A-Za-z0-9_-]{1,128}$/;
const token=v=>typeof v==='string'&&TOKEN.test(v);
const KINDS=new Set(['model','public_read','connected_read','local_verify','local_publish','reviewed_action','assemble','host_workflow']);
const EFFECTS=new Set(['reviewed_action','local_publish','host_workflow']);
const RECEIPTS=new Set(['model','evidence','artifact','action','verification']);
const STATES=new Set(['ready','running','pending','dispatching','validated','paused','failed','cancelled','unknown','completed']);
const exact=(v,allowed)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k));
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const clone=structuredClone;
const err=(code,message)=>Object.assign(Error(message),{code});
const bad=(message='Invalid workflow record.')=>err('WORKFLOW_INVALID',message);
const scope=lease=>({issuer:lease.issuer,accountId:lease.accountId,installationId:lease.installationId});
const same=(a,b)=>a?.issuer===b?.issuer&&a?.accountId===b?.accountId&&a?.installationId===b?.installationId;
const cap=(v,defaultValue,max)=>v===undefined?defaultValue:Number.isSafeInteger(v)&&v>=1&&v<=max?v:(()=>{throw bad('Invalid workflow budget.')})();
function validRef(ref){return exact(ref,['id','digest','revision'])&&token(ref.id)&&DIGEST.test(ref.digest)&&Number.isSafeInteger(ref.revision)&&ref.revision>=1;}
function validReceipt(r){return exact(r,['kind','id','digest','bytes','originRef','validatorVersion'])&&RECEIPTS.has(r.kind)&&token(r.id)&&DIGEST.test(r.digest)&&
 (r.bytes===undefined||Number.isSafeInteger(r.bytes)&&r.bytes>=0&&r.bytes<=512*1024*1024)&&
 (r.originRef===undefined||validRef(r.originRef))&&(r.validatorVersion===undefined||token(r.validatorVersion));}
function planSteps(raw){
 if(!Array.isArray(raw)||!raw.length||raw.length>40)throw bad('Invalid workflow step count.');
 const map=new Map();
 for(const step of raw){
  if(!exact(step,['id','kind','dependsOn','inputDigest','capability','scopeRef'])||typeof step.id!=='string'||!TOKEN.test(step.id)||['__proto__','prototype','constructor'].includes(step.id)||
    !KINDS.has(step.kind)||step.capability!==step.kind||!DIGEST.test(step.inputDigest)||!Array.isArray(step.dependsOn)||step.dependsOn.length>40||
    step.dependsOn.some(d=>typeof d!=='string'||!TOKEN.test(d))||new Set(step.dependsOn).size!==step.dependsOn.length||
    step.scopeRef!==undefined&&!validRef(step.scopeRef)||map.has(step.id))throw bad('Invalid workflow step.');
  map.set(step.id,clone(step));
 }
 const depth=new Map(),stack=new Set();
 function visit(id){
  if(depth.has(id))return depth.get(id);
  const step=map.get(id);if(!step||stack.has(id))throw bad('Invalid workflow dependency graph.');
  stack.add(id);let d=0;for(const dep of step.dependsOn)d=Math.max(d,visit(dep)+1);
  stack.delete(id);if(d>12)throw bad('Workflow dependency depth exceeds budget.');depth.set(id,d);return d;
 }
 for(const id of map.keys())visit(id);
 return [...map.values()];
}
function eventValid(event){
 return exact(event,['v','runId','chatId','stepId','attemptId','seq','kind','state','at','summaryCode','receiptRef'])&&
  event.v===1&&UUID.test(event.runId)&&UUID.test(event.chatId)&&Number.isSafeInteger(event.seq)&&event.seq>=1&&
  ['run','step'].includes(event.kind)&&STATES.has(event.state)&&Number.isSafeInteger(event.at)&&event.at>=0&&
  (event.stepId===undefined||token(event.stepId))&&(event.attemptId===undefined||UUID.test(event.attemptId))&&
  (event.summaryCode===undefined||token(event.summaryCode))&&(event.receiptRef===undefined||validReceipt(event.receiptRef));
}
function createEventCursor({runId,chatId,lastSeq=0,lastDigest=null,maxEvents=512}){
 if(!UUID.test(runId)||!UUID.test(chatId)||!Number.isSafeInteger(lastSeq)||lastSeq<0||lastSeq>maxEvents||lastSeq>0&&!DIGEST.test(lastDigest))throw bad('Invalid event cursor.');
 let seq=lastSeq,blocked=false;const seen=new Map();if(seq)seen.set(seq,lastDigest);
 return {accept(event){
   if(blocked)throw bad('Event cursor blocked.');
   try{
    if(!eventValid(event)||event.runId!==runId||event.chatId!==chatId||event.seq>maxEvents)throw bad('Event identity or bounds mismatch.');
    const digest=hash(event);
    if(event.seq<=seq){
     if(seen.get(event.seq)===digest)return 'duplicate';
     throw bad('Conflicting or unverifiable duplicate event.');
    }
    if(event.seq!==seq+1)throw bad('Event sequence gap.');
    seq=event.seq;seen.set(seq,digest);return 'accepted';
   }catch(e){blocked=true;throw e;}
  },snapshot:()=>({seq,digest:seen.get(seq)||null,blocked})};
}
// The adapter is supplied by main, never a model or renderer. The store uses a
// verified owner lease and revision CAS; absence is distinct from corruption.
function createWorkflowCoordinator({store,session,executeStep,authorizeStep,validateReceipt,reconcileAttempt,isTombstoned,emit=()=>{},now=Date.now,limits={}}={}){
 if(!store?.load||!store?.compareAndSet||!session?.requireCurrent||!session?.isCurrent||
  [executeStep,authorizeStep,validateReceipt,isTombstoned].some(f=>typeof f!=='function'))throw bad('Workflow adapters unavailable.');
 const budgetLimits={maxConcurrent:cap(limits.maxConcurrent,2,2),maxDispatches:cap(limits.maxDispatches,80,160),
  maxAttemptsPerStep:cap(limits.maxAttemptsPerStep,3,8),maxDurationMs:cap(limits.maxDurationMs,3600000,24*3600000),maxEvents:512};
 const active=new Map();
 function current(lease){session.requireCurrent(lease);}
 async function alive(lease,runId,chatId){
  current(lease);if(await isTombstoned(lease,runId,chatId))throw err('WORKFLOW_DELETED','Workflow or conversation was deleted.');current(lease);
 }
 function checkSaved(value,lease,runId){
  if(!exact(value,['v','runId','chatId','userMessageId','assistantMessageId','owner','originalEpoch','requestDigest','planDigest','contextRef','plan','steps','state','createdAt','deadline','limits','budget','seq','lastEvent'])||!plain(value)||value.v!==1||value.runId!==runId||!UUID.test(value.chatId)||!USER_MESSAGE.test(value.userMessageId)||!UUID.test(value.assistantMessageId)||!same(value.owner,scope(lease)))
   throw err('WORKFLOW_SCOPE','Workflow owner scope mismatch.');
  if(!DIGEST.test(value.requestDigest)||!DIGEST.test(value.planDigest)||value.contextRef!==undefined&&!validRef(value.contextRef)||
    !STATES.has(value.state)||!Number.isSafeInteger(value.seq)||value.seq<1||value.seq>512||!eventValid(value.lastEvent)||value.lastEvent.seq!==value.seq||value.lastEvent.runId!==runId||value.lastEvent.chatId!==value.chatId||
    !Number.isSafeInteger(value.createdAt)||!Number.isSafeInteger(value.deadline)||value.deadline<=value.createdAt||
    !Number.isSafeInteger(value.budget?.dispatches)||value.budget.dispatches<0||value.budget.dispatches>160||
    !plain(value.steps)||!exact(value.owner,['issuer','accountId','installationId'])||!Number.isSafeInteger(value.originalEpoch)||value.originalEpoch<1||!exact(value.budget,['dispatches']))throw bad();
  const plan=planSteps(value.plan);
  if(hash(plan)!==value.planDigest||Object.keys(value.steps).length!==plan.length)throw bad('Workflow plan digest mismatch.');
  for(const step of plan){
   const row=value.steps[step.id];
   if(!exact(row,['state','attemptCount','attempt','receipt'])||!plain(row)||!['pending','dispatching','validated','paused','failed','cancelled','unknown'].includes(row.state)||
     !Number.isSafeInteger(row.attemptCount)||row.attemptCount<0||row.attemptCount>8||
     row.receipt!==undefined&&!validReceipt(row.receipt)||row.state==='validated'&&!row.receipt||
     row.attempt&&(!exact(row.attempt,['id','key','inputDigest','startedAt','dispatchCount','state','payloadDigest','requestId'])||!['dispatching','validated','unknown','paused','failed','cancelled','not_dispatched','not_dispatched_terminal','not_invoked'].includes(row.attempt.state)||row.attempt.payloadDigest!==undefined&&!DIGEST.test(row.attempt.payloadDigest)||row.attempt.requestId!==undefined&&!UUID.test(row.attempt.requestId)||!UUID.test(row.attempt.id)||!UUID.test(row.attempt.key)||row.attempt.inputDigest!==step.inputDigest||
      !Number.isSafeInteger(row.attempt.startedAt)||!Number.isSafeInteger(row.attempt.dispatchCount)||row.attempt.dispatchCount<1||row.attempt.dispatchCount>8)||
     row.state!=='pending'&&!row.attempt)throw bad('Invalid saved workflow step.');
  }
  const savedLimits=value.limits;
  if(!exact(savedLimits,['maxConcurrent','maxDispatches','maxAttemptsPerStep','maxDurationMs','maxEvents'])||!plain(savedLimits)||!Number.isSafeInteger(savedLimits.maxConcurrent)||savedLimits.maxConcurrent>2||savedLimits.maxConcurrent<1||!Number.isSafeInteger(savedLimits.maxDispatches)||savedLimits.maxDispatches>160||savedLimits.maxDispatches<1||
    !Number.isSafeInteger(savedLimits.maxAttemptsPerStep)||savedLimits.maxAttemptsPerStep>8||savedLimits.maxAttemptsPerStep<1||savedLimits.maxEvents!==512||!Number.isSafeInteger(savedLimits.maxDurationMs)||savedLimits.maxDurationMs<1||value.deadline-value.createdAt!==savedLimits.maxDurationMs||
    value.deadline-value.createdAt>24*3600000)throw bad('Invalid saved workflow limits.');
  return value;
 }
 async function load(lease,runId,requestDigest){
  current(lease);if(!UUID.test(runId))throw bad('Invalid workflow identifier.');
  const row=await store.load(lease,runId);current(lease);
  if(!row||!Number.isSafeInteger(row.revision)||row.revision<1)throw err('WORKFLOW_NOT_FOUND','Verified workflow record unavailable.');
  const value=checkSaved(row.value,lease,runId);await alive(lease,runId,value.chatId);
  if(requestDigest!==undefined&&requestDigest!==value.requestDigest)throw bad('Exact request digest mismatch.');
  return {revision:row.revision,value:clone(value)};
 }
 function eventFor(value,kind,state,stepId,attemptId,summaryCode,receiptRef){
  if(value.seq>=value.limits.maxEvents)throw err('WORKFLOW_BUDGET','Workflow event budget exhausted.');
  return {v:1,runId:value.runId,chatId:value.chatId,seq:value.seq+1,kind,state,at:now(),
   ...(stepId&&{stepId}),...(attemptId&&{attemptId}),...(summaryCode&&{summaryCode}),...(receiptRef&&{receiptRef:clone(receiptRef)})};
 }
 function publishEvent(event){try{emit(clone(event));}catch{/* UI failure does not roll back durable state. */}}
 async function create({lease,runId:reservedRunId,chatId,userMessageId,assistantMessageId,requestDigest,contextRef,steps}={}){
  current(lease);
  if((!UUID.test(chatId)||!USER_MESSAGE.test(userMessageId)||!UUID.test(assistantMessageId))||new Set([chatId,userMessageId,assistantMessageId]).size!==3||
    !DIGEST.test(requestDigest)||contextRef!==undefined&&!validRef(contextRef))throw bad('Invalid workflow identity or request digest.');
  const plan=planSteps(steps),runId=reservedRunId===undefined?randomUUID():reservedRunId,createdAt=now(),owner=scope(lease);if(!UUID.test(runId))throw bad('Invalid reserved workflow identifier.');
  await alive(lease,runId,chatId);
  // Planning must be host-authorized; adapter rechecks before every dispatch.
  for(const step of plan){if(!await authorizeStep(clone(step),{phase:'plan',lease,runId,chatId,contextRef}))throw err('WORKFLOW_DENIED','Workflow capability was not authorized.');await alive(lease,runId,chatId);}
  const value={v:1,runId,chatId,userMessageId,assistantMessageId,owner,originalEpoch:lease.epoch,requestDigest,planDigest:hash(plan),...(contextRef&&{contextRef:clone(contextRef)}),
   plan,steps:Object.fromEntries(plan.map(s=>[s.id,{state:'pending',attemptCount:0}])),state:'ready',createdAt,deadline:createdAt+budgetLimits.maxDurationMs,
   limits:clone(budgetLimits),budget:{dispatches:0},seq:0};
  const event=eventFor(value,'run','ready');value.seq=event.seq;value.lastEvent=event;
  const revision=await store.compareAndSet(lease,runId,0,clone(value));current(lease);await alive(lease,runId,chatId);
  if(revision!==1)throw bad('Workflow create CAS failed.');publishEvent(event);return {runId,revision};
 }
 async function operate({lease,runId,requestDigest,signal},resuming){
  if(!DIGEST.test(requestDigest))throw bad('Exact request digest required.');
  const loaded=await load(lease,runId,requestDigest);
  if(!resuming&&(loaded.value.state!=='ready'||loaded.value.originalEpoch!==lease.epoch))throw err('WORKFLOW_SCOPE','Initial workflow start requires its current original lease.');
  if(active.has(runId))throw err('WORKFLOW_BUSY','Workflow already running.');
  const run={...loaded,lease,controller:new AbortController(),queue:Promise.resolve(),stopping:false,blocked:false,closed:false};
  const effective=AbortSignal.any([run.controller.signal,lease.signal,signal].filter(Boolean));
  active.set(runId,run);
  const isCurrent=()=>{
   try{return !effective.aborted&&!run.closed&&session.isCurrent(lease)&&isTombstoned(lease,runId,run.value.chatId)===false;}
   catch{return false;}
  };
  const assertCurrent=()=>{current(lease);if(effective.aborted||run.closed)throw err('WORKFLOW_CANCELLED','Workflow stopped.');};
  const check=async()=>{assertCurrent();await alive(lease,runId,run.value.chatId);assertCurrent();};
  function commit(kind,state,stepId,change,summaryCode,receiptRef,{allowCancelled=false}={}){
   const job=run.queue.then(async()=>{
    if(!allowCancelled)await check();else await alive(lease,runId,run.value.chatId);
    const next=clone(run.value);change?.(next);
    const event=eventFor(next,kind,typeof state==='function'?state(next):state,stepId,stepId?next.steps[stepId]?.attempt?.id:null,summaryCode,receiptRef);
    next.seq=event.seq;next.lastEvent=event;
    const revision=await store.compareAndSet(lease,runId,run.revision,clone(next));
    current(lease);if(revision!==run.revision+1)throw bad('Workflow compare-and-set failed.');
    run.revision=revision;run.value=next;
    await alive(lease,runId,next.chatId);if(!allowCancelled)assertCurrent();publishEvent(event);return next;
   });
   run.queue=job.catch(()=>{});return job;
  }
  let stopPromise;
  run.stop=(reason='user_cancelled')=>{
   if(stopPromise)return stopPromise;
   run.stopping=true;run.controller.abort();
   stopPromise=commit('run',v=>v.state,null,v=>{
    // A durable effect claim may have crossed the irreversible boundary.
    // Cancelling the session is not evidence that the action was cancelled.
    const uncertainEffect=v.plan.some(s=>EFFECTS.has(s.kind)&&['dispatching','unknown'].includes(v.steps[s.id].state));
    v.state=uncertainEffect||reason==='deadline_reached'?'unknown':'cancelled';
   },reason,null,{allowCancelled:true});
   return stopPromise;
  };
  const onCallerAbort=()=>{void run.stop('user_cancelled').catch(()=>{});};
  signal?.addEventListener('abort',onCallerAbort,{once:true});
  const deadlineTimer=setTimeout(()=>{void run.stop('deadline_reached').catch(()=>{});},Math.max(0,Math.min(2147483647,run.value.deadline-now())));
  deadlineTimer.unref?.();
  if(signal?.aborted)onCallerAbort();
  const getState=()=>clone(run.value);
  const resultReceipt=async(step,r,attempt,{proof=false}={})=>{
   if(!validReceipt(r))return false;
   if(!proof){
     const expected={model:['model'],public_read:['evidence'],connected_read:['evidence'],local_verify:['verification'],local_publish:['artifact'],reviewed_action:['action'],assemble:['verification','artifact'],host_workflow:['verification']}[step.kind];
     if(!expected?.includes(r.kind))return false;
   }
   await check();
   if(!await validateReceipt(clone(step),clone(r),{phase:'receipt',lease,runId,attempt:clone(attempt),contextRef:clone(run.value.contextRef),signal:effective}))return false;
   await check();return true;
  };
  async function setStep(step,state,summaryCode,receipt){
   return commit('step',state,step.id,v=>{const row=v.steps[step.id];row.state=state;row.attempt.state=state;
     if(receipt)row.receipt=clone(receipt);else delete row.receipt;},summaryCode,receipt);
  }
  const finish=async(state,reason)=>{await commit('run',state,null,v=>{v.state=state;},reason);return getState();};
  async function recover(step){
   const row=run.value.steps[step.id];
   if(row.state==='validated'){
    if(!await resultReceipt(step,row.receipt,row.attempt))return false;
    return true;
   }
   if(row.state==='pending')return true;
   if(row.state==='paused'&&row.attempt?.state==='not_invoked'){
    if(EFFECTS.has(step.kind))return false;
    await commit('step','pending',step.id,v=>{const r=v.steps[step.id];r.state='pending';r.attempt.state='not_dispatched';},'host_no_invocation');
    return true;
   }
   if(typeof reconcileAttempt!=='function')return false;
   await check();
   const outcome=await reconcileAttempt(clone(step),clone(row.attempt),{lease,runId,signal:effective,isCurrent});
   await check();
   if(outcome?.status==='verified_receipt'&&await resultReceipt(step,outcome.receipt,row.attempt)){
    await setStep(step,'validated','receipt_reconciled',outcome.receipt);return true;
   }
   // Never regenerate an ambiguous publication or externally reviewed action.
   if(EFFECTS.has(step.kind))return false;
   if(outcome?.status==='not_dispatched'&&outcome.proofRef?.kind==='verification'&&await resultReceipt(step,outcome.proofRef,row.attempt,{proof:true})){
    // This is a verifier-authorized replay of the same exact idempotency key.
    await commit('step','pending',step.id,v=>{const r=v.steps[step.id];r.state='pending';r.attempt.state=outcome.replay==='new_attempt'?'not_dispatched_terminal':'not_dispatched';},'pre_dispatch_verified');
    return true;
   }
   return false;
  }
  async function runOne(step){
   await check();if(run.stopping||run.blocked)return;
   const contextRef=clone(run.value.contextRef);
   if(!await authorizeStep(clone(step),{phase:'dispatch',lease,runId,chatId:run.value.chatId,contextRef,resuming,signal:effective})){
    run.blocked=true;return;
   }
   await check();
   const sameAttempt=run.value.steps[step.id].attempt?.state==='not_dispatched';
   if(resuming&&['reviewed_action','host_workflow'].includes(step.kind)){run.blocked=true;return;}
   let admitted=false;
   await commit('step','dispatching',step.id,v=>{
    const row=v.steps[step.id];
    if(run.stopping||run.blocked||now()>=v.deadline||v.budget.dispatches>=Math.min(v.limits.maxDispatches,budgetLimits.maxDispatches)||
      row.attemptCount>=Math.min(v.limits.maxAttemptsPerStep,budgetLimits.maxAttemptsPerStep)){
     throw err('WORKFLOW_BUDGET','Workflow dispatch budget exhausted.');
    }
    if(row.state!=='pending'||step.dependsOn.some(dep=>v.steps[dep].state!=='validated'))throw bad('Workflow dependency not validated.');
    const attempt=sameAttempt?row.attempt:{id:randomUUID(),key:randomUUID(),inputDigest:step.inputDigest,startedAt:now(),dispatchCount:0};
    attempt.dispatchCount++;attempt.state='dispatching';row.attempt=attempt;row.attemptCount++;row.state='dispatching';v.budget.dispatches++;admitted=true;
   });
   if(!admitted)return;
   const row=run.value.steps[step.id],attempt=clone(row.attempt);
   await check();
   // A sibling may become unknown while our durable CAS awaits storage.
   // No adapter is invoked after that stop decision. Retain the reserved
   // attempt as a known host-side no-invocation marker, not a provider claim.
   if(run.blocked||run.stopping){
    await commit('step','paused',step.id,v=>{const r=v.steps[step.id];r.state='paused';r.attempt.state='not_invoked';},'host_not_invoked');
    return;
   }
   let result;
   try{
    result=await executeStep(clone(step),{lease,runId,chatId:run.value.chatId,attemptId:attempt.id,idempotencyKey:attempt.key,
      dependencyReceipts:step.dependsOn.map(dep=>clone(run.value.steps[dep].receipt)),contextRef,signal:effective,isCurrent,
      recordAttemptMetadata:async metadata=>{
        if(!['model','host_workflow'].includes(step.kind)||!exact(metadata,['payloadDigest','requestId'])||!DIGEST.test(metadata.payloadDigest??'')||
          metadata.requestId!==undefined&&!UUID.test(metadata.requestId))throw bad('Invalid workflow gateway metadata.');
        await check();
        const old=run.value.steps[step.id].attempt;
        if(old.id!==attempt.id||old.state!=='dispatching'||old.payloadDigest!==undefined&&old.payloadDigest!==metadata.payloadDigest||
          old.requestId!==undefined&&metadata.requestId!==undefined&&old.requestId!==metadata.requestId)throw bad('Workflow gateway receipt conflict.');
        if(old.payloadDigest===metadata.payloadDigest&&(metadata.requestId===undefined||old.requestId===metadata.requestId))return true;
        await commit('step','dispatching',step.id,v=>{const a=v.steps[step.id].attempt;
          if(a.id!==attempt.id||a.state!=='dispatching'||a.payloadDigest&&a.payloadDigest!==metadata.payloadDigest||a.requestId&&metadata.requestId&&a.requestId!==metadata.requestId)
            throw bad('Workflow gateway receipt conflict.');
          a.payloadDigest=metadata.payloadDigest;if(metadata.requestId)a.requestId=metadata.requestId;
        },'gateway_identity_saved');
        return true;
      }});
   }catch{result={status:'unknown'};}
   await check();
   if(result?.status==='validated'&&await authorizeStep(clone(step),{phase:'accept',lease,runId,chatId:run.value.chatId,contextRef,resuming,signal:effective})&&await resultReceipt(step,result.receipt,attempt)){
    await setStep(step,'validated','receipt_validated',result.receipt);return;
   }
   run.blocked=true;
   await setStep(step,'unknown','outcome_unverified');
  }
  try{
   if(run.value.state==='completed'){
    for(const step of run.value.plan)if(!await recover(step))throw bad('Completed workflow receipt cannot be verified.');
    return getState();
   }
   if(now()>=run.value.deadline)return await finish('paused','deadline_reached');
   if(resuming){
    for(const step of run.value.plan){if(!await recover(step))return await finish('unknown','reconciliation_required');}
   }
   await commit('run','running',null,v=>{v.state='running';});
   const running=new Map();
   while(!run.stopping&&!run.blocked){
    await check();
    const pending=run.value.plan.filter(s=>run.value.steps[s.id].state==='pending'&&!running.has(s.id));
    if(!pending.length&&!running.size)break;
    const ready=pending.filter(s=>s.dependsOn.every(dep=>run.value.steps[dep].state==='validated'));
    const concurrency=Math.min(run.value.limits.maxConcurrent,budgetLimits.maxConcurrent);
    for(const step of ready){
     if(run.stopping||run.blocked||running.size>=concurrency)break;
     // Reviewed external action and publication are serialized against all siblings.
     if(EFFECTS.has(step.kind)&&running.size||[...running.keys()].some(id=>EFFECTS.has(run.value.plan.find(x=>x.id===id).kind)))break;
     const p=runOne(step).catch(e=>{run.blocked=true;run.failure=e;}).finally(()=>running.delete(step.id));
     running.set(step.id,p);
     if(EFFECTS.has(step.kind))break;
    }
    if(running.size)await Promise.race([...running.values()]);
    else if(pending.length){run.blocked=true;break;}
   }
   if(running.size)await Promise.allSettled([...running.values()]);
   if(run.stopping||effective.aborted){await run.queue;current(lease);await alive(lease,runId,run.value.chatId);return getState();}
   await check();
   if(run.failure&&run.failure.code!=='WORKFLOW_BUDGET')throw run.failure;
   if(run.value.plan.every(s=>run.value.steps[s.id].state==='validated'))return await finish('completed','all_receipts_validated');
   return await finish(run.value.plan.some(s=>['unknown','dispatching'].includes(run.value.steps[s.id].state))?'unknown':'paused',run.failure?.code==='WORKFLOW_BUDGET'?'dispatch_budget_reached':'reconciliation_required');
  }catch(e){
   if(run.stopping&&session.isCurrent(lease)){await run.queue;return getState();}
   throw e;
  }finally{clearTimeout(deadlineTimer);signal?.removeEventListener('abort',onCallerAbort);run.closed=true;active.delete(runId);}
 }
 async function cancel({lease,runId}={}){
  const row=await load(lease,runId);const run=active.get(runId);
  if(!run||run.lease!==lease||run.value.state==='completed')throw err('WORKFLOW_NOT_RUNNING','Workflow is not running.');
  await run.stop();current(lease);await alive(lease,runId,row.value.chatId);return {runId,state:run.value.state};
 }
 return Object.freeze({create,start:input=>operate(input,false),resume:input=>operate(input,true),cancel,snapshot:async({lease,runId})=>(await load(lease,runId)).value});
}
module.exports={createWorkflowCoordinator,createEventCursor};
