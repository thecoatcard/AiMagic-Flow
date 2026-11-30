const { app, BrowserWindow, globalShortcut, ipcMain, desktopCapturer, screen, clipboard, Tray, Menu, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { GoogleGenAI, ThinkingLevel } = require('@google/genai');
const { startFlowEngine } = require('./flow-dist/flow-engine');
const { CaptureBridgeClient, CaptureManager } = require('./capture-manager');
const { prepareAiImagePayload } = require('./image-validator');
const {
  runChatWithWebSearch,
  isStockPriceIntent,
  extractStockTicker,
  fetchYahooStockQuote,
  searchDuckDuckGo,
} = require('./chat-web-search');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.setAppUserModelId('com.aimagicflow.desktop');

let win = null;
let winReady = false;
let windowMaximized = false;
let shouldShowWindow = false;
let pendingWindowMessages = [];
let pendingSettingsPage = null;
let isQuitting = false;
let tray = null;
let toastWin = null;
let pendingToast = null;
let toastTimer = null;
let toastHideTimer = null;
let windowOpacity = 1;
let toastOpacity = 1;
let typingProc = null;
let chatAbort = null;
let flowEngine = null;

const DEFAULT_SHORTCUTS = {
  toggleWindow: 'Alt+Space',
  screenshotSolve: 'Alt+Z',
  typingMode: 'Alt+T',
  quickMcq: 'Alt+M',
  quickCoding: 'Alt+C',
};
let appShortcuts = { ...DEFAULT_SHORTCUTS };

const DEFAULT_MODELS = {
  chat: 'gemini-3.5-flash-lite',
  stt: 'gemini-3.5-transcribe-live',
  cleanup: 'gemini-3.5-flash-lite',
};
let appModels = { ...DEFAULT_MODELS };
let cachedGenAi = { key: '', client: null };
const chatSearchCapabilities = new Map();

const boundsFile = () => path.join(app.getPath('userData'), 'window-bounds.json');
const shortcutsFile = () => path.join(app.getPath('userData'), 'aimagic-shortcuts.json');
const modelsFile = () => path.join(app.getPath('userData'), 'aimagic-models.json');
const captureBridgeExeFile = () => path.join(app.getPath('userData'), 'capture-bridge.exe');
const runtimeSourceFile = (name) => path.join(app.isPackaged ? process.resourcesPath : __dirname, app.isPackaged ? 'app.asar.unpacked' : '', name);

function getGeminiClient() {
  const key = flowEngine?.getKey?.() || '';
  if (!key) return null;
  if (cachedGenAi.client && cachedGenAi.key === key) return cachedGenAi.client;
  cachedGenAi = { key, client: new GoogleGenAI({ apiKey: key }) };
  return cachedGenAi.client;
}

function loadAppModels() {
  try {
    const raw = JSON.parse(fs.readFileSync(modelsFile(), 'utf8'));
    if (raw && typeof raw === 'object') {
      if (typeof raw.chat === 'string' && raw.chat.trim()) appModels.chat = raw.chat.trim();
      if (typeof raw.stt === 'string' && raw.stt.trim()) appModels.stt = raw.stt.trim();
      if (typeof raw.cleanup === 'string' && raw.cleanup.trim()) appModels.cleanup = raw.cleanup.trim();
    }
  } catch {}
  if (flowEngine?.setModels) {
    flowEngine.setModels({ stt: appModels.stt, cleanup: appModels.cleanup });
  }
}

function writeModelPreferences(models) {
  const file = modelsFile();
  fs.writeFileSync(file + '.tmp', JSON.stringify(models, null, 2));
  fs.renameSync(file + '.tmp', file);
}

function saveAppModels(next) {
  writeModelPreferences(next);
  try {
    flowEngine?.setModels?.({ stt: next.stt, cleanup: next.cleanup });
  } catch (error) {
    writeModelPreferences(appModels);
    throw error;
  }
  appModels = next;
  return { ok: true, models: { ...appModels } };
}

let captureBridge = null;
let captureManager = null;

function getCaptureManager() {
  if (!captureManager) {
    captureBridge = new CaptureBridgeClient({
      csPath: runtimeSourceFile('capture-bridge.cs'),
      exePath: captureBridgeExeFile(),
      timeoutMs: 8000,
    });
    captureManager = new CaptureManager({
      bridge: captureBridge,
      desktopCapturer,
      screen,
    });
  }
  return captureManager;
}

// ── Window Bounds Persistence & Multi-Monitor Clamping ───────────────────────

function getDefaultBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = Math.min(workArea.width, Math.max(720, Math.min(940, workArea.width - 40)));
  const height = Math.min(workArea.height, Math.max(500, Math.min(680, workArea.height - 40)));
  return {
    width,
    height,
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
  };
}

