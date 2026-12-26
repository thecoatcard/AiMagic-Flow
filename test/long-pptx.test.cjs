'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const a=require('../chat-artifacts'),JSZip=require('jszip');
const prompt='Create a comprehensive PowerPoint presentation titled "Technical Course".\nTarget approximately 100–140 slides.\nUse forest theme.\n'+Array.from({length:12},(_,i)=>'### Module '+(i+1)+': Subject '+(i+1)+'\n- Specific methods and concepts '+(i+1)+'\n- Explanation and practice '+(i+1)).join('\n\n');
function fixture(params,{wrong=false,omit=false,omitTopics=false,duplicate=false}={}){
 const context=JSON.parse(params.text.split('\nGenerate only this assigned slide group.')[0]);
 const [first,last]=context.slideRange,count=last-first+1;
 assert.equal(params.responseFormat,'json');assert.deepEqual(params.tools,[]);assert.deepEqual(params.history,[]);assert.ok(count<=10);assert.match(params.systemInstruction,new RegExp('Exactly '+count+' slides'));
 assert.ok(context.assignedTopics.every(topic=>context.groupBrief.includes(topic)));
 return {text:JSON.stringify({filename:'ignored.pptx',title:'Technical Course',theme:'navy',slides:Array.from({length:wrong?count-1:count},(_,i)=>({title:duplicate?'Repeated slide':'Topic '+(first+i),body:duplicate?'Repeated explanation':omit?'Unrelated topic '+(first+i):context.group+(i===0&&!omitTopics?' '+context.assignedTopics.join(' '):'')+' explanation '+(first+i),notes:duplicate?'':'Worked fixture '+(first+i)}))}),usage:{inputTokens:1,outputTokens:2}};
}
test('large deck supports bounded ranges and preserves existing small model caps',()=>{
 const spec=a.longPptxSpec('pptx',prompt);assert.equal(spec.target,120);assert.equal(spec.min,100);assert.equal(spec.max,140);assert.equal(spec.modules.length,12);
 assert.equal(a.longPptxSpec('pptx','Create exactly 120 slides on Java.').target,120);
 assert.equal(a.longPptxSpec('pptx','Create 10-slide PPTX about Java.'),null);
 assert.throws(()=>a.longPptxSpec('pptx','Create exactly 151 slides.'),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
 const raw=JSON.stringify({filename:'test.pptx',title:'fixture',theme:'forest',slides:Array.from({length:41},(_,i)=>({title:'Slide '+i,body:'Content '+i}))});
 assert.throws(()=>a.parsePlan(raw,'pptx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});assert.equal(a.parsePlan(raw,'pptx',{assembledDeck:true}).slides.length,41);
});
test('real native 120-slide editable file, one coherent theme, atomic persistence, accurate final preview',async()=>{
 const calls=[],stages=[];let saves=0,account='fixture';const store=a.makeStore({owner:()=>account});
 const result=await a.generateArtifact({format:'pptx',prompt,guidance:'',stream:async params=>{calls.push(params);return fixture(params);},store:{create:async(raw,fmt,opts)=>{saves++;assert.equal(opts.assembledDeck,true);return store.create(raw,fmt,opts);}},runStage:(label,fn)=>{stages.push(label);return fn();}});
 assert.equal(saves,1);assert.equal(calls.length,12);assert.equal(result.card.slideCount,120);assert.equal(result.longPptx.parts,12);assert.equal(stages.at(-1),'Render complete 120-slide presentation');
 const got=await store.read(result.card.id);assert.equal(got.bytes.subarray(0,2).toString(),'PK');assert.ok(got.bytes.length<a.MAX_FILE_BYTES);
 const zip=await JSZip.loadAsync(got.bytes);assert.equal(Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).length,120);
 const {THEMES}=require('../chat-artifact-palettes');for(let i=1;i<=120;i++){const xml=await zip.file('ppt/slides/slide'+i+'.xml').async('string');assert.ok(xml.includes('Topic '+i),i);assert.ok(xml.includes(THEMES.forest.dark),i);assert.ok(xml.includes('<p:sp>'),i);}
 const preview=store.preview(result.card.id,119);assert.equal(preview.slideCount,120);assert.equal(preview.title,'Topic 120');assert.equal(store.preview(result.card.id,120),null);
 account='other';assert.equal(store.preview(result.card.id,119),null);assert.equal(await store.read(result.card.id),null);
});
test('failed part retains only validated groups and can resume exact same account request without replay',async()=>{
 a.clearLongCheckpoints();let calls=0,saves=0;const scope='fixture-scope';const opts={format:'pptx',prompt,guidance:'',resumeScope:scope,currentScope:()=>scope,store:{create:async(raw)=>{saves++;return a.parsePlan(raw,'pptx',{assembledDeck:true});}}};
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>{calls++;return fixture(p,{wrong:calls>=3});}}),e=>e.code==='FLOW_ARTIFACT_PLAN_INVALID'&&e.resumeParts===2);
 assert.equal(saves,0);assert.equal(calls,5); // late invalid group is split once before pausing
 const firsts=[];const result=await a.generateArtifact({...opts,stream:async p=>{firsts.push(JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]).slideRange[0]);return fixture(p);}});
 assert.equal(firsts[0],21);assert.equal(firsts.length,11);assert.equal(result.card.slides.length,120);assert.equal(result.longPptx.resumedParts,2);assert.equal(saves,1);a.clearLongCheckpoints();
});
test('rejects duplicated or unrelated group and never persists an incomplete deck',async()=>{
 for(const opt of [{omit:true},{omitTopics:true},{duplicate:true}]){let saves=0,calls=0;await assert.rejects(a.generateArtifact({format:'pptx',prompt,stream:async p=>{calls++;return fixture(p,opt);},store:{create:()=>{saves++;}}}),{code:'FLOW_ARTIFACT_PLAN_INVALID'});assert.equal(calls,3);assert.equal(saves,0);}
});

test('scope mismatch or cancel does not publish a partial file',async()=>{
 a.clearLongCheckpoints();let calls=0,saves=0;const store={create:()=>{saves++;}};
 await assert.rejects(a.generateArtifact({format:'pptx',prompt,resumeScope:'a',currentScope:()=> 'a',stream:async p=>{calls++;return fixture(p,{wrong:calls>1});},store}),e=>e.resumeParts===1);
 const abort=new AbortController();let first;
 const result=await a.generateArtifact({format:'pptx',prompt,resumeScope:'b',currentScope:()=> 'b',signal:abort.signal,store,stream:async p=>{first=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]).slideRange[0];abort.abort();return {aborted:true};}});
 assert.equal(first,1);assert.equal(result,null);assert.equal(saves,0);a.clearLongCheckpoints();
});
test('large unstructured requests use a bounded outline and fail closed if a group is invalid',async()=>{
 const request='Create a PowerPoint presentation with exactly 80 slides about Java. Use a forest theme.';let outline=0,groups=0;
 const store={create:async(raw,fmt,opts)=>{assert.equal(opts.assembledDeck,true);return a.parsePlan(raw,fmt,opts);}};
 const result=await a.generateArtifact({format:'pptx',prompt:request,store,stream:async p=>{
  const context=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]);
  if(context.groups){outline++;return {text:JSON.stringify({title:'Java extended course',parts:Array.from({length:context.groups},(_,i)=>({heading:'Java topic '+i,detail:'Detailed examples for topic '+i}))})};}
  groups++;const [first,last]=context.slideRange;return {text:JSON.stringify({filename:'fixture.pptx',title:'Java extended course',theme:'forest',slides:Array.from({length:last-first+1},(_,i)=>({title:'Lesson '+(i+first),body:context.group+' explanation '+(i+first)}))})};
 }});
 assert.equal(outline,1);assert.equal(groups,8);assert.equal(result.card.slides.length,80);assert.equal(result.card.title,'Java extended course');
});

test('scope change during part planning stops without storing or publishing stale content',async()=>{
 let scope='account-a',saves=0,calls=0;const result=await a.generateArtifact({format:'pptx',prompt,resumeScope:scope,currentScope:()=>scope,stream:async p=>{calls++;scope='account-b';return fixture(p);},store:{create:()=>{saves++;}}});assert.equal(result,null);assert.equal(saves,0);assert.equal(calls,1);
});

