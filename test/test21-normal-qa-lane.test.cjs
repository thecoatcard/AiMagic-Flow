'use strict';
const t=require('node:test'),a=require('node:assert/strict');
const {QA,QA21,QA21_MARKER,validateNormalQaMarker}=require('../release-startup');
const {checkConfig}=require('../scripts/test21-normal-qa-before-pack.cjs');
const pkg=require('../package.json'),qa=require('../electron-builder.normal-test21-qa.json'),older=require('../electron-builder.normal-test17-qa.json'),older18=require('../electron-builder.normal-test18-qa.json'),older19=require('../electron-builder.normal-test19-qa.json'),older20=require('../electron-builder.normal-test20-qa.json'),protectedConfig=require('../electron-builder.test17.json');
t('Test21 has a unique local unsigned QA builder while preserving standard install identity and older protected exclusions',()=>{
 a.doesNotThrow(()=>checkConfig(qa,'win32',1));
 a.equal(qa.appId,pkg.build.appId);a.equal(qa.productName,pkg.build.productName);a.deepEqual(qa.nsis,{...pkg.build.nsis,runAfterFinish:false});
 a.equal(qa.publish,null);a.equal(qa.win.signExecutable,false);
 a.ok(qa.files.includes('!flow-test17-normal-qa.json'));
 a.ok(qa.files.includes('!flow-test18-normal-qa.json'));
 a.ok(qa.files.includes('!flow-test19-normal-qa.json'));
 a.ok(qa.files.includes('!flow-test20-normal-qa.json'));
 for(const config of [older,older18,older19,older20,pkg.build,protectedConfig]){a.ok(config.files.includes('!'+QA21_MARKER));a.throws(()=>checkConfig(config,'win32',1));}
});
t('Test21 archive metadata cannot be substituted for Test17, protected executable or a dirty build',()=>{
 const b={schema:1,version:'1.0.30',label:'Test21',commit:'b'.repeat(40),builtAt:'2026-12-26T12:00:00.000Z',dirty:false};
 const packageIdentity={name:'aimagic-flow',version:'1.0.30',main:'main.js'},marker={...QA21,commit:b.commit,builtAt:b.builtAt};
 a.equal(validateNormalQaMarker(marker,b,packageIdentity)?.label,'Test21');
 a.equal(validateNormalQaMarker({...marker,label:QA.label},b,packageIdentity),null);
 a.equal(validateNormalQaMarker(marker,{...b,label:QA.label},packageIdentity),null);
 a.equal(validateNormalQaMarker({...marker,exeName:'AiMagic Flow Test17.exe'},b,packageIdentity),null);
 a.equal(validateNormalQaMarker(marker,{...b,dirty:true},packageIdentity),null);
});
