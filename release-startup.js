'use strict';
const fs=require('node:fs'),path=require('node:path');
const {FILE,validateBuildIdentity}=require('./build-identity');
const QA_MARKER='flow-test17-normal-qa.json';
const QA=Object.freeze({schema:1,lane:'normal-local-qa',appId:'com.aimagicflow.desktop',productName:'AiMagic Flow',exeName:'AiMagic Flow.exe',version:'1.0.30',label:'Test17'});
// This intentionally authorizes only the separately requested normal, unsigned
// local Test17 QA build. It is NOT a production publisher or owner-preview
// signing policy. Protected Test17 uses a distinct executable and no marker.
function validateNormalQaMarker(marker,rawBuild,rawPackage){
 try{
  if(!marker||Object.getPrototypeOf(marker)!==Object.prototype||Reflect.ownKeys(marker).length!==Object.keys(QA).length+2)return null;
  for(const [k,v] of Object.entries(QA))if(marker[k]!==v)return null;
  const b=validateBuildIdentity(rawBuild,QA.version);
  if(!b||b.dirty!==false||b.label!==QA.label||!b.commit||marker.commit!==b.commit||marker.builtAt!==b.builtAt||rawPackage?.name!=='aimagic-flow'||rawPackage.version!==QA.version||rawPackage.main!=='main.js')return null;
  return Object.freeze({lane:QA.lane,commit:b.commit,builtAt:b.builtAt});
 }catch{return null;}
}
function normalQaStartupIdentity(app){
 try{
  if(app.isPackaged!==true||process.platform!=='win32'||app.getVersion()!==QA.version)return null;
  const exe=app.getPath('exe'),root=app.getAppPath();
  if(!path.isAbsolute(exe)||!path.isAbsolute(root)||path.basename(exe)!==QA.exeName||path.normalize(root)!==path.join(path.dirname(exe),'resources','app.asar'))return null;
  // Only read fixed paths inside the actual application archive. No options,
  // ambient environment, user data, registry, proof keys or override file.
  const read=name=>{
   const p=path.join(root,name),stat=fs.statSync(p);
   if(!stat.isFile()||stat.size<1||stat.size>128*1024)throw Error('Invalid QA metadata');
   return JSON.parse(fs.readFileSync(p,'utf8'));
  };
  return validateNormalQaMarker(read(QA_MARKER),read(FILE),read('package.json'));
 }catch{return null;}
}
function allowInstalledStartup(app){return app.isPackaged===false||normalQaStartupIdentity(app)!==null;}
function normalQaPackagingSmoke(app,args=process.argv){return normalQaStartupIdentity(app)!==null&&Array.isArray(args)&&args.includes('--test17-normal-qa-packaging-smoke');}
module.exports={allowInstalledStartup,normalQaPackagingSmoke,normalQaStartupIdentity,validateNormalQaMarker,QA,QA_MARKER};