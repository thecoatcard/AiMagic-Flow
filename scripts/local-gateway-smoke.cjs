// Run with Electron against a disposable local backend and an existing Flow installation.
const { app, BrowserWindow, globalShortcut } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

assert.match(process.env.AIMAGIC_GATEWAY_URL || '', /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(process.env.AIMAGIC_ACCESS_TOKEN && process.env.AIMAGIC_INSTALLATION_ID);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aimagic-flow-integration-'));
app.setPath('userData', profile);
app.setAppPath(path.resolve(__dirname, '..'));
// Keep this smoke run separate from the user's active session and desktop.
globalShortcut.register = () => true;
app.on('browser-window-created', (_event, win) => {
  win.show = win.showInactive = win.focus = () => {};
});
const fetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
  assert.equal(new URL(url).origin, process.env.AIMAGIC_GATEWAY_URL);
  return fetch(url, init);
};

const timeout = setTimeout(() => { console.error('Flow smoke timed out'); app.exit(1); }, 30000);
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
function fail(error) {
  console.error('Flow smoke failed', error?.message);
  app.exit(1);
}

require('../main');
app.whenReady().then(async () => {
  // An authenticated launch normally opens only the tray.
  await new Promise(resolve => setImmediate(resolve));
  app.emit('activate');
  const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html'))
    || BrowserWindow.getAllWindows()[0];
  assert.ok(win);
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  }
  const result = await win.webContents.executeJavaScript(`(async () => {
    const api = window.api;
    if (!await api.status()) throw new Error('Flow session was not accepted');
    const status = await api.gatewayStatus();
    if (!status.ok || !status.capabilities.http) throw new Error('HTTP gateway unavailable');
    const text = await new Promise((resolve, reject) => {
      api.onDone(resolve);
      api.onError(reject);
      api.startChat({prompt:'ping', history:[]});
    });
    const to = Date.now();
    const from = to - 86400000;
    const usage = await api.getUsageSummary({from:new Date(from).toISOString(), to:new Date(to).toISOString()});
    const events = await api.getUsageEvents({limit:10});
    const account = await Promise.all([api.getAnnouncements(), api.getReferrals(), api.listFeedback()]);
    return { chat: Boolean(text), usage: usage.ok && events.ok, account: account.every(r=>r.ok) };
  })()`);
  assert.deepEqual(result, { chat:true, usage:true, account:true });
  console.log('Flow Electron renderer and gateway verified', result);
  clearTimeout(timeout);
  app.quit();
}).catch(fail);
