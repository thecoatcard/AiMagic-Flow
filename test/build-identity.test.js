'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {test}=require('node:test');
const {FILE,validateBuildIdentity,loadBuildIdentity}=require('../build-identity');
const {makeBuildIdentity}=require('../scripts/write-build-identity.cjs');
const sha='a'.repeat(40),version='1.0.30',builtAt='2026-12-23T12:30:00.123Z';
const basic={schema:1,version,label:'Test6',commit:sha,builtAt,dirty:false};
test('production fallback is not a fake test release; candidate identity is exact and validated',()=>{
 const directory=path.resolve(__dirname,'..'),git=()=>({commit:sha,dirty:false}),now=()=>new Date(builtAt);
 for(const label of ['Test5','Test6'])assert.deepEqual(makeBuildIdentity({directory,env:{AIMAGIC_BUILD_LABEL:label,SECRET:'ignore'},now,git}),{...basic,label});
 assert.deepEqual(makeBuildIdentity({directory,env:{},now,git}),{...basic,label:null});
 assert.throws(()=>makeBuildIdentity({directory,env:{AIMAGIC_BUILD_LABEL:'../../secret'},now,git}),/Test number/);
 assert.throws(()=>makeBuildIdentity({directory,env:{AIMAGIC_BUILD_LABEL:'Test6'},now,git:()=>({commit:null,dirty:true})}),/verify candidate/);
 const unknown=makeBuildIdentity({directory,env:{},now,git:()=>({commit:null,dirty:true})});assert.equal(unknown.commit,null);assert.equal(unknown.dirty,true);
 for(const bad of [{...basic,version:'1.0.29'},{...basic,commit:'not hash'},{...basic,label:'<test>'},{...basic,builtAt:'not date'},{...basic,dirty:'false'}])assert.equal(validateBuildIdentity(bad,version),null);
 assert.deepEqual(validateBuildIdentity({...basic,absolutePath:'not exported',secret:'not exported'},version),basic);
});
test('runtime uses only packaged identity and never reads stale development metadata',()=>{
 const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'flow-build-meta-'));
 try{
  const app={isPackaged:true,getAppPath:()=>dir,getVersion:()=>version};assert.equal(loadBuildIdentity(app),null);
  fs.writeFileSync(path.join(dir,FILE),JSON.stringify(basic));assert.deepEqual(loadBuildIdentity(app),basic);assert.equal(loadBuildIdentity({...app,isPackaged:false}),null);assert.equal(loadBuildIdentity({...app,getVersion:()=> '1.0.31'}),null);
 }finally{if(path.dirname(fs.realpathSync(dir))===root&&path.basename(dir).startsWith('flow-build-meta-'))fs.rmSync(dir,{recursive:true,force:true});}
});
