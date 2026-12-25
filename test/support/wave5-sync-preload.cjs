'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('fixtureSync',Object.freeze({invoke:(method,revision,args)=>ipcRenderer.invoke('fixture:sync',method,revision,args)}));
