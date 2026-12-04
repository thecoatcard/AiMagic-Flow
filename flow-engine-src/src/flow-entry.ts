// Rewritten entry for the Flow engine. The original `flow/apps/desktop/src/flow-entry.ts` is not in the workspace.
// This file reproduces `startFlowEngine` from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e),
// bundle lines 43494-44083, statement for statement. Differences from the shipped bundle:
//   - Every model call goes through the AiMagic gateway (src/core/gateway.ts) with the signed-in session that
//     main.js supplies in `opts.gateway`. There is no direct Gemini path and no local API key: without a signed-in
//     session every AI entry point fails closed.
import { randomUUID } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, screen } from 'electron';
import { UiohookKey, uIOhook } from 'uiohook-napi';
import { applyAskResult, askFlow } from './core/ask';
import { editSelection } from './core/command';
import { cleanLanguage, rememberApp } from './core/config';
import { classifyError, friendlyMessage } from './core/errors';
import { clearReminder, formatWhen, removeNote, removeReminder, snoozeReminder } from './core/memory';
import { exportPersonalization, importPersonalization } from './core/portability';
import { summarizeStyle } from './core/style';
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
import { processTranscript, cleanupSystemFor } from './core/pipeline';
import { SttSession } from './core/stt';
import { activeAppId, activeWindowTitle } from './desktop/active-window';
import { AnswerWindow } from './desktop/answer-window';
import { MicCapture } from './desktop/capture';
import { ConfigStore } from './desktop/config-store';
import { debugLog } from './desktop/debug-log';
import { Dictation, processWithFallback } from './desktop/dictation';
import { createChatAwareHotkeyTarget, createHotkeyHandler, parseCombo } from './desktop/hotkey';
import { HistoryStore } from './desktop/history-store';
import { Inserter } from './desktop/inserter';
import { MemoryStore } from './desktop/memory-store';
import { Overlay } from './desktop/overlay-window';
import { checkPermissions, openPermissionSettings } from './desktop/permissions';
import { ReminderWatcher } from './desktop/reminder-watcher';
import { setSynthesizer, speak, stopSpeaking } from './desktop/speech';
import { SpeechMeter } from './desktop/speech-gate';
import { UsageStore } from './desktop/usage-store';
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
const commandChordFor = (label: string) => parseCombo(label, KEY_CODES)?.chord ?? { key: -1 };
const chordFor = (id: string): any =>
  isPreset(id)
    ? { key: KEY_CODES[id], ...(id === 'F23' ? { tapOnly: true } : {}) }
    : (parseCombo(id, KEY_CODES)?.chord ?? { key: KEY_CODES[DEFAULT_HOTKEY] });
const asset = (file: string) => path.join(__dirname, '..', 'assets', file);
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const SIGN_IN_MSG = 'Sign in to AiMagic first.';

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
  return friendlyMessage(e);
}

export interface FlowEngineOptions {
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
  onChatVoiceStopping?: (...args: any[]) => void;
  onChatVoiceResult?: (...args: any[]) => void;
}

