'use strict';
const fs=require('node:fs'),path=require('node:path');
const {FILE,validateBuildIdentity}=require('./build-identity');
const QA_MARKER='flow-test17-normal-qa.json';
const QA18_MARKER='flow-test18-normal-qa.json';
const QA19_MARKER='flow-test19-normal-qa.json';
const QA20_MARKER='flow-test20-normal-qa.json';
const QA21_MARKER='flow-test21-normal-qa.json';
const QA=Object.freeze({schema:1,lane:'normal-local-qa',appId:'com.aimagicflow.desktop',productName:'AiMagic Flow',exeName:'AiMagic Flow.exe',version:'1.0.30',label:'Test17'});
const QA18=Object.freeze({...QA,label:'Test18'});
const QA19=Object.freeze({...QA,label:'Test19'});
const QA20=Object.freeze({...QA,label:'Test20'});
const QA21=Object.freeze({...QA,label:'Test21'});
// This intentionally authorizes only the separately requested normal, unsigned
// local Test17 through Test21 QA builds. None is a production publisher or owner-preview
// signing policy. Protected Test17 uses a distinct executable and no marker.
function validateNormalQaMarker(marker,rawBuild,rawPackage){
 const expected=marker?.label==='Test21'?QA21:marker?.label==='Test20'?QA20:marker?.label==='Test19'?QA19:marker?.label==='Test18'?QA18:QA;
 try{
  if(!marker||Object.getPrototypeOf(marker)!==Object.prototype||Reflect.ownKeys(marker).length!==Object.keys(expected).length+2)return null;
  for(const [k,v] of Object.entries(expected))if(marker[k]!==v)return null;
  const b=validateBuildIdentity(rawBuild,expected.version);
  if(!b||b.dirty!==false||b.label!==expected.label||!b.commit||marker.commit!==b.commit||marker.builtAt!==b.builtAt||rawPackage?.name!=='aimagic-flow'||rawPackage.version!==QA.version||rawPackage.main!=='main.js')return null;
  return Object.freeze({lane:expected.lane,label:expected.label,commit:b.commit,builtAt:b.builtAt});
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
  const b=read(FILE),pkg=read('package.json');
  const markerName=b.label==='Test21'?QA21_MARKER:b.label==='Test20'?QA20_MARKER:b.label==='Test19'?QA19_MARKER:b.label==='Test18'?QA18_MARKER:b.label==='Test17'?QA_MARKER:null;
  if(!markerName)return null;
  return validateNormalQaMarker(read(markerName),b,pkg);
 }catch{return null;}
}
function allowInstalledStartup(app){return app.isPackaged===false||normalQaStartupIdentity(app)!==null;}
function normalQaPackagingSmoke(app,args=process.argv){const q=normalQaStartupIdentity(app);return !!q&&Array.isArray(args)&&args.includes('--'+q.label.toLowerCase()+'-normal-qa-packaging-smoke');}
module.exports={allowInstalledStartup,normalQaPackagingSmoke,normalQaStartupIdentity,validateNormalQaMarker,QA,QA_MARKER,QA18,QA18_MARKER,QA19,QA19_MARKER,QA20,QA20_MARKER,QA21,QA21_MARKER};