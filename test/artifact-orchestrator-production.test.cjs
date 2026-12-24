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
  await assert.rejects(a.generateArtifact({...opts,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'DISPATCHING'}),stream:async()=>assert.fail('no replay')}),e=>e.documentRecovery==='pending');
  assert.equal(publishes,0);
  a.clearLongCheckpoints();
  const groups=[];
  const result=await a.generateArtifact({...opts,lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'FAILED'}),stream:async p=>{groups.push(JSON.parse(p.text.split('\n')[0]).assignedTopics);return documentResponse(p);}});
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
