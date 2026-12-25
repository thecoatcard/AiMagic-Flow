'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createLiveVoice}=require('../flow-live-voice');
function fixture(){
 let hooks,current=true,closed=0,stopped=0,release,wait=false,attachment;
 const events=[];
 const session={fileAttachment:true,close(){closed++;},sendAudio(){},sendAudioEnd(){},ping(){},sendAttachment(id,item){attachment={id,item};}};
 const voice=createLiveVoice({runWorkflow:async()=>{throw Error('must not dispatch');},isOwnerScopeCurrent:()=>current,
  connect:async h=>{hooks=h;return session;}, audio:{start:async()=>({ok:true}),stop:async()=>{stopped++;if(wait)await new Promise(r=>release=r);},play(){},flush(){},setMuted(){}},
  delegate:{begin(){},endAll(){},cancelActive(){},pendingCount:()=>0,awaitingReview:()=>0},emit:e=>events.push(e)});
 return {voice,events,get hooks(){return hooks;},get stopped(){return stopped;},get closed(){return closed;},invalidate(){current=false;},delay(){wait=true;},release(){release?.();},get attachment(){return attachment;}};
}
test('voice reselect is blank, explicit settled End, and one current source only',async()=>{
 const h=fixture();assert.equal((await h.voice.start()).ok,true);
 const source=h.voice.snapshot().draftHandoff;assert.ok(source);
 const candidate=h.voice.readChatDraft(source);
 assert.deepEqual(candidate,{v:1,sourceIdentity:[1,'voice_reselect',source.sourceRef,1,source.sourceRevision,'before_relay'],sourceRevision:source.sourceRevision,disposition:'blank_reselect',text:'',needsReselect:true,proof:'blank_reselect'});
 assert.equal(h.voice.isChatDraftCurrent(candidate.sourceIdentity,'source'),true);
 assert.equal(h.voice.isChatDraftCurrent(candidate.sourceIdentity,'target'),false);
 assert.equal(h.stopped,0);
 assert.equal(await h.voice.endForChatDraft(candidate.sourceIdentity),true);
 assert.equal(h.closed,1);assert.equal(h.stopped,1);
 assert.equal(h.voice.isChatDraftCurrent(candidate.sourceIdentity,'target'),true);
 assert.equal(await h.voice.endForChatDraft(candidate.sourceIdentity),false);
 await h.voice.end('user');assert.equal(h.voice.isChatDraftCurrent(candidate.sourceIdentity,'target'),false);
});
test('new utterance, owner invalidation, and pending audio release deny stale handoff',async()=>{
 const h=fixture();await h.voice.start();
 const candidate=h.voice.readChatDraft(h.voice.snapshot().draftHandoff);
 h.hooks.onTranscript({role:'input',text:'interim',final:false,finished:false});
 assert.equal(h.voice.readChatDraft({sourceRef:candidate.sourceIdentity[2],sourceRevision:candidate.sourceRevision}),null);
 assert.equal(await h.voice.endForChatDraft(candidate.sourceIdentity),false);
 await h.voice.end('user');
 const i=fixture();await i.voice.start();
 const original=i.voice.readChatDraft(i.voice.snapshot().draftHandoff);
 i.delay();const task=i.voice.endForChatDraft(original.sourceIdentity);
 await new Promise(r=>setImmediate(r));i.invalidate();i.release();
 assert.equal(await task,false);
 assert.equal(i.voice.isChatDraftCurrent(original.sourceIdentity,'target'),false);
});

test('confirmed private file discussion reselect contains no bytes; pending/unconfirmed relay cannot hand off',async()=>{
 const h=fixture();await h.voice.start();
 const before=h.voice.snapshot().draftHandoff;
 const pending=h.voice.attachFile({chatId:before.sourceRef,item:{mime:'text/plain',data:Buffer.from('private synthetic content').toString('base64')}});
 assert.equal(h.voice.snapshot().draftHandoff,null);
 assert.equal(h.voice.readChatDraft(before),null);
 h.hooks.onAttachmentResult({id:h.attachment.id,status:'sent'});
 assert.equal((await pending).ok,true);
 const after=h.voice.snapshot().draftHandoff;assert.equal(after.stage,'settled_file_discussion');
 const candidate=h.voice.readChatDraft(after);
 assert.equal(candidate.text,'');assert.equal(candidate.needsReselect,true);assert.doesNotMatch(JSON.stringify(candidate),/private synthetic|data|mime/);
 assert.equal(await h.voice.endForChatDraft(candidate.sourceIdentity),true);
 assert.deepEqual(h.voice.readChatDraft(after),candidate);
 await h.voice.end();
 const i=fixture();await i.voice.start();const offer=i.voice.snapshot().draftHandoff;
 const uncertain=i.voice.attachFile({chatId:offer.sourceRef,item:{mime:'text/plain',data:Buffer.from('fixture').toString('base64')}});
 i.hooks.onAttachmentResult({id:i.attachment.id,status:'busy'});assert.equal((await uncertain).ok,false);
 assert.equal(i.voice.snapshot().draftHandoff,null);await i.voice.end();
});
