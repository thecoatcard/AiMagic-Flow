'use strict';

// Live Voice wiring for the main process (plan phase 3). Builds the orchestrator from the real pieces and registers the
// `voice:` IPC channels. Spoken app requests use the SAME composio tools and approvals as text chat (flow-composio-tools.js,
// flow-approvals.js), keyed by the voice chat ID and the actual finalized user transcript.

const { NAMES: VOICE_TOOLS, createNativeVoiceTools } = require('./flow-live-tools');
const { createLiveVoice } = require('./flow-live-voice');
const { synthesizeProgress } = require('./flow-progress-policy');
const {createNativeActivityHistory}=require('./flow-native-activity');
const { createControlStartTool } = require('./flow-control-tool');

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
  shouldUseWorkflow,
  speakWorkflow,
  workflowReviewCount,
  getWorkflowTools,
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
  const nativeActivity=createNativeActivityHistory({isCurrent:isOwnerCurrent,persist:(lease,scope,event)=>persistHistoryEvent?.(lease,scope,event)});
  const service = createLiveVoice({
    delegate,
    generateDocument,
    runWorkflow,
    shouldUseWorkflow,
    speakWorkflow,
    workflowReviewCount,
    isGateOn: () => gates.isOn('liveVoice'),
    isSignedIn: () => !!hasAuth(),
    refreshToken,
    retryDelaysMs,
    synthesizeProgress: progressSynthesizer,
    manualPublicReview:true,
    ...progressTiming,
    emit: (event) => {
      if(persistHistoryEvent&&['transcript-committed','document-ready'].includes(event?.type)){
        const scope=service.snapshot();
        if(!historyLease||!isOwnerCurrent(historyLease)||scope.chatId!==event.chatId)return;
        try{const receipt=persistHistoryEvent(historyLease,scope,event);if(receipt&&event.type==='transcript-committed')nativeActivity.observe(historyLease,scope,event);send('voice:event',{...event,history:receipt});}
        catch{send('voice:event',{...event,historyUnavailable:true});}
      }else if(event?.type==='tool-turn-complete'){try{const receipt=nativeActivity.observe(historyLease,service.snapshot(),event);send('voice:event',receipt?{...event,history:receipt}:event);}catch{send('voice:event',{...event,historyUnavailable:true});}}else{if(event?.type==='state'&&event.state==='idle')nativeActivity.reset();send('voice:event',event);}
    },
    connect: async (handlers) => {
      const auth = getAuth();
      if (!auth) throw Object.assign(new Error('Sign in to AiMagic first.'), { status: 401, code: 'UNAUTHORIZED' });
      const tools=typeof runWorkflow==='function'?(getWorkflowTools?await getWorkflowTools(auth,handlers.signal):['flow_workflow']):delegate.enabledNames();
      return createLiveSession({
        gatewayUrl: auth.gatewayUrl,
        accessToken: auth.accessToken,
        installationId: auth.installationId,
        onUnauthorizedRefresh: auth.onUnauthorizedRefresh,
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
  const startOwned=(conversationId,history)=>{nativeActivity.reset();historyLease=captureOwner();return service.start(conversationId,history);};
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
    fail: (message) => service.end('mic-failure', message || 'The microphone stopped. Live Voice ended.'),
    bindWindow,
    active: () => service.active(),
    audioBusy: () => service.audioBusy(),
  };
}

module.exports = { VOICE_TOOLS, createLiveVoiceService };
