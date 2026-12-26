'use strict';
// Independent, read-only owner-local candidate evidence. Never grants real
// build/install/start permission or accesses a protected key, ACL or registry.
// The independently protected authority must reobserve evidence in its own
// trusted runtime and tools before signing any of these unsigned tuples.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {extractFile}=require('@electron/asar');
const {FILE,validateBuildIdentity}=require('../build-identity');
const {readPackageInventory}=require('./release-package-evidence.cjs');
const {measurePairedSource,prepareOwnerPreviewSource}=require('./release-owner-preview-preflight.cjs');
const {readRuntimeInventory,inventoryDigest}=require('../release-owner-preview-inventory');
const {canonical,digest}=require('../release-owner-preview-wire');
const {verifyDetachedPromotion,validatePhasePayload}=require('../release-owner-preview');
const INSTALLER='AiMagic-Flow-Setup-1.0.30-x64-Test17.exe',EXE='AiMagic Flow Test17.exe',UNINSTALLER='Uninstall AiMagic Flow Test17.exe';
const ROOTS=['browser-extension','browser-host','playwright-browsers'];
const H=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function need(ok,message){if(!ok)throw Error(message);}
function candidate(kind,payload,clock,epoch){
 const tuple=canonical(payload);
 need(validatePhasePayload(kind,tuple,clock,epoch),'Invalid candidate phase payload');
 return Object.freeze({kind,activation:false,mayBuild:false,mayInstall:false,mayStart:false,authenticodeSigned:false,payload:Object.freeze(tuple),payloadDigest:digest(kind,tuple)});
}
function createBuildIntentCandidate({desktopRoot,backendRoot,epoch,issuedAt,expiresAt,backendOrigin,issuer,backendReleaseIdentityDigest}={}){
 const e=measurePairedSource(desktopRoot,backendRoot);
 need(e.version==='1.0.30','Unexpected version');
 return candidate('build-intent',[1,'build-intent','owner-local-unsigned',epoch,issuedAt,expiresAt,e.desktopCommit,e.backendCommit,e.desktopLockSha256,e.backendLockSha256,e.engineBundleSha256,e.engineProvenanceSha256,e.rendererSha256,e.mermaidSha256,'com.aimagicflow.desktop.test17','AiMagic Flow Test17',EXE,'d8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17','AiMagicFlow-Test17',backendOrigin,issuer,backendReleaseIdentityDigest],issuedAt,epoch);
}
function exactPath(p,dir){
 need(typeof p==='string'&&path.isAbsolute(p)&&path.resolve(p)===p&&fs.realpathSync.native(p)===p,'Unsafe observation path');
 const s=fs.lstatSync(p);
 need(!s.isSymbolicLink()&&(dir?s.isDirectory():s.isFile()&&s.nlink===1),'Unsafe observation path');
 return p;
}
function peMachine(file){
 const fd=fs.openSync(file,'r');
 try{
  const h=Buffer.alloc(64);need(fs.readSync(fd,h,0,h.length,0)===h.length&&h.toString('ascii',0,2)==='MZ','Missing PE header');
  const off=h.readUInt32LE(60);need(off>=64&&off<1024*1024,'Invalid PE offset');
  const pe=Buffer.alloc(6);need(fs.readSync(fd,pe,0,6,off)===6&&pe.readUInt32LE(0)===0x4550,'Invalid PE signature');
  return pe.readUInt16LE(4);
 }finally{fs.closeSync(fd);}
}
function observePackageBytes({desktopRoot,releaseRoot,runtimeRoot,pythonExe,source}={}){
 exactPath(desktopRoot,true);exactPath(runtimeRoot,true);exactPath(releaseRoot,true);exactPath(pythonExe,false);
 need(source?.version==='1.0.30'&&typeof source.desktopCommit==='string','Missing measured source');
 const before=readRuntimeInventory(runtimeRoot),outer=readRuntimeInventory(releaseRoot);
 const installer=outer.find(x=>x[0]===INSTALLER),map=outer.find(x=>x[0]===INSTALLER+'.blockmap'),exe=before.find(x=>x[0]===EXE);
 need(outer.length===2&&installer?.[1]>0&&map?.[1]>0&&exe?.[1]>0&&!before.some(x=>x[0]===UNINSTALLER),'Unexpected detached or staged files');
 const installerFile=path.join(releaseRoot,INSTALLER),mapFile=path.join(releaseRoot,INSTALLER+'.blockmap'),exeFile=path.join(runtimeRoot,EXE);
 need([0x14c,0x8664].includes(peMachine(installerFile))&&peMachine(exeFile)===0x8664,'Unexpected executable architecture');
 const blockCheck=spawnSync(pythonExe,['-I',path.join(__dirname,'verify-release-blockmap.py'),installerFile,mapFile],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:4096,env:{SystemRoot:process.env.SystemRoot||'C:\Windows',WINDIR:process.env.WINDIR||'C:\Windows'}});
 need(blockCheck.status===0&&/^[1-9][0-9]*$/.test(blockCheck.stdout.trim()),'Byte blockmap check failed');
 const resources=path.join(runtimeRoot,'resources'),archive=path.join(resources,'app.asar');
 const full=readPackageInventory(archive,resources,ROOTS);
 const metadata=validateBuildIdentity(JSON.parse(extractFile(archive,FILE,false).toString('utf8')),source.version);
 need(metadata?.dirty===false&&metadata.label==='Test17'&&metadata.commit===source.desktopCommit,'Wrong packaged identity');
 for(const [name,expected] of [['flow-dist/flow-engine.js',source.engineBundleSha256],['flow-dist/chat-markdown-renderer.js',source.rendererSha256],['flow-dist/chat-mermaid.js',source.mermaidSha256]]){
  need(typeof expected==='string'&&H(extractFile(archive,name,false))===expected,'Packaged bundle mismatch');
 }
 for(const name of ['main.js','preload.js','release-startup.js']){
  const expected=fs.readFileSync(exactPath(path.join(desktopRoot,name),false));
  need(H(extractFile(archive,name,false))===H(expected),'Packaged entrypoint mismatch');
 }
 need(inventoryDigest(before)===inventoryDigest(readRuntimeInventory(runtimeRoot))&&inventoryDigest(outer)===inventoryDigest(readRuntimeInventory(releaseRoot)),'Package bytes changed during observation');
 return Object.freeze({runtimeInventoryDigest:inventoryDigest(before),packageInventoryDigest:full.sha256,installerSha256:installer[2],installerSize:installer[1],blockmapSha256:map[2],runtimeExeSha256:exe[2],blockCount:Number(blockCheck.stdout.trim()),noUpdateFeed:true,activation:false});
}
function createPromotionCandidate({desktopRoot,backendRoot,releaseRoot,runtimeRoot,pythonExe,signedIntent,policy,issuedAt,expiresAt}={}){
 const sourcePlan=prepareOwnerPreviewSource({desktopRoot,backendRoot,signedIntent,policy});
 need(sourcePlan&&sourcePlan.activation===false,'Signed intent source evidence not verified');
 const scope=canonical(signedIntent)[0];
 need(issuedAt>=scope[4]&&expiresAt<=scope[5],'Promotion time outside intent');
 const e=observePackageBytes({desktopRoot,releaseRoot,runtimeRoot,pythonExe,source:sourcePlan.source});
 const freshPlan=prepareOwnerPreviewSource({desktopRoot,backendRoot,signedIntent,policy});
 need(freshPlan&&freshPlan.intentDigest===sourcePlan.intentDigest,'Paired source changed during package observation');
 const proof=candidate('promotion',[1,'promotion','owner-local-unsigned',scope[3],issuedAt,expiresAt,sourcePlan.intentDigest,e.runtimeInventoryDigest,e.installerSha256,e.installerSize,e.blockmapSha256,null,e.runtimeExeSha256,'unsigned-local-no-update'],issuedAt,scope[3]);
 return Object.freeze({...proof,packageInventoryDigest:e.packageInventoryDigest,blockCount:e.blockCount});
}
function createInstalledCandidate({proofs,policy,releaseRoot,runtimeRoot,installPath,installInstanceId,issuedAt,expiresAt}={}){
 const promotion=verifyDetachedPromotion(proofs,policy,{releaseRoot,runtimeRoot});
 need(promotion&&promotion.activation===false,'Detached signed promotion evidence not verified');
 const p=canonical(proofs.promotion)[0],i=canonical(proofs.intent)[0];
 need(issuedAt>=p[4]&&expiresAt<=p[5],'Installed time outside promotion');
 exactPath(installPath,true);need(installPath===policy.installPath&&installInstanceId===policy.installInstanceId&&installPath!==runtimeRoot&&installPath!==releaseRoot,'Installed path or instance differs from expected authority scope');
 const rows=readRuntimeInventory(installPath),uninstaller=rows.find(x=>x[0]===UNINSTALLER);
 need(uninstaller?.[1]>0&&[0x14c,0x8664].includes(peMachine(path.join(installPath,UNINSTALLER))),'Missing expected NSIS uninstaller');
 need(inventoryDigest(rows.filter(x=>x[0]!==UNINSTALLER))===p[7],'Installed app differs from promoted staged runtime');
 return candidate('installed',[1,'installed','owner-local-unsigned',p[3],issuedAt,expiresAt,promotion.promotionDigest,installInstanceId,installPath,i[18],i[14],inventoryDigest(rows)],issuedAt,p[3]);
}
module.exports={createBuildIntentCandidate,observePackageBytes,createPromotionCandidate,createInstalledCandidate};