'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createOwnerSession}=require('../flow-owner-session');
const {createHistoryStore}=require('../flow-history-store');
const crypto={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t),decryptString:b=>b.toString()};
const create=(store,lease,chatId='chat-A')=>store.commit(lease,{chatId,opId:'op-create',expectedRevision:0,metadata:{title:'Fixture',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'},messages:[{id:'message-A',role:'user',text:'private A'}]});
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-history-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));let identity={issuer:'https://fixture.example',accountId:'A',installationId:'ia'};const session=createOwnerSession({identity:()=>identity});return{root,session,lease:session.sync(),switch:id=>{identity={...identity,accountId:id,installationId:'i'+id};return session.sync();}};}
test('encrypted per-conversation commit, duplicate ACK, stale CAS, restart and tombstone',t=>{
 const {root,session,lease}=fixture(t),store=createHistoryStore({root,session,crypto});
 assert.equal(create(store,lease).revision,1);assert.equal(create(store,lease).revision,1);
 assert.throws(()=>store.commit(lease,{chatId:'chat-A',opId:'op-create',expectedRevision:0,messages:[]}));
 const second={chatId:'chat-A',opId:'op-second',expectedRevision:1,messages:[{id:'message-B',role:'model',text:'answer'}]};
 assert.equal(store.commit(lease,second).revision,2);assert.equal(store.read(lease,'chat-A').messages.length,2);
 const reopened=createHistoryStore({root,session,crypto});assert.equal(reopened.commit(lease,second).revision,2);
 assert.equal(reopened.commit(lease,{chatId:'chat-A',opId:'op-delete',expectedRevision:2,delete:true}).revision,3);
 assert.equal(reopened.read(lease,'chat-A'),null);assert.throws(()=>reopened.commit(lease,{...second,opId:'late',expectedRevision:3}));
});
test('account switch, stale cursor and scoped retrieval revisions cannot resurrect or expose history',t=>{
 const {root,session,lease,switch:change}=fixture(t),store=createHistoryStore({root,session,crypto});create(store,lease);
 const records=store.select({ownerLease:lease,conversationId:'chat-A',limit:8});assert.equal(records[0].text,'private A');assert.equal(store.validate({ownerLease:lease,refs:records}),true);
 store.commit(lease,{chatId:'chat-A',opId:'op-update',expectedRevision:1,messages:[{id:'message-A',role:'user',text:'updated'}]});assert.equal(store.validate({ownerLease:lease,refs:records}),false);
 const b=change('B');assert.equal(store.read(b,'chat-A'),null);assert.throws(()=>store.read(lease,'chat-A'));assert.throws(()=>store.commit(lease,{chatId:'chat-A',opId:'late',expectedRevision:2,messages:[]}));
 const a2=change('A');assert.equal(store.read(a2,'chat-A').messages[0].text,'updated');assert.equal(store.validate({ownerLease:lease,refs:records}),false);
});
test('crash between encrypted batch and head leaves only committed data visible',t=>{
 const {root,session,lease}=fixture(t);let fail=false;
 const store=createHistoryStore({root,session,crypto,beforeHead:()=>{if(fail)throw Error('fixture crash');}});create(store,lease);fail=true;
 assert.throws(()=>store.commit(lease,{chatId:'chat-A',opId:'op-crash',expectedRevision:1,messages:[{id:'message-B',role:'model',text:'uncommitted'}]}));
 const reopened=createHistoryStore({root,session,crypto});assert.equal(reopened.read(lease,'chat-A').messages.length,1);assert.equal(reopened.read(lease,'chat-A').revision,1);
});