test('actual target range 100–150 selects 125 slides and distributes every explicit module topic across bounded segments',async()=>{
 const larger=prompt.replace('100–140','100–150'),spec=a.longPptxSpec('pptx',larger);assert.equal(spec.target,125);
 const seen=[];const result=await a.generateArtifact({format:'pptx',prompt:larger,stream:async p=>{const context=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]);seen.push(...context.assignedTopics);return fixture(p);},store:{create:async(raw,fmt,opts)=>a.parsePlan(raw,fmt,opts)}});
 assert.equal(result.card.slides.length,125);assert.equal(seen.length,24);assert.deepEqual(new Set(seen),new Set(spec.modules.flatMap(m=>m.topics)));
});
test('durable checkpoint captures validated batches and resumes after process-memory loss',async()=>{
 a.clearLongCheckpoints();const disk=new Map(),snapshots=[];
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>{disk.set(k,structuredClone(v));snapshots.push([k,structuredClone(v)]);},remove:async k=>disk.delete(k)};
 const scope='owner-a/conversation-7';let calls=0;
 const opts={format:'pptx',prompt,guidance:'test',resumeScope:scope,currentScope:()=>scope,checkpointStore,store:{create:async(raw)=>a.parsePlan(raw,'pptx',{assembledDeck:true})}};
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>{calls++;return fixture(p,{wrong:calls>=3});}}),e=>e.resumeParts===2);
 assert.equal(snapshots[0][1].value.completed,0);assert.equal(snapshots[0][1].value.paused.kind,'unknown');
 const ready=snapshots.filter(([,record])=>!record.value.paused);
 assert.equal(ready[0][1].value.completed,1);assert.equal(ready[1][1].value.completed,2);assert.equal(disk.size,1);
 assert.equal(snapshots[0][1].expires,snapshots[1][1].expires);assert.ok(snapshots[0][1].expires<=Date.now()+2*60*60_000);
 a.clearLongCheckpoints();const firsts=[];
 const result=await a.generateArtifact({...opts,stream:async p=>{firsts.push(JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]).slideRange[0]);return fixture(p);}});
 assert.equal(firsts[0],21);assert.equal(result.card.slides.length,120);assert.equal(disk.size,0);
 // A snapshot of a completed group taken while the original process was
 // still running must also be usable after an abrupt restart.
 const [key,firstRecord]=ready[0];disk.set(key,firstRecord);a.clearLongCheckpoints();
 const afterCrash=[];await a.generateArtifact({...opts,stream:async p=>{afterCrash.push(JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]).slideRange[0]);return fixture(p);}});
 assert.equal(afterCrash[0],11);assert.equal(disk.size,0);
});
test('persistent checkpoint exact scope and deadline validation, cancel cleanup and unknown failure fail closed',async()=>{
 a.clearLongCheckpoints();const disk=new Map();
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 let scope='owner-a/chat-a',calls=0;
 const opts={format:'pptx',prompt,guidance:'same',currentScope:()=>scope,checkpointStore,store:{create:async()=>assert.fail('must not render')}};
 await assert.rejects(a.generateArtifact({...opts,resumeScope:scope,stream:async p=>fixture(p,{wrong:++calls>1})}),e=>e.resumeParts===1);
 const [key,record]=[...disk.entries()][0];a.clearLongCheckpoints();
 for(const different of ['owner-b/chat-a','owner-a/chat-b']){
   scope=different;const abort=new AbortController();let first;
   await a.generateArtifact({...opts,resumeScope:scope,signal:abort.signal,stream:async p=>{first=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]).slideRange[0];abort.abort();return {aborted:true};}});
   assert.equal(first,1);assert.deepEqual(disk.get(key),record);
 }
 scope='owner-a/chat-a';disk.set(key,{...record,expires:Date.now()-1});
 let first;const abort=new AbortController();await a.generateArtifact({...opts,resumeScope:scope,signal:abort.signal,stream:async p=>{first=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]).slideRange[0];abort.abort();return {aborted:true};}});
 assert.equal(first,1);assert.equal(disk.size,0);
 disk.set(key,record);let resumed;const cancel=new AbortController();
 await a.generateArtifact({...opts,resumeScope:scope,signal:cancel.signal,stream:async p=>{resumed=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]).slideRange[0];cancel.abort();return {aborted:true};}});
 assert.equal(resumed,11);assert.equal(disk.size,1,'cancel retains durable deck checkpoint for Resume');
 disk.set(key,record);await assert.rejects(a.generateArtifact({...opts,resumeScope:scope,stream:async()=>{throw new Error('unknown');}}));
 assert.equal(disk.size,1);assert.equal(disk.get(key).value.paused.kind,'unknown');assert.equal(disk.get(key).value.paused.requestId,null);a.clearLongCheckpoints();
});
test('paused known request requires matching terminal FAILED or CANCELLED GET before one explicit new missing group',async()=>{
 const ID='11111111-1111-4111-8111-111111111111';
 for(const failure of ['FAILED','CANCELLED']){
  a.clearLongCheckpoints();const disk=new Map(),checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
  const opts={format:'pptx',prompt,resumeScope:'owner/chat',currentScope:()=> 'owner/chat',checkpointStore,store:{create:async(raw,fmt,opts)=>a.parsePlan(raw,fmt,opts)}};
  let calls=0;
  await assert.rejects(a.generateArtifact({...opts,stream:async p=>{if(++calls>1)throw Object.assign(new Error('secret detail'),{code:'OUTCOME_UNKNOWN',requestId:ID,state:'DISPATCHING',partialText:'private partial'});return fixture(p);}}),e=>e.deckRecovery==='ambiguous'&&e.resumeParts===1);
  assert.equal(calls,2);assert.equal(disk.size,1);const record=[...disk.values()][0];assert.equal(record.value.paused.requestId,ID);assert.ok(!JSON.stringify(record).includes('private partial'));assert.ok(!JSON.stringify(record).includes('secret detail'));
  const statuses=[{state:'DISPATCHING'},null,{state:'SUCCEEDED'},{state:'UNRESOLVED'},{state:'FAILED',operation:'flow_speak'},{state:'FAILED',request_id:'22222222-2222-4222-8222-222222222222'}];
  let reads=0;
  for(const status of statuses){
    a.clearLongCheckpoints();
    await assert.rejects(a.generateArtifact({...opts,lookupRequestStatus:async({requestId,signal})=>{reads++;assert.equal(requestId,ID);assert.ok(signal);return status&&{request_id:ID,operation:'flow_chat',...status};},stream:async()=>assert.fail('no provider dispatch while unresolved')}),e=>['pending','unconfirmed','terminal-uncertain'].includes(e.deckRecovery));
    assert.equal(disk.size,1);assert.equal([...disk.values()][0].value.resumes,0);
  }
  assert.equal(reads,statuses.length);
  const firsts=[];a.clearLongCheckpoints();
  const result=await a.generateArtifact({...opts,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:failure}),stream:async p=>{firsts.push(JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]).slideRange[0]);return fixture(p);}});
  assert.equal(firsts[0],11);assert.equal(result.card.slides.length,120);assert.equal(disk.size,0);
 }
});
test('known quota and auth pause preserve validated work and permit bounded explicit retry; exhausted is retained',async()=>{
 for(const status of [401,429]){
  a.clearLongCheckpoints();const disk=new Map(),checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
  const opts={format:'pptx',prompt,resumeScope:'a/chat',currentScope:()=> 'a/chat',checkpointStore,store:{create:async()=>assert.fail('must not publish incomplete')}};
  let calls=0;const stream=async p=>{if(++calls>1)throw Object.assign(Error('fixture'),{status});return fixture(p);};
  await assert.rejects(a.generateArtifact({...opts,stream}),e=>e.deckRecovery===(status===401?'auth':'quota')&&e.resumeParts===1);
  assert.equal(calls,2);
  for(let i=0;i<2;i++){
    a.clearLongCheckpoints();await assert.rejects(a.generateArtifact({...opts,stream,lookupRequestStatus:async()=>assert.fail('no lookup needed')}));assert.equal(disk.size,1);
  }
  assert.equal(calls,4);
  a.clearLongCheckpoints();await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('exhausted must not dispatch')}),e=>e.deckRecovery==='exhausted');assert.equal(disk.size,1);
 }
});
test('in-flight durable checkpoint after abrupt process loss is blocked without a verifiable request ID',async()=>{
 a.clearLongCheckpoints();const disk=new Map(),checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const opts={format:'pptx',prompt,resumeScope:'a/chat',currentScope:()=> 'a/chat',checkpointStore,store:{create:async()=>assert.fail('must not publish')}};
 let calls=0,snapshot;
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>{if(++calls>1){snapshot=structuredClone([...disk.entries()][0]);throw Error('unknown outcome');}return fixture(p);}}),e=>e.deckRecovery==='no-id');
 assert.equal(snapshot[1].value.completed,1);assert.equal(snapshot[1].value.paused.requestId,null);
 disk.set(...snapshot);a.clearLongCheckpoints();
 await assert.rejects(a.generateArtifact({...opts,lookupRequestStatus:async()=>assert.fail('no valid ID'),stream:async()=>assert.fail('no provider dispatch')}),e=>e.deckRecovery==='no-id');
 assert.equal(disk.size,1);
});
test('exact masterclass first invalid plan splits once without repeating the full brief, preserves exact topics and count',async()=>{
 const original=require('node:fs').readFileSync(require('node:path').join(__dirname,'fixtures','java-streams-masterclass-user-prompt.txt'),'utf8');
 const spec=a.longPptxSpec('pptx',original),stages=[],successful=[],calls=[];
 const store={create:async(raw,fmt,opts)=>a.parsePlan(raw,fmt,{...opts,trustedPalette:true})};
 const result=await a.generateArtifact({format:'pptx',prompt:original,store,runStage:(label,fn)=>{stages.push(label);return fn();},stream:async p=>{
   const c=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]);calls.push(c);
   assert.equal(c.originalRequest,undefined);assert.ok(c.globalLearningAndDesignBrief.includes('Teaching Methodology'));assert.ok(c.globalLearningAndDesignBrief.includes('Code Presentation'));
   assert.ok(c.globalLearningAndDesignBrief.includes('Technical Accuracy'));assert.ok(!c.globalLearningAndDesignBrief.includes('Final Deliverables'));
   assert.ok(!c.globalLearningAndDesignBrief.includes('Module 12: Hands-On Practice'));
   assert.ok(c.assignedTopics.every(t=>c.groupBrief.includes(t)));
   const [first,last]=c.slideRange;
   if(calls.length===1)return {text:'{"truncated fixture'};
   successful.push(c);
   return {text:JSON.stringify({filename:'fixture.pptx',title:'Java Streams Course',theme:'charcoal',slides:Array.from({length:last-first+1},(_,i)=>({title:'Lesson '+(first+i),body:(c.group+' '+c.assignedTopics.filter((_,j)=>j%(last-first+1)===i).join(' ')+' explanation '+(first+i)).slice(0,220),notes:'Fixture'}))})};
 }});
 assert.equal(result.card.slides.length,125);assert.equal(successful[0].slideRange[0],1);assert.ok(successful[0].slideRange[1]<calls[0].slideRange[1]);
 assert.equal(successful[1].slideRange[1],calls[0].slideRange[1]);assert.equal(stages.filter(n=>n==='Recover first slide group in two smaller groups').length,1);
 assert.deepEqual(successful.flatMap(c=>c.assignedTopics),spec.modules.flatMap(m=>m.topics));
});
test('allowlisted validation diagnostics distinguish missing module, topic, duplicates, count and invalid JSON without raw model text',async()=>{
 for(const [kind,reason] of [[{omit:true},'assigned module heading missing'],[{omitTopics:true},'assigned topic coverage missing'],[{duplicate:true},'duplicate slide content'],[{wrong:true},'assigned slide count mismatch'],[null,'invalid JSON syntax']]){
   const scope='diag/'+reason;let calls=0,saves=0;a.clearLongCheckpoints();
   await assert.rejects(a.generateArtifact({format:'pptx',prompt,resumeScope:scope,currentScope:()=>scope,stream:async p=>{calls++;return kind?fixture(p,kind):{text:'private invalid fixture content'};},store:{create:()=>{saves++;}}}),error=>{
      assert.match(a.artifactExportError(error),new RegExp(reason));assert.ok(!a.artifactExportError(error).includes('private invalid fixture content'));return true;
   });
   assert.equal(calls,3);assert.equal(saves,0);
 }
 a.clearLongCheckpoints();
});
test('a failed split subgroup retains the split budget and validated first half across restart',async()=>{
 a.clearLongCheckpoints();const disk=new Map(),checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const scope='owner/split';const opts={format:'pptx',prompt,resumeScope:scope,currentScope:()=>scope,checkpointStore,store:{create:async(raw,fmt,opts)=>a.parsePlan(raw,fmt,opts)}};
 let calls=0;const stages=[];
 await assert.rejects(a.generateArtifact({...opts,runStage:(label,fn)=>{stages.push(label);return fn();},stream:async p=>fixture(p,{wrong:++calls!==2})}),e=>e.resumeParts===1);
 assert.equal(stages.filter(n=>n==='Recover first slide group in two smaller groups').length,1);
 const saved=[...disk.values()][0].value;assert.equal(saved.splitUsed,true);assert.equal(saved.slides.length,5);assert.equal(saved.queue[0].count,5);
 a.clearLongCheckpoints();let first;
 const result=await a.generateArtifact({...opts,runStage:(label,fn)=>{assert.notEqual(label,'Recover first slide group in two smaller groups');return fn();},stream:async p=>{const c=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]);first??=c.slideRange[0];return fixture(p);}});
 assert.equal(first,6);assert.equal(result.card.slides.length,120);assert.equal(disk.size,0);
});
test('one 150-slide module splits to 16 consistently numbered durable groups and resumes after memory loss',async()=>{
 a.clearLongCheckpoints();const disk=new Map(),checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const request='Create exactly 150 slides in a PowerPoint presentation.\n### Module 1: Foundations\n- Topic one\n- Topic two';
 const opts={format:'pptx',prompt:request,resumeScope:'owner/large-single-module',currentScope:()=> 'owner/large-single-module',checkpointStore,store:{create:async(raw,fmt,opts)=>a.parsePlan(raw,fmt,opts)}};
 let calls=0;
 const response=p=>{
   const c=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]);
   const [first,last]=c.slideRange;
   return {text:JSON.stringify({filename:'fixture.pptx',title:'Fixture',theme:'forest',slides:Array.from({length:last-first+1},(_,i)=>({title:'Lesson '+(first+i),body:c.group+(i===0?' '+c.assignedTopics.join(' '):'')+' explanation '+(first+i),notes:''}))})};
 };
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>{calls++;if(calls===1)return {text:'invalid'};if(calls===3)throw Object.assign(Error('quota'),{status:429});return response(p);}}),e=>e.resumeParts===1);
 assert.equal(disk.size,1,'checkpoint survives split with 16 segments');
 const saved=[...disk.values()][0].value;
 assert.equal(saved.queue.length,15);assert.deepEqual(saved.queue.map(p=>p.segment),Array.from({length:15},(_,i)=>i+2));assert.ok(saved.queue.every(p=>p.segments===16));
 a.clearLongCheckpoints();const segments=[];
 const result=await a.generateArtifact({...opts,stream:async p=>{const c=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]);segments.push(c.segment);assert.equal(c.segments,16);return response(p);}});
 assert.deepEqual(segments,Array.from({length:15},(_,i)=>i+2));assert.equal(result.card.slides.length,150);assert.equal(disk.size,0);
});
test('known precommit render failure retains completed deck; unknown storage failure cannot replay it',async()=>{
 a.clearLongCheckpoints();const disk=new Map(),checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const opts={format:'pptx',prompt,resumeScope:'owner/render',currentScope:()=> 'owner/render',checkpointStore};
 const failing=a.makeStore({owner:()=> 'owner',render:async()=>{throw Error('local render');}});
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>fixture(p),store:failing}),e=>e.deckRecovery==='render'&&e.resumeParts===12);
 assert.equal(disk.size,1);assert.equal([...disk.values()][0].value.queue.length,0);
 a.clearLongCheckpoints();
 const real=a.makeStore({owner:()=> 'owner'});
 const result=await a.generateArtifact({...opts,stream:async()=>assert.fail('no model replay'),store:real});
 assert.equal(result.card.slideCount,120);assert.equal(disk.size,0);
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>fixture(p),store:{create:async()=>{assert.equal(disk.size,1,'durable checkpoint retained before uncertain publish');assert.equal([...disk.values()][0].value.paused.kind,'publish');throw Object.assign(Error('storage uncertainty'),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});}}}),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
 assert.equal(disk.size,1);a.clearLongCheckpoints();
 await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('no provider replay after uncertain publish'),store:{create:async()=>assert.fail('no duplicate publication')}}),e=>e.deckRecovery==='publication-uncertain');
 assert.equal(disk.size,1);a.clearLongCheckpoints();
});
test('planner instruction UTF-8 cap never clips mandatory schema, safety or retry clauses',async()=>{
 const {CHAT_LIMITS}=require('../gateway-client');
 const prompt='Create a two-slide PowerPoint on Java.';
 const model={filename:'fixture.pptx',title:'Java',theme:'forest',slides:[{title:'One',body:'First example'},{title:'Two',body:'Second example'}]};
 let baseline,dispatches=0,saves=0;
 const store={create:async(raw,fmt)=>{saves++;return a.parsePlan(raw,fmt)}};
 const stream=async params=>{dispatches++;baseline=params.systemInstruction;return {text:JSON.stringify(model)}};
 await a.generateArtifact({format:'pptx',prompt,guidance:'x',stream,store});
 const room=CHAT_LIMITS.systemInstruction-Buffer.byteLength(baseline,'utf8')+1;
 assert.ok(room>2);
 const guidance='é'.repeat(Math.floor(room/2))+'x'.repeat(room%2);
 dispatches=0;saves=0;
 await a.generateArtifact({format:'pptx',prompt,guidance,stream,store});
 assert.equal(dispatches,1);assert.equal(saves,1);assert.equal(Buffer.byteLength(baseline,'utf8'),CHAT_LIMITS.systemInstruction);
 assert.match(baseline,/MANDATORY DECK LENGTH: Exactly 2 slides/);assert.match(baseline,/Close every array and object\.$/);assert.match(baseline,/Do not claim a file was produced/);
 dispatches=0;saves=0;
 await assert.rejects(a.generateArtifact({format:'pptx',prompt,guidance:guidance+'é',stream,store}),err=>err.code==='FLOW_ARTIFACT_SOURCE_LIMIT'&&err.documentReason==='guidanceLimit'&&/Shorten the selected skill guidance/.test(a.artifactExportError(err)));
 assert.equal(dispatches,0);assert.equal(saves,0);
 // Even a first response validated as malformed cannot trigger a retry whose
 // added recovery contract no longer fits the exact UTF-8 limit.
 dispatches=0;saves=0;
 await assert.rejects(a.generateArtifact({format:'pptx',prompt,guidance,stream:async()=>{dispatches++;return {text:'malformed fixture'};},store}),err=>err.documentReason==='guidanceLimit');
 assert.equal(dispatches,1);assert.equal(saves,0);
});
test('one bad visual repairs only that slide while preserving valid siblings',async()=>{
 let calls=0;
 const result=await a.generateArtifact({format:'pptx',prompt,stream:async p=>{
   calls++;
   if(calls===2){
     const context=JSON.parse(p.text.split('\n')[0]);
     assert.deepEqual(context.slideRange,[3,3]);assert.equal(context.siblingTitles.length,9);
     return {text:JSON.stringify({filename:'Patch.pptx',title:'Patch',theme:'forest',slides:[{title:'Repaired',body:'The third concept'}]})};
   }
   const response=fixture(p);
   if(calls===1){
     const plan=JSON.parse(response.text);
     plan.slides[2].visual={kind:'unknown'};response.text=JSON.stringify(plan);
   }
   return response;
 },store:{create:async raw=>a.parsePlan(raw,'pptx',{assembledDeck:true})}});
 assert.equal(calls,13);
 assert.equal(result.card.slides.length,120);
 assert.deepEqual(result.card.slides.slice(0,4).map(s=>s.title),['Topic 1','Topic 2','Repaired','Topic 4']);
});

test('parallel slide synthesis uses stable ordinal ranges, durable receipts, and one native assembled file',async()=>{
 a.clearLongCheckpoints();
 const scope='deck-wave-owner/chat',disk=new Map(),calls=[],finished=[];let workers=0,max=0,published=0;
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const store=a.makeStore({owner:()=>'fixture'});
 const result=await a.generateArtifact({format:'pptx',prompt,artifactConcurrency:2,resumeScope:scope,currentScope:()=>scope,checkpointStore,
  store:{create:async(...args)=>{published++;return store.create(...args);}},
  stream:async p=>{
   const first=JSON.parse(p.text.split('\n')[0]).slideRange[0];calls.push(first);max=Math.max(max,++workers);
   if(first===11||first===21)assert.equal([...disk.values()][0].value.wave.length,2);
   await new Promise(r=>setTimeout(r,first===11?35:5));workers--;finished.push(first);return fixture(p);
  }});
 assert.equal(max,2);assert.equal(result.orchestratorMetrics.maxConcurrentCalls,2);assert.deepEqual(calls,Array.from({length:12},(_,i)=>10*i+1));
 assert.ok(finished.indexOf(21)<finished.indexOf(11));assert.equal(published,1);assert.equal(result.card.slideCount,120);assert.equal(disk.size,0);
 const bytes=(await store.read(result.card.id)).bytes,zip=await JSZip.loadAsync(bytes);
 assert.equal(Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).length,120);
 assert.match(await zip.file('ppt/slides/slide21.xml').async('string'),/Topic 21/);
});
test('deck worker uncertainty never replays a validated sibling or writes a partial presentation',async()=>{
 a.clearLongCheckpoints();
 const disk=new Map(),scope='deck-wave-owner/chat',ID='11111111-1111-4111-8111-111111111111',calls=[];let published=0;
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const opts={format:'pptx',prompt,artifactConcurrency:2,adaptiveWorkerRecovery:true,resumeScope:scope,currentScope:()=>scope,checkpointStore,
 store:{create:async(raw,fmt,opts)=>{published++;return a.parsePlan(raw,fmt,opts);}}};
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>{
  const first=JSON.parse(p.text.split('\n')[0]).slideRange[0];calls.push(first);
  if(first===11){await new Promise(r=>setTimeout(r,20));throw Object.assign(Error('provider diagnostic'),{code:'OUTCOME_UNKNOWN',requestId:ID,state:'DISPATCHING'});}
  return fixture(p);
 }}),e=>e.deckRecovery==='ambiguous');
 assert.deepEqual(calls,[1,11,21]);assert.equal(published,0);
 const wave=[...disk.values()][0].value.wave;assert.equal(wave[0].pause.requestId,ID);assert.equal(wave[1].state,'validated');
 for(let probe=0;probe<3;probe++){
   a.clearLongCheckpoints();
   await assert.rejects(a.generateArtifact({...opts,resumeOnly:true,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'DISPATCHING'}),stream:async()=>assert.fail('no replay')}),e=>e.deckRecovery==='pending');
   assert.equal([...disk.values()][0].value.resumes,0,'read-only status checks must not exhaust worker recovery');
 }
 a.clearLongCheckpoints();calls.length=0;
 const result=await a.generateArtifact({...opts,resumeOnly:true,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'FAILED'}),stream:async p=>{
  calls.push(JSON.parse(p.text.split('\n')[0]).slideRange[0]);return fixture(p);
 }});
 assert.equal(calls[0],11);assert.ok(!calls.includes(21));assert.ok(!calls.includes(1));assert.equal(calls.length,10);
 assert.equal(result.card.slides.length,120);assert.equal(published,1);assert.equal(disk.size,0);
});


