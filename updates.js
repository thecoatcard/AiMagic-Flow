function startUpdates(app, ipcMain, send) {
  const enabled = app.isPackaged && process.platform === 'win32';
  const updater = enabled ? require('electron-updater').autoUpdater : null;
  const version = app.getVersion();
  let status = enabled ? { state: 'idle', version } : {
    state: 'unavailable', version, message: 'Updates are available in the installed Windows app.',
  };

  function publish(state, details = {}) {
    status = { state, version, ...details };
    send('update:status', status);
  }

  async function check() {
    if (!updater || ['checking', 'downloading', 'ready'].includes(status.state)) return status;
    publish('checking');
    try {
      const result = await updater.checkForUpdates();
      await result?.downloadPromise;
    } catch (error) {
      publish('error', { message: error.message });
    }
    return status;
  }

  ipcMain.handle('update:get', () => status);
  ipcMain.handle('update:check', check);
  ipcMain.handle('update:install', () => {
    if (status.state === 'ready') updater.quitAndInstall();
  });
  if (!updater) return;
  updater.on('error', error => publish('error', { message: error.message }));
  updater.on('update-not-available', () => publish('uptodate'));
  updater.on('update-available', info => publish('downloading', { latest: info.version }));
  updater.on('download-progress', progress => {
    publish('downloading', { latest: status.latest, percent: Math.round(progress.percent) });
  });
  updater.on('update-downloaded', info => publish('ready', { latest: info.version }));
  void check();
  const timer = setInterval(check, 24 * 60 * 60 * 1000);
  app.once('will-quit', () => clearInterval(timer));
}

module.exports = { startUpdates };
