'use strict';

// IPC for the browser choice UI. Same sender check as control-ipc.js. The renderer can only pick a mode,
// read status or reset the Flow profile. It cannot reach the adapters or the bridge.
function registerBrowserIpc({ setup, ipcMain, fromMainWindow, browserMode, isGateOn }) {
  const guard = (fn) => async (e, ...args) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Not allowed.' };
    if (isGateOn && !isGateOn('browser')) return { ok: false, error: 'Browser control is not available yet.' };
    try { return await fn(...args); } catch { return { ok: false, error: 'Browser request failed.' }; }
  };
  ipcMain.handle('control:extension-setup', guard(name => setup(name)));
  ipcMain.handle('control:browser-status', guard(() => ({ ok: true, status: browserMode.status() })));
  ipcMain.handle('control:browser-select', guard((mode) => browserMode.select(mode === 'dedicated' ? 'dedicated' : mode === 'existing' ? 'existing' : '')));
  ipcMain.handle('control:browser-reset-profile', guard(() => browserMode.resetProfile()));
}

module.exports = { registerBrowserIpc };
