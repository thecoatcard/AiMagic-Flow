'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createOwnerSession}=require('../flow-owner-session');
const {createHistoryStore}=require('../flow-history-store');
const crypto={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t),decryptString:b=>b.toString()};
const create=(store,lease,chatId='chat-A')=>store.commit(lease,{chatId,opId:'op-create',expectedRevision:0,metadata:{title:'Fixture',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'},messages:[{id:'message-A',role:'user',text:'private A',run:{id:'run-A',state:'running',seq:1}}]});
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-history-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));let identity={issuer:'https://fixture.example',accountId:'A',installationId:'ia'};const session=createOwnerSession({identity:()=>identity});return{root,session,lease:session.sync(),switch:id=>{identity={...identity,accountId:id,installationId:'i'+id};return session.sync();}};}
test('encrypted per-conversation commit, duplicate ACK, stale CAS, restart and tombstone',t=>{
 const {root,session,lease}=fixture(t),store=createHistoryStore({root,session,crypto});
 assert.equal(create(store,lease).revision,1);assert.equal(create(store,lease).revision,1);
 assert.throws(()=>store.commit(lease,{chatId:'chat-A',opId:'op-create',expectedRevision:0,messages:[]}));
 const second={chatId:'chat-A',opId:'op-second',expectedRevision:1,messages:[{id:'message-B',role:'model',text:'answer'}]};
 assert.equal(store.commit(lease,second).revision,2);assert.equal(store.read(lease,'chat-A').messages.length,2);
 const reopened=createHistoryStore({root,session,crypto});assert.equal(reopened.commit(lease,second).revision,2);
 assert.equal(reopened.commit(lease,{chatId:'chat-A',opId:'op-delete',expectedRevision:2,delete:true}).revision,3);
 assert.equal(reopened.read(lease,'chat-A'),null);assert.throws(()=>reopened.commit(lease,second));assert.throws(()=>reopened.commit(lease,{...second,opId:'late',expectedRevision:3}));assert.equal(reopened.commit(lease,{chatId:'chat-A',opId:'op-delete',expectedRevision:2,delete:true}).revision,3);
});
test('account switch, stale cursor and scoped retrieval revisions cannot resurrect or expose history',t=>{
 const {root,session,lease,switch:change}=fixture(t),store=createHistoryStore({root,session,crypto});create(store,lease);
 const records=store.select({ownerLease:lease,conversationId:'chat-A',limit:8});assert.equal(records[0].text,'private A');assert.equal(store.validate({ownerLease:lease,refs:records}),true);
 store.commit(lease,{chatId:'chat-A',opId:'op-update',expectedRevision:1,messages:[{id:'message-A',role:'user',text:'private A',run:{id:'run-A',state:'completed',seq:2}}]});assert.equal(store.validate({ownerLease:lease,refs:records}),false);
 const b=change('B');assert.equal(store.read(b,'chat-A'),null);assert.throws(()=>store.read(lease,'chat-A'));assert.throws(()=>store.commit(lease,{chatId:'chat-A',opId:'late',expectedRevision:2,messages:[]}));
 const a2=change('A');assert.equal(store.read(a2,'chat-A').messages[0].run.state,'completed');assert.equal(store.validate({ownerLease:lease,refs:records}),false);
});
test('crash between encrypted batch and head leaves only committed data visible',t=>{
 const {root,session,lease}=fixture(t);let fail=false;
 const store=createHistoryStore({root,session,crypto,beforeHead:()=>{if(fail)throw Error('fixture crash');}});create(store,lease);fail=true;
 assert.throws(()=>store.commit(lease,{chatId:'chat-A',opId:'op-crash',expectedRevision:1,messages:[{id:'message-B',role:'model',text:'uncommitted'}]}));
 const reopened=createHistoryStore({root,session,crypto});assert.equal(reopened.read(lease,'chat-A').messages.length,1);assert.equal(reopened.read(lease,'chat-A').revision,1);
});

test('immutable user text, terminal run identity and receipts; monotonic run sequence rejects gaps and conflicts',t=>{
 const {root,session,lease}=fixture(t),store=createHistoryStore({root,session,crypto});create(store,lease);
 const update=(row,expectedRevision=1)=>store.commit(lease,{chatId:'chat-A',opId:'op-'+Math.random().toString(36).slice(2),expectedRevision,messages:[row]});
 assert.throws(()=>update({id:'message-A',role:'user',text:'changed',run:{id:'run-A',state:'running',seq:2}}));
 assert.throws(()=>update({id:'message-A',role:'user',text:'private A',run:{id:'run-A',state:'running',seq:3}}));
 assert.throws(()=>update({id:'message-A',role:'user',text:'private A',run:{id:'run-B',state:'running',seq:2}}));
 const terminal={id:'message-A',role:'user',text:'private A',run:{id:'run-A',state:'completed',seq:2}};
 assert.equal(update(terminal).revision,2);assert.throws(()=>update({...terminal,run:{...terminal.run,id:'run-B'}},2));assert.throws(()=>update({...terminal,fileIds:['fake']},2));
 const refs=store.select({ownerLease:lease,conversationId:'chat-A'});assert.equal(store.validate({ownerLease:lease,refs:[{...refs[0],text:'forged'}]}),false);
});