function clampBoundsToWorkArea(b) {
  const width = Math.max(720, Math.round(Number(b.width) || 940));
  const height = Math.max(500, Math.round(Number(b.height) || 680));
  const center = { x: Math.round((b.x ?? 0) + width / 2), y: Math.round((b.y ?? 0) + height / 2) };
  const { workArea } = screen.getDisplayNearestPoint(center);
  const w = Math.min(width, workArea.width);
  const h = Math.min(height, workArea.height);
  const x = Math.min(Math.max(Math.round(b.x ?? workArea.x + workArea.width - w - 24), workArea.x), workArea.x + workArea.width - w);
  const y = Math.min(Math.max(Math.round(b.y ?? workArea.y + 70), workArea.y), workArea.y + workArea.height - h);
  return { x, y, width: w, height: h };
}

function loadWindowBounds() {
  try {
    const raw = JSON.parse(fs.readFileSync(boundsFile(), 'utf8'));
    if (raw && typeof raw.x === 'number' && typeof raw.y === 'number') {
      return clampBoundsToWorkArea(raw);
    }
  } catch {}
  return getDefaultBounds();
}

function saveWindowBounds() {
  if (!win || win.isDestroyed()) return;
  try {
    fs.writeFileSync(boundsFile(), JSON.stringify(win.getNormalBounds()));
  } catch {}
}

