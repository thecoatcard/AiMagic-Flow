const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('toastApi', {
  onOpacity: (cb) => ipcRenderer.on('toast:opacity', (_e, val) => cb(val)),
  onUpdate: (cb) => ipcRenderer.on('toast:update', (_e, msg) => cb(msg)),
  onClear: (cb) => ipcRenderer.on('toast:clear', () => cb()),
});
