'use strict';
const path = require('node:path');
const { limitAnswer } = require('./quick-ask');

const MAX_SIZE = Object.freeze({ width: 420, height: 380 });
const MIN_SIZE = Object.freeze({ width: 280, height: 144 });
const COMPACT_SIZE = Object.freeze({ width: 300, height: 168 });
const clampSize = (size = MAX_SIZE) => ({
  width: Math.ceil(Math.min(MAX_SIZE.width, Math.max(MIN_SIZE.width, Number.isFinite(size.width) ? size.width : MAX_SIZE.width))),
  height: Math.ceil(Math.min(MAX_SIZE.height, Math.max(MIN_SIZE.height, Number.isFinite(size.height) ? size.height : MAX_SIZE.height))),
});
function boundsFor(anchor, area, preferred = MAX_SIZE) {
  const margin = Math.min(10, Math.max(0, (Math.min(area.width, area.height) - 1) / 2)), gap = 28;
  const wantedSize = clampSize(preferred);
  const width = Math.max(1, Math.min(wantedSize.width, Math.floor(area.width - margin * 2)));
  const height = Math.max(1, Math.min(wantedSize.height, Math.floor(area.height - margin * 2)));
  const clamp = (n, low, high) => Math.min(Math.max(n, low), Math.max(low, high));
  const above = anchor.y - area.y - gap, below = area.y + area.height - anchor.y - gap;
  return { width, height,
    x: Math.round(clamp(anchor.x - width / 2, area.x + margin, area.x + area.width - width - margin)),
    y: Math.round(clamp(above >= height || above >= below ? anchor.y - gap - height : anchor.y + gap,
      area.y + margin, area.y + area.height - height - margin)) };
}

