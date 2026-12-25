'use strict';
// Explicit local QA, outside full glob because paired B source is a separate worktree.
const t=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {measurePairedSource,prepareOwnerPreviewSource}=require('../scripts/release-owner-preview-preflight.cjs'),{domainBytes,digest}=require('../release-owner-preview-wire');
t('actual clean paired source intent binds existing exact bundle/lock and yields inert Test17 plan',()=>{
 const desktopRoot=fs.realpathSync.native(path.join(__dirname,'..')),backendRoot=fs.realpathSync.native(path.join(__dirname,'../../QA16B-g4b-task-discovery'));
 const e=measurePairedSource(desktopRoot,backendRoot);a.equal(e.backendCommit,'3ac2c1df6a80c38dba46fe27d835e284f72d69bc');a.equal(e.engineSourceCount,51);a.equal(e.engineBundleSha256,'b20216422ca1e12600b456bd036057c2a9c9b05ff5526047dea2fd3e4ddb0f21');
 const now=1798185600000,privateKey=crypto.createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.alloc(32,7)]),type:'pkcs8',format:'der'}),publicKey=crypto.createPublicKey(privateKey);
 const anchorFingerprint=crypto.createHash('sha256').update(publicKey.export({format:'der',type:'spki'})).digest('hex');
 const i=[1,'build-intent','owner-local-unsigned',12,now-1000,now+60000,e.desktopCommit,e.backendCommit,e.desktopLockSha256,e.backendLockSha256,e.engineBundleSha256,e.engineProvenanceSha256,e.rendererSha256,e.mermaidSha256,'com.aimagicflow.desktop.test17','AiMagic Flow Test17','AiMagic Flow Test17.exe','d8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17','AiMagicFlow-Test17','https://fixture.invalid','https://fixture.invalid','7'.repeat(64)];
 const sign=x=>[x,crypto.sign(null,domainBytes('build-intent',x),privateKey).toString('base64url')],policy=x=>({publicKey,anchorFingerprint,epochFloor:12,revoked:false,now:()=>now,expectedIntent:x,approvedIntentDigest:digest('build-intent',x)});
 const result=prepareOwnerPreviewSource({desktopRoot,backendRoot,signedIntent:sign(i),policy:policy(i)});a.ok(result);a.equal(result.activation,false);a.equal(result.mayBuild,false);a.equal(result.mayInstall,false);a.equal(result.mayStart,false);a.equal(result.identity.appId,'com.aimagicflow.desktop.test17');a.equal(result.identity.backendOrigin,'https://fixture.invalid');a.equal(result.runtimePolicy.updater,false);a.equal(result.runtimePolicy.allowEnvironmentCredentialOverride,false);
 for(const index of [6,7,8,9,10,11,12,13]){const wrong=structuredClone(i);wrong[index]='9'.repeat(i[index].length);a.equal(prepareOwnerPreviewSource({desktopRoot,backendRoot,signedIntent:sign(wrong),policy:policy(wrong)}),null);}
 a.equal(prepareOwnerPreviewSource({desktopRoot,backendRoot,signedIntent:sign(i),policy:null}),null);
});
