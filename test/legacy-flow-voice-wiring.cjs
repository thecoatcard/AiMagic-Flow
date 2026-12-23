'use strict';

// Live Voice wiring for the main process (plan phase 3). Builds the orchestrator from the real pieces and registers the
// `voice:` IPC channels. Spoken app requests use the SAME composio tools and approvals as text chat (flow-composio-tools.js,
// flow-approvals.js), keyed by the voice chat ID and the actual finalized user transcript.

const { createVoiceDelegate } = require('../flow-voice-delegate');
const { createLiveVoice } = require('../flow-live-voice');
const { FOLLOWUP_RESEARCH_NOTE, synthesizeProgress } = require('../flow-progress-policy');
const { planNewsSearch, runPublicNewsRequest } = require('../chat-news-search');
const { createPublicSearchSession, searchDuckDuckGo } = require('../chat-web-search');
const { publicQueryAllowed } = require('../chat-query-plan');
const { createControlStartTool, CONTROL_ROUTING_NOTE } = require('../flow-control-tool');

const VOICE_TOOLS = Object.freeze(['flow_delegate']);
const VOICE_NOTE = 'This request came from a spoken conversation. Lead with the key answer or outcome; be concise by default. '
  + 'When the user requests detail, explain the important points in natural spoken language, including reasons and next steps when useful. '
  + 'Avoid Markdown, raw links and visual formatting. Describe a change as made only when the tool result status is done; distinguish uncertainty, failure and a task that only started.';

