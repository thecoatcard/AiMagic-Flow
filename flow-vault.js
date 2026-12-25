'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
function vault({root,owner,crypto,now=Date.now}){
  function locate(kind,id){
    const account=owner();
    if(kind==='artifact-open-journal'&&id!=='open-copies-v1')return null;
    if(!account||!crypto.isEncryptionAvailable()||!['task','file','consent','artifact-checkpoint','artifact-bundle','workflow-run','artifact-open-journal','workflow-output'].includes(kind)||typeof id!=='string'||!id||id.length>100)return null;
    const folder=path.join(root,hash(account));
    for(const dir of [root,folder]){fs.mkdirSync(dir,{recursive:true});const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||path.resolve(fs.realpathSync(dir)).toLowerCase()!==path.resolve(dir).toLowerCase())throw Error('Invalid storage directory.');}
    const key=hash(JSON.stringify([account,kind,id]));
    return {key,file:path.join(folder,kind+'-'+key+'.bin'),folder};
  }
  function put(kind,id,value,{strict=false}={}){
    const info=locate(kind,id);
    if(!info)throw Error('Secure local storage unavailable.');
    const {key,file,folder}=info;
    if(kind==='artifact-open-journal'&&(id!=='open-copies-v1'||Buffer.byteLength(JSON.stringify(value),'utf8')>32*1024))throw Error('Invalid artifact open journal.');
    if(['workflow-run','workflow-output'].includes(kind)&&Buffer.byteLength(JSON.stringify(value),'utf8')>2*1024*1024)throw Error('Workflow record exceeds secure storage limit.');
    if(kind==='artifact-checkpoint'){
      if(!Number.isFinite(value?.expires)||(value.expiresAt!==undefined&&value.expiresAt!==value.expires)||value.expires<=now()||value.expires-now()>86400000||Buffer.byteLength(JSON.stringify(value),'utf8')>2*1024*1024)throw Error('Invalid artifact checkpoint.');
      const records=fs.readdirSync(folder).filter(name=>/^artifact-checkpoint-[a-f0-9]{64}\.bin$/.test(name));
      let live=0;
      for(const name of records){const candidate=path.join(folder,name);try{const stat=fs.lstatSync(candidate);if(stat.isSymbolicLink()||!stat.isFile())continue;if(now()-stat.mtimeMs>=86400000)fs.unlinkSync(candidate);else live++;}catch(e){if(e.code!=='ENOENT')throw e;}}
      if(live>=8&&!fs.existsSync(file))throw Error('Too many pending artifact checkpoints.');
    }
    if(kind==='file'||kind==='artifact-bundle'){
      for(const name of fs.readdirSync(folder)){
        if(!(kind==='file'?/^file-[a-f0-9]{64}\.bin$/:/^artifact-bundle-[a-f0-9]{64}\.bin$/).test(name))continue;
        const candidate=path.join(folder,name);
        try{const info=fs.lstatSync(candidate);if(info.isFile()&&now()-info.mtimeMs>=86400000)fs.unlinkSync(candidate);}catch(e){if(e.code!=='ENOENT')throw e;}
      }
    }
    if(kind==='artifact-bundle'&&!fs.existsSync(file)&&fs.readdirSync(folder).filter(name=>/^artifact-bundle-[a-f0-9]{64}\.bin$/.test(name)).length>=20)
      throw Error('Artifact bundle checkpoint limit reached.');
    const tmp=path.join(folder,randomUUID()+'.tmp');
    const data=crypto.encryptString(JSON.stringify({key,value,at:now()}));
    try{
      if(strict){const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
      else fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});
      if(kind==='file')fs.linkSync(tmp,file);else fs.renameSync(tmp,file);
    }finally{try{fs.unlinkSync(tmp);}catch{}}
  }
  // Append-only records for protected workflow evidence. Existing put() retains
  // its prior replace semantics; this path never falls back to rename or unlink
  // a destination, including when the filesystem cannot make a hard link.
  function putNew(kind,id,value,{beforeCommit}={}){
    if(kind!=='workflow-output'||typeof beforeCommit!=='function'||beforeCommit()!==true)throw Error('Secure workflow append unavailable.');
    const info=locate(kind,id);if(!info)throw Error('Secure workflow append unavailable.');
    const {key,file,folder}=info;
    if(Buffer.byteLength(JSON.stringify(value),'utf8')>2*1024*1024)throw Error('Workflow record exceeds secure storage limit.');
    const tmp=path.join(folder,randomUUID()+'.tmp'),data=crypto.encryptString(JSON.stringify({key,value,at:now()}));
    let created=null;
    function ownedTemp(){
      try{const st=fs.lstatSync(tmp);return !!created&&st.isFile()&&!st.isSymbolicLink()&&st.dev===created.dev&&st.ino===created.ino;}catch{return false;}
    }
    try{
      const fd=fs.openSync(tmp,'wx',0o600);
      try{created=fs.fstatSync(fd);fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      // Re-resolve the original owner directory and temporary inode. The
      // synchronous guard is the last check before an exclusive atomic link.
      const current=locate(kind,id);
      if(!current||current.key!==key||current.file!==file||current.folder!==folder||!ownedTemp()||beforeCommit()!==true)throw Error('Secure workflow append unavailable.');
      fs.linkSync(tmp,file);
      if(beforeCommit()!==true)throw Error('Secure workflow append outcome unavailable.');
      return true;
    }finally{if(ownedTemp())try{fs.unlinkSync(tmp);}catch{}}
  }
  function get(kind,id,{strict=false}={}){
    try{
      const info=locate(kind,id);
      if(!info){
        if(strict||kind==='artifact-checkpoint')throw Error('Secure checkpoint storage unavailable.');
        return null;
      }
      let stat;try{stat=fs.lstatSync(info.file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>40*1024*1024)throw Error();
      const data=JSON.parse(crypto.decryptString(fs.readFileSync(info.file)));
      if(data.key!==info.key||!Object.hasOwn(data,'value'))throw Error();
      if(kind==='artifact-open-journal'&&Buffer.byteLength(JSON.stringify(data.value),'utf8')>32*1024)throw Error('Invalid artifact open journal.');
      if(['workflow-run','workflow-output'].includes(kind)&&Buffer.byteLength(JSON.stringify(data.value),'utf8')>2*1024*1024)throw Error('Invalid workflow record.');
      if((kind==='file'||kind==='artifact-bundle')&&now()-data.at>=86400000){fs.unlinkSync(info.file);return null;}
      if(kind==='artifact-checkpoint'){
        if(!Number.isFinite(data.value?.expires)||(data.value.expiresAt!==undefined&&data.value.expiresAt!==data.value.expires)||!Number.isFinite(data.at))throw Error('Invalid artifact checkpoint.');
        if(data.value.expires<=now()||now()-data.at>=86400000){fs.unlinkSync(info.file);return null;}
      }
      return data.value;
    }catch(e){if(strict)throw Object.assign(Error('Secure local storage could not be read.'),{code:'FLOW_SECURE_STORAGE_READ_FAILED'});if(kind==='artifact-checkpoint'&&e.code!=='ENOENT')throw Object.assign(Error('Secure checkpoint could not be read.'),{code:'FLOW_ARTIFACT_CHECKPOINT_READ_FAILED'});return kind==='task'&&e.code!=='ENOENT'?{checkpoint:{blocked:true}}:null;}
  }
  function remove(kind,id,{strict=false}={}){
    const info=locate(kind,id);
    if(!info&&strict)throw Error('Secure local storage unavailable.');
    if(info)fs.rmSync(info.file,{force:true});
  }
  return {put,putNew,get,remove};
}
module.exports={vault};
