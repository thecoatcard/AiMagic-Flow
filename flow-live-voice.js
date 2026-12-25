'use strict';

// Live Voice orchestrator (plan phase 3), main process. Pure and injectable: no Electron, no network, no logging.
// It joins three things: the microphone and speaker (engine), the gateway `flow_voice` session, and the delegate that
// sends spoken app requests through the same approval path as text chat. Rules it keeps:
//  - the microphone is released on end, sign-out, window close, gate off and failure
//  - an unapproved request never survives the call, and a dropped connection closes open reviews
//  - a call id runs once. A late outcome is never replayed as a tool result on a new session
//  - only confirmed outcomes are described as done

const { lateNote } = require('./flow-voice-delegate');
const { progressPhrase } = require('./flow-progress-policy');
const {voiceIdentity,terminalChannel,UNCONFIRMED,routingHistory}=require('./flow-voice-contract');
const {classifyRuntimeError}=require('./chat-error-policy');

const STATES = Object.freeze(['idle', 'connecting', 'listening', 'speaking', 'waiting_approval', 'reconnecting']);
const TERMINAL_CODES = new Set(['FORBIDDEN','SESSION_REVOKED','SESSION_LIMIT','TOKEN_EXPIRED','RATE_LIMITED','QUOTA_EXCEEDED','IDLE_TIMEOUT','INVALID_FRAME','FRAME_TOO_LARGE','SLOW_CONSUMER','OUTCOME_UNKNOWN']);
const TERMINAL_SOCKET_CODES = {4400:'INVALID_FRAME',4401:'TOKEN_EXPIRED',4403:'FORBIDDEN',4408:'IDLE_TIMEOUT',4409:'SESSION_LIMIT',4410:'SESSION_REVOKED',4429:'RATE_LIMITED',4508:'SLOW_CONSUMER',1009:'FRAME_TOO_LARGE'};
const RETRY_DELAYS_MS = Object.freeze([500, 1500, 3000]);
const KEEPALIVE_MS = 15_000;

const MSG = Object.freeze({
  off: 'Live Voice is turned off. Turn it on in Settings, Live Voice.',
  signedOut: 'Sign in to AiMagic first.',
  busy: 'Live Voice is already running.',
  start: 'Could not start Live Voice. Try again.',
  lost: 'Connection lost. Live Voice ended.',
  limit: 'Live Voice reached its session limit. Start it again.',
  denied: 'Live Voice is not available for this account yet.',
  quota: 'AiMagic usage limit reached. Try again later.',
});

function friendlyError(err) {
  const status = Number(err?.status) || 0;
  const code = String(err?.code || '');
  const failure=classifyRuntimeError(err,{potentialWrite:true});
  if (failure.code==='AUTH'&&(status===401||['UNAUTHORIZED','TOKEN_EXPIRED'].includes(code))) return 'Session expired. Sign in to AiMagic again.';
  if (failure.code==='AUTH'&&(status===403||['FORBIDDEN','CAPABILITY_DENIED'].includes(code))) return MSG.denied;
  if (code === 'SESSION_LIMIT') return MSG.limit;
  if (code === 'RATE_LIMITED') return 'Live Voice requests are arriving too quickly. Wait before starting again.';
  if (status === 429 && err?.liveLimitReason === 'concurrent') return 'Another session is using the available Live Voice capacity. Wait for it to finish before starting again.';
  if (status === 429 && (err?.liveLimitReason === 'recovering' || err?.staleSlot === true)) return 'A previous Live Voice session is still closing. Wait a moment and try again.';
  if (err?.liveLimitReason === 'quota' || (!status && code === 'QUOTA_EXCEEDED')) return MSG.quota;
  if (status === 429 || code === 'QUOTA_EXCEEDED') return 'Live Voice reached a usage limit. The service did not specify which limit. Try again later.';
  if (status === 503 && code === 'SERVICE_STARTING') return 'AiMagic is still starting. Try Live Voice again shortly.';
  if (status === 503) return 'Live Voice is temporarily unavailable. Try again shortly.';
  if (failure.code==='TIMEOUT' || err instanceof TypeError) return 'Live Voice connection could not be confirmed. Wait a moment before trying again.';
  if(['OUTCOME_UNKNOWN','REQUEST_PENDING','RESULT_NOT_REPLAYABLE','PROVIDER_INTERRUPTED','REQUEST_CANCELLED','CANCELLED'].includes(code))return failure.message;
  return MSG.start;
}

