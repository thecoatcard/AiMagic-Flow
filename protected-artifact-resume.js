'use strict';
// G1 protected original-run resume. All dependencies are main-owned. The
// separate v1 envelope never reads a legacy checkpoint or provider status.
const {createHash,randomUUID}=require('node:crypto');
const DIGEST=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const same=(a,b)=>hash(a)===hash(b);
const error=()=>Object.assign(Error('Original artifact recovery is unavailable or unconfirmed. No additional request was sent.'),{code:'FLOW_ARTIFACT_RESUME_UNAVAILABLE',protectedArtifactBlocked:true});
function blockedError(cause,publicationPending=false){
  const out=error();out.publicationPending=publicationPending;
  if(cause?.documentReason==='contentQuality')out.documentReason='contentQuality';
  return out;
}
const assert=ok=>{if(!ok)throw error();};
const positive=x=>Number.isSafeInteger(x)&&x>0;
const stateOf=(value,format)=>format==='pdf'?value?.completed?.state:value?.value;
const isPublication=s=>s?.kind==='document-publication'||s?.kind==='long-pptx-publication';
const dataOf=(s,f)=>f==='pdf'?s?.sections:s?.slides;
function validCompletionReceipt(attempt,group){
  return attempt&&UUID.test(attempt.attemptId||'')&&attempt.attemptId===attempt.idempotencyKey&&UUID.test(attempt.requestId||'')&&DIGEST.test(attempt.payloadDigest||'')&&DIGEST.test(attempt.outputDigest||'')&&Number.isSafeInteger(attempt.eventCount)&&attempt.eventCount>=2&&attempt.state==='SUCCEEDED'&&(!group||attempt.ordinal===group.ordinal&&attempt.groupId===group.groupId);
}
function originalBinding(original,{format,prompt,guidance,requirements}){
  const {owner,chatId,runId,userMessageId,assistantMessageId,preparedBindingDigest}=original||{};
  assert(owner&&typeof owner.issuer==='string'&&owner.issuer.length>0&&owner.issuer.length<=512&&typeof owner.accountId==='string'&&owner.accountId.length>0&&owner.accountId.length<=256&&typeof owner.installationId==='string'&&owner.installationId.length>0&&owner.installationId.length<=256);
  assert([chatId,runId,userMessageId,assistantMessageId].every(x=>UUID.test(x||''))&&DIGEST.test(preparedBindingDigest||'')&&['pdf','pptx'].includes(format)&&typeof prompt==='string'&&typeof guidance==='string'&&DIGEST.test(requirements?.digest||''));
  return {v:1,kind:'protected_artifact_resume',owner:{issuer:owner.issuer,accountId:owner.accountId,installationId:owner.installationId},chatId,runId,userMessageId,assistantMessageId,preparedBindingDigest,promptDigest:hash(prompt),requirementsDigest:requirements.digest,guidanceDigest:hash(guidance),format};
}
function descriptor(record,revision){
  const {binding,planDigest,checkpointKey,checkpointDigest,expiresAt,resumesUsed,remainingBudget,groups,publication,state,generation}=record;
  return {...binding,planDigest,checkpointKey,checkpointRevision:revision,checkpointDigest,expiresAt,resumesUsed,remainingBudget,groups:structuredClone(groups),publication:structuredClone(publication),state,generation};
}
function checkRecord(rec,binding,key,validateCheckpoint,now=Date.now()){
  const r=rec?.value, revision=rec?.revision;
  assert(positive(revision)&&r&&same(r.binding,binding)&&r.checkpointKey===key&&Number.isSafeInteger(r.expiresAt)&&r.expiresAt>now&&r.expiresAt<=now+(binding.format==='pdf'?15:120)*60000&&Number.isSafeInteger(r.resumesUsed)&&r.resumesUsed>=0&&r.resumesUsed<=2&&Number.isSafeInteger(r.remainingBudget)&&r.remainingBudget>=0&&r.remainingBudget<=42&&positive(r.generation)&&Array.isArray(r.groups)&&r.groups.length<=40);
  if(r.state==='paused_safe'){
    const s=stateOf(r.checkpoint,binding.format),next=r.groups[s?.completed];
    assert(DIGEST.test(r.planDigest||'')&&r.checkpointDigest===hash(r.checkpoint)&&s?.completed>0&&s.queue?.length>0&&!s.paused&&!s.wave?.length&&s.resumes===r.resumesUsed&&validateCheckpoint(r.checkpoint)&&r.groups.length===s.completed+s.queue.length&&r.groups.every((g,i)=>g.ordinal===i&&g.groupId===g.assignmentDigest&&DIGEST.test(g.assignmentDigest||''))&&r.groups.slice(0,s.completed).every((g,i)=>g.ordinal===i&&g.state==='validated'&&DIGEST.test(g.validatedDigest||'')&&DIGEST.test(g.assignmentDigest||''))&&next?.state==='never_admitted'&&next.admissionProof==='host_adapter_not_invoked'&&next.assignmentDigest===hash(s.queue[0])&&r.resumesUsed<2&&r.remainingBudget>0&&r.publication===null&&r.dispatchState==='ready');
    const data=dataOf(s,binding.format);let offset=0;const attemptIds=new Set(),requestIds=new Set();
    for(const group of r.groups.slice(0,s.completed)){const receipt=r.receipts?.[group.groupId];assert(validCompletionReceipt(receipt,group)&&group.receiptRef===hash(receipt)&&!attemptIds.has(receipt.attemptId)&&!requestIds.has(receipt.requestId));attemptIds.add(receipt.attemptId);requestIds.add(receipt.requestId);assert(positive(group.items)&&offset+group.items<=data.length&&group.validatedDigest===hash(data.slice(offset,offset+group.items)));offset+=group.items;}
    assert(offset===data.length&&r.planDigest===hash(r.groups.map(g=>g.assignmentDigest))&&s.queue.every((part,i)=>hash(part)===r.groups[s.completed+i].assignmentDigest));
  }
  return r;
}
function prepare(options,{validateCheckpoint}){
  const auth={...options,...options.protectedResume,...(options.descriptor&&{descriptor:options.descriptor})}, {original,checkpointAuthority:authority,guard}=auth;
  const binding=originalBinding(original,options),key=hash(['g1-artifact-v1',binding]);
  assert(typeof guard==='function'&&guard()===true&&authority&&typeof authority.load==='function'&&typeof authority.compareAndSet==='function'&&typeof authority.getPublication==='function'&&typeof validateCheckpoint==='function');
  return {auth,authority,binding,key,guard,validateCheckpoint};
}
async function inspect(options,config){
  try{
    const p=prepare(options,config),rec=await p.authority.load(p.key);
    assert(p.guard()===true);
    const r=checkRecord(rec,p.binding,p.key,p.validateCheckpoint);
    assert(r.state==='paused_safe'&&same(descriptor(r,rec.revision),p.auth.descriptor));
    return descriptor(r,rec.revision);
  }catch{return null;}
}
async function execute(options,config,generate){
  const p=prepare(options,config),{auth,authority,binding,key,guard,validateCheckpoint}=p;
  assert(options.artifactConcurrency===1&&typeof auth.admitBeforeDispatch==='function'&&typeof auth.onSafePause==='function'&&typeof options.stream==='function');
  const alive=()=>guard()===true&&!options.signal?.aborted&&Date.now()<r.expiresAt;
  let rec=await authority.load(key),revision=rec?.revision||0,r;
  assert(guard()===true&&!options.signal?.aborted);
  if(auth.descriptor){
    r=checkRecord(rec,binding,key,validateCheckpoint);
    assert(r.state==='paused_safe'&&same(descriptor(r,revision),auth.descriptor));
    r={...r,state:'resuming',generation:r.generation+1,resumesUsed:r.resumesUsed+1,dispatchState:'ready'};
    // Resume budget is consumed by the new durable CAS before any dispatch.
  }else{
    assert(rec===null);
    r={binding,checkpointKey:key,checkpoint:null,checkpointDigest:null,planDigest:null,groups:[],receipts:{},publication:null,state:'resuming',generation:1,resumesUsed:0,remainingBudget:42,expiresAt:Date.now()+(binding.format==='pdf'?15:120)*60000,dispatchState:'ready'};
  }
  async function commit(next){
    assert(alive());
    const out=await authority.compareAndSet(key,revision,structuredClone(next));
    assert(out&&out.revision===revision+1&&alive());
    revision=out.revision;r=next;
  }
  await commit(r);
  let working=auth.descriptor?r.checkpoint:null,legacyKey=null,denied=false,everBlocked=false,finalReceipt=null;
  const adapter={
    async get(k){assert(alive());legacyKey=k;return auth.descriptor?structuredClone(r.checkpoint):null;},
    async put(k,value){
      assert(alive()&&(!legacyKey||legacyKey===k));legacyKey=k;
      if(denied||everBlocked||r.state==='publication_pending'||r.state==='completed')return;
      const s=stateOf(value,binding.format),before=stateOf(working,binding.format),previous=stateOf(r.checkpoint,binding.format);
      if(isPublication(s)){
        assert(r.checkpoint&&previous.queue.length===0&&UUID.test(s.fileId||'')&&positive(s.createdAt));
        await commit({...r,state:'publication_pending',publication:{id:s.fileId,createdAt:s.createdAt,state:'publication_pending'},dispatchState:'ready'});return;
      }
      if(s?.paused?.kind==='unknown'&&Array.isArray(s.queue)&&!s.wave?.length){
        // Existing planner records the next task before invoking its adapter.
        // Retain its assignment, but never regard this old marker as proof.
        if(!r.planDigest){const groups=s.queue.map((part,i)=>({groupId:hash(part),ordinal:i,assignmentDigest:hash(part),state:'planned'}));assert(s.completed===0&&groups.length>0&&groups.length<=40);await commit({...r,groups,planDigest:hash(groups.map(g=>g.assignmentDigest)),dispatchState:r.dispatchState==='observed'?'ready':r.dispatchState,...(r.dispatchState==='observed'&&validCompletionReceipt(r.attempt)&&r.attempt.groupId===null?{outlineReceipt:r.attempt}:{})});}
        working=structuredClone(value);return;
      }
      if(!s?.paused&&!s?.wave?.length&&Array.isArray(s?.queue)&&Number.isSafeInteger(s.completed)&&s.completed>=0){
        const oldCount=previous?.completed||0;
        if(s.completed===oldCount)return;
        assert(r.dispatchState==='observed'&&s.completed===oldCount+1&&validateCheckpoint(value)&&before?.queue?.length&&hash(before.queue[0])===r.groups[oldCount]?.assignmentDigest);
        const data=dataOf(s,binding.format),prior=previous?dataOf(previous,binding.format):[],fresh=data.slice(prior.length);
        assert(fresh.length>0&&same(data.slice(0,prior.length),prior)&&r.groups.length===s.completed+s.queue.length&&s.queue.every((part,i)=>hash(part)===r.groups[s.completed+i].assignmentDigest));
        const groups=structuredClone(r.groups);const receipt=r.attempt;assert(validCompletionReceipt(receipt,groups[oldCount])&&!Object.values(r.receipts||{}).some(prev=>prev.attemptId===receipt.attemptId||prev.requestId===receipt.requestId));groups[oldCount]={...groups[oldCount],state:'validated',validatedDigest:hash(fresh),items:fresh.length,receiptRef:hash(receipt)};delete groups[oldCount].admissionProof;
        await commit({...r,groups,receipts:{...r.receipts,[receipt.groupId]:receipt},checkpoint:structuredClone(value),checkpointDigest:hash(value),dispatchState:'ready'});
      }
      working=structuredClone(value);
    },
    async remove(){/* retain the protected original record and receipt */},
  };
  const stream=async params=>{
    assert(alive()&&!denied&&!everBlocked&&r.state==='resuming'&&r.dispatchState==='ready'&&r.remainingBudget>0);
    const prior=stateOf(r.checkpoint,binding.format),pending=stateOf(working,binding.format),ordinal=prior?.completed||0;
    const allowed=await auth.admitBeforeDispatch({runId:binding.runId,ordinal,remainingBudget:r.remainingBudget,deadline:r.expiresAt});
    assert(alive());
    if(allowed!==true){
      denied=true;
      if(allowed===false&&prior?.completed>0&&prior.queue?.length&&r.resumesUsed<2&&pending?.paused?.kind==='unknown'&&same(prior.queue,pending.queue)&&r.groups[ordinal]?.assignmentDigest===hash(prior.queue[0])){
        const groups=structuredClone(r.groups);groups[ordinal]={...groups[ordinal],state:'never_admitted',admissionProof:'host_adapter_not_invoked'};
        // The clean original plan excludes the unexecuted legacy marker.
        // Spend resumed budget in its nested record even if no group ran.
        const checkpoint=structuredClone(r.checkpoint);stateOf(checkpoint,binding.format).resumes=r.resumesUsed;
        await commit({...r,state:'paused_safe',groups,checkpoint,checkpointDigest:hash(checkpoint)});
      }
      throw error();
    }
    const {CHAT_LIMITS}=require('./gateway-client');
    assert(params.model==='text_fast'&&params.responseFormat==='json'&&params.temperature===0.2&&Array.isArray(params.tools)&&params.tools.length===0&&Array.isArray(params.history)&&params.history.length===0&&!params.toolProfile&&!params.functionDeclarations&&!params.images&&!params.files&&!params.web&&!params.idempotencyKey&&typeof params.text==='string'&&Buffer.byteLength(params.text,'utf8')<=CHAT_LIMITS.text&&typeof params.systemInstruction==='string'&&Buffer.byteLength(params.systemInstruction,'utf8')<=CHAT_LIMITS.systemInstruction);
    const attemptId=randomUUID();
    const attempt={attemptId,idempotencyKey:attemptId,ordinal,groupId:r.groups[ordinal]?.groupId||null,payloadDigest:hash([params.text,params.systemInstruction,params.model])};
    assert(!Object.values(r.receipts||{}).some(prev=>prev.attemptId===attemptId));
    await commit({...r,remainingBudget:r.remainingBudget-1,dispatchState:'intent',attempt});
    // An intent persisted before this effect cannot be replayed after a crash.
    assert(alive());
    let out;
    try{out=await options.stream({...params,idempotencyKey:attemptId,continuationRetry:false,freshRetry:false,noAmbiguousRetry:true,isCurrent:alive,onAdmissionWaiting:undefined,onUnauthorizedRefresh:undefined,recovery:undefined});}catch(e){everBlocked=true;try{await commit({...r,state:'blocked',dispatchState:'intent'});}catch{}throw e;}
    assert(alive());
    if(!out||out.aborted||out.truncated){everBlocked=true;await commit({...r,state:'blocked'});return out;}
    const completion=out.verifiedCompletion;
    if(out.state!=='SUCCEEDED'||out.idempotencyKey!==attemptId||!completion||completion.version!==1||completion.state!=='SUCCEEDED'||completion.idempotencyKey!==attemptId||completion.requestId!==out.requestId||!UUID.test(out.requestId||'')||!positive(completion.eventCount)||completion.eventCount<2||!Array.isArray(out.toolCalls)||out.toolCalls.length||typeof out.text!=='string'){
      everBlocked=true;await commit({...r,state:'blocked'});throw error();
    }
    await commit({...r,dispatchState:'observed',attempt:{...attempt,state:'SUCCEEDED',requestId:out.requestId,eventCount:completion.eventCount,outputDigest:hash(out.text)}});return out;
  };
  const wrappedStore={...options.store,create:async(raw,format,meta)=>{
    assert(alive()&&r.state==='publication_pending'&&meta?.publication?.id===r.publication.id&&meta.publication.createdAt===r.publication.createdAt);
    const expected=config.publicationExpectation(raw,format,meta);
    assert(expected?.requirementsDigest===binding.requirementsDigest&&DIGEST.test(expected.planDigest||''));
    await commit({...r,publication:{...r.publication,...expected}});
    assert(alive());
    const card=await options.store.create(raw,format,meta);
    assert(alive()&&card?.id===r.publication.id);
    const verified=await authority.getPublication(r.publication.id,expected);
    assert(alive()&&verified?.card?.id===card.id&&verified.receipt?.artifactId===card.id&&verified.receipt.planDigest===expected.planDigest&&verified.receipt.requirementsDigest===binding.requirementsDigest&&verified.receipt.format===binding.format&&verified.card.format===binding.format&&verified.receipt.cardRef===card.id&&verified.card.expiresAt===r.publication.createdAt+24*60*60_000&&verified.receipt.bytes===verified.card.bytes&&DIGEST.test(verified.receipt.sha256||'')&&DIGEST.test(verified.receipt.manifestDigest||''));
    await commit({...r,state:'completed',publication:{...r.publication,state:'completed',digest:verified.receipt.sha256,receiptRef:verified.receipt.manifestDigest}});
    finalReceipt=verified.receipt; return verified.card;
  }};
  try{
    const result=await generate({...options,protectedResume:undefined,protectedOriginal:true,artifactConcurrency:1,resumeOnly:!!auth.descriptor,runId:binding.runId,resumeScope:key,currentScope:()=>alive()?key:null,checkpointStore:adapter,lookupRequestStatus:undefined,stream,store:wrappedStore});
    if(r.state==='completed'&&result?.card?.id===r.publication.id&&finalReceipt)return {...result,receipt:finalReceipt};
  }catch(cause){if(r.state!=='paused_safe'){if(r.state==='resuming'&&alive())try{await commit({...r,state:'blocked'});}catch{}throw blockedError(cause,r.state==='publication_pending');}}
  if(r.state==='paused_safe'&&alive()){
    const out=descriptor(r,revision);checkRecord({revision,value:r},binding,key,validateCheckpoint);
    await auth.onSafePause(out);assert(alive());return {pausedSafe:out};
  }
  if(r.state==='resuming'&&alive())await commit({...r,state:'blocked'});
  throw error();
}
// Readback only: caller supplies the original main-owned binding under the
// protected original slot. An absent, mismatched or expired file stays blocked.
async function recoverPublication(options,config){
  try{
    const p=prepare(options,config),rec=await p.authority.load(p.key),r=checkRecord(rec,p.binding,p.key,p.validateCheckpoint);
    assert(p.guard()===true&&['publication_pending','completed'].includes(r.state)&&r.publication&&UUID.test(r.publication.id||'')&&positive(r.publication.createdAt)&&DIGEST.test(r.publication.planDigest||'')&&r.publication.requirementsDigest===p.binding.requirementsDigest);
    const expected={planDigest:r.publication.planDigest,requirementsDigest:r.publication.requirementsDigest,...(r.publication.digest&&{sha256:r.publication.digest}),...(r.publication.receiptRef&&{manifestDigest:r.publication.receiptRef})};
    const verified=await p.authority.getPublication(r.publication.id,expected);
    const {card,receipt}=verified||{};
    assert(p.guard()===true&&Date.now()<r.expiresAt&&card?.id===r.publication.id&&receipt?.artifactId===card.id&&card.format===p.binding.format&&receipt.format===card.format&&receipt.cardRef===card.id&&card.expiresAt===r.publication.createdAt+24*60*60_000&&receipt.bytes===card.bytes&&receipt.planDigest===expected.planDigest&&receipt.requirementsDigest===expected.requirementsDigest&&DIGEST.test(receipt.sha256||'')&&DIGEST.test(receipt.manifestDigest||'')&&(!expected.sha256||expected.sha256===receipt.sha256)&&(!expected.manifestDigest||expected.manifestDigest===receipt.manifestDigest));
    if(r.state==='publication_pending'){
      const next={...r,state:'completed',publication:{...r.publication,state:'completed',digest:receipt.sha256,receiptRef:receipt.manifestDigest}};
      const saved=await p.authority.compareAndSet(p.key,rec.revision,next);assert(saved?.revision===rec.revision+1&&p.guard()===true);
    }
    return {card,receipt};
  }catch{return null;}
}
module.exports={inspect,execute,recoverPublication};
