// Rewritten entry for the Flow engine. The original `flow/apps/desktop/src/flow-entry.ts` is not in the workspace.
// This file reproduces `startFlowEngine` from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e),
// bundle lines 43494-44083, statement for statement. Differences from the shipped bundle:
//   - Every model call goes through the AiMagic gateway (src/core/gateway.ts) with the signed-in session that
//     main.js supplies in `opts.gateway`. There is no direct Gemini path and no local API key: without a signed-in
//     session every AI entry point fails closed.
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, screen } from 'electron';
import { UiohookKey, uIOhook } from 'uiohook-napi';
import { applyAskResult, askFlow, asksForConnectedTool } from './core/ask';
import { explicitMemoryIntent, selectAskMemory } from './core/ask-memory-intent';
import { editSelection } from './core/command';
import { cleanLanguage, rememberApp } from './core/config';
import { classifyError, friendlyMessage } from './core/errors';
import { clearReminder, formatWhen, removeNote, removeReminder, snoozeReminder } from './core/memory';
import { exportPersonalization, importPersonalization } from './core/portability';
import { summarizeStyle } from './core/style';
import { spokenText } from './core/format';
import { learnTerms } from './core/learn';
import { estimateCost } from './core/usage';
import { CleanupOutputError } from './core/cleanup';
import type { CleanupClient } from './core/cleanup';
import {
  createGatewayCleanupClient,
  createGatewaySpeaker,
  createGatewayLiveConnect,
} from './core/gateway';
import type { GatewayClientConfig, GatewayOperation } from './core/gateway';
import { processTranscript, cleanupSystemFor, inlineCleanup } from './core/pipeline';
import { SttSession } from './core/stt';
import { activeAppId, activeWindowTitle } from './desktop/active-window';
import { foregroundWindowId } from './desktop/win-foreground';
import { AnswerWindow } from './desktop/answer-window';
import { MicCapture } from './desktop/capture';
import { createEngineOwnerState } from './desktop/owner-state';
import { debugLog } from './desktop/debug-log';
import { Dictation, processWithFallback } from './desktop/dictation';
import { createAskDraftCapture } from './desktop/ask-draft-capture';
import { createChatAwareHotkeyTarget, createHotkeyHandler, matches, parseCombo, TAP_ONLY_RECOVERY_MS } from './desktop/hotkey';
import { Inserter } from './desktop/inserter';
import { Overlay } from './desktop/overlay-window';
import { checkPermissions, openPermissionSettings } from './desktop/permissions';
import { ReminderWatcher } from './desktop/reminder-watcher';
import { setSynthesizer, speak, stopSpeaking } from './desktop/speech';
import { SpeechMeter } from './desktop/speech-gate';
import { isInputMuted, isOutputMuted, setOutputMuted } from './desktop/win-audio';

const APP_NAME = 'AiMagic Flow';
const HOTKEYS = [
  { id: 'CtrlRight', label: 'Right Ctrl' },
  { id: 'AltRight', label: 'Right Alt / Option' },
  { id: 'ShiftRight', label: 'Right Shift' },
  { id: 'F23', label: 'Copilot key (F23)' },
  { id: 'F8', label: 'F8' },
  { id: 'F9', label: 'F9' },
  { id: 'F10', label: 'F10' },
  { id: 'F11', label: 'F11' },
  { id: 'F12', label: 'F12' },
];
const DEFAULT_HOTKEY = process.platform === 'darwin' ? 'AltRight' : 'CtrlRight';
const KEY_CODES: any = UiohookKey;
const isPreset = (id: string) => HOTKEYS.some((h) => h.id === id);
const chordFor = (id: string): any =>
  isPreset(id)
    ? { key: KEY_CODES[id], ...(id === 'F23' ? { tapOnly: true } : {}) }
    : (parseCombo(id, KEY_CODES)?.chord ?? { key: KEY_CODES[DEFAULT_HOTKEY] });
const asset = (file: string) => path.join(__dirname, '..', 'assets', file);
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const SIGN_IN_MSG = 'Sign in to AiMagic first.';
const LIVE_VOICE_BUSY_MSG = 'Live Voice is on. End it to dictate.';

/** Maps a gateway or microphone failure to a message that names the real cause. */
function describeError(e: unknown, stage?: string): string {
  const raw = e instanceof Error ? e.message : String(e ?? '');
  if (stage === 'mic' || /NotAllowedError|NotFoundError|NotReadableError|Microphone is muted|Audio renderer unavailable|Microphone request timed out|Microphone stream ended/i.test(raw)) {
    if (/Microphone is muted/i.test(raw)) return 'Microphone is muted';
    if (/NotAllowedError|PermissionDenied|permission/i.test(raw)) return 'Mic permission denied';
    if (/NotFoundError|DevicesNotFound|no input device/i.test(raw)) return 'No microphone found';
    if (/NotReadableError/i.test(raw)) return 'Microphone is in use';
    return 'Microphone unavailable';
  }
  const status = typeof e === 'object' && e !== null ? Number((e as { status?: unknown }).status) || 0 : 0;
  const code = typeof e === 'object' && e !== null ? String((e as { code?: unknown }).code ?? '') : '';
  if (status === 401 || code === 'UNAUTHORIZED') return 'Session expired. Sign in to AiMagic again.';
  if (status === 403 || code === 'FORBIDDEN' || code === 'CAPABILITY_DENIED')
    return 'This AI feature is not enabled for your account.';
  if (status === 429 || code === 'QUOTA_EXCEEDED' || code === 'RATE_LIMITED')
    return 'AiMagic usage limit reached. Try again later.';
  if (status === 503 || code === 'GATEWAY_UNAVAILABLE') return 'AiMagic gateway is temporarily unavailable.';
  if (code === 'SESSION_LIMIT') return 'Recording limit reached. Start a new dictation.';
  if (code === 'UPSTREAM_FAILED' || code === 'SOCKET_CLOSED' || code === 'CONNECT_TIMEOUT' || /connection timed out|Speech connection interrupted/i.test(raw))
    return 'Speech connection interrupted. Try again.';
  return friendlyMessage(e);
}

