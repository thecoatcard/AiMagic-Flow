'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const hash=v=>createHash('sha256').update(v).digest('hex');
const MAX=16*1024*1024;
const kinds=new Set(['memory','history','usage','usage-receipts','personal','export-journal','connect-attempt-journal','skill-preferences','custom-skills']);
const legacyNames=new Set(['memory.json','history.json','usage.json','flow-config.json']);
const unavailable=()=>Object.assign(Error('Secure local storage is unavailable or damaged. Existing data was preserved.'),{code:'FLOW_PRIVATE_STORAGE'});
function directory(dir){
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  // Detect junctions and symlinks in the protected tree; never follow a redirect.
  const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||path.resolve(fs.realpathSync(dir)).toLowerCase()!==path.resolve(dir).toLowerCase())throw unavailable();
}
function readFile(file){
  let st;try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!st.isFile()||st.isSymbolicLink()||st.size>MAX)throw unavailable();
  return fs.readFileSync(file);
}
function assertCrypto(crypto){if(!crypto?.isEncryptionAvailable?.())throw unavailable();}
function getValue(crypto,file){assertCrypto(crypto);const buf=readFile(file);if(buf===null)return null;
  try{const value=JSON.parse(crypto.decryptString(buf));if(!value||typeof value!=='object'||Array.isArray(value))throw unavailable();return value;}catch{throw unavailable();}}
function putValue(crypto,file,data,before){
  assertCrypto(crypto);
  const payload=crypto.encryptString(JSON.stringify(data));
  if(!Buffer.isBuffer(payload)||payload.length>MAX)throw unavailable();
  const tmp=path.join(path.dirname(file),randomUUID()+'.tmp');
  try{const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,payload);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    if(JSON.stringify(getValue(crypto,tmp))!==JSON.stringify(data))throw unavailable();
    before?.();fs.renameSync(tmp,file);
    const reread=getValue(crypto,file);if(JSON.stringify(reread)!==JSON.stringify(data))throw unavailable();
  }finally{try{fs.unlinkSync(tmp);}catch{}}
}
function createOwnerStore({root,session,crypto,beforeExportPublish}){
  function bind(lease,kind,validate=()=>true){
    session.requireCurrent(lease);
    if(!kinds.has(kind))throw unavailable();
    // OAuth attempts are installation-bound, unlike account-level private history.
    const owner=hash(JSON.stringify(kind==='connect-attempt-journal'?[lease.issuer,lease.accountId,lease.installationId]:[lease.issuer,lease.accountId])),key=hash(JSON.stringify([owner,kind,1]));
    function locate(){
      session.requireCurrent(lease);assertCrypto(crypto);directory(root);
      const dir=path.join(root,owner);directory(dir);return path.join(dir,kind+'.bin');
    }
    function read(){
      const file=locate();let data;
      try{data=getValue(crypto,file);}catch{throw unavailable();}
      if(data!==null&&(!data||data.version!==1||data.key!==key||data.kind!==kind||!Number.isSafeInteger(data.revision)||data.revision<1||!validate(data.value)))throw unavailable();
      session.requireCurrent(lease);return {file,data};
    }
    return Object.freeze({
      get(){const {data}=read();return data===null?null:structuredClone(data.value);},
      put(value){if(!validate(value))throw unavailable();const {file,data}=read();const revision=(data?.revision??0)+1;
        if(!Number.isSafeInteger(revision))throw unavailable();
        try{putValue(crypto,file,{version:1,key,kind,revision,value:structuredClone(value)},()=>session.requireCurrent(lease));}
        catch(e){if(e.code==='FLOW_OWNER_CHANGED')throw e;throw unavailable();}
        session.requireCurrent(lease);return revision;
      },
      remove(){const {file,data}=read();if(data===null)return false;session.requireCurrent(lease);fs.unlinkSync(file);return true;},
    });
  }
  const validEntry=e=>!!e&&typeof e.tmp==='string'&&typeof e.target==='string'&&path.isAbsolute(e.tmp)&&path.isAbsolute(e.target)&&path.dirname(e.tmp)===path.dirname(e.target)&&e.tmp!==e.target&&/^\.flow-export-[0-9a-f-]{36}\.tmp$/i.test(path.basename(e.tmp))&&/^\d+$/.test(e.dev)&&/^[1-9]\d*$/.test(e.ino);
  const journal=lease=>bind(lease,'export-journal',v=>Array.isArray(v)&&v.length<=20&&v.every(validEntry));
  function removeOwnExport(entry){
    let st;try{st=fs.lstatSync(entry.tmp,{bigint:true});}catch(e){if(e.code==='ENOENT')return true;throw e;}
    if(!st.isFile()||st.isSymbolicLink()||String(st.dev)!==entry.dev||String(st.ino)!==entry.ino)return false;
    fs.unlinkSync(entry.tmp);return true;
  }
  function cleanupInterruptedExports(lease){
    const records=journal(lease),entries=records.get()||[],remaining=[];
    for(const entry of entries){session.requireCurrent(lease);if(!removeOwnExport(entry))remaining.push(entry);}
    if(entries.length!==remaining.length)records.put(remaining);
    if(remaining.length)throw unavailable();
  }
  let exporting=false;
  async function exportOwned(lease,target,bytes,{noReplace=false,canPublish=()=>true}={}){
    session.requireCurrent(lease);
    if(typeof target!=='string'||!path.isAbsolute(target)||!Buffer.isBuffer(bytes)||bytes.length>MAX)throw unavailable();
    // The user selected the local plaintext export path in a native dialog.
    // Stage privately, publish atomically only while the same lease is valid,
    // and never remove an existing target when the session changes.
    return session.effect(()=>session.isCurrent(lease),async()=>{
      if(exporting)throw unavailable();exporting=true;
      const tmp=path.join(path.dirname(target),'.flow-export-'+randomUUID()+'.tmp');
      let entry=null,created=false;
      try{
        cleanupInterruptedExports(lease);
        const fd=await fs.promises.open(tmp,'wx',0o600);created=true;
        try{
          const st=await fd.stat({bigint:true});entry={tmp,target,dev:String(st.dev),ino:String(st.ino)};
          if(!validEntry(entry))throw unavailable();
          const records=journal(lease);records.put([...(records.get()||[]),entry]);
          await fd.writeFile(bytes);await fd.sync();
        }finally{await fd.close();}
        if(beforeExportPublish)await beforeExportPublish();
        session.requireCurrent(lease);if(canPublish()!==true)throw unavailable();if(noReplace)fs.linkSync(tmp,target);else fs.renameSync(tmp,target);return true;
      }finally{
        try{
          if(entry?removeOwnExport(entry):created?(fs.unlinkSync(tmp),true):true){
            if(entry&&session.isCurrent(lease)){const records=journal(lease);records.put((records.get()||[]).filter(x=>x.tmp!==tmp));}
          }
        }catch{/* An encrypted journal entry is retained for exact owner recovery. */}
        exporting=false;
      }
    });
  }
  return {bind,exportOwned,cleanupInterruptedExports};
}
// Device-owner recovery is deliberately separate from account-bound store. No
// automatic assignment or discovery of archive content from the normal account UI.
// All methods that expose, move or delete bytes require trusted local approval.
function createLegacyQuarantine({root,crypto}){
  const folder=path.join(root,'legacy-private-quarantine');
  const validId=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
  const approved=ok=>{if(ok!==true)throw Error('Explicit device-owner approval is required.');};
  function archiveFile(id){if(!validId(id))throw unavailable();directory(folder);return path.join(folder,id+'.bin');}
  function read(id){
    const data=getValue(crypto,archiveFile(id));
    if(!data||data.version!==1||data.id!==id||!legacyNames.has(data.name)||typeof data.bytes!=='string')throw unavailable();
    const bytes=Buffer.from(data.bytes,'base64');
    if(hash(bytes)!==data.digest||hash(JSON.stringify([data.name,data.digest]))!==id)throw unavailable();
    return {data,bytes};
  }
  function status(){const pending=[...legacyNames].filter(name=>fs.existsSync(path.join(root,name)));
    const quarantined=fs.existsSync(folder)?(directory(folder),fs.readdirSync(folder).filter(n=>/^[a-f0-9]{64}\.bin$/.test(n)).map(n=>n.slice(0,-4))):[];
    return {pending,quarantined};
  }
  function capture(name,ok){
    approved(ok);if(!legacyNames.has(name))throw unavailable();assertCrypto(crypto);
    const source=path.join(root,name),bytes=readFile(source);if(bytes===null)throw unavailable();
    const digest=hash(bytes),id=hash(JSON.stringify([name,digest])),target=archiveFile(id);
    if(readFile(target)===null)putValue(crypto,target,{version:1,id,name,digest,bytes:bytes.toString('base64')});
    if(!read(id).bytes.equals(bytes)||!readFile(source)?.equals(bytes))throw unavailable();
    fs.unlinkSync(source);return {state:'quarantined',id};
  }
  function exportBytes(id,ok){approved(ok);return read(id).bytes;}
  function remove(id,ok){approved(ok);read(id);fs.unlinkSync(archiveFile(id));return true;}
  return {status,capture,export:exportBytes,remove};
}
module.exports={createOwnerStore,createLegacyQuarantine};
