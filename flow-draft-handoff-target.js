(function(root,factory){'use strict';const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.FlowDraftHandoffTarget=api;})(typeof globalThis==='object'?globalThis:this,()=>{
 'use strict';
 const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
 const token=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(v);
 const positive=v=>Number.isSafeInteger(v)&&v>0;
 const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
 const modes=new Set(['continue','end-and-continue','reselect']);
 const text=v=>typeof v==='string'&&v.isWellFormed()&&new TextEncoder().encode(v).length<=8192;
 function createDraftHandoffTarget({read,reserve=read,ack,apply}){
  let pending=null,lastToken=null,lastRevision=0;
  const revoke=()=>{pending=null;};
  const ready=s=>s?.empty===true&&positive(s.ownerRevision)&&positive(s.targetRevision);
  const matches=(s,p)=>ready(s)&&s.ownerRevision===p.ownerRevision&&s.targetRevision===p.targetRevision;
  async function probe(packet){
   if(!exact(packet,['v','token','ownerRevision','mode'])||packet.v!==1||!token(packet.token)||!positive(packet.ownerRevision)||!modes.has(packet.mode)||packet.token===lastToken)return false;
   const current=reserve();if(!ready(current)||current.ownerRevision!==packet.ownerRevision||current.targetRevision<=lastRevision)return false;
   // New trusted offers replace old target readiness, never drafts.
   const p={token:packet.token,ownerRevision:current.ownerRevision,targetRevision:current.targetRevision,mode:packet.mode};
   lastToken=p.token;lastRevision=p.targetRevision;pending=p;
   try{const accepted=await ack({v:1,token:p.token,ownerRevision:p.ownerRevision,targetRevision:p.targetRevision,empty:true});if(accepted!==true&&pending===p)revoke();return accepted===true;}
   catch{if(pending===p)revoke();return false;}
  }
  function draft(packet){
   const p=pending;revoke();
   if(!p||!exact(packet,['v','draftId','ownerRevision','targetRevision','text','needsReselect'])||packet.v!==1||!token(packet.draftId)||
     packet.ownerRevision!==p.ownerRevision||packet.targetRevision!==p.targetRevision||!text(packet.text)||typeof packet.needsReselect!=='boolean'||
     (p.mode==='reselect'?(packet.needsReselect!==true||packet.text!==''):(packet.needsReselect||!packet.text.trim()))||!matches(read(),p))return false;
   // No await, persistence, model call or history operation here.
   return apply({text:packet.text,needsReselect:packet.needsReselect})===true;
  }
  return Object.freeze({probe,draft,revoke});
 }
 return {createDraftHandoffTarget};
});
