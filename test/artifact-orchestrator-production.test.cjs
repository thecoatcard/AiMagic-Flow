'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const orchestrator=require('../artifact-orchestrator');
const realRun=orchestrator.runArtifactPlan,graphs=[];
orchestrator.runArtifactPlan=async function(options){
  graphs.push(structuredClone(options.plan));
  return realRun(options);
};
const a=require('../chat-artifacts');
const prompt='Create a 10-page PDF covering weather basics, climate models, coastal risks, adaptation planning.';
function documentResponse(params,{missing=false}={}){
  assert.deepEqual(params.tools,[]);
  assert.deepEqual(params.history,[]);
  const task=JSON.parse(params.text.split('\n')[0]);
  const topics=missing?task.assignedTopics.slice(0,1):task.assignedTopics;
  return {text:JSON.stringify({filename:'Notes.pdf',title:'Weather and climate',sections:topics.map(topic=>{
    const body=Array.from({length:Math.ceil(task.approximateWordTarget/topics.length/14)},(_,i)=>topic+' case '+i+' considers the observed conditions, relevant variables, analysis method, expected outcome and limitation.').join(' ');
    const words=body.split(' ');
    return {heading:topic,paragraphs:Array.from({length:Math.ceil(words.length/130)},(_,i)=>words.slice(i*130,(i+1)*130).join(' '))};
  })}),usage:{inputTokens:1,outputTokens:2}};
}
test('production generateArtifact invokes the real bounded task runner with model-assigned scope and measured retry count',async()=>{
  graphs.length=0;
  let modelCalls=0,partCalls=0,publishes=0;
  const result=await a.generateArtifact({format:'pdf',prompt:'Create a 10-page PDF about climate adaptation.',store:{create:async(raw,ext)=>{publishes++;return a.parsePlan(raw,ext);}},stream:async p=>{
    modelCalls++;
    if(p.systemInstruction.startsWith('Create ONLY a compact JSON outline'))return {text:JSON.stringify({title:'Climate adaptation',parts:[{heading:'Risk',topics:['Risk assessment','Climate hazards']},{heading:'Solutions',topics:['Adaptation approaches','Resilience']}]})};
    return documentResponse(p,{missing:++partCalls===1});
  }});
  assert.equal(graphs.length,1);
  assert.deepEqual(graphs[0].tasks.map(t=>t.scope.topics),[['Risk assessment','Climate hazards'],['Adaptation approaches','Resilience']]);
  assert.deepEqual(graphs[0].tasks.map(t=>t.dependsOn),[[],['group-0']]);
  assert.equal(result.orchestratorMetrics.calls,modelCalls);
  assert.equal(result.orchestratorMetrics.retries,1);
  assert.equal(result.orchestratorMetrics.repairs,1);
  assert.equal(publishes,1);
  assert.deepEqual(result.card.sections.map(s=>s.heading),['Risk assessment','Climate hazards','Adaptation approaches','Resilience']);
});
test('durable document checkpoint never replays unresolved prior provider outcome; proven failure resumes only missing graph task',async()=>{
  a.clearLongCheckpoints();
  const disk=new Map(),scope='doc-owner/chat',ID='11111111-1111-4111-8111-111111111111';
  const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
  let calls=0,publishes=0;
  const opts={format:'pdf',prompt,resumeScope:scope,currentScope:()=>scope,checkpointStore,store:{create:async(raw,ext)=>{publishes++;return a.parsePlan(raw,ext);}}};
  await assert.rejects(a.generateArtifact({...opts,stream:async p=>{
    if(++calls>1)throw Object.assign(Error('private provider diagnostic'),{code:'OUTCOME_UNKNOWN',requestId:ID,state:'DISPATCHING',partialText:'private partial'});
    return documentResponse(p);
  }}),e=>e.documentRecovery==='ambiguous'&&e.resumeParts===1);
  assert.equal(calls,2);assert.equal(publishes,0);assert.equal(disk.size,1);
  assert.equal([...disk.values()][0].completed.state.paused.requestId,ID);
  assert.doesNotMatch(JSON.stringify([...disk.values()]),/private provider diagnostic|private partial/);
  a.clearLongCheckpoints();
  await assert.rejects(a.generateArtifact({...opts,resumeOnly:true,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'DISPATCHING'}),stream:async()=>assert.fail('no replay')}),e=>e.documentRecovery==='pending');
  assert.equal(publishes,0);
  a.clearLongCheckpoints();
  const groups=[];
  const result=await a.generateArtifact({...opts,resumeOnly:true,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'FAILED'}),stream:async p=>{groups.push(JSON.parse(p.text.split('\n')[0]).assignedTopics);return documentResponse(p);}});
  assert.equal(result.longDocument.resumedParts,1);assert.equal(groups.length,1);assert.equal(result.orchestratorMetrics.calls,1);
  assert.equal(publishes,1);assert.equal(disk.size,0);
});
test('ordinary two-slide deck keeps one-shot path with no orchestration graph',async()=>{
  graphs.length=0;let calls=0;
  const result=await a.generateArtifact({format:'pptx',prompt:'Create exactly two slides on weather',store:{create:async(raw,ext)=>a.parsePlan(raw,ext)},stream:async()=>{calls++;return{text:JSON.stringify({filename:'Weather.pptx',title:'Weather',slides:[{title:'Forecast',body:'Basic observations'},{title:'Rain',body:'Estimate precipitation'}]})};}});
  assert.equal(calls,1);assert.equal(graphs.length,0);assert.equal(result.card.slides.length,2);
});
test('public evidence preserves only valid publisher and publication timestamp metadata',()=>{
  const [valid,invalid]=a.publicEvidence([{title:'Reported article',publisher:'Fixture Press',publishedAt:'2025-12-24T00:00:00Z',snippet:'Fixture',url:'https://example.org/story'},{title:'Uncertain article',publisher:'Fixture',publishedAt:'not a date',snippet:'Fixture',url:'https://example.org/other'}]);
  assert.equal(valid.publishedAt,'2025-12-24T00:00:00Z');assert.equal(valid.publisher,'Fixture Press');assert.equal(invalid.publishedAt,undefined);
});
test('a malformed final document group splits without replaying valid sections',async()=>{
  for(const truncated of [false,true]){
    const groups=[],stages=[];
    const result=await a.generateArtifact({format:'pdf',prompt,store:{create:async(raw,ext)=>a.parsePlan(raw,ext)},
      runStage:(label,fn)=>{stages.push(label);return fn();},
      stream:async p=>{
        const part=JSON.parse(p.text.split('\n')[0]);
        groups.push(part.assignedTopics);
        if(part.currentPart===2&&part.assignedTopics.length>1)return {text:'{"sections":[',truncated};
        return documentResponse(p);
      }});
    assert.deepEqual(groups.map(g=>g.length),[2,2,2,1,1]);
    assert.deepEqual(result.card.sections.map(s=>s.heading),[...groups[0],...groups[1]]);
    assert.ok(stages.includes('Recover document part 2 in two smaller groups'));
  }
});

test('explicit checkpoint resume never becomes fresh generation if checkpoint is unavailable or belongs to another scope',async()=>{
  a.clearLongCheckpoints();
  const disk=new Map(),scope='owner-one/chat-one';
  const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
  const opts={resumeOnly:true,resumeScope:scope,currentScope:()=>scope,checkpointStore,store:{create:async()=>assert.fail('no publication')},stream:async()=>assert.fail('no model dispatch')};
  for(const request of [{format:'pdf',prompt},{format:'pptx',prompt:'Create a detailed 100-slide Java masterclass PowerPoint'},{format:'pdf',prompt:'Create one page PDF about Java'}]){
    await assert.rejects(a.generateArtifact({...opts,...request}),e=>e.code==='FLOW_ARTIFACT_RESUME_UNAVAILABLE');
    assert.equal(disk.size,0);
  }
});

test('bounded document workers overlap only after a shared theme is locked and merge in original order',async()=>{
  a.clearLongCheckpoints();
  const disk=new Map(),scope='wave-owner/chat',calls=[],finished=[];let active=0,max=0;
  const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
  const request='Create a 20-page PDF covering weather basics, climate models, coastal risks, adaptation planning, rainfall patterns, ocean currents, storm systems, flood risk.';
  const result=await a.generateArtifact({format:'pdf',prompt:request,artifactConcurrency:2,resumeScope:scope,currentScope:()=>scope,checkpointStore,skipPageTargetCheck:true,
    store:{create:async(raw,ext)=>a.parsePlan(raw,ext)},
    stream:async p=>{
      const part=JSON.parse(p.text.split('\n')[0]).currentPart;
      calls.push(part);max=Math.max(max,++active);
      if(part===2||part===3){
        const saved=[...disk.values()][0].completed.state;
        assert.equal(saved.wave.length,2);
        assert.ok(saved.wave.every(r=>r.state==='paused'),'Both pre-dispatch worker markers durable');
      }
      await new Promise(r=>setTimeout(r,part===2?35:5));
      active--;finished.push(part);return documentResponse(p);
    }});
  assert.equal(max,2);assert.equal(result.orchestratorMetrics.maxConcurrentCalls,2);
  assert.deepEqual(calls,[1,2,3,4]);
  assert.deepEqual(finished,[1,3,2,4]);
  assert.deepEqual(result.card.sections.map(x=>x.heading),['weather basics','climate models','coastal risks','adaptation planning','rainfall patterns','ocean currents','storm systems','flood risk']);
  assert.equal(disk.size,0);
});
test('a successful later document worker survives an earlier unresolved delivery and resumes only the failed group',async()=>{
  a.clearLongCheckpoints();
  const disk=new Map(),scope='wave-owner/chat',ID='11111111-1111-4111-8111-111111111111',calls=[];
  const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
  const request='Create a 20-page PDF covering weather basics, climate models, coastal risks, adaptation planning, rainfall patterns, ocean currents, storm systems, flood risk.';
  const opts={format:'pdf',prompt:request,artifactConcurrency:2,adaptiveWorkerRecovery:true,resumeScope:scope,currentScope:()=>scope,checkpointStore,skipPageTargetCheck:true,
    store:{create:async(raw,ext)=>a.parsePlan(raw,ext)}};
  await assert.rejects(a.generateArtifact({...opts,stream:async p=>{
    const part=JSON.parse(p.text.split('\n')[0]).currentPart;calls.push(part);
    if(part===2){await new Promise(r=>setTimeout(r,20));throw Object.assign(Error('provider diagnostic'),{code:'OUTCOME_UNKNOWN',requestId:ID,state:'DISPATCHING'});}
    return documentResponse(p);
  }}),e=>e.documentRecovery==='ambiguous');
  const wave=[...disk.values()][0].completed.state.wave;
  assert.equal(wave[0].pause.requestId,ID);assert.equal(wave[1].state,'validated');
  assert.deepEqual(calls,[1,2,3]);
  a.clearLongCheckpoints();
  await assert.rejects(a.generateArtifact({...opts,resumeOnly:true,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'DISPATCHING'}),stream:async()=>assert.fail('no replay')}),e=>e.documentRecovery==='pending');
  a.clearLongCheckpoints();calls.length=0;
  const result=await a.generateArtifact({...opts,resumeOnly:true,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'FAILED'}),stream:async p=>{
    calls.push(JSON.parse(p.text.split('\n')[0]).currentPart);return documentResponse(p);
  }});
  assert.deepEqual(calls,[2,4]);assert.equal(result.card.sections.length,8);assert.equal(disk.size,0);
});


test('worker capacity is deliberately serial on old, ambiguous, disabled or malformed discovery',()=>{
 const {artifactConcurrencyFromCapabilities:capacity}=require('../artifact-worker-wave');
 const profile={operation:'flow_chat',kind:'stream',enabled:true,models:['text_fast'],limits:{max_concurrent_requests:2}};
 assert.equal(capacity({operations:[profile]}),2);
 for(const [bound,expected]of [[3,3],[4,4],[99,4]])assert.equal(capacity({operations:[{...profile,limits:{max_concurrent_requests:bound}}]}),expected);
 for(const input of [null,{}, {operations:[{...profile,limits:{}}]}, {operations:[{...profile,enabled:false}]},{operations:[{...profile,models:['different']}]},{operations:[{...profile,limits:{max_concurrent_requests:1}}]},{operations:[{...profile,limits:{max_concurrent_requests:'2'}}]},{operations:[profile,profile]}])assert.equal(capacity(input),1);
});


test('parallel worker persistence failure keeps the initial unresolved durable markers and blocks new dispatch',async()=>{
 a.clearLongCheckpoints();
 const disk=new Map(),scope='failure-owner/chat',request='Create a 20-page PDF covering weather basics, climate models, coastal risks, adaptation planning, rainfall patterns, ocean currents, storm systems, flood risk.';
 let fail=false,calls=0,published=0;
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>{
  if(fail)throw Error('injected write failure');
  disk.set(k,structuredClone(v));
  if(v.completed?.state?.wave?.length===2)fail=true;
 },remove:async k=>disk.delete(k)};
 const opts={format:'pdf',prompt:request,artifactConcurrency:2,resumeScope:scope,currentScope:()=>scope,checkpointStore,store:{create:()=>{published++;}}};
 await assert.rejects(a.generateArtifact({...opts,stream:async p=>{calls++;await new Promise(r=>setTimeout(r,5));return documentResponse(p);}}),e=>e.checkpointBlocked===true);
 assert.equal(calls,3);assert.equal(published,0);assert.equal(disk.size,1);
 assert.deepEqual([...disk.values()][0].completed.state.wave.map(r=>[r.state,r.pause.requestId]),[['paused',null],['paused',null]]);
 fail=false;a.clearLongCheckpoints();
 await assert.rejects(a.generateArtifact({...opts,resumeOnly:true,stream:async()=>assert.fail('unsafe replay')}),e=>e.documentRecovery==='no-id');
 assert.equal(published,0);assert.equal(disk.size,1);
});
test('cancelling in a two-worker document wave does not erase unresolved receipts or publish a partial document',async()=>{
 a.clearLongCheckpoints();
 const disk=new Map(),scope='cancel-owner/chat',ctrl=new AbortController();
 const request='Create a 20-page PDF covering weather basics, climate models, coastal risks, adaptation planning, rainfall patterns, ocean currents, storm systems, flood risk.';
 let calls=0,published=0;
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const opts={format:'pdf',prompt:request,artifactConcurrency:2,resumeScope:scope,currentScope:()=>scope,checkpointStore,store:{create:()=>{published++;}}};
 const result=await a.generateArtifact({...opts,signal:ctrl.signal,stream:async p=>{
  if(++calls===3)ctrl.abort();
  await new Promise(r=>setTimeout(r,5));
  return ctrl.signal.aborted?{aborted:true}:documentResponse(p);
 }});
 assert.equal(result,null);assert.equal(calls,3);assert.equal(published,0);
 assert.equal([...disk.values()][0].completed.state.wave.length,2);
 a.clearLongCheckpoints();
 await assert.rejects(a.generateArtifact({...opts,resumeOnly:true,stream:async()=>assert.fail('unsafe cancelled replay')}),e=>e.documentRecovery==='no-id');
});

const adaptiveRequest='Create a 30-page PDF covering weather basics, climate models, coastal risks, adaptation planning, rainfall patterns, ocean currents, storm systems, flood risk, urban heat, drought planning, wetlands, climate finance.';
function adaptiveFixture(){
 a.clearLongCheckpoints();
 const disk=new Map(),scope='adaptive-bounded-owner/chat',store=a.makeStore({owner:()=> 'adaptive-fixture'});
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const options={format:'pdf',prompt:adaptiveRequest,artifactConcurrency:4,adaptiveWorkerRecovery:true,resumeScope:scope,currentScope:()=>scope,checkpointStore,skipPageTargetCheck:true,store};
 return {disk,store,options,state:()=>[...disk.values()][0]?.completed?.state};
}
test('provider capacity permits four independent workers with one targeted repair and real native PDF validation',async()=>{
 const f=adaptiveFixture(),counts=new Map();let active=0,max=0;
 const result=await a.generateArtifact({...f.options,stream:async p=>{
  const task=JSON.parse(p.text.split('\n')[0]),part=task.currentPart,count=(counts.get(part)||0)+1;
  counts.set(part,count);max=Math.max(max,++active);
  if(part>=2&&part<=5&&count===1){
   assert.equal(f.state().wave.length,4);assert.ok(f.state().wave.every(r=>r.state==='paused'));
  }
  await new Promise(r=>setTimeout(r,part===2?20:8));
  active--;
  if(part===2&&count<=2)return {text:'{invalid json'};
  if(part===2&&count===3){
   assert.match(p.text,/ADAPTIVE REPAIR/);
   const wave=f.state().wave;assert.equal(wave[0].repairUsed,true);assert.equal(wave[0].state,'paused');assert.ok(wave.slice(1).every(r=>r.state==='validated'));
  }else assert.doesNotMatch(p.text,/ADAPTIVE REPAIR/);
  return documentResponse(p);
 }});
 assert.equal(max,4);assert.equal(result.orchestratorMetrics.maxConcurrentCalls,4);assert.ok(result.orchestratorMetrics.repairs>=1);
 assert.equal(counts.get(2),3);for(const [part,n]of counts)if(part!==2)assert.equal(n,1,part);
 assert.equal(counts.size,6);assert.equal(f.disk.size,0);
 const file=await f.store.read(result.card.id);assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');assert.ok(result.card.pageCount>0);
});
test('known repair exhausted retains four-worker siblings and resumes only missing group after memory restart',async()=>{
 const f=adaptiveFixture(),counts=new Map();
 await assert.rejects(a.generateArtifact({...f.options,stream:async p=>{
  const part=JSON.parse(p.text.split('\n')[0]).currentPart;counts.set(part,(counts.get(part)||0)+1);
  if(part===2)return {text:'{invalid json'};return documentResponse(p);
 }}),e=>e.documentRecovery==='retry');
 assert.equal(counts.get(2),3);const wave=f.state().wave;assert.equal(wave[0].repairUsed,true);assert.equal(wave[0].state,'retry');assert.ok(wave.slice(1).every(r=>r.state==='validated'));
 a.clearLongCheckpoints();const calls=[];
 const result=await a.generateArtifact({...f.options,resumeOnly:true,stream:async p=>{const part=JSON.parse(p.text.split('\n')[0]).currentPart;calls.push(part);return documentResponse(p);}});
 assert.deepEqual(calls,[2,6]);assert.equal(f.disk.size,0);assert.ok(result.card.pageCount>0);
});
test('four-worker cancellation retains durable unresolved markers and never starts repair or publication',async()=>{
 const f=adaptiveFixture(),controller=new AbortController();let calls=0,published=0;
 const result=await a.generateArtifact({...f.options,signal:controller.signal,store:{create:()=>{published++;}},stream:async p=>{
  if(++calls===5)controller.abort();
  await new Promise(r=>setTimeout(r,5));return controller.signal.aborted?{aborted:true}:documentResponse(p);
 }});
 assert.equal(result,null);assert.equal(calls,5);assert.equal(published,0);assert.equal(f.state().wave.length,4);assert.ok(f.state().wave.every(r=>r.state==='paused'&&!r.repairUsed));
 a.clearLongCheckpoints();await assert.rejects(a.generateArtifact({...f.options,resumeOnly:true,stream:async()=>assert.fail('unknown cancellation cannot replay')}),e=>e.documentRecovery==='no-id');
});
test('simple PDF remains a single generation even with advertised parallel capacity',async()=>{
 const store=a.makeStore({owner:()=> 'small-fixture'});let calls=0;
 const result=await a.generateArtifact({format:'pdf',prompt:'Create a PDF with a short message saying hello.',artifactConcurrency:4,adaptiveWorkerRecovery:true,store,stream:async p=>{calls++;assert.deepEqual(p.tools,[]);return {text:JSON.stringify({filename:'Hello.pdf',title:'Hello',sections:[{heading:'Message',paragraphs:['Hello!']}]})};}});
 assert.equal(calls,1);assert.equal((await store.read(result.card.id)).bytes.subarray(0,5).toString(),'%PDF-');
});

