'use strict';
// Non-activating source preparation. The default electron-builder hook,
// installed startup and updater remain unchanged and closed.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {canonical,digest}=require('../release-owner-preview-wire');
const {verifyBuildIntent}=require('../release-owner-preview');
const {sourceEvidence}=require('./release-source-evidence.cjs');
function exactDirectory(root){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root||fs.realpathSync.native(root)!==root)throw Error('Unsafe source root');
 const s=fs.lstatSync(root);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe source root');return root;
}
function gitClean(root){
 const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore']}).trim();
 const sha=git(['rev-parse','--verify','HEAD']);if(!/^[a-f0-9]{40}$/.test(sha)||git(['status','--porcelain','--untracked-files=normal']))throw Error('Source is not exact and clean');return sha;
}
function lockDigest(root){
 const file=path.join(root,'package-lock.json'),st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync.native(file)!==file||st.size<=0||st.size>64*1024*1024)throw Error('Unsafe backend lock');
 return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function measurePairedSource(desktopRoot,backendRoot){
 const d=exactDirectory(desktopRoot),b=exactDirectory(backendRoot);if(d===b)throw Error('Separate source repositories required');
 const desktopCommit=gitClean(d),backendCommit=gitClean(b),e=sourceEvidence(d),backendLock=lockDigest(b);
 if(gitClean(d)!==desktopCommit||gitClean(b)!==backendCommit)throw Error('Source changed during observation');
 return Object.freeze({version:e.version,desktopCommit,backendCommit,desktopLockSha256:e.desktopLockSha256,backendLockSha256:backendLock,engineBundleSha256:e.engineBundleSha256,engineProvenanceSha256:e.engineProvenanceSha256,rendererSha256:e.rendererBundleSha256,mermaidSha256:e.mermaidBundleSha256,engineSourceCount:e.engineSourceCount});
}
function prepareOwnerPreviewSource({desktopRoot,backendRoot,signedIntent,policy}={}){
 try{
  const wire=canonical(signedIntent),proof=verifyBuildIntent(wire,policy);if(!proof)return null;
  const i=wire[0],e=measurePairedSource(desktopRoot,backendRoot);
  const actual=[e.desktopCommit,e.backendCommit,e.desktopLockSha256,e.backendLockSha256,e.engineBundleSha256,e.engineProvenanceSha256,e.rendererSha256,e.mermaidSha256];
  if(e.version!=='1.0.30'||JSON.stringify(actual)!==JSON.stringify(i.slice(6,14))||proof.intentDigest!==digest('build-intent',i))return null;
  return Object.freeze({kind:'owner-local-source-plan',activation:false,mayBuild:false,mayInstall:false,mayStart:false,
   version:e.version,buildLabel:'Test17',intentDigest:proof.intentDigest,source:e,
   identity:Object.freeze({appId:i[14],productName:i[15],exeName:i[16],nsisGuid:i[17],profileNamespace:i[18],backendOrigin:i[19],issuer:i[20],backendReleaseIdentityDigest:i[21]}),
   // This is planning data only, deliberately not a builder config or an
   // unsigned package bypass. Exact protected paths/ACL, outer promotion and
   // installed grant need a separately enrolled independent owner authority.
   installerPolicy:Object.freeze({distinctIdentity:true,protectedRuntimeRequired:true,allowPathOverride:false,automaticLaunch:false,deleteProfileOnUninstall:false}),
   runtimePolicy:Object.freeze({newPrivateProfile:true,allowStoredIssuerOverride:false,allowEnvironmentCredentialOverride:false,allowOriginFallback:false,allowRedirect:false,updater:false,nativeBrowserRegistration:false,globalHotkeys:false,autostart:false,desktopControl:false})});
 }catch{return null;}
}
module.exports={measurePairedSource,prepareOwnerPreviewSource};