test('outline is retried once after a known terminal provider interruption, not after uncertain delivery',async()=>{
 const request='Create a PowerPoint presentation with exactly 100 slides about Java. Use a forest theme.';
 let outlineCalls=0;
 const result=await a.generateArtifact({format:'pptx',prompt:request,store:{create:async(raw,fmt,opts)=>a.parsePlan(raw,fmt,opts)},stream:async p=>{
  const context=JSON.parse(p.text.split('\n')[0]);
  if(context.groups){
   if(++outlineCalls===1)throw Object.assign(Error('terminal'),{code:'PROVIDER_INTERRUPTED'});
   return {text:JSON.stringify({title:'Java course',parts:Array.from({length:context.groups},(_,i)=>({heading:'Java topic '+i,detail:'Details '+i}))})};
  }
  return fixture(p);
 }});
 assert.equal(outlineCalls,2);assert.equal(result.card.slides.length,100);
});
test('a cross-worker duplicate slide triggers repair of only the offending group before merge',async()=>{
 a.clearLongCheckpoints();
 const scope='duplicate-wave-owner/chat',disk=new Map(),calls=[];
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 let secondAttempt=0;
 const result=await a.generateArtifact({format:'pptx',prompt,artifactConcurrency:2,resumeScope:scope,currentScope:()=>scope,checkpointStore,
  store:{create:async(raw,fmt,opts)=>a.parsePlan(raw,fmt,opts)},stream:async p=>{
   const context=JSON.parse(p.text.split('\n')[0]),first=context.slideRange[0];calls.push(first);
   const response=fixture(p);
   if(first===11||first===21&&++secondAttempt===1){
    const raw=JSON.parse(response.text);raw.slides[0]={title:'Shared concept',body:'Repeated across workers',notes:'Fixture'};raw.slides[1].body=(raw.slides[1].body+' '+context.group+' '+context.assignedTopics.join(' ')).slice(0,220);response.text=JSON.stringify(raw);
   }
   return response;
  }});
 assert.equal(calls.filter(n=>n===11).length,1);assert.equal(calls.filter(n=>n===21).length,2);
 assert.equal(result.card.slides.filter(s=>s.title==='Shared concept').length,1);
 assert.equal(result.card.slides.length,120);assert.equal(disk.size,0);
});
test('Bug E: exactPptxSlideCount handles space-separated and descriptive modifiers without matching ranges',()=>{
 assert.equal(a.exactPptxSlideCount('Create a 2 slide deck on testing'),2);
 assert.equal(a.exactPptxSlideCount('Create a 2-slide study deck on Java'),2);
 assert.equal(a.exactPptxSlideCount('Create a 5-slide AI news presentation'),5);
 assert.equal(a.exactPptxSlideCount('Create a 3-5 slide deck on testing'),null);
 assert.equal(a.exactPptxSlideCount('Create about 5 slide deck on testing'),null);
 assert.equal(a.exactPptxSlideCount('Create at least 2 slide presentation on testing'),null);
});
test('Bug E: semantic topicCovered accepts reordered/pluralized visible text and rejects notes-only or missing numeric tokens',()=>{
 assert.equal(a.topicCovered('Python 3.13 release notes','release note for python 3 13',''),true);
 assert.equal(a.topicCovered('Python 3.13 release notes','release note for python 3 12',''),false);
 assert.equal(a.topicCovered('stream pipelines','unrelated slide body','stream pipelines'),false);
});
test('Bug E: isolatedSlideFailures repairs up to 3 defective slides keeping valid siblings untouched',()=>{
 const context={slideRange:[1,10]};
 const deck={filename:'Fix.pptx',title:'Fix',theme:'forest',slides:Array.from({length:10},(_,i)=>({title:'Slide '+(i+1),body:'Valid '+i}))};
 deck.slides[1].visual={kind:'unknown'};
 deck.slides[4].visual={kind:'unknown'};
 const req=JSON.stringify(context)+'\nPrompt';
 const found=a.isolatedSlideFailures(JSON.stringify(deck),10,req);
 assert.ok(found);
 assert.deepEqual(found.indices,[1,4]);
 assert.equal(JSON.parse(found.text.split('\n')[0]).siblingTitles.length,8);
 deck.slides[6].visual={kind:'unknown'};
 deck.slides[8].visual={kind:'unknown'};
 assert.equal(a.isolatedSlideFailures(JSON.stringify(deck),10,req),null,'more than 3 bad slides cannot use compact patch');
});
test('Bug E: validateLongDeckCheckpoint rejects cross-sibling duplicate slides inside saved wave',async()=>{
 a.clearLongCheckpoints();
 const disk=new Map();
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const opts={format:'pptx',prompt,resumeScope:'dup-wave-cp',currentScope:()=> 'dup-wave-cp',checkpointStore,store:{create:async()=>assert.fail('must not publish')}};
 let calls=0;
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>fixture(p,{wrong:++calls>1})}),e=>e.resumeParts===1);
 const [key,record]=[...disk.entries()][0];
 const q0=record.value.queue[0],q1=record.value.queue[1];
 const dupSlide={title:'Dup across siblings',body:'Identical content '+q0.heading+' '+q1.heading+' '+q0.topics.join(' ')+' '+q1.topics.join(' '),notes:''};
 const makeGroup=q=>({filename:'g.pptx',title:'Technical Course',theme:record.value.theme,slides:[dupSlide,...Array.from({length:q.count-1},(_,i)=>({title:'Unique '+q.heading+' '+i,body:'Body '+q.heading+' '+i}))]});
 record.value.wave=[
  {key:q0.heading+':1',state:'validated',result:{card:makeGroup(q0),usage:null}},
  {key:q1.heading+':1',state:'validated',result:{card:makeGroup(q1),usage:null}},
 ];
 disk.set(key,record);
 a.clearLongCheckpoints();
 await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('corrupt duplicate wave must fail closed')}),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
 a.clearLongCheckpoints();
});