function resetWindowPosition() {
  const b = getDefaultBounds();
  if (!win || win.isDestroyed()) {
    try { fs.writeFileSync(boundsFile(), JSON.stringify(b)); } catch {}
    showWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  if (win.isMaximized()) win.unmaximize();
  const { workArea } = screen.getDisplayMatching(b);
  win.setMinimumSize(Math.min(720, workArea.width), Math.min(500, workArea.height));
  win.setBounds(b);
  saveWindowBounds();
  showWindow();
}

function loadAppShortcuts() {
  try {
    const raw = JSON.parse(fs.readFileSync(shortcutsFile(), 'utf8'));
    if (raw && typeof raw === 'object') {
      for (const k of Object.keys(DEFAULT_SHORTCUTS)) {
        if (typeof raw[k] === 'string' && raw[k].trim()) {
          appShortcuts[k] = raw[k].trim();
        }
      }
    }
  } catch {}
}

function saveAppShortcuts() {
  try {
    fs.writeFileSync(shortcutsFile(), JSON.stringify(appShortcuts, null, 2));
  } catch {}
}

function registerAppShortcuts() {
  globalShortcut.unregisterAll();
  const entries = [
    ['toggleWindow', appShortcuts.toggleWindow, toggleWindow],
    ['screenshotSolve', appShortcuts.screenshotSolve, triggerAltZ],
    ['typingMode', appShortcuts.typingMode, toggleTypingMode],
    ['quickMcq', appShortcuts.quickMcq, solveMcqFromScreen],
    ['quickCoding', appShortcuts.quickCoding, solveCodingFromScreen],
  ];
  const failed = [];
  for (const [id, accel, fn] of entries) {
    if (!accel) continue;
    try {
      if (!globalShortcut.register(accel, fn)) failed.push({ id, accel });
    } catch {
      failed.push({ id, accel });
    }
  }
  return { ok: failed.length === 0, failed, shortcuts: { ...appShortcuts } };
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const openAtLogin = app.getLoginItemSettings().openAtLogin;
  const typingActive = !!typingProc;
  tray.setToolTip(typingActive ? 'AiMagic Flow — Typing Mode ON' : `AiMagic Flow — Ready (${appShortcuts.toggleWindow})`);
  const menu = Menu.buildFromTemplate([
    { label: `Show / Hide AiMagic Flow (${appShortcuts.toggleWindow})`, click: toggleWindow },
    { label: 'AiMagic Flow Settings & Dictation…', click: () => flowEngine?.openSettings() },
    { label: 'Copy Last Dictation', click: () => flowEngine?.copyLastDictation() },
    { label: 'Review Answer or Reminder…', click: async () => {
      try {
        if (!await flowEngine?.reviewCard()) showToast('No answer or reminder to review.');
      } catch (error) {
        console.error('Could not open the answer or reminder', error);
        showToast('Could not open the answer or reminder.');
      }
    } },
    { type: 'separator' },
    { label: `Capture & Solve (${appShortcuts.screenshotSolve})`, click: triggerAltZ },
    { label: `Quick MCQ (${appShortcuts.quickMcq})`, click: solveMcqFromScreen },
    { label: `Quick Code (${appShortcuts.quickCoding})`, click: solveCodingFromScreen },
    { label: `Typing Mode (${appShortcuts.typingMode})`, type: 'checkbox', checked: typingActive, click: toggleTypingMode },
    { type: 'separator' },
    {
      label: 'Launch at Windows Startup',
      type: 'checkbox',
      checked: openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked });
        sendWindowMessage('settings:startup-changed', app.getLoginItemSettings().openAtLogin);
        updateTrayMenu();
      },
    },
    { label: 'Reset Window Position', click: resetWindowPosition },
    { type: 'separator' },
    { label: 'Quit AiMagic Flow', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  const trayIcon = path.join(__dirname, 'assets', process.platform === 'win32' ? 'tray.ico' : 'tray.png');
  tray = new Tray(trayIcon);
  tray.on('click', toggleWindow);
  updateTrayMenu();
}

// ── Main Window ──────────────────────────────────────────────────────────────

function createWindow() {
  if (win && !win.isDestroyed()) return win;
  winReady = false;
  const bounds = loadWindowBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    minWidth: Math.min(720, workArea.width),
    minHeight: Math.min(500, workArea.height),
    x: bounds.x,
    y: bounds.y,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: '#121417',
    resizable: true,
    hasShadow: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  // Applies Win32 SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) on Windows 10 2004+/11.
  win.setContentProtection(true);
  win.setOpacity(windowOpacity);
  win.loadFile('index.html');
  win.once('ready-to-show', () => {
    winReady = true;
    for (const { channel, payload } of pendingWindowMessages.splice(0)) {
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    }
    if (pendingSettingsPage) {
      win.webContents.send('settings:page', pendingSettingsPage);
      pendingSettingsPage = null;
    }
    if (shouldShowWindow) showWindow();
  });
  win.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('closed', () => {
    win = null;
    winReady = false;
    windowMaximized = false;
  });
  win.on('maximize', () => {
    windowMaximized = true;
    updateWindowPresentation();
    sendWindowMessage('window:maximized', true);
  });
  win.on('unmaximize', () => {
    windowMaximized = false;
    updateWindowPresentation();
    sendWindowMessage('window:maximized', false);
  });
  win.on('minimize', () => {
    // Minimize returns the window to its tray-oriented overlay behavior.
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setSkipTaskbar(true);
  });
  win.on('restore', () => updateWindowPresentation());
  const syncMinimumSize = () => {
    if (!win || win.isDestroyed()) return;
    const { workArea } = screen.getDisplayMatching(win.getBounds());
    win.setMinimumSize(Math.min(720, workArea.width), Math.min(500, workArea.height));
  };
  screen.on('display-metrics-changed', syncMinimumSize);
  win.once('closed', () => screen.removeListener('display-metrics-changed', syncMinimumSize));
  win.on('moved', () => {
    syncMinimumSize();
    saveWindowBounds();
  });
  win.on('resized', saveWindowBounds);
  return win;
}

// Keep compact mode as a topmost overlay, while a maximized window behaves like a regular app.
function updateWindowPresentation() {
  if (!win || win.isDestroyed()) return;
  if (windowMaximized) {
    win.setAlwaysOnTop(false);
    win.setSkipTaskbar(false);
  } else {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setSkipTaskbar(true);
  }
}

// Windows refuses foreground focus to a window shown from a hotkey; focusing the
// window and webContents makes the inputs accept typing without changing max mode.
function showWindow() {
  if (isQuitting) return;
  shouldShowWindow = true;
  if (!win || win.isDestroyed()) createWindow();
  if (!winReady) return;
  shouldShowWindow = false;
  updateWindowPresentation();
  win.show();
  win.setContentProtection(true);
  win.focus();
  win.webContents.focus();
  win.webContents.send('window:shown');
}

function sendWindowMessage(channel, payload) {
  if (!win || win.isDestroyed()) return;
  if (!winReady) {
    pendingWindowMessages.push({ channel, payload });
    return;
  }
  win.webContents.send(channel, payload);
}

function openSettingsPage(page) {
  pendingSettingsPage = page;
  showWindow();
  if (winReady && pendingSettingsPage) {
    sendWindowMessage('settings:page', pendingSettingsPage);
    pendingSettingsPage = null;
  }
}

function toggleWindow() {
  if (win && !win.isDestroyed() && win.isVisible()) win.hide();
  else showWindow();
}

// Captures the display under the cursor (or targeted window) with protection diagnostics and validation.
async function captureScreen(opts = {}) {
  const cm = getCaptureManager();
  let wasVisible = false;
  let toastWasVisible = false;

  return cm.capture({
    ...opts,
    hideOverlays: async () => {
      wasVisible = win && !win.isDestroyed() && win.isVisible();
      toastWasVisible = toastWin && !toastWin.isDestroyed() && toastWin.isVisible();
      if (wasVisible) win.hide();
      if (toastWasVisible) toastWin.hide();
      if (wasVisible || toastWasVisible) {
        await new Promise((r) => setTimeout(r, 60));
      }
    },
    restoreOverlays: async () => {
      if (wasVisible) showWindow();
      if (toastWasVisible && toastWin && !toastWin.isDestroyed() && !toastWin.isVisible()) {
        toastWin.showInactive();
      }
    },
  });
}

async function triggerAltZ() {
  if (!flowEngine?.hasKey()) {
    showWindow();
    showToast('API key required.', 2500);
    return;
  }
  const res = await captureScreen();
  if (!res || !res.success || !res.dataUrl) {
    showToast(res?.error || 'Capture failed.', 3000);
    return;
  }
  showWindow();
  sendWindowMessage('chat:screenshot', {
    dataUrl: res.dataUrl,
    provider: res.provider,
    diagnostics: res.diagnostics,
  });
}

function formatGeminiError(err) {
  const msg = err?.message || String(err || 'Gemini request failed.');
  if (/API_KEY_INVALID|API key not valid|401|403/i.test(msg)) {
    return 'Invalid Gemini API key. Please check your key in Settings.';
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return 'Gemini rate limit or quota exceeded. Please wait and try again.';
  }
  return msg;
}

// Streams a generation directly from Gemini to the renderer: chat:chunk / chat:done / chat:error.
async function startChat({ prompt, systemInstruction, history, imageData, requestId }) {
  const send = (channel, value) => sendWindowMessage(channel, { requestId, value });
  const reportActivity = (message) => send('chat:activity', { message });
  if (!flowEngine?.hasKey()) return send('chat:error', 'Add your Gemini API key first.');

  if (chatAbort) {
    chatAbort.abort();
    chatAbort = null;
  }
  const controller = new AbortController();
  chatAbort = controller;

  const contents = [];
  if (Array.isArray(history)) {
    for (const item of history) {
      if (!item || !item.text) continue;
      contents.push({
        role: item.role === 'model' ? 'model' : 'user',
        parts: [{ text: String(item.text) }],
      });
    }
  }

  const userParts = [];
  if (imageData) {
    const prepared = prepareAiImagePayload(imageData);
    if (prepared && prepared.base64) {
      userParts.push({ inlineData: { mimeType: prepared.mimeType, data: prepared.base64 } });
    }
  }
  userParts.push({ text: prompt });
  contents.push({ role: 'user', parts: userParts });

  try {
    const ai = getGeminiClient();
    const model = appModels.chat || flowEngine.getModel();
    let modelStarted = false;
    const response = await runChatWithWebSearch({
      model,
      prompt,
      contents,
      systemInstruction,
      signal: controller.signal,
      capabilities: chatSearchCapabilities,
      generateStream: ({ model: selectedModel, contents: requestContents, systemInstruction: system, signal, tools }) =>
        ai.models.generateContentStream({
          model: selectedModel,
          contents: requestContents,
          config: {
            ...(system ? { systemInstruction: system } : {}),
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            abortSignal: signal,
            ...(tools ? { tools } : {}),
          },
        }),
      generateToolCall: ({ model: selectedModel, contents: requestContents, systemInstruction: system, signal, tools }) =>
        ai.models.generateContent({
          model: selectedModel,
          contents: requestContents,
          config: {
            ...(system ? { systemInstruction: system } : {}),
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            abortSignal: signal,
            ...(tools?.length ? { tools } : {}),
          },
        }),
      callTool: async (name, args, { signal }) => {
        if (name === 'web_search') {
          reportActivity('Searching DuckDuckGo');
          const results = await searchDuckDuckGo(String(args.query || ''), { signal });
          reportActivity(results.length ? `DuckDuckGo found ${results.length} results` : 'DuckDuckGo found no results');
          return { results, sources: results.map(({ title, url }) => ({ title, url })) };
        }
        if (name === 'get_stock_quote') {
          const symbol = String(args.symbol || '').trim().toUpperCase();
          reportActivity(`Getting the latest ${symbol} quote from Yahoo Finance`);
          const quote = await fetchYahooStockQuote(symbol, { signal });
          reportActivity(`Yahoo Finance returned ${quote.session.toLowerCase()} pricing`);
          return { quote, sources: [{ title: `${quote.name} quote`, url: quote.url }] };
        }
        throw new Error(`Unknown tool: ${name}`);
      },
      onActivity: reportActivity,
      sendText: (text) => {
        if (!modelStarted) {
          modelStarted = true;
          reportActivity('Writing the response');
        }
        send('chat:chunk', text);
      },
    });

    if (response.usage) {
      flowEngine.recordUsage({
        inputTokens: response.usage.promptTokenCount ?? 0,
        outputTokens: (response.usage.candidatesTokenCount ?? 0) + (response.usage.thoughtsTokenCount ?? 0),
      });
    }
    let marketQuote = response.quote || null;
    if (!marketQuote && !response.aborted && isStockPriceIntent(prompt) && (response.usedGoogleSearch || response.sources.length)) {
      const symbol = extractStockTicker(prompt);
      if (symbol) {
        reportActivity(`Checking the exact ${symbol} price with Yahoo Finance`);
        try { marketQuote = await fetchYahooStockQuote(symbol, { signal: controller.signal }); } catch {}
        if (marketQuote) response.sources.unshift({ title: `${marketQuote.name} quote`, url: marketQuote.url });
      }
    }
    if (!response.aborted && marketQuote) {
      send('chat:quote', marketQuote);
    }
    if (response.sources.length) send('chat:sources', response.sources);
    send('chat:done', controller.signal.aborted || response.aborted ? null : response.text);
  } catch (e) {
    if (e && e.name === 'AbortError') {
      send('chat:done', null);
    } else {
      send('chat:error', formatGeminiError(e));
    }
  } finally {
    if (chatAbort === controller) chatAbort = null;
  }
}

app.on('browser-window-created', (_e, bw) => {
  bw.setContentProtection(true);
});

app.on('second-instance', () => {
  showWindow();
});
app.on('activate', () => showWindow());
app.on('before-quit', () => { isQuitting = true; });

app.whenReady().then(() => {
  flowEngine = startFlowEngine({
    onStartupChanged: updateTrayMenu,
    onKeyChanged: (hasKey) => {
      if (!hasKey) sendWindowMessage('auth:revoked');
    },
    onOpenSettings: () => {
      openSettingsPage('dictation');
    },
    onSettingsEvent: (ch, data) => {
      sendWindowMessage(ch, data);
    },
    onChatVoiceStopping: () => sendWindowMessage('chat:voice-stopping'),
    onChatVoiceResult: (result) => sendWindowMessage('chat:voice-result', result),
  });
  createTray();
  require('./updates').startUpdates(app, ipcMain, sendWindowMessage);

  ipcMain.handle('auth:status', () => !!flowEngine?.hasKey());
  ipcMain.handle('aimagic:key-set', (_e, key) => flowEngine.setKey(key));
  ipcMain.handle('aimagic:key-test', () => flowEngine.testKey());
  ipcMain.handle('auth:logout', () => flowEngine.clearKey());
  ipcMain.handle('account:stats', fetchAccountStats);
  ipcMain.on('flow:open-settings', () => flowEngine?.openSettings());
  ipcMain.handle('chat:voice-start', () => flowEngine.startChatVoice());
  ipcMain.handle('chat:voice-stop', () => flowEngine.stopChatVoice());
  ipcMain.on('settings:window-opacity', (_e, pct) => {
    windowOpacity = Math.max(0.1, Math.min(1, (Number(pct) || 100) / 100));
    if (win && !win.isDestroyed()) {
      win.setOpacity(windowOpacity);
    }
  });
  ipcMain.on('settings:toast-opacity', (_e, pct) => {
    toastOpacity = Math.max(0.1, Math.min(1, (Number(pct) || 100) / 100));
    if (toastWin && !toastWin.isDestroyed()) {
      toastWin.setOpacity(toastOpacity);
    }
  });
  ipcMain.handle('settings:get-startup', () => app.getLoginItemSettings().openAtLogin);
  ipcMain.handle('settings:set-startup', (_e, enabled) => {
    app.setLoginItemSettings({ openAtLogin: !!enabled });
    updateTrayMenu();
    return app.getLoginItemSettings().openAtLogin;
  });
  ipcMain.handle('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });
  ipcMain.handle('links:open-external', async (event, value) => {
    if (!win || event.sender !== win.webContents || typeof value !== 'string' || value.length > 2048) return false;
    try {
      const url = new URL(value);
      if (!['http:', 'https:', 'mailto:'].includes(url.protocol) || url.username || url.password) return false;
      await shell.openExternal(url.href);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('capture', () => captureScreen());
  ipcMain.handle('capture:list-windows', () => getCaptureManager().listWindows());
  ipcMain.handle('capture:diagnose', (_e, hwnd) => {
    if (typeof hwnd !== 'string' && typeof hwnd !== 'number') {
      return { success: false, errorCode: 'ERR_INVALID_INPUT', error: 'Invalid window handle.' };
    }
    return getCaptureManager().diagnoseWindow(String(hwnd));
  });
  ipcMain.handle('capture:window', (_e, hwnd) => {
    if (typeof hwnd !== 'string' && typeof hwnd !== 'number') {
      return { success: false, errorCode: 'ERR_INVALID_INPUT', error: 'Invalid window handle.' };
    }
    return captureScreen({ target: { windowHandle: String(hwnd) } });
  });
  ipcMain.on('chat:start', (_e, req) => startChat(req));
  ipcMain.on('chat:stop', () => {
    if (chatAbort) {
      chatAbort.abort();
      chatAbort = null;
    }
  });
  ipcMain.on('window:hide', () => win && !win.isDestroyed() && win.hide());
  ipcMain.on('window:minimize', () => win && !win.isDestroyed() && win.minimize());
  ipcMain.on('window:toggle-maximize', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle('window:is-maximized', () => !!win && !win.isDestroyed() && win.isMaximized());
  ipcMain.on('window:reset', resetWindowPosition);
  ipcMain.on('window:resize', (_e, w, h) => {
    if (!win || win.isDestroyed()) return;
    const nw = Number(w), nh = Number(h);
    if (!Number.isFinite(nw) || !Number.isFinite(nh)) return;
    const [bx, by] = win.getPosition();
    const clamped = clampBoundsToWorkArea({ x: bx, y: by, width: nw, height: nh });
    win.setSize(clamped.width, clamped.height);
  });

  let lastShortcutReg = { ok: true, failed: [], shortcuts: { ...DEFAULT_SHORTCUTS } };

  ipcMain.handle('shortcuts:get', () => ({
    shortcuts: { ...appShortcuts },
    defaults: { ...DEFAULT_SHORTCUTS },
    failed: lastShortcutReg.failed,
  }));
  ipcMain.handle('shortcuts:set', (_e, patch) => {
    if (!patch || typeof patch !== 'object') return { ok: false, error: 'Invalid shortcut.' };
    const next = { ...appShortcuts };
    const changedKeys = [];
    for (const k of Object.keys(DEFAULT_SHORTCUTS)) {
      if (typeof patch[k] === 'string' && patch[k].trim()) {
        const val = patch[k].trim();
        if (val !== next[k]) changedKeys.push(k);
        next[k] = val;
      }
    }
    const vals = Object.values(next).map((v) => v.toLowerCase());
    if (new Set(vals).size !== vals.length) {
      return { ok: false, error: 'Shortcut already assigned.', shortcuts: { ...appShortcuts }, failed: lastShortcutReg.failed };
    }
    const prev = { ...appShortcuts };
    appShortcuts = next;
    const res = registerAppShortcuts();
    const newlyFailed = res.failed.filter((f) => changedKeys.includes(f.id));
    if (newlyFailed.length) {
      appShortcuts = prev;
      lastShortcutReg = registerAppShortcuts();
      return {
        ok: false,
        error: `${newlyFailed.map((f) => f.accel).join(', ')} in use by another app.`,
        shortcuts: { ...appShortcuts },
        failed: lastShortcutReg.failed,
      };
    }
    lastShortcutReg = res;
    saveAppShortcuts();
    updateTrayMenu();
    return res;
  });
  ipcMain.handle('shortcuts:reset', () => {
    appShortcuts = { ...DEFAULT_SHORTCUTS };
    saveAppShortcuts();
    updateTrayMenu();
    lastShortcutReg = registerAppShortcuts();
    return lastShortcutReg;
  });

  ipcMain.handle('models:get', () => ({
    models: { ...appModels, ...(flowEngine?.getModels?.() || {}) },
    defaults: { ...DEFAULT_MODELS },
  }));
  ipcMain.handle('models:set', (_e, patch) => {
    if (!patch || typeof patch !== 'object') return { ok: false, error: 'Invalid model settings.' };
    const next = { ...appModels };
    for (const key of Object.keys(DEFAULT_MODELS)) {
      if (typeof patch[key] === 'string' && patch[key].trim()) next[key] = patch[key].trim();
    }
    return saveAppModels(next);
  });
  ipcMain.handle('models:reset', () => saveAppModels({ ...DEFAULT_MODELS }));

  loadAppModels();
  loadAppShortcuts();
  updateTrayMenu();
  lastShortcutReg = registerAppShortcuts();

  // Remove an obsolete typing helper without starting hidden renderer or compiler work.
  setImmediate(() => {
    try { fs.rmSync(path.join(app.getPath('userData'), 'typing-hook.exe'), { force: true }); } catch {}
  });
});

// ── Toast Overlay (non-focusable, click-through) ──────────────────────────────

function ensureToastWindow() {
  if (toastWin && !toastWin.isDestroyed()) return toastWin;
  const { workArea } = screen.getPrimaryDisplay();
  const width = 720;
  const height = 220;
  toastWin = new BrowserWindow({
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + workArea.height - height - 12),
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: path.join(__dirname, 'toast-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  toastWin.setIgnoreMouseEvents(true);
  toastWin.setAlwaysOnTop(true, 'screen-saver');
  toastWin.setContentProtection(true);
  toastWin.setOpacity(toastOpacity);
  toastWin.loadFile('toast.html');
  return toastWin;
}

async function fetchAccountStats() {
  if (!flowEngine) return { ok: false, error: 'Flow engine not initialized.' };
  return {
    ok: true,
    hasKey: flowEngine.hasKey(),
    summary: flowEngine.getUsageSummary(),
  };
}

function showToast(message, autoHideMs = 2500) {
  const tw = ensureToastWindow();
  if (pendingToast) {
    tw.webContents.removeListener('did-finish-load', pendingToast);
    pendingToast = null;
  }
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (toastHideTimer) {
    clearTimeout(toastHideTimer);
    toastHideTimer = null;
  }
  const sendMsg = () => {
    pendingToast = null;
    if (tw.isDestroyed()) return;
    tw.setAlwaysOnTop(true, 'screen-saver');
    tw.setOpacity(toastOpacity);
    tw.showInactive();
    tw.setContentProtection(true);
    tw.webContents.send('toast:update', message);
    if (autoHideMs > 0) {
      toastTimer = setTimeout(() => {
        toastTimer = null;
        if (!tw.isDestroyed()) {
          tw.webContents.send('toast:clear');
          toastHideTimer = setTimeout(() => {
            toastHideTimer = null;
            if (!tw.isDestroyed()) tw.hide();
          }, 200);
        }
      }, autoHideMs);
    }
  };
  if (tw.webContents.isLoading()) {
    pendingToast = sendMsg;
    tw.webContents.once('did-finish-load', sendMsg);
  } else sendMsg();
}

// ── Trigger-Based Typing Mode (Alt+T toggles) ────────────────────────────────

function stopTypingMode() {
  if (typingProc) {
    try {
      typingProc.kill();
    } catch {}
    typingProc = null;
    updateTrayMenu();
  }
}

function toggleTypingMode() {
  if (typingProc) {
    stopTypingMode();
    showToast('Typing Mode: OFF', 2000);
    return;
  }

  const raw = clipboard.readText() || '';
  const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!text) {
    showToast('Clipboard empty.', 2000);
    return;
  }

  const csPath = runtimeSourceFile('typing-hook.cs');
  if (!fs.existsSync(csPath)) {
    showToast('Typing Mode failed.', 2500);
    return;
  }

  const b64 = Buffer.from(text, 'utf8').toString('base64');
  const psCmd =
    'Add-Type -Path $env:AIMAGIC_HOOK_CS -ReferencedAssemblies System.Windows.Forms,System.Drawing; ' +
    '[TypingHook]::RunFromBase64([Console]::In.ReadLine())';
  const proc = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, AIMAGIC_HOOK_CS: csPath },
    }
  );
  proc.stdin.write(b64 + '\n');
  proc.stdin.end();

  typingProc = proc;
  updateTrayMenu();

  let outBuf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    outBuf += chunk;
    const lines = outBuf.split(/\r?\n/);
    outBuf = lines.pop();
    for (const line of lines) {
      const msg = line.trim();
      if (msg === 'READY') {
        showToast('Typing Mode: ON', 0);
      } else if (msg === 'DONE') {
        if (typingProc === proc) {
          typingProc = null;
          updateTrayMenu();
        }
        showToast('Typing done.', 2000);
      }
    }
  });

  proc.on('exit', () => {
    if (typingProc === proc) {
      typingProc = null;
      updateTrayMenu();
    }
  });
}

// ── Quick MCQ Solver (Alt+M) ──────────────────────────────────────────────────

let mcqInFlight = false;

async function fetchWithRetry(url, options, { retries = 1, timeoutMs = 45000 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (res.status >= 500 && res.status !== 503 && attempt < retries) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
    }
  }
  throw lastErr;
}

async function solveMcqFromScreen() {
  if (mcqInFlight) return;
  if (!flowEngine?.hasKey()) {
    showToast('API key required.', 2500);
    return;
  }

  mcqInFlight = true;
  try {
    const cap = await captureScreen();
    if (!cap || !cap.success || !cap.dataUrl) {
      showToast(cap?.error || 'Capture failed.', 3000);
      return;
    }
    const prepared = prepareAiImagePayload(cap.dataUrl);
    if (!prepared || !prepared.base64) {
      showToast('Image encode failed.', 3000);
      return;
    }

    showToast('Solving MCQs…', 0);

    const mcqPrompt =
      'Read the multiple choice question(s) visible in the screenshot and return ONLY the correct answer(s), with zero explanation or preamble.\n' +
      '- Single MCQ: return "<OptionLetter>) <Exact Option Text>" (or just the exact option text if no letters are shown).\n' +
      '- Multiple MCQs: return one per line as "Q1: <OptionLetter>) <Exact Option Text>", "Q2: ...", etc.\n' +
      '- If no MCQ is visible, reply "No MCQ detected on screen."';

    const ai = getGeminiClient();
    const res = await ai.models.generateContent({
      model: appModels.chat || flowEngine.getModel(),
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: prepared.mimeType, data: prepared.base64 } },
            { text: mcqPrompt },
          ],
        },
      ],
      config: {
        temperature: 0,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
    });

    if (res.usageMetadata) {
      flowEngine.recordUsage({
        inputTokens: res.usageMetadata.promptTokenCount ?? 0,
        outputTokens: (res.usageMetadata.candidatesTokenCount ?? 0) + (res.usageMetadata.thoughtsTokenCount ?? 0),
      });
    }

    const answer = (res.text || '').trim();
    showToast(answer || 'No answer returned.', 8000);
  } catch (err) {
    showToast(formatGeminiError(err), 4000);
  } finally {
    mcqInFlight = false;
  }
}

