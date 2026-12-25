'use strict';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const USER=/^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|voice-[a-f0-9]{64})$/i;
const CHANNELS=new Set(['chat:chunk','chat:activity','chat:tool-activity','chat:metrics','chat:file','chat:artifact-recovery','chat:artifact-paused','chat:sources','chat:quote','chat:task-preview','chat:done','chat:error','approval:event']);
const terminal=ch=>ch==='chat:done'||ch==='chat:error'||ch==='chat:artifact-paused';
const fields=['ownerRevision','chatId','runId','requestId','assistantMessageId','userMessageId'];
function createRunRegistry({session,max=1,now=Date.now}){
 if(![1,2].includes(max))throw Error('Invalid run limit');
 const byRequest=new Map();
 const known=e=>!!e&&byRequest.get(e.identity?.requestId)===e;
 const current=e=>known(e)&&session.isCurrent(e.lease);
 const same=(a,b)=>!!a&&!!b&&fields.every(k=>a[k]===b[k]);
 function reserve({lease,chatId,runId,requestId,assistantMessageId,userMessageId,controller,source='chat',admissionClass='exclusive',settleOnly=false}={}){
  if(!session.isCurrent(lease)||!Number.isSafeInteger(lease.epoch)||![chatId,runId,requestId,assistantMessageId].every(x=>typeof x==='string'&&UUID.test(x))||typeof userMessageId!=='string'||!USER.test(userMessageId)||new Set([chatId,runId,requestId,assistantMessageId,userMessageId]).size!==5||!controller?.signal||controller.signal.aborted&&!(settleOnly===true&&source==='voice')||typeof controller.abort!=='function'||!['chat','voice','repair'].includes(source)||!['pure_text','exclusive'].includes(admissionClass))return null;
  const existing=[...byRequest.values()];
  if(byRequest.has(requestId)||existing.length>=max||existing.some(e=>e.lease!==lease||e.identity.chatId===chatId||e.identity.runId===runId)||existing.length&&(admissionClass!=='pure_text'||source!=='chat'||existing.some(e=>e.admissionClass!=='pure_text'||e.source!=='chat')))return null;
  const identity=Object.freeze({ownerRevision:lease.epoch,chatId,runId,requestId,assistantMessageId,userMessageId});
  const entry={identity,lease,controller,source,admissionClass,startedAt:now(),seq:0,terminal:false,cancelling:controller.signal.aborted,potentialWrite:false};
  byRequest.set(requestId,entry);return entry;
 }
 function match(identity,lease){const e=byRequest.get(identity?.requestId);return current(e)&&e.lease===lease&&same(identity,e.identity)?e:null;}
 function cancel(identity,lease){const e=match(identity,lease);if(!e||e.terminal)return false;e.cancelling=true;e.controller.abort();return true;}
 function packet(e,channel,value){if(!current(e)||e.terminal||!CHANNELS.has(channel)||e.cancelling&&!terminal(channel))return null;
  const packet=Object.freeze({...e.identity,seq:++e.seq,channel,value});if(terminal(channel))e.terminal=true;return packet;
 }
 function release(e){if(!known(e))return false;byRequest.delete(e.identity.requestId);return true;}
 function abortAll(){for(const e of byRequest.values()){e.cancelling=true;e.controller.abort();}}
 return Object.freeze({reserve,match,cancel,packet,release,abortAll,get:requestId=>byRequest.get(requestId)||null,isCurrent:current,entries:()=>[...byRequest.values()]});
}
module.exports={createRunRegistry};