export interface FlowEngineOptions {
  owner?: Parameters<typeof createEngineOwnerState>[0];
  onOpenSettings?: () => void;
  onSettingsEvent?: (channel: string, payload: unknown) => void;
  onStartupChanged?: () => void;
  /** Signed-in AiMagic session. `config()` is read on every call so rotated tokens are picked up. */
  gateway?: {
    isSignedIn: () => boolean;
    config: () => GatewayClientConfig;
    /** Renews the access token, for the live socket's `auth_expiring` frame. */
    refresh?: () => Promise<string | null>;
  };
  onQuickAskStart?: (capture?: any) => void;
  onQuickAskDraftReady?: (capture: any) => void;
  onPrivateClipboardUncertain?: () => void;
  onQuickAskStatus?: (status: unknown) => void;
  onQuickAskAnswer?: (question: string, answer: string,capture?:any) => void;
  reviewQuickAsk?: () => boolean | undefined;
  quickAskToolsAvailable?: () => boolean;
  runQuickAsk?: (question: string, context: { signal: AbortSignal; onActivity: (message: string) => void }) => Promise<string | null>;
  onChatVoiceStopping?: (...args: any[]) => void;
  onChatVoiceResult?: (...args: any[]) => void;
  /** Live Voice lost its microphone (unplugged, revoked, renderer gone). The call is already released. */
  onLiveVoiceFailure?: (message: string) => void;
  /** The speaker finished everything it was given, so the call can show Listening again. */
  onLiveVoicePlaybackIdle?: () => void;
}