// Trusted, dedicated window. It exposes only decisions for the currently pending
// Quick Ask card, cancellation, and the visible answer's Copy/Read controls.
function createQuickAskWindow({ BrowserWindow, ipcMain, screen, anchor, theme, state, decide,
  cancel, speak, stopSpeech, getOwnerLease=()=>null, isOwnerCurrent=()=>false, copyOwnedText=()=>false, onDraftHandoff=()=>false,onDraftRevoked=()=>{}, onUnavailable = () => {} }) {
  let win = null, ready = false, view = null, lastResult = null, suppressed = false;
  let resultOwner=null, draftCapture=null,panelCapture=null, panelGeneration=0, draftSelected=false, draftHandoffPending=false;
  function invalidateChatDraft({dismissOffer=false}={}){
    const prior=draftCapture;draftCapture=null;draftSelected=false;draftHandoffPending=false;
    if(prior){if(dismissOffer)prior.dismissOffer?.();else prior.revoke?.();onDraftRevoked();}
  }
  const draftOwner=lease=>!!draftCapture&&draftCapture.lease===lease&&isOwnerCurrent(lease);
  const draftOffer=()=>draftOwner(resultOwner)&&draftCapture.offer?.()===true;
  function readChatDraft(lease,request){
    if(!draftOwner(lease)||view?.kind!=='draft'||request?.mode!=='continue'||request.sourceRef!==draftCapture.id)return null;
    const ready=draftCapture.readReady?.();
    if(!ready||ready.revision!==request.sourceRevision)return null;
    return Object.freeze({v:1,sourceIdentity:Object.freeze([1,'quick_ask',draftCapture.id,panelGeneration,layoutRevision,ready.revision]),sourceRevision:ready.revision,disposition:'original_no_effect',text:ready.text,needsReselect:false,proof:'never_dispatched'});
  }
  function isChatDraftCurrent(lease,identity,mode,phase){
    const ready=readChatDraft(lease,{sourceRef:identity?.[2],sourceRevision:identity?.[5],mode});
    return !!ready&&identity.length===ready.sourceIdentity.length&&ready.sourceIdentity.every((v,i)=>identity[i]===v)&&
      (phase==='target'?draftHandoffPending:!!win&&!win.isDestroyed()&&win.isVisible()&&win.isFocused());
  }
  let focusPending = false, desiredSize = COMPACT_SIZE, layoutRevision = 0;
  const rendererOwn = e => !!win && !win.isDestroyed() && ready
    && e?.sender === win.webContents && e?.senderFrame === win.webContents.mainFrame;
  const own = e => rendererOwn(e) && win.isVisible() && win.isFocused();
  const send = event => { if (ready && win && !win.isDestroyed()) win.webContents.send('quick-ask-panel:event', { ...event, layoutRevision }); };
  const notify = event => { layoutRevision++; send(event); };
  const pending = () => Boolean(state()?.pending?.length);
  const revealable = () => pending() || view?.kind === 'result' || view?.kind === 'error'||view?.kind==='draft'||draftOffer()||draftSelected;
  const preferred = () => pending() ? MAX_SIZE : desiredSize;
  const hideProgress = () => {
    focusPending = false;
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
  };
  const place = () => {
    if (!win || win.isDestroyed()) return;
    const at = anchor() || screen.getCursorScreenPoint();
    const next = boundsFor(at, screen.getDisplayNearestPoint(at).workArea, preferred());
    const current = win.getBounds?.();
    if (!current || ['x','y','width','height'].some(key => current[key] !== next[key])) win.setBounds(next);
  };
  function snapshot() {
    const current = state();
    if (current) return { ...view, type: 'snapshot', theme: theme(), layoutRevision, id: current.id, status: current.status, pending: current.pending };
    return { ...(view || { kind: 'empty' }), type: 'snapshot', theme: theme(), layoutRevision, pending: [], draftOffer:draftOffer(),draftSelected };
  }
  function show(focus = false) {
    if (suppressed) return;
    if (!revealable()) { hideProgress(); return; }
    focusPending ||= focus;
    if (!win || win.isDestroyed()) {
      ready = false;
      try {
        const at = anchor() || screen.getCursorScreenPoint();
        win = new BrowserWindow({
          ...boundsFor(at, screen.getDisplayNearestPoint(at).workArea, preferred()),
          show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false,
          maximizable: false, skipTaskbar: true, alwaysOnTop: true, focusable: true,
          backgroundColor: '#00000000',
          webPreferences: { preload: path.join(__dirname, 'quick-ask-preload.js'),
            contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false },
        });
        const created = win;
        created.webContents.on('will-navigate', e => e.preventDefault());
        created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        created.webContents.on('did-start-loading',()=>{if(created===win){stopSpeech?.();if(ready)invalidateChatDraft();}});
        created.on('blur',()=>{if(created===win&&!draftHandoffPending&&draftCapture){invalidateChatDraft({dismissOffer:true});notify(snapshot());}});
        created.webContents.on('render-process-gone', () => { if (created === win) { close(); onUnavailable(); } });
        created.on('closed', () => {
          if (created !== win) return;
          stopSpeech?.();invalidateChatDraft();
          ready = false; win = null;
          if (view?.kind === 'working' && pending()) { suppressed = true; cancel(); }
        });
        created.loadFile(path.join(__dirname,'quick-ask-panel.html'), { query: { theme: theme() } }).then(() => {
          if (created !== win || created.isDestroyed()) return;
          ready = true;
          if (suppressed || !revealable()) { hideProgress(); return; }
          send(snapshot());
          show(focusPending);
        }).catch(() => { if (created === win) { close(); if (!created.isDestroyed()) created.destroy(); onUnavailable(); } });
      } catch { close(); onUnavailable(); }
      return;
    }
    if (!ready) return;
    place();
    if (focusPending) { focusPending = false; win.show(); win.focus(); win.webContents.focus(); }
    else if (!win.isVisible()) win.showInactive();
  }
  function close() {
    invalidateChatDraft();
    suppressed = true; focusPending = false;
    if (view?.kind === 'working') cancel();
    stopSpeech?.();
    view = null;
    if (win && !win.isDestroyed()) win.hide();
  }
  function reset() { close(); lastResult = null; resultOwner=null; }
  function begin(capture) {
    invalidateChatDraft();panelCapture=capture??null;panelGeneration++;
    stopSpeech?.();
    suppressed = false; lastResult = null; resultOwner=getOwnerLease(); desiredSize = COMPACT_SIZE;
    if(capture?.lease===resultOwner&&isOwnerCurrent(resultOwner)&&capture.offer?.()===true)draftCapture=capture;
    view = { kind:'working', status:'Listening' };
    notify(snapshot()); if(draftOffer())show();else hideProgress();
  }
  function status(s) {
    if (!s || !['listening','processing','error'].includes(s.state)) return;
    if (suppressed) return;
    if (s.state === 'error') {
      invalidateChatDraft();
      view = { kind:'error', status: String(s.message || 'Ask could not finish.') };
      notify(snapshot()); show(); return;
    }
    if (state()) return; // the shared tool pipeline publishes its actual progress
    view = { kind:'working', status:s.state === 'listening' ? 'Listening' : String(s.message || 'Working on Quick Ask') };
    notify(snapshot()); show();
  }
  function event(event) {
    if (!event || suppressed) return;
    if (event.type === 'state') {
      invalidateChatDraft();
      view = { kind:'working', id:event.id, status:event.status };
      notify(event); show();
    } else if (event.type === 'approval') {
      notify(event);
      if (event.event?.type === 'request') show(true);
      else if (!pending() && view?.kind === 'working') hideProgress();
    } else if (event.type === 'finished' && view?.id === event.id) {
      view = { kind:'working', status:'Finishing Quick Ask' };
      notify(snapshot()); hideProgress();
    }
  }
  function answer(question, text,capture) {
    if(draftCapture&&capture!==panelCapture||capture&&panelCapture!==capture)return;
    invalidateChatDraft();
    if (suppressed || typeof text !== 'string') return;
    stopSpeech?.();
    lastResult = { kind:'result', question:String(question || '').slice(0,8000), answer:limitAnswer(text), status:'Done' };
    view = lastResult;
    notify(snapshot()); show();
  }
  function draftReady(capture){
    if(suppressed||capture!==draftCapture||!draftSelected||!draftOwner(resultOwner)||state())return false;
    const proof=capture.readReady?.();if(!proof)return false;
    stopSpeech?.();view={kind:'draft',question:proof.text,status:'Draft ready. Continue in Chat to edit and send it.',draftRevision:proof.revision};
    notify(snapshot());show();return true;
  }
  function review() {
    if (!lastResult || !isOwnerCurrent(resultOwner)) return false;
    suppressed = false;
    view = lastResult;
    notify(snapshot()); show(true);
    return true;
  }
  ipcMain.handle('quick-ask-panel:ready', e => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return null;
    return snapshot();
  });
  // Resize is a passive, scoped request. Renderer measurements never decide the
  // approval window size or move/focus any window, and stale layouts are rejected.
  ipcMain.handle('quick-ask-panel:layout', (e, request) => {
    if (!rendererOwn(e) || suppressed || !view || request?.layoutRevision !== layoutRevision
      || !Number.isFinite(request.width) || !Number.isFinite(request.height)) return false;
    desiredSize = clampSize(request);
    place();
    return true;
  });
  ipcMain.handle('quick-ask-panel:decide', (e, action) => {
    if (!own(e) || !action || !['approved','declined'].includes(action.decision)) return { ok:false };
    const active = state();
    if (!active || action.chatId !== active.id || !active.pending.some(p=>p.id===action.id && p.chatId===active.id)) return { ok:false };
    return { ok: decide(action.id, action.decision, action.trust === true, active.id) === true };
  });
  ipcMain.handle('quick-ask-panel:close', e => { if (!own(e)) return false; close(); return true; });
  ipcMain.handle('quick-ask-panel:draft-mode',(e,revision)=>{
    if(!own(e)||revision!==layoutRevision||view?.kind!=='working'||state()||!draftOffer())return false;
    if(!draftCapture.chooseDraft())return false;
    draftSelected=true;view={kind:'working',status:'Draft mode selected. Finish speaking.'};notify(snapshot());return true;
  });
  ipcMain.handle('quick-ask-panel:continue-in-chat',async(e,revision)=>{
    if(!own(e)||revision!==layoutRevision||view?.kind!=='draft'||draftHandoffPending||!draftOwner(resultOwner)||state())return false;
    const lease=resultOwner,capture=draftCapture,proof=capture.readReady?.();if(!proof)return false;
    draftHandoffPending=true;
    try{return await onDraftHandoff(lease,{v:1,sourceRef:capture.id,sourceRevision:proof.revision,mode:'continue'})===true;}
    finally{if(draftCapture===capture){invalidateChatDraft();close();}}
  });
  ipcMain.handle('quick-ask-panel:copy', (e, revision) => {
    if (!own(e) || revision!==layoutRevision || view?.kind !== 'result' || !isOwnerCurrent(resultOwner)) return false;
    return copyOwnedText(view.answer,resultOwner);
  });
  ipcMain.handle('quick-ask-panel:speak', (e, revision) => {
    if (!own(e) || revision!==layoutRevision || view?.kind !== 'result' || !isOwnerCurrent(resultOwner)) return false;
    const result = view;
    return !!speak?.(result.answer, error => { if (view === result && !suppressed && isOwnerCurrent(resultOwner)) send({ type:'speech-ended', ...(error==='unavailable'&&{error}) }); });
  });
  ipcMain.handle('quick-ask-panel:stop-speech', e => { if (!own(e)) return false; stopSpeech?.(); return true; });
  return { begin, status, event, answer, draftReady, readChatDraft, isChatDraftCurrent, invalidateChatDraft, focus: () => show(true), review, reset, themeChanged: () => notify({type:'theme',theme:theme()}) };
}

module.exports = { createQuickAskWindow, boundsFor, clampSize, MIN_SIZE, MAX_SIZE };
