'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('quickAskPanel', {
  ready: () => ipcRenderer.invoke('quick-ask-panel:ready'),
  onEvent: cb => ipcRenderer.on('quick-ask-panel:event', (_e,event)=>cb(event)),
  decide: (id,decision,trust,chatId) => ipcRenderer.invoke('quick-ask-panel:decide',{id,decision,trust:trust===true,chatId}),
  close: () => ipcRenderer.invoke('quick-ask-panel:close'),
  copy: () => ipcRenderer.invoke('quick-ask-panel:copy'),
  speak: () => ipcRenderer.invoke('quick-ask-panel:speak'),
  stopSpeech: () => ipcRenderer.invoke('quick-ask-panel:stop-speech'),
});
