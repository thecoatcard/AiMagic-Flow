'use strict';
const path=require('node:path');

// Account-bound task review uses a dedicated sandboxed modal. The only
// renderer allowed to acknowledge is the exact modal's top-level frame.
function showTaskReviewDialog({BrowserWindow,ipcMain,parent,theme,instruction,handoff=false,signal}) {
  return new Promise(resolve=>{
    if(!parent||parent.isDestroyed()||signal?.aborted||typeof instruction!=='string'||!instruction||instruction.length>500)return resolve(null);
    let child,settled=false,shown=false,timer;
    const channel='tasks:review-answer';
    const backdrop=open=>{try {if(!parent.isDestroyed()&&!parent.webContents.isDestroyed())parent.webContents.send('consent:backdrop',open);}catch{}};
    const finish=result=>{
      if(settled)return;settled=true;clearTimeout(timer);
      signal?.removeEventListener('abort',onAbort);
      ipcMain.removeListener(channel,onAnswer);parent.removeListener('closed',onAbort);parent.removeListener('hide',onAbort);
      backdrop(false);
      if(child&&!child.isDestroyed())child.destroy();
      resolve(result===true?true:result===false?false:null);
    };
    const onAbort=()=>finish(null);
    const onAnswer=(event,accepted)=>{
      if(!shown||signal?.aborted||!child||child.isDestroyed()||event.sender!==child.webContents||event.senderFrame!==child.webContents.mainFrame||typeof accepted!=='boolean')return;
      finish(accepted);
    };
    try{
      const bounds=parent.getBounds();
      child=new BrowserWindow({parent,modal:true,show:false,frame:false,transparent:true,backgroundColor:'#00000000',
        resizable:false,movable:false,minimizable:false,maximizable:false,skipTaskbar:true,...bounds,
        webPreferences:{preload:path.join(__dirname,'flow-task-review-preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false,webviewTag:false}});
      ipcMain.on(channel,onAnswer);
      signal?.addEventListener('abort',onAbort,{once:true});
      parent.once('closed',onAbort);parent.once('hide',onAbort);
      child.once('closed',()=>finish(shown?false:null));
      child.webContents.once('render-process-gone',onAbort);
      child.webContents.on('will-navigate',event=>event.preventDefault());
      child.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      child.webContents.on('before-input-event',(event,input)=>{if(input.type==='keyDown'&&input.key==='Escape'){event.preventDefault();finish(shown?false:null);}});
      timer=setTimeout(onAbort,105000);
      // The instruction is delivered via IPC, never embedded in HTML or a URL.
      child.loadFile(path.join(__dirname,'flow-task-review.html'),{query:{theme}}).then(()=>{
        if(settled||parent.isDestroyed()||parent.isMinimized()||signal?.aborted)return finish(null);
        child.webContents.send('tasks:review-details',{instruction,handoff:handoff===true});
        backdrop(true);child.show();child.focus();shown=true;
      }).catch(onAbort);
    } catch {finish(null);}
  });
}
module.exports={showTaskReviewDialog};