const { contextBridge, ipcRenderer } = require('electron');

let privateRevision=null,privateRevisionKnown=false,privateRevisionSequence=0;
ipcRenderer.on('auth:session-changed',(_e,status)=>{const next=status?.privateStorageRevision??null;if(!privateRevisionKnown||next!==privateRevision){privateRevisionSequence++;trackedChatRequests.clear();}privateRevisionKnown=true;privateRevision=next;});
const initialPrivateRevision=()=>{
  if(privateRevisionKnown)return Promise.resolve(privateRevision);
  const sequence=privateRevisionSequence;
  return Promise.resolve(ipcRenderer.invoke('owner:revision')).then(value=>{
    if(sequence!==privateRevisionSequence)throw Error('Private storage session changed.');
    privateRevisionKnown=true;privateRevision=value??null;return privateRevision;
  });
};
const invokeOwned=async(channel,...args)=>{
  const sequence=privateRevisionSequence,revision=await initialPrivateRevision();
  if(sequence!==privateRevisionSequence)throw Error('Private storage session changed.');
  const result=await ipcRenderer.invoke(channel,revision,...args);
  if(sequence!==privateRevisionSequence)throw Error('Private storage session changed.');
  return result;
};
const invokeArtifact=async(channel,revision,...args)=>{const sequence=privateRevisionSequence,current=await initialPrivateRevision();if(sequence!==privateRevisionSequence||!Number.isSafeInteger(revision)||revision!==current)throw Error('Private storage session changed.');const result=await ipcRenderer.invoke(channel,...args,revision);if(sequence!==privateRevisionSequence)throw Error('Private storage session changed.');return result;};
const invokeTask=async(channel,p,fields)=>{
 const sequence=privateRevisionSequence,revision=await initialPrivateRevision();
 if(sequence!==privateRevisionSequence||!Number.isSafeInteger(p?.ownerRevision)||p.ownerRevision!==revision)throw Error('Private storage session changed.');
 const result=await ipcRenderer.invoke(channel,{...Object.fromEntries(fields.map(k=>[k,p[k]])),ownerRevision:revision});
 if(sequence!==privateRevisionSequence)throw Error('Private storage session changed.');return result;
};
const on = (ch, cb) => ipcRenderer.on(ch, (_e, p) => cb(p));
// Control, voice and connected apps share only identical pending device gate snapshots.
let pendingGates;
on('auth:session-changed', () => { pendingGates = null; });
function getGates() {
  if (pendingGates) return pendingGates;
  const read = ipcRenderer.invoke('gates:get').finally(() => {
    if (pendingGates === read) pendingGates = null;
  });
  pendingGates = read;
  return read;
}
// Exact main-owned event identity. A renderer can request a local run, but
// only a verified prepared request and host sequence can deliver its events.
const trackedChatRequests=new Map();
let onProtocolLoss=null;
const chatIdentityFields=['ownerRevision','chatId','runId','requestId','assistantMessageId','userMessageId'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const sameChatIdentity=(a,b)=>!!a&&!!b&&chatIdentityFields.every(k=>a[k]===b[k]);
function acceptChatPacket(channel,packet){
 const r=trackedChatRequests.get(packet?.requestId);
 if(!r||packet.channel!==channel||!sameChatIdentity(r.identity,packet)||packet.ownerRevision!==privateRevision||!Number.isSafeInteger(packet.seq)||packet.seq<=r.seq)return null;
 if(packet.seq!==r.seq+1){trackedChatRequests.delete(packet.requestId);ipcRenderer.send('chat:stop',r.identity);onProtocolLoss?.('Response event sequence was incomplete. Check protected history before retrying.',r.identity);return null;}
 r.seq=packet.seq;if(channel==='chat:done'||channel==='chat:error'||channel==='chat:artifact-paused')trackedChatRequests.delete(packet.requestId);
 return r;
}
const onChat=(channel,callback)=>on(channel,packet=>{if(acceptChatPacket(channel,packet))callback(packet.value,packet);});
const stopChat=target=>{
 if(!target||typeof target!=='object'||target.ownerRevision!==privateRevision||!Number.isSafeInteger(target.ownerRevision)||typeof target.requestId!=='string'||!uuid.test(target.requestId))return false;
 const r=trackedChatRequests.get(target.requestId);
 // Voice workflow identity originates in a separate trusted event; the host
 // independently verifies exact owner/run before cancelling either source.
 if(r&&!sameChatIdentity(r.identity,target)||!r&&target.source!=='voice')return false;
 if(target.abandon===true&&r)trackedChatRequests.delete(target.requestId);
 ipcRenderer.send('chat:stop',{...Object.fromEntries(chatIdentityFields.map(k=>[k,target[k]])),...(target.discardCheckpoint===true&&{discardCheckpoint:true})});return true;
};
function startTrackedChat(req,identity){
 if(!req||!identity||identity.ownerRevision!==privateRevision||req.ownerRevision!==privateRevision||trackedChatRequests.size||
    !['chatId','runId','assistantMessageId','userMessageId'].every(k=>typeof identity[k]==='string'&&uuid.test(identity[k])))return null;
 const requestId=globalThis.crypto?.randomUUID?.();if(!uuid.test(requestId??''))return null;
 const bound=Object.freeze({ownerRevision:identity.ownerRevision,chatId:identity.chatId,runId:identity.runId,requestId,assistantMessageId:identity.assistantMessageId,userMessageId:identity.userMessageId});
 trackedChatRequests.set(requestId,{identity:bound,seq:0});
 ipcRenderer.send('chat:start',{ownerRevision:req.ownerRevision,preparedId:req.preparedId,requestId});return requestId;
}
function startTrackedArtifactResume(card){
 if(!card||card.ownerRevision!==privateRevision||trackedChatRequests.size||!['chatId','runId','assistantMessageId','userMessageId','token'].every(k=>typeof card[k]==='string'&&uuid.test(card[k])))return null;
 const requestId=globalThis.crypto?.randomUUID?.();if(typeof requestId!=='string'||!uuid.test(requestId))return null;
 const identity=Object.freeze({ownerRevision:card.ownerRevision,chatId:card.chatId,runId:card.runId,requestId,assistantMessageId:card.assistantMessageId,userMessageId:card.userMessageId});
 trackedChatRequests.set(requestId,{identity,seq:0});ipcRenderer.send('history:artifact-resume',{card,requestId});return requestId;
}
contextBridge.exposeInMainWorld('api', {
  acceptDraftHandoff:packet=>{
    if(trackedChatRequests.size||!packet||packet.ownerRevision!==privateRevision)return Promise.resolve(false);
    return invokeArtifact('draft-handoff:accept',packet.ownerRevision,{v:packet.v,token:packet.token,ownerRevision:packet.ownerRevision,targetRevision:packet.targetRevision,empty:packet.empty});
  },
  requestVoiceDraftHandoff:packet=>invokeArtifact('draft-handoff:voice',packet?.ownerRevision,{v:packet?.v,sourceRef:packet?.sourceRef,sourceRevision:packet?.sourceRevision,mode:packet?.mode}),
  onDraftHandoffProbe:cb=>on('draft-handoff:probe',packet=>{if(!trackedChatRequests.size&&packet?.ownerRevision===privateRevision)cb(packet);}),
  onDraftHandoffDraft:cb=>on('draft-handoff:draft',packet=>{if(!trackedChatRequests.size&&packet?.ownerRevision===privateRevision)cb(packet);}),
  historyList:(revision,options)=>invokeArtifact('history:chat-list',revision,options),
  historyPage:(revision,id,options)=>invokeArtifact('history:chat-page',revision,id,options),
  historyCommit:(revision,op)=>invokeArtifact('history:chat-commit',revision,op),
  historyPrepare:(revision,request)=>invokeArtifact('history:chat-prepare',revision,request),
  historyRecover:(revision,request)=>invokeArtifact('history:chat-recover',revision,request),
  historyArtifactResumeCard:(revision,request)=>invokeArtifact('history:artifact-resume-card',revision,request),
  startArtifactResume:startTrackedArtifactResume,
  status: () => ipcRenderer.invoke('auth:status'),
  gatewayStatus: () => ipcRenderer.invoke('gateway:status'),
  requestOtp: (payload) => ipcRenderer.invoke('auth:request-otp', payload),
  verifyOtp: (payload) => ipcRenderer.invoke('auth:verify-otp', payload),
  logout: () => ipcRenderer.invoke('auth:logout'),
  getSessionStatus: () => ipcRenderer.invoke('auth:session-status'),
  getUsageSummary: params=>invokeTask('usage:summary',params,['from','to']),
  getUsageEvents: params=>invokeTask('usage:events',params,['limit']),
  getAnnouncements: () => ipcRenderer.invoke('announcements:list'),
  getReferrals: () => ipcRenderer.invoke('referrals:get'),
  giftReferral: (params) => ipcRenderer.invoke('referrals:gift', params),
  appsFeatured: p=>ipcRenderer.invoke('apps:featured',{refresh:p?.refresh===true,ownerRevision:p?.ownerRevision}),
  appsList: p=>ipcRenderer.invoke('apps:list',{search:p?.search,cursor:p?.cursor,refresh:p?.refresh===true,ownerRevision:p?.ownerRevision}),
  appsCapabilities: (ownerRevision,refresh)=>ipcRenderer.invoke('apps:capabilities',{ownerRevision,refresh:refresh===true}),
  appsConnect: (slug,ownerRevision)=>ipcRenderer.invoke('apps:connect',{slug,ownerRevision}),
  appsConnectionStatus: (handle,ownerRevision)=>ipcRenderer.invoke('apps:connection-status',{handle,ownerRevision}),
  appsConnectionCancel: (handle,ownerRevision)=>ipcRenderer.invoke('apps:connection-cancel',{handle,ownerRevision}),
  appsConnectionResume: (handle,ownerRevision)=>ipcRenderer.invoke('apps:connection-resume',{handle,ownerRevision}),
  appsDisconnect: (slug,ownerRevision)=>ipcRenderer.invoke('apps:disconnect',{slug,ownerRevision}),
  appsSetDisabled: (slug,disabled,ownerRevision)=>ipcRenderer.invoke('apps:set-disabled',{slug,disabled:disabled===true,ownerRevision}),
  approvalResolve: (id, decision, trust) => ipcRenderer.invoke('approval:resolve', { id, decision, trust: trust === true }),
  approvalPending: () => ipcRenderer.invoke('approval:pending'),
  autoApprovalStatus: () => ipcRenderer.invoke('approval:auto-status'),
  autoApprovalSet: (enabled) => ipcRenderer.invoke('approval:auto-set', enabled === true),
  onAutoApprovalStatus: (cb) => on('approval:auto-status', cb),
  onConsentBackdrop: (cb) => on('consent:backdrop', cb),
  onApproval: cb=>on('approval:event',evt=>{if(!evt)return;if(evt.runEnvelope&&acceptChatPacket('approval:event',evt.runEnvelope))cb(evt.runEnvelope.value,evt.runEnvelope);else if(!evt.requestId&&evt.kind==='control'&&/^(desktop|browser)\./.test(evt.operation))cb(evt);}),
  skills: {
    list: ownerRevision=>invokeArtifact('skills:list',ownerRevision),
    set: (p,ownerRevision)=>invokeArtifact('skills:set',ownerRevision,p),
    saveCustom:(p,ownerRevision)=>invokeArtifact('skills:custom-save',ownerRevision,p),
    editCustom:(p,ownerRevision)=>invokeArtifact('skills:custom-edit',ownerRevision,p),
    discardCustom:(p,ownerRevision)=>invokeArtifact('skills:custom-discard',ownerRevision,p),
  },
  tasks: {
    preview: p=>invokeTask('tasks:preview',p,['instruction','timezone']),
    capabilities:p=>invokeTask('tasks:capabilities',p,[]),
    verifyPreview:p=>invokeTask('tasks:verify-preview',p,['previewId','previewDigest']),
    create: p=>invokeTask('tasks:create',p,['previewId','previewDigest','confirmed','clientRequestId']),
    list: p=>invokeTask('tasks:list',p,[]),
    runs: p=>invokeTask('tasks:runs',p,['id']),
    pause: p=>invokeTask('tasks:pause',p,['id']),
    resume: p=>invokeTask('tasks:resume',p,['id']),
    deleteTask: p=>invokeTask('tasks:delete',p,['id','confirmed']),
    runNow: p=>invokeTask('tasks:run-now',p,['id','clientRequestId']),
    markRead: p=>invokeTask('tasks:mark-read',p,['id','runId']),
    reviewDevice: p=>invokeTask('tasks:review-device',p,['id','runId']),
    onUpdated: (cb) => on('tasks:updated',cb),
  },
  getGates,
  setGate: (name, on) => {
    pendingGates = null;
    const write = ipcRenderer.invoke('gates:set', name, on === true);
    return write.finally(() => { pendingGates = null; });
  },
  listFeedback: () => ipcRenderer.invoke('feedback:list'),
  sendFeedback: (params) => ipcRenderer.invoke('feedback:send', params),
  onSessionChanged: (cb) => on('auth:session-changed', cb),
  setWindowOpacity: (pct) => ipcRenderer.send('settings:window-opacity', pct),
  setToastOpacity: (pct) => ipcRenderer.send('settings:toast-opacity', pct),
  setTheme: (mode) => ipcRenderer.send('settings:theme', mode),
  capture: () => ipcRenderer.invoke('capture'),
  startChat: startTrackedChat,
  onChatProtocolLoss: cb=>{onProtocolLoss=cb;},
  onChatRejected: cb=>on('chat:rejected',packet=>{const r=trackedChatRequests.get(packet?.requestId);if(!r||packet.ownerRevision!==privateRevision||packet.ownerRevision!==r.identity.ownerRevision||packet.chatId!==undefined&&!sameChatIdentity(r.identity,packet))return;trackedChatRequests.delete(packet.requestId);cb(packet.message,r.identity);}),
  generateChatTitle:(prompt,ownerRevision)=>ipcRenderer.invoke('chat:generate-title',prompt,ownerRevision),
  stopChat,
  getActiveRuns: () => ipcRenderer.invoke('chat:active-runs'),
  readAloud:(id,text,ownerRevision)=>ipcRenderer.invoke('chat:read-aloud',{id,text,ownerRevision}),
  stopReadAloud: () => ipcRenderer.invoke('chat:stop-read-aloud'),
  onReadAloudEnded: (cb)=>on('chat:read-aloud-ended',cb),
  startChatVoice: () => ipcRenderer.invoke('chat:voice-start'),
  stopChatVoice: () => ipcRenderer.invoke('chat:voice-stop'),
  getChatVoiceText: () => ipcRenderer.invoke('chat:voice-text'),
  copyText:(text,ownerRevision)=>ipcRenderer.invoke('clipboard:write',text,ownerRevision),
  downloadChatAsset: (request,revision) => invokeArtifact('chat:download-asset',revision,{kind:request?.kind,name:request?.name,content:request?.content}),
  openExternal: (url) => ipcRenderer.invoke('links:open-external', url),
  getShortcuts: () => ipcRenderer.invoke('shortcuts:get'),
  setShortcuts: (patch) => ipcRenderer.invoke('shortcuts:set', patch),
  resetShortcuts: () => ipcRenderer.invoke('shortcuts:reset'),
  hide: () => ipcRenderer.send('window:hide'),
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  resetWindow: () => ipcRenderer.send('window:reset'),
  onShown: (cb) => on('window:shown', cb),
  onStartupChanged: (cb) => on('settings:startup-changed', cb),
  onMaximized: (cb) => on('window:maximized', cb),
  onScreenshot: (cb) => on('chat:screenshot', cb),
  onChunk: (cb) => onChat('chat:chunk', cb),
  onActivity: (cb) => onChat('chat:activity', cb),
  onToolActivity: (cb) => onChat('chat:tool-activity', cb),
  onChatMetrics: (cb) => onChat('chat:metrics', cb),
  onGeneratedFile: cb => onChat('chat:file', cb),
  onArtifactRecovery: cb => onChat('chat:artifact-recovery', cb),
  onTaskPreview:cb=>onChat('chat:task-preview',cb),
  onArtifactPaused: cb => onChat('chat:artifact-paused',cb),
  fileInfo: (id,revision) => invokeArtifact('chat:file-info',revision,id),
  previewSlide: (id,index,revision) => invokeArtifact('chat:preview-slide',revision,id,index),
  deleteFile: (id,revision) => invokeArtifact('chat:delete-file',revision,id),
  downloadFile: (id,revision) => invokeArtifact('chat:download-file',revision,id),
  openGeneratedFile: (id,revision) => invokeArtifact('chat:open-file',revision,id),
  onSources: (cb) => onChat('chat:sources', cb),
  onMarketQuote: (cb) => onChat('chat:quote', cb),
  onDone: (cb) => onChat('chat:done', cb),
  onError: (cb) => onChat('chat:error', cb),
  onChatVoiceStopping: (cb) => on('chat:voice-stopping', cb),
  onChatVoiceResult: (cb) => on('chat:voice-result', cb),
  onRevoked: (cb) => on('auth:revoked', cb),
});

// Live Voice (plan phase 3). Main owns the call, the microphone and every approval. This only sends clicks and shows state.
contextBridge.exposeInMainWorld('voiceApi', {
  start:(conversationId,_history,ownerRevision)=>ipcRenderer.invoke('voice:start',conversationId,undefined,ownerRevision),
  end: () => ipcRenderer.invoke('voice:end'),
  mute: (muted) => ipcRenderer.invoke('voice:mute', muted === true),
  interrupt: () => ipcRenderer.invoke('voice:interrupt'),
  confirmPublicQuery: (payload)=>ipcRenderer.invoke('voice:public-query-review',payload),
  attachFile: payload=>ipcRenderer.invoke('voice:attach-file',payload),
  exitFileDiscussion: chatId=>ipcRenderer.invoke('voice:exit-file-discussion',chatId),
  state: () => ipcRenderer.invoke('voice:state'),
  onEvent: (cb) => on('voice:event', cb),
  onApproval: (cb) => on('voice:approval', cb),
});

contextBridge.exposeInMainWorld('controlApi', {
  start: (req) => ipcRenderer.invoke('control:start', req),
  approve: (id, decision) => ipcRenderer.invoke('control:approve', id, decision),
  pause: () => ipcRenderer.invoke('control:pause'),
  resume: note => ipcRenderer.invoke('control:resume', note),
  takeOver: () => ipcRenderer.invoke('control:take-over'),
  stop: () => ipcRenderer.invoke('control:stop'),
  state: () => ipcRenderer.invoke('control:state'),
  listWindows: () => ipcRenderer.invoke('control:list-windows'),
  onUpdate: (cb) => on('control:update', cb),
  onBrowserUpdate: (cb) => on('control:browser-update', cb),
  browserStatus: () => ipcRenderer.invoke('control:browser-status'),
  selectWindow: id => ipcRenderer.invoke('control:select-window', id),
  setupExtension: browser => ipcRenderer.invoke('control:extension-setup', browser),
  browserSelect: (mode) => ipcRenderer.invoke('control:browser-select', mode),
  browserResetProfile: () => ipcRenderer.invoke('control:browser-reset-profile'),
});

contextBridge.exposeInMainWorld('flowApi', {
  settings: {
    getStatus: () => ipcRenderer.invoke('dictation:status'),
    onStatus: (cb) => {
      const listener = (_event, status) => cb(status);
      ipcRenderer.on('dictation:status', listener);
      return () => ipcRenderer.removeListener('dictation:status', listener);
    },
    copyLast: () => invokeOwned('dictation:copy-last'),
    retryLast: () => invokeOwned('dictation:retry-last'),
    discardRetry: () => invokeOwned('dictation:discard-retry'),
    stopKeyTest: () => ipcRenderer.invoke('keytest:stop'),
    recordDebug: (seconds) => invokeOwned('debug:record', seconds),
    permissions: () => ipcRenderer.invoke('permissions:check'),
    get: () => invokeOwned('settings:get'),
    set: (patch) => invokeOwned('settings:set', patch),
    listMics: () => ipcRenderer.invoke('mics:list'),
    learnStyle: (samples) => invokeOwned('style:learn', samples),
    exportPersonal: () => invokeOwned('personal:export'),
    importPersonal: () => invokeOwned('personal:import'),
    onLevel: (cb) => ipcRenderer.on('mic:level', (_e, v) => cb(v)),
    usage: () => invokeOwned('usage:get'),
    getPersonal: () => invokeOwned('personal:get'),
    setPersonal: (patch) => invokeOwned('personal:set', patch),
    openPermission: (name) => ipcRenderer.invoke('permissions:open', name),
    testCue: () => ipcRenderer.invoke('cue:test'),
    startKeyTest: () => ipcRenderer.invoke('keytest:start'),
    onKeyTest: (cb) => ipcRenderer.on('keytest:event', (_e, p) => cb(p)),
    getPrivateStorageStatus:()=>ipcRenderer.invoke('owner:status'),
    getMemory: () => invokeOwned('memory:get'),
    removeNote: (id) => invokeOwned('memory:remove-note', id),
    removeReminder: (id) => invokeOwned('memory:remove-reminder', id),
    listHistory: (query) => invokeOwned('history:list', query),
    copyHistory: (id) => invokeOwned('history:copy', id),
    removeHistory: (id) => invokeOwned('history:remove', id),
    clearHistory: () => invokeOwned('history:clear'),
    correctHistory: (id, text) => invokeOwned('history:correct', id, text),
    getUpdate: () => ipcRenderer.invoke('update:get'),
    checkUpdate: () => ipcRenderer.invoke('update:check'),
    installUpdate: () => ipcRenderer.invoke('update:install'),
    onUpdate: (cb) => ipcRenderer.on('update:status', (_e, s) => cb(s)),
    onPage: (cb) => ipcRenderer.on('settings:page', (_e, p) => cb(p)),
  },
});
