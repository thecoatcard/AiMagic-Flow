'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
function vault({root,owner,crypto,now=Date.now}){
  function locate(kind,id){
    const account=owner();
    if(!account||!crypto.isEncryptionAvailable()||!['task','file','consent'].includes(kind)||typeof id!=='string'||!id||id.length>100)return null;
    const folder=path.join(root,hash(account));
    fs.mkdirSync(folder,{recursive:true});
    if([root,folder].some(dir=>fs.lstatSync(dir).isSymbolicLink()))throw Error('Invalid storage directory.');
    const key=hash(JSON.stringify([account,kind,id]));
    return {key,file:path.join(folder,kind+'-'+key+'.bin'),folder};
  }
  function put(kind,id,value){
    const info=locate(kind,id);
    if(!info)throw Error('Secure local storage unavailable.');
    const {key,file,folder}=info;
    if(kind==='file'){
      for(const name of fs.readdirSync(folder)){
        if(!/^file-[a-f0-9]{64}\.bin$/.test(name))continue;
        const candidate=path.join(folder,name);
        const info=fs.lstatSync(candidate);
        if(info.isFile()&&now()-info.mtimeMs>=86400000)fs.unlinkSync(candidate);
      }
    }
    const tmp=path.join(folder,randomUUID()+'.tmp');
    const data=crypto.encryptString(JSON.stringify({key,value,at:now()}));
    try{
      fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});
      if(kind==='file')fs.linkSync(tmp,file);else fs.renameSync(tmp,file);
    }finally{try{fs.unlinkSync(tmp);}catch{}}
  }
  function get(kind,id){
    try{
      const info=locate(kind,id);
      if(!info)return null;
      const stat=fs.lstatSync(info.file);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>40*1024*1024)throw Error();
      const data=JSON.parse(crypto.decryptString(fs.readFileSync(info.file)));
      if(data.key!==info.key)throw Error();
      if(kind==='file'&&now()-data.at>=86400000){fs.unlinkSync(info.file);return null;}
      return data.value;
    }catch(e){return kind==='task'&&e.code!=='ENOENT'?{checkpoint:{blocked:true}}:null;}
  }
  function remove(kind,id){
    const info=locate(kind,id);
    if(info)fs.rmSync(info.file,{force:true});
  }
  return {put,get,remove};
}
module.exports={vault};