export function startFlowEngine(opts: FlowEngineOptions = {}) {
  let settings: BrowserWindow | null = null;
  let keyTestUntil = 0;
  let endMedia: (() => void) | null = null;
  const dir = app.getPath('userData');
  const {store,memory,history,usage,capture:ownerAt,requireLease,storageStatus,clearCache}=createEngineOwnerState(opts.owner,path.join(dir,'flow-device-config-v2.json'));
  const askDraftCapture=createAskDraftCapture({isCurrent:(lease:any)=>!!opts.owner?.session.isCurrent(lease)});
  const recordUsageFor=(u:any,lease:any,identity?:{activityId:string,occurredAt:string})=>{try{return usage.add(u,lease,identity);}catch{debugLog('private-usage-unavailable',{});return false;}};
  const voiceActivityIds=new WeakMap<object,{activityId:string,occurredAt:string}>();
  const trustedFrame=(e:any)=>!!(opts.owner?.isTrustedFrame(e)||(settings&&!settings.isDestroyed()&&e.sender===settings.webContents&&e.senderFrame===settings.webContents.mainFrame));
  const privateLease=(e:any,revision:unknown)=>{if(!trustedFrame(e))throw Error('Not allowed.');const lease=requireLease();if(revision!==lease.epoch)throw Error('Private storage session changed.');return lease;};
  const handlePrivate=(channel:string,fn:(lease:any,...args:any[])=>any)=>ipcMain.handle(channel,async(e,revision,...args)=>{const lease=privateLease(e,revision);const result=await fn(lease,...args);requireLease(lease);return result;});
  const handleTrusted=(channel:string,fn:(...args:any[])=>any)=>ipcMain.handle(channel,(e,...args)=>{if(!trustedFrame(e))throw Error('Not allowed.');return fn(...args);});
  handleTrusted('owner:revision',()=>opts.owner?.session.revision()??null);
  handleTrusted('owner:status',storageStatus);
  const mic = new MicCapture();
  // Preload the local audio page only. Permission and capture still require a user action.
  const micWarm = setTimeout(() => mic.warm(), 350);
  micWarm.unref?.();
  const signedIn = () => !!opts.gateway?.isSignedIn();
  const gatewayConfig = (): GatewayClientConfig => {
    if (!opts.gateway || !opts.gateway.isSignedIn()) {
      throw Object.assign(new Error(SIGN_IN_MSG), { status: 401, code: 'UNAUTHORIZED' });
    }
    return opts.gateway.config();
  };
  let account = 0;
  let requests = new AbortController();
  let askAbort: AbortController | null = null;
  // Let the current account rotate tokens, but never resume an old edit with a new login.
  const cleanupClient = (
    operation: GatewayOperation,
    onUsage?: (u: { inputTokens: number; outputTokens: number }) => void,
  ): CleanupClient => {
    const ownerSignal = requests.signal;
    return {
      handlesRetries: true,
      generate: async (system, user, signal, reqOptions) => {
        const combined = signal ? AbortSignal.any([signal, ownerSignal]) : ownerSignal;
        combined.throwIfAborted();
        return createGatewayCleanupClient(gatewayConfig(), { operation, onUsage }).generate(system, user, combined, reqOptions);
      },
    };
  };
  // Natural read-aloud and live progress share the account-bound gateway TTS.
  const synthesizeVoiceClip = async (text: string, signal: AbortSignal) => {
    const combined = AbortSignal.any([signal, requests.signal]);
    combined.throwIfAborted();
    return createGatewaySpeaker(gatewayConfig(), { operation: 'flow_speak' }).synthesize(text, combined);
  };
  setSynthesizer(synthesizeVoiceClip);

  let previousRelease: Promise<void> | undefined;
  const newStt = () => {
    const owner = account;
    const lease=ownerAt();
    const stt = new SttSession(
      async (handlers, signal) => {
        await previousRelease;
        if (owner !== account) throw Object.assign(new Error(SIGN_IN_MSG), { status: 401 });
        return createGatewayLiveConnect(gatewayConfig(), {
          operation: 'flow_live',
          onReauth: async () => {
            if (owner !== account) return null;
            const next = await opts.gateway?.refresh?.();
            return owner === account ? next ?? null : null;
          },
        })(handlers, signal);
      },
      { connectTimeoutMs: 12_000, onRelease: (release: Promise<void>) => { previousRelease = release; } },
    );
    (stt as any).ownerLease=lease;return stt;
  };
  let chatVoice: any = null;
  let debugStt: any = null;
  // Live Voice owns the microphone and the speaker while a call is on. Dictation and chat dictation cannot start.
  let liveVoice: any = null;
  const processVoice = async (transcript: string, event: string, appId?: string, title?: string, serverCleaned?: any, signal?: AbortSignal) => {
    const lease=ownerAt();
    let fallback = false;
    const result = await processTranscript(transcript, {
      signal,
      config: store.get(),
      appId,
      context: { app: appId, title },
      serverCleaned,
      onGatewayUsage: (u: { inputTokens: number; outputTokens: number }) => recordUsageFor(u,lease),
      client: cleanupClient('flow_cleanup', (u) => recordUsageFor(u,lease)),
      onError: (error: any) => {
        fallback = true;
        debugLog(event, {
          kind: classifyError(error),
          type: error?.name,
          status: error?.status,
          reason: error instanceof CleanupOutputError ? error.reason : void 0,
        });
      },
    });
    return fallback ? { ...result, fallback } : result;
  };

  function ducking(enabled: () => boolean) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let weMuted = false;
    return {
      begin() {
        if (!enabled() || timer || weMuted) return;
        timer = setTimeout(() => {
          timer = void 0;
          if (isOutputMuted() === false && setOutputMuted(true)) weMuted = true;
        }, 320);
      },
      end() {
        if (timer) clearTimeout(timer);
        timer = void 0;
        if (weMuted) {
          setOutputMuted(false);
          weMuted = false;
        }
      },
    };
  }
  function restoreOnQuit(media: { end(): void }) {
    endMedia = () => media.end();
    return media;
  }

  function openSettings() {
    if (opts.onOpenSettings) {
      opts.onOpenSettings();
      return;
    }
    if (settings && !settings.isDestroyed()) {
      settings.show();
      settings.focus();
      return;
    }
    const win = new BrowserWindow({
      width: 940,
      height: 700,
      minWidth: 780,
      minHeight: 560,
      show: false,
      title: `${APP_NAME} Settings`,
      icon: asset('icon.png'),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#121417' : '#eceff2',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
      },
    });
    settings = win;
    win.setMenuBarVisibility(false);
    win.once('ready-to-show', () => win.show());
    void win.loadFile(path.join(__dirname, 'settings.html'));
  }

  const watcher = new ReminderWatcher(
    () => {try{return memory.get();}catch{return {notes:[],reminders:[]};}},
    () => new Date(),
    (fresh: any[]) => {
      debugLog('reminder-due', { count: fresh.length });
      if (store.get().app.soundCues) mic.cue('start');
      overlay.refreshPending();
    },
  );
  const overlay: any = new Overlay({
    mode: () => store.get().app.overlay,
    savedPos: () => store.get().app.overlayPos,
    savePos: (p: any) => store.update((c: any) => (c.app.overlayPos = p)),
    onClick: () => { if (!cancelQuickAsk()) openSettings(); },
    pending: () => watcher.due().length,
    onHover: (on: boolean) => answers.peek(on),
  });
  mic.onLevel = (v: number) => {
    overlay.level(v);
    opts.onSettingsEvent?.('mic:level', v);
    if (settings && !settings.isDestroyed()) settings.webContents.send('mic:level', v);
  };
  const answers: any = new AnswerWindow(() => overlay.anchor(), {
    queue: () =>
      watcher.due().map((r: any) => ({
        id: r.id,
        text: r.text,
        when: formatWhen(new Date(r.snoozedUntil ?? r.due), new Date()),
      })),
    done: (id: string) => {const lease=requireLease();memory.set(clearReminder(memory.get(lease),id,new Date()),lease);},
    snooze: (id: string) => {const lease=requireLease();memory.set(snoozeReminder(memory.get(lease),id,new Date(),10),lease);},
  }, () => !liveVoice && !chatVoice && !debugStt && dictation.state==='idle', {
    getOwnerLease:ownerAt,isOwnerCurrent:(lease:any)=>opts.owner?.session.isCurrent(lease)===true,
    copyOwnedText:(text:string,lease:any)=>inserter.copyTextOwned(text,()=>opts.owner?.session.isCurrent(lease)===true),
  });
  // Load the answer card while the app is idle, so the first answer shows at once.
  setTimeout(() => answers.warm(), 2000).unref?.();
  const isMicMuted = () => !store.get().app.micDeviceId && isInputMuted() === true;
  const inserter=new Inserter(()=>{const generation=account;return ()=>generation===account&&signedIn();},
    (current:any,work:any)=>opts.owner?.session.effect(current,work)??work(),(work:any)=>opts.owner?.session.cleanup(work)??work(),()=>opts.onPrivateClipboardUncertain?.());
  let status = { state: 'hidden', canCopy: false, canRetry: false };
  const showStatus = (s: any) => {
    status = { ...s, canCopy: Boolean(dictation.canCopy), canRetry: Boolean(dictation.recovery) };
    overlay.show({ ...s, quickAsk: dictation.kind === 'ask' && (s.state === 'listening' || s.state === 'processing') });
    opts.onSettingsEvent?.('dictation:status', status);
    if (settings && !settings.isDestroyed()) settings.webContents.send('dictation:status', status);
  };
  const dictation: any = new Dictation({
    canStart: () => signedIn() && !opts.owner?.session.transitioning() && !chatVoice && !debugStt && !liveVoice,
    editSelection: () => store.get().app.editSelection,
    isMicMuted,
    mic: {
      start: (onChunk: (c: any) => void) => {stopSpeaking();return mic.start(onChunk, store.get().app.micDeviceId || void 0);},
      stop: () => mic.stop(),
    },
    newStt,
    foregroundWindowId,
    activeApp: async () => {
      const lease=ownerAt(),generation=account;
      const id = await activeAppId();
      if(generation!==account)return '';
      if (lease&&opts.owner?.session.isCurrent(lease)&&id&&store.get(lease).app.recentApps[0]!==id)try{store.update((c:any)=>(c.app.recentApps=rememberApp(c.app.recentApps,id)),lease);}catch{}
      return id;
    },
    command: (selection: string, instruction: string, _app: string, rejected: (reason: string) => void) => {
      const lease=ownerAt();return editSelection(selection, instruction, {
        config: store.get(),
        client: cleanupClient('flow_command', (u) => recordUsageFor(u,lease)),
        onError: (e: unknown) => debugLog('command-error', { kind: classifyError(e) }),
        onReject: (reason: string) => { rejected(reason); debugLog('command-reject', { reason }); },
      });},
    ask: async (question: string) => {
      const owner = account,lease=ownerAt();
      const askController = new AbortController();
      askAbort = askController;
      const ownerSignal = AbortSignal.any([requests.signal, askController.signal, ...(lease?[lease.signal]:[])]);
      try {
      const delegate = async () => {
        if (!opts.runQuickAsk || ownerSignal.aborted || account !== owner) return null;
        const answer = await opts.runQuickAsk(question, { signal: ownerSignal, onActivity: (message) => {
          if (account === owner && !ownerSignal.aborted) showStatus({ state: 'processing', message });
        } });
        return account === owner && !ownerSignal.aborted ? answer : null;
      };
      if (opts.runQuickAsk && asksForConnectedTool(question)) return delegate();
      const now = new Date();
      let m;try{m=memory.get(lease);}catch{return 'Private notes are locked because secure storage could not be read.';}
      const askContext = { now, notes: m.notes, reminders: m.reminders, useNotes: !!lease&&store.get(lease).app.askUsesNotes, allowExplicitMemory: !!lease };
      const selectedSnapshot = JSON.stringify(selectAskMemory(question,askContext));
      const directIntent = explicitMemoryIntent(question,now);
      const memorySnapshot = directIntent&&['forget','cancel'].includes(directIntent.kind)?JSON.stringify(m):null;
      const contextCurrent = () => {
        if(ownerSignal.aborted||account!==owner||lease&&!opts.owner?.session.isCurrent(lease))return false;
        try {
          const latest=memory.get(lease);
          if(memorySnapshot!==null&&JSON.stringify(latest)!==memorySnapshot)return false;
          return JSON.stringify(selectAskMemory(question,{...askContext,notes:latest.notes,reminders:latest.reminders,useNotes:!!lease&&store.get(lease).app.askUsesNotes}))===selectedSnapshot;
        } catch{return false;}
      };
      const result = await askFlow(
        question,
        askContext,
        {
          contextCurrent,
          config: store.get(),
          allowToolRoute: Boolean(opts.runQuickAsk && opts.quickAskToolsAvailable?.()),
          signal: ownerSignal,
          client: cleanupClient('flow_ask', (u) => recordUsageFor(u,lease)),
          onError: (e: unknown) => debugLog('ask-error', { kind: classifyError(e) }),
        },
      );
      if (!result || !contextCurrent()) return null;
      if (result.kind === 'use_tools') return delegate();
      if(lease&&!opts.owner?.session.isCurrent(lease))return null;
      if((result.kind==='forget'||result.kind==='cancel')&&result.match==='*'){
        if(!lease||!contextCurrent())return null;
        const label=result.kind==='forget'?'saved notes':'reminders';
        const confirmation=await dialog.showMessageBox({type:'warning',title:'Confirm local deletion',message:'Delete all '+label+'?',buttons:['Cancel','Delete all'],defaultId:0,cancelId:0,noLink:true});
        if(confirmation.response!==1||!contextCurrent())return 'Nothing was changed.';
      }
      const currentMemory=memory.get(lease);
      if(!contextCurrent())return null;
      const done=applyAskResult(currentMemory,result,now,randomUUID);
      if(done.memory!==currentMemory){if(!lease)return 'Private notes are locked until your account identity is verified.';memory.set(done.memory,lease);}
      debugLog('ask-action', { action: result.kind });
      return done.message;
      } finally { if (askAbort === askController) askAbort = null; }
    },
    onAskStart: () => {
      const capture=opts.onQuickAskDraftReady?askDraftCapture.begin(ownerAt()):null;
      opts.onQuickAskStart?.(capture);return capture;
    },
    claimAskDraft: (capture:any,question:string,lease:any,origin:string)=>{
      const result=askDraftCapture.claim(capture,question,lease,origin);
      if(result==='draft')opts.onQuickAskDraftReady?.(capture);
      return result;
    },
    showAnswer: (question: string, answer: string,capture?:any) => {
      if (opts.onQuickAskAnswer) opts.onQuickAskAnswer(question, answer,capture);
      else answers.show(question, answer);
    },
    speak: (text: string) => speak(text),
    lastSaved: () => {try{return history.list()[0]?.text;}catch{return undefined;}},
    activeTitle: async () => (store.get().app.useWindowContext ? activeWindowTitle() : void 0),
    process: (transcript: string, appId?: string, title?: string, serverCleaned?: any, signal?: AbortSignal) =>
      processVoice(transcript, 'cleanup-error', appId, title, serverCleaned, signal),
    cleanupSystem: (appId?: string, title?: string, availableFinal?: string) =>
      cleanupSystemFor(store.get(), appId, { app: appId, title }, availableFinal),
    inserter,
    overlay: (s: any) => {
      showStatus(s);
      if (dictation.kind === 'ask' && s.state !== 'hidden') opts.onQuickAskStatus?.(s);
    },
    log: debugLog,
    now: Date.now,
    recordUsage: (u:any,lease:any,identity?:{activityId:string,occurredAt:string})=>recordUsageFor(u,lease,identity),
    cue: (kind: string) => {
      if (store.get().app.soundCues) mic.cue(kind);
    },
    media: restoreOnQuit(ducking(() => store.get().app.muteWhileDictating)),
    recordHistory: (e:any,lease:any) => {
      if(lease&&opts.owner?.session.isCurrent(lease)&&store.get(lease).app.keepHistory)history.add(e.text,e.app,lease);
    },
    describeError: describeError,
  });
  const copyLast=async(lease?:any)=>{
    if(!signedIn()||!dictation.lastText)return false;const generation=account,text=dictation.lastText;
    const current=()=>generation===account&&signedIn()&&(!lease||opts.owner?.session.isCurrent(lease)===true);
    try{return await inserter.copyTextOwned(text,current);}
    catch { return false; }
  };
  handleTrusted('dictation:status',()=>signedIn()?status:{state:'hidden',canCopy:false,canRetry:false});
  handlePrivate('dictation:copy-last',lease=>copyLast(lease));
  handlePrivate('dictation:retry-last',()=>signedIn()?dictation.retryLast():{ok:false,error:SIGN_IN_MSG});
  handlePrivate('dictation:discard-retry', () => {
    if (dictation.recovery) {
      dictation.discardRetry();
      showStatus({ state: 'hidden' });
    }
  });
  mic.onPlaybackIdle = () => {
    if (liveVoice && !liveVoice.stopped) opts.onLiveVoicePlaybackIdle?.();
  };
  mic.onError = (error: Error) => {
    if (liveVoice && !liveVoice.stopped) {
      // The call cannot continue without its microphone. Release the speaker too, then tell the owner.
      const message = describeError(error, 'mic');
      const generation=account;void stopLiveVoice().then(()=>{if(account===generation)opts.onLiveVoiceFailure?.(message);});
    } else if (chatVoice && !chatVoice.stopping) {
      chatVoice.interrupted = true;
      opts.onChatVoiceStopping?.();
      const generation=account;void stopChatVoice().then(result=>{if(account===generation)opts.onChatVoiceResult?.(result);});
    } else if (debugStt) {
      debugStt.cancel();
    } else {
      dictation.interruptMic(error);
    }
  };
  memory.onChange(() => {
    watcher.check();
    overlay.refreshPending();
    answers.refreshQueue();
  });
  const reassert = () => {
    overlay.reassert();
    answers.reassert();
  };
  powerMonitor.on('resume', () => {
    watcher.check();
    reassert();
  });
  powerMonitor.on('unlock-screen', reassert);
  screen.on('display-added', reassert);
  screen.on('display-removed', reassert);
  screen.on('display-metrics-changed', reassert);
  if(ownerAt())watcher.start();

  handlePrivate('debug:record', async (_lease,seconds:number) => {
    if (dictation.state !== 'idle' || chatVoice || debugStt || liveVoice) return { ok: false, error: 'Busy' };
    if (!signedIn()) return { ok: false, error: SIGN_IN_MSG };
    if (isMicMuted()) return { ok: false, error: 'Microphone is muted. Unmute it in Windows settings.' };
    stopSpeaking();
    const stt = (debugStt = newStt());
    try {
      await mic.start((chunk: any) => stt.pushAudio(chunk), store.get().app.micDeviceId || void 0);
      await new Promise((r) => setTimeout(r, Math.min(Math.max(seconds, 1), 30) * 1e3));
      if (debugStt !== stt) return { ok: false, error: SIGN_IN_MSG };
      await mic.stop();
      const r = await stt.finish();
      if (debugStt !== stt) return { ok: false, error: SIGN_IN_MSG };
      return { ok: true, text: r.text, finalizeMs: r.finalizeMs, timedOut: r.timedOut };
    } catch (err) {
      return { ok: false, error: describeError(err) };
    } finally {
      stt.cancel();
      if (debugStt === stt) await mic.stop().catch(() => void 0);
      if (debugStt === stt) debugStt = null;
    }
  });
  handlePrivate('memory:get',lease=>memory.get(lease));
  handlePrivate('memory:export',async(lease)=>{
    const r=await dialog.showSaveDialog({title:'Export private notes and reminders to an unencrypted local file',defaultPath:'flow-memory.json',filters:[{name:'JSON',extensions:['json']}]});
    if(r.canceled||!r.filePath)return {ok:false};
    requireLease(lease);
    const snapshot=JSON.stringify(memory.get(lease));
    const bytes=Buffer.from(JSON.stringify({schemaVersion:1,scope:'local_explicit_memory',...JSON.parse(snapshot)},null,2),'utf8');
    const canPublish=()=>{try{return opts.owner?.session.isCurrent(lease)===true&&JSON.stringify(memory.get(lease))===snapshot;}catch{return false;}};
    const exported=await opts.owner!.storage.exportOwned(lease,r.filePath,bytes,{canPublish});
    return {ok:exported===true};
  });
  handlePrivate('memory:remove-note',(lease,id:unknown)=>{
    if(typeof id==='string')memory.set(removeNote(memory.get(lease),id),lease);
    return memory.get(lease);
  });
  handlePrivate('memory:remove-reminder',(lease,id:unknown)=>{
    if(typeof id==='string')memory.set(removeReminder(memory.get(lease),id),lease);
    return memory.get(lease);
  });
  handlePrivate('history:list',(lease,query:unknown)=>
    history.list(typeof query==='string'?query.slice(0,1000):'',lease),
  );
  handlePrivate('history:copy',async(lease,id:unknown)=>{
    const e=typeof id==='string'?history.get(id,lease):void 0;
    requireLease(lease);return e?inserter.copyTextOwned(e.text,()=>opts.owner?.session.isCurrent(lease)===true):false;
  });
  handlePrivate('history:remove',(lease,id:unknown)=>{
    if(typeof id==='string')history.remove(id,lease);
  });
  handlePrivate('history:clear',lease=>history.clear(lease));
  handlePrivate('history:correct',(lease,id:unknown,text:unknown)=>{
    const entry=typeof id==='string'?history.get(id,lease):void 0;
    if (!entry || typeof text !== 'string' || !text.trim()) return [];
    const before = entry.text;
    history.update(entry.id,text,lease);
    return learnTerms(before,text,store.get(lease,true).dictionary.map((d: any) => d.term));
  });
  ipcMain.handle('cue:test', () => {
    mic.cue('start');
    setTimeout(() => mic.cue('stop'), 700);
  });
  handlePrivate('usage:get',lease=>{
    const {month,totals}=usage.current(lease);
    return {month,totals,cost:estimateCost(totals,store.get(lease).app.sttUsdPerHour),source:'local-device-estimate'};
  });
  const view = () => ({
    app: {
      ...store.get().app,
      hotkey: store.get().app.hotkey || DEFAULT_HOTKEY,
      autostart: app.getLoginItemSettings().openAtLogin,
    },
    hotkeys: HOTKEYS,
    signedIn: signedIn(),
    privateStorage:storageStatus(),
    packaged: app.isPackaged,
  });
  const checkDeviceRevision=(revision:unknown)=>{const lease=ownerAt();if(revision!==(lease?.epoch??null))throw Error('Settings session changed.');return lease;};
  handleTrusted('settings:get',(revision:unknown)=>{checkDeviceRevision(revision);clearCache();return view();});
  handleTrusted('settings:set',(revision:unknown,patch:any)=>{
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Invalid settings.');
    const lease=checkDeviceRevision(revision);
    store.update((c:any)=>{
      for(const key of Object.keys(patch))if(Object.hasOwn(c.app,key))c.app[key]=patch[key];
      if (!isPreset(c.app.hotkey)) c.app.hotkey = parseCombo(c.app.hotkey, KEY_CODES)?.label ?? '';
      const ask = parseCombo(c.app.askHotkey, KEY_CODES);
      c.app.askHotkey = ask && ask.label !== c.app.hotkey ? ask.label : '';
    },lease);
    if (typeof patch.autostart === 'boolean' && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: store.get().app.autostart, path: process.execPath });
      opts.onStartupChanged?.();
    }
    if ('overlay' in patch || 'overlayPos' in patch) overlay.refresh();
    return view();
  });
  ipcMain.handle('mics:list', () => mic.listDevices());
  const personal = (lease:any) => {
    const c = store.get(lease,true);
    return {
      dictionary: c.dictionary,
      appTones: c.appTones,
      defaultTone: c.defaultTone,
      cleanupLevel: c.cleanupLevel,
      hindiOutput: c.hindiOutput,
      outputLanguage: c.outputLanguage,
      smartFormatting: c.smartFormatting,
      snippets: c.snippets,
      style: c.style,
      recentApps: c.app.recentApps,
    };
  };
  handlePrivate('personal:get',lease=>personal(lease));
  handlePrivate('personal:set',(lease,patch:any)=>{
    store.update((c: any) => {
      if (patch.dictionary) c.dictionary = patch.dictionary;
      if (patch.appTones) c.appTones = patch.appTones;
      if (patch.defaultTone) c.defaultTone = patch.defaultTone;
      if (patch.cleanupLevel) c.cleanupLevel = patch.cleanupLevel;
      if (patch.hindiOutput) c.hindiOutput = patch.hindiOutput;
      if (typeof patch.outputLanguage === 'string') c.outputLanguage = cleanLanguage(patch.outputLanguage);
      if (typeof patch.smartFormatting === 'boolean') c.smartFormatting = patch.smartFormatting;
      if (patch.snippets) c.snippets = patch.snippets;
      if (typeof patch.style === 'string') c.style = patch.style;
    },lease);
    return personal(lease);
  });
  handlePrivate('style:learn',async(lease,samples:unknown)=>{
    if (!signedIn()) return { ok: false, error: SIGN_IN_MSG };
    if (!Array.isArray(samples) || samples.some((s) => typeof s !== 'string'))
      return { ok: false, error: 'Add at least one writing sample.' };
    try {
      const client = cleanupClient('flow_cleanup');
      const style=await summarizeStyle(samples,client);requireLease(lease);return {ok:true,style};
    } catch (e) {
      return { ok: false, error: classifyError(e) === 'other' ? errText(e) : describeError(e) };
    }
  });
  handlePrivate('personal:export',async(lease)=>{
    const r = await dialog.showSaveDialog({
      title:'Export private personalization to an unencrypted local file',
      defaultPath: 'flow-personalization.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false };
    requireLease(lease);
    const bytes=Buffer.from(JSON.stringify(exportPersonalization(store.get(lease,true)),null,2),'utf8');
    await opts.owner!.storage.exportOwned(lease,r.filePath,bytes);return {ok:true};
  });
  handlePrivate('personal:import',async(lease)=>{
    const r = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    const file = r.filePaths[0];
    if (r.canceled || !file) return { ok: false };
    try {
      if ((await stat(file)).size > 1e6) throw new Error('File is too large.');
      const raw=JSON.parse(await readFile(file,'utf8'));requireLease(lease);
      const next=importPersonalization(store.get(lease,true),raw);
      store.update((c:any)=>Object.assign(c,{...next,app:c.app,models:c.models}),lease);
      return {ok:true,personal:personal(lease)};
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  });
  ipcMain.handle('permissions:check', () => checkPermissions());
  ipcMain.handle('permissions:open', (_e, name: string) => openPermissionSettings(name));

  const dictationHotkey = createChatAwareHotkeyTarget(
    dictation,
    () => chatVoice,
    stopChatVoice,
    opts.onChatVoiceStopping,
    opts.onChatVoiceResult,
  );
  const hotkey = createHotkeyHandler(
    {
      get state() {
        return dictationHotkey.state;
      },
      keyUp: () => dictation.kind === 'ask' && !chatVoice ? undefined : dictationHotkey.keyUp(),
      keyDown: async () => {
        if (chatVoice) return dictationHotkey.keyDown();
        if (liveVoice) return showStatus({ state: 'error', message: LIVE_VOICE_BUSY_MSG });
        if (!signedIn()) {
          showStatus({ state: 'error', message: SIGN_IN_MSG });
          return openSettings();
        }
        return dictation.keyDown();
      },
    },
    () => store.get().app.mode,
    () => chordFor(store.get().app.hotkey),
  );
  const askKey = createHotkeyHandler(
    {
      get state() {
        return dictation.state;
      },
      keyUp: () => dictation.kind === 'ask' ? dictation.keyUp() : undefined,
      keyDown: async () => {
        if (liveVoice) return showStatus({ state: 'error', message: LIVE_VOICE_BUSY_MSG });
        if (!signedIn()) {
          showStatus({ state: 'error', message: SIGN_IN_MSG });
          return openSettings();
        }
        return dictation.keyDown('ask');
      },
    },
    () => 'hold',
    () => parseCombo(store.get().app.askHotkey, KEY_CODES)?.chord ?? { key: -1 },
    Date.now,
    { latch: false, takeOver: true },
  );
  let testingKey: number | null = null;
  let testDownAt = 0;
  const reportKey = (code: number, type: string, mods?: any) => {
    const testing = Date.now() < keyTestUntil;
    if (!testing && testingKey !== code) return false;
    const chord = chordFor(store.get().app.hotkey);
    if (type === 'down' && chord.tapOnly && testingKey === code && !testing && Date.now() - testDownAt >= TAP_ONLY_RECOVERY_MS) {
      testingKey = null;
      return false;
    }
    if (type === 'down' && testing && code === chord.key &&
        (!chord.mods || Object.keys(chord.mods).every(k => chord.mods[k] === mods?.[k]))) testingKey = code;
    if (testingKey !== code) return true;
    if (type === 'down') testDownAt = Date.now();
    if (type === 'up') { testingKey = null; keyTestUntil = 0; }
    if (!testing) return true;
    opts.onSettingsEvent?.('keytest:event', { type, at: Date.now() });
    if (settings && !settings.isDestroyed()) settings.webContents.send('keytest:event', { type, at: Date.now() });
    return true;
  };
  ipcMain.handle('keytest:start', () => {
    if (dictation.state !== 'idle' || chatVoice || debugStt || liveVoice) throw new Error('Finish recording first.');
    testingKey = null;
    keyTestUntil = Date.now() + 2e4;
  });
  ipcMain.handle('keytest:stop', () => { keyTestUntil = 0; });
  uIOhook.on('keydown', (e: any) => {
    const mods = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey };
    if (reportKey(e.keycode, 'down', mods)) return;
    const askChord = parseCombo(store.get().app.askHotkey, KEY_CODES)?.chord;
    // Exact Ask chord wins over a dictation hotkey. A constituent modifier may
    // already have opened the mic; keyDown('ask') transfers that capture.
    if (askChord && matches(askChord, e.keycode, mods)) askKey.down(e.keycode, mods);
    else hotkey.down(e.keycode, mods);
  });
  uIOhook.on('keyup', (e: any) => {
    if (reportKey(e.keycode, 'up')) return;
    hotkey.up(e.keycode);
    askKey.up(e.keycode);
  });
  uIOhook.start();
  overlay.refresh();

  async function startChatVoice() {
    if (liveVoice) return { ok: false, error: LIVE_VOICE_BUSY_MSG };
    if (chatVoice || debugStt || dictation.state !== 'idle') {
      return { ok: false, error: 'Voice recording already in progress.' };
    }
    if (!signedIn()) return { ok: false, error: SIGN_IN_MSG };
    if(opts.owner?.session.transitioning())return {ok:false,error:'Wait for the previous account operation to finish.'};
    if (isMicMuted()) {
      debugLog('chat-voice-error', { stage: 'mic', type: 'MicMuted' });
      return { ok: false, error: 'Microphone is muted. Unmute it in Windows settings.' };
    }
    stopSpeaking();
    const stt = newStt();
    const meter = new SpeechMeter();
    const starting = mic.start((chunk: any) => {
      meter.push(chunk);
      stt.pushAudio(chunk);
    }, store.get().app.micDeviceId || void 0);
    const active: any = (chatVoice = { stt, meter, starting, owner: account, lease:ownerAt() });
    active.timer = setTimeout(() => {
      if (chatVoice !== active || active.stopping) return;
      opts.onChatVoiceStopping?.();
      const generation=account;void stopChatVoice().then(result=>{if(account===generation)opts.onChatVoiceResult?.(result);});
    }, 290000);
    active.timer.unref?.();
    try {
      await starting;
      if (active.owner !== account) return { ok: false, error: SIGN_IN_MSG };
      if (!active.stopping && store.get().app.soundCues) mic.cue('start');
      return { ok: true };
    } catch (e) {
      clearTimeout(active.timer);
      stt.cancel();
      if (active.owner === account) await mic.stop().catch(() => void 0);
      if (!active.stopping && chatVoice === active) chatVoice = null;
      return { ok: false, error: describeError(e, 'mic') };
    }
  }

  async function stopChatVoice() {
    const active = chatVoice;
    if (!active) return { ok: false, error: 'No active voice recording.' };
    if (active.stopPromise) return active.stopPromise;
    clearTimeout(active.timer);
    active.stopping = true;
    const stoppedAt = Date.now();
    active.stopPromise = (async () => {
      try {
        await active.starting;
        await new Promise((r) => setTimeout(r, 90));
        if (active.owner !== account) return { ok: false, error: SIGN_IN_MSG };
        try { await mic.stop(); }
        catch (error) {
          if (!active.meter.voiced) throw error;
          active.interrupted = true;
        }
        if (store.get().app.soundCues) mic.cue('stop');
        if (active.owner !== account) return { ok: false, error: SIGN_IN_MSG };
        if (!active.meter.voiced) {
          return { ok: false, error: isMicMuted() ? 'Microphone is muted. Unmute it in Windows settings.'
            : active.meter.chunks ? 'No speech heard. Check that your microphone is unmuted.' : 'No audio received from microphone.' };
        }
        const system = cleanupSystemFor(store.get(), undefined, undefined, active.stt.interim ? '' : active.stt.finals.trim());
        const r = await active.stt.finish(system ? { cleanup: { system } } : {});
        if (active.owner !== account) return { ok: false, error: SIGN_IN_MSG };
        try { let receipt=voiceActivityIds.get(active);if(!receipt){receipt={activityId:randomUUID(),occurredAt:new Date().toISOString()};voiceActivityIds.set(active,receipt);}recordUsageFor({audioSeconds:r.audioSeconds,dictations:1},active.lease,receipt); } catch { debugLog('usage-write-error', {}); }
        debugLog('chat-voice-stt', {
          ms: Date.now() - stoppedAt,
          finalizeMs: r.finalizeMs,
          audioSeconds: r.audioSeconds,
          timedOut: r.timedOut,
        });
        const muted = isMicMuted();
        if (active.meter.rejects(r.text)) {
          debugLog('chat-voice-gate', { peak: Math.round(active.meter.peak * 1e3), voiced: active.meter.voiced, chunks: active.meter.chunks, muted });
          return {
            ok: false,
            error: muted
              ? 'Microphone is muted. Unmute it in Windows settings.'
              : active.meter.voiced === 0
                ? 'No speech heard. Check that your microphone is unmuted.'
                : 'No speech recognized. Try again.',
          };
        }
        if (!r.text.trim()) {
          return { ok: false, error: muted ? 'Microphone is muted. Unmute it in Windows settings.' : 'No speech recognized. Try again.' };
        }
        if (r.timedOut || active.interrupted)
          return { ok: true, text: r.text, warning: 'Recording interrupted. Check the partial transcript before sending.' };
        const cleanupAt = Date.now();
        let fallback = false;
        const processed: any = await processWithFallback(
          signal => processVoice(r.text, 'chat-voice-cleanup-error', undefined, undefined,
            inlineCleanup(r, system), signal),
          r.text, undefined, () => { fallback = true; },
        );
        debugLog('chat-voice-cleanup', { ms: Date.now() - cleanupAt, total: Date.now() - stoppedAt });
        const outText = processed.kind === 'insert' ? processed.text : r.text;
        if (active.owner !== account) return { ok: false, error: SIGN_IN_MSG };
        if (active.lease&&opts.owner?.session.isCurrent(active.lease)&&store.get(active.lease).app.keepHistory&&outText.trim()) {
          try { history.add(outText,'aimagic-chat',active.lease); } catch { debugLog('history-write-error', {}); }
        }
        return { ok: true, text: outText, ...(processed.fallback || fallback ? { warning: 'Check the draft. Cleanup was unavailable.' } : {}) };
      } catch (e) {
        if (active.owner !== account) return { ok: false, error: SIGN_IN_MSG };
        await mic.stop().catch(() => void 0);
        const partial = (e as any)?.partialText;
        if (partial && active.owner === account && !active.meter.rejects(partial))
          return { ok: true, text: partial, warning: 'Connection lost. Check the partial transcript before sending.' };
        return { ok: false, error: describeError(e) };
      } finally {
        active.stt.cancel();
        if (chatVoice === active) chatVoice = null;
      }
    })();
    return active.stopPromise;
  }

  /**
   * Starts a Live Voice call's audio: exclusive microphone plus the speaker. `onChunk` gets 16 kHz PCM16 mono, 40 ms each,
   * only while the call is not muted. Never starts while dictation, chat dictation or a mic test owns the microphone.
   */
  async function startLiveVoice(onChunk: (chunk: Buffer) => void) {
    if (liveVoice || chatVoice || debugStt || dictation.state !== 'idle') {
      return { ok: false, error: liveVoice ? 'Live Voice is already running.' : 'Finish dictation first, then start Live Voice.' };
    }
    if (!signedIn()) return { ok: false, error: SIGN_IN_MSG };
    if(opts.owner?.session.transitioning())return {ok:false,error:'Wait for the previous account operation to finish.'};
    if (isMicMuted()) {
      debugLog('live-voice-error', { stage: 'mic', type: 'MicMuted' });
      return { ok: false, error: 'Microphone is muted. Unmute it in Windows settings.' };
    }
    stopSpeaking();
    const active: any = (liveVoice = { owner: account, muted: false, stopped: false });
    try {
      await mic.start((chunk: any) => {
        if (active.stopped || active.muted || active.owner !== account) return;
        onChunk(chunk);
      }, store.get().app.micDeviceId || void 0);
      if (active.stopped || active.owner !== account) {
        await mic.stop().catch(() => void 0);
        return { ok: false, error: SIGN_IN_MSG };
      }
      if (store.get().app.soundCues) mic.cue('start');
      return { ok: true };
    } catch (e) {
      active.stopped = true;
      if (liveVoice === active) liveVoice = null;
      await mic.stop().catch(() => void 0);
      const error = describeError(e, 'mic');
      debugLog('live-voice-error', { stage: 'mic', type: (e as any)?.name });
      return { ok: false, error, code: error === 'Mic permission denied' ? 'mic_denied' : 'mic' };
    }
  }

  /** Releases the microphone and the speaker. Safe to call twice. Dictation can start as soon as this returns. */
  async function stopLiveVoice() {
    const active = liveVoice;
    if (!active) return;
    // Mark it gone first: a dictation started right now queues behind the release inside MicCapture.
    liveVoice = null;
    active.stopped = true;
    mic.flush();
    try {
      await mic.stop();
      if (active.owner === account && store.get().app.soundCues) mic.cue('stop');
    } catch {
      debugLog('live-voice-error', { stage: 'release' });
    }
  }

  const resetSession = () => {
    askDraftCapture.revoke();
    account++;
    clearCache();watcher.reset();answers.resetOwner();inserter.resetOwner?.();overlay.refreshPending();
    if(settings&&!settings.isDestroyed()){settings.destroy();settings=null;}
    void stopLiveVoice();
    requests.abort();
    askAbort?.abort();
    askAbort = null;
    requests = new AbortController();
    keyTestUntil = 0;
    testingKey = null;
    dictation.reset();
    clearTimeout(chatVoice?.timer);
    chatVoice?.stt.cancel();
    debugStt?.cancel();
    debugStt = null;
    chatVoice = null;
    stopSpeaking();
    void mic.stop().catch(() => void 0);
    showStatus({ state: 'hidden' });
  };
  function cancelQuickAsk() {
    askDraftCapture.revoke();
    if (dictation.kind !== 'ask' || dictation.state === 'idle') return false;
    askAbort?.abort();
    askAbort = null;
    dictation.reset();
    void mic.stop().catch(() => void 0);
    showStatus({ state: 'hidden' });
    return true;
  }
  return {
    openSettings,
    resetSession,
    refreshOwner:()=>{if(ownerAt())watcher.start();else watcher.reset();overlay.refreshPending();},
    isSignedIn: signedIn,
    recordUsage: (u:any,lease:any,identity?:{activityId:string,occurredAt:string})=>recordUsageFor(u,lease,identity),
    getUsageSummary: () => {
      const lease=requireLease();const {month,totals}=usage.current(lease);
      return {
        month,
        totals,
        source:'local-device-estimate',
        cost: estimateCost(totals, store.get().app.sttUsdPerHour),
        model: store.get().models.cleanup,
        sttModel: store.get().models.stt,
        hotkey: store.get().app.hotkey || DEFAULT_HOTKEY,
      };
    },
    reviewCard: async () => await answers.review() || (opts.reviewQuickAsk?.() ?? false),
    getQuickAskAnchor: () => overlay.anchor(),
    speakQuickAskAnswer: (text: string, onEnd?: (error?: 'unavailable') => void) => !liveVoice && !chatVoice && !debugStt && dictation.state==='idle' && speak(spokenText(text), onEnd, 'shared'),
    synthesizeSpeechClip: synthesizeVoiceClip,
    stopQuickAskSpeech: () => stopSpeaking('shared'),
    cancelQuickAsk,
    isDraftHandoffIdle:()=>dictation.state==='idle'&&!askAbort&&!chatVoice&&!liveVoice&&!debugStt,
    copyLastDictation: copyLast,
    copyOwnedText: async(text:string,lease:any)=>{try{requireLease(lease);return await inserter.copyTextOwned(text,()=>opts.owner?.session.isCurrent(lease)===true);}catch{return false;}},
    startChatVoice,
    stopChatVoice,
    isChatVoiceActive: () => !!chatVoice,
    startLiveVoice,
    stopLiveVoice,
    isLiveVoiceActive: () => !!liveVoice,
    /** Queues 24 kHz PCM16 mono spoken audio for the speaker. */
    playLiveVoice: (pcm: Buffer) => { if (liveVoice && !liveVoice.stopped) mic.play(pcm); },
    /** Stops playback at once and drops what was queued. The microphone stays on. */
    interruptLiveVoice: () => { if (liveVoice && !liveVoice.stopped) mic.flush(); },
    muteLiveVoice: (muted: boolean) => {
      if (!liveVoice || liveVoice.stopped) return;
      liveVoice.muted = muted === true;
      mic.setMuted(liveVoice.muted);
    },
    /** What the chat mic has heard so far (finals plus interim), shown live while recording. */
    getChatVoiceText: () => (chatVoice && !chatVoice.stopping ? String(chatVoice.stt.text || '') : ''),
    stop: () => {
      clearTimeout(micWarm);
      clearCache();watcher.reset();answers.resetOwner();inserter.resetOwner?.();
      account++;
      requests.abort();
      clearTimeout(chatVoice?.timer);
      dictation.reset();
      chatVoice?.stt.cancel();
      debugStt?.cancel();
      void stopLiveVoice();
      endMedia?.();
      stopSpeaking();
      uIOhook.stop();
      void mic.stop().catch(() => void 0);
    },
  };
}
