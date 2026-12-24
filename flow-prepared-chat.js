'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {validatePayload}=require('./chat-attachments');
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const sha=b=>createHash('sha256').update(b).digest('hex');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const invalid=()=>Object.assign(Error('Prepared protected request is unavailable or changed.'),{code:'FLOW_PREPARED_REQUEST'});
function createPreparedChat({session,historyStore,privateWorkflows,prepareImage,prepareVisual,now=Date.now}){
 const pending=new Map(),MAX=8,TTL=60_000;
 const discard=id=>{const value=pending.get(id);if(value?.timer)clearTimeout(value.timer);pending.delete(id);};
 const clean=()=>{for(const[id,r]of pending)if(!session.isCurrent(r.lease)||r.expiresAt<=now())discard(id);};
 function prepare(lease,req){
  session.requireCurrent(lease);clean();
  if(!req||typeof req!=='object'||pending.size>=MAX||![req.conversationId,req.historyRunId,req.historyAssistantMessageId].every(v=>uuid.test(v??'')))throw invalid();
  const row=historyStore.input(lease,req.conversationId,req.historyUserMessageId,req.historyRunId,req.historyAssistantMessageId);
  if(!row||row.run?.state!=='running'||row.text!==req.prompt||Boolean(row.visualRepair)!==Boolean(req.visualRepair))throw invalid();
  const items=req.attachments===undefined?[]:req.attachments;
  if(!Array.isArray(items)||row.attachmentCount!==(items.length||undefined))throw invalid();
  if(items.length)validatePayload(items);
  const attachments=items.map(item=>{const bytes=Buffer.from(item.data,'base64');return {mimeType:item.mimeType,bytes:bytes.length,sha256:sha(bytes)};});
  let image=null;
  if(req.imageData){const checked=prepareImage(req.imageData);if(!checked?.base64)throw invalid();image={dataSha256:sha(String(req.imageData)),mimeType:checked.mimeType,sha256:sha(Buffer.from(checked.base64,'base64'))};}
  let repair=null;
  if(req.visualRepair){const plan=prepareVisual(req.visualRepair);if(!plan)throw invalid();repair=digest(req.visualRepair);}
  const meta={version:1,runId:req.historyRunId,chatId:req.conversationId,userMessageId:req.historyUserMessageId,assistantMessageId:req.historyAssistantMessageId,installationId:lease.installationId,promptDigest:digest(row.text),attachments,image,repair,resumeOnly:req.artifactResumeOnly===true};
  const bindingDigest=digest(meta),vault=privateWorkflows.bind(lease),key=req.historyRunId+'-input';
  if(vault.get('workflow-output',key)!==null)throw invalid();
  vault.put('workflow-output',key,{...meta,bindingDigest});
  session.requireCurrent(lease);
  const token=randomUUID(),payload={conversationId:req.conversationId,historyRunId:req.historyRunId,historyUserMessageId:req.historyUserMessageId,historyAssistantMessageId:req.historyAssistantMessageId,prompt:row.text,...(items.length&&{attachments:structuredClone(items)}),...(req.imageData&&{imageData:req.imageData}),...(req.visualRepair&&{visualRepair:structuredClone(req.visualRepair)}),...(req.artifactResumeOnly===true&&{artifactResumeOnly:true})};
  const timer=setTimeout(()=>discard(token),TTL);timer.unref?.();pending.set(token,{lease,payload,bindingDigest,expiresAt:now()+TTL,timer});
  return token;
 }
 function consume(lease,token){
  session.requireCurrent(lease);clean();const saved=pending.get(token);if(!saved||saved.lease!==lease)throw invalid();
  discard(token);
  const req=saved.payload,row=historyStore.input(lease,req.conversationId,req.historyUserMessageId,req.historyRunId,req.historyAssistantMessageId);
  const persisted=privateWorkflows.bind(lease).get('workflow-output',req.historyRunId+'-input');
  if(!row||row.run?.state!=='running'||row.text!==req.prompt||persisted?.bindingDigest!==saved.bindingDigest)throw invalid();
  const {bindingDigest,...meta}=persisted;if(digest(meta)!==bindingDigest||meta.installationId!==lease.installationId)throw invalid();
  return {request:req,bindingDigest};
 }
 return Object.freeze({prepare,consume,clear:()=>{for(const id of pending.keys())discard(id);}});
}
module.exports={createPreparedChat};
