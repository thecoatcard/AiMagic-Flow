'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const a=require('../chat-artifacts'),{selectNativeArtifactSkills}=require('../chat-artifact-semantic-intent');
test('typed native selector returns bounded planning metadata without changing user file intent or granting tools',async()=>{
 const format=a.routeFiles('Create a PowerPoint presentation explaining museum conservation.');
 const ids=[{id:'aimagic-learning-coach',description:'Learn a new subject',category:'Learning'}];
 const result=await selectNativeArtifactSkills({prompt:'Create a PowerPoint presentation explaining museum conservation.',format,skillCandidates:ids,stream:async p=>{assert.deepEqual(p.tools,[]);assert.deepEqual(p.history,[]);assert.match(p.systemInstruction,/internal slide budget/);return {text:JSON.stringify({selectedSkillIds:[ids[0].id],estimatedTaskComplexity:'large',preferredParts:3,preferredSlides:21})};}});
 assert.deepEqual(result.planning,{estimatedTaskComplexity:'large',preferredParts:3,preferredSlides:21});
 assert.deepEqual(format.formats,['pptx']);
 const spec=a.longPptxSpec('pptx','Create a PowerPoint presentation explaining museum conservation.',result.planning);assert.equal(spec.target,21);assert.ok(spec.inferred);
 assert.equal(a.longPptxSpec('pptx','Create a PowerPoint presentation with exactly 7 slides about museum conservation.',result.planning),null);
 const invalid=await selectNativeArtifactSkills({prompt:'Create a PDF report.',format:{formats:['pdf'],source:'model'},skillCandidates:ids,stream:async()=>({text:JSON.stringify({selectedSkillIds:[ids[0].id],estimatedTaskComplexity:'large',preferredParts:999,preferredSlides:999})})});
 assert.deepEqual(invalid.planning,{estimatedTaskComplexity:'large'});
 assert.equal(a.longDocumentSpec('pdf','Create a short PDF about pottery.',{estimatedTaskComplexity:'large',preferredParts:6}),null);
 assert.equal(a.longDocumentSpec('pdf','Create a PDF with 2 pages about pottery.',{estimatedTaskComplexity:'large',preferredParts:6}),null);
 assert.equal(a.longDocumentSpec('pdf','Create a PDF covering clay, kiln, glaze, throwing, trimming, firing.').inferred,true);
 assert.equal(a.routeFiles('Write a prompt asking an agent to create a PDF on pottery.'),null);
});
test('model chooses actual content, count, named theme and exact safe file name for unrelated presentations',async()=>{
 const store=a.makeStore({owner:()=> 'domain-fixture'});let calls=0;
 const prompt='Create a PowerPoint presentation about wildlife rehabilitation. Use plum theme. File name: "Rescue-Training.pptx".';
 const planning={estimatedTaskComplexity:'large',preferredParts:3,preferredSlides:12};
 const result=await a.generateArtifact({format:'pptx',prompt,artifactPlanning:planning,store,stream:async p=>{
  calls++;const task=JSON.parse(p.text.split('\n')[0]);if(task.groups)return {text:JSON.stringify({title:'Wildlife rehabilitation',parts:[{heading:'Initial assessment',detail:'Triage and stabilization'},{heading:'Recovery environment',detail:'Habitat and care'},{heading:'Release assessment',detail:'Recovery and release'}]})};
  const [first,last]=task.slideRange;return {text:JSON.stringify({filename:'model-default.pptx',title:'Wildlife rehabilitation',theme:'navy',slides:Array.from({length:last-first+1},(_,i)=>({title:'Rehabilitation '+(first+i),body:task.group+' practical example '+(first+i)}))})};
 }});
 assert.equal(calls,4);assert.equal(result.card.name,'Rescue-Training.pptx');assert.equal(result.card.slideCount,12);assert.equal(result.longPptx.requestedRange,undefined);
 const zip=await require('jszip').loadAsync((await store.read(result.card.id)).bytes);assert.equal(Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).length,12);
});
test('safe explicit names apply to all seven native formats and reject traversal',()=>{
 for(const format of ['pdf','docx','pptx','xlsx','csv','txt','json']){
  const plan=a.applyArtifactFilename({filename:'Default.'+format},format,'Save the file as "Coastal-Plan.'+format+'".');
  assert.equal(plan.filename,'Coastal-Plan.'+format);
  for(const unsafe of ['../outside.'+format,'C:/outside.'+format,'CON.'+format])assert.throws(()=>a.applyArtifactFilename(plan,format,'File name: "'+unsafe+'".'),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
 }
});

test('unavailable semantic planning cannot bypass saved grouped progress',async()=>{
 a.clearLongCheckpoints();const scope='semantic-scope/chat',disk=new Map(),prompt='Create a PDF about habitat protection.';
 const opts={format:'pdf',prompt,guidance:'',resumeScope:scope,currentScope:()=>scope,checkpointStore:{get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)},store:{create:()=>assert.fail('no partial file')}};
 const plan={estimatedTaskComplexity:'large',preferredParts:3};
 let calls=0;await assert.rejects(a.generateArtifact({...opts,artifactPlanning:plan,stream:async p=>{
  if(++calls===1)return {text:JSON.stringify({title:'Habitat protection',parts:[{heading:'Recovery',topics:['Habitat recovery']},{heading:'Monitoring',topics:['Habitat monitoring']},{heading:'Policy',topics:['Habitat policy']}]})};
  throw Object.assign(Error('unknown delivery'),{code:'OUTCOME_UNKNOWN',requestId:'11111111-1111-4111-8111-111111111111',state:'DISPATCHING'});
 }}));
 assert.ok(disk.size>0);a.clearLongCheckpoints();
 await assert.rejects(a.generateArtifact({...opts,stream:()=>assert.fail('no new one-shot dispatch')}),{code:'FLOW_ARTIFACT_RESUME_UNAVAILABLE'});
 assert.ok(disk.size>0);
});