// ── Quick Coding Solver (Alt+C) ───────────────────────────────────────────────

let codingInFlight = false;

async function solveCodingFromScreen() {
  if (codingInFlight) return;
  if (!flowEngine?.hasKey()) {
    showToast('API key required.', 2500);
    return;
  }

  codingInFlight = true;
  try {
    const cap = await captureScreen();
    if (!cap || !cap.success || !cap.dataUrl) {
      showToast(cap?.error || 'Capture failed.', 3000);
      return;
    }
    const prepared = prepareAiImagePayload(cap.dataUrl);
    if (!prepared || !prepared.base64) {
      showToast('Image encode failed.', 3000);
      return;
    }

    showToast('Solving code…', 0);

    const codingPrompt =
      'Analyze the coding problem visible in the screenshot.\n' +
      'IMPORTANT — PARTIAL / TRUNCATED QUESTION HANDLING: If only half or part of the problem is visible (e.g., scrolled mid-way, cut-off text, or only the function signature / starter code / sample test cases are shown), smartly infer and predict the complete problem requirements from all visible clues (problem title, partial description, function/class signature, parameter names/types, constraints, and sample inputs/outputs) before solving.\n' +
      'OUTPUT RULES — follow strictly:\n' +
      '1. Output ONLY the complete, working, executable code.\n' +
      '2. Match the programming language and exact starter function/class signature visible on screen.\n' +
      '3. ZERO comments anywhere in the code (no //, /* */, #, --, <!-- -->).\n' +
      '4. NO markdown code fences (```), NO language header, NO explanation, NO prose.\n' +
      '5. If no coding problem is visible, reply exactly: NO_CODING_PROBLEM';

    const ai = getGeminiClient();
    const res = await ai.models.generateContent({
      model: appModels.chat || flowEngine.getModel(),
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: prepared.mimeType, data: prepared.base64 } },
            { text: codingPrompt },
          ],
        },
      ],
      config: {
        temperature: 0,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
    });

    if (res.usageMetadata) {
      flowEngine.recordUsage({
        inputTokens: res.usageMetadata.promptTokenCount ?? 0,
        outputTokens: (res.usageMetadata.candidatesTokenCount ?? 0) + (res.usageMetadata.thoughtsTokenCount ?? 0),
      });
    }

    let code = (res.text || '').trim();
    if (!code || code === 'NO_CODING_PROBLEM') {
      showToast('No code problem found.', 2500);
      return;
    }

    const fenced = code.match(/^```[\w+-]*\r?\n([\s\S]*?)```\s*$/);
    if (fenced) {
      code = fenced[1].trim();
    } else {
      code = code.replace(/^```[\w+-]*\r?\n?/, '').replace(/```\s*$/, '').trim();
    }

    clipboard.writeText(code);
    showToast(`Code copied (${appShortcuts.typingMode} to type)`, 3500);
  } catch (err) {
    showToast(formatGeminiError(err), 4000);
  } finally {
    codingInFlight = false;
  }
}

app.on('will-quit', () => {
  stopTypingMode();
  flowEngine?.stop();
  if (captureBridge) captureBridge.shutdown().catch(() => {});
  globalShortcut.unregisterAll();
  if (toastWin && !toastWin.isDestroyed()) toastWin.destroy();
  if (tray && !tray.isDestroyed()) tray.destroy();
});
