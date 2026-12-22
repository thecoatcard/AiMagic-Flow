'use strict';

// Registers the control: IPC channels. Every channel checks the sender is the main window.
const clean = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

function registerControlIpc({ ipcMain, fromMainWindow, controller }) {
  const guard = (fn) => (e, ...args) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Not allowed.' };
    try { return fn(...args); } catch { return { ok: false, error: 'Control request failed.' }; }
  };

  ipcMain.handle('control:start', guard(async (p) => {
    if (!p || typeof p !== 'object') return { ok: false, error: 'Invalid request.' };
    const mode = p.mode === 'desktop' ? 'desktop' : p.mode === 'browser' ? 'browser' : '';
    const goal = clean(p.goal, 1000).trim();
    if (!mode || !goal) return { ok: false, error: 'Invalid request.' };
    const target = p.target && typeof p.target === 'object' ? { label: clean(p.target.label, 120), id: clean(p.target.id, 200) } : {};
    return controller.start({ mode, target, goal, policy: p.policy, source: p.source === 'voice' ? 'voice' : 'text', chatId: clean(p.chatId, 120) });
  }));
  ipcMain.handle('control:approve', guard((id, decision) => ({
    ok: controller.approve(clean(id, 200), decision === 'declined' ? 'declined' : 'approved'),
  })));
  ipcMain.handle('control:pause', guard(() => ({ ok: controller.pause() })));
  ipcMain.handle('control:resume', guard(note => ({ ok: controller.resume(clean(note, 400)) })));
  ipcMain.handle('control:take-over', guard(() => ({ ok: controller.takeOver() })));
  ipcMain.handle('control:stop', guard(() => ({ ok: controller.stop('user') })));
  ipcMain.handle('control:state', guard(() => ({ ok: true, ...controller.getState() })));
}

module.exports = { registerControlIpc };
