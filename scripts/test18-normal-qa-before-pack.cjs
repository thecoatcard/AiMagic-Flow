'use strict';
// Separate user-requested normal local QA lane, not protected owner preview or
// a public production release. Exact standard app/profile identity is retained.
const fs=require('node:fs'),path=require('node:path');
const {FILE}=require('../build-identity');
const {QA18:QA,QA18_MARKER:QA_MARKER}=require('../release-startup');
const {makeBuildIdentity,assertCleanBuildIdentity}=require('./write-build-identity.cjs');
const {sourceEvidence}=require('./release-source-evidence.cjs');
const artifact='AiMagic-Flow-Setup-${version}-${arch}-Test18.${ext}';
function checkConfig(config,platform,arch){
 if(platform!=='win32'||arch!==1||!config||config.appId!==QA.appId||config.productName!==QA.productName||config.artifactName!==artifact||config.publish!==null||config.win?.signExecutable!==false||config.win?.artifactName!==artifact||config.directories?.output!=='dist/normal-qa-test18'||config.nsis?.guid!=null||config.nsis?.runAfterFinish!==false||config.beforePack!=='./scripts/test18-normal-qa-before-pack.cjs')throw Error('Only exact unsigned normal Test18 QA configuration is allowed');
}
async function beforePack(context){
 const directory=context?.packager?.info?.appDir;
 if(!directory)throw Error('Missing application directory');
 const effective=context.packager.config;
 checkConfig(effective,context.electronPlatformName,context.arch);
 const metadata=assertCleanBuildIdentity(makeBuildIdentity({directory,env:{AIMAGIC_BUILD_LABEL:QA.label}}));
 if(metadata.version!==QA.version||metadata.label!==QA.label)throw Error('Unexpected normal QA identity');
 sourceEvidence(directory);
 fs.writeFileSync(path.join(directory,FILE),JSON.stringify(metadata)+'\n','utf8');
 fs.writeFileSync(path.join(directory,QA_MARKER),JSON.stringify({...QA,commit:metadata.commit,builtAt:metadata.builtAt})+'\n','utf8');
 console.log('Normal local Test18 QA build '+metadata.commit+' (unsigned, no publication)');
}
module.exports=beforePack;
module.exports.checkConfig=checkConfig;