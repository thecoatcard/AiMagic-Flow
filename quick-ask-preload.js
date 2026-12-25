'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('quickAskPanel', {
  ready: () => ipcRenderer.invoke('quick-ask-panel:ready'),
  layout: (layoutRevision,width,height) => ipcRenderer.invoke('quick-ask-panel:layout',{layoutRevision,width,height}),
  onEvent: cb => ipcRenderer.on('quick-ask-panel:event', (_e,event)=>cb(event)),
  decide: (id,decision,trust,chatId) => ipcRenderer.invoke('quick-ask-panel:decide',{id,decision,trust:trust===true,chatId}),
  draftMode: revision => ipcRenderer.invoke('quick-ask-panel:draft-mode',revision),
  continueInChat: revision => ipcRenderer.invoke('quick-ask-panel:continue-in-chat',revision),
  close: () => ipcRenderer.invoke('quick-ask-panel:close'),
  copy: revision => ipcRenderer.invoke('quick-ask-panel:copy',revision),
  speak: revision => ipcRenderer.invoke('quick-ask-panel:speak',revision),
  stopSpeech: () => ipcRenderer.invoke('quick-ask-panel:stop-speech'),
});
