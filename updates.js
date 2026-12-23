const NOTES_LIMIT = 4000;

// electron-updater gives release notes as an HTML string, or as a list of { version, note }.
// The page shows plain text only, so strip tags and decode the few entities GitHub uses.
function notesToText(notes) {
  const raw = Array.isArray(notes)
    ? notes.map((item) => (item && item.note) || '').join('\n\n')
    : typeof notes === 'string' ? notes : '';
  return raw
    .replace(/<\s*(br|\/p|\/li|\/h[1-6])\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, NOTES_LIMIT);
}

function startUpdates(app, ipcMain, send) {
  const enabled = app.isPackaged && process.platform === 'win32';
  const updater = enabled ? require('electron-updater').autoUpdater : null;
  const version = app.getVersion();
  const build = require('./build-identity').loadBuildIdentity(app);
  // Facts about the last check. They stay on screen while the state changes (checking, downloading, ready).
  let meta = { checkedAt: null, latest: null, releaseDate: null, notes: '', size: null };
  let status = enabled ? { state: 'idle', version, build, ...meta } : {
    state: 'unavailable', version, build, ...meta, message: 'Updates are available in the installed Windows app.',
  };

  function publish(state, details = {}) {
    meta = { ...meta, ...details };
    const { message, ...facts } = meta;
    status = { state, version, build, ...facts, ...(state === 'error' ? { message: details.message } : {}) };
    send('update:status', status);
  }

  const learn = (info) => ({
    latest: info.version,
    releaseDate: info.releaseDate || null,
    notes: notesToText(info.releaseNotes),
    size: Array.isArray(info.files) && info.files[0]?.size ? Number(info.files[0].size) : null,
  });

  async function check() {
    if (!updater || ['checking', 'downloading', 'ready'].includes(status.state)) return status;
    publish('checking');
    try {
      const result = await updater.checkForUpdates();
      await result?.downloadPromise;
    } catch (error) {
      publish('error', { message: error.message, checkedAt: Date.now() });
    }
    return status;
  }

  ipcMain.handle('update:get', () => status);
  ipcMain.handle('update:check', check);
  ipcMain.handle('update:install', () => {
    if (status.state === 'ready') updater.quitAndInstall();
  });
  if (!updater) return;
  updater.on('error', error => publish('error', { message: error.message, checkedAt: Date.now() }));
  updater.on('update-not-available', info => publish('uptodate', { ...learn(info), checkedAt: Date.now() }));
  updater.on('update-available', info => publish('downloading', { ...learn(info), checkedAt: Date.now(), percent: 0 }));
  updater.on('download-progress', progress => {
    publish('downloading', { percent: Math.round(progress.percent), transferred: progress.transferred, total: progress.total });
  });
  updater.on('update-downloaded', info => publish('ready', { ...learn(info), percent: 100 }));
  void check();
  const timer = setInterval(check, 24 * 60 * 60 * 1000);
  app.once('will-quit', () => clearInterval(timer));
}

module.exports = { startUpdates, notesToText };
