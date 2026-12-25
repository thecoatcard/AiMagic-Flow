'use strict';
const {randomUUID}=require('node:crypto');
const {workflowSpeechText,safeOrdinaryText,READY}=require('./flow-workflow-speech');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const ID=/^[A-Za-z0-9_-]{1,120}$/;
const TURN=/^\d{1,12}:\d{1,12}$/;

// All objects and leases remain main-process only. Only the immutable
// identity is published to the renderer by the Live service.
function createVoiceHostBinding({session,historyStore,preparedChat,canPrepare=()=>true}){
 const records=new WeakMap();
 function loadHistory(lease,conversationId){
  try{
   session.requireCurrent(lease);
   if(conversationId===undefined||conversationId===null)return [];
   if(!UUID.test(conversationId)||!historyStore.page(lease,conversationId,{limit:1}))return null;
   const rows=historyStore.select({ownerLease:lease,conversationId,limit:21});
   session.requireCurrent(lease);
   // Native classification needs the existence of earlier turns only.
   // Protected text never enters this routing/speech or native relay context.
   return rows.map(({role})=>({role}));
  }catch{return null;}
 }
 function prepare({lease,conversationId,voiceChatId,turnId,finalizedEventId,text,historyReceipt}={}){
  try{
   session.requireCurrent(lease);
   if(!UUID.test(conversationId??'')||!ID.test(voiceChatId??'')||!ID.test(finalizedEventId??'')||!TURN.test(turnId??'')||
      typeof text!=='string'||!text.trim()||text.length>12000||canPrepare({lease,conversationId})!==true)return null;
   const input=historyStore.voiceInput(lease,{chatId:conversationId,voiceChatId,eventId:finalizedEventId,turnId});
   if(!input||input.row.run||historyReceipt?.id!==conversationId||historyReceipt.revision!==input.revision||
      historyReceipt.row?.id!==input.row.id||historyReceipt.row.text!==text||input.row.text!==text||
      historyReceipt.row.voiceTurn!==input.row.voiceTurn||historyReceipt.row.voiceCommit!==input.row.voiceCommit)return null;
   const previous=historyStore.select({ownerLease:lease,conversationId,limit:2});
   if(previous.at(-1)?.messageId!==input.row.id)return null;
   const ordinarySpeechSafe=previous.length===1&&safeOrdinaryText(text);
   const runId=randomUUID(),assistantMessageId=randomUUID(),requestId=randomUUID();
   const row=historyStore.bindVoiceRun(lease,{chatId:conversationId,voiceChatId,eventId:finalizedEventId,turnId,runId,assistantMessageId});
   if(row.id!==input.row.id||row.text!==text||row.run.id!==runId||row.run.assistantMessageId!==assistantMessageId)return null;
   const token=preparedChat.prepare(lease,{prompt:row.text,conversationId,historyRunId:runId,historyUserMessageId:row.id,historyAssistantMessageId:assistantMessageId});
   const bound=preparedChat.consume(lease,token);
   session.requireCurrent(lease);
   const identity=Object.freeze({ownerRevision:lease.epoch,conversationId,voiceChatId,turnId,finalizedEventId,userMessageId:row.id,runId,assistantMessageId,requestId});
   const binding=Object.freeze({request:Object.freeze(bound.request),bindingDigest:bound.bindingDigest,lease});
   const prepared=Object.freeze({identity,binding,ordinarySpeechSafe});
   records.set(prepared,{binding,consumed:false});return prepared;
  }catch{return null;}// No start event, provider dispatch or automatic retry.
 }
 function current(prepared,lease=prepared?.binding?.lease){
  const saved=prepared&&records.get(prepared);
  return !!saved&&saved.binding.lease===lease&&session.isCurrent(lease)&&lease.epoch===prepared.identity.ownerRevision;
 }
 function take(prepared){
  if(!current(prepared))return null;const saved=records.get(prepared),i=prepared.identity;
  if(saved.consumed)return null;
  try{
   const row=historyStore.input(saved.binding.lease,i.conversationId,i.userMessageId,i.runId,i.assistantMessageId);
   if(!row||row.run?.state!=='running'||row.voiceTurn!==i.voiceChatId+':'+i.turnId||row.voiceCommit!==i.voiceChatId+':input:'+i.finalizedEventId||row.text!==saved.binding.request.prompt)return null;
   saved.consumed=true;return saved.binding;
  }catch{return null;}
 }
 function terminal(prepared,lease){
  if(!current(prepared,lease)||!records.get(prepared).consumed)return null;
  try{
   const i=prepared.identity;
   return historyStore.terminal(lease,{chatId:i.conversationId,runId:i.runId,userMessageId:i.userMessageId,assistantMessageId:i.assistantMessageId});
  }catch{return null;}
 }
 function verifyTerminal(prepared,channel,value,lease){
  const row=terminal(prepared,lease);if(!row)return false;
  if(channel==='chat:done')return value===null?row.state==='stopped':typeof value==='string'&&row.state==='completed'&&row.text===value;
  if(channel==='chat:error')return ['unknown','failed','interrupted','stopped'].includes(row.state)&&typeof value==='object'&&row.text===(value.terminalText??value.message);
  return false;
 }
 function speechText(prepared,provenance,signal){
  const lease=prepared?.binding?.lease,row=terminal(prepared,lease);
  if(signal?.aborted||row?.state!=='completed')return null;
  const ordinary=prepared.ordinarySpeechSafe&&provenance?.ordinary===true&&!row.fileIds?.length&&!row.sources?.length&&!row.quote&&!row.artifactRecovery&&!row.schedulePreview&&!row.activity?.steps?.length;
  return ordinary?workflowSpeechText(row.text,{ordinary:true,prompt:prepared.binding.request.prompt}):READY;
 }
 return Object.freeze({loadHistory,prepare,take,current,terminal,verifyTerminal,speechText});
}
module.exports={createVoiceHostBinding};
