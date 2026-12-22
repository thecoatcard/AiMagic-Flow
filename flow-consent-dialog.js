'use strict';
const path = require('node:path');

// This modal has its own isolated renderer and narrow IPC. Only that window
// can grant consent; the chat renderer cannot synthesize an approval reply.
function showAutoConsentDialog({ BrowserWindow, ipcMain, parent, theme }) {
  return new Promise(resolve => {
    if (!parent || parent.isDestroyed()) return resolve(false);
    let child, finished = false, timer;
    const backdrop = open => { try { if (!parent.isDestroyed() && !parent.webContents.isDestroyed()) parent.webContents.send('consent:backdrop', open); } catch {} };
    const channel = 'consent:auto-answer';
    const finish = (accepted = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ipcMain.removeListener(channel, onAnswer);
      parent.removeListener('closed', onParentClosed);
      parent.removeListener('hide', onParentClosed);
      backdrop(false);
      if (child && !child.isDestroyed()) child.destroy();
      resolve(accepted === true);
    };
    const onParentClosed = () => finish(false);
    const onAnswer = (event, accepted) => {
      if (!child || child.isDestroyed() || event.sender !== child.webContents || event.senderFrame !== child.webContents.mainFrame) return;
      finish(accepted === true);
    };
    try {
      const bounds = parent.getBounds();
      child = new BrowserWindow({
        parent, modal: true, show: false, frame: false, transparent: true,
        backgroundColor: '#00000000', resizable: false, movable: false,
        minimizable: false, maximizable: false, skipTaskbar: true,
        x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
        webPreferences: {
          preload: path.join(__dirname, 'flow-consent-preload.js'),
          contextIsolation: true, sandbox: true, nodeIntegration: false,
          webviewTag: false,
        },
      });
      ipcMain.on(channel, onAnswer);
      parent.once('closed', onParentClosed);
      parent.once('hide', onParentClosed);
      child.once('closed', () => finish(false));
      child.webContents.once('render-process-gone', () => finish(false));
      child.webContents.on('will-navigate', event => event.preventDefault());
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      child.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape') {
          event.preventDefault();
          finish(false);
        }
      });
      // If the prompt cannot load, close it instead of authorizing anything.
      timer = setTimeout(() => finish(false), 120_000);
      child.once('ready-to-show', () => {
        if (finished || parent.isDestroyed() || parent.isMinimized()) return finish(false);
        backdrop(true);
        child.show();
        child.focus();
      });
      child.loadFile(path.join(__dirname, 'flow-consent.html'), { query: { theme } }).catch(() => finish(false));
    } catch {
      finish(false);
    }
  });
}
module.exports = { showAutoConsentDialog };
