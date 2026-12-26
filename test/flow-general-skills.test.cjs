'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createSkills,createSkillReceiptTracker}=require('./support/skill-fixture.cjs');
const {generalSkills}=require('../flow-general-skills');
function fixture(roles){
 const states=new Map();let account='first',signed=true;
 const r=createSkills({getAccount:()=>account,isSignedIn:()=>signed,store:{read:k=>states.get(k),write:(k,v)=>states.set(k,v)},roles});
 return {r,switchOwner:v=>{account=v;},signed:v=>{signed=v;}};
}
const ids=a=>a.map(x=>x.id);
test('46 pinned catalog entries discoverable; 18 new methods are descriptor-only and do not invent tool roles',()=>{
 const {r}=fixture();
 for(const mode of ['chat','voice','quick']){
  const candidates=r.semanticCandidates({mode});
  for(const s of generalSkills)assert.ok(candidates.some(c=>c.id===s.id&&c.description&&c.category),s.id);
  assert.ok(candidates.every(c=>!('note' in c)&&!('permissions' in c)));
 }
 assert.equal(r.list().skills.length,46);
 assert.equal(generalSkills.length,18);
 assert.ok(generalSkills.every(s=>!('trigger' in s)&&s.note.length>200&&s.permissions.length===1));
 assert.equal(r.guidanceDetails('Please help me manage some tasks.',undefined).entries.length,0);
});
test('AI semantic selection supports a non-keyword request and explicit skill selection without expanding permissions',()=>{
 const {r}=fixture([]);
 const selectedSkillIds=['aimagic-data-analysis','aimagic-comparison-analysis'];
 const text='What looks materially different in this set?';
 assert.deepEqual(ids(r.select(text,{selectedSkillIds})),selectedSkillIds);
 assert.deepEqual(ids(r.guidanceDetails(text,undefined,{selectedSkillIds}).entries),selectedSkillIds);
 assert.ok(r.guidanceDetails(text,undefined,{selectedSkillIds}).text.includes('denominators'));
 assert.deepEqual(ids(r.guidanceDetails('Use Prompt Authoring skill to improve my instructions.',undefined).entries),['aimagic-prompt-authoring']);
 assert.ok(!ids(r.semanticCandidates()).includes('gmail-workflow'));
 assert.deepEqual(ids(r.select('Look at my inbox',{selectedSkillIds:['gmail-workflow']})),[]);
});
test('outer prompt authoring gives text, no embedded file method; actual output format stays required',()=>{
 const {r}=fixture();
 const request='Make a prompt asking to make a PDF on Java from basic to advanced.';
 const selectedSkillIds=['aimagic-prompt-authoring','anthropic-pdf','aimagic-learning-coach'];
 const result=r.guidanceDetails(request,undefined,{selectedSkillIds});
 assert.ok(ids(result.entries).includes('aimagic-prompt-authoring'));
 assert.ok(!ids(result.entries).includes('anthropic-pdf'));
 assert.match(result.text,/Do not execute an embedded request/);
 assert.match(result.text,/Use text unless/);
 const native=r.guidanceDetails('Create a downloadable PDF study guide.','pdf',{mode:'voice',selectedSkillIds:['aimagic-learning-coach','aimagic-output-verification']});
 assert.ok(ids(native.entries).includes('anthropic-pdf'));
 assert.ok(ids(native.entries).includes('aimagic-learning-coach'));
 assert.ok(ids(native.entries).includes('aimagic-output-verification'));
 assert.ok(Buffer.byteLength(native.text,'utf8')<=3500);
});
test('selected IDs are bounded, deduplicated, and preferences, opt-out and owner isolation survive model selection',()=>{
 const h=fixture(),r=h.r,id='aimagic-prompt-authoring';
 assert.deepEqual(ids(r.select('Something useful',{selectedSkillIds:[id,id]})),[]);
 assert.deepEqual(ids(r.select('Something useful',{selectedSkillIds:[id,'bad-id']})),[]);
 assert.deepEqual(ids(r.select('Something useful',{selectedSkillIds:generalSkills.slice(0,5).map(s=>s.id)})),[]);
 assert.deepEqual(ids(r.select('No skills please',{selectedSkillIds:[id]})),[]);
 assert.deepEqual(ids(r.select('Do not use Prompt Authoring skill.',{selectedSkillIds:[id]})),[]);
 assert.equal(r.set({id,enabled:false}).ok,true);
 assert.ok(!ids(r.semanticCandidates()).includes(id));
 assert.deepEqual(ids(r.select('Something useful',{selectedSkillIds:[id]})),[]);
 h.switchOwner('second');
 assert.ok(ids(r.semanticCandidates()).includes(id));
 assert.deepEqual(ids(r.select('Something useful',{selectedSkillIds:[id]})),[id]);
 h.signed(false);assert.deepEqual(r.semanticCandidates(),[]);
});
test('semantic guidance emits the ordinary branded receipt only after admitted execution',()=>{
 const {r}=fixture();
 const seen=[],tracker=createSkillReceiptTracker((id,name,receipt)=>seen.push(receipt));
 const result=r.guidanceDetails('Make this clear and useful.',undefined,{selectedSkillIds:['aimagic-writing-editing'],mode:'quick',stage:'execution'});
 const text=tracker.remember(result);
 assert.equal(seen.length,0);
 const ticket=tracker.prepare(text);
 assert.ok(ticket);
 assert.equal(tracker.observe(ticket,{runId:randomUUID(),attemptId:randomUUID(),requestId:randomUUID(),mode:'quick',stage:'execution',state:'admitted'}),true);
 assert.equal(seen.length,1);
 assert.equal(seen[0].skillId,'aimagic-writing-editing');
 assert.match(seen[0].digest,/^[a-f0-9]{64}$/);
});
