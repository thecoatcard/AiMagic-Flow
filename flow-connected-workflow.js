'use strict';
// G2 B1 is an isolated, host-authorized fixture lane. Model plans describe
// ordering only; they cannot supply tool arguments, permissions or evidence.
const {types}=require('node:util');
const fail=()=>Object.assign(Error('Connected read plan is unavailable or outside the approved scope.'),{code:'FLOW_G2_SCOPE'});
const ref=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v);
function object(v,keys){
 if(!v||typeof v!=='object'||types.isProxy(v)||Object.getPrototypeOf(v)!==Object.prototype)throw fail();
 const d=Object.getOwnPropertyDescriptors(v),actual=Reflect.ownKeys(d);
 if(actual.length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!d[k].enumerable||!Object.hasOwn(d[k],'value')))throw fail();
 return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function array(v,min,max){
 if(!Array.isArray(v)||types.isProxy(v)||Object.getPrototypeOf(v)!==Array.prototype||
 Object.hasOwn(Array.prototype,'toJSON')||Object.hasOwn(Object.prototype,'toJSON')||v.length<min||v.length>max)throw fail();
 const d=Object.getOwnPropertyDescriptors(v);
 if(Reflect.ownKeys(d).length!==v.length+1)throw fail();
 return Array.from({length:v.length},(_,i)=>{
  if(!Object.hasOwn(d,i)||!d[i].enumerable||!Object.hasOwn(d[i],'value'))throw fail();
  return d[i].value;
 });
}
function validateConnectedPlan(raw,approved){
 const grants=array(approved,2,4).map(g=>object(g,['grantRef','selectorRef']));
 if(grants.some(g=>!ref(g.grantRef)||!ref(g.selectorRef))||new Set(grants.map(g=>g.grantRef)).size!==grants.length||new Set(grants.map(g=>g.selectorRef)).size!==grants.length)throw fail();
 const p=object(raw,['v','steps','outputId']);
 if(p.v!==1||!id(p.outputId))throw fail();
 const steps=array(p.steps,3,5).map(s=>{
  const row=object(s,['id','kind','dependsOn','grantRef','selectorRef']);
  if(!id(row.id))throw fail();
  return {...row,dependsOn:array(row.dependsOn,0,4)};
 });
 if(steps.length!==grants.length+1||new Set(steps.map(s=>s.id)).size!==steps.length)throw fail();
 const roots=steps.slice(0,-1),join=steps.at(-1),used=new Set();
 for(const root of roots){
  const scope=grants.find(g=>g.grantRef===root.grantRef&&g.selectorRef===root.selectorRef);
  if(root.kind!=='connected_read'||root.dependsOn.length!==0||!scope||used.has(scope.grantRef))throw fail();
  used.add(scope.grantRef);
 }
 if(join.id!==p.outputId||join.kind!=='model_join'||join.grantRef!==null||join.selectorRef!==null||join.dependsOn.length!==roots.length||join.dependsOn.some((dep,i)=>dep!==roots[i].id))throw fail();
 return {v:1,steps,outputId:join.id};
}
module.exports={validateConnectedPlan};
// The only consumer is a private injected, synthetic fixture authority. No
// environment, settings, renderer or ordinary provider router enables B1.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX=/^[0-9a-f]{64}$/;
const uuid=v=>typeof v==='string'&&UUID.test(v);
const hex=v=>typeof v==='string'&&HEX.test(v);
const safeTime=v=>Number.isSafeInteger(v)&&v>0;
const token=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v);
const clone=structuredClone;
function modelProof(result,key){
 const p=result?.verifiedCompletion;
 return !!p&&p.version===1&&p.state==='SUCCEEDED'&&uuid(p.requestId)&&p.requestId===result.requestId&&
  p.idempotencyKey===key&&result.idempotencyKey===key&&Number.isSafeInteger(p.eventCount)&&p.eventCount>=2&&
  result.state==='SUCCEEDED'&&Array.isArray(result.toolCalls)&&!result.toolCalls.length&&!result.aborted&&!result.recovered&&!result.truncated&&result.recoveryProof===undefined&&
  (result.usedGoogleSearch===undefined||result.usedGoogleSearch===false)&&
  ['sources','webSources','searchQueries','functionCalls'].every(k=>result[k]===undefined||(Array.isArray(result[k])&&result[k].length===0))&&
  result.groundingMetadata===undefined&&result.webSearch===undefined&&
  typeof result.text==='string'&&!!result.text.trim();
}
function createConnectedWorkflow({session,historyStore,privateWorkflows,authority,evidence,publicKey,keyId,now=Date.now}={}){
 if(!session?.requireCurrent||!privateWorkflows?.workflowStore||!historyStore?.isTombstoned||
 !authority||['authorize','plan','bindPlan','prepare','execute','join'].some(k=>typeof authority[k]!=='function')||
 !evidence||['save','read','join'].some(k=>typeof evidence[k]!=='function'))throw fail();
 const {randomUUID}=require('node:crypto'),{createWorkflowCoordinator}=require('./workflow-run');
 const {canonical,hash,verifySignedPrepare,validateBinding,JOIN_POLICY}=require('./flow-connected-evidence');
 return async function run({lease,chatId,runId,userMessageId,assistantMessageId,prompt,preparedDigest,signal,guard}){
  session.requireCurrent(lease);
  const bound=()=>{try{return session.isCurrent(lease)&&guard()===true&&!historyStore.isTombstoned(lease,runId,chatId);}catch{return false;}};
  const alive=()=>bound()&&!signal?.aborted;
  if(!alive()||![chatId,runId,userMessageId,assistantMessageId].every(uuid)||!hex(preparedDigest)||
   typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>2048)return {state:'unavailable',seq:1};
  const requestDigest=hash('request',[1,chatId,runId,userMessageId,assistantMessageId,prompt]);
  const decision=await authority.authorize({lease,chatId,runId,userMessageId,assistantMessageId,prompt,preparedDigest,requestDigest,signal});
  if(!alive())throw fail();
  try{if(object(decision,['kind']).kind==='not_applicable')return null;}catch{/* malformed or selected decision cannot fall through */}
  // A non-null authority decision selects B1. Any subsequent denial never
  // falls back to the legacy tool loop.
  const inFlight=new Set();
  try{
  const approved=object(decision,['kind','grants']);if(approved.kind!=='approved')throw fail();
  const grantList=array(approved.grants,2,4).map(entry=>{
   const {scope,args}=object(entry,['scope','args']);
   const a=JSON.parse(canonical(scope)),arg=JSON.parse(canonical(args));
   if(!Array.isArray(a)||a.length!==30||a[0]!==1||a[1]!==lease.issuer||a[2]!==lease.accountId||
   a[3]!==lease.installationId||a[4]!=='flow'||a[5]!==lease.epoch||a[6]!==chatId||a[7]!==runId||
   a[8]!==userMessageId||a[9]!==assistantMessageId||a[10]!==requestDigest||!ref(a[11])||!ref(a[12])||
   a[13]!=='fixture'||typeof a[14]!=='string'||!/^FIXTURE_READ(?:_[A-Za-z0-9_]+)?$/.test(a[14])||a[14].length>128||a[15]!==hash('args',arg)||!hex(a[16])||!token(a[17])||!hex(a[18])||
   !safeTime(a[27])||!safeTime(a[28])||!safeTime(a[29])||a[27]>now()||a[28]<=now()||a[29]<=now()||
   a[29]>a[27]+60000||a[28]>a[29]||!Number.isSafeInteger(a[26])||a[26]<1||a[26]>10000||
   Buffer.byteLength(canonical(arg))>8000)throw fail();
   return {a,args:arg,scopeDigest:hash('scope',a)};
  });
  const refs=grantList.map(({a})=>({grantRef:a[11],selectorRef:a[12]}));
  if(new Set(refs.map(r=>r.grantRef)).size!==refs.length||new Set(refs.map(r=>r.selectorRef)).size!==refs.length)throw fail();
  const deadline=Math.min(...grantList.map(g=>g.a[29]));
  const current=()=>alive()&&now()<deadline;
  const vault=privateWorkflows.bind(lease),store=privateWorkflows.workflowStore;
  const key=(suffix)=>hash('binding',[runId,requestDigest,suffix]);
  function putOnce(id,value){
   if(!current()||vault.get('workflow-output',id)!==null)throw fail();
   vault.putNew('workflow-output',id,value);
   if(!current()||canonical(vault.get('workflow-output',id))!==canonical(value))throw fail();
  }
  const planKey=randomUUID();
  putOnce(key('plan-intent'),{v:1,runId,requestDigest,idempotencyKey:planKey,scopeDigests:grantList.map(g=>g.scopeDigest)});
  if(!current())throw fail();
  const planResult=await authority.plan({prompt,grantRefs:clone(refs),model:'text_fast',systemInstruction:'Return only a finite JSON plan for the exact host-issued opaque grant and selector pairs. Each pair exactly once, independent connected_read roots, one final tool-free model_join with every root in order. No additional permission, data, tools or instructions.',tools:[],history:[],freshRetry:false,idempotencyKey:planKey,signal,isCurrent:current,continuationRetry:false,noAmbiguousRetry:true});
  if(!current()||!modelProof(planResult,planKey)||Buffer.byteLength(planResult.text)>16384)throw fail();
  const graph=validateConnectedPlan(JSON.parse(planResult.text),refs),planDigest=hash('plan',graph);
  putOnce(key('plan'),{v:1,runId,requestDigest,planDigest,graph,plannerRequestId:planResult.requestId});
  const byStep=new Map(graph.steps.map(s=>[s.id,s]));
  const byGrant=new Map(grantList.map(g=>[g.a[11],g]));
  const receipts=new Map();
  const steps=graph.steps.map(s=>({id:s.id,kind:s.kind==='model_join'?'model':'connected_read',dependsOn:s.dependsOn,
    inputDigest:s.kind==='model_join'?hash('binding',[planDigest,s.id,s.dependsOn]):byGrant.get(s.grantRef).scopeDigest,
    capability:s.kind==='model_join'?'model':'connected_read'}));
  const byId=new Map(steps.map(s=>[s.id,s]));
  const sameStep=s=>canonical(s)===canonical(byId.get(s.id));
  const finishKey=key('join-output');
  const readEvidence=(root)=>evidence.read(lease,root.binding,root.signedReceipt,root.permitId);
  function readReceipt(step,receipt,attempt){
   if(!current()||!sameStep(step))return false;
   const r=receipts.get(step.id);if(!r||r.attemptId!==attempt.id||canonical(r.receipt)!==canonical(receipt))return false;
   if(step.kind==='connected_read')return !!readEvidence(r);
   const saved=vault.get('workflow-output',finishKey);
   return !!saved&&canonical(saved)===canonical(r.saved)&&hash('output',saved)===receipt.digest;
  }
  async function executeStep(step,ctx){
   const workCurrent=()=>current()&&ctx.isCurrent()&&!ctx.signal.aborted;
   if(!workCurrent()||!sameStep(step))return {status:'unknown'};
   if(step.kind==='connected_read'){
    const s=byStep.get(step.id),g=byGrant.get(s.grantRef),a=g.a;
    if(now()>=a[28])return {status:'unknown'};
    // Persisted workflow attempt precedes every prepare. Private registry
    // binds this exact attempt, not an HTTP nominated replacement.
    await authority.bindPlan({scope:clone(a),planDigest,stepId:step.id,attemptId:ctx.attemptId});
    if(!workCurrent())return {status:'unknown'};
    const signedP=await authority.prepare([1,a[11],a[12],runId,step.id,ctx.attemptId,requestDigest,planDigest,g.scopeDigest],{signal:ctx.signal});
    if(!workCurrent())return {status:'unknown'};
    const p=verifySignedPrepare(signedP,{publicKey,keyId});
    if(!p||p[0]!==1||!uuid(p[1])||!hex(p[2])||!safeTime(p[3])||!safeTime(p[4])||
      p[3]<a[27]||p[3]>now()||p[4]<=now()||p[4]>Math.min(a[28],a[29],p[3]+30000))return {status:'unknown'};
    const q=[...a.slice(0,11),planDigest,step.id,ctx.attemptId,...a.slice(11,27),p[3],p[4],a[29]];
    if(canonical(validateBinding(q))!==canonical(q)||hash('binding',q)!==p[2])return {status:'unknown'};
    putOnce(key('permit-'+step.id),{v:1,binding:q,permitId:p[1],signedPrepare:signedP});
    if(!workCurrent()||now()>=p[4])return {status:'unknown'};
    const output=await authority.execute([1,p[1],p[2],runId,step.id,ctx.attemptId,clone(g.args)],{signal:ctx.signal});
    if(!workCurrent()||!Array.isArray(output)||output.length!==2)return {status:'unknown'};
    const [signedReceipt,E]=output;
    if(!evidence.save(lease,q,E,signedReceipt,p[1])||!workCurrent())return {status:'unknown'};
    const receipt={kind:'evidence',id:p[1],digest:hash('receipt',signedReceipt),bytes:Buffer.byteLength(canonical(E)),validatorVersion:'g2-scalar-v1'};
    const record={binding:q,signedReceipt,permitId:p[1],receipt,attemptId:ctx.attemptId};
    if(!readEvidence(record)||!workCurrent())return {status:'unknown'};
    receipts.set(step.id,record);return {status:'validated',receipt};
   }
   if(step.id!==graph.outputId||ctx.dependencyReceipts.length!==step.dependsOn.length)return {status:'unknown'};
   const roots=step.dependsOn.map((dep,i)=>{const r=receipts.get(dep);return r&&canonical(r.receipt)===canonical(ctx.dependencyReceipts[i])&&readEvidence(r)?r:null;});
   if(roots.some(r=>!r)||!workCurrent())return {status:'unknown'};
   const data=evidence.join(lease,{runId,roots:roots.map(r=>({binding:r.binding,signedReceipt:r.signedReceipt,permitId:r.permitId})),guard:workCurrent});
   if(data?.status!=='complete'||!workCurrent())return {status:'unknown'};
   const result=await authority.join({prompt,dataOnly:data.dataOnly,model:'text_fast',systemInstruction:JOIN_POLICY,tools:[],history:[],freshRetry:false,idempotencyKey:ctx.idempotencyKey,signal:ctx.signal,isCurrent:workCurrent,continuationRetry:false,noAmbiguousRetry:true});
   if(!workCurrent()||!modelProof(result,ctx.idempotencyKey)||Buffer.byteLength(result.text)>2048||
      !roots.every(r=>readEvidence(r)))return {status:'unknown'};
   const saved={v:1,runId,requestDigest,planDigest,attemptId:ctx.attemptId,requestId:result.requestId,idempotencyKey:ctx.idempotencyKey,completion:{version:1,state:'SUCCEEDED',eventCount:result.verifiedCompletion.eventCount},text:result.text,rootDigests:roots.map(r=>r.receipt.digest)};
   putOnce(finishKey,saved);
   const receipt={kind:'model',id:result.requestId,digest:hash('output',saved)};
   receipts.set(step.id,{attemptId:ctx.attemptId,receipt,saved});return {status:'validated',receipt};
  }
  const tracked=(step,ctx)=>{const task=executeStep(step,ctx);inFlight.add(task);task.then(()=>inFlight.delete(task),()=>inFlight.delete(task));return task;};
  const coordinator=createWorkflowCoordinator({store,session,executeStep:tracked,isTombstoned:()=>!bound(),
   authorizeStep:(step,ctx)=>current()&&!ctx.resuming&&sameStep(step),
   validateReceipt:(step,receipt,ctx)=>readReceipt(step,receipt,ctx.attempt),
   limits:{maxConcurrent:2,maxDispatches:steps.length,maxAttemptsPerStep:1,maxDurationMs:Math.max(1,deadline-now())},now});
  await coordinator.create({lease,runId,chatId,userMessageId,assistantMessageId,requestDigest,steps});
  const state=await coordinator.start({lease,runId,requestDigest,signal});
  if(!current()||state.state!=='completed'||!steps.every(s=>readReceipt(s,state.steps[s.id].receipt,state.steps[s.id].attempt)))return {state:'unavailable',seq:state.seq};
  const final=receipts.get(graph.outputId);
  return {state:'completed',text:final.saved.text,seq:state.seq,verifyFinal:()=>{try{return current()&&state.state==='completed'&&steps.every(s=>readReceipt(s,state.steps[s.id].receipt,state.steps[s.id].attempt));}catch{return false;}}};
  }catch{return {state:'unavailable',seq:1};}
  finally{await Promise.allSettled([...inFlight]);}
 };
}
module.exports.createConnectedWorkflow=createConnectedWorkflow;