function createLiveVoiceService({
  ipcMain,
  fromMainWindow,
  getEngine,
  beforeAudioStart = () => {},
  gates,
  approvals,
  composioTools,
  runToolLoop,
  streamTurn,
  getAuth,
  hasAuth,
  refreshToken,
  createLiveSession,
  send,
  webSearch,
  controlStart,
  controlTool = null,
  getAccount = () => 'local',
  notes = { apps: '', final: '' },
  retryDelaysMs,
  progressSpeech = null,
  progressTiming = {},
  newsResearch,
}) {
  const engine = () => getEngine?.() || null;
  const progressSynthesizer = progressSpeech || ((phrase,signal) => synthesizeProgress(phrase,signal,{
    gateway: (text,abort) => engine()?.synthesizeSpeechClip?.(text,abort),
  }));
  // Only retain the public geography of the last news request in this active
  // voice call. No retrieved data, private history or cross-session carryover.
  let newsScope = null;
  // Same tool and rules as typed chat (flow-control-tool.js). main.js passes the shared instance.
  const control = controlTool || createControlStartTool({ gates, controlStart, getAccount, requestApproval: (r) => approvals.request(r) });

  const delegate = createVoiceDelegate({
    cancelChat: (chatId) => approvals.cancelChat(chatId),
    listPending: () => approvals.listPending(),
    run: async ({ request, userRequest, previousUserRequest, isUserRequestCurrent, chatId, signal, scope, onOutcome }) => {
      // Pure public news needs no app permissions, tool loop or model guesses.
      if(newsScope?.chatId!==chatId)newsScope=null;
      const priorNewsScope = newsScope ? [{role:'user',text:'latest news of '+newsScope.region}] : [];
      const originalNewsQuery = userRequest || request;
      const plan = publicQueryAllowed(originalNewsQuery) ? planNewsSearch(originalNewsQuery,priorNewsScope) : null;
      const publicSearch = createPublicSearchSession();
      if(plan) {
        newsScope = {chatId,region:plan.region};
        return runPublicNewsRequest({plan,signal,voice:true,research:newsResearch,searchFallback:searchDuckDuckGo,onActivity:message=>{if(!signal.aborted)service.reportProgress(chatId,message);}});
      }
      const useApps = gates.isOn('apps');
      const controlDeclarations = control.declarations();
      const useControl = controlDeclarations.length > 0;
      const declarations = [
        ...(useApps ? composioTools.declarations() : []),
        webSearch.declaration,
        ...controlDeclarations,
      ];
      const result = await runToolLoop({
        prompt: request,
        userRequest,
        previousUserRequest,
        isUserRequestCurrent,
        isWorkflowCurrent: () => !signal.aborted && service.snapshot().chatId === chatId,
        history: [],
        images: [],
        signal,
        chatId,
        sendText: () => {},
        onActivity: (message) => {
          // The loop reports fixed tool/status labels, not arguments or model reasoning.
          // A delegate may finish after the caller has ended or another voice chat started.
          if (!signal.aborted && service.snapshot().chatId === chatId) {
            service.reportProgress(chatId, message);
          }
        },
        streamTurn: ({ text, history, images, final, signal: turnSignal }) => streamTurn({
          text,
          history,
          images: images || [],
          signal: turnSignal,
          systemInstruction: [VOICE_NOTE, FOLLOWUP_RESEARCH_NOTE, useApps ? notes.apps : '', useControl ? CONTROL_ROUTING_NOTE : '', final ? notes.final : ''].filter(Boolean).join('\n\n'),
          functionDeclarations: declarations,
        }),
        handle: async (call, ctx) => {
          if (call.name === 'web_search') return webSearch.run(call, { ...ctx, publicSearch });
          if (call.name === 'control_start') {
            // Control has its own approvals, target choice and Stop. A start needs the user's click on the same approval card as Composio writes.
            const res = await control.handle({ ...call, id: scope(call.id) }, { ...ctx, source: 'voice' });
            onOutcome(res.status === 'started' ? 'started' : res.status === 'not_run' ? 'not_run' : 'error');
            return res;
          }
          // Same module and approval path as text chat. The call id is scoped to this delegation so one id never runs twice.
          const result = await composioTools.handle({ ...call, id: scope(call.id) }, ctx);
          if (call.name === 'composio_propose_action') {
            onOutcome(typeof result?.status === 'string' ? result.status : 'error');
            if (result?.status === 'not_run') control.noteDeclined(ctx.chatId);
          }
          return result;
        },
      });
      return { text: result.text, aborted: result.aborted === true };
    },
  });

  const service = createLiveVoice({
    delegate,
    isGateOn: () => gates.isOn('liveVoice'),
    isSignedIn: () => !!hasAuth(),
    refreshToken,
    retryDelaysMs,
    synthesizeProgress: progressSynthesizer,
    ...progressTiming,
    emit: (event) => send('voice:event', event),
    connect: async (handlers) => {
      const auth = getAuth();
      return createLiveSession({
        gatewayUrl: auth.gatewayUrl,
        accessToken: auth.accessToken,
        installationId: auth.installationId,
        onUnauthorizedRefresh: auth.onUnauthorizedRefresh,
        operation: 'flow_voice',
        model: 'live_voice',
        tools: [...VOICE_TOOLS],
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
  ipcMain.handle('voice:start', guard(() => service.start()));
  ipcMain.handle('voice:end', guard(async () => { await service.end('user'); return { ok: true }; }));
  ipcMain.handle('voice:mute', guard((muted) => ({ ok: service.setMuted(muted === true) })));
  ipcMain.handle('voice:interrupt', guard(() => ({ ok: service.interrupt() })));
  ipcMain.handle('voice:state', guard(() => ({ ok: true, ...service.snapshot() })));

  // The window went away or reloaded: nothing may keep listening.
  function bindWindow(win) {
    const end = () => void service.end('window-gone');
    win.webContents.on('render-process-gone', end);
    win.webContents.on('did-start-loading', end);
  }

  return {
    start: () => service.start(),
    end: (reason, message) => service.end(reason, message),
    owns: (chatId) => service.owns(chatId),
    refresh: () => service.refresh(),
    playbackIdle: () => service.onPlaybackIdle(),
    fail: (message) => service.end('mic-failure', message || 'The microphone stopped. Live Voice ended.'),
    bindWindow,
    active: () => service.active(),
  };
}

module.exports = { VOICE_TOOLS, createLiveVoiceService };
