'use strict';
// Voice workflow projection contains only main-authenticated durable IDs.
// The private prepared binding/lease never crosses voice:event or provider frames.
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fields=['ownerRevision','conversationId','voiceChatId','turnId','finalizedEventId','userMessageId','runId','assistantMessageId','requestId'];
function voiceIdentity(value,expected){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==fields.length||!fields.every(k=>Object.hasOwn(value,k)))return null;
 if(!Number.isSafeInteger(value.ownerRevision)||value.ownerRevision<0||!uuid.test(value.conversationId)||!uuid.test(value.runId)||!uuid.test(value.assistantMessageId)||!uuid.test(value.requestId)||
   !/^voice-[a-f0-9-]{36}$/i.test(value.voiceChatId)||!/^\d{1,12}:\d{1,12}$/.test(value.turnId)||!/^\d{1,12}$/.test(value.finalizedEventId)||!/^voice-[a-f0-9]{64}$/.test(value.userMessageId)||value.runId===value.assistantMessageId)return null;
 if(expected&&Object.keys(expected).some(k=>value[k]!==expected[k]))return null;
 return Object.freeze(Object.fromEntries(fields.map(k=>[k,value[k]])));
}
const terminalChannel=channel=>channel==='chat:done'||channel==='chat:error';
const UNCONFIRMED='The voice request ended without a verified result. Check its saved history before trying again.';
const routingHistory=history=>Array.isArray(history)?history.filter(row=>row&&['user','model'].includes(row.role)).slice(-40).map(row=>({role:row.role})):[];
module.exports={voiceIdentity,terminalChannel,UNCONFIRMED,routingHistory};
