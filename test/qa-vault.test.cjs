'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
if(!process.versions.electron){
 require('node:test')('encrypted files and blocked task survive Electron restart only for their owner',{skip:process.platform!=='win32'},()=>{
   const root=fs.mkdtempSync(path.join(os.tmpdir(),'qa-flow-vault-'));
   const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
   try{
     for(const mode of ['create','recover']){
       const r=require('node:child_process').spawnSync(require('electron'),[__filename,root,mode],{env,windowsHide:true,timeout:40000,encoding:'utf8'});
       assert.equal(r.status,0,r.stderr+r.stdout);
     }
   }finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,safeStorage}=require('electron');
 const [, ,root,mode]=process.argv;
 app.setPath('userData',root);
 app.whenReady().then(async()=>{
  let account='alice';
  const owner=()=>account;
  const vault=require('../flow-vault').vault({root:path.join(root,'records'),owner,crypto:safeStorage});
  const store=require('../chat-artifacts').makeStore({owner,vault});
  const idFile=path.join(root,'id');
  if(mode==='create'){
    const card=await store.create(JSON.stringify({filename:'notes.txt',text:'नमस्ते Java'}),'txt');
    fs.writeFileSync(idFile,card.id);
    vault.put('task','chat',{checkpoint:{blocked:true,originalPrompt:'private notes'}});
    const checkpoint={version:1,key:'fixture',expires:Date.now()+60000,value:{title:'private deck group',slides:[{title:'Validated slide'}]}};vault.put('artifact-checkpoint','fixture',checkpoint);
    assert.throws(()=>vault.put('artifact-checkpoint','expired',{...checkpoint,expires:Date.now()-1}));
    for(const file of fs.readdirSync(path.join(root,'records'),{recursive:true}).filter(f=>f.endsWith('.bin'))){
      const data=fs.readFileSync(path.join(root,'records',file));
      assert.ok(!data.includes('notes.txt')&&!data.includes('private notes')&&!data.includes('private deck group'));
    }
  }else{
    const id=fs.readFileSync(idFile,'utf8');
    account='bob';assert.equal(await store.read(id),null);assert.equal(vault.get('task','chat'),null);assert.equal(vault.get('artifact-checkpoint','fixture'),null);
    account='alice';assert.equal(vault.get('task','chat').checkpoint.originalPrompt,'private notes');
    assert.equal(vault.get('artifact-checkpoint','fixture').value.title,'private deck group');vault.remove('artifact-checkpoint','fixture');assert.equal(vault.get('artifact-checkpoint','fixture'),null);
    assert.equal((await store.read(id)).bytes.toString(),'नमस्ते Java');
    assert.equal(store.remove(id),true);assert.equal(await store.read(id),null);
  }
  app.quit();
 }).catch(e=>{console.error(e);app.exit(1);});
}