test('exact prompt index recognizes changed skills and new run without cross-owner discovery or fresh one-shot',async()=>{
 a.clearLongCheckpoints();
 const disk=new Map(),adapter={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const prompt='Create a PDF about ecological restoration.',plan={estimatedTaskComplexity:'large',preferredParts:3},ownerConversation='fixture-owner/install/chat';
 const initial={format:'pdf',prompt,guidance:'Learning Notes selected.',artifactPlanning:plan,resumeScope:'fixture-owner/install/chat/run-one',currentScope:()=>initial.resumeScope,artifactPromptScope:ownerConversation,artifactPromptIndex:adapter,checkpointStore:adapter,store:{create:()=>assert.fail('no partial file')}};
 const calls=[];
 await assert.rejects(a.generateArtifact({...initial,stream:async p=>{
  const task=JSON.parse(p.text.split('\n')[0]);
  if(!task.currentPart){calls.push('outline');return {text:JSON.stringify({title:'Ecological restoration',parts:[{heading:'Recovery',topics:['Habitat recovery']},{heading:'Monitoring',topics:['Habitat monitoring']},{heading:'Policy',topics:['Habitat policy']}]})};}
  calls.push(task.currentPart);
  if(task.currentPart===2)throw Object.assign(Error('unknown delivery'),{code:'OUTCOME_UNKNOWN',requestId:'11111111-1111-4111-8111-111111111111',state:'DISPATCHING'});
  const sections=task.assignedTopics.map(topic=>{const words=Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/12)},(_,i)=>topic+' example '+i+' describes observations, methods, applications, and limits.').join(' ').split(' ');return {heading:topic,paragraphs:Array.from({length:Math.ceil(words.length/120)},(_,i)=>words.slice(i*120,(i+1)*120).join(' '))};});
  return {text:JSON.stringify({filename:'Habitat.pdf',title:'Habitat protection',sections})};
 }}),e=>e.documentRecovery==='ambiguous');
 assert.deepEqual(calls,['outline',1,2]);assert.ok([...disk.values()].some(v=>v.kind==='artifact-prompt-index'));
 assert.ok([...disk.values()].some(v=>v.completed?.state?.completed===1&&v.completed.state.paused?.requestId==='11111111-1111-4111-8111-111111111111'),'real validated prior checkpoint retained');
 a.clearLongCheckpoints();
 const retry={...initial,guidance:'Different custom skill.',artifactPlanning:null,resumeScope:'fixture-owner/install/chat/run-two',currentScope:()=>retry.resumeScope,stream:()=>assert.fail('no new one-shot dispatch')};
 await assert.rejects(a.generateArtifact(retry),{code:'FLOW_ARTIFACT_RESUME_UNAVAILABLE'});
 await assert.rejects(a.generateArtifact({...initial,guidance:'',artifactPlanning:null,stream:()=>assert.fail('same run changed guidance must not dispatch')}),{code:'FLOW_ARTIFACT_RESUME_UNAVAILABLE'});
 await assert.rejects(a.generateArtifact({...initial,guidance:'Changed skill with same plan.',stream:()=>assert.fail('changed guidance with identical plan must not dispatch')}),{code:'FLOW_ARTIFACT_RESUME_UNAVAILABLE'});
 // Even a different explicit model plan cannot replace retained exact progress.
 await assert.rejects(a.generateArtifact({...initial,artifactPlanning:{estimatedTaskComplexity:'large',preferredParts:4},stream:()=>assert.fail('changed plan must not dispatch')}),{code:'FLOW_ARTIFACT_RESUME_UNAVAILABLE'});
 const store=a.makeStore({owner:()=> 'independent-fixture'});
 const result=await a.generateArtifact({...retry,prompt:'Create a short PDF greeting.',store,stream:async()=>({text:JSON.stringify({filename:'Greeting.pdf',title:'Greeting',sections:[{heading:'Message',paragraphs:['Hello!']}]})})});
 assert.equal(result.card.name,'Greeting.pdf');
 const other=await a.generateArtifact({...retry,artifactPromptScope:'another-owner/install/chat',store,stream:async()=>({text:JSON.stringify({filename:'Other.pdf',title:'Other',sections:[{heading:'Message',paragraphs:['Independent request.']}]})})});
 assert.equal(other.card.name,'Other.pdf');
 assert.ok([...disk.values()].some(v=>v.kind==='artifact-prompt-index'));
});
test('successful grouped native publication clears prompt recognition along with checkpoint',async()=>{
 const disk=new Map(),adapter={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const prompt='Create a PowerPoint on plant propagation with exactly 50 slides.',scope='owner/install/chat/run',store=a.makeStore({owner:()=> 'fixture-index'});
 const result=await a.generateArtifact({format:'pptx',prompt,resumeScope:scope,currentScope:()=>scope,artifactPromptScope:'owner/install/chat',artifactPromptIndex:adapter,checkpointStore:adapter,store,stream:async p=>{
  const task=JSON.parse(p.text.split('\n')[0]);if(task.groups)return {text:JSON.stringify({title:'Plant propagation',parts:Array.from({length:task.groups},(_,i)=>({heading:'Method '+(i+1),detail:'Method '+(i+1)+' technique'}))})};
  const [first,last]=task.slideRange;return {text:JSON.stringify({filename:'Plants.pptx',title:'Plant propagation',theme:'forest',slides:Array.from({length:last-first+1},(_,i)=>({title:'Plant '+(first+i),body:task.group+' technique '+(first+i)}))})};
 }});
 assert.equal(result.card.slideCount,50);assert.equal(disk.size,0);
});
