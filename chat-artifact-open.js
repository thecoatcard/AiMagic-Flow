'use strict';
// Open a temporary, read-only copy of a user-selected generated document. No path
// comes from the renderer. This is not a save destination and edits never update
// the encrypted generated artifact.
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {verifyMagic}=require('./chat-artifacts');
const FORMATS=new Set(['pdf','docx','xlsx','pptx','csv','txt','json']);
const ID=/^[a-f0-9-]{36}$/i;
const DIR=/^open-[a-f0-9-]{36}$/i;
const COPY_TTL=30*60_000;
const COPY_LIMIT=8;
function safeName(name,format){
  if(typeof name!=='string'||!FORMATS.has(format)||name.length>120||!name.endsWith('.'+format)||
    !/^[A-Za-z0-9][A-Za-z0-9 _. -]*$/.test(name)||name.includes('..')||/[ .]$/.test(name.slice(0,-format.length-1))||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[ .]|$)/i.test(name.slice(0,-format.length-1)))return false;
  return path.basename(name)===name;
}
function createArtifactOpener({store,getWindow,getGeneration,root,openPath,now=Date.now,ttlMs=COPY_TTL,maxCopies=COPY_LIMIT}){
  if(typeof root!=='string'||!path.isAbsolute(root))throw Error('Invalid managed artifact directory.');
  const managedRoot=path.resolve(root);
  const copies=new Map();
  let busy=false,epoch=0,timer=null,sweeping=null;
  async function ensureRoot(){
    try{await fs.mkdir(managedRoot,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
    const st=await fs.lstat(managedRoot);
    if(!st.isDirectory()||st.isSymbolicLink())throw Error('Unsafe artifact directory.');
  }
  async function removeCopy(dirName){
    if(!DIR.test(dirName))return false;
    const dir=path.join(managedRoot,dirName);
    try{
      const st=await fs.lstat(dir);
      if(!st.isDirectory()||st.isSymbolicLink())return false;
      for(const entry of await fs.readdir(dir,{withFileTypes:true})){
        const format=path.extname(entry.name).slice(1);
        if(!entry.isFile()||!safeName(entry.name,format))continue;
        const file=path.join(dir,entry.name);
        const fileStat=await fs.lstat(file);
        if(!fileStat.isFile()||fileStat.isSymbolicLink()||fileStat.nlink!==1)continue;
        // Windows read-only attribute may prevent unlink; clear it only on the
        // managed copy immediately before removal. Never follow links.
        await fs.chmod(file,0o600);
        try{await fs.unlink(file);}catch(e){await fs.chmod(file,0o400).catch(()=>{});throw e;}
      }
      await fs.rmdir(dir);
      return true;
    }catch(e){return e.code==='ENOENT';}
  }
  function schedule(){
    if(timer!==null)return;
    timer=setTimeout(()=>{timer=null;void sweep();},60_000);
    timer.unref?.();
  }
  async function sweep(){
    if(sweeping)return sweeping;
    sweeping=(async()=>{
      try{
        await ensureRoot();
        const names=await fs.readdir(managedRoot);
        let retained=0;
        for(const dirName of names){
          if(!DIR.test(dirName))continue;
          const copy=copies.get(dirName);
          if(copy&&copy.expiresAt>now()){retained++;continue;}
          if(await removeCopy(dirName))copies.delete(dirName);
          else retained++;
        }
        if(retained)schedule();
        return retained;
      }catch{return maxCopies;}
    })();
    try{return await sweeping;}finally{sweeping=null;}
  }
  function clear(){
    epoch++;
    for(const copy of copies.values())copy.expiresAt=0;
    void sweep().then(()=>sweep());
  }
  function revoke(id){
    for(const copy of copies.values())if(copy.id===id)copy.expiresAt=0;
    void sweep().then(()=>sweep());
  }
  function validEvent(event,win){
    return !!win&&event?.sender===win.webContents&&event?.senderFrame===win.webContents.mainFrame&&win.isFocused()&&win.isVisible();
  }
  async function handle(event,id){
    const win=getWindow(),generation=getGeneration(),startedEpoch=epoch;
    if(busy||!validEvent(event,win)||typeof id!=='string'||!ID.test(id))return {ok:false};
    busy=true;
    let dirName;
    let handedOff=false;
    const current=()=>getWindow()===win&&getGeneration()===generation&&epoch===startedEpoch&&!!store.card(id);
    try{
      const card=store.card(id);
      if(!card||card.id!==id||!safeName(card.name,card.format)||!Number.isFinite(card.expiresAt)||card.expiresAt<=now())return {ok:false,error:'This generated file is no longer available.'};
      if(await sweep()>=maxCopies)return {ok:false,error:'Too many temporary copies are open. Close a document and try again later, or use Download.'};
      if(!current()||!validEvent(event,win))return {ok:false,cancelled:true};
      const artifact=await store.read(id);
      if(!artifact||!current()||artifact.card.id!==id||artifact.card.name!==card.name||artifact.card.format!==card.format)return {ok:false,cancelled:true};
      verifyMagic(artifact.bytes,card.format);
      dirName='open-'+crypto.randomUUID();
      copies.set(dirName,{id,expiresAt:Math.min(card.expiresAt,now()+ttlMs)});
      const dir=path.join(managedRoot,dirName);
      await fs.mkdir(dir,{mode:0o700});
      const target=path.join(dir,card.name);
      await fs.writeFile(target,artifact.bytes,{flag:'wx',mode:0o600});
      await fs.chmod(target,0o400);
      if(!current()||!validEvent(event,win))return {ok:false,cancelled:true};
      // Invoked only with the exact managed local path after the trusted click
      // and final owner/generation check. openPath returns an empty string on
      // success or a diagnostic string on failure.
      const result=await openPath(target);
      if(result!=='')return {ok:false,error:'Could not open this file in a default app. Use Download or choose a default app in Windows Settings.'};
      handedOff=true;
      schedule();
      if(!current())return {ok:false,cancelled:true};
      return {ok:true};
    }catch{return {ok:false,error:'Could not open the generated file.'};}
    finally{
      busy=false;
      if(dirName&&(!handedOff||getGeneration()!==generation||epoch!==startedEpoch)){
        const copy=copies.get(dirName);if(copy)copy.expiresAt=0;
        if(await removeCopy(dirName))copies.delete(dirName);
        else schedule();
      }
    }
  }
  return {handle,clear,revoke,sweep};
}
module.exports={createArtifactOpener,safeName};