test('count-free detailed structured documents adapt grouping without fabricating a requested page target',async()=>{
 const request='Create a detailed DOCX study guide covering weather basics, climate models, coastal risks, adaptation planning, rainfall patterns, ocean currents, storm systems, flood risk.';
 const spec=a.longDocumentSpec('docx',request);assert.equal(spec.inferred,true);assert.equal(spec.parts,3);
 assert.equal(a.longDocumentSpec('pdf',request.replace('detailed DOCX','short PDF')),null);
 assert.equal(a.longDocumentSpec('pdf',request.replace('detailed DOCX','detailed 2-page PDF')),null);
 a.clearLongCheckpoints();const disk=new Map(),scope='inferred-docx/chat',store=a.makeStore({owner:()=> 'inferred-docx'});let active=0,peak=0,calls=0;
 const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
 const result=await a.generateArtifact({format:'docx',prompt:request,artifactConcurrency:4,adaptiveWorkerRecovery:true,resumeScope:scope,currentScope:()=>scope,checkpointStore,store,stream:async p=>{
  calls++;peak=Math.max(peak,++active);await new Promise(r=>setTimeout(r,10));active--;
  const response=documentResponse(p),plan=JSON.parse(response.text);plan.filename='Weather-Notes.docx';response.text=JSON.stringify(plan);return response;
 }});
 assert.equal(calls,3);assert.equal(peak,2);assert.equal(result.longDocument.targetPages,undefined);assert.equal(result.longDocument.targetMet,undefined);
 const bytes=(await store.read(result.card.id)).bytes;assert.equal(bytes.subarray(0,2).toString(),'PK');const zip=await require('jszip').loadAsync(bytes);
 assert.ok(zip.file('word/document.xml'));const xml=await zip.file('word/document.xml').async('string');for(const topic of spec.topics)assert.ok(xml.includes(topic),topic);
 assert.equal(disk.size,0);
});
