'use strict';
// Native Open creates a managed read-only copy of a validated owner artifact.
// The encrypted owner journal records exact directory/file identity before
// any plaintext bytes are written. Unknown legacy paths are never scanned.
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {verifyMagic}=require('./chat-artifacts');
const FORMATS=new Set(['pdf','docx','xlsx','pptx','csv','txt','json']);
const ID=/^[a-f0-9-]{36}$/i;
const DIR=/^open-[a-f0-9-]{36}$/i;
const COPY_TTL=30*60_000,COPY_LIMIT=8;
function safeName(name,format){
  if(typeof name!=='string'||!FORMATS.has(format)||name.length>120||!name.endsWith('.'+format)||
    !/^[A-Za-z0-9][A-Za-z0-9 _. -]*$/.test(name)||name.includes('..')||/[ .]$/.test(name.slice(0,-format.length-1))||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[ .]|$)/i.test(name.slice(0,-format.length-1)))return false;
  return path.basename(name)===name;
}
const digit=v=>typeof v==='string'&&/^\d{1,24}$/.test(v);
const inode=v=>digit(v)&&v!=='0';
function validEntry(v){
 return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>['dir','name','id','dirDev','dirIno','fileDev','fileIno','expiresAt','state'].includes(k))&&
  typeof v.dir==='string'&&DIR.test(v.dir)&&typeof v.id==='string'&&ID.test(v.id)&&typeof v.name==='string'&&safeName(v.name,path.extname(v.name).slice(1))&&digit(v.dirDev)&&inode(v.dirIno)&&digit(v.fileDev)&&inode(v.fileIno)&&
  Number.isSafeInteger(v.expiresAt)&&v.expiresAt>=0&&['staged','opened'].includes(v.state);
}
const same=(stat,dev,ino)=>String(stat.dev)===dev&&String(stat.ino)===ino;
function createArtifactOpener({store,getWindow,getGeneration,root,openPath,captureOwner,isOwnerCurrent,getJournal,effect,now=Date.now,ttlMs=COPY_TTL,maxCopies=COPY_LIMIT}){
 if(typeof root!=='string'||!path.isAbsolute(root)||[captureOwner,isOwnerCurrent,getJournal,effect].some(f=>typeof f!=='function'))throw Error('Owner-bound managed artifact storage is required.');
 const managedRoot=path.resolve(root),known=new Map();
 let busy=false,epoch=0,timer=null,sweeping=null;
 const ownerKey=lease=>JSON.stringify([lease.issuer,lease.accountId,lease.installationId]);
 const currentOwner=lease=>!!lease&&isOwnerCurrent(lease);
 async function verifyDirectory(dir){
  const stat=await fs.lstat(dir,{bigint:true});
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Managed folder identity invalid.');
  const canonicalParent=await fs.realpath(path.dirname(dir));
  if(path.resolve(await fs.realpath(dir)).toLowerCase()!==path.resolve(canonicalParent,path.basename(dir)).toLowerCase())throw Error('Managed folder identity invalid.');
  return stat;
 }
 async function ensureRoot(){
  await fs.mkdir(managedRoot,{recursive:true,mode:0o700});
  return verifyDirectory(managedRoot);
 }
 function journal(lease){
  if(!currentOwner(lease))throw Error('Private owner changed.');
  const adapter=getJournal(lease);
  if(!adapter||typeof adapter.get!=='function'||typeof adapter.put!=='function')throw Error('Private open journal unavailable.');
  return adapter;
 }
 function readEntries(lease){
  const saved=journal(lease).get();
  if(saved==null)return [];
  if(!Array.isArray(saved)||saved.length>COPY_LIMIT*2||!saved.every(validEntry)||new Set(saved.map(x=>x.dir)).size!==saved.length)throw Error('Private open journal invalid.');
  return structuredClone(saved);
 }
 function writeEntries(lease,entries){
  if(!Array.isArray(entries)||entries.length>COPY_LIMIT*2||!entries.every(validEntry)||!currentOwner(lease))throw Error('Private open journal invalid.');
  journal(lease).put(entries);
 }
 async function removeCopy(entry){
  if(!validEntry(entry))return false;
  const dir=path.join(managedRoot,entry.dir),file=path.join(dir,entry.name);
  try{
   await verifyDirectory(managedRoot);
   let ds;try{ds=await verifyDirectory(dir);}catch(e){return e.code==='ENOENT';}
   if(!same(ds,entry.dirDev,entry.dirIno))return false;
   let stat;
   try{stat=await fs.lstat(file,{bigint:true});}catch(e){if(e.code!=='ENOENT')return false;}
   if(stat){
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1n||!same(stat,entry.fileDev,entry.fileIno))return false;
    const fd=await fs.open(file,'r');
    try{const check=await fd.stat({bigint:true});if(!same(check,entry.fileDev,entry.fileIno)||check.nlink!==1n)return false;await fd.chmod(0o600);}
    finally{await fd.close();}
    const check=await fs.lstat(file,{bigint:true});
    if(!check.isFile()||check.isSymbolicLink()||check.nlink!==1n||!same(check,entry.fileDev,entry.fileIno)||!same(await verifyDirectory(dir),entry.dirDev,entry.dirIno))return false;
    await fs.unlink(file);
   }
   if(!same(await verifyDirectory(dir),entry.dirDev,entry.dirIno))return false;
   await fs.rmdir(dir); // only this exact empty directory; never recursively
   return true;
  }catch(e){return e.code==='ENOENT';}
 }
 function schedule(){
  if(timer!==null)return;timer=setTimeout(()=>{timer=null;void sweep();},60_000);timer.unref?.();
 }
 async function sweepInternal(lease){
  // In-memory entries may be cleaned after a revoked lease without reading or
  // writing any different owner's journal. Reconcile their persisted entries
  // only on a later verified login to their original owner.
  const removed=new Set();
  for(const [dir,item] of known)if(item.entry.expiresAt<=now()||!currentOwner(item.lease)){
   if(await removeCopy(item.entry)){known.delete(dir);removed.add(dir);}
  }
  if(!currentOwner(lease)){if(known.size)schedule();return 0;}
  await ensureRoot();
  const entries=readEntries(lease),remaining=[];
  for(const entry of entries){
   if(!currentOwner(lease))return maxCopies;
   if(removed.has(entry.dir))continue;
   const local=known.get(entry.dir);
   if(entry.state!=='staged'&&entry.expiresAt>now()&&!(local&&local.entry.expiresAt<=now())){remaining.push(entry);continue;}
   if(await removeCopy(entry))known.delete(entry.dir);else remaining.push(entry);
  }
  if(remaining.length!==entries.length&&currentOwner(lease))writeEntries(lease,remaining);
  if(remaining.length||known.size)schedule();
  return remaining.length;
 }
 async function sweep(){
  if(busy)return maxCopies;
  if(sweeping)return sweeping;
  const lease=captureOwner();
  sweeping=sweepInternal(lease).catch(()=>maxCopies);
  try{return await sweeping;}finally{sweeping=null;}
 }
 function clear(){
  epoch++;
  for(const item of known.values())item.entry.expiresAt=0;
  if(!busy)void sweep().then(()=>sweep());
 }
 function revoke(id){
  if(typeof id!=='string'||!ID.test(id))return;
  const lease=captureOwner();if(!currentOwner(lease))return;
  try{
   const entries=readEntries(lease),next=entries.map(e=>e.id===id?{...e,expiresAt:0}:e);
   if(JSON.stringify(entries)!==JSON.stringify(next))writeEntries(lease,next);
   for(const item of known.values())if(ownerKey(item.lease)===ownerKey(lease)&&item.entry.id===id)item.entry.expiresAt=0;
  }catch{return;}
  if(!busy)void sweep();
 }
 function validEvent(event,win){
  return !!win&&event?.sender===win.webContents&&event?.senderFrame===win.webContents.mainFrame&&win.isFocused()&&win.isVisible();
 }
 async function handle(event,id){
  const win=getWindow(),generation=getGeneration(),startedEpoch=epoch,lease=captureOwner();
  if(busy||!currentOwner(lease)||!validEvent(event,win)||typeof id!=='string'||!ID.test(id))return {ok:false};
  busy=true;
  const current=()=>currentOwner(lease)&&getWindow()===win&&getGeneration()===generation&&epoch===startedEpoch&&!!store.card(id);
  let entry=null,handedOff=false;
  try{
   return await effect(lease,()=>current()&&validEvent(event,win),async()=>{
    try{
    const card=store.card(id);
    if(!card||card.id!==id||!safeName(card.name,card.format)||!Number.isFinite(card.expiresAt)||card.expiresAt<=now())return {ok:false,error:'This generated file is no longer available.'};
    if(sweeping)await sweeping;
    if(await sweepInternal(lease)>=maxCopies)return {ok:false,error:'Too many temporary copies are open or recovery cannot be confirmed. Close a document or use Download.'};
    if(!current()||!validEvent(event,win))return {ok:false,cancelled:true};
    const artifact=await store.read(id);
    if(!artifact||!current()||artifact.card.id!==id||artifact.card.name!==card.name||artifact.card.format!==card.format)return {ok:false,cancelled:true};
    verifyMagic(artifact.bytes,card.format);
    const proof={sha256:artifact.validation?.sha256,planDigest:artifact.planDigest,requirementsDigest:artifact.requirementsDigest,manifestDigest:artifact.manifestDigest};
    if(artifact.validation?.sha256!==crypto.createHash('sha256').update(artifact.bytes).digest('hex')||!store.receipt?.(id,proof))return {ok:false,error:'Stored artifact verification failed.'};
    await ensureRoot();
    const dirName='open-'+crypto.randomUUID(),dir=path.join(managedRoot,dirName),target=path.join(dir,card.name);
    await fs.mkdir(dir,{mode:0o700});const ds=await verifyDirectory(dir);
    const fd=await fs.open(target,'wx',0o600);
    try{
     const stat=await fd.stat({bigint:true});
     entry={dir:dirName,name:card.name,id,dirDev:String(ds.dev),dirIno:String(ds.ino),fileDev:String(stat.dev),fileIno:String(stat.ino),expiresAt:Math.min(card.expiresAt,now()+ttlMs),state:'staged'};
     if(!validEntry(entry)||!current()||!validEvent(event,win))throw Error('Private copy invalid.');
     // Durable owner proof exists before any plaintext bytes are written.
     writeEntries(lease,[...readEntries(lease),entry]);known.set(dirName,{lease,entry});
     await fd.writeFile(artifact.bytes);await fd.sync();await fd.chmod(0o400);
    }finally{await fd.close();}
    if(!current()||!validEvent(event,win))return {ok:false,cancelled:true};
    const file=await fs.lstat(target,{bigint:true});
    if(!file.isFile()||file.isSymbolicLink()||file.nlink!==1n||!same(file,entry.fileDev,entry.fileIno)||!same(await verifyDirectory(dir),entry.dirDev,entry.dirIno)||!current()||!validEvent(event,win))return {ok:false,cancelled:true};
    // The shell invocation is the tracked native effect, scoped to the
    // trusted click and captured owner before entry. No renderer path is used.
    schedule();
    // Revalidate the exact durable owner receipt after all staged filesystem awaits.
    if(!current()||!validEvent(event,win)||!store.receipt?.(id,proof))return {ok:false,cancelled:true};
    const result=await openPath(target);
    if(result!=='')return {ok:false,error:'Could not open this file in a default app. Use Download or choose a default app in Windows Settings.'};
    handedOff=true;
    if(!current())return {ok:false,cancelled:true};
    entry.state='opened';writeEntries(lease,readEntries(lease).map(x=>x.dir===entry.dir?entry:x));
    schedule();return {ok:true};
    }finally{
     // Stay inside the tracked native effect until exact temporary cleanup
     // finishes. A later account may not activate ahead of old staged bytes.
     if(entry&&(!handedOff||!currentOwner(lease)||epoch!==startedEpoch)){
      entry.expiresAt=0;
      if(await removeCopy(entry)){known.delete(entry.dir);if(currentOwner(lease))try{writeEntries(lease,readEntries(lease).filter(x=>x.dir!==entry.dir));}catch{}}
      else schedule();
     }else if(entry)schedule();
    }
   });
  }catch{
   if(handedOff)return {ok:false,uncertain:true,error:'The native app may have opened the document, but cleanup confirmation failed.'};
   return {ok:false,...(!currentOwner(lease)||epoch!==startedEpoch?{cancelled:true}:{error:'Could not open the generated file.'})};
  }finally{busy=false;}
 }
 return {handle,clear,revoke,sweep};
}
module.exports={createArtifactOpener,safeName};
