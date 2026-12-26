'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createSkills}=require('./support/skill-fixture.cjs');
const {semanticTurnCandidate,classifySemanticArtifact}=require('../chat-artifact-semantic-intent');
const {composeAssistantInstruction}=require('../flow-assistant-answer-policy');
const LEARNING='aimagic-learning-coach';
function fixture(roles){
 const data=new Map();
 return createSkills({getAccount:()=> 'owner',isSignedIn:()=>true,store:{read:k=>data.get(k),write:(k,v)=>data.set(k,v)},roles});
}
async function select(r,prompt,ids,mode='chat'){
 const candidates=r.semanticCandidates({mode}),candidate=semanticTurnCandidate(prompt,{skillCandidates:candidates});
 assert.ok(candidate);
 const streams=[];
 const result=await classifySemanticArtifact({prompt,candidate,skillCandidates:candidates,auth:{},stream:async request=>{
  streams.push(request);
  assert.deepEqual(request.tools,[]);
  for(const id of ids)assert.ok(request.systemInstruction.includes(id));
  return {text:JSON.stringify({primaryIntent:'ordinary_chat',artifactType:'none',requestedDeliverables:[],contentRequirements:[],designRequirements:[],externalSourceRequirements:'none',estimatedTaskComplexity:'multi_step',requiredTools:[],confidence:'high',selectedSkillIds:ids})};
 }});
 assert.equal(streams.length,1);
 assert.equal(result.route,null);
 assert.deepEqual(result.classification.selectedSkillIds,ids);
 return result.classification.selectedSkillIds;
}
test('Learning Notes retains existing installed skill identity and pinned revision; no keyword trigger',()=>{
 const r=fixture([]);
 const item=r.list().skills.find(x=>x.id===LEARNING);
 assert.equal(item.name,'Learning Notes');assert.equal(item.version,'1.1.0');assert.equal(item.manifestRevision,'1.1.0');
 assert.equal(item.enabled,true);assert.equal(item.compatible,true);assert.deepEqual(item.requiredRoles,[]);
 assert.equal(r.set({id:LEARNING,enabled:false}).ok,true);
 assert.equal(r.semanticCandidates().some(x=>x.id===LEARNING),false);
 assert.equal(r.guidanceDetails('Use Learning Notes skill to teach the lesson.',undefined,{selectedSkillIds:[LEARNING]}).entries.length,0);
});
test('Chat semantic selection supplies full pedagogical methodology without creating an artifact or app action',async()=>{
 const r=fixture([]);
 const prompt='Teach me binary search from scratch as a detailed lesson with examples.';
 const ids=await select(r,prompt,[LEARNING]);
 const details=r.guidanceDetails(prompt,undefined,{selectedSkillIds:ids});
 assert.deepEqual(details.entries.map(x=>x.id),[LEARNING]);
 const system=composeAssistantInstruction({skillGuidance:details.text});
 for(const requirement of ['educational article or book','realistic story','foundations to advanced','Define terms','misconceptions','Brute Force, Better and Optimized','dry run','time/space complexity','complete optimized code','Java unless','```java','assessment','glossary','FAQ','quiz with answers','Deliver in chat by default'])assert.ok(system.includes(requirement),requirement);
 assert.ok(!details.entries.some(x=>x.id.startsWith('anthropic-')));
 assert.ok(Buffer.byteLength(details.text,'utf8')<=3500);
});
test('Notion notes layer educational content with actual authorized destination workflow and review',async()=>{
 const r=fixture(['connected:notion:read']);
 const prompt='Write an educational article on graph traversal and save the learning notes to Notion.';
 const ids=await select(r,prompt,[LEARNING,'notion-notes']);
 const opts={selectedSkillIds:ids};
 const content=r.guidanceDetails(prompt,undefined,opts),app=r.systemNoteDetails(prompt,'',true,opts);
 assert.deepEqual(content.entries.map(x=>x.id),[LEARNING]);
 assert.deepEqual(app.entries.map(x=>x.id),['notion-notes']);
 const system=composeAssistantInstruction({skillGuidance:content.text,notes:[app.text]});
 for(const requirement of ['only #, ##, ### headings','$...$ inline and $$...$$','indented child bullets','exact authorized destination/tools','honor required write review','never claim saving without confirmed receipt','exact destination','after review'])assert.ok(system.includes(requirement),requirement);
 const restricted=fixture([]);
 assert.deepEqual(restricted.systemNoteDetails(prompt,'',true,opts).entries,[]);
 assert.ok(restricted.guidanceDetails(prompt,undefined,opts).text.includes('If app output is unavailable'));
});
test('General connected destination and local file use the same notes, not a Notion-only or Java-only route',async()=>{
 const r=fixture(['artifact:pdf']);
 const prompt='Teach arrays in Python through a story and put the notes in my Google Docs.';
 const selected=await select(r,prompt,[LEARNING,'aimagic-connected-workflows']);
 const details=r.guidanceDetails(prompt,undefined,{selectedSkillIds:selected});
 assert.ok(details.text.includes('unless user/source requests another language'));
 assert.ok(details.text.includes('exact authorized destination/tools'));
 assert.ok(details.text.includes('never claim saving without confirmed receipt'));
 assert.equal(r.systemNoteDetails(prompt,'',true,{selectedSkillIds:selected}).entries.length,0);
 const local=r.guidanceDetails('Write beginner learning notes on arrays and export a PDF.','pdf',{selectedSkillIds:[LEARNING]});
 assert.ok(local.entries.some(x=>x.id===LEARNING));assert.ok(local.entries.some(x=>x.id==='anthropic-pdf'));
 assert.ok(Buffer.byteLength(local.text,'utf8')<=3500);
 const voice=r.guidanceDetails('Teach me linked lists.',undefined,{mode:'voice',selectedSkillIds:[LEARNING]});
 assert.deepEqual(voice.entries.map(x=>x.id),[LEARNING]);
});
