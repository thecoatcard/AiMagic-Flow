'use strict';
// Host-only bridge between protected conversation input, the durable run journal,
// and the existing specialized runtime. It never treats renderer history as authority.
const {createHash}=require('node:crypto');
const {createWorkflowCoordinator}=require('./workflow-run');
const {createScopedContext,CONTEXT_DATA_POLICY}=require('./flow-scoped-context');
const {ToolActivityModel}=require('./chat-activity');
const {planPublicWorkflow,createPublicWorkflow,isPublicGraph}=require('./flow-public-workflow');
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const unavailable=()=>Object.assign(Error('Protected request could not be verified. No new request was started.'),{code:'WORKFLOW_UNVERIFIED'});
const isTerminal=channel=>channel==='chat:done'||channel==='chat:error';
const inputDigest=(row,preparedDigest)=>digest({text:row.text,attachmentCount:row.attachmentCount??0,attachments:row.attachments??[],visualRepair:row.visualRepair===true,...(preparedDigest&&{preparedDigest})});
const PARTIAL_BYTES=12*1024;
const UNKNOWN={message:'The request outcome or saved result could not be verified. No new work was started automatically.',retrySafe:false};
function recoverableFrames(record,status){
 const frames=record?.frames,proof=status?.output_proof;
 if(!Array.isArray(frames)||!proof)return null;
 if(frames.length===proof.event_count)return frames;
 const last=frames.at(-1);
 if(frames.length===proof.event_count+1&&last?.event==='completed'&&last.eventId===frames.length&&last.requestId===status.request_id&&digest(last.outputProof)===digest(proof))return frames.slice(0,-1);
 return null;
}
const localReceipt=(runId,step,value)=>({kind:'verification',id:runId+'-'+step.id,digest:digest({step:step.id,output:digest(value)}),bytes:0});
const isLocalVerify=step=>step.kind==='local_verify'&&['verify-terminal','verify-artifacts'].includes(step.id);
function boundedPrefix(before,chunk){
 if(typeof chunk!=='string'||!chunk)return {text:before.text,truncated:before.truncated};
 if(before.truncated)return before;
 let text=before.text,left=PARTIAL_BYTES-Buffer.byteLength(text,'utf8');
 for(const char of chunk){const size=Buffer.byteLength(char,'utf8');if(size>left)return {text,truncated:true};text+=char;left-=size;}
 return {text,truncated:false};
}
const sourceRef=r=>({sourceKind:r.sourceKind,sourceId:r.sourceId,conversationId:r.conversationId,messageId:r.messageId,ownerAccountId:r.ownerAccountId,sourceRevision:r.sourceRevision,consentRevision:r.consentRevision,deleteEpoch:r.deleteEpoch,role:r.role});
const verifiedSources=s=>Array.isArray(s)&&s.some(item=>{try{const url=new URL(item?.url);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password;}catch{return false;}});
const abortError=()=>Object.assign(Error('Protected request scope changed.'),{name:'AbortError'});
function createHostWorkflow({session,historyStore,privateWorkflows,verifyArtifact,verifyArtifactCurrent=()=>false,verifySchedulePreview=()=>false,artifactResumeHost=null,runRuntime,stream,lookupStatus,recoverText,requirePrepared=false,getPublicModelAuth,publicReadOptions,publicModelCapacity,recordPublicModelUsage,startPublicRun=()=>()=>{},connectedWorkflow=null,openedResearchFactory=null}){
 const publicWorkflow=typeof getPublicModelAuth==='function'?createPublicWorkflow({session,historyStore,privateWorkflows,stream,lookupStatus,recoverText,getModelAuth:getPublicModelAuth,readOptions:publicReadOptions,modelCapacity:publicModelCapacity,recordModelUsage:recordPublicModelUsage}):null;
 function readPartial({lease,chatId,runId,userMessageId,assistantMessageId}){
  try{
   session.requireCurrent(lease);
   const row=historyStore.input(lease,chatId,userMessageId,runId,assistantMessageId);
   if(!row||row.run?.state!=='running'||historyStore.isTombstoned(lease,runId,chatId))return null;
   const vault=privateWorkflows.bind(lease),saved=privateWorkflows.workflowStore.load(lease,runId)?.value,prepared=vault.get('workflow-output',runId+'-input');
   if(requirePrepared&&(!prepared||prepared.runId!==runId||prepared.chatId!==chatId||prepared.userMessageId!==userMessageId||prepared.assistantMessageId!==assistantMessageId||prepared.installationId!==lease.installationId||prepared.promptDigest!==digest(row.text)))return null;
   if(prepared){const {bindingDigest,...meta}=prepared;if(digest(meta)!==bindingDigest)return null;}
   const requestDigest=inputDigest(row,prepared?.bindingDigest);
   if(!saved||saved.chatId!==chatId||saved.userMessageId!==userMessageId||saved.assistantMessageId!==assistantMessageId||saved.owner?.issuer!==lease.issuer||saved.owner?.accountId!==lease.accountId||saved.owner?.installationId!==lease.installationId||saved.requestDigest!==requestDigest||!saved.steps?.['host-request']?.attempt)return null;
   const part=vault.get('workflow-output',runId+'-partial');
   if(!part||part.version!==1||part.runId!==runId||part.chatId!==chatId||part.userMessageId!==userMessageId||part.assistantMessageId!==assistantMessageId||part.installationId!==lease.installationId||part.requestDigest!==requestDigest||part.contextDigest!==(saved.contextRef?.digest??null)||typeof part.text!=='string'||!part.text||Buffer.byteLength(part.text)>PARTIAL_BYTES||typeof part.truncated!=='boolean'||part.textDigest!==digest(part.text)||!Array.isArray(part.refs)||part.refs.length>20||Boolean(saved.contextRef)!==Boolean(part.refs.length))return null;
   if(!historyStore.validate({ownerLease:lease,refs:part.refs})||!session.isCurrent(lease)||historyStore.isTombstoned(lease,runId,chatId))return null;
   return {text:part.text,truncated:part.truncated};
  }catch{return null;}
 }
 function artifactsCurrent(lease,value){
  try{return session.isCurrent(lease)&&Array.isArray(value?.fileIds)&&Array.isArray(value.artifactProofs)&&value.fileIds.length===value.artifactProofs.length&&(!value.schedulePreview||verifySchedulePreview(lease,value.schedulePreview)===true)&&value.fileIds.every((id,index)=>value.artifactProofs[index]?.id===id&&verifyArtifactCurrent(lease,id,value.artifactProofs[index])===true);}catch{return false;}
 }
 async function run({lease,chatId,runId,userMessageId,assistantMessageId,request,prompt,signal,emit,pureModel=false,voice,abort,preparedDigest}){
  session.requireCurrent(lease);
  if(!uuid.test(chatId)||!uuid.test(runId)||!uuid.test(assistantMessageId)||userMessageId===assistantMessageId)throw unavailable();
  const input=()=>historyStore.input(lease,chatId,userMessageId,runId,assistantMessageId);
  const row=input();
  if(!row||row.text!==prompt||row.run?.state!=='running')throw unavailable();
  const vault=privateWorkflows.bind(lease),store=privateWorkflows.workflowStore;
  if(requirePrepared&&(!preparedDigest||vault.get('workflow-output',runId+'-input')?.bindingDigest!==preparedDigest))throw unavailable();
  const requestHash=inputDigest(row,preparedDigest);
  // Cut off every late callback, including delete/owner/revision changes.
  const inputCurrent=()=>{try{const r=input();return session.isCurrent(lease)&&!historyStore.isTombstoned(lease,runId,chatId)&&r?.text===row.text&&r.run?.state==='running';}catch{return false;}};
  const alive=()=>inputCurrent()&&!signal?.aborted;
  const scopeGuard=()=>alive()&&historyStore.validate({ownerLease:lease,refs:recent})===true;
  const selectedRows=historyStore.select({ownerLease:lease,conversationId:chatId,limit:21});
  const position=selectedRows.findIndex(r=>r.messageId===userMessageId);if(position<0)throw unavailable();
  const recent=selectedRows.slice(0,position);
  const promptIntent=require('./flow-prompt-intent');
  const draftOrReview=require('./flow-custom-skills').skillCreationRequest(row.text)||promptIntent.promptAuthoringOnly(row.text)||promptIntent.requiresSemanticOuterReview(row.text);
  const selectedSchedule=!draftOrReview&&require('./flow-schedule-intent').classifyScheduleIntent(row.text).kind!=='not_schedule';
  // Only the explicit, current first-turn public/text route is eligible.
  // Private history, media, artifacts and voice keep their established paths.
  // G2 B1 has no shipped authority or route. A trusted local fixture may
  // explicitly select it for a first-turn prepared request only; denial after
  // selection is terminal, never legacy tools or public-search fallback.
  if(!draftOrReview&&!selectedSchedule&&typeof connectedWorkflow==='function'&&requirePrepared&&preparedDigest&&!voice&&!recent.length&&
     !request.attachments&&!request.imageData&&!request.visualRepair&&!request.artifactResumeOnly&&alive()){
   let result;try{result=await connectedWorkflow({lease,chatId,runId,userMessageId,assistantMessageId,prompt:row.text,preparedDigest,signal,guard:inputCurrent});}catch{result={state:'unavailable',seq:1};}
   if(result!==null){
    if(!inputCurrent())return {state:'unavailable'};
    const completed=result?.state==='completed'&&typeof result.text==='string'&&!!result.text.trim()&&!signal?.aborted&&typeof result.verifyFinal==='function'&&result.verifyFinal()===true;
    const text=completed?result.text:'The approved connected reads or synthesis could not be fully verified. No additional read or model request was started automatically.';
    historyStore.projectTerminal(lease,{chatId,runId,userMessageId,assistantMessageId,seq:Number.isSafeInteger(result?.seq)&&result.seq>0?result.seq:1,terminalState:completed?'completed':signal?.aborted?'stopped':'unknown',text});
    if(session.isCurrent(lease)&&!historyStore.isTombstoned(lease,runId,chatId))emit(completed?'chat:done':'chat:error',completed?text:{message:text,retrySafe:false});
    return {state:completed?'completed':'unavailable'};
   }
  }
  const publicPlan=!draftOrReview&&!selectedSchedule&&!signal?.aborted&&publicWorkflow&&(!voice||voice.publicScope===true&&voice.active?.()===true)&&!recent.length&&!request.attachments&&!request.imageData&&!request.visualRepair&&!request.artifactResumeOnly?planPublicWorkflow(row.text):null;
  if(publicPlan){const release=startPublicRun({lease,chatId,runId,request,signal,abort,voice});if(typeof release!=='function')throw unavailable();try{return await publicWorkflow({lease,chatId,runId,userMessageId,assistantMessageId,requestDigest:requestHash,plan:publicPlan,signal,emit,guard:inputCurrent});}finally{release();}}
  const scoped=createScopedContext({session,adapters:{conversation_message:{
   select:opts=>historyStore.select(opts).filter(r=>recent.some(previous=>previous.messageId===r.messageId)),
   validate:({ownerLease,refs,signal})=>historyStore.validate({ownerLease,refs:refs.map(r=>({...r,ownerAccountId:ownerLease.accountId})),signal}),
   isCurrent:({ownerLease,refs})=>historyStore.isCurrent({ownerLease,refs:refs.map(r=>({...r,ownerAccountId:ownerLease.accountId}))}),
  }}});
  const selection=!signal?.aborted&&recent.length?await scoped.selectContext({ownerLease:lease,conversationId:chatId,runId,query:row.text,purpose:'conversation',signal}):{state:'empty'};
  if(!scopeGuard()&&!(signal?.aborted&&inputCurrent()))throw abortError();
  const selectedContextRef=selection.state==='ready'?selection.contextRef:undefined;
  // Even ordinary prior-turn context is owner/source-revision scoped. A
  // restart cannot silently treat a follow-up with no keyword match as a
  // context-free original request.
  const contextRef=selectedContextRef||(recent.length?{id:require('node:crypto').randomUUID(),digest:digest(recent.map(r=>({sourceId:r.sourceId,sourceRevision:r.sourceRevision,consentRevision:r.consentRevision,deleteEpoch:r.deleteEpoch}))),revision:1}:undefined);
  const contextInput={ownerLease:lease,runId,contextRef:selectedContextRef,signal};
  let current=scopeGuard;
  let terminal=null, fileIds=[],sources,quote,artifactRecovery,schedulePreview,artifactPaused=false;
  const verifiedResearchFactory=typeof openedResearchFactory==='function'&&requirePrepared&&!voice&&!recent.length&&!request.imageData&&!request.attachments&&!request.visualRepair&&!request.artifactResumeOnly?openedResearchFactory:null;
  const artifactOriginal=artifactResumeHost&&requirePrepared&&!voice&&!recent.length&&!request.imageData&&!request.attachments&&!request.visualRepair&&!request.artifactResumeOnly?Object.freeze({chatId,runId,userMessageId,assistantMessageId,owner:Object.freeze({issuer:lease.issuer,accountId:lease.accountId,installationId:lease.installationId}),preparedBindingDigest:preparedDigest,promptDigest:digest(row.text)}):null;
  // Main-observed tool receipts only. Separate outcome snapshots avoid
  // pretending a validated model result implies successful publication.
  const completionActivity=new ToolActivityModel(),interruptedActivity=new ToolActivityModel();
  const finishActivity=(model,outcome)=>{model.finish(outcome);return model.toJSON();};
  let partial={text:'',truncated:false},attemptRecord=null,routeProof=false,streamCount=0;
  const partialKey=runId+'-partial',refs=recent.map(sourceRef);
  const kind=pureModel&&!contextRef&&!recent.length?'model':'host_workflow';
  const outputKey=runId+'-terminal';
  function terminalPayload(){
   if(!terminal)return null;
   let text=terminal.channel==='chat:done'?(typeof terminal.value==='string'?terminal.value:''):(typeof terminal.value==='string'?terminal.value:terminal.value?.message||UNKNOWN.message);
   let terminalState=terminal.channel==='chat:done'?(terminal.value===null?'stopped':'completed'):'unknown';
   if(terminalState==='completed'&&!text.trim()){
    if(fileIds.length)text='Downloadable file is ready.';
    else if(verifiedSources(sources))text='Retrieved sources.';
    else terminalState='unknown';
   }
   return {version:1,runId,userMessageId,assistantMessageId,installationId:lease.installationId,terminalState,text,fileIds,...(sources&&{sources}),...(quote&&{quote}),...(artifactRecovery&&{artifactRecovery}),...(schedulePreview&&{schedulePreview})};
  }
  const readOutput=()=>vault.get('workflow-output',outputKey);
  const receiptFor=value=>({kind:kind==='model'?'model':'verification',id:runId,digest:digest(value),bytes:Buffer.byteLength(JSON.stringify(value))});
  async function verifyLocal(step,value,requireCurrent){
   if(!isLocalVerify(step)||!value||value.runId!==runId||value.userMessageId!==userMessageId||value.assistantMessageId!==assistantMessageId||value.installationId!==lease.installationId||value.terminalState!=='completed'||!requireCurrent())return false;
   if(step.id==='verify-terminal')return typeof value.text==='string'&&(!value.schedulePreview||verifySchedulePreview(lease,value.schedulePreview)===true)&&Buffer.byteLength(JSON.stringify(value))<=64*1024;
   if(!Array.isArray(value.artifactProofs)||value.artifactProofs.length!==value.fileIds.length)return false;
   for(const [index,id] of value.fileIds.entries())if(!await verifyArtifact(lease,id,value.artifactProofs[index])||!requireCurrent())return false;
   return requireCurrent();
  }
  async function executeStep(step,ctx){
   if(isLocalVerify(step)){
    const value=readOutput();
    if(!ctx.dependencyReceipts.some(r=>r.id===runId&&r.digest===digest(value))||!await verifyLocal(step,value,()=>ctx.isCurrent()&&current()))return {status:'unknown'};
    return {status:'validated',receipt:localReceipt(runId,step,value)};
   }

   const recordKey=runId+'-'+ctx.attemptId;
   const streamAdapter=async params=>{
    if(!ctx.isCurrent()||!current())throw abortError();
    streamCount++;
    if(attemptRecord&&streamCount>1&&attemptRecord.exclusive){attemptRecord.exclusive=false;vault.put('workflow-output',recordKey,attemptRecord);}
    // Only a host-classified simple, first-turn, tool-free request uses bound
    // recovery. The specialized pipelines retain their scoped tool controls.
    const streamIsCurrent=()=>ctx.isCurrent()&&current()&&(typeof params.isCurrent!=='function'||params.isCurrent()===true);
    const authorizedFetch=(url,init)=>{if(!streamIsCurrent())throw abortError();return (params.fetchImpl||globalThis.fetch)(url,init);};
    if(!(kind==='model'||routeProof)||params.toolProfile||params.tools?.length||params.files?.length||params.images?.length||params.responseFormat||attemptRecord)return stream({...params,isCurrent:streamIsCurrent,idempotencyKey:params.idempotencyKey||require('node:crypto').randomUUID(),noAmbiguousRetry:true,fetchImpl:authorizedFetch});
    attemptRecord={version:1,runId,attemptId:ctx.attemptId,installationId:lease.installationId,exclusive:streamCount===1,frames:[]};
    const save=()=>{if(!current()||!ctx.isCurrent())throw abortError();vault.put('workflow-output',recordKey,attemptRecord);return true;};
    try{return await stream({...params,isCurrent:streamIsCurrent,fetchImpl:authorizedFetch,idempotencyKey:ctx.idempotencyKey,recovery:{
     version:1,isCurrent:()=>ctx.isCurrent()&&current(),
     onPrepared:async metadata=>{attemptRecord={...attemptRecord,...metadata};if(!save())return false;return ctx.recordAttemptMetadata({payloadDigest:metadata.payloadDigest});},
     onFrame:async frame=>{if(attemptRecord.requestId&&attemptRecord.requestId!==frame.requestId)return false;attemptRecord.requestId=frame.requestId;attemptRecord.frames.push(frame);if(!save())return false;return ctx.recordAttemptMetadata({payloadDigest:attemptRecord.payloadDigest,requestId:frame.requestId});},
    }});}catch(error){
     if(!current()||!ctx.isCurrent()||!attemptRecord.payloadDigest||!attemptRecord.requestId)throw error;
     const status=await lookupStatus({signal:ctx.signal,idempotencyKey:ctx.idempotencyKey,payloadDigest:attemptRecord.payloadDigest,requestId:attemptRecord.requestId,isCurrent:()=>ctx.isCurrent()&&current()});
     const verified=readOutputFrames();
     const recovered=recoverText({requestId:attemptRecord.requestId,status,frames:recoverableFrames(verified,status)});
     if(!recovered||!ctx.isCurrent()||!current())throw error;
     return recovered;
    }
    function readOutputFrames(){const saved=vault.get('workflow-output',recordKey);if(digest(saved)!==digest(attemptRecord))throw unavailable();return saved;}
   };
   const run=async (contextData,transportSignal,canDispatch)=>{
    current=()=>scopeGuard()&&ctx.isCurrent()&&canDispatch();
    const history=recent.map(r=>({role:r.role,text:r.text}));
    if(contextData)history.push({role:'user',text:CONTEXT_DATA_POLICY+'\n'+contextData});
    const observe=(channel,value)=>{
     if(!current()||terminal)return;
     if(isTerminal(channel)){terminal={channel,value};return;}
     if(channel==='chat:chunk'){
      if(typeof value!=='string'||!value)return;
      const next=boundedPrefix(partial,value);
      if(next.text!==partial.text||next.truncated!==partial.truncated){
       // Persist the exact prefix before showing the newly received chunk.
       // After the fixed bound, retain a truthful truncation marker.
       if(!current())throw abortError();
       vault.put('workflow-output',partialKey,{version:1,runId,chatId,userMessageId,assistantMessageId,installationId:lease.installationId,requestDigest:requestHash,contextDigest:contextRef?.digest??null,refs,text:next.text,textDigest:digest(next.text),truncated:next.truncated});
       partial=next;
      }
     }
     if(channel==='chat:tool-activity'){completionActivity.tool(value);interruptedActivity.tool(value);}
     if(channel==='chat:metrics'){completionActivity.setMetrics(value);interruptedActivity.setMetrics(value);}
     if(channel==='chat:file'){if(!value?.id)throw unavailable();if(!fileIds.includes(value.id))fileIds.push(value.id);return;}
     if(channel==='chat:sources'){sources=value;return;}
     if(channel==='chat:quote'){quote=value;return;}
     if(channel==='chat:artifact-recovery'){artifactRecovery=value;return;}
     if(channel==='chat:task-preview'){if(schedulePreview||verifySchedulePreview(lease,value)!==true)throw unavailable();schedulePreview=structuredClone(value);return;}
     emit(channel,value);
    };
    await runRuntime({...request,prompt:row.text,history}, {lease,signal:transportSignal,abort,voice,runId,requestDigest:requestHash,openedResearchFactory:verifiedResearchFactory,attemptId:ctx.attemptId,contextPolicy:contextData?CONTEXT_DATA_POLICY:null,artifactOriginal,pauseArtifact:async descriptor=>{if(!artifactOriginal||!current()||artifactPaused||terminal||!await artifactResumeHost.savePause(lease,artifactOriginal,descriptor))return false;artifactPaused=true;return true;},guard:()=>current(),emit:observe,stream:streamAdapter,enableRecovery:()=>{routeProof=true;},invalidateRecovery:()=>{if(attemptRecord?.exclusive){attemptRecord.exclusive=false;vault.put('workflow-output',recordKey,attemptRecord);}}});
    if(!current())throw abortError();
   };
   if(selectedContextRef){
    const selected=await scoped.runWithContext({...contextInput,signal:ctx.signal},run);
    if(selected.state!=='completed')return {status:'unknown'};
   }else await run(null,ctx.signal,()=>true);
   if(!current())return {status:'unknown'};
   const value=terminalPayload();if(!value||value.terminalState!=='completed'||Buffer.byteLength(JSON.stringify(value))>60*1024)return {status:'unknown'};
   if(kind==='model'&&!attemptRecord)return {status:'unknown'};
   if(attemptRecord?.exclusive&&streamCount===1){
    const status=await lookupStatus({idempotencyKey:ctx.idempotencyKey,payloadDigest:attemptRecord.payloadDigest,requestId:attemptRecord.requestId,signal:ctx.signal,isCurrent:()=>current()});
    const saved=vault.get('workflow-output',recordKey);
    const recovered=recoverText({requestId:attemptRecord.requestId,status,frames:recoverableFrames(saved,status)});
    if(!recovered||recovered.text!==value.text)return {status:'unknown'};
   }
   value.artifactProofs=[];for(const id of value.fileIds){const verified=await verifyArtifact(lease,id);if(!verified?.proof||!current())return {status:'unknown'};value.artifactProofs.push(verified.proof);}
   value.activity=finishActivity(completionActivity,'done');if(Buffer.byteLength(JSON.stringify(value))>60*1024)return {status:'unknown'};
   vault.put('workflow-output',outputKey,value);
   return {status:'validated',receipt:receiptFor(value)};
  }
  const coordinator=createWorkflowCoordinator({store,session,executeStep,isTombstoned:()=>!inputCurrent(),authorizeStep:(_step,ctx)=>ctx.phase==='plan'&&signal?.aborted?inputCurrent():current(),
   validateReceipt:async(step,receipt)=>{const value=readOutput();if(isLocalVerify(step))return digest(receipt)===digest(localReceipt(runId,step,value))&&await verifyLocal(step,value,current);if(!value||value.installationId!==lease.installationId||value.runId!==runId||value.userMessageId!==userMessageId||value.assistantMessageId!==assistantMessageId||digest(value)!==receipt.digest||receipt.id!==runId)return false;return current();},
   // Prior compound requests are never re-executed. Explicit future pure
   // recovery can verify persisted frames without a provider generation.
   reconcileAttempt:()=>({status:'unknown'}),
  });
  try{
   await coordinator.create({lease,runId,chatId,userMessageId,assistantMessageId,requestDigest:requestHash,contextRef,steps:[{id:'host-request',kind,capability:kind,dependsOn:[],inputDigest:requestHash},...['verify-terminal','verify-artifacts'].map(id=>({id,kind:'local_verify',capability:'local_verify',dependsOn:['host-request'],inputDigest:digest({id,requestHash})}))]});
   const state=await coordinator.start({lease,runId,requestDigest:requestHash,signal});
   if(!inputCurrent())return;
   if(artifactPaused&&!signal?.aborted){const card=await artifactResumeHost.card(lease,artifactOriginal);if(card){emit("chat:artifact-paused",card);return;}}
   let result=state.state==='completed'?readOutput():null;
   const cards=[];if(result){for(const [index,id] of result.fileIds.entries()){const verified=await verifyArtifact(lease,id,result.artifactProofs?.[index]);if(!verified?.card||!result.artifactProofs?.[index]){result=null;break;}cards.push(verified.card);}}
   if(result&&(!scopeGuard()||selectedContextRef&&!scoped.isCurrent(contextInput)||!artifactsCurrent(lease,result)))result=null;
   if(!inputCurrent())return;
   let incomplete=null;
   if(!result){
    const stopped=state.state==='cancelled';
    incomplete=readPartial({lease,chatId,runId,userMessageId,assistantMessageId});
    const status=stopped?'Stopped.':UNKNOWN.message;
    const label=incomplete?.truncated?'Partial response, saved prefix only; the rest was not retained.':'Partial response, not confirmed complete.';
    const text=incomplete?incomplete.text+'\n\n'+label+'\n'+status:status;
    result={terminalState:stopped?'stopped':'unknown',text,fileIds:[],activity:finishActivity(interruptedActivity,stopped?'cancelled':'failed')};
   }
   if(!inputCurrent())return;
   historyStore.projectTerminal(lease,{chatId,runId,userMessageId,assistantMessageId,seq:state.seq,...result});
   if(!session.isCurrent(lease)||historyStore.isTombstoned(lease,runId,chatId))return;
   if(result.terminalState==='completed'){
    for(const card of cards)emit('chat:file',card);
    if(result.schedulePreview)emit('chat:task-preview',result.schedulePreview);
    if(result.sources)emit('chat:sources',result.sources);if(result.quote)emit('chat:quote',result.quote);if(result.artifactRecovery)emit('chat:artifact-recovery',result.artifactRecovery);
    emit('chat:done',result.text);
   }else if(result.terminalState==='stopped')emit('chat:done',null);else emit('chat:error',{...UNKNOWN,terminalText:result.text,partialText:incomplete?.text??'',partialTruncated:incomplete?.truncated===true});
  }finally{scoped.clear();}
 }
 async function resume({lease,chatId,runId,userMessageId,assistantMessageId,signal}){
  session.requireCurrent(lease);
  const current=()=>{try{return !signal?.aborted&&session.isCurrent(lease)&&!historyStore.isTombstoned(lease,runId,chatId)&&historyStore.input(lease,chatId,userMessageId,runId,assistantMessageId)?.run?.state==='running';}catch{return false;}};
  if(!current())return {state:'unavailable'};
  const row=historyStore.input(lease,chatId,userMessageId,runId,assistantMessageId),store=privateWorkflows.workflowStore,vault=privateWorkflows.bind(lease);
  const saved=store.load(lease,runId)?.value;
  const prepared=vault.get('workflow-output',runId+'-input');
  if(requirePrepared&&(!prepared||prepared.runId!==runId||prepared.chatId!==chatId||prepared.userMessageId!==userMessageId||prepared.assistantMessageId!==assistantMessageId||prepared.installationId!==lease.installationId||prepared.promptDigest!==digest(row.text)))return {state:'unavailable'};
  if(prepared){const {bindingDigest,...meta}=prepared;if(digest(meta)!==bindingDigest)return {state:'unavailable'};}
  if(!saved||saved.chatId!==chatId||saved.userMessageId!==userMessageId||saved.assistantMessageId!==assistantMessageId||saved.owner?.installationId!==lease.installationId||saved.owner?.accountId!==lease.accountId||saved.owner?.issuer!==lease.issuer||saved.requestDigest!==inputDigest(row,prepared?.bindingDigest)||saved.contextRef)return {state:'unavailable'};
  if(isPublicGraph(saved.plan)){const publicPlan=publicWorkflow&&planPublicWorkflow(row.text);if(!publicPlan)return {state:'unavailable'};return publicWorkflow({lease,chatId,runId,userMessageId,assistantMessageId,requestDigest:saved.requestDigest,plan:publicPlan,signal,guard:current,resume:true});}
  const key=runId+'-terminal',read=()=>vault.get('workflow-output',key);
  async function verifyLocalResume(step,value){
   if(!current()||!value||value.runId!==runId||value.userMessageId!==userMessageId||value.assistantMessageId!==assistantMessageId||value.installationId!==lease.installationId||value.terminalState!=='completed')return false;
   if(step.id==='verify-terminal')return typeof value.text==='string'&&(!value.schedulePreview||verifySchedulePreview(lease,value.schedulePreview)===true)&&Buffer.byteLength(JSON.stringify(value))<=64*1024;
   if(step.id!=='verify-artifacts'||!Array.isArray(value.artifactProofs)||value.artifactProofs.length!==value.fileIds.length)return false;
   for(const [index,id] of value.fileIds.entries())if(!await verifyArtifact(lease,id,value.artifactProofs[index])||!current())return false;
   return current();
  }
  async function verify(step,r){
   if(!current())return false;const value=read();
   if(isLocalVerify(step))return digest(r)===digest(localReceipt(runId,step,value))&&await verifyLocalResume(step,value);
   return !!value&&value.runId===runId&&value.userMessageId===userMessageId&&value.assistantMessageId===assistantMessageId&&value.installationId===lease.installationId&&value.terminalState==='completed'&&r.id===runId&&r.digest===digest(value)&&current();
  }
  const coordinator=createWorkflowCoordinator({store,session,isTombstoned:()=>!current(),
   authorizeStep:(step,ctx)=>(ctx.phase!=='dispatch'||isLocalVerify(step))&&current(),
   executeStep:async(step,ctx)=>{if(!isLocalVerify(step))throw unavailable();const value=read();if(!ctx.dependencyReceipts.some(r=>r.id===runId&&r.digest===digest(value))||!await verifyLocalResume(step,value))return {status:'unknown'};return {status:'validated',receipt:localReceipt(runId,step,value)};},validateReceipt:verify,
   reconcileAttempt:async(step,attempt)=>{
    if(isLocalVerify(step)){const value=read();return await verifyLocalResume(step,value)?{status:'verified_receipt',receipt:localReceipt(runId,step,value)}:{status:'unknown'};}
    // A restart never grants authority to a stale context or a compound
    // workflow. Only complete local pure-text frames + a bound receipt.
    if(saved.contextRef||!attempt?.id||!attempt.payloadDigest||!attempt.requestId||!current())return {status:'unknown'};
    const local=vault.get('workflow-output',runId+'-'+attempt.id);
    if(!local||local.version!==1||local.runId!==runId||local.attemptId!==attempt.id||local.installationId!==lease.installationId||local.idempotencyKey!==attempt.key||local.payloadDigest!==attempt.payloadDigest||local.requestId!==attempt.requestId||local.exclusive!==true)return {status:'unknown'};
    try{
     const status=await lookupStatus({signal,idempotencyKey:attempt.key,payloadDigest:attempt.payloadDigest,requestId:attempt.requestId,isCurrent:current});
     const recovered=recoverText({requestId:attempt.requestId,status,frames:recoverableFrames(local,status)});
     if(!current()||!recovered||!recovered.text.trim()||Buffer.byteLength(recovered.text)>56*1024)return {status:'unknown'};
     const value={version:1,runId,userMessageId,assistantMessageId,installationId:lease.installationId,terminalState:'completed',text:recovered.text,fileIds:[],artifactProofs:[]};
     vault.put('workflow-output',key,value);
     return {status:'verified_receipt',receipt:{kind:step.kind==='model'?'model':'verification',id:runId,digest:digest(value),bytes:Buffer.byteLength(JSON.stringify(value))}};
    }catch{return {status:'unknown'};}
   }});
  try{
   const outcome=await coordinator.resume({lease,runId,requestDigest:saved.requestDigest,signal});
   if(outcome.state!=='completed'||!current())return {state:'unavailable'};
   const value=read();if(!value||!current()||!await verifyLocalResume({id:'verify-artifacts'},value)||!artifactsCurrent(lease,value)||!current())return {state:'unavailable'};
   historyStore.projectTerminal(lease,{chatId,runId,userMessageId,assistantMessageId,seq:outcome.seq,...value});
   return session.isCurrent(lease)&&!historyStore.isTombstoned(lease,runId,chatId)?{state:'completed'}:{state:'unavailable'};
  }catch{return {state:'unavailable'};}
 }
 run.resume=resume;run.readPartial=readPartial;return Object.freeze(run);
}
module.exports={createHostWorkflow};
