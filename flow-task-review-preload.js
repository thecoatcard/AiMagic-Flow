'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('flowTaskReview',{
  onDetails:callback=>ipcRenderer.once('tasks:review-details',(_event,details)=>callback(details)),
  answer:accepted=>ipcRenderer.send('tasks:review-answer',accepted===true)
});