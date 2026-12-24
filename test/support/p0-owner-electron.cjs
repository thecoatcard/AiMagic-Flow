'use strict';
const {app,safeStorage}=require('electron'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createOwnerSession}=require('../../flow-owner-session');
const {createOwnerStore}=require('../../flow-owner-store');
const root=process.argv.at(-1),identityFor=id=>({issuer:'https://owner-fixture.example',accountId:id,installationId:'fixture-install'});
app.setName('AiMagicOwnerFixture');
app.setPath('userData',path.join(root,'electron-profile'));
app.whenReady().then(()=>{
 assert.equal(safeStorage.isEncryptionAvailable(),true,'Actual OS-backed encryption is required');
 let identity=identityFor('account-A');const session=createOwnerSession({identity:()=>identity});
 let current=session.sync();const storage=createOwnerStore({root:path.join(root,'owner-data'),session,crypto:safeStorage});
 const record=lease=>storage.bind(lease,'memory',Array.isArray);
 if(process.env.FLOW_OWNER_FIXTURE_MODE==='write'){
   record(current).put(['A fixture, never stored as plaintext']);const old=current;
   identity=identityFor('account-B');current=session.sync();assert.equal(record(current).get(),null);record(current).put(['B fixture']);
   assert.throws(()=>record(old).get(),/session/i);identity=identityFor('account-A');current=session.sync();assert.deepEqual(record(current).get(),['A fixture, never stored as plaintext']);
   assert.throws(()=>record(old).put(['stale']),/session/i);
 }else{
   assert.deepEqual(record(current).get(),['A fixture, never stored as plaintext']);
   identity=identityFor('account-B');current=session.sync();assert.deepEqual(record(current).get(),['B fixture']);
 }
 const walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);
 for(const file of walk(path.join(root,'owner-data')))assert.ok(!fs.readFileSync(file).includes(Buffer.from('fixture')));
 console.log('actual-safeStorage-owner-fixture:pass');app.quit();
}).catch(error=>{console.error(error.stack);app.exit(1);});
