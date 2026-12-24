'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createOwnerSession}=require('../flow-owner-session'),{createHistoryStore}=require('../flow-history-store');
const {createNativeActivityHistory}=require('../flow-native-activity');
test('trusted native tool receipts persist once on the exact committed voice turn across reopen and never cross owners or calls',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-activity-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let identity={issuer:'https://fixture.invalid',accountId:'A',installationId:'install-A'};const owner=createOwnerSession({identity:()=>identity});let lease=owner.sync();const crypto={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};let store=createHistoryStore({root,session:owner,crypto});
 const scope={chatId:'call-A',conversationId:'chat-A'};const collector=createNativeActivityHistory({isCurrent:l=>owner.isCurrent(l),persist:(l,s,e)=>store.projectVoiceActivity(l,{chatId:s.conversationId,voiceChatId:s.chatId,turnId:e.turnId,eventId:e.eventId,activity:e.activity})});
 const feed=(e,l=lease,s=scope)=>collector.observe(l,s,{chatId:'call-A',turnId:'1:1',...e});
 feed({type:'tool-activity',id:'skill',kind:'skill',phase:'finish',status:'done',label:'Skill selected: Gmail Workflow'});feed({type:'tool-activity',id:'read',phase:'start',label:'Verified Gmail action'});feed({type:'tool-activity',id:'read',phase:'finish',status:'done',durationMs:2400,label:'Verified Gmail action'});
 const transcript={chatId:'chat-A',voiceChatId:'call-A',eventId:'output-1',role:'output',text:'Fixture answer',turnId:'1:1'};store.appendVoice(lease,transcript);feed({type:'transcript-committed',role:'output',id:transcript.eventId});feed({type:'tool-turn-complete'});
 feed({type:'tool-activity',id:'late',phase:'finish',status:'done',label:'Late stale tool'});feed({type:'tool-turn-complete'});
 store=createHistoryStore({root,session:owner,crypto});const row=store.read(lease,'chat-A').messages[0];assert.equal(row.activity.steps.length,2);assert.equal(row.activity.steps[1].ms,2400);assert.equal(row.activity.steps[0].ms,null);assert.deepEqual(store.appendVoice(lease,transcript).row,row);
 const before=store.read(lease,'chat-A').revision;assert.equal(feed({type:'tool-turn-complete'}),null);assert.equal(store.read(lease,'chat-A').revision,before);
 const prior=lease;identity={...identity,accountId:'B',installationId:'install-B'};lease=owner.sync();feed({type:'tool-activity',turnId:'1:2',id:'stale',phase:'finish',status:'done',label:'Stale private activity'},prior);feed({type:'tool-turn-complete',turnId:'1:2'},prior);assert.equal(store.read(lease,'chat-A'),null);
 identity={...identity,accountId:'A',installationId:'install-A2'};lease=owner.sync();assert.equal(store.read(lease,'chat-A').messages[0].activity.steps.length,2);assert.equal(feed({type:'tool-activity',id:'wrong',phase:'finish',status:'done',label:'wrong call'},lease,{...scope,chatId:'new-call'}),null);
});

test('input-only native voice fallback is committed before account switch or restart, never overriding explicit title',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-title-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let identity={issuer:'https://fixture.invalid',accountId:'A',installationId:'install-A'};const owner=createOwnerSession({identity:()=>identity});let lease=owner.sync();const crypto={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};let store=createHistoryStore({root,session:owner,crypto});
 const event={chatId:'chat-A',voiceChatId:'call-A',eventId:'input-1',role:'input',text:'Second account retained'};store.appendVoice(lease,event);store=createHistoryStore({root,session:owner,crypto});assert.equal(store.read(lease,'chat-A').title,'Second account retained');assert.equal(store.read(lease,'chat-A').titleState,'pending');
 const row=store.read(lease,'chat-A');store.commit(lease,{chatId:'chat-A',opId:'manual-title',expectedRevision:row.revision,metadata:{title:'My manual title',titleState:'generated',createdAt:row.createdAt,updatedAt:row.updatedAt}});store.appendVoice(lease,{...event,eventId:'input-2',text:'Unrelated new topic'});assert.equal(store.read(lease,'chat-A').title,'My manual title');
 identity={...identity,accountId:'B',installationId:'install-B'};lease=owner.sync();assert.equal(store.read(lease,'chat-A'),null);store.appendVoice(lease,{...event,text:'Hello'});assert.equal(store.read(lease,'chat-A').title,'Live Voice');store.appendVoice(lease,{...event,eventId:'input-2',text:'A substantive local request'});assert.equal(store.read(lease,'chat-A').title,'A substantive local request');
});
