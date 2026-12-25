'use strict';
// Main-only native destination fence around the one-use RAM broker. It never
// queues a draft to a not-ready renderer, or sends text to a source window.
function createDraftHandoffHost({session,getWindow,isReady,showWindow,quickSource,voiceSource,globalIdle,voiceMayEnd,createBroker=require('./flow-chat-draft-handoff').createDraftHandoffBroker}){
 let navigation=1,target=null,pendingResult=null,voiceTransition=false;
 function settle(ok){const pending=pendingResult;pendingResult=null;if(pending){clearTimeout(pending.timer);pending.lease.signal.removeEventListener('abort',pending.abort);pending.resolve(ok===true);}}
 const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
 const sourceFor=mode=>mode==='continue'?quickSource():['reselect','end-and-continue'].includes(mode)?voiceSource():null;
 const capture=()=>{
  const window=getWindow();if(!isReady()||!window||window.isDestroyed()||window.webContents.isDestroyed?.())return null;
  const frame=window.webContents.mainFrame;return frame?{window,contents:window.webContents,frame,navigation}:null;
 };
 const current=(binding,focused=true)=>{
  const next=capture();return !!binding&&!!next&&next.window===binding.window&&next.contents===binding.contents&&next.frame===binding.frame&&next.navigation===binding.navigation&&(!focused||binding.window.isVisible()&&binding.window.isFocused());
 };
 const owns=(event,binding)=>current(binding)&&event?.sender===binding.contents&&event?.senderFrame===binding.frame;
 const idle=lease=>session.isCurrent(lease)&&globalIdle()===true;
 const broker=createBroker({
  session,
  readSource:(lease,request)=>sourceFor(request.mode)?.readChatDraft?.(lease,request)??null,
  isSourceCurrent:(lease,identity,mode,phase)=>sourceFor(mode)?.isChatDraftCurrent?.(lease,identity,mode,mode==='continue'&&phase==='issue'?'source':'target')===true,
  canTransfer:(lease,{phase})=>{
   if(!idle(lease))return false;
   if(phase==='issue'){const native=capture();target=native?{...native,lease}:null;return !!target;}
   return phase==='consume'&&current(target);
  },
  sendProbe:packet=>{
   if(!target||!current(target,false))return false;
   showWindow();if(!current(target)||!idle(target.lease)||packet.ownerRevision!==target.lease.epoch)return false;
   target.contents.send('draft-handoff:probe',packet);return true;
  },
  sendDraft:packet=>{
   const dest=target;target=null;
   if(!current(dest)||!idle(dest.lease)||dest.lease.epoch!==packet.ownerRevision)return false;
   dest.contents.send('draft-handoff:draft',packet);return true;
  },
 });
 function revoke(reason){target=null;navigation++;broker.revoke(reason);settle(false);}
 function issueQuick(lease,request){
  if(pendingResult||voiceTransition||!idle(lease)||!exact(request,['v','sourceRef','sourceRevision','mode'])||request.v!==1||request.mode!=='continue')return false;
  // Keep the trusted source capture alive through the asynchronous target
  // readiness handshake. A boolean issue ACK alone is not delivery proof.
  return new Promise(resolve=>{
   const timer=setTimeout(()=>revoke('target-timeout'),30000);timer.unref?.();const abort=()=>revoke('owner-change');pendingResult={resolve,timer,lease,abort};lease.signal.addEventListener('abort',abort,{once:true});
   try{if(broker.issue(lease,{sourceRef:request.sourceRef,sourceRevision:request.sourceRevision,mode:request.mode})!==true)revoke('issue-denied');}catch{revoke('issue-failed');}
  });
 }
 async function issueVoice(event,request,revision){
  const origin=capture(),lease=session.capture();
  if(pendingResult||voiceTransition||!owns(event,origin)||!session.isCurrent(lease)||revision!==lease.epoch||!exact(request,['v','sourceRef','sourceRevision','mode'])||request.v!==1||request.mode!=='reselect'||voiceMayEnd()!==true)return false;
  const service=voiceSource(),source=service?.readChatDraft?.(lease,request);
  if(!source||source.disposition!=='blank_reselect'||source.needsReselect!==true||source.text!==''||service.isChatDraftCurrent(lease,source.sourceIdentity,request.mode,'source')!==true)return false;
  voiceTransition=true;
  try{
   if(await service.endForChatDraft(lease,source.sourceIdentity)!==true||!owns(event,origin)||!idle(lease)||voiceSource()!==service)return false;
   return broker.issue(lease,{sourceRef:request.sourceRef,sourceRevision:request.sourceRevision,mode:request.mode})===true;
  }catch{return false;}finally{voiceTransition=false;}
 }
 function accept(event,packet,revision){
  const lease=session.capture();
  if(!target||!current(target,false)||event?.sender!==target.contents||event?.senderFrame!==target.frame)return false;
  if(!current(target)||!idle(lease)||revision!==lease.epoch||packet?.ownerRevision!==revision){revoke('target-changed');return false;}
  let ok=false;try{ok=broker.acceptTarget(lease,packet)===true;return ok;}finally{target=null;settle(ok);}
 }
 return Object.freeze({issueQuick,issueVoice,accept,revoke});
}
module.exports={createDraftHandoffHost};
