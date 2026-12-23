'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'),os=require('node:os');
if(!process.versions.electron){
  require('node:test')('encrypted per-account routine consent survives two real Electron restarts and manual disable', {skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()), profile=fs.mkdtempSync(path.join(tmp,'flow-approval-persist-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {
      for(const phase of ['enable','restart-and-disable','restart-after-disable']){
        const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile,phase],{env,encoding:'utf8',windowsHide:true,timeout:40000});
        if(r.error)throw r.error;assert.equal(r.status,0,`${phase}: ${r.stdout}${r.stderr}`);
      }
    } finally {
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-approval-persist-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
  const {app,safeStorage}=require('electron');
  const {vault}=require('../flow-vault');const {createAutoApprovalPolicy}=require('../flow-auto-approval');
  app.setPath('userData',process.argv[2]);
  app.whenReady().then(()=>{
    assert.equal(safeStorage.isEncryptionAvailable(),true);
    let uid='owner', server='https://gateway.invalid', available=true;
    let key=()=>uid?JSON.stringify([server,uid]):'';
    const v=vault({root:path.join(app.getPath('userData'),'consent'),owner:key,crypto:safeStorage});
    const p=createAutoApprovalPolicy({getAccount:()=>uid,getConsentKey:key,isAvailable:()=>available,canPersist:()=>safeStorage.isEncryptionAvailable(),store:{read:()=>v.get('consent','routine-writes'),write:(_,value)=>v.put('consent','routine-writes',value),remove:()=>v.remove('consent','routine-writes')}});
    const phase=process.argv[3];
    if(phase==='enable'){
      assert.equal(p.status().enabled,false);
      v.put('consent','routine-writes',{account:uid,expiresAt:Date.now()+60_000});assert.equal(p.status().enabled,false);
      assert.equal(p.enable(uid).enabled,true);
    }else if(phase==='restart-and-disable'){
      assert.equal(p.status().enabled,true);
      uid='other';assert.equal(p.status().enabled,false);uid='';assert.equal(p.status().enabled,false);uid='owner';assert.equal(p.status().enabled,true);
      server='https://other.invalid';assert.equal(p.status().enabled,false);server='https://gateway.invalid';assert.equal(p.status().enabled,true);
      available=false;assert.equal(p.status().enabled,false);assert.equal(p.status().configured,true);
      p.disable();available=true;assert.equal(p.status().enabled,false);
    }else{assert.equal(phase,'restart-after-disable');assert.equal(p.status().enabled,false);}
    app.quit();
  }).catch(e=>{console.error(e);app.exit(1)});
}
