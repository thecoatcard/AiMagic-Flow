'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {domainBytes,digest}=require('../release-owner-preview-wire'),{readRuntimeInventory,inventoryDigest}=require('../release-owner-preview-inventory');
const {verifyBuildIntent,verifyDetachedPromotion,verifyInstalledRuntime}=require('../release-owner-preview');
const now=1798185600000;
// Deterministic known synthetic key, no actual trust enrollment or signer.
const privateKey=crypto.createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.alloc(32,7)]),type:'pkcs8',format:'der'}),publicKey=crypto.createPublicKey(privateKey);
const H=b=>crypto.createHash('sha256').update(b).digest('hex'),fingerprint=H(publicKey.export({format:'der',type:'spki'}));
const sign=(kind,value)=>[value,crypto.sign(null,domainBytes(kind,value),privateKey).toString('base64url')];
function fixture(t){
 const parent=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(parent,'flow-test17-owner-proof-'));t.after(()=>{a.equal(path.dirname(fs.realpathSync.native(root)),parent);a.match(path.basename(root),/^flow-test17-owner-proof-[A-Za-z0-9]+$/);fs.rmSync(root,{recursive:true,force:true});});
 const runtime=path.join(root,'staged'),installedRoot=path.join(root,'installed'),release=path.join(root,'detached');fs.mkdirSync(runtime);fs.mkdirSync(release);fs.mkdirSync(path.join(runtime,'resources'));fs.writeFileSync(path.join(runtime,'AiMagic Flow Test17.exe'),'synthetic executable');fs.writeFileSync(path.join(runtime,'resources','app.asar'),'synthetic archive');fs.cpSync(runtime,installedRoot,{recursive:true});fs.writeFileSync(path.join(installedRoot,'Uninstall AiMagic Flow Test17.exe'),'synthetic generated uninstaller');
 const installer=path.join(release,'AiMagic-Flow-Setup-1.0.30-x64-Test17.exe'),blockmap=installer+'.blockmap';fs.writeFileSync(installer,'synthetic installer');fs.writeFileSync(blockmap,'synthetic map');
 const intent=[1,'build-intent','owner-local-unsigned',12,now-1000,now+60000,'1'.repeat(40),'2'.repeat(40),...'abcdef'.split('').map(c=>c.repeat(64)),'com.aimagicflow.desktop.test17','AiMagic Flow Test17','AiMagic Flow Test17.exe','d8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17','AiMagicFlow-Test17','https://fixture.invalid','https://fixture.invalid','7'.repeat(64)];
 const promotion=[1,'promotion','owner-local-unsigned',12,now-500,now+50000,digest('build-intent',intent),inventoryDigest(readRuntimeInventory(runtime)),H(fs.readFileSync(installer)),fs.statSync(installer).size,H(fs.readFileSync(blockmap)),null,H(fs.readFileSync(path.join(runtime,intent[16]))),'unsigned-local-no-update'];
 const installed=[1,'installed','owner-local-unsigned',12,now-100,now+40000,digest('promotion',promotion),'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',installedRoot,intent[18],intent[14],inventoryDigest(readRuntimeInventory(installedRoot))];
 const trusted={publicKey,anchorFingerprint:fingerprint,epochFloor:12,revoked:false,now:()=>now,expectedIntent:structuredClone(intent),approvedIntentDigest:digest('build-intent',intent),approvedPromotionDigest:digest('promotion',promotion),approvedInstalledDigest:digest('installed',installed),installInstanceId:installed[7],installPath:installedRoot,releaseRoot:release,stagedRuntimeRoot:runtime};
 const proofs={intent:sign('build-intent',intent),promotion:sign('promotion',promotion),installed:sign('installed',installed)};
 return {root,runtime,installedRoot,release,installer,blockmap,intent,promotion,installed,proofs,trusted};
}
test('exact synthetic signatures, independent current anchor/epoch and all actual detached bytes produce only local evidence proof',t=>{
 const f=fixture(t);a.ok(verifyBuildIntent(f.proofs.intent,f.trusted));a.ok(verifyDetachedPromotion(f.proofs,f.trusted,{releaseRoot:f.release,runtimeRoot:f.runtime}));const r=verifyInstalledRuntime(f.proofs,f.trusted);a.equal(r.kind,'owner-local-preview-evidence');a.equal(r.windowsAuthenticode,'unsigned');a.equal(r.activation,false);a.equal(r.epoch,12);
});
test('tampered, wrong owner epoch, revoked, mismatched realm, stale, absent and self-asserted authority deny',t=>{
 const f=fixture(t),verify=(p=f.proofs,q=f.trusted)=>verifyInstalledRuntime(p,q);
 for(const q of [null,{...f.trusted,epochFloor:13},{...f.trusted,revoked:true},{...f.trusted,now:()=>now+60000},{...f.trusted,anchorFingerprint:'a'.repeat(64)},{...f.trusted,approvedInstalledDigest:'b'.repeat(64)},{...f.trusted,installInstanceId:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'},{...f.trusted,installPath:path.join(f.root,'wrong')},{...f.trusted,expectedIntent:f.intent.map((x,i)=>i===19?'https://other.invalid':x)},{publicKey,anchorFingerprint:fingerprint,epochFloor:12,revoked:false,now:()=>now}])a.equal(verify(f.proofs,q),null);
 const changed=structuredClone(f.proofs);changed.installed[0][8]=path.join(f.root,'wrong');a.equal(verify(changed),null);
 const p=structuredClone(f.promotion);p[13]='verified';a.equal(verify({...f.proofs,promotion:sign('promotion',p)}),null);
 const alias=structuredClone(f.intent);alias[17]='12345678-1234-4234-8234-123456789abc';a.equal(verifyBuildIntent(sign('build-intent',alias),{...f.trusted,expectedIntent:alias,approvedIntentDigest:digest('build-intent',alias)}),null,'A valid signed alternate installer GUID cannot alias the enrolled Test17 install identity');
 for(const i of [14,15,16,18,19,20]){const bad=structuredClone(f.intent);bad[i]='https://other.invalid';a.equal(verifyBuildIntent(sign('build-intent',bad),{...f.trusted,expectedIntent:bad,approvedIntentDigest:digest('build-intent',bad)}),null);}
});
test('actual changed artifact byte or runtime extra/modified file never verifies',t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.release,'latest.yml'),'unexpected update feed');a.equal(verifyDetachedPromotion(f.proofs,f.trusted,{releaseRoot:f.release,runtimeRoot:f.runtime}),null);fs.unlinkSync(path.join(f.release,'latest.yml'));fs.writeFileSync(f.installer,'wrong bytes');a.equal(verifyDetachedPromotion(f.proofs,f.trusted,{releaseRoot:f.release,runtimeRoot:f.runtime}),null);
 const uninstaller=path.join(f.installedRoot,'Uninstall AiMagic Flow Test17.exe');fs.writeFileSync(uninstaller,'tampered uninstaller');a.equal(verifyInstalledRuntime(f.proofs,f.trusted),null);fs.writeFileSync(uninstaller,'synthetic generated uninstaller');a.ok(verifyInstalledRuntime(f.proofs,f.trusted));fs.writeFileSync(path.join(f.installedRoot,'unknown.bin'),'extra');a.equal(verifyInstalledRuntime(f.proofs,f.trusted),null);fs.unlinkSync(path.join(f.installedRoot,'unknown.bin'));fs.writeFileSync(path.join(f.installedRoot,'resources','app.asar'),'tamper');a.equal(verifyInstalledRuntime(f.proofs,f.trusted),null);
});
