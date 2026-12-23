(function(){
 const $=id=>document.getElementById(id);
 function bind({api,getOwner,onClearPrivate=()=>{}}){
  const ui={attach:$('voice-attach'),input:$('voice-attachment-input'),panel:$('voice-attachment-panel'),name:$('voice-attachment-name'),send:$('voice-attachment-send'),remove:$('voice-attachment-remove'),note:$('voice-attachment-note'),exit:$('voice-file-exit')};
  if(!ui.attach||!api?.attachFile)return {update(){},clear(){},private:false};
  const fileApi=window.FlowLiveVoiceAttachment;ui.input.accept=fileApi.ACCEPT;
  let state={},file=null,revision=0,owner='',busy=false,message='';
  const current=()=>state.chatId&&owner&&owner===getOwner()&&state.state!=='idle'&&state.state!=='reconnecting';
  function clear(){revision++;file=null;busy=false;message='';ui.input.value='';draw();}
  function draw(){
   const active=!!current(),supported=active&&state.fileAttachment===true,privateMode=active&&state.fileDiscussion===true;
   ui.attach.hidden=!supported;ui.attach.disabled=!supported||busy||state.attachmentPending;
   ui.attach.title=supported?'Attach a file for private Live discussion':'File attachments require an updated Live gateway';
   ui.exit.hidden=!privateMode;ui.exit.disabled=busy||state.attachmentPending;
   ui.panel.hidden=!active||(!file&&!privateMode&&!message);
   ui.name.textContent=file?file.name:'';
   ui.name.hidden=!file;ui.remove.hidden=!file;ui.remove.disabled=busy;ui.send.hidden=!file;ui.send.disabled=busy||state.attachmentPending||state.state!=='listening'||state.busy;
   ui.note.textContent=message|| (privateMode?'Private file discussion: tools and chat saving paused. Exit to resume with a fresh voice context.':file?'Send the file to discuss it aloud. Tools and chat saving pause until you exit file discussion.':'');
  }
  function update(next){
   const previous=state;
   const nextOwner=getOwner();
   if((previous.chatId&&next.chatId!==previous.chatId)||owner&&nextOwner!==owner||next.state==='idle'||next.state==='reconnecting'){clear();}
   if(previous.fileDiscussion&&!next.fileDiscussion){onClearPrivate();}
   state=next;owner=nextOwner;draw();
  }
  ui.attach.onclick=()=>{if(!ui.attach.disabled)ui.input.click();};
  ui.input.onchange=()=>{const candidate=ui.input.files?.[0];ui.input.value='';if(!candidate||!current()||!state.fileAttachment||busy)return;try{fileApi.checkFile(candidate);file=candidate;message='';revision++;}catch(e){file=null;message=e.message;}draw();};
  ui.remove.onclick=()=>{if(!busy){clear();}};
  ui.send.onclick=async()=>{
   if(ui.send.disabled||!file||!current())return;
   const selected=file,epoch=revision,chatId=state.chatId,account=owner;
   const still=()=>epoch===revision&&current()&&state.chatId===chatId&&account===owner&&file===selected;
   busy=true;draw();
   try{const item=await fileApi.read(selected,still);if(!still())return;const out=await api.attachFile({chatId,item});if(!still())return;file=null;message=out?.ok?'File sent. Ask Flow about it aloud.':out?.error||'File delivery could not be confirmed.';}
   catch(error){if(still())message=error.message||'Could not prepare the file.';}
   finally{if(epoch===revision){busy=false;draw();}}
  };
  ui.exit.onclick=async()=>{if(ui.exit.disabled||!current())return;const id=state.chatId;clear();busy=true;draw();try{const out=await api.exitFileDiscussion(id);if(!out?.ok&&state.chatId===id)message=out?.error||'Could not resume normal voice. Start a new call.';}catch{if(state.chatId===id)message='Could not resume normal voice. Start a new call.';}finally{busy=false;draw();}};
  return {update,clear,get private(){return state.fileDiscussion===true;}};
 }
 window.FlowLiveAttachmentUI={bind};
})();
