'use strict';
const {app,safeStorage}=require('electron'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createOwnerSession}=require('../../flow-owner-session'),{createHistoryStore}=require('../../flow-history-store');
const root=process.argv.at(-1),identityFor=id=>({issuer:'https://history-fixture.example',accountId:id,installationId:'fixture-install'});
app.setName('AiMagicHistoryFixture');app.setPath('userData',path.join(root,'electron-profile'));
app.whenReady().then(()=>{
 assert.equal(safeStorage.isEncryptionAvailable(),true);let identity=identityFor('A');const session=createOwnerSession({identity:()=>identity});let lease=session.sync();
 const store=createHistoryStore({root:path.join(root,'private-history'),session,crypto:safeStorage});const data={chatId:'fixture-chat',opId:'create',expectedRevision:0,metadata:{title:'History fixture',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'},messages:[{id:'fixture-message',role:'user',text:'synthetic protected payload'}]};
 if(process.env.FLOW_HISTORY_FIXTURE_MODE==='write')assert.equal(store.commit(lease,data).revision,1);else assert.equal(store.commit(lease,data).revision,1);
 assert.equal(store.read(lease,'fixture-chat').messages[0].text,'synthetic protected payload');const old=lease;identity=identityFor('B');lease=session.sync();assert.equal(store.read(lease,'fixture-chat'),null);assert.throws(()=>store.read(old,'fixture-chat'));
 const dir=path.join(root,'private-history');for(const file of fs.readdirSync(dir,{recursive:true}).filter(x=>x.endsWith('.bin')))assert.ok(!fs.readFileSync(path.join(dir,file)).includes(Buffer.from('synthetic protected payload')));
 console.log('actual-safeStorage-history:pass');app.quit();
}).catch(e=>{console.error(e.stack);app.exit(1);});
