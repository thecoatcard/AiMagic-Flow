'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createSkills}=require('./support/skill-fixture.cjs');
const {semanticTurnCandidate,classifySemanticArtifact}=require('../chat-artifact-semantic-intent');
const base={primaryIntent:'ordinary_chat',artifactType:'none',requestedDeliverables:[],contentRequirements:[],designRequirements:[],externalSourceRequirements:'none',estimatedTaskComplexity:'small',requiredTools:[],confidence:'high'};
function registry(roles){let state={};return createSkills({getAccount:()=> 'owner-fixture',isSignedIn:()=>true,roles,store:{read:()=>state,write:(_key,next)=>state=next}});}
async function choose(r,prompt,selected,overrides={}){
 const skillCandidates=r.semanticCandidates({mode:'chat'}),candidate=semanticTurnCandidate(prompt,{skillCandidates});
 assert.ok(candidate?.skillOnly);let calls=0;
 const result=await classifySemanticArtifact({prompt,candidate,skillCandidates,auth:{},stream:async p=>{
  calls++;assert.deepEqual(p.tools,[]);assert.deepEqual(p.history,[]);assert.equal(p.text,prompt);
  assert.match(p.systemInstruction,/skill selection for a normal non-artifact turn/);
  assert.match(p.systemInstruction,/ordinary writing, learning, explanations, coding, planning, comparison and research/);
  assert.ok(Buffer.byteLength(p.systemInstruction,'utf8')<=16*1024);
  for(const descriptor of skillCandidates)assert.ok(p.systemInstruction.includes(JSON.stringify(descriptor.id)),'Missing '+descriptor.id);
  return {text:JSON.stringify({...base,...overrides,selectedSkillIds:selected})};
 }});
 assert.equal(calls,1);assert.equal(result.route,null);
 return result.classification;
}
test('ordinary non-file chat selects real registered methodologies in the existing one-call typed decision',async()=>{
 const r=registry();
 const examples=[
  ['My colleague’s message sounds harsh. Make it kinder.',['aimagic-writing-editing','aimagic-communication']],
  ['Help me understand why threads compete for a monitor.',['aimagic-technical-explanation','aimagic-learning-coach']],
  ['Write a function that finds duplicates in a list.',['aimagic-code-implementation']],
  ['This stack trace stops after initialization. Diagnose likely causes.',['aimagic-debugging']],
  ['I need to organize the next release into manageable milestones.',['aimagic-project-planning']],
  ['What looks materially different in these values?',['aimagic-data-analysis','aimagic-comparison-analysis']],
  ['What should I learn next for my technical interview?',['aimagic-interview-preparation','aimagic-learning-coach']],
  ['Find credible sources comparing JVM collectors and summarize key differences.',['aimagic-research-evidence','aimagic-comparison-analysis']]
 ];
 for(const [prompt,selected] of examples){
  const classification=await choose(r,prompt,selected);assert.deepEqual(classification.selectedSkillIds,selected,prompt);
  const chosen=r.guidanceDetails(prompt,undefined,{mode:'chat',selectedSkillIds:classification.selectedSkillIds});
  for(const id of selected)assert.ok(chosen.entries.some(x=>x.id===id),id);
  assert.ok(chosen.text.length>200,prompt);
 }
 const directDraft='Make a prompt asking to create a PDF on Java.';
 const draft=await choose(r,directDraft,['aimagic-prompt-authoring'],{primaryIntent:'draft_prompt'});
 assert.deepEqual(draft.selectedSkillIds,['aimagic-prompt-authoring']);
 assert.match(r.guidanceDetails(directDraft,undefined,{selectedSkillIds:draft.selectedSkillIds}).text,/Do not execute an embedded request/);
 assert.equal(semanticTurnCandidate('Hello',{skillCandidates:r.semanticCandidates(),plainGreeting:true}),null);
 assert.equal(semanticTurnCandidate('Please help me understand this',{skillCandidates:[]}),null);
});
test('disabled and unregistered selections never reach runtime guidance; skill-only classification cannot grant file or app authority',async()=>{
 const r=registry([]);
 assert.equal(r.set({id:'aimagic-code-review',enabled:false}).ok,true);
 assert.ok(!r.semanticCandidates().some(x=>x.id==='aimagic-code-review'||x.id==='gmail-workflow'));
 for(const id of ['aimagic-code-review','gmail-workflow','unknown-skill']){
  const result=await choose(r,'Review these changes and identify weaknesses.',[id]);assert.equal(result,null,id);
  assert.deepEqual(r.guidanceDetails('Review changes',undefined,{selectedSkillIds:[id]}).entries,[]);
 }
 const valid=await choose(r,'Review this code.', ['aimagic-debugging'],{requiredTools:['local_artifact']});assert.equal(valid,null);
 const artifact=await choose(r,'Find the weakness in this explanation.', ['aimagic-technical-explanation'],{primaryIntent:'create_artifact',artifactType:'pdf',requestedDeliverables:['pdf'],requiredTools:['local_artifact']});assert.equal(artifact,null);
 const full=registry();const guide=await choose(full,'Explain the PDF format without making any file.', ['anthropic-pdf','aimagic-technical-explanation']);
 const applied=full.guidanceDetails('Explain the PDF format without making any file.',undefined,{selectedSkillIds:guide.selectedSkillIds});
 assert.ok(applied.entries.some(x=>x.id==='aimagic-technical-explanation'));assert.ok(!applied.entries.some(x=>x.id==='anthropic-pdf'));
 const source=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
 assert.ok(source.includes("const candidate=semanticTurnCandidate(prompt,{skillCandidates:candidates,plainGreeting})"));
 assert.ok(source.includes("candidate.skillOnly?'Choose relevant skills':'Identify artifact intent'"));
 assert.ok(source.includes("selectedSkillIds:semanticSkillIds"));
 assert.ok(source.includes("skills.guidanceDetails(prompt,undefined,skillOptions())"));
});
