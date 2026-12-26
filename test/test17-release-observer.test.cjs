'use strict';
const t=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process'),asar=require('@electron/asar');
const {observePackageBytes,createInstalledCandidate}=require('../scripts/test17-release-observer.cjs');
const {readRuntimeInventory,inventoryDigest}=require('../release-owner-preview-inventory');
const {digest}=require('../release-owner-preview-wire');
const {signProof}=require('../scripts/test17-local-sign-verify.cjs');
const {verifyDetachedPromotion,verifyInstalledRuntime}=require('../release-owner-preview');
const H=b=>crypto.createHash('sha256').update(b).digest('hex');
const python=process.platform==='win32'?'python':'python3';
function pe(machine,signed=false){
 const is64=machine===0x8664,opt=88,dir=is64?112:96;
 const b=Buffer.alloc(512);b.write('MZ',0);b.writeUInt32LE(64,60);b.writeUInt32LE(0x4550,64);b.writeUInt16LE(machine,68);
 b.writeUInt16LE(1,70);b.writeUInt16LE(is64?240:224,84);b.writeUInt16LE(is64?0x20b:0x10b,opt);b.writeUInt32LE(16,opt+dir-4);
 if(signed){b.writeUInt32LE(480,opt+dir+32);b.writeUInt32LE(16,opt+dir+36);}
 return b;
}
async function fixture(test){
 const parent=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(parent,'flow-test17-observer-'));
 test.after(()=>{a.equal(path.dirname(fs.realpathSync.native(root)),parent);a.match(path.basename(root),/^flow-test17-observer-[A-Za-z0-9]+$/);fs.rmSync(root,{recursive:true,force:true});});
 const desktopRoot=path.join(root,'desktop-source'),input=path.join(root,'asar-input'),runtimeRoot=path.join(root,'staged'),releaseRoot=path.join(root,'detached'),installPath=path.join(root,'installed');
 for(const p of [desktopRoot,input,runtimeRoot,releaseRoot])fs.mkdirSync(p);
 for(const n of ['main.js','preload.js','release-startup.js']){fs.writeFileSync(path.join(desktopRoot,n),'fixture '+n);fs.copyFileSync(path.join(desktopRoot,n),path.join(input,n));}
 const version='1.0.30',desktopCommit='1'.repeat(40);
 const source={version,desktopCommit};
 fs.mkdirSync(path.join(input,'flow-dist'));
 for(const [name,key] of [['flow-engine.js','engineBundleSha256'],['chat-markdown-renderer.js','rendererSha256'],['chat-mermaid.js','mermaidSha256']]){
  const bytes=Buffer.from('fixture '+name);source[key]=H(bytes);fs.writeFileSync(path.join(input,'flow-dist',name),bytes);
 }
 fs.writeFileSync(path.join(input,'flow-build-metadata.json'),JSON.stringify({schema:1,version,label:'Test17',commit:desktopCommit,dirty:false,builtAt:'2026-12-25T12:30:00.000Z'}));
 const resources=path.join(runtimeRoot,'resources');fs.mkdirSync(resources);
 await asar.createPackage(input,path.join(resources,'app.asar'));
 for(const name of ['browser-extension','browser-host','playwright-browsers']){const p=path.join(resources,name);fs.mkdirSync(p);fs.writeFileSync(path.join(p,'fixture.txt'),name);}
 const exe=path.join(runtimeRoot,'AiMagic Flow Test17.exe'),installer=path.join(releaseRoot,'AiMagic-Flow-Setup-1.0.30-x64-Test17.exe'),map=installer+'.blockmap';
 fs.writeFileSync(exe,pe(0x8664));fs.writeFileSync(installer,pe(0x14c));
 const exeResult=spawnSync(python,['-c','import sys; print(sys.executable)'],{encoding:'utf8',windowsHide:true});
 a.equal(exeResult.status,0);const pythonExe=fs.realpathSync.native(exeResult.stdout.trim());
 const p=spawnSync(pythonExe,['-I','-c',"import gzip,json,base64,hashlib,sys,pathlib; b=pathlib.Path(sys.argv[1]).read_bytes(); pathlib.Path(sys.argv[2]).write_bytes(gzip.compress(json.dumps({'version':'2','files':[{'name':'file','offset':0,'sizes':[len(b)],'checksums':[base64.b64encode(hashlib.blake2b(b,digest_size=18).digest()).decode()]}]}).encode()))",installer,map],{encoding:'utf8',windowsHide:true});
 a.equal(p.status,0,p.stderr);
 fs.cpSync(runtimeRoot,installPath,{recursive:true});fs.writeFileSync(path.join(installPath,'Uninstall AiMagic Flow Test17.exe'),pe(0x14c));
 return {desktopRoot,source,runtimeRoot,releaseRoot,installPath,installer,map,pythonExe};
}
t('actual ASAR and blockmap bytes independently observed without feed, signing, or activation',async test=>{
 const f=await fixture(test),e=observePackageBytes(f);
 a.equal(e.activation,false);a.equal(e.noUpdateFeed,true);a.equal(e.blockCount,1);a.equal(e.runtimeInventoryDigest,inventoryDigest(readRuntimeInventory(f.runtimeRoot)));
 fs.writeFileSync(path.join(f.releaseRoot,'latest.yml'),'must not publish');
 a.throws(()=>observePackageBytes(f),/Unexpected detached/);fs.unlinkSync(path.join(f.releaseRoot,'latest.yml'));
 const sourceMain=path.join(f.desktopRoot,'main.js');fs.writeFileSync(sourceMain,'tampered');a.throws(()=>observePackageBytes(f),/entrypoint mismatch/);fs.writeFileSync(sourceMain,'fixture main.js');
 const stagedExe=path.join(f.runtimeRoot,'AiMagic Flow Test17.exe');
 fs.writeFileSync(stagedExe,pe(0x8664,true));a.throws(()=>observePackageBytes(f),/Embedded Windows certificate/);fs.writeFileSync(stagedExe,pe(0x8664));
 fs.writeFileSync(f.installer,pe(0x14c,true));a.throws(()=>observePackageBytes(f),/Embedded Windows certificate/);fs.writeFileSync(f.installer,pe(0x14c));
 const truncated=pe(0x8664).subarray(0,100);fs.writeFileSync(stagedExe,truncated);a.throws(()=>observePackageBytes(f),/Incomplete PE header/);fs.writeFileSync(stagedExe,pe(0x8664));
 fs.appendFileSync(f.installer,Buffer.from('tampered'));
 a.throws(()=>observePackageBytes(f),/blockmap check failed/);
});
t('installed candidate binds actual promoted files and separate NSIS uninstaller attestation',async test=>{
 const f=await fixture(test),e=observePackageBytes(f),now=1798185600000,epoch=1;
 const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519'),anchorFingerprint=H(publicKey.export({format:'der',type:'spki'}));
 const intent=[1,'build-intent','owner-local-unsigned',epoch,now-1000,now+60000,f.source.desktopCommit,'2'.repeat(40),...'abcdef'.split('').map(c=>c.repeat(64)),'com.aimagicflow.desktop.test17','AiMagic Flow Test17','AiMagic Flow Test17.exe','d8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17','AiMagicFlow-Test17','https://fixture.invalid','https://fixture.invalid','7'.repeat(64)];
 const promotion=[1,'promotion','owner-local-unsigned',epoch,now-500,now+50000,digest('build-intent',intent),e.runtimeInventoryDigest,e.installerSha256,e.installerSize,e.blockmapSha256,null,e.runtimeExeSha256,'unsigned-local-no-update'];
 const sign=(phase,payload)=>signProof({phase,payload,clock:now,epoch,privateKey,expectedPayloadDigest:digest(phase,payload),expectedAnchorFingerprint:anchorFingerprint});
 const installInstanceId='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
 const policy={publicKey,anchorFingerprint,epochFloor:epoch,revoked:false,now:()=>now,expectedIntent:intent,approvedIntentDigest:digest('build-intent',intent),approvedPromotionDigest:digest('promotion',promotion),installPath:f.installPath,releaseRoot:f.releaseRoot,stagedRuntimeRoot:f.runtimeRoot,installInstanceId};
 const proofs={intent:sign('build-intent',intent),promotion:sign('promotion',promotion),installed:null};
 a.ok(verifyDetachedPromotion(proofs,policy,{releaseRoot:f.releaseRoot,runtimeRoot:f.runtimeRoot}));
 const inputs={proofs,policy,releaseRoot:f.releaseRoot,runtimeRoot:f.runtimeRoot,installPath:f.installPath,installInstanceId,issuedAt:now-100,expiresAt:now+40000};
 const g=createInstalledCandidate(inputs);
 a.equal(g.mayStart,false);
 const trusted={...policy,approvedInstalledDigest:g.payloadDigest};
 const signed={...proofs,installed:sign('installed',g.payload)};
 a.ok(verifyInstalledRuntime(signed,trusted));
 a.throws(()=>createInstalledCandidate({...inputs,installInstanceId:crypto.randomUUID()}),/scope/);
 fs.writeFileSync(path.join(f.installPath,'extra.exe'),pe(0x14c));a.throws(()=>createInstalledCandidate(inputs),/differs/);
 fs.unlinkSync(path.join(f.installPath,'extra.exe'));fs.writeFileSync(path.join(f.installPath,'Uninstall AiMagic Flow Test17.exe'),'invalid');
 a.throws(()=>createInstalledCandidate(inputs),/PE/);
});