'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('flowConsent', {
  answer: accepted => ipcRenderer.send('consent:auto-answer', accepted === true),
});
