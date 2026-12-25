'use strict';

// Live Voice wiring for the main process (plan phase 3). Builds the orchestrator from the real pieces and registers the
// `voice:` IPC channels. Spoken app requests use the SAME composio tools and approvals as text chat (flow-composio-tools.js,
// flow-approvals.js), keyed by the voice chat ID and the actual finalized user transcript.

const { NAMES: VOICE_TOOLS, createNativeVoiceTools } = require('./flow-live-tools');
const { createLiveVoice } = require('./flow-live-voice');
const { synthesizeProgress } = require('./flow-progress-policy');
const {createNativeActivityHistory}=require('./flow-native-activity');
const { createControlStartTool } = require('./flow-control-tool');
const {voiceIdentity}=require('./flow-voice-contract');

function createLiveVoiceService({
  ipcMain,
  fromMainWindow,
  getEngine,
  isOwnerRevisionCurrent=()=>false,
  captureOwner=()=>null,isOwnerCurrent=()=>false,persistHistoryEvent=null,
  beforeAudioStart = () => {},
  gates,
  approvals,
  composioTools,
  getAuth,
  hasAuth,
  refreshToken,
  createLiveSession,
  send,
  searchPublic,
  controlStart,
  controlTool = null,
  getAccount = () => 'local',
  getGeneration = () => 0,
  retryDelaysMs,
  progressSpeech = null,
  progressTiming = {},
  newsResearch,
  skillHint,
  generateDocument,
  runWorkflow,
  prepareWorkflow,
  verifyWorkflowTerminal,
  loadVoiceHistory,
  shouldUseWorkflow,
  speakWorkflow,
  workflowReviewCount,
  getWorkflowTools,
  onDraftRevoked,
}) {
  const engine = () => getEngine?.() || null;
  const progressSynthesizer = progressSpeech || ((phrase,signal) => synthesizeProgress(phrase,signal,{
    gateway: (text,abort) => engine()?.synthesizeSpeechClip?.(text,abort),
  }));
  // Direct Live function orchestration; no secondary chat generation or
  // model-generated request string is used to authorize local actions.
  const control = controlTool || createControlStartTool({ gates, controlStart, getAccount, requestApproval: (r) => approvals.request(r) });
  const delegate = createNativeVoiceTools({
    gates, approvals, composioTools, control, hasAuth, getAccount, getGeneration, searchPublic, newsResearch, skillHint,
    onActivity: (chatId,message) => service.reportProgress(chatId,message),
    onSkill: (chatId,label) => service.reportSkill(chatId,label),
    onToolEvent: (chatId,event) => {const e={...event,chatId};try{nativeActivity.observe(historyLease,service.snapshot(),e);}catch{}send('voice:event',e);},
  });
  let historyLease=null;
  const shared=typeof runWorkflow==='function',preparedOwners=new WeakMap();
  const preparedCurrent=p=>!!p&&isOwnerCurrent(preparedOwners.get(p));
  const currentLease=lease=>!!lease&&historyLease===lease&&isOwnerCurrent(lease)&&!!hasAuth();
  const refreshOwned=async(lease,signal)=>{
    if(typeof refreshToken!=='function'||!currentLease(lease)||signal?.aborted)return null;
    const refreshed=await refreshToken(lease);
    return currentLease(lease)&&!signal?.aborted?refreshed:null;
  };
  const nativeActivity=createNativeActivityHistory({isCurrent:isOwnerCurrent,persist:(lease,scope,event)=>persistHistoryEvent?.(lease,scope,event)});
  const service = createLiveVoice({
    delegate,
    generateDocument,
    runWorkflow,
    isOwnerScopeCurrent:()=>!shared||isOwnerCurrent(historyLease),
    isPreparedCurrent:preparedCurrent,
    verifyWorkflowTerminal:(prepared,channel,value)=>preparedCurrent(prepared)&&verifyWorkflowTerminal?.(prepared,channel,value,preparedOwners.get(prepared))===true,
    prepareWorkflow:input=>{
      const lease=historyLease,row=input.historyReceipt?.row,scope=service.snapshot();
      if(!isOwnerCurrent(lease)||scope.chatId!==input.voiceChatId||scope.conversationId!==input.conversationId||row?.voiceCommit!==input.voiceChatId+':input:'+input.finalizedEventId||row.voiceTurn!==input.voiceChatId+':'+input.turnId||row.text!==input.text)throw Error('Finalized voice receipt unavailable.');
      const prepared=prepareWorkflow?.({...input,lease});
      const identity=voiceIdentity(prepared?.identity,{ownerRevision:lease.epoch,conversationId:input.conversationId,voiceChatId:input.voiceChatId,turnId:input.turnId,finalizedEventId:input.finalizedEventId,userMessageId:row.id});
      if(!identity||!prepared.binding||!Object.isFrozen(prepared)||!Object.isFrozen(prepared.identity)||!Object.isFrozen(prepared.binding)||!isOwnerCurrent(lease))throw Error('Protected voice preparation unavailable.');
      // The host registers the original opaque object in its private WeakMap.
      // Never clone or reconstruct the one-shot capability; the checked identity
      // is separately copied for renderer events by the voice runtime.
      preparedOwners.set(prepared,lease);return prepared;
    },
    shouldUseWorkflow,
    speakWorkflow,
    workflowReviewCount,
    onDraftRevoked,
    isGateOn: () => gates.isOn('liveVoice'),
    isSignedIn: () => !!hasAuth(),
    refreshToken: shared?()=>refreshOwned(historyLease):refreshToken,
    retryDelaysMs,
    synthesizeProgress: progressSynthesizer,
    manualPublicReview:true,
    ...progressTiming,
    emit: (event) => {
      if(persistHistoryEvent&&['transcript-committed','document-ready'].includes(event?.type)){
        const scope=service.snapshot();
        if(!historyLease||!isOwnerCurrent(historyLease)||scope.chatId!==event.chatId)return;
        try{const receipt=persistHistoryEvent(historyLease,scope,event);if(receipt&&event.type==='transcript-committed')nativeActivity.observe(historyLease,scope,event);send('voice:event',{...event,history:receipt});return receipt;}
        catch{send('voice:event',{...event,historyUnavailable:true});return null;}
      }else if(event?.type==='tool-turn-complete'){try{const receipt=nativeActivity.observe(historyLease,service.snapshot(),event);send('voice:event',receipt?{...event,history:receipt}:event);}catch{send('voice:event',{...event,historyUnavailable:true});}}else{if(event?.type==='state'&&event.state==='idle')nativeActivity.reset();send('voice:event',event);}
    },
    connect: async (handlers) => {
      const lease=historyLease;
      if(shared&&!isOwnerCurrent(lease))throw Error('Protected voice account changed.');
      const rawAuth = getAuth();
      if (!rawAuth) throw Object.assign(new Error('Sign in to AiMagic first.'), { status: 401, code: 'UNAUTHORIZED' });
      const auth=shared?{...rawAuth,isCurrent:()=>currentLease(lease)&&!handlers.signal?.aborted,onUnauthorizedRefresh:()=>refreshOwned(lease,handlers.signal)}:rawAuth;
      const tools=shared?(getWorkflowTools?await getWorkflowTools(auth,handlers.signal):['flow_workflow']):delegate.enabledNames();
      if(shared&&(!isOwnerCurrent(lease)||historyLease!==lease||handlers.signal?.aborted))throw Error('Protected voice account changed.');
      return createLiveSession({
        gatewayUrl: auth.gatewayUrl,
        accessToken: auth.accessToken,
        installationId: auth.installationId,
        onUnauthorizedRefresh:auth.onUnauthorizedRefresh,isCurrent:auth.isCurrent,
        operation: 'flow_voice',
        model: 'live_voice',
        tools,
        ...handlers,
      });
    },
    audio: {
      start: (onChunk) => { beforeAudioStart(); return engine()?.startLiveVoice(onChunk) ?? Promise.resolve({ ok: false, error: 'Voice engine is not ready.' }); },
      stop: () => engine()?.stopLiveVoice() ?? Promise.resolve(),
      play: (bytes) => engine()?.playLiveVoice(Buffer.from(bytes)),
      flush: () => engine()?.interruptLiveVoice(),
      setMuted: (muted) => engine()?.muteLiveVoice(muted),
    },
  });

  // Turning the gate off ends the call and releases the microphone. Apps and connections stay.
  gates.subscribe((name, on) => {
    if (name === 'liveVoice' && !on) void service.end('gate-off', 'Live Voice was turned off.');
  });

  const guard = (fn) => (e, ...args) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Not allowed.' };
    try { return fn(...args); } catch { return { ok: false, error: 'Live Voice request failed.' }; }
  };
  const startOwned=(conversationId,history)=>{
    if(shared&&service.active())return {ok:false,error:'Live Voice is already running.'};
    const lease=captureOwner();
    if(shared){
      if(!isOwnerCurrent(lease)||typeof prepareWorkflow!=='function'||typeof verifyWorkflowTerminal!=='function'||typeof loadVoiceHistory!=='function'||typeof persistHistoryEvent!=='function')return {ok:false,error:'Protected voice workflow is unavailable. No call was started.'};
      // Renderer context is deliberately ignored, including if it omits an
      // existing private conversation. Only the main owner-bound read is used.
      history=loadVoiceHistory(lease,conversationId);
      if(!Array.isArray(history)||!isOwnerCurrent(lease))return {ok:false,error:'Protected conversation history is unavailable. No call was started.'};
    }
    nativeActivity.reset();historyLease=lease;return service.start(conversationId,history);
  };
  ipcMain.handle('voice:start',guard((conversationId,history,ownerRevision)=>isOwnerRevisionCurrent(ownerRevision)?startOwned(conversationId,history):{ok:false,error:'Account identity changed or is unverified. Live Voice was not started.'}));
  ipcMain.handle('voice:end', guard(async () => { await service.end('user'); return { ok: true }; }));
  ipcMain.handle('voice:mute', guard((muted) => ({ ok: service.setMuted(muted === true) })));
  ipcMain.handle('voice:interrupt', guard(() => ({ ok: service.interrupt() })));
  ipcMain.handle('voice:state', guard(() => ({ ok: true, ...service.snapshot() })));
  ipcMain.handle('voice:public-query-review',guard(payload=>service.confirmPublicProof(payload)));
  ipcMain.handle('voice:attach-file',guard(payload=>service.attachFile(payload)));
  ipcMain.handle('voice:exit-file-discussion',guard(chatId=>service.exitFileDiscussion(chatId)));

  // The window went away or reloaded: nothing may keep listening.
  function bindWindow(win) {
    if (!win || win.isDestroyed?.() || !win.webContents) return;
    const end = () => void service.end('window-gone');
    win.webContents.on('render-process-gone', end);
    win.webContents.on('did-start-loading', end);
  }

  return {
    start: (conversationId,history) => startOwned(conversationId,history),
    end: (reason, message) => service.end(reason, message),
    owns: (chatId) => service.owns(chatId),
    refresh: () => service.refresh(),
    playbackIdle: () => service.onPlaybackIdle(),
    readChatDraft:(lease,request)=>currentLease(lease)&&request?.mode==='reselect'?service.readChatDraft(request):null,
    isChatDraftCurrent:(lease,identity,mode,phase)=>currentLease(lease)&&mode==='reselect'&&service.isChatDraftCurrent(identity,phase),
    endForChatDraft:async(lease,identity)=>currentLease(lease)&&await service.endForChatDraft(identity)&&currentLease(lease),

    fail: (message) => service.end('mic-failure', message || 'The microphone stopped. Live Voice ended.'),
    bindWindow,
    active: () => service.active(),
    audioBusy: () => service.audioBusy(),
  };
}

module.exports = { VOICE_TOOLS, createLiveVoiceService };