export function startFlowEngine(opts: FlowEngineOptions = {}) {
  let settings: BrowserWindow | null = null;
  let keyTestUntil = 0;
  let endMedia: (() => void) | null = null;
  const dir = app.getPath('userData');
  const store = new ConfigStore(path.join(dir, 'flow-config.json'));
  const mic = new MicCapture();
  const usage = new UsageStore(path.join(dir, 'usage.json'));
  const history = new HistoryStore(path.join(dir, 'history.json'));
  const memory = new MemoryStore(path.join(dir, 'memory.json'));
  const signedIn = () => !!opts.gateway?.isSignedIn();
  const gatewayConfig = (): GatewayClientConfig => {
    if (!opts.gateway || !opts.gateway.isSignedIn()) {
      throw Object.assign(new Error(SIGN_IN_MSG), { status: 401, code: 'UNAUTHORIZED' });
    }
    return opts.gateway.config();
  };
  // A new client per call keeps the operation and usage hook explicit. It reads the live session each time.
  const cleanupClient = (
    operation: GatewayOperation,
    onUsage?: (u: { inputTokens: number; outputTokens: number }) => void,
  ): CleanupClient => ({
    // Resolved per call: a signed-out session rejects the request instead of throwing while the client is built.
    generate: async (system, user, signal, reqOptions) =>
      createGatewayCleanupClient(gatewayConfig(), { operation, onUsage }).generate(system, user, signal, reqOptions),
  });
  // Natural read-aloud voice. A signed-out session or any failure falls back to the system voice.
  setSynthesizer((text, signal) =>
    createGatewaySpeaker(gatewayConfig(), { operation: 'flow_speak' }).synthesize(text, signal),
  );
  const vocabulary = () => store.get().dictionary.slice(0, 100).map((d: any) => d.term);
  const newStt = () =>
    new SttSession(
      async (handlers) =>
        // Resolved at connect time so a signed-out session becomes a rejected handshake, never a throw here.
        createGatewayLiveConnect(gatewayConfig(), {
          operation: 'flow_live',
          onReauth: async () => (await opts.gateway?.refresh?.()) ?? null,
        })(handlers),
      // Covers HTTP ticket admission + WebSocket upgrade + upstream ready (especially across cold starts).
      { connectTimeoutMs: 15_000 },
    );
  let chatVoice: any = null;
  let debugStt: any = null;
  const processVoice = (transcript: string, event: string, appId?: string, title?: string, serverCleaned?: any) =>
    processTranscript(transcript, {
      config: store.get(),
      appId,
      context: { app: appId, title },
      serverCleaned,
      onGatewayUsage: (u: { input_tokens?: number; output_tokens?: number }) =>
        usage.add({ inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 }),
      client: cleanupClient('flow_cleanup', (u) => usage.add(u)),
      onError: (error: any) =>
        debugLog(event, {
          kind: classifyError(error),
          type: error?.name,
          status: error?.status,
          reason: error instanceof CleanupOutputError ? error.reason : void 0,
        }),
    });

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
    win.setContentProtection(true);
    win.once('ready-to-show', () => win.show());
    void win.loadFile(path.join(__dirname, 'settings.html'));
  }

  const watcher = new ReminderWatcher(
    () => memory.get(),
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
    onClick: openSettings,
    pending: () => watcher.due().length,
    onHover: (on: boolean) => answers.peek(on),
  });
  mic.onLevel = (v: number) => {
    overlay.level(v);
    opts.onSettingsEvent?.('mic:level', v);
    if (settings && !settings.isDestroyed()) settings.webContents.send('mic:level', v);
  };
  if (!store.get().app.guideDismissed && (history.list().length > 0 || usage.current().totals.dictations > 0)) {
    store.update((c: any) => (c.app.guideDismissed = true));
  }
  const answers: any = new AnswerWindow(() => overlay.anchor(), {
    queue: () =>
      watcher.due().map((r: any) => ({
        id: r.id,
        text: r.text,
        when: formatWhen(new Date(r.snoozedUntil ?? r.due), new Date()),
      })),
    done: (id: string) => memory.set(clearReminder(memory.get(), id, new Date())),
    snooze: (id: string) => memory.set(snoozeReminder(memory.get(), id, new Date(), 10)),
  });
  // Load the answer card while the app is idle, so the first answer shows at once.
  setTimeout(() => answers.warm(), 2000).unref?.();
  const isMicMuted = () => !store.get().app.micDeviceId && isInputMuted() === true;
  const inserter = new Inserter();
  const dictation: any = new Dictation({
    canStart: () => !chatVoice && !debugStt,
    isMicMuted,
    mic: {
      start: (onChunk: (c: any) => void) => mic.start(onChunk, store.get().app.micDeviceId || void 0),
      stop: () => mic.stop(),
    },
    newStt,
    activeApp: async () => {
      const id = await activeAppId();
      if (id && store.get().app.recentApps[0] !== id)
        store.update((c: any) => (c.app.recentApps = rememberApp(c.app.recentApps, id)));
      return id;
    },
    command: (selection: string, instruction: string) =>
      editSelection(selection, instruction, {
        config: store.get(),
        client: cleanupClient('flow_command', (u) => usage.add(u)),
        onError: (e: unknown) => debugLog('command-error', { kind: classifyError(e) }),
        onReject: (reason: any) => debugLog('command-reject', { reason }),
      }),
    ask: async (question: string) => {
      const now = new Date();
      const m = memory.get();
      const result = await askFlow(
        question,
        { now, notes: m.notes, reminders: m.reminders, useNotes: store.get().app.askUsesNotes },
        {
          config: store.get(),
          client: cleanupClient('flow_ask', (u) => usage.add(u)),
          onError: (e: unknown) => debugLog('ask-error', { kind: classifyError(e) }),
        },
      );
      if (!result) return null;
      const done = applyAskResult(m, result, now, randomUUID);
      memory.set(done.memory);
      debugLog('ask-action', { action: result.kind });
      return done.message;
    },
    showAnswer: (question: string, answer: string) => answers.show(question, answer),
    speak: (text: string) => speak(text),
    lastSaved: () => history.list()[0]?.text,
    activeTitle: async () => (store.get().app.useWindowContext ? activeWindowTitle() : void 0),
    process: (transcript: string, appId?: string, title?: string, serverCleaned?: any) =>
      processVoice(transcript, 'cleanup-error', appId, title, serverCleaned),
    cleanupSystem: (appId?: string, title?: string) =>
      cleanupSystemFor(store.get(), appId, { app: appId, title }),
    inserter,
    overlay: (s: any) => overlay.show(s),
    log: debugLog,
    now: Date.now,
    recordUsage: (u: any) => usage.add(u),
    cue: (kind: string) => {
      if (store.get().app.soundCues) mic.cue(kind);
    },
    media: restoreOnQuit(ducking(() => store.get().app.muteWhileDictating)),
    recordHistory: (e: any) => {
      if (store.get().app.keepHistory) history.add(e.text, e.app);
    },
    describeError: describeError,
  });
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
  watcher.start();

  ipcMain.handle('debug:record', async (_e, seconds: number) => {
    if (dictation.state !== 'idle' || chatVoice || debugStt) return { ok: false, error: 'Busy' };
    if (!signedIn()) return { ok: false, error: SIGN_IN_MSG };
    if (isMicMuted()) return { ok: false, error: 'Microphone is muted. Unmute it in Windows settings.' };
    const stt = (debugStt = newStt());
    try {
      await mic.start((chunk: any) => stt.pushAudio(chunk), store.get().app.micDeviceId || void 0);
      await new Promise((r) => setTimeout(r, Math.min(Math.max(seconds, 1), 30) * 1e3));
      await mic.stop();
      const r = await stt.finish();
      return { ok: true, text: r.text, finalizeMs: r.finalizeMs, timedOut: r.timedOut };
    } catch (err) {
      return { ok: false, error: describeError(err, 'mic') };
    } finally {
      stt.cancel();
      await mic.stop().catch(() => void 0);
      debugStt = null;
    }
  });
  ipcMain.handle('memory:get', () => memory.get());
  ipcMain.handle('memory:remove-note', (_e, id: unknown) => {
    if (typeof id === 'string') memory.set(removeNote(memory.get(), id));
    return memory.get();
  });
  ipcMain.handle('memory:remove-reminder', (_e, id: unknown) => {
    if (typeof id === 'string') memory.set(removeReminder(memory.get(), id));
    return memory.get();
  });
  ipcMain.handle('history:list', (_e, query: unknown) =>
    history.list(typeof query === 'string' ? query : ''),
  );
  ipcMain.handle('history:copy', async (_e, id: unknown) => {
    const e = typeof id === 'string' ? history.get(id) : void 0;
    if (e) await clipboard.writeText(e.text);
    return !!e;
  });
  ipcMain.handle('history:remove', (_e, id: unknown) => {
    if (typeof id === 'string') history.remove(id);
  });
  ipcMain.handle('history:clear', () => history.clear());
  ipcMain.handle('history:correct', (_e, id: unknown, text: unknown) => {
    const entry = typeof id === 'string' ? history.get(id) : void 0;
    if (!entry || typeof text !== 'string' || !text.trim()) return [];
    const before = entry.text;
    history.update(entry.id, text);
    return learnTerms(before, text, store.get().dictionary.map((d: any) => d.term));
  });
  ipcMain.handle('cue:test', () => {
    mic.cue('start');
    setTimeout(() => mic.cue('stop'), 700);
  });
  ipcMain.handle('usage:get', () => {
    const { month, totals } = usage.current();
    return { month, totals, cost: estimateCost(totals, store.get().app.sttUsdPerHour) };
  });
  const view = () => ({
    app: {
      ...store.get().app,
      hotkey: store.get().app.hotkey || DEFAULT_HOTKEY,
      autostart: app.getLoginItemSettings().openAtLogin,
    },
    hotkeys: HOTKEYS,
    signedIn: signedIn(),
    packaged: app.isPackaged,
  });
  ipcMain.handle('settings:get', view);
  ipcMain.handle('settings:set', (_e, patch: any) => {
    store.update((c: any) => {
      Object.assign(c.app, patch);
      if (!isPreset(c.app.hotkey)) c.app.hotkey = parseCombo(c.app.hotkey, KEY_CODES)?.label ?? '';
      const cmd = parseCombo(c.app.commandHotkey, KEY_CODES);
      c.app.commandHotkey = cmd && cmd.label !== c.app.hotkey ? cmd.label : '';
      const ask = parseCombo(c.app.askHotkey, KEY_CODES);
      c.app.askHotkey = ask && ask.label !== c.app.hotkey && ask.label !== c.app.commandHotkey ? ask.label : '';
    });
    if (typeof patch.autostart === 'boolean' && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: store.get().app.autostart, path: process.execPath });
      opts.onStartupChanged?.();
    }
    if ('overlay' in patch || 'overlayPos' in patch) overlay.refresh();
    return view();
  });
  ipcMain.handle('mics:list', () => mic.listDevices());
  const personal = () => {
    const c = store.get();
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
  ipcMain.handle('personal:get', personal);
  ipcMain.handle('personal:set', (_e, patch: any) => {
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
    });
    return personal();
  });
  ipcMain.handle('style:learn', async (_e, samples: unknown) => {
    if (!signedIn()) return { ok: false, error: SIGN_IN_MSG };
    if (!Array.isArray(samples) || samples.some((s) => typeof s !== 'string'))
      return { ok: false, error: 'Add at least one writing sample.' };
    try {
      const client = cleanupClient('flow_cleanup');
      return { ok: true, style: await summarizeStyle(samples, client) };
    } catch (e) {
      return { ok: false, error: classifyError(e) === 'other' ? errText(e) : describeError(e) };
    }
  });
  ipcMain.handle('personal:export', async () => {
    const r = await dialog.showSaveDialog({
      defaultPath: 'flow-personalization.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false };
    await writeFile(r.filePath, JSON.stringify(exportPersonalization(store.get()), null, 2));
    return { ok: true };
  });
  ipcMain.handle('personal:import', async () => {
    const r = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    const file = r.filePaths[0];
    if (r.canceled || !file) return { ok: false };
    try {
      if ((await stat(file)).size > 1e6) throw new Error('File is too large.');
      const next = importPersonalization(store.get(), JSON.parse(await readFile(file, 'utf8')));
      store.update((c: any) => Object.assign(c, { ...next, app: c.app, models: c.models }));
      return { ok: true, personal: personal() };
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
      keyUp: () => dictationHotkey.keyUp(),
      keyDown: async () => {
        if (chatVoice) return dictationHotkey.keyDown();
        if (!signedIn()) {
          overlay.show({ state: 'error', message: SIGN_IN_MSG });
          return openSettings();
        }
        return dictation.keyDown();
      },
    },
    () => store.get().app.mode,
    () => chordFor(store.get().app.hotkey),
  );
  const commandKey = createHotkeyHandler(
    {
      get state() {
        return dictation.state;
      },
      keyUp: () => dictation.keyUp(),
      keyDown: async () => {
        if (!signedIn()) {
          overlay.show({ state: 'error', message: SIGN_IN_MSG });
          return openSettings();
        }
        return dictation.keyDown('command');
      },
    },
    () => 'hold',
    () => commandChordFor(store.get().app.commandHotkey),
    Date.now,
    { latch: false },
  );
  const askKey = createHotkeyHandler(
    {
      get state() {
        return dictation.state;
      },
      keyUp: () => dictation.keyUp(),
      keyDown: async () => {
        if (!signedIn()) {
          overlay.show({ state: 'error', message: SIGN_IN_MSG });
          return openSettings();
        }
        return dictation.keyDown('ask');
      },
    },
    () => 'hold',
    () => commandChordFor(store.get().app.askHotkey),
    Date.now,
    { latch: false },
  );
  const reportKey = (code: number, type: string) => {
    if (Date.now() > keyTestUntil || code !== chordFor(store.get().app.hotkey).key) return;
    opts.onSettingsEvent?.('keytest:event', { type, at: Date.now() });
    if (settings && !settings.isDestroyed()) settings.webContents.send('keytest:event', { type, at: Date.now() });
  };
  ipcMain.handle('keytest:start', () => {
    keyTestUntil = Date.now() + 2e4;
  });
  uIOhook.on('keydown', (e: any) => {
    reportKey(e.keycode, 'down');
    const mods = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey };
    hotkey.down(e.keycode, mods);
    commandKey.down(e.keycode, mods);
    askKey.down(e.keycode, mods);
  });
  uIOhook.on('keyup', (e: any) => {
    reportKey(e.keycode, 'up');
    hotkey.up(e.keycode);
    commandKey.up(e.keycode);
    askKey.up(e.keycode);
  });
  uIOhook.start();
  overlay.refresh();

  async function startChatVoice() {
    if (chatVoice || debugStt || dictation.state !== 'idle') {
      return { ok: false, error: 'Voice recording already in progress.' };
    }
    if (!signedIn()) return { ok: false, error: SIGN_IN_MSG };
    if (isMicMuted()) {
      debugLog('chat-voice-error', { stage: 'mic', type: 'MicMuted' });
      return { ok: false, error: 'Microphone is muted. Unmute it in Windows settings.' };
    }
    const stt = newStt();
    const meter = new SpeechMeter();
    const starting = mic.start((chunk: any) => {
      meter.push(chunk);
      stt.pushAudio(chunk);
    }, store.get().app.micDeviceId || void 0);
    const active: any = (chatVoice = { stt, meter, starting });
    try {
      await starting;
      if (!active.stopping && store.get().app.soundCues) mic.cue('start');
      return { ok: true };
    } catch (e) {
      stt.cancel();
      await mic.stop().catch(() => void 0);
      if (!active.stopping) chatVoice = null;
      return { ok: false, error: describeError(e, 'mic') };
    }
  }

  async function stopChatVoice() {
    const active = chatVoice;
    if (!active) return { ok: false, error: 'No active voice recording.' };
    if (active.stopPromise) return active.stopPromise;
    active.stopping = true;
    const stoppedAt = Date.now();
    active.stopPromise = (async () => {
      try {
        await active.starting;
        await new Promise((r) => setTimeout(r, 90));
        await mic.stop();
        if (store.get().app.soundCues) mic.cue('stop');
        const r = await active.stt.finish();
        usage.add({ audioSeconds: r.audioSeconds, dictations: 1 });
        debugLog('chat-voice-stt', {
          ms: Date.now() - stoppedAt,
          finalizeMs: r.finalizeMs,
          audioSeconds: r.audioSeconds,
          timedOut: r.timedOut,
        });
        const muted = isMicMuted();
        if (active.meter.chunks === 0) {
          debugLog('chat-voice-gate', { peak: 0, voiced: 0, chunks: 0, muted });
          return { ok: false, error: muted ? 'Microphone is muted. Unmute it in Windows settings.' : 'No audio received from microphone.' };
        }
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
        const cleanupAt = Date.now();
        const processed: any = await processWithFallback(
          () => processVoice(r.text, 'chat-voice-cleanup-error'),
          r.text,
        );
        debugLog('chat-voice-cleanup', { ms: Date.now() - cleanupAt, total: Date.now() - stoppedAt });
        const outText = processed.kind === 'insert' ? processed.text : r.text;
        if (store.get().app.keepHistory && outText.trim()) {
          history.add(outText, 'aimagic-chat');
        }
        return { ok: true, text: outText };
      } catch (e) {
        await mic.stop().catch(() => void 0);
        return { ok: false, error: describeError(e) };
      } finally {
        active.stt.cancel();
        if (chatVoice === active) chatVoice = null;
      }
    })();
    return active.stopPromise;
  }

  return {
    openSettings,
    isSignedIn: signedIn,
    recordUsage: (u: any) => usage.add(u),
    getUsageSummary: () => {
      const { month, totals } = usage.current();
      return {
        month,
        totals,
        cost: estimateCost(totals, store.get().app.sttUsdPerHour),
        model: store.get().models.cleanup,
        sttModel: store.get().models.stt,
        hotkey: store.get().app.hotkey || DEFAULT_HOTKEY,
      };
    },
    reviewCard: () => answers.review(),
    copyLastDictation: () => {
      if (dictation.lastText) void Promise.resolve(clipboard.writeText(dictation.lastText)).catch(() => void 0);
    },
    startChatVoice,
    stopChatVoice,
    isChatVoiceActive: () => !!chatVoice,
    /** What the chat mic has heard so far (finals plus interim), shown live while recording. */
    getChatVoiceText: () => (chatVoice && !chatVoice.stopping ? String(chatVoice.stt.text || '') : ''),
    stop: () => {
      dictation.stt?.cancel();
      chatVoice?.stt.cancel();
      debugStt?.cancel();
      endMedia?.();
      stopSpeaking();
      uIOhook.stop();
      void mic.stop().catch(() => void 0);
    },
  };
}
