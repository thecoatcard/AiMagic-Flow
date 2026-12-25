'use strict';
// Rewritten for AiMagic Flow: one-shot host-owned Quick Ask draft capture.
// No model, memory or connected adapter has been called when claim returns draft.
const {randomUUID}=require('node:crypto');
function createAskDraftCapture({isCurrent}){
 let active=null,revision=0;
 function clear(entry){if(active===entry){entry.phase='revoked';entry.text='';active=null;revision++;}}
 function begin(lease){
  if(active)clear(active);
  if(!lease||!isCurrent(lease))return null;
  const entry={lease,id:randomUUID(),phase:'listening',text:'',revision:++revision};
  const current=()=>active===entry&&isCurrent(lease);
  const capture=Object.freeze({id:entry.id,lease,
   offer:()=>current()&&entry.phase==='listening',
   chooseDraft:()=>{if(!current()||entry.phase!=='listening')return false;entry.phase='selected';entry.revision=++revision;return true;},
   dismissOffer:()=>{if(current()&&entry.phase==='listening'){entry.phase='ordinary_only';entry.revision=++revision;}else clear(entry);},
   readReady:()=>current()&&entry.phase==='ready'?Object.freeze({text:entry.text,revision:entry.revision}):null,
   revoke:()=>clear(entry)});
  entry.capture=capture;active=entry;return capture;
 }
 function claim(capture,text,sttLease,origin){
  const entry=active;
  if(!entry||entry.capture!==capture||entry.lease!==sttLease||!isCurrent(entry.lease))return 'denied';
  if(entry.phase==='listening'||entry.phase==='ordinary_only'){entry.phase='admitted';entry.revision=++revision;return 'ordinary';}
  if(entry.phase!=='selected')return 'denied';
  // Only the exact successful STT finalization branch can authorize a selected
  // draft. Clipboard selections, commands and unproven origins never do.
  if(origin!=='finalized_stt'){clear(entry);return 'denied';}
  if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text,'utf8')>8192||Buffer.from(text,'utf8').toString('utf8')!==text){clear(entry);return 'denied';}
  entry.text=text;entry.phase='ready';entry.revision=++revision;return 'draft';
 }
 return Object.freeze({begin,claim,revoke:()=>{if(active)clear(active);}});
}
module.exports={createAskDraftCapture};
