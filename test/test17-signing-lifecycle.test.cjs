'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {digest,domainBytes}=require('../release-owner-preview-wire');
const {readRuntimeInventory,inventoryDigest}=require('../release-owner-preview-inventory');
const {verifyBuildIntent,verifyDetachedPromotion,verifyInstalledRuntime}=require('../release-owner-preview');
const {signProof,verifyProof}=require('../scripts/test17-local-sign-verify.cjs');
const now=1798185600000,epoch=1;
const H=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(t){
 const parent=fs.realpathSync.native(os.tmpdir());
 const root=fs.mkdtempSync(path.join(parent,'flow-test17-wire-fixture-'));
 t.after(()=>{assert.equal(path.dirname(fs.realpathSync.native(root)),parent);assert.match(path.basename(root),/^flow-test17-wire-fixture-[A-Za-z0-9]+$/);fs.rmSync(root,{recursive:true,force:true});});
 const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
 const anchorFingerprint=H(publicKey.export({format:'der',type:'spki'}));
 const runtime=path.join(root,'runtime'),installedRoot=path.join(root,'installed'),release=path.join(root,'release');
 fs.mkdirSync(runtime);fs.mkdirSync(release);
 const exe=path.join(runtime,'AiMagic Flow Test17.exe'),installer=path.join(release,'AiMagic-Flow-Setup-1.0.30-x64-Test17.exe'),map=installer+'.blockmap';
 // Synthetic file bytes are evidence only, not installer or platform-signature evidence.
 fs.writeFileSync(exe,'synthetic runtime');fs.writeFileSync(installer,'synthetic installer');fs.writeFileSync(map,'synthetic map');
 fs.cpSync(runtime,installedRoot,{recursive:true});fs.writeFileSync(path.join(installedRoot,'Uninstall AiMagic Flow Test17.exe'),'synthetic generated uninstaller');
 const intent=[1,'build-intent','owner-local-unsigned',epoch,now-1000,now+60000,'1'.repeat(40),'2'.repeat(40),...'abcdef'.split('').map(c=>c.repeat(64)),'com.aimagicflow.desktop.test17','AiMagic Flow Test17','AiMagic Flow Test17.exe','d8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17','AiMagicFlow-Test17','https://fixture.invalid','https://fixture.invalid','7'.repeat(64)];
 const promotion=[1,'promotion','owner-local-unsigned',epoch,now-500,now+50000,digest('build-intent',intent),inventoryDigest(readRuntimeInventory(runtime)),H(fs.readFileSync(installer)),fs.statSync(installer).size,H(fs.readFileSync(map)),null,H(fs.readFileSync(exe)),'unsigned-local-no-update'];
 const installed=[1,'installed','owner-local-unsigned',epoch,now-100,now+40000,digest('promotion',promotion),'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',installedRoot,intent[18],intent[14],inventoryDigest(readRuntimeInventory(installedRoot))];
 const policy={publicKey,anchorFingerprint,epochFloor:epoch,revoked:false,now:()=>now,expectedIntent:structuredClone(intent),approvedIntentDigest:digest('build-intent',intent),approvedPromotionDigest:digest('promotion',promotion),approvedInstalledDigest:digest('installed',installed),installInstanceId:installed[7],installPath:installedRoot,releaseRoot:release,stagedRuntimeRoot:runtime};
 const signing=(phase,payload)=>({phase,payload,clock:now,epoch,privateKey,expectedPayloadDigest:digest(phase,payload),expectedAnchorFingerprint:anchorFingerprint});
 const proofs={intent:signProof(signing('build-intent',intent)),promotion:signProof(signing('promotion',promotion)),installed:signProof(signing('installed',installed))};
 return {publicKey,privateKey,anchorFingerprint,policy,signing,intent,promotion,installed,proofs,runtime,installedRoot,release,installer,exe};
}

test('fixture signer emits exact canonical wire independently accepted by all existing release verifiers',t=>{
 const f=fixture(t);
 assert.ok(verifyBuildIntent(f.proofs.intent,f.policy));
 const p=verifyDetachedPromotion(f.proofs,f.policy,{releaseRoot:f.release,runtimeRoot:f.runtime});
 assert.equal(p?.activation,false);assert.equal(p?.windowsAuthenticode,'unsigned');
 const g=verifyInstalledRuntime(f.proofs,f.policy);
 assert.equal(g?.activation,false);assert.equal(g?.windowsAuthenticode,'unsigned');
 const independent=verifyProof({...f.signing('build-intent',f.intent),publicKey:f.publicKey,proof:f.proofs.intent});
 assert.equal(independent.activation,false);assert.equal(independent.authenticodeSigned,false);
 const sig=Buffer.from(f.proofs.intent[1],'base64url');
 assert.equal(crypto.verify(null,domainBytes('build-intent',f.intent),f.publicKey,sig),true);
});

test('fixture signer rejects malformed or unapproved payloads; independent verifier rejects wrong bytes and authority',t=>{
 const f=fixture(t),args=f.signing('build-intent',f.intent);
 for(const bad of [
  {expectedPayloadDigest:undefined},{expectedAnchorFingerprint:undefined},
  {expectedPayloadDigest:'0'.repeat(64)},{expectedAnchorFingerprint:'0'.repeat(64)},
  {phase:'installed'},{epoch:2},{clock:now+60000},
  {payload:{appId:f.intent[14]}},{payload:[...f.intent.slice(0,17),'12345678-1234-4234-8234-123456789abc',...f.intent.slice(18)]},
  {privateKey:crypto.generateKeyPairSync('ed25519').privateKey}
 ])assert.throws(()=>signProof({...args,...bad}));
 const altered=structuredClone(f.proofs);altered.installed[0][8]=path.join(f.runtime,'altered');
 assert.equal(verifyInstalledRuntime(altered,f.policy),null);
 assert.equal(verifyInstalledRuntime(f.proofs,{...f.policy,revoked:true}),null);
 assert.equal(verifyInstalledRuntime(f.proofs,{...f.policy,epochFloor:2}),null);
 fs.writeFileSync(f.installer,'tampered installer');
 assert.equal(verifyDetachedPromotion(f.proofs,f.policy,{releaseRoot:f.release,runtimeRoot:f.runtime}),null);
 fs.writeFileSync(path.join(f.installedRoot,'AiMagic Flow Test17.exe'),'tampered runtime');
 assert.equal(verifyInstalledRuntime(f.proofs,f.policy),null);
});

test('legacy object-envelope signer is not accepted by exact release wire verifier',t=>{
 const f=fixture(t);
 const oldDigest=H(Buffer.from(JSON.stringify(f.intent),'utf8'));
 const oldSig=crypto.sign(null,Buffer.from('aimagic/test17/local-owner/v1/build-intent\0'+epoch+'\0'+oldDigest),f.privateKey).toString('base64url');
 assert.equal(verifyBuildIntent({version:1,phase:'build-intent',epoch,payloadDigest:oldDigest,anchorFingerprint:f.anchorFingerprint,authenticodeSigned:false,signature:oldSig},f.policy),null);
});