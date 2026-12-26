'use strict';
const t=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {QA,QA_MARKER,validateNormalQaMarker,allowInstalledStartup,normalQaPackagingSmoke}=require('../release-startup');
const {checkConfig}=require('../scripts/test17-normal-qa-before-pack.cjs');
const pkg=require('../package.json'),qa=require('../electron-builder.normal-test17-qa.json'),protectedConfig=require('../electron-builder.test17.json');
const b={schema:1,version:'1.0.30',label:'Test17',commit:'a'.repeat(40),builtAt:'2026-12-26T12:00:00.000Z',dirty:false};
const packageIdentity={name:'aimagic-flow',version:'1.0.30',main:'main.js'};
const marker={...QA,commit:b.commit,builtAt:b.builtAt};
t('normal build config preserves standard Test16 identity and NSIS defaults; protected and production lanes exclude QA marker',()=>{
 a.doesNotThrow(()=>checkConfig(qa,'win32',1));
 a.equal(qa.appId,pkg.build.appId);a.equal(qa.productName,pkg.build.productName);
 a.deepEqual(qa.nsis,{...pkg.build.nsis,runAfterFinish:false});
 a.equal(qa.publish,null);a.equal(qa.win.signExecutable,false);
 a.equal(qa.files.includes('!'+QA_MARKER),false);
 a.ok(pkg.build.files.includes('!'+QA_MARKER));a.ok(protectedConfig.files.includes('!'+QA_MARKER));
 a.throws(()=>checkConfig(protectedConfig,'win32',1),/exact unsigned normal/);
 a.throws(()=>checkConfig(pkg.build,'win32',1),/exact unsigned normal/);
 for(const bad of [{...qa,publish:pkg.build.publish},{...qa,win:{...qa.win,signExecutable:true}},{...qa,nsis:{...qa.nsis,guid:protectedConfig.nsis.guid}},{...qa,appId:protectedConfig.appId}])a.throws(()=>checkConfig(bad,'win32',1));
});
t('only exact matching normal QA archive metadata is accepted; labels or other lanes cannot opt in',()=>{
 a.equal(validateNormalQaMarker(marker,b,packageIdentity)?.lane,'normal-local-qa');
 for(const m of [null,{...marker,lane:'owner-local-unsigned'},{...marker,exeName:'AiMagic Flow Test17.exe'},{...marker,appId:protectedConfig.appId},{...marker,commit:'b'.repeat(40)},{...marker,extra:true}])a.equal(validateNormalQaMarker(m,b,packageIdentity),null);
 a.equal(validateNormalQaMarker(marker,{...b,dirty:true},packageIdentity),null);
 a.equal(validateNormalQaMarker(marker,{...b,label:'Test16'},packageIdentity),null);
 a.equal(validateNormalQaMarker(marker,b,{...packageIdentity,main:'other.js'}),null);
 const original=process.env.AIMAGIC_BUILD_LABEL;process.env.AIMAGIC_BUILD_LABEL='Test17';
 try{
  const protectedApp={isPackaged:true,getVersion:()=>QA.version,getPath:()=>path.resolve('AiMagic Flow Test17.exe'),getAppPath:()=>path.resolve('resources','app.asar')};
  a.equal(allowInstalledStartup(protectedApp),false);
  a.equal(normalQaPackagingSmoke(protectedApp,['--test17-normal-qa-packaging-smoke']),false);
  a.equal(allowInstalledStartup({isPackaged:false}),true);
 }finally{if(original===undefined)delete process.env.AIMAGIC_BUILD_LABEL;else process.env.AIMAGIC_BUILD_LABEL=original;}
 const main=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
 a.ok(main.indexOf('normalQaPackagingSmoke(app)')<main.indexOf('requestSingleInstanceLock()'));
 a.ok(main.indexOf('normalQaPackagingSmoke(app)')<main.indexOf("app.getPath('userData')"));
});