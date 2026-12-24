'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session');
const {createOwnerStore,createLegacyQuarantine}=require('../flow-owner-store');
const state=(accountId,installationId='fixture-install')=>({issuer:'https://example.test/api',accountId,installationId});
const codec=()=>{let available=true;const key=crypto.randomBytes(32);return {
 isEncryptionAvailable:()=>available,disable:()=>{available=false;},
 encryptString:text=>{const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,cipher.update(text),cipher.final(),cipher.getAuthTag()]);},
 decryptString:data=>{const d=crypto.createDecipheriv('aes-256-gcm',key,data.subarray(0,12));d.setAuthTag(data.subarray(data.length-16));return Buffer.concat([d.update(data.subarray(12,-16)),d.final()]).toString();},
};};
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'owner-store-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));let identity=null;
 const sessions=createOwnerSession({identity:()=>identity});const storage=createOwnerStore({root:path.join(root,'protected'),session:sessions,crypto:codec()});
 return {root,sessions,storage,login:(id,installation)=>{identity=state(id,installation);return sessions.sync();},logout:()=>{identity=null;sessions.revoke();}};}
test('immutable owner A-B-A and retired same-account epoch cannot read/write; restart restores only own values',t=>{
 const f=fixture(t),a=f.login('immutable-A'),record=(lease)=>f.storage.bind(lease,'memory',v=>Array.isArray(v));
 record(a).put(['private-A']);const b=f.login('immutable-B');assert.equal(record(b).get(),null);record(b).put(['private-B']);
 assert.throws(()=>record(a).get(),/session/i);assert.throws(()=>record(a).put(['late']),/session/i);
 const a2=f.login('immutable-A','fresh-install');assert.notEqual(a.epoch,a2.epoch);assert.deepEqual(record(a2).get(),['private-A']);assert.throws(()=>record(a).put(['late']),/session/i);
 assert.equal(f.sessions.sync(),a2,'same identity refresh does not rotate epoch');
 f.logout();assert.throws(()=>record(a2).get(),/session/i);assert.equal(f.sessions.capture(),null);
});
test('missing account id, changed underlying identity and wrong authority fail closed',t=>{
 const f=fixture(t);assert.equal(f.login(''),null);assert.equal(f.sessions.capture(),null);
 const a=f.login('immutable-A');f.storage.bind(a,'memory',Array.isArray).put(['a']);f.login('immutable-B');assert.throws(()=>f.storage.bind(a,'memory',Array.isArray).get(),/session/i);
});
test('corrupt protected record and unavailable encryption never look absent or overwrite',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'owner-store-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s=createOwnerSession({identity:()=>state('A')}),lease=s.sync(),c=codec(),store=createOwnerStore({root,session:s,crypto:c}),record=store.bind(lease,'history',Array.isArray);
 record.put(['secret']);const dir=fs.readdirSync(root)[0],file=path.join(root,dir,fs.readdirSync(path.join(root,dir))[0]);assert.ok(!fs.readFileSync(file).includes(Buffer.from('secret')));
 fs.writeFileSync(file,'corrupt');assert.throws(()=>record.get(),/storage/i);assert.throws(()=>record.put(['new']),/storage/i);assert.equal(fs.readFileSync(file,'utf8'),'corrupt');
 c.disable();assert.throws(()=>record.get(),/storage/i);
});
test('unknown legacy files are ignored by account store; quarantine verified before cleanup, no account assignment',t=>{
 const f=fixture(t);const file=path.join(f.root,'history.json');fs.writeFileSync(file,'["legacy unknown"]');
 const a=f.login('A');assert.equal(f.storage.bind(a,'history',Array.isArray).get(),null);
 const archive=createLegacyQuarantine({root:f.root,crypto:codec()});assert.deepEqual(archive.status().pending,['history.json']);
 assert.throws(()=>archive.capture('history.json',false),/approval/i);assert.ok(fs.existsSync(file));
 const receipt=archive.capture('history.json',true);assert.equal(receipt.state,'quarantined');assert.ok(!fs.existsSync(file));assert.equal(archive.status().quarantined.length,1);
 assert.equal(f.storage.bind(a,'history',Array.isArray).get(),null);assert.throws(()=>archive.export(receipt.id,false),/approval/i);
 assert.equal(archive.export(receipt.id,true).toString(),'["legacy unknown"]');assert.throws(()=>archive.remove(receipt.id,false),/approval/i);assert.equal(archive.remove(receipt.id,true),true);
});

test('real hidden Electron uses OS safeStorage and restores only the correct owner after process restart',{skip:process.platform!=='win32'?'Windows DPAPI contract':false},t=>{
 const {spawnSync}=require('node:child_process'),electron=require('electron');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'owner-dpapi-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'electron-profile'));
 for(const mode of ['write','restart']){
   const run=spawnSync(electron,[path.join(__dirname,'support','p0-owner-electron.cjs'),root],{encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,FLOW_OWNER_FIXTURE_MODE:mode}});
   assert.equal(run.status,0,`${run.error??''} ${run.stderr}`);assert.match(run.stdout,/actual-safeStorage-owner-fixture:pass/);
 }
});

test('authenticated identity endpoint preserves exact verified installation, product, stable id and rejects missing proof',async()=>{
 const {fetchFlowIdentity}=require('../gateway-client'),args={gatewayUrl:'https://fixture.example',accessToken:'fixture-token',installationId:'fixture-install'};
 const valid={installation_id:'fixture-install',product:'flow',user:{email:'same@example.invalid',accountId:'stable-record-123'}};
 for(const [payload,ok] of [[valid,true],[{...valid,user:{email:'same@example.invalid'}},false],[{...valid,installation_id:'different'},false],[{...valid,product:'dictation'},false],[{...valid,user:{accountId:'email@example.invalid'}},false]]){
   const call=fetchFlowIdentity({...args,fetchImpl:async(url,init)=>{
     assert.equal(url,'https://fixture.example/auth/v2/identity');assert.equal(init.method,'GET');assert.equal(init.body,undefined);assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-token');
     return Response.json(payload);
   }});
   if(ok)assert.deepEqual(await call,{accountId:'stable-record-123',installationId:'fixture-install'});else await assert.rejects(call,/identity/i);
 }
});

test('staged local export cannot publish after signout or account switch, and preserves previous target',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'owner-export-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let identity=state('A'),entered,release;const owner=createOwnerSession({identity:()=>identity}),a=owner.sync();
 const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const storage=createOwnerStore({root:path.join(root,'owner-data'),session:owner,crypto:codec(),beforeExportPublish:()=>{entered();return gate;}});
 const target=path.join(root,'export.json');fs.writeFileSync(target,'existing-user-file');
 const exporting=storage.exportOwned(a,target,Buffer.from('private-A export'));const rejection=assert.rejects(exporting,/session/i);
 await started;identity=state('B');owner.revoke();assert.equal(owner.sync(),null);
 assert.equal(fs.readFileSync(target,'utf8'),'existing-user-file');release();await rejection;await owner.drain();
 assert.equal(owner.sync().accountId,'B');assert.equal(fs.readFileSync(target,'utf8'),'existing-user-file');
 assert.ok(fs.readdirSync(root).every(name=>!name.startsWith('.flow-export-')));
 identity=state('A');const a2=owner.sync();assert.notEqual(a2.epoch,a.epoch);
 await assert.rejects(storage.exportOwned(a,target,Buffer.from('stale')),/session/i);
 await storage.exportOwned(a2,target,Buffer.from('user-approved A2 export'));
 assert.equal(fs.readFileSync(target,'utf8'),'user-approved A2 export');
});

test('login and refresh preserve only a server-bound Flow immutable identity, not legacy or mismatched responses',async()=>{
 const {verifyFlowOtpAndLogin,refreshFlowSession}=require('../gateway-client');
 const base={gatewayUrl:'https://fixture.example',email:'synthetic@example.invalid',otp:'000000',platform:'win32',version:'1.0.30'};
 const tokenFixture={installation_id:'fixture-install',product:'flow',access_token:'fixture-access',refresh_token:'fixture-refresh',user:{email:base.email,accountId:'authoritative-id'}};
 for(const [payload,expected] of [[tokenFixture,'authoritative-id'],[{...tokenFixture,product:'dictation'},undefined],[{...tokenFixture,user:{email:base.email}},undefined],[{...tokenFixture,user:{email:base.email,accountId:'bad@email.invalid'}},undefined]]){
   const login=await verifyFlowOtpAndLogin({...base,fetchImpl:async url=>Response.json(url.endsWith('/auth/verify')?{token:'legacy-slot',user:{email:base.email,accountId:'legacy-must-not-bind'}}:payload)});
   assert.equal(login.user.accountId,expected);
 }
 for(const [payload,expected] of [[tokenFixture,'authoritative-id'],[{...tokenFixture,product:undefined},undefined],[{...tokenFixture,installation_id:'other-install'},undefined],[{...tokenFixture,installation_id:undefined},undefined]]){
   const refresh=await refreshFlowSession({gatewayUrl:base.gatewayUrl,installationId:'fixture-install',refreshToken:'old-token',fetchImpl:async()=>Response.json(payload)});
   assert.equal(refresh.user.accountId,expected);
 }
});
test('encrypted interrupted-export journal cleans only same-owner exact inode, not target or replacement',t=>{
 const f=fixture(t),a=f.login('A'),target=path.join(f.root,'chosen.json');
 fs.writeFileSync(target,'unrelated target');
 const entry=name=>{const tmp=path.join(f.root,'.flow-export-'+crypto.randomUUID()+'.tmp');fs.writeFileSync(tmp,name);const st=fs.lstatSync(tmp,{bigint:true});return {tmp,target,dev:String(st.dev),ino:String(st.ino)};};
 const exact=entry('private temporary'),foreign=entry('different temporary');foreign.ino=String(BigInt(foreign.ino)+1n);
 f.storage.bind(a,'export-journal').put([exact,foreign]);
 const b=f.login('B');f.storage.cleanupInterruptedExports(b);assert.ok(fs.existsSync(exact.tmp));
 const a2=f.login('A');assert.throws(()=>f.storage.cleanupInterruptedExports(a2),/storage/i);
 assert.ok(!fs.existsSync(exact.tmp));assert.equal(fs.readFileSync(foreign.tmp,'utf8'),'different temporary');assert.equal(fs.readFileSync(target,'utf8'),'unrelated target');
 assert.deepEqual(f.storage.bind(a2,'export-journal').get(),[foreign]);
});
