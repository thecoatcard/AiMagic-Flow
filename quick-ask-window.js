'use strict';
const path = require('node:path');

function boundsFor(anchor, area) {
  const margin = 10, gap = 28;
  const width = Math.max(100, Math.min(420, area.width - margin * 2));
  const height = Math.max(100, Math.min(380, area.height - margin * 2));
  const clamp = (n, low, high) => Math.min(Math.max(n, low), Math.max(low, high));
  const above = anchor.y - area.y - gap, below = area.y + area.height - anchor.y - gap;
  return { width, height,
    x: Math.round(clamp(anchor.x - width / 2, area.x + margin, area.x + area.width - width - margin)),
    y: Math.round(clamp(above >= height || above >= below ? anchor.y - gap - height : anchor.y + gap,
      area.y + margin, area.y + area.height - height - margin)) };
}

// Trusted, dedicated window. It exposes only decisions for the currently pending
// Quick Ask card, cancellation, and the visible answer's Copy/Read controls.
function createQuickAskWindow({ BrowserWindow, ipcMain, screen, clipboard, anchor, theme, state, decide,
  cancel, speak, stopSpeech, onUnavailable = () => {} }) {
  let win = null, ready = false, view = null, lastResult = null, suppressed = false, steps = [];
  const record = label => { const text = String(label || '').slice(0,180); if (text && steps.at(-1) !== text) steps = [...steps,text].slice(-12); };
  let focusPending = false;
  const own = e => !!win && !win.isDestroyed() && ready && win.isVisible() && win.isFocused()
    && e?.sender === win.webContents && e?.senderFrame === win.webContents.mainFrame;
  const send = event => { if (ready && win && !win.isDestroyed()) win.webContents.send('quick-ask-panel:event', event); };
  const place = () => {
    if (!win || win.isDestroyed()) return;
    const at = anchor() || screen.getCursorScreenPoint();
    win.setBounds(boundsFor(at, screen.getDisplayNearestPoint(at).workArea));
  };
  function snapshot() {
    const current = state();
    if (current) return { ...view, type: 'snapshot', theme: theme(), id: current.id, status: current.status, pending: current.pending, steps };
    return { ...(view || { kind: 'empty' }), type: 'snapshot', theme: theme(), pending: [], steps: view?.steps || steps };
  }
  function show(focus = false) {
    if (suppressed) return;
    focusPending ||= focus;
    if (!win || win.isDestroyed()) {
      ready = false;
      try {
        win = new BrowserWindow({
          ...boundsFor(anchor() || screen.getCursorScreenPoint(), screen.getDisplayNearestPoint(anchor() || screen.getCursorScreenPoint()).workArea),
          show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false,
          maximizable: false, skipTaskbar: true, alwaysOnTop: true, focusable: true,
          backgroundColor: '#00000000',
          webPreferences: { preload: path.join(__dirname, 'quick-ask-preload.js'),
            contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false },
        });
        const created = win;
        created.webContents.on('will-navigate', e => e.preventDefault());
        created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        created.webContents.on('render-process-gone', () => { if (created === win) { close(); onUnavailable(); } });
        created.on('closed', () => {
          if (created !== win) return;
          ready = false; win = null;
          if (view?.kind === 'working') { suppressed = true; cancel(); }
        });
        created.loadFile(path.join(__dirname,'quick-ask-panel.html'), { query: { theme: theme() } }).then(() => {
          if (created !== win || created.isDestroyed()) return;
          ready = true;
          if (suppressed) return;
          send(snapshot());
          show(focusPending);
        }).catch(() => { if (created === win) { close(); created.destroy(); onUnavailable(); } });
      } catch { close(); onUnavailable(); }
      return;
    }
    if (!ready) return;
    place();
    if (focusPending) { focusPending = false; win.show(); win.focus(); win.webContents.focus(); }
    else if (!win.isVisible()) win.showInactive();
  }
  function close() {
    suppressed = true; focusPending = false;
    if (view?.kind === 'working') cancel();
    stopSpeech?.();
    view = null;
    if (win && !win.isDestroyed()) win.hide();
  }
  function reset() { close(); lastResult = null; steps = []; }
  function begin() {
    suppressed = false; lastResult = null; steps = [];
    record('Listening');
    view = { kind:'working', status:'Listening' };
    send(snapshot()); show();
  }
  function status(s) {
    if (!s || !['listening','processing','error'].includes(s.state)) return;
    if (suppressed) return;
    if (s.state === 'error') {
      view = { kind:'error', status: String(s.message || 'Ask could not finish.') };
      record(view.status);
      send(snapshot()); show(); return;
    }
    if (state()) return; // the shared tool pipeline publishes its actual progress
    view = { kind:'working', status:s.state === 'listening' ? 'Listening' : String(s.message || 'Working on Quick Ask') };
    record(view.status);
    send(snapshot()); show();
  }
  function event(event) {
    if (!event || suppressed) return;
    if (event.type === 'state') {
      view = { kind:'working', id:event.id, status:event.status };
      record(event.status);
      send({ ...event, steps }); show();
    } else if (event.type === 'approval') {
      send(event);
    } else if (event.type === 'finished' && view?.id === event.id) {
      view = { kind:'working', status:'Finishing Quick Ask' };
      send(snapshot());
    }
  }
  function answer(question, text) {
    if (suppressed || typeof text !== 'string') return;
    lastResult = { kind:'result', question:String(question || '').slice(0,8000), answer:text.slice(0,8000), status:'Done', steps: [...steps] };
    view = lastResult;
    send(snapshot()); show();
  }
  function review() {
    if (!lastResult) return false;
    suppressed = false;
    view = lastResult;
    send(snapshot()); show(true);
    return true;
  }
  ipcMain.handle('quick-ask-panel:ready', e => {
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return null;
    return snapshot();
  });
  ipcMain.handle('quick-ask-panel:decide', (e, action) => {
    if (!own(e) || !action || !['approved','declined'].includes(action.decision)) return { ok:false };
    const active = state();
    if (!active || action.chatId !== active.id || !active.pending.some(p=>p.id===action.id && p.chatId===active.id)) return { ok:false };
    return { ok: decide(action.id, action.decision, action.trust === true, active.id) === true };
  });
  ipcMain.handle('quick-ask-panel:close', e => { if (!own(e)) return false; close(); return true; });
  ipcMain.handle('quick-ask-panel:copy', e => {
    if (!own(e) || view?.kind !== 'result') return false;
    clipboard.writeText(view.answer); return true;
  });
  ipcMain.handle('quick-ask-panel:speak', e => {
    if (!own(e) || view?.kind !== 'result') return false;
    return !!speak?.(view.answer);
  });
  ipcMain.handle('quick-ask-panel:stop-speech', e => { if (!own(e)) return false; stopSpeech?.(); return true; });
  return { begin, status, event, answer, focus: () => show(true), review, reset, themeChanged: () => send({type:'theme',theme:theme()}) };
}

module.exports = { createQuickAskWindow, boundsFor };