function createLiveVoice({
  connect,
  audio,
  delegate,
  generateDocument,
  runWorkflow,
  prepareWorkflow,
  isPreparedCurrent=()=>false,
  verifyWorkflowTerminal=()=>false,
  isOwnerScopeCurrent=()=>true,
  shouldUseWorkflow = () => true,
  speakWorkflow = async () => null,
  workflowReviewCount = () => 0,
  onDraftRevoked = () => {},
  isGateOn = () => true,
  isSignedIn = () => true,
  emit = () => {},
  newChatId = () => `voice-${require('node:crypto').randomUUID()}`,
  refreshToken = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  setInterval: setTick = setInterval,
  clearInterval: clearTick = clearInterval,
  retryDelaysMs = RETRY_DELAYS_MS,
  keepAliveMs = KEEPALIVE_MS,
  synthesizeProgress = async () => null,
  now = Date.now,
  setTimeout: setProgressTimer = setTimeout,
  clearTimeout: clearProgressTimer = clearTimeout,
  progressDelayMs = 2800,
  progressIntervalMs = 8000,
  progressRepeatMs = 24_000,
  publicProofWaitMs = 4000,
  manualPublicReview = false,
  publicReviewMs = 20_000,
} = {}) {
  let cur = null;
  let closing = null, closingDuringStartup = false;
  let lastEmitted = '';
  const owned = new Set();
  let draftRevision=0, draftTransfer=null;
  function revokeDraftTransfer(){if(draftTransfer){draftTransfer=null;onDraftRevoked();}}
  const sameIdentity=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>v===b[i]);
  // No retained dialogue or file metadata. A blank reselect is available only
  // from a settled, effect-free call with no previously dispatched workflow.
  function draftOffer(run){
    const stage=run.fileDiscussion?'settled_file_discussion':'before_relay';
    const eligible=sharedMode&&ownerCurrent()&&cur===run&&!run.ended&&run.session?.fileAttachment===true&&
      !run.sharedUsed&&!run.handoffBlocked&&!run.reconnecting&&!busy(run)&&computeState(run)==='listening'&&
      !run.attachmentPending&&!run.caption.input&&!run.caption.output&&!run.completedOutput.length&&
      !run.inflightCalls.size&&!run.publicProofWaits.size&&!run.turnCompletePending&&!run.oldTurnBoundaryPending&&!run.workflowSpeech;
    const key=eligible?JSON.stringify([run.chatId,run.seq,run.userRequestEpoch,stage]):null;
    if(run.draftKey!==key){run.draftKey=key;run.draftRevision=++draftRevision;}
    return eligible?Object.freeze({sourceRef:run.chatId,sourceRevision:run.draftRevision,stage}):null;
  }
  function readChatDraft(request){
    if(draftTransfer?.settled&&!cur&&!closing&&isSignedIn()&&isOwnerScopeCurrent()&&request?.sourceRef===draftTransfer.identity[2]&&request?.sourceRevision===draftTransfer.identity[4]){
      return Object.freeze({v:1,sourceIdentity:draftTransfer.identity,sourceRevision:draftTransfer.identity[4],disposition:'blank_reselect',text:'',needsReselect:true,proof:'blank_reselect'});
    }
    const run=cur,offer=run&&draftOffer(run);
    if(!offer||request?.sourceRef!==offer.sourceRef||request?.sourceRevision!==offer.sourceRevision)return null;
    return Object.freeze({v:1,sourceIdentity:Object.freeze([1,'voice_reselect',run.chatId,run.seq,offer.sourceRevision,offer.stage]),sourceRevision:offer.sourceRevision,disposition:'blank_reselect',text:'',needsReselect:true,proof:'blank_reselect'});
  }
  function isChatDraftCurrent(identity,phase){
    if(phase==='target')return !!draftTransfer?.settled&&!cur&&!closing&&isSignedIn()&&isOwnerScopeCurrent()&&sameIdentity(draftTransfer.identity,identity);
    if(!cur)return false;
    const candidate=readChatDraft({sourceRef:identity?.[2],sourceRevision:identity?.[4]});
    return !!candidate&&sameIdentity(candidate.sourceIdentity,identity);
  }
  async function endForChatDraft(identity){
    if(!isChatDraftCurrent(identity,'source'))return false;
    const run=cur,transfer={identity:Object.freeze([...identity]),settled:false};draftTransfer=transfer;
    await finish(run);
    if(draftTransfer!==transfer||cur||closing||!isSignedIn()||!isOwnerScopeCurrent()){if(draftTransfer===transfer)draftTransfer=null;return false;}
    transfer.settled=true;return true;
  }

  const say = (event) => { try { return emit(event); } catch { return null; } };
  const conversationIdPattern=/^(?:voice-chat-voice-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

  const ownerCurrent=()=>isSignedIn()&&isOwnerScopeCurrent()&&(!delegate.isCurrentOwner||delegate.isCurrentOwner());
  const sharedMode=typeof runWorkflow==='function';
  const busy=run=>!run.ended&&(delegate.pendingCount()>0||!!run.document||!!run.workflow);

  function computeState(run) {
    if (run.ended) return 'idle';
    if (run.reconnecting) return 'reconnecting';
    if (!run.session) return 'connecting';
    if (delegate.awaitingReview() > 0 || workflowReviewCount(run.chatId)>0) return 'waiting_approval';
    if (run.speaking || run.progressPlaying) return 'speaking';
    return 'listening';
  }

  function publish(run, extra = {}) {
    const state = computeState(run);
    const event = {
      type: 'state', state, muted: run.muted, busy: busy(run),
      chatId: run.chatId, conversationId:run.conversationId, fileAttachment:run.session?.fileAttachment===true, fileDiscussion:run.fileDiscussion===true, attachmentPending:!!run.attachmentPending, startupWaiting: run.startupWaiting === true && !run.session, draftHandoff:draftOffer(run), ...extra,
    };
    const key = JSON.stringify([event.state, event.muted, event.busy, event.message || '', event.error || '', event.startupWaiting,event.fileAttachment,event.fileDiscussion,event.attachmentPending,event.draftHandoff]);
    if (key === lastEmitted && !extra.force) return;
    lastEmitted = key;
    say(event);
  }

  const live = (run, seq) => cur === run && !run.ended && run.seq === seq;
  const liveOwner=(run,seq)=>{if(!live(run,seq))return false;if(!ownerCurrent()){void finish(run,'Account changed. Live Voice ended.');return false;}return true;};

  function safe(fn) { try { return fn(); } catch { return undefined; } }

  // A native tool frame can precede the provider's finished input transcript.
  // Public reads must wait for this exact utterance, never use interim speech
  // or the model's possibly private/generated query as the outgoing query.
  function finishProofWaits(run,predicate=()=>true,proof=null){
    for(const [key,waiter] of run.publicProofWaits){
      if(!predicate(waiter,key))continue;
      clearProgressTimer(waiter.timer);run.publicProofWaits.delete(key);
      if(waiter.reviewId)say({type:'public-query-review-ended',chatId:run.chatId,reviewId:waiter.reviewId});
      waiter.resolve(proof);
    }
  }
  function cancelProofWaits(run,predicate=()=>true){
    for(const [key,waiter] of run.publicProofWaits)if(predicate(waiter,key))run.cancelled.add(key);
    finishProofWaits(run,predicate);
  }
  function nextSpeechEpoch(run){
    if(run.publicActivity?.epoch===null)run.publicActivity.epoch=run.userRequestEpoch;
    else if(run.publicActivity&&run.publicActivity.epoch!==run.userRequestEpoch)clearActivityProof(run);
    for(const [key,waiter] of run.publicProofWaits){
      if(waiter.allowFirstInput&&waiter.epoch+1===run.userRequestEpoch){
        waiter.epoch=run.userRequestEpoch;waiter.allowFirstInput=false;
      }else if(waiter.epoch!==run.userRequestEpoch){
        cancelProofWaits(run,(_,id)=>id===key);
      }
    }
  }
  function explicitPublicSpeech(run){return !run.oldTurnBoundaryPending&&!!run.finalUserRequest&&(!run.publicActivity||run.publicActivity.epoch===run.userRequestEpoch);}
  // A timed provider proof remains usable only while its exact input caption
  // and speech epoch are still current; later interim text invalidates it.
  function currentActivityProof(run,proof=run.activityProof){
    return !!proof&&run.activityProof===proof&&proof.activity===true&&proof.epoch===run.userRequestEpoch&&
      proofText(run,run.publicActivity)===proof.text;
  }
  function waitForPublicProof(run,key,{allowPublicActivityProof=true,allowManualPublicReview=true}={}){
    if(explicitPublicSpeech(run))return Promise.resolve({epoch:run.userRequestEpoch,text:run.finalUserRequest});
    if(allowPublicActivityProof&&currentActivityProof(run))return Promise.resolve(run.activityProof);
    if(run.publicProofWaits.size>=4)return Promise.resolve(null);
    return new Promise(resolve=>{
      const waiter={epoch:run.userRequestEpoch,allowFirstInput:!run.caption.input,allowPublicActivityProof,allowManualPublicReview,timer:null,resolve};
      waiter.timer=setProgressTimer(()=>{
        if(!allowManualPublicReview||!manualPublicReview||cur!==run||run.ended||!isSignedIn()||(delegate.isCurrentOwner&&!delegate.isCurrentOwner())||[...run.publicProofWaits.values()].some(w=>w.reviewId))return finishProofWaits(run,(_,id)=>id===key);
        waiter.reviewId=require('node:crypto').randomUUID();
        say({type:'public-query-review',chatId:run.chatId,reviewId:waiter.reviewId,message:'The spoken topic was not confirmed. Enter the public topic to search; do not include private details.'});
        waiter.timer=setProgressTimer(()=>finishProofWaits(run,(_,id)=>id===key),Math.max(1,Math.min(30000,publicReviewMs)));waiter.timer?.unref?.();
      },Math.max(1,Math.min(5000,publicProofWaitMs)));
      waiter.timer?.unref?.();
      run.publicProofWaits.set(key,waiter);
    });
  }
  function confirmPublicProof({chatId,reviewId,text,cancel}={}) {
    const run=cur;
    if(!run||run.ended||run.chatId!==chatId||!isSignedIn()||(delegate.isCurrentOwner&&!delegate.isCurrentOwner()))return {ok:false};
    const found=[...run.publicProofWaits].find(([,w])=>w.reviewId===reviewId);
    if(!found)return {ok:false};
    const [key,waiter]=found;
    if(cancel===true){finishProofWaits(run,(_,id)=>id===key);return {ok:true};}
    if(typeof text!=='string'||text.trim().length<2||text.length>300||!require('./chat-query-plan').publicQueryAllowed(text))
      return {ok:false,error:'Enter a short public topic without private details.'};
    run.manualPublicRequest=text.trim();
    finishProofWaits(run,(_,id)=>id===key,{epoch:run.userRequestEpoch,text:text.trim(),manual:true});
    return {ok:true};
  }
  function clearActivityProof(run){
    if(run.activityTimer!=null)clearProgressTimer(run.activityTimer);
    run.activityTimer=null;run.publicActivity=null;run.activityProof=null;
  }
  function proofText(run,a){
    if(!a||a.invalid||a.epoch!==run.userRequestEpoch||a.end==null||run.caption.input?.interim)return '';
    let text='';
    if(a.mode==='timed'&&a.span?.start===a.start&&a.span?.end===a.end)text=a.span.text.trim();
    else if(a.mode==='ordered'&&a.orderedFrames>0&&!a.sawInterim&&!a.orderedUnsafe)text=a.orderedText.trim();
    return !!text&&run.caption.input?.final?.trim()===text?text:'';
  }
  function invalidateActivity(run,a){
    if(a)a.invalid=true;
    if(run.activityTimer!=null)clearProgressTimer(run.activityTimer);
    run.activityTimer=null;run.activityProof=null;
  }
  function tryActivityProof(run){
    const a=run.publicActivity;
    if(run.activityTimer!=null)clearProgressTimer(run.activityTimer);
    run.activityTimer=null;
    const text=proofText(run,a);if(!text)return;
    // Offsetless frames are safe only in an unambiguous ordered interval. A
    // brief quiet window also yields to a fresh provider activity start.
    run.activityTimer=setProgressTimer(()=>{
      run.activityTimer=null;
      if(cur!==run||run.ended||run.publicActivity!==a||proofText(run,a)!==text)return;
      const proof=run.activityProof={epoch:a.epoch,text,activity:true};
      if(a.mode==='timed')run.orderedCarryUnsafe=false;
      // Finalized provider activity proof is an alternative to an explicit
      // finished marker only when the exact stable caption covers the whole
      // matching speech span. No interim or orphan fragment can dispatch.
      if(sharedMode&&!run.fileDiscussion&&!run.muted&&!run.oldTurnBoundaryPending&&run.caption.input?.final?.trim()===proof.text){
        run.caption.input.finished=true;run.finalUserRequest=proof.text;commitCaption(run,'input',run.caption.input);
      }
      finishProofWaits(run,w=>w.allowPublicActivityProof&&w.epoch===proof.epoch,proof);
    },a.mode==='ordered'?500:250);run.activityTimer?.unref?.();
  }
  function freshUnboundActivity(run){
    const a=run.publicActivity;
    return a&&!a.invalid&&a.epoch===null&&a.end===null&&!a.mode?a:null;
  }
  function noteActivity(run,frame){
    const offset=frame?.offset_ms;
    if(!Number.isSafeInteger(offset)||offset<0||offset>900000)return;
    // An early normal completion was already seen and its owed results have
    // settled. A later monotone START is the next turn, not an interruption
    // of the old completed turn. Preserve only verified adjacent context.
    if(frame.phase==='start'&&offset>run.lastVoiceOffset&&run.turnCompletePending&&!run.inflightCalls.size)completeTurn(run);
    const prior=run.publicActivity;
    if(frame.phase==='start'){
      if(prior&&offset===prior.start&&prior.end===null)return; // identical duplicate
      if(offset<=run.lastVoiceOffset||prior&&prior.end===null){invalidateActivity(run,prior);return;}
      const ambiguousPrior=!!prior&&!proofText(run,prior)&&!explicitPublicSpeech(run);
      const incompleteCaption=!prior&&!!run.caption.input&&!explicitPublicSpeech(run);
      const orderedUnsafe=run.orderedCarryUnsafe||ambiguousPrior||incompleteCaption;
      // When a new activity begins before the previous model turn finishes,
      // immediately fence that earlier authorization. Attach the new interval
      // only when its actual first input frame arrives.
      if(prior||run.caption.input||run.finalUserRequest||run.turnCompletePending){
        cancelProofWaits(run);delegate.cancelActive?.();run.inflightCalls.clear();run.turnCompletePending=false;
        run.caption.input=null;run.finalUserRequest='';run.oldTurnBoundaryPending=true;
        run.previousFinalUserRequest='';run.previousPublicRequest='';run.manualPublicRequest='';
      }
      clearActivityProof(run);
      run.lastVoiceOffset=offset;
      run.publicActivity={start:offset,end:null,epoch:null,span:null,mode:null,orderedText:'',orderedFrames:0,sawInterim:false,orderedUnsafe,invalid:false};
    }else if(frame.phase==='end'){
      if(prior&&prior.end===offset)return; // identical duplicate
      if(!prior||offset<=run.lastVoiceOffset||offset<=prior.start||prior.end!=null){invalidateActivity(run,prior);run.orderedCarryUnsafe=true;return;}
      run.lastVoiceOffset=offset;prior.end=offset;
      if(prior.epoch===null){invalidateActivity(run,prior);return;}
      tryActivityProof(run);
    }
  }
  function noteInputInterim(run,frame){
    const a=run.publicActivity;
    if(!a||a.epoch!==run.userRequestEpoch||!frame.text)return;
    a.sawInterim=true;
    if(a.mode==='ordered')invalidateActivity(run,a);
  }
  function noteNormalInput(run,frame){
    const a=run.publicActivity;
    if(!a||a.epoch!==run.userRequestEpoch||a.invalid||!frame.text)return;
    if(run.oldTurnBoundaryPending){invalidateActivity(run,a);return;}
    const start=frame.start_ms,end=frame.end_ms;
    const missing=start==null&&end==null;
    if(missing){
      // Provider normal transcription is trustworthy here only when it is
      // received between exactly one unmatched activity start/end, on the
      // same caption/epoch, with no interim, mixed offsets, or late frames.
      if(a.orderedUnsafe||a.end!==null||a.sawInterim||a.mode==='timed'){invalidateActivity(run,a);return;}
      a.mode='ordered';
      const old=a.orderedText,next=frame.text;
      if(!old||next.startsWith(old))a.orderedText=next;
      else if(old===next){} // same provider frame repeated
      else if((/\s$/.test(old)||/^\s/.test(next))&&!old.endsWith(next))a.orderedText=old+next;
      else {invalidateActivity(run,a);return;}
      if(++a.orderedFrames>32||a.orderedText.length>12000){invalidateActivity(run,a);return;}
      if(run.caption.input?.final?.trim()!==a.orderedText.trim()){invalidateActivity(run,a);return;}
      run.activityProof=null;return;
    }
    if(a.mode==='ordered'||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<a.start||end<=start||end>900000||(a.end!=null&&end>a.end)){invalidateActivity(run,a);return;}
    a.mode='timed';
    if(run.activityProof&&frame.text!==a.span?.text)run.activityProof=null;
    if(start===a.start&&(!a.span||end>=a.span.end))a.span={start,end,text:frame.text};
    else if(a.span&&start===a.span.end)a.span={start:a.start,end,text:a.span.text+frame.text};
    else if(!a.span||start!==a.span.start||end!==a.span.end||frame.text!==a.span.text){invalidateActivity(run,a);return;}
    tryActivityProof(run);
  }
  function cancelDocument(run){
    cancelWorkflow(run);
    const pending=run.document;
    if(!pending)return;
    run.document=null;
    pending.abort();
    if(ownerCurrent()&&cur===run&&!run.ended){
      say({type:'document-progress',chatId:run.chatId,text:'Document generation stopped.'});
      publish(run);
    }
  }
  const safeHistory=routingHistory;
  function appendSharedHistory(run,role,text){
    if(!sharedMode||run.fileDiscussion||!ownerCurrent()||typeof text!=='string'||!text.trim())return;
    run.sharedHistory=safeHistory([...run.sharedHistory,{role,text}]);
  }
  function cancelWorkflowSpeech(run){
    if(!run.workflowSpeech&&!run.workflowPlaying)return;
    run.workflowSpeech?.abort();run.workflowSpeech=null;run.workflowPlaying=false;
    safe(()=>audio.flush());run.speaking=false;
  }
  function cancelWorkflow(run){
    cancelWorkflowSpeech(run);
    const pending=run.workflow;
    if(!pending||pending.cancelRequested)return;
    pending.cancelRequested=true;pending.controller.abort();run.sharedSpeechSafe=false;stopProgress(run,true);delegate.cancelReviews?.();
    // Cancellation is not a terminal receipt. Keep the original binding until
    // the host has settled its durable outcome; audio can still end immediately.
    if(ownerCurrent()&&cur===run&&!run.ended){
      say({type:'workflow-cancelling',chatId:run.chatId,id:pending.identity.requestId,identity:pending.identity});publish(run);
    }
  }
  function beginSharedWorkflow(run,text,entry,historyReceipt){
    if(!sharedMode||run.fileDiscussion||run.muted||!ownerCurrent()||!run.session||run.oldTurnBoundaryPending)return;
    const stop=/^(?:please )?(?:stop|cancel)(?: (?:the )?(?:file|document|presentation|pdf|generation|task|request|work))?[.!]?$/i.test(text);
    const prior=run.sharedHistory.slice();
    if(run.lastSharedEpoch===run.userRequestEpoch)return;
    run.lastSharedEpoch=run.userRequestEpoch;
    if(stop&&run.workflow){run.nativeDecision='shared';cancelWorkflow(run);return;}
    if(run.workflow){run.nativeDecision='shared';say({type:'notice',chatId:run.chatId,message:'One voice request is still working. Say cancel to stop it, or wait before asking another question.'});return;}
    const useShared=!!run.sharedUsed||shouldUseWorkflow(text,prior);
    run.nativeDecision=useShared?'shared':'native';
    if(!useShared){
      for(const bytes of run.pendingNativeAudio)safe(()=>audio.play(bytes));
      if(run.pendingNativeAudio.length){run.speaking=true;publish(run);}
      run.pendingNativeAudio=[];return;
    }
    run.pendingNativeAudio=[];safe(()=>audio.flush());run.speaking=false;run.sharedUsed=true;run.handoffBlocked=true;
    const seq=run.seq,epoch=run.userRequestEpoch,turnId=seq+':'+epoch,controller=new AbortController();
    let prepared,identity;
    try{
      if(!historyReceipt?.row||historyReceipt.row.text!==text||historyReceipt.row.voiceCommit!==run.chatId+':input:'+entry.id)throw Error();
      prepared=prepareWorkflow?.({conversationId:run.conversationId,voiceChatId:run.chatId,turnId,finalizedEventId:entry.id,text,historyReceipt});
      identity=voiceIdentity(prepared?.identity,{conversationId:run.conversationId,voiceChatId:run.chatId,turnId,finalizedEventId:entry.id,userMessageId:historyReceipt.row.id});
      if(!identity||!prepared.binding||!isPreparedCurrent(prepared)||!live(run,seq)||!ownerCurrent())throw Error();
    }catch{
      run.nativeDecision='blocked';run.sharedSpeechSafe=false;
      say({type:'notice',chatId:run.chatId,message:'The finalized request could not be saved and verified. No workflow was started.'});publish(run);return;
    }
    const work=run.workflow={identity,prepared,controller,terminal:false,cancelRequested:false,epoch};
    const active=()=>live(run,seq)&&run.workflow===work&&!controller.signal.aborted&&ownerCurrent()&&isPreparedCurrent(prepared)&&!run.fileDiscussion;
    const deliver=()=>!work.terminal&&isPreparedCurrent(prepared);
    const event=(channel,value)=>say({type:'workflow-event',chatId:identity.voiceChatId,id:identity.requestId,identity,channel,value});
    appendSharedHistory(run,'user',text);
    say({type:'workflow-start',chatId:run.chatId,id:identity.requestId,entryId:entry.id,text,identity});
    reportProgress(run.chatId,'Requesting an answer');publish(run);
    let confirmedText='',speechOrdinary=false;
    const unconfirmed=()=>{if(deliver()){work.terminal=true;say({type:'workflow-unconfirmed',chatId:identity.voiceChatId,id:identity.requestId,identity,message:UNCONFIRMED});}};
    const emit=(channel,value)=>{
      if(work.terminal)return;
      if(terminalChannel(channel)){
        if(!deliver())return;
        let verified=false;try{verified=verifyWorkflowTerminal(prepared,channel,value)===true;}catch{}
        if(!verified){run.sharedSpeechSafe=false;return;}
        work.terminal=true;stopProgress(run,true);
        if(channel==='chat:done'&&typeof value==='string'&&value.trim()){
          confirmedText=value;
          const safe=require('./flow-workflow-speech').safeOrdinaryText;
          speechOrdinary=prepared.ordinarySpeechSafe===true&&run.sharedSpeechSafe&&speechOrdinary&&safe(text)&&safe(value);
          run.sharedSpeechSafe=speechOrdinary;
          if(active())appendSharedHistory(run,'model',value);
        }else run.sharedSpeechSafe=false;
        return event(channel,value);
      }
      if(!active())return;
      if(channel==='chat:activity'&&value?.admissionWait===true)reportProgress(run.chatId,'Requesting an answer');
      event(channel,value);
    };
    // A positively prebound request stopped before this microtask is still handed
    // to the exact same host once with its aborted controller, for durable
    // known-no-dispatch settlement only. A retired owner cannot start it.
    void Promise.resolve().then(()=>(active()||controller.signal.aborted&&isPreparedCurrent(prepared))?runWorkflow({prepared,controller,signal:controller.signal,active,deliver:()=>isPreparedCurrent(prepared),emit,setSpeechAllowed:value=>{if(active())speechOrdinary=value===true;}}):null)
      .catch(()=>{})
      .finally(()=>{
        if(!work.terminal)unconfirmed();
        if(run.workflow===work){run.workflow=null;stopProgress(run,true);if(cur===run&&!run.ended)publish(run);}
        if(!confirmedText||work.cancelRequested||run.muted||run.userRequestEpoch>work.epoch+1||!live(run,seq)||!ownerCurrent()||!isPreparedCurrent(prepared))return;
        const short=require('./flow-workflow-speech').workflowSpeechText(confirmedText,{ordinary:speechOrdinary,prompt:speechOrdinary?text:''});
        const speech=run.workflowSpeech=new AbortController();
        void Promise.resolve().then(()=>liveOwner(run,seq)&&isPreparedCurrent(prepared)&&!speech.signal.aborted&&!run.muted?speakWorkflow(short,speech.signal,{ordinary:speechOrdinary,prompt:speechOrdinary?text:''},prepared):null).then(bytes=>{
          if(live(run,seq)&&ownerCurrent()&&isPreparedCurrent(prepared)&&run.workflowSpeech===speech&&!speech.signal.aborted&&!run.muted&&bytes?.byteLength){
            run.workflowPlaying=true;run.speaking=true;safe(()=>audio.play(bytes));publish(run);
          }
        }).catch(()=>{}).finally(()=>{if(run.workflowSpeech===speech)run.workflowSpeech=null;});
      });
  }
  function spokenDocument(run,text,entry,historyReceipt){
    if(sharedMode){
      if(run.fileDiscussion){
        say({type:'notice',chatId:run.chatId,message:'Exit file discussion first to generate files or use connected apps. Private file discussion disables tools and persistence.'});
        return;
      }
      beginSharedWorkflow(run,text,entry,historyReceipt);return;
    }
    if(!generateDocument||run.muted||!ownerCurrent()||!run.session||run.oldTurnBoundaryPending)return;
    if(/^(?:please )?(?:stop|cancel)(?: (?:the )?(?:file|document|presentation|pdf|generation))?[.!]?$/i.test(text)){
      cancelDocument(run);return;
    }
    // Only a finalized, affirmative user utterance can initiate local export.
    // The typed-chat router decides format/source; generated assistant speech
    // and attachment bytes never authorize a second gateway request.
    if(!/^(?:(?:please|can you|could you|would you|i want you to)\s+)*(?:create|generate|make|build|prepare|produce|write|design|draft|export|give me|save|convert|download|i (?:want|need)|turn|put)\b/i.test(text))return;
    if(/\b(?:do not|don't|never)\s+(?:create|generate|make|build|prepare|produce|write|design|draft|export|give|save|convert|download|turn|put)\b/i.test(text))return;
    const files=require('./chat-artifacts'),route=files.routeFiles(text);
    if(!route)return;
    run.artifactRequested=true;
    const notify=text=>say({type:'document-progress',chatId:run.chatId,text});
    if(run.fileDiscussion){
      // A private file segment deliberately disables tools and persistence.
      // Offer a safe next step without echoing the file or private speech.
      notify('Exit file discussion first to generate files or use connected apps. Private Live Voice files are not transferred; use typed chat to export from an attachment.');
      return;
    }
    if(run.document){notify('A document is already being generated. Wait for it to finish or say cancel.');return;}
    if(route.error||route.formats.length!==1||!Object.hasOwn(files.FORMATS,route.formats[0])||
       !['model','history'].includes(route.source)||
       /\b(?:from|using|based on)\s+(?:my|our|private|confidential|attached|uploaded|saved)\b/i.test(text)||
       /\b(?:my|our)\s+(?:files?|attachments?|documents?|records?|accounts?|inbox|emails?|messages?)\b/i.test(text)){
      notify('This export requires typed chat to confirm its sources or multiple requested formats. No file generation started.');
      return;
    }
    const history=route.source==='history'?run.artifactHistory.map(item=>({...item})):[];
    if(route.source==='history'&&!files.historyArtifactEvidence(history).length){
      notify('No complete previous voice answer is available for local export. Ask for a new document with its topic, or use typed chat.');
      return;
    }
    const seq=run.seq,controller=run.document=new AbortController(),format=route.formats[0];
    const active=()=>live(run,seq)&&run.document===controller&&!controller.signal.aborted&&ownerCurrent()&&!run.fileDiscussion;
    const progress=label=>{if(active()&&typeof label==='string')notify(label.slice(0,300));};
    progress('Preparing '+format.toUpperCase());
    publish(run);
    const requestId=run.chatId+':'+seq+':'+entry.id;
    Promise.resolve().then(()=>active()?generateDocument({prompt:text,format,route,history,requestId,signal:controller.signal,active,progress,chatId:run.chatId,conversationId:run.conversationId}):null)
      .then(card=>{
        if(!active())return;
        if(!card?.id)throw Error('No document');
        say({type:'document-ready',chatId:run.chatId,id:'document-'+entry.id,card,text:'Downloadable '+format.toUpperCase()+' is ready.'});
      })
      .catch(()=>progress('Document generation failed. No file was confirmed.'))
      .finally(()=>{if(run.document===controller){run.document=null;if(cur===run&&!run.ended&&ownerCurrent())publish(run);}});
  }
  function rememberArtifactHistory(run){
    // Keep only the last complete ordinary voice turn in memory. Never carry
    // connector/tool results, incomplete audio, or private-file transcripts
    // across to a secondary model request. Reset on every turn.
    run.artifactHistory=[];
    if(run.fileDiscussion||run.artifactRequested||run.hadNativeTools||run.dropHistoryOutput||run.dropOutput||
       run.oldTurnBoundaryPending||!run.finalUserRequest||run.artifactInput!==run.finalUserRequest||!ownerCurrent())return;
    const outputs=[...run.completedOutput,...(run.caption.output?[run.caption.output]:[])];
    if(!outputs.length||outputs.some(e=>e.interim||e.overflow||!e.final))return;
    const answer=outputs.map(e=>e.final.trim()).filter(Boolean).join('\n');
    if(!answer||answer.length>12000)return;
    run.artifactHistory=[{role:'user',text:run.finalUserRequest},{role:'model',text:answer}];
  }
  function commitCaption(run, role, entry) {
    const text=entry?.final?.trim();
    if (!text || !entry.id) return;
    if(run.fileDiscussion){
      if(role==='input'&&entry.finished&&!entry.interim&&!entry.overflow)spokenDocument(run,text,entry);
      return;
    }
    if(role==='input'&&entry.finished&&!entry.interim&&!entry.overflow){
      if(sharedMode){
        const offset=run.publicActivity?.start??null,prior=run.lastSharedFinal;
        const newActivity=offset!==null&&(prior?.seq!==run.seq||prior?.offset==null||offset>prior.offset);
        if(prior&&prior.text===text&&!newActivity){run.nativeDecision='blocked';return;}
        run.lastSharedFinal={text,offset,seq:run.seq};
      }
      // During an existing workflow, new speech can stop it or receive a busy
      // notice. It must not split/rewrite the in-flight typed chat history.
      if(sharedMode&&run.workflow){beginSharedWorkflow(run,text,entry);return;}
      run.artifactInput=text;
    }
    if(sharedMode&&role==='output'&&run.nativeDecision!=='native')return;
    // One provider turn may repeat its completed transcript. Deduplicate only
    // within that turn; the same words in a later turn are legitimate.
    const key=role+':'+text;
    if(run.committedThisTurn.has(key))return;
    run.committedThisTurn.add(key);
    const historyReceipt=say({type:'transcript-committed',chatId:run.chatId,id:entry.id,role,text,turnId:run.seq+':'+run.userRequestEpoch});
    if(sharedMode&&role==='output')appendSharedHistory(run,'model',text);
    if(role==='input'&&entry.finished&&!entry.interim&&!entry.overflow){spokenDocument(run,text,entry,historyReceipt);if(sharedMode&&run.nativeDecision==='native')appendSharedHistory(run,'user',text);}
  }
  function discardUnfinishedHistory(run) {
    run.artifactHistory=[];run.artifactInput='';
    run.completedOutput=[];
    run.dropHistoryOutput=true;
    run.caption.output=null;
  }
  function completeHistoryTurn(run) {
    if(!run.caption.input?.interim&&(!sharedMode||run.fileDiscussion||run.caption.input?.finished))commitCaption(run,'input',run.caption.input);
    if(!run.dropHistoryOutput&&!run.dropOutput){
      for(const entry of run.completedOutput)commitCaption(run,'output',entry);
      if(!run.caption.output?.interim)commitCaption(run,'output',run.caption.output);
    }
    run.completedOutput=[];run.committedThisTurn.clear();run.dropHistoryOutput=false;
  }
  // Captions come from the gateway's input/output transcription frames only.
  // They never become approval decisions or instructions.
  function transcript(run, frame) {
    const role = frame?.role;
    if (!['input','output'].includes(role) || typeof frame.text !== 'string') return;
    if (role === 'input' && frame.text.trim()) {
      if (!run.caption.input) {
        if(sharedMode&&!run.fileDiscussion){cancelWorkflowSpeech(run);run.nativeDecision='await';run.pendingNativeAudio=[];}
        // A new utterance interrupts any uncompleted assistant transcript.
        if(run.caption.output||run.completedOutput.length)discardUnfinishedHistory(run);
        run.dropHistoryOutput=false;
        run.completedOutput=[];
        delegate.cancelActive?.();
        run.userRequestEpoch++;
        run.artifactInput='';run.finalUserRequest = '';
        nextSpeechEpoch(run);
      }
      run.lastInputAt = now();
      stopProgress(run);
      publish(run);
      if (run.progressLabel) scheduleProgress(run);
    }
    if (!frame.text && !frame.finished) return;
    let entry = run.caption[role];
    if (!entry) entry = run.caption[role] = { id: String(++run.captionId), final: '', interim: '' };
    if (frame.final === true) {
      const next = frame.text;
      if((next.startsWith(entry.final)?next.length:entry.final.length+next.length)>12000)entry.overflow=true;
      entry.final = (entry.final && next.startsWith(entry.final) ? next : entry.final + next).slice(-12000);
      entry.interim = '';
    } else entry.interim = frame.text.slice(-12000);
    if(role==='input'){if(frame.final===true)noteNormalInput(run,frame);else noteInputInterim(run,frame);}
    if(!sharedMode||run.fileDiscussion||role==='input'||run.nativeDecision==='native')say({ type: 'transcript', chatId: run.chatId, id: entry.id, role, text: (entry.final + entry.interim).slice(-12000), final: frame.finished === true || role === 'output' && frame.final === true });
    if (frame.finished) {
      // Only the gateway's finalized INPUT transcription is user intent.
      // A model-generated flow_delegate request, interim speech or output
      // transcription cannot authorize a silent app action.
      if (role === 'input') {
        entry.finished=frame.final===true||!frame.text;
        run.finalUserRequest = entry.final.trim(); if(!run.oldTurnBoundaryPending&&run.finalUserRequest)run.orderedCarryUnsafe=false; commitCaption(run,'input',entry);
        if(run.finalUserRequest)finishProofWaits(run,w=>w.epoch===run.userRequestEpoch,{epoch:run.userRequestEpoch,text:run.finalUserRequest});
      }
      else if(!run.dropOutput&&!run.dropHistoryOutput)run.completedOutput.push(entry);
      run.caption[role] = null;
    }
  }

  function stopProgress(run, clearLabel = false) {
    if (run.progressTimer != null) clearProgressTimer(run.progressTimer);
    run.progressTimer = null;
    run.progressAbort?.abort();
    run.progressAbort = null;
    if (run.progressPlaying) safe(() => audio.flush());
    run.progressPlaying = false;
    if (clearLabel) run.progressLabel = '';
  }

  function scheduleProgress(run) {
    if (run.progressTimer != null || run.progressAbort || run.progressPlaying || !run.progressLabel || run.ended || sharedMode&&run.muted) return;
    const repeated = run.lastProgressLabel === run.progressLabel;
    if (repeated && run.progressRepeats >= 2) return;
    const elapsed = now() - run.lastProgressAt;
    const sinceInput = now() - run.lastInputAt;
    const wait = Math.max(progressDelayMs, (repeated ? progressRepeatMs : progressIntervalMs) - elapsed, 1500 - sinceInput);
    run.progressTimer = setProgressTimer(() => {
      run.progressTimer = null;
      if (cur !== run || run.ended || sharedMode&&run.muted || !run.session || run.reconnecting || !busy(run)) return;
      // Never compete with a spoken model response. Wait until the shared speaker is idle.
      if (run.speaking || run.dropOutput || now() - run.lastInputAt < 1500) return scheduleProgress(run);
      const phrase = progressPhrase(run.progressLabel);
      if (!phrase) return;
      const abort = run.progressAbort = new AbortController();
      run.lastProgressAt = now();
      run.progressRepeats = run.lastProgressLabel === run.progressLabel ? run.progressRepeats + 1 : 1;
      run.lastProgressLabel = run.progressLabel;
      void Promise.resolve().then(() => cur===run&&ownerCurrent()&&!run.ended&&(!sharedMode||!run.muted)&&!abort.signal.aborted?synthesizeProgress(phrase,abort.signal):null).then(bytes => {
        if (run.progressAbort !== abort) return;
        run.progressAbort = null;
        if (abort.signal.aborted || cur !== run || run.ended || !ownerCurrent() || sharedMode&&run.muted || run.speaking || run.dropOutput || !run.session || !busy(run)) return;
        if (bytes?.byteLength > 0 && bytes.byteLength % 2 === 0) {
          run.progressPlaying = true;
          safe(() => audio.play(bytes));
          publish(run);
        } else scheduleProgress(run);
      }).catch(() => { if (run.progressAbort === abort) { run.progressAbort = null; scheduleProgress(run); } });
    }, wait);
    run.progressTimer?.unref?.();
  }

  // Local skill receipts use the same visible activity timeline without a fake
  // tool invocation or synthesized progress interruption.
  function reportSkill(chatId,label) {
    const run=cur;
    if(!run||run.ended||run.chatId!==chatId||typeof label!=='string'||!label.startsWith('Skill selected: '))return;
    say({type:'notice',chatId,message:label});
  }

  function reportProgress(chatId, label) {
    const run = cur;
    if (!run || run.ended || run.chatId !== chatId || !progressPhrase(label)) return;
    if (run.progressLabel !== label) {
      say({ type: 'notice', chatId, message: label });
      // A pending clip describes a superseded state. Do not announce it after
      // approvals resolve or the tool moves on. Let an already-playing clip finish.
      if (run.progressAbort) stopProgress(run);
    }
    run.progressLabel = label;
    scheduleProgress(run);
  }

  function completeTurn(run){
    const incoming=freshUnboundActivity(run);
    if(sharedMode&&!run.fileDiscussion&&!run.muted&&!run.oldTurnBoundaryPending&&run.caption.input&&!run.caption.input.finished){
      const proven=proofText(run,run.publicActivity);
      if(proven){run.caption.input.finished=true;run.finalUserRequest=proven;commitCaption(run,'input',run.caption.input);}
      else if(run.caption.input.final?.trim())say({type:'notice',chatId:run.chatId,message:'The spoken request was not fully confirmed. Please repeat it; no workflow was started.'});
    }
    if(!incoming&&run.publicActivity&&!proofText(run,run.publicActivity)&&!explicitPublicSpeech(run))run.orderedCarryUnsafe=true;
    rememberArtifactHistory(run);
    completeHistoryTurn(run);
    run.artifactRequested=false;run.hadNativeTools=false;run.artifactInput='';
    say({type:'tool-turn-complete',chatId:run.chatId,turnId:run.seq+':'+run.userRequestEpoch});
    // Never carry manual public topic or unverified/incoming speech into
    // connected-app clarification context.
    const priorSpeech=incoming?'':explicitPublicSpeech(run)?run.finalUserRequest:currentActivityProof(run)?run.activityProof.text:'';
    run.previousFinalUserRequest=priorSpeech;
    run.previousPublicRequest=incoming?'':priorSpeech||run.manualPublicRequest||'';run.manualPublicRequest='';
    finishProofWaits(run);clearActivityProof(run);
    run.dropOutput=false;run.caption={input:null,output:null};
    if(sharedMode){run.nativeDecision='await';run.pendingNativeAudio=[];}
    run.turnCompletePending=false;run.oldTurnBoundaryPending=false;
    delegate.cancelActive?.();run.userRequestEpoch++;run.finalUserRequest='';nextSpeechEpoch(run);
    if(incoming)run.publicActivity=incoming;
  }

  async function openSession(run) {
    const seq = ++run.seq;
    run.startupWaiting=false;
    const connectionAbort = new AbortController();
    run.connectController = connectionAbort;
    let attached=false, earlyFailure=null, earlyBytes=0;
    const earlyFrames=[];
    const handlers = {
      onAudio: (bytes) => {
        if (!live(run, seq) || run.dropOutput) return;
        if(sharedMode&&!run.fileDiscussion&&run.nativeDecision!=='native'){
          if(run.nativeDecision==='await'&&run.pendingNativeAudio.reduce((n,b)=>n+b.byteLength,0)+bytes.byteLength<=240000)run.pendingNativeAudio.push(Buffer.from(bytes));
          return;
        }
        stopProgress(run);
        safe(() => audio.play(bytes));
        if (!run.speaking) { run.speaking = true; publish(run); }
      },
      onInterrupted: () => {
        if (!live(run, seq)) return;
        cancelWorkflowSpeech(run);
        const incoming=freshUnboundActivity(run);
        if(!incoming&&run.publicActivity&&!proofText(run,run.publicActivity)&&!explicitPublicSpeech(run))run.orderedCarryUnsafe=true;
        run.dropOutput = false;
        stopProgress(run);
        run.lastInputAt = now();
        discardUnfinishedHistory(run);
        cancelProofWaits(run);clearActivityProof(run);
        run.inflightCalls.clear();run.turnCompletePending=false;run.oldTurnBoundaryPending=false;
        run.previousFinalUserRequest = '';run.previousPublicRequest='';run.manualPublicRequest='';
        delegate.cancelActive?.();
        run.userRequestEpoch++;
        run.finalUserRequest = '';run.caption.input=null;
        nextSpeechEpoch(run);
        // Gemini can start the new activity before reporting interruption of
        // the old turn. Preserve only the untouched, still-unbound interval.
        if(incoming)run.publicActivity=incoming;
        safe(() => audio.flush());
        run.speaking = false;
        publish(run);
      },
      onTurnComplete: () => {
        if (!live(run, seq)) return;
        // A native blocking result is still owed unless the provider cancels
        // it. A normal turnComplete must not invalidate current verified input.
        if(run.inflightCalls.size&&!freshUnboundActivity(run)){
          run.turnCompletePending=true;
          if(!explicitPublicSpeech(run)&&!currentActivityProof(run)&&!proofText(run,run.publicActivity))finishProofWaits(run);
          return;
        }
        completeTurn(run);
      },
      onAttachmentResult: frame => {if(live(run,seq)&&frame?.id!==undefined&&run.attachmentPending?.id===frame.id)settleAttachment(run,frame.status==='sent'?{ok:true}:{ok:false,error:frame.status==='busy'?'Finish the current tool request before adding a file.':'File limit reached for this discussion.'});},
      onTranscript: (frame) => { if (live(run, seq)) transcript(run, frame); },
      onVoiceActivity: (frame)=>{if(live(run,seq))noteActivity(run,frame);},
      onToolCall: (frame) => { if (live(run, seq)) handleToolCall(run, seq, frame); },
      onToolCancel: (frame) => {
        if (!live(run, seq)) return;
        // Provider cancellation applies to the named calls. A distinct
        // interrupted/new-input event invalidates the whole spoken request.
        const ids=Array.isArray(frame?.call_ids)?frame.call_ids:[];
        stopProgress(run,true);
        for (const id of ids) {
          const key=`${seq}:${id}`;
          run.cancelled.add(key);
          finishProofWaits(run,(_,id)=>id===key);
          delegate.cancelCall(id,seq);
        }
        if(delegate.pendingCount()>ids.length)reportProgress(run.chatId,'Checking a tool request');
        publish(run);
      },
      onAuthExpiring: () => {
        if (!liveOwner(run, seq) || !refreshToken || !run.session || run.sessionSeq!==seq) return;
        const session=run.session;
        void Promise.resolve().then(()=>liveOwner(run,seq)&&run.session===session?refreshToken():null).then((token) => {
          if (liveOwner(run,seq) && token && run.session===session && run.sessionSeq===seq) safe(() => session.reauth(token));
        }).catch(() => {});
      },
      onClose: (info) => {
        if (!liveOwner(run, seq)) return;
        if (!attached) {
          earlyFailure = Object.assign(new Error('Live connection closed during setup.'), { code: info?.closing?.code || TERMINAL_SOCKET_CODES[info?.code] || 'LIVE_CLOSED' });
          connectionAbort.abort();
          return;
        }
        void connectionLost(run, seq, info);
      },
      onError: () => {},
    };
    // A provider can emit buffered transcript/tool/audio frames immediately
    // after ready, before the awaiting connect() continuation attaches the socket.
    // Keep their order and a strict capacity; never begin a tool for a closed setup.
    const wrapped = Object.fromEntries(Object.entries(handlers).map(([name,fn])=>[name,name==='onClose'?fn:(...args)=>{
      if(!liveOwner(run,seq)||earlyFailure)return;
      if(attached)return fn(...args);
      let size=0;
      try { size=ArrayBuffer.isView(args[0])?args[0].byteLength:Buffer.byteLength(JSON.stringify(args)); } catch { size=2*1024*1024; }
      if(earlyFrames.length>=128||earlyBytes+size>2*1024*1024){
        earlyFailure=new Error('Too much Live output during setup.');connectionAbort.abort();return;
      }
      earlyFrames.push([fn,args]);earlyBytes+=size;
    }]));
    let session;
    try { session=await connect({...wrapped,signal:connectionAbort.signal,onStartupWaiting:()=>{
      if (!liveOwner(run,seq) || earlyFailure) return;
      run.startupWaiting=true;
      publish(run);
    }}); }
    catch(err){throw earlyFailure||err;}
    finally { if(run.connectController===connectionAbort)run.connectController=null; }
    if (!liveOwner(run,seq)) {
      safe(() => session.close());
      return null;
    }
    if(earlyFailure){safe(()=>session.close());throw earlyFailure;}
    run.session = session;
    run.audioStreamOpen = false; // New provider socket, no microphone data sent yet.
    run.startupWaiting=false;
    run.sessionSeq = seq;
    run.reconnecting=false;
    attached=true;
    for(const [fn,args] of earlyFrames){if(!liveOwner(run,seq))break;fn(...args);}
    return session;
  }

  function handleToolCall(run, seq, frame) {
    const key = `${seq}:${frame.call_id}`;
    if (run.received.has(key) || run.cancelled.has(key)) return;
    run.received.add(key);
    if(sharedMode){
      // Negotiated flow_workflow responses are exact status-only frames; user-facing notices stay local.
      const reply=status=>{if(live(run,seq)&&ownerCurrent()&&run.session&&!run.sent.has(key)){run.sent.add(key);safe(()=>run.session.sendToolResult(frame.call_id,frame.name,{status}));}};
      if(run.fileDiscussion){
        if(ownerCurrent())say({type:'notice',chatId:run.chatId,message:'Tools and file generation are disabled during private file discussion. Exit file discussion first to generate files or use connected apps.'});
        return reply('not_run');
      }
      if(frame.name!=='flow_workflow'||!frame.args||typeof frame.args!=='object'||Array.isArray(frame.args)||Object.keys(frame.args).length)return reply('not_run');
      // A provider invocation observes the host decision. It never authorizes a second action.
      const respond=()=>{if(run.cancelled.has(key))return;if(run.workflow&&run.workflow.epoch===run.userRequestEpoch)return reply('started');
        if(run.nativeDecision==='shared')return reply('busy');return reply('not_run');};
      if(explicitPublicSpeech(run))return respond();
      run.inflightCalls.add(key);
      void waitForPublicProof(run,key,{allowPublicActivityProof:true,allowManualPublicReview:false}).then(proof=>{
        if(!live(run,seq)||run.cancelled.has(key))return;
        if(!proof||proof.epoch!==run.userRequestEpoch||!explicitPublicSpeech(run))return reply('not_run');respond();
      }).finally(()=>{run.inflightCalls.delete(key);if(live(run,seq)&&run.turnCompletePending&&!run.inflightCalls.size)completeTurn(run);});
      return;
    }
    run.hadNativeTools=true;run.handoffBlocked=true;run.artifactHistory=[];
    if(run.fileDiscussion){if(run.session){safe(()=>run.session.sendToolResult(frame.call_id,frame.name,{status:'not_run',outcome:'not_done',confirmed:false,message:'Tools are disabled during private file discussion. Exit file discussion to resume normal tools.'}));run.sent.add(key);}return;}
    // Tool calls during a new activity whose old model boundary has not yet
    // arrived cannot safely be attributed to the new speaker request.
    if(run.oldTurnBoundaryPending){
      if(run.session){safe(()=>run.session.sendToolResult(frame.call_id,frame.name,{status:'not_run',outcome:'not_done',confirmed:false,message:'The spoken turn changed. Repeat the completed request.'}));run.sent.add(key);}
      return;
    }
    run.inflightCalls.add(key);
    const dispatch=(proof)=>{
      if(!proof && frame.name==='composio_propose_action' && !run.finalUserRequest &&
        currentActivityProof(run)) proof=run.activityProof;
      const epoch=proof?.epoch??run.userRequestEpoch;
      const authorization={connectionSeq:seq,turnEpoch:epoch,text:proof?.text??run.finalUserRequest,
        hasUserInput:!!(proof?.text||run.finalUserRequest||run.caption.input?.final||run.caption.input?.interim),previousText:frame.name==='web_search'?(run.previousPublicRequest||run.previousFinalUserRequest):run.previousFinalUserRequest,
        isCurrent:()=>live(run,seq)&&run.userRequestEpoch===epoch&&(proof?.manual===true||(proof?.activity===true?(currentActivityProof(run,proof)||(explicitPublicSpeech(run)&&run.finalUserRequest===proof.text)):explicitPublicSpeech(run)))};
      try{return Promise.resolve(delegate.call({id:frame.call_id,name:frame.name,args:frame.args},authorization));}
      catch{return Promise.resolve({status:'error',outcome:'error',confirmed:false,message:'The Live tool could not be handled.'});}
    };
    // Composio catalogue discovery needs genuine finalized user speech too.
    // Provider boundaries must exactly cover stable transcript offsets. Never use public review for apps.
    // The subsequent proposal still follows its own exact approval checks.
    const waitForDiscovery=frame.name==='composio_search'&&!explicitPublicSpeech(run);
    const responsePromise=waitForDiscovery?waitForPublicProof(run,key,{allowPublicActivityProof:true,allowManualPublicReview:false}).then(proof=>{
      if(!proof||proof.manual||!live(run,seq)||run.cancelled.has(key)||run.userRequestEpoch!==proof.epoch||
        (proof.activity?!currentActivityProof(run,proof):!explicitPublicSpeech(run)||run.finalUserRequest!==proof.text)||(delegate.isCurrentOwner&&!delegate.isCurrentOwner()))
        return {status:'not_run',outcome:'not_done',confirmed:false,message:'No completed spoken app request was available. Ask the user to repeat the app request; no app discovery or action was run.'};
      return dispatch(proof);
    }):frame.name==='web_search'&&!explicitPublicSpeech(run)?waitForPublicProof(run,key).then(proof=>{
      if(!proof||!live(run,seq)||run.cancelled.has(key)||run.userRequestEpoch!==proof.epoch)
        return {status:'not_run',outcome:'not_done',confirmed:false,message:'No completed public spoken request was available. Ask the user to repeat the public search; no private or model-generated query was sent.'};
      return dispatch(proof);
    }):dispatch(null);
    void responsePromise.catch(()=>({status:'error',outcome:'error',confirmed:false,message:'The Live tool could not be handled.'})).then((response) => {
      if (cur !== run || run.ended || (delegate.isCurrentOwner && !delegate.isCurrentOwner())) return;
      if (run.cancelled.has(key)) { if(['unknown','done','started'].includes(response?.outcome)) stashLate(run,response); if(!delegate.pendingCount())stopProgress(run,true); publish(run); return; }
      if (run.sent.has(key)) return;
      if (run.seq === seq && run.session) {
        try {
          run.session.sendToolResult(frame.call_id, frame.name, response);
          run.sent.add(key);
          if (!delegate.pendingCount()) stopProgress(run, true);
          publish(run);
          return;
        } catch {
          // The socket is closing. The outcome waits for the next session as a short note.
        }
      }
      // That session is gone. A tool result for an unknown id would close the new one, so send a fixed note instead.
      run.sent.add(key);
      if (!delegate.pendingCount()) stopProgress(run, true);
      stashLate(run, response);
      publish(run);
    }).finally(()=>{
      run.inflightCalls.delete(key);
      if(live(run,seq)&&run.turnCompletePending&&!run.inflightCalls.size&&!explicitPublicSpeech(run)&&!currentActivityProof(run))completeTurn(run);
    });
    publish(run);
  }

  function stashLate(run, response) {
    const note = lateNote(response);
    if (!note) return;
    say({ type: 'notice', message: note.replace(/^Flow update: /, '') });
  }

  async function connectionLost(run, seq, info, exitDiscussion=false) {
    if (run.reconnecting || !live(run, seq)) return;
    const code = String(info?.closing?.code || TERMINAL_SOCKET_CODES[info?.code] || '');
    cancelDocument(run);
    run.artifactHistory=[];run.artifactRequested=false;run.hadNativeTools=false;
    run.seq++; // invalidate old socket callbacks immediately, before backoff
    run.audioStreamOpen = false;
    settleAttachment(run,{ok:false,error:'The file delivery could not be confirmed. It was not retried.'});
    if(run.fileDiscussion&&!exitDiscussion){
      // A private file is never replayed on another session. Only expose stable
      // gateway categories, never a raw socket/provider reason or file contents.
      const suffix=code==='INVALID_FRAME'||code==='FRAME_TOO_LARGE'?' The gateway rejected a message.':code==='UPSTREAM_FAILED'?' The voice provider connection failed.':code==='IDLE_TIMEOUT'?' The call was idle too long.':code==='RATE_LIMITED'?' The gateway rate limit was reached.':'';
      return void end('file-connection-lost','File discussion disconnected.'+suffix+' Flow did not retain the attachment or retry it. Start a new call.');
    }
    if(exitDiscussion){run.fileDiscussion=false;delegate.endAll();delegate.begin(run.chatId);}
    cancelProofWaits(run);clearActivityProof(run);run.inflightCalls.clear();run.turnCompletePending=false;run.oldTurnBoundaryPending=false;run.lastVoiceOffset=-1;run.orderedCarryUnsafe=false;
    run.session = null;
    stopProgress(run, true);
    run.caption = { input: null, output: null };
    run.completedOutput=[];run.committedThisTurn.clear();run.dropHistoryOutput=false;
    run.userRequestEpoch++;
    run.finalUserRequest = '';
    run.previousFinalUserRequest = '';run.previousPublicRequest='';run.manualPublicRequest='';
    safe(() => audio.flush());
    run.speaking = false;
    run.dropOutput = false;
    // Reviews still open belong to a session that can no longer answer. Close them, nothing is sent.
    delegate.cancelReviews();
    delegate.cancelActive?.();
    if (TERMINAL_CODES.has(code)) {
      const limitErr = code === 'QUOTA_EXCEEDED'
        ? { code, status: 429, ...(TERMINAL_CODES.has(code) && ['concurrent','quota','recovering'].includes(info?.closing?.limit_reason) ? { liveLimitReason: info.closing.limit_reason } : {}) }
        : { code };
      const message = code === 'SESSION_LIMIT' ? MSG.limit
        : ['RATE_LIMITED','QUOTA_EXCEEDED'].includes(code) ? friendlyError(limitErr)
        : code === 'IDLE_TIMEOUT' ? 'Live Voice timed out after inactivity. Start it again.'
        : code === 'TOKEN_EXPIRED' ? friendlyError({ code: 'UNAUTHORIZED' })
        : MSG.lost;
      return void end(code.toLowerCase(), message);
    }
    run.nativeDecision='await';run.pendingNativeAudio=[]; // Keep duplicate-final fence across a reconnect.
    run.reconnecting = true;
    publish(run);
    for (const delay of retryDelaysMs) {
      await sleep(delay);
      if (cur !== run || run.ended) return;
      if (!isGateOn() || !isSignedIn()) return void end('gate-or-auth', !isSignedIn() ? MSG.signedOut : MSG.off);
      try {
        const session = await openSession(run);
        if (!session || run.session!==session) return;
        run.reconnecting = false;
        publish(run, { force: true });
        return;
      } catch (err) {
        if (cur !== run || run.ended) return;
        if ([401,403,429].includes(Number(err?.status))||TERMINAL_CODES.has(err?.code)||err?.code==='SERVICE_STARTING') return void end('reconnect-refused',friendlyError(err));
      }
    }
    if (cur === run && !run.ended) void end('connection-lost', MSG.lost);
  }

  async function start(conversationId,history) {
    revokeDraftTransfer();
    if(conversationId!=null&&(typeof conversationId!=='string'||!conversationIdPattern.test(conversationId)))return {ok:false,error:'Invalid Live Voice conversation.'};
    // A regular release can be awaited; a still-pending microphone startup
    // must complete before a new capture is accepted.
    if (closing && closingDuringStartup) return { ok: false, error: MSG.busy };
    if (closing) await closing;
    if (cur) return { ok: false, error: MSG.busy };
    if (!isGateOn()) return { ok: false, error: MSG.off };
    if (!isSignedIn()) return { ok: false, error: MSG.signedOut };
    const run = cur = {
      chatId: newChatId(), conversationId:conversationId||require('node:crypto').randomUUID(), seq: 0, session: null, ended: false, muted: false, speaking: false, dropOutput: false,
      reconnecting: false, sent: new Set(), cancelled: new Set(), received: new Set(), tick: null, stopping: null,
      caption: { input: null, output: null }, captionId: 0, publicProofWaits:new Map(), publicActivity:null, activityProof:null, activityTimer:null, lastVoiceOffset:-1, turnCompletePending:false, oldTurnBoundaryPending:false, orderedCarryUnsafe:false, inflightCalls:new Set(), completedOutput:[], committedThisTurn:new Set(), dropHistoryOutput:false, userRequestEpoch: 0, finalUserRequest: '', previousFinalUserRequest: '', previousPublicRequest:'', manualPublicRequest:'',
      fileDiscussion:false, attachmentPending:null, audioStreamOpen:false,
      artifactHistory:[],artifactInput:'',artifactRequested:false,hadNativeTools:false,document:null,
      sharedHistory:safeHistory(history),sharedSpeechSafe:!(Array.isArray(history)&&history.length),sharedUsed:!!(Array.isArray(history)&&history.length),workflow:null,workflowSpeech:null,workflowPlaying:false,nativeDecision:'await',lastSharedEpoch:-1,lastSharedFinal:null,pendingNativeAudio:[],
      progressLabel: '', progressTimer: null, progressAbort: null, progressPlaying: false, lastProgressAt: -Infinity, lastProgressLabel: '', progressRepeats: 0, lastInputAt: -Infinity,
    };
    lastEmitted = '';
    owned.add(run.chatId);
    if (owned.size > 20) owned.delete(owned.values().next().value);
    delegate.begin(run.chatId);
    publish(run, { force: true });

    // The microphone first. A denied or busy mic must not open a billed session.
    let started;
    try {
      run.audioStartPending=true;
      run.audioStartPromise=Promise.resolve().then(()=>!ownerCurrent()?{ok:false,error:MSG.signedOut}:audio.start((chunk) => {
        if (cur !== run || run.ended || run.muted || !run.session || run.attachmentPending) return;
        if(!ownerCurrent()){void finish(run,'Account changed. Live Voice ended.');return;}
        safe(() => { run.session.sendAudio(chunk); run.audioStreamOpen=true; });
      })).finally(()=>{run.audioStartPending=false;});
      started=await run.audioStartPromise;
    } catch (err) {
      started = { ok: false, error: String(err?.message || 'Microphone unavailable') };
    }
    if (!started?.ok) {
      await finish(run, '');
      return { ok: false, error: started?.error || 'Microphone unavailable', micDenied: started?.code === 'mic_denied' };
    }
    if (run.ended) { await run.stopping; return { ok: false, error: MSG.start }; }

    try {
      const session = await openSession(run);
      if (!session) { const cancelled=run.ended; await finish(run, ''); return cancelled ? { ok: false, cancelled: true } : { ok: false, error: MSG.start }; }
    } catch (err) {
      if (run.ended) { await run.stopping; return { ok:false, cancelled:true }; }
      const message = friendlyError(err);
      await finish(run, message);
      return { ok: false, error: message };
    }
    run.tick = setTick(() => {
      if (cur !== run || !run.session) return;
      if(!ownerCurrent()){void finish(run,'Account changed. Live Voice ended.');return;}
      safe(() => run.session.ping());
    }, keepAliveMs);
    run.tick?.unref?.();
    publish(run, { force: true });
    return { ok: true, chatId: run.chatId, conversationId:run.conversationId };
  }

  // Idempotent. Resolves after the microphone and speaker are released.
  function finish(run, message) {
    if (run.stopping) return run.stopping;
    cancelDocument(run);
    run.ended = true;
    settleAttachment(run,{ok:false,error:'The call ended before file delivery could be confirmed.'});
    cancelProofWaits(run);clearActivityProof(run);
    if (cur === run) cur = null;
    if (run.tick) clearTick(run.tick);
    run.connectController?.abort();
    stopProgress(run, true);
    delegate.endAll();
    const session = run.session;
    run.session = null;
    run.speaking = false;
    if (session) safe(() => session.close());
    safe(() => audio.flush());
    const startupPending=run.audioStartPending?run.audioStartPromise:null;
    closingDuringStartup=!!startupPending;
    run.stopping = Promise.resolve().then(() => audio.stop()).catch(() => {}).then(async()=>{
      if(startupPending){await startupPending.catch(()=>{});await Promise.resolve().then(()=>audio.stop()).catch(()=>{});}
    }).then(() => {
      if(closing===run.stopping){closing=null;closingDuringStartup=false;}
      lastEmitted = '';
      say({ type: 'state', state: 'idle', muted: false, busy: false, chatId: run.chatId, ...(message ? { message } : {}) });
    });
    closing=run.stopping;
    return run.stopping;
  }

  function end(reason, message = '') {
    revokeDraftTransfer();
    void reason;
    const run = cur;
    if (!run) return closing || Promise.resolve();
    return finish(run, message);
  }

  // Gemini audioStreamEnd terminates an active microphone stream. Muting already
  // flushes it; sending a second terminator before the file is unnecessary.
  function endActiveAudio(run){
    if(!run.session||!run.audioStreamOpen)return;
    run.session.sendAudioEnd();run.audioStreamOpen=false;
  }
  function settleAttachment(run,result){const pending=run.attachmentPending;if(!pending)return;clearTimeout(pending.timer);run.attachmentPending=null;if(result?.ok!==true)run.handoffBlocked=true;pending.resolve(result);if(cur===run&&!run.ended)publish(run);}
  function attachFile(payload){
    const run=cur;
    if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(k=>!['chatId','item'].includes(k)))return Promise.resolve({ok:false,error:'Invalid attachment request.'});
    if(!run||run.ended||!isSignedIn()||(delegate.isCurrentOwner&&!delegate.isCurrentOwner())||payload?.chatId!==run.chatId||!run.session?.fileAttachment)return Promise.resolve({ok:false,error:'Live file attachments are not available in this call.'});
    if(run.attachmentPending||computeState(run)!=='listening'||run.caption.input||run.inflightCalls.size||run.publicProofWaits.size||busy(run))return Promise.resolve({ok:false,error:'Wait until Flow finishes speaking or working, then send the file.'});
    let item;try{item=require('./live-voice-attachment').validate(payload.item);}catch(error){return Promise.resolve({ok:false,error:error.message});}
    run.artifactHistory=[];run.artifactRequested=false;run.hadNativeTools=false;run.sharedSpeechSafe=false;
    run.fileDiscussion=true;run.completedOutput=[];run.committedThisTurn.clear();run.caption={input:null,output:null};run.userRequestEpoch++;run.finalUserRequest='';run.previousFinalUserRequest='';run.previousPublicRequest='';run.manualPublicRequest='';clearActivityProof(run);cancelProofWaits(run);
    return new Promise(resolve=>{const id=require('node:crypto').randomUUID();const timer=setTimeout(()=>settleAttachment(run,{ok:false,error:'File delivery could not be confirmed. Exit file discussion before retrying.'}),10000);timer.unref?.();run.attachmentPending={id,resolve,timer};publish(run);
      try{endActiveAudio(run);run.session.sendAttachment(id,item);}catch{settleAttachment(run,{ok:false,error:'File delivery could not be confirmed. Exit file discussion before retrying.'});}
    });
  }
  async function exitFileDiscussion(chatId){const run=cur;if(!run||run.ended||run.chatId!==chatId||!run.fileDiscussion||run.attachmentPending||!run.session||!isSignedIn()||(delegate.isCurrentOwner&&!delegate.isCurrentOwner()))return {ok:false,error:'File discussion is not available.'};
    const session=run.session,seq=run.seq;const task=connectionLost(run,seq,{},true);safe(()=>session.close());await task;return {ok:cur===run&&!run.ended&&!!run.session&&!run.fileDiscussion};}
  function interrupt() {
    revokeDraftTransfer();
    const run = cur;
    if (!run || run.ended) return false;
    run.handoffBlocked=true;
    cancelDocument(run);
    stopProgress(run);
    run.lastInputAt = now();
    cancelProofWaits(run);clearActivityProof(run);run.inflightCalls.clear();run.turnCompletePending=false;run.oldTurnBoundaryPending=false;
    delegate.cancelActive?.();
    run.userRequestEpoch++;
    run.finalUserRequest = '';
    run.previousFinalUserRequest = '';run.previousPublicRequest='';run.manualPublicRequest='';
    safe(() => audio.flush());
    // The model may still be sending this reply. Ignore it until the turn ends or the user speaks.
    discardUnfinishedHistory(run);
    run.dropOutput = run.speaking || run.dropOutput;
    run.speaking = false;
    publish(run);
    return true;
  }

  function setMuted(muted) {
    const run = cur;
    if (!run || run.ended) return false;
    const next = muted === true;
    if (run.muted === next) return true;
    run.muted = next;
    if(next&&sharedMode){cancelWorkflowSpeech(run);stopProgress(run);}
    safe(() => audio.setMuted(next));
    // Tell the model the user stopped talking, so words said just before muting are not left hanging.
    if (next && run.session) safe(() => endActiveAudio(run));
    publish(run);
    return true;
  }

  function onPlaybackIdle() {
    const run = cur;
    if (!run || run.ended || (!run.speaking && !run.progressPlaying)) return;
    run.progressPlaying = false;
    run.workflowPlaying=false;
    run.speaking = false;
    publish(run);
    if (busy(run)) scheduleProgress(run);
  }

  // Called when an approval card opens or closes, so the state line follows the review.
  function refresh() {
    if (cur && !cur.ended) {
      if(!ownerCurrent()){void finish(cur,'Account changed. Live Voice ended.');return;}
      if (delegate.awaitingReview() > 0 || workflowReviewCount(cur.chatId)>0) reportProgress(cur.chatId, 'Waiting for your approval');
      publish(cur);
    }
  }

  // True for every chat ID this service created, including a call that just ended, so its cards still close in the UI.
  const owns = (chatId) => owned.has(String(chatId));
  const active = () => !!cur && !cur.ended;
  const audioBusy = () => active() || !!closing;
  const snapshot = () => (cur ? { state: computeState(cur), muted: cur.muted, busy: busy(cur), chatId: cur.chatId, conversationId:cur.conversationId, fileAttachment:cur.session?.fileAttachment===true, fileDiscussion:cur.fileDiscussion===true,attachmentPending:!!cur.attachmentPending,draftHandoff:draftOffer(cur) } : { state: 'idle', muted: false, busy: false, chatId: '' });

  return { start, end, interrupt, readChatDraft, isChatDraftCurrent, endForChatDraft, setMuted, attachFile, exitFileDiscussion, confirmPublicProof, onPlaybackIdle, refresh, reportProgress, reportSkill, owns, active, audioBusy, snapshot };
}

module.exports = { STATES, MSG, friendlyError, createLiveVoice };
