'use strict';
const c=require('./flow-sync-core');
const {bad}=c;const need=v=>{if(!v)throw bad();};
const clone=v=>structuredClone(v);
const same=c.same;
const MAX_RECORDS=5000,MAX_PUTS=5000,MAX_DELETES=5000,MAX_CONTROLS=256,MAX_OPERATIONS=MAX_PUTS+MAX_DELETES+MAX_CONTROLS;
function genesis({genesis:g,signature,device,key=null}){
 g=c.canonical(g);need(c.validDevice(device)&&c.verify('genesis',g,signature,g[2]?.[2]));const head=c.genesisHead(g),initial=same(device.member,g[2]);
 need(initial?Buffer.isBuffer(key)&&key.length===32:key===null);
 return {version:1,scope:g[1],genesis:g,genesisSignature:signature,headSeq:0,headDigest:head,epochs:[1,1,1],members:[g[2]],keys:initial?{'1':c.b64(key)}:{},enabled:true,joined:initial,records:{},nonces:{},operations:{},putCount:0,deleteCount:0,controlCount:0};
}
function memberFor(state,id,install){return state.members.find(m=>m[0]===id&&m[1]===install)||null;}
function exactReceipt(state,event,seq,head,kind,revision){const r=event[4],e=event[3],op=e[0][7],digest=c.recordDigest(e);return same(r,[1,state.scope,op,c.digest('request-body',e),seq,head,revision,digest,kind]);}
function checkParent(state,h,seqIndex,digestIndex){need(same(h[1],state.scope)&&same(h.slice(4,7),state.epochs)&&h[seqIndex]===state.headSeq&&h[digestIndex]===state.headDigest);}
function applyNote(state,event,device){const e=event[3],h=e[0],kind=event[2];need(c.envelope(e)&&h[9]===kind);checkParent(state,h,12,13);const m=memberFor(state,h[3],h[2]);need(m&&state.joined&&state.enabled);const nonce=String(state.epochs[2])+':'+e[1];need(!Object.hasOwn(state.nonces,nonce)&&Object.keys(state.nonces).length<MAX_PUTS+MAX_DELETES&&(kind==="put"?state.putCount<MAX_PUTS:state.deleteCount<MAX_DELETES));const old=state.records[h[8]],rev=old?.revision??0;need(!old?.deleted&&h[10]===rev&&h[11]===(old?.digest??null));need(!old?kind==='put'&&Object.keys(state.records).length<MAX_RECORDS:true);
 const key=c.decode(state.keys[String(state.epochs[2])],32);let plain;try{plain=c.openNote({envelope:e,key,member:m,scope:state.scope,epochs:state.epochs});}finally{key.fill(0);}const digest=c.recordDigest(e);
 need(exactReceipt(state,event,event[0],event[1],kind,rev+1));state.nonces[nonce]=true;if(kind==="put")state.putCount++;else state.deleteCount++;state.records[h[8]]={revision:rev+1,digest,deleted:kind==='delete',...(kind==='put'&&{text:plain[1],createdAt:plain[2]})};
}
function wrapsFor(cn,members){const w=cn[17],ids=members.map(m=>m[0]);return w.length===ids.length&&w.every((x,i)=>x[5]===ids[i]&&x[6]===c.fingerprint(members[i])&&same(x[1],cn[1])&&same(x.slice(2,5),cn.slice(11,14)));}
function applyControl(state,event,device){const ce=event[3],cn=ce[0],kind=event[2];need(c.controlEnvelope(ce)&&cn[8]===kind&&state.controlCount<MAX_CONTROLS);checkParent(state,cn,9,10);const actor=memberFor(state,cn[3],cn[2]);need(actor&&state.enabled&&c.verifyControl(ce,actor));const old=state.members,target=cn[14],candidate=cn[16],prev=state.epochs,next=cn.slice(11,14),targetOld=old.find(m=>m[0]===target),targetNew=candidate.find(m=>m[0]===target);let expect=[];
 if(kind==='enroll'){
   need(!Object.keys(state.records).length&&prev[2]===1&&!targetOld&&targetNew&&c.uuid(cn[15])&&c.hex(cn[18])&&same(next,[prev[0],prev[1]+1,prev[2]]));expect=[...old,targetNew].sort((a,b)=>a[0]<b[0]?-1:1);need(same(candidate,expect)&&wrapsFor(cn,[targetNew]));
 }else if(kind==='revoke'){
   need(targetOld&&!targetNew&&target!==actor[0]&&cn[15]===null&&cn[18]===null&&same(next,[prev[0],prev[1]+1,prev[2]+1]));expect=old.filter(m=>m[0]!==target);need(same(candidate,expect)&&wrapsFor(cn,expect));
 }else if(kind==='withdraw'){
   need(target===actor[0]&&cn[15]===null&&cn[18]===null&&same(next,[prev[0]+1,prev[1],prev[2]])&&same(candidate,old)&&cn[17].length===0);state.enabled=false;
 }else throw bad();
 need(exactReceipt(state,event,event[0],event[1],kind,0));
 const newOwn=candidate.find(m=>same(m,device.member));const ownWrap=cn[17].find(w=>w[5]===device.member[0]);
 if(ownWrap){need(newOwn);const key=c.unwrapSecret({wrap:ownWrap,device,scope:state.scope,epochs:next});try{const prior=state.keys[String(next[2])];need(prior===undefined||prior===c.b64(key));state.keys[String(next[2])]=c.b64(key);}finally{key.fill(0);}}
 if(kind==='revoke'&&!newOwn){state.enabled=false;state.joined=false;state.keys={};}
 if(kind==='withdraw'){state.keys={};state.joined=false;}
 if(newOwn&&kind!=='withdraw'){need(state.keys[String(next[2])]);state.joined=true;}
 state.members=clone(candidate);state.epochs=next;state.controlCount++;
}
function applyPage(state,page,device){need(c.validDevice(device)&&state?.version===1&&c.scope(state.scope));const p=c.canonical(page);need(c.array(p,8)&&p[0]===1&&same(p[1],state.scope)&&p[2]===state.headSeq&&p[3]===state.headDigest&&Array.isArray(p[4])&&p[4].length<=16&&typeof p[7]==='boolean'&&Buffer.byteLength(JSON.stringify(p))<=256*1024);
 const draft=clone(state);need(draft.operations&&draft.nonces&&c.seq(draft.putCount)&&c.seq(draft.deleteCount)&&c.seq(draft.controlCount)&&draft.putCount<=MAX_PUTS&&draft.deleteCount<=MAX_DELETES&&draft.controlCount<=MAX_CONTROLS&&draft.putCount+draft.deleteCount+draft.controlCount===draft.headSeq&&Object.keys(draft.nonces).length===draft.putCount+draft.deleteCount&&Object.keys(draft.operations).length===draft.headSeq);for(const event of p[4]){need(c.array(event,5)&&event[0]===draft.headSeq+1&&c.hex(event[1])&&event[1]===c.nextHead(draft.headDigest,event[0],event[3]));const opId=event[3][0][7];need(c.uuid(opId)&&!Object.hasOwn(draft.operations,opId)&&Object.keys(draft.operations).length<MAX_OPERATIONS);if(['put','delete'].includes(event[2]))applyNote(draft,event,device);else applyControl(draft,event,device);draft.operations[opId]=true;draft.headSeq=event[0];draft.headDigest=event[1];}
 need(p[5]===draft.headSeq&&p[6]===draft.headDigest&&(!p[7]||p[4].length>0));return draft;
}
module.exports={genesis,applyPage,memberFor};