test('real hidden Electron DPAPI encrypts scoped conversation batches, restores exact IDs and duplicate receipt across restart',{skip:process.platform!=='win32'},t=>{
 const {spawnSync}=require('node:child_process'),electron=require('electron');const root=fs.mkdtempSync(path.join(os.tmpdir(),'history-dpapi-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'electron-profile'));
 for(const mode of ['write','restart']){const result=spawnSync(electron,[path.join(__dirname,'support','wave2-history-electron.cjs'),root],{encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,FLOW_HISTORY_FIXTURE_MODE:mode}});assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stdout,/actual-safeStorage-history:pass/);}
});
test('lost ACK after durable head returns exact receipt, rebuilds index, rejects stale cursor and preserves corrupt head',t=>{
 const {root,session,lease}=fixture(t);let fail=false;const store=createHistoryStore({root,session,crypto,afterHead:()=>{if(fail)throw Error('lost ACK');}});create(store,lease);const prior=store.list(lease).revision;fail=true;
 const operation={chatId:'chat-A',opId:'lost-ack',expectedRevision:1,metadata:{title:'Renamed',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'}};assert.throws(()=>store.commit(lease,operation));
 const reopened=createHistoryStore({root,session,crypto});assert.equal(reopened.commit(lease,operation).revision,2);assert.equal(reopened.list(lease).items[0].title,'Renamed');assert.throws(()=>reopened.list(lease,{cursorRevision:prior}));
 const head=fs.readdirSync(root,{recursive:true}).find(x=>x.endsWith('.head.bin'));fs.writeFileSync(path.join(root,head),'corrupt');assert.throws(()=>createHistoryStore({root,session,crypto}).read(lease,'chat-A'));assert.equal(reopened.isTombstoned(lease,'run-A','chat-A'),true);
});

test('journal-authorized main terminal projection binds exact stable messages and receipt sequence; cannot resurrect after delete',t=>{
 const {root,session,lease}=fixture(t),store=createHistoryStore({root,session,crypto});create(store,lease);
 const terminal={chatId:'chat-A',runId:'run-A',userMessageId:'message-A',assistantMessageId:'assistant-A',seq:17,terminalState:'completed',text:'confirmed output'};
 assert.throws(()=>store.projectTerminal(lease,{...terminal,runId:'wrong'}));assert.equal(store.projectTerminal(lease,terminal).revision,2);assert.equal(store.projectTerminal(lease,terminal).revision,2);
 assert.throws(()=>store.projectTerminal(lease,{...terminal,text:'fabricated'}));assert.throws(()=>store.projectTerminal(lease,{...terminal,seq:18}));
 assert.equal(store.read(lease,'chat-A').messages[0].run.receiptSeq,17);assert.equal(store.read(lease,'chat-A').messages[1].text,'confirmed output');
 store.commit(lease,{chatId:'chat-A',opId:'delete',expectedRevision:2,delete:true});assert.throws(()=>store.projectTerminal(lease,terminal));
});

test('native finalized voice receipts are stable, dedupe exact events and bind shared workflow only to the actual input',t=>{
 const {root,session,lease}=fixture(t),store=createHistoryStore({root,session,crypto});const event={chatId:'voice-chat',voiceChatId:'voice-session',eventId:'1',role:'input',turnId:'1:1',text:'finalized voice fixture'};
 const committed=store.appendVoice(lease,event);assert.equal(store.appendVoice(lease,event).row.id,committed.row.id);assert.throws(()=>store.appendVoice(lease,{...event,text:'forged'}));
 const bound=store.bindVoiceRun(lease,{chatId:event.chatId,voiceChatId:event.voiceChatId,eventId:event.eventId,turnId:event.turnId,runId:'voice-run',assistantMessageId:'voice-answer'});assert.equal(bound.id,committed.row.id);assert.equal(bound.run.seq,1);
 assert.equal(store.input(lease,event.chatId,bound.id,'voice-run','voice-answer').text,event.text);assert.equal(store.input(lease,event.chatId,bound.id,'voice-run','wrong'),null);
 assert.throws(()=>store.bindVoiceRun(lease,{chatId:event.chatId,voiceChatId:event.voiceChatId,eventId:event.eventId,turnId:event.turnId,runId:'wrong',assistantMessageId:'voice-answer'}));
});