test('four-worker adaptive PPTX repair preserves only failed group and final 120 editable slides',async()=>{
 a.clearLongCheckpoints();const scope='adaptive-deck/chat',disk=new Map(),calls=new Map();let active=0,max=0,publishes=0;
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const store=a.makeStore({owner:()=> 'adaptive-deck'});
 const result=await a.generateArtifact({format:'pptx',prompt:prompt.replace('Target approximately 100-140 slides.','Exactly 120 slides.'),artifactConcurrency:4,adaptiveWorkerRecovery:true,resumeScope:scope,currentScope:()=>scope,checkpointStore,
  store:{create:async(...args)=>{publishes++;return store.create(...args);}},
  stream:async p=>{
   const first=JSON.parse(p.text.split('\n')[0]).slideRange[0],count=(calls.get(first)||0)+1;calls.set(first,count);max=Math.max(max,++active);
   await new Promise(r=>setTimeout(r,first===11?20:5));active--;
   if(first===11&&count<=2)return {text:'{invalid json'};
   if(first===11&&count===3){
    assert.match(p.text,/ADAPTIVE REPAIR/);
    const wave=[...disk.values()][0].value.wave;assert.ok(wave[0].repairUsed&&wave[0].state==='paused');assert.ok(wave.slice(1).every(r=>r.state==='validated'));
   }
   return fixture(p);
  }});
 assert.equal(max,4);assert.equal(result.orchestratorMetrics.maxConcurrentCalls,4);assert.equal(calls.get(11),3);
 for(const [first,n]of calls)if(first!==11)assert.equal(n,1,first);
 assert.equal(calls.size,12);assert.equal(publishes,1);assert.equal(result.card.slideCount,120);assert.equal(disk.size,0);
 const zip=await JSZip.loadAsync((await store.read(result.card.id)).bytes);assert.equal(Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).length,120);
 assert.match(await zip.file('ppt/slides/slide120.xml').async('string'),/Topic 120/);
});

test('count-free detailed structured presentation uses internal group budget and no requestedRange',async()=>{
 const request='Create a detailed PowerPoint presentation.\n'+Array.from({length:6},(_,i)=>'### Module '+(i+1)+': Subject '+(i+1)+'\n- Specific methods and concepts '+(i+1)+'\n- Explanation and practice '+(i+1)).join('\n\n');
 const spec=a.longPptxSpec('pptx',request);assert.equal(spec.inferred,true);assert.equal(spec.target,24);assert.equal(spec.parts,6);
 assert.equal(a.longPptxSpec('pptx',request.replace('detailed','short')),null);assert.equal(a.longPptxSpec('pptx',request.replace('detailed','detailed 6-slide')),null);
 const store=a.makeStore({owner:()=> 'inferred-pptx'});let calls=0;
 const result=await a.generateArtifact({format:'pptx',prompt:request,store,stream:async p=>{calls++;return fixture(p);}});
 assert.equal(calls,6);assert.equal(result.card.slideCount,24);assert.equal(result.longPptx.requestedRange,undefined);assert.ok((await store.read(result.card.id)).bytes.length>0);
});
