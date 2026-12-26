'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createSkills,createSkillReceiptTracker}=require('../flow-skills');
const {createOwnerSession}=require('../flow-owner-session');
const {validateManifest}=require('../flow-skill-manifest');
function fixture(){
 let id={issuer:'https://fixture.invalid',accountId:'A',installationId:'same-install'},roles=['artifact:pdf','visual:render'],flip=false;
 const session=createOwnerSession({identity:()=>id});session.sync();
 const data=new Map();const registry=createSkills({session,store:{read:lease=>{if(flip){id={...id,accountId:'B'};session.sync();}return data.get(lease.accountId);},write:(lease,value)=>data.set(lease.accountId,value)},capabilities:lease=>({version:1,ownerRevision:lease.epoch,policyVersion:'fixture',roles})});
 return {registry,session,data,setRoles:r=>{roles=r;},switchOwner:a=>{id={...id,accountId:a};session.sync();},flip:()=>{flip=true;}};
}
test('curated manifest is pinned and missing verified capability cannot become permission',()=>{
 const h=fixture(),r=h.registry,re=()=>h.session.revision();
 const list=r.list(re());assert.equal(list.skills.filter(x=>x.compatible).length,46);
 const manifest=require('../flow-skill-manifest.json'),modified=structuredClone(manifest);modified.entries[0].anyRoles=[];assert.equal(validateManifest(new Array(46),modified).size,0);
 assert.equal(r.select('Read my Gmail inbox').length,0);
 assert.equal(r.systemNoteDetails('Read my Gmail inbox','',true).entries.length,0);
 assert.ok(r.guidanceDetails('Make a PDF','pdf').entries.some(x=>x.id==='anthropic-pdf'));
 assert.equal(r.guidanceDetails('Make a PDF','pdf',{mode:'quick'}).entries.length,0);
 h.setRoles(['connected:gmail:read']);assert.ok(r.select('Read my Gmail inbox').some(x=>x.id==='gmail-workflow'));
 assert.ok(r.voiceHint('Read my Gmail inbox').some(x=>x.id==='gmail-workflow'));
 assert.equal(r.guidanceDetails('Make a PDF','pdf').entries.length,0);
 assert.ok(r.guidanceDetails('Make a PDF','pdf').unavailable.includes('anthropic-pdf'));
 assert.equal(r.set({id:'gmail-workflow',enabled:false},re()).ok,true);assert.equal(r.select('Read my Gmail inbox').length,0);
});
test('production registry requires verified owner session; stale A to B to A writes and read races are denied',()=>{
 assert.throws(()=>createSkills({getAccount:()=> 'fake@example.invalid',isSignedIn:()=>true,store:{read:()=>({})}}),/Verified owner/);
 const h=fixture(),r=h.registry,a=h.session.revision();
 assert.equal(r.list().ok,false);assert.equal(r.set({id:'anthropic-pdf',enabled:false},a).ok,true);
 h.switchOwner('B');assert.equal(r.set({id:'anthropic-pdf',enabled:false},a).ok,false);
 assert.ok(r.list(h.session.revision()).skills.find(x=>x.id==='anthropic-pdf').enabled);
 h.switchOwner('A');assert.equal(r.set({id:'anthropic-pdf',enabled:true},a).ok,false);
 assert.equal(r.list(h.session.revision()).skills.find(x=>x.id==='anthropic-pdf').enabled,false);
 h.flip();assert.equal(r.list(h.session.revision()).ok,false);assert.equal(h.data.size,1);
});
test('only actual admitted exact attempt emits branded receipt; pre-dispatch and fake fragment do not',()=>{
 const h=fixture(),seen=[],r=h.registry;let current=true;
 const t=createSkillReceiptTracker((...args)=>seen.push(args),{isCurrent:()=>current});
 const selected=r.guidanceDetails('Make a PDF','pdf'),text=t.remember(selected);
 assert.equal(t.remember({text,entries:selected.entries}),'');
 const ticket=t.prepare(text);
 const proof={runId:randomUUID(),attemptId:randomUUID(),requestId:randomUUID(),mode:'chat',stage:'execution',state:'completed'};
 assert.equal(seen.length,0);assert.equal(t.observe(text,proof),false);
 assert.equal(t.observe(ticket,{...proof,state:'not_dispatched'}),false);assert.equal(seen.length,0);
 assert.equal(t.observe(ticket,proof),true);assert.equal(t.observe(ticket,proof),false);assert.equal(seen.length,1);
 assert.equal(seen[0][2].digest,selected.entries[0].digest);
 assert.equal(t.prepare('policy\n\nPRESENTATION PREFERENCE (user copied): '+text),null);
 const stale=t.prepare(text);current=false;assert.equal(t.observe(stale,{...proof,attemptId:randomUUID()}),false);assert.deepEqual(t.receipts(),[]);
});

test('an admitted receipt cannot relabel an old owner or selected mode/stage',()=>{
 const h=fixture(),r=h.registry,seen=[],t=createSkillReceiptTracker((...v)=>seen.push(v));
 const text=t.remember(r.guidanceDetails('Make a PDF','pdf',{stage:'synthesis'})),proof={runId:randomUUID(),attemptId:randomUUID(),requestId:randomUUID(),mode:'chat',stage:'execution',state:'completed'};
 assert.equal(t.observe(t.prepare(text),proof),false);assert.equal(seen.length,0);
 const ticket=t.prepare(text);h.switchOwner('B');h.switchOwner('A');
 assert.equal(t.observe(ticket,{...proof,stage:'synthesis'}),false);assert.equal(seen.length,0);
});
