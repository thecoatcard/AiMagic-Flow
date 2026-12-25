'use strict';
const test=require('node:test'),a=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session'),{createDraftHandoffHost}=require('../flow-draft-handoff-host'),{createDraftHandoffTarget}=require('../flow-draft-handoff-target');
function fixture(){
 let owner='owner-a',busy=false,focused=true,visible=true,ready=true,sourceCurrent=true,targetEmpty=true,targetRev=0,voiceEnded=false,voiceEndCalls=0,overlap;
 const session=createOwnerSession({identity:()=>({issuer:'https://fixture.invalid',accountId:owner,installationId:'install-'+owner})}),lease=session.sync();
 const quickRef=randomUUID(),voiceRef='voice-'+randomUUID(),revision=1,sourceIdentity=[1,'quick_ask',quickRef,1,1,revision],voiceIdentity=[1,'voice_reselect',voiceRef,1,revision,'before_relay'];
 let quickProof='never_dispatched';
 const quick={readChatDraft:()=>({v:1,sourceIdentity,sourceRevision:revision,disposition:'original_no_effect',text:'Finalized human question only.',needsReselect:false,proof:quickProof}),isChatDraftCurrent:()=>sourceCurrent};
 const voice={readChatDraft:()=>({v:1,sourceIdentity:voiceIdentity,sourceRevision:revision,disposition:'blank_reselect',text:'',needsReselect:true,proof:'blank_reselect'}),isChatDraftCurrent:(_l,_i,_m,phase)=>sourceCurrent&&(phase==='source'?!voiceEnded:voiceEnded),endForChatDraft:async()=>{voiceEndCalls++;if(overlap)await overlap;voiceEnded=true;return true;}};
 const sent=[],applied=[],frame={},contents={mainFrame:frame,isDestroyed:()=>false,send:(ch,p)=>{sent.push([ch,p]);if(ch==='draft-handoff:draft')target.draft(p);}},win={webContents:contents,isDestroyed:()=>false,isVisible:()=>visible,isFocused:()=>focused},event={sender:contents,senderFrame:frame};
 const host=createDraftHandoffHost({session,getWindow:()=>win,isReady:()=>ready,showWindow:()=>{focused=true;visible=true;},quickSource:()=>quick,voiceSource:()=>voice,globalIdle:()=>!busy,voiceMayEnd:()=>!busy});
 const target=createDraftHandoffTarget({read:()=>({empty:targetEmpty,ownerRevision:session.revision(),targetRevision:targetRev}),reserve:()=>({empty:targetEmpty,ownerRevision:session.revision(),targetRevision:++targetRev}),ack:async p=>host.accept(event,p,p.ownerRevision),apply:p=>{applied.push(p);return true;}});
 const request={v:1,sourceRef:quickRef,sourceRevision:revision,mode:'continue'},voiceRequest={v:1,sourceRef:voiceRef,sourceRevision:revision,mode:'reselect'};
 const probe=()=>sent.findLast(([c])=>c==='draft-handoff:probe')?.[1],ack=()=>({v:1,token:probe().token,ownerRevision:lease.epoch,targetRevision:1,empty:true});
 return {session,lease,host,target,event,contents,request,voiceRequest,sent,applied,probe,ack,voiceEndCalls:()=>voiceEndCalls,
  setBusy:v=>busy=v,setFocus:v=>focused=v,setReady:v=>ready=v,setEmpty:v=>targetEmpty=v,setSourceCurrent:v=>sourceCurrent=v,setProof:v=>quickProof=v,switchOwner:v=>{owner=v;session.sync();},delayEnd:v=>overlap=v};
}
test('actual broker opaque draft ID and target revision interoperate, source promise only settles on target claim',async()=>{
 const f=fixture();let settled=false;const task=f.host.issueQuick(f.lease,f.request);Promise.resolve(task).then(()=>settled=true);await Promise.resolve();a.equal(settled,false);a.equal(f.applied.length,0);a.deepEqual(Object.keys(f.probe()).sort(),['mode','ownerRevision','token','v']);
 a.equal(await f.target.probe(f.probe()),true);a.equal(await task,true);a.deepEqual(f.applied,[{text:'Finalized human question only.',needsReselect:false}]);a.equal(f.host.accept(f.event,f.ack(),f.lease.epoch),false);a.equal(f.applied.length,1);
});
test('foreign frame cannot consume, but matching trusted busy/focus/revision failure retires token permanently',async()=>{
 for(const mode of ['busy','focus','revision']){
  const f=fixture(),task=f.host.issueQuick(f.lease,f.request);a.equal(f.host.accept({...f.event,senderFrame:{}},f.ack(),f.lease.epoch),false);
  if(mode==='busy')f.setBusy(true);if(mode==='focus')f.setFocus(false);
  a.equal(f.host.accept(f.event,f.ack(),mode==='revision'?f.lease.epoch+1:f.lease.epoch),false);a.equal(await task,false);f.setBusy(false);f.setFocus(true);
  a.equal(f.host.accept(f.event,f.ack(),f.lease.epoch),false);a.equal(f.applied.length,0);
 }
 const f=fixture(),task=f.host.issueQuick(f.lease,f.request);a.equal(f.host.accept({...f.event,senderFrame:{}},f.ack(),f.lease.epoch),false);a.equal(await f.target.probe(f.probe()),true);a.equal(await task,true);
});
test('owner A to B to A, source invalidation and unknown effect cannot deliver or reissue',async()=>{
 const f=fixture(),task=f.host.issueQuick(f.lease,f.request);f.switchOwner('owner-b');f.switchOwner('owner-a');a.equal(await task,false);a.equal(f.host.accept(f.event,f.ack(),f.lease.epoch),false);a.equal(f.applied.length,0);
 const g=fixture(),attempt=g.host.issueQuick(g.lease,g.request);g.setSourceCurrent(false);a.equal(g.host.accept(g.event,g.ack(),g.lease.epoch),false);a.equal(await attempt,false);a.equal(g.applied.length,0);
 const h=fixture();h.setProof('unknown');a.equal(await h.host.issueQuick(h.lease,h.request),false);a.equal(h.sent.length,0);
});
test('Voice blank only after one intentional current transition, duplicate or owner loss denied',async()=>{
 const f=fixture();let release;f.delayEnd(new Promise(r=>release=r));const first=f.host.issueVoice(f.event,f.voiceRequest,f.lease.epoch);a.equal(await f.host.issueVoice(f.event,f.voiceRequest,f.lease.epoch),false);a.equal(f.voiceEndCalls(),1);release();a.equal(await first,true);a.equal(await f.target.probe(f.probe()),true);a.deepEqual(f.applied,[{text:'',needsReselect:true}]);
 const g=fixture();let done;g.delayEnd(new Promise(r=>done=r));const stale=g.host.issueVoice(g.event,g.voiceRequest,g.lease.epoch);g.switchOwner('owner-b');done();a.equal(await stale,false);a.equal(g.sent.length,0);
});
