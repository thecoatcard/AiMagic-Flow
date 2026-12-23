const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises');
const a=require('../chat-artifacts');
const exact='Create a detailed 15\u201320 page PDF on Java covering core Java, OOP, collections, exceptions, generics, multithreading, streams, JVM internals. Use code examples and interview questions.';
const topics=['core Java','OOP','collections','exceptions','generics','multithreading','streams','JVM internals'];
const makeText=(topic,minimum)=>Array.from({length:Math.ceil(minimum/19)},(_,i)=>topic+' example '+i+': Java programs illustrate behavior through a clear worked example with accurate method signatures, expected output and explanation.').join(' ');
function partPlan(args,{omit=false,short=false}={}){
  const task=JSON.parse(args.text.split('\n')[0]);
  const assigned=omit?task.assignedTopics.slice(0,1):task.assignedTopics;
  const sections=assigned.map((topic,i)=>{
    const body=(short?'Too short':makeText(topic,Math.ceil(task.approximateWordTarget/assigned.length))).split(/\s+/);
    const paragraphs=Array.from({length:Math.ceil(body.length/180)},(_,i)=>body.slice(i*180,(i+1)*180).join(' '));
    return {heading:topic,paragraphs:['TOPIC-MARKER-'+topics.indexOf(topic),...paragraphs,'\u0060\u0060\u0060java\npublic class Sample {\n    public static void main(String[] args) { System.out.println("Hello"); }\n}\n\u0060\u0060\u0060'],bullets:['Interview question: explain '+topic]};
  });
  return {filename:'Java.pdf',title:'Java study notes',sections};
}
test('only explicit long PDF/DOCX page targets invoke the staged planner',()=>{
  const spec=a.longDocumentSpec('pdf',exact);
  assert.deepEqual(spec.topics,topics);assert.deepEqual([spec.min,spec.max,spec.parts],[15,20,4]);
  assert.equal(a.longDocumentSpec('docx','Write a 12-page Word document about CSS').parts,3);
  assert.equal(a.longDocumentSpec('pptx',exact),null);
  assert.equal(a.longDocumentSpec('pdf','Explain Java in PDF'),null);
  assert.equal(a.longDocumentSpec('pdf','Make a 2 page PDF about Java'),null);
  assert.throws(()=>a.longDocumentSpec('pdf','Create 100 pages PDF'),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
});
test('explicit Java 15–20 page curriculum uses four independent validated calls, one final PDF and honest progress',async()=>{
  const assigned=[],stages=[];let saves=0,finalPlan;
  const store=a.makeStore({owner:()=> 'fixture'});
  const result=await a.generateArtifact({format:'pdf',prompt:exact,guidance:'Use headings and educational examples.',
    history:[{role:'model',text:'Unrelated past answer'}],stream:async args=>{
      assert.equal(args.responseFormat,'json');assert.deepEqual(args.tools,[]);assert.deepEqual(args.history,[]);
      assert.match(args.systemInstruction,/educational examples/);
      const task=JSON.parse(args.text.split('\n')[0]);assigned.push(...task.assignedTopics);
      return {text:JSON.stringify(partPlan(args)),usage:{input_tokens:100,output_tokens:1000}};
    },store:{create:async(raw,ext,opts)=>{saves++;finalPlan=a.parsePlan(raw,ext);return store.create(raw,ext,opts)}},
    runStage:async(label,fn)=>{stages.push(label);return fn()}});
  assert.deepEqual(assigned,topics);assert.equal(saves,1);
  assert.equal(result.longDocument.parts,4);assert.deepEqual(result.longDocument.targetPages,[15,20]);
  assert.ok(result.longDocument.words>=3600);assert.deepEqual(result.usage,{input_tokens:400,output_tokens:4000});
  assert.deepEqual(finalPlan.sections.map(s=>s.heading),topics);
  assert.deepEqual(stages,['Write document part 1 of 4','Write document part 2 of 4','Write document part 3 of 4','Write document part 4 of 4','Render complete long document']);
  const file=await store.read(result.card.id);assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');
  if(process.env.FLOW_LONG_DOC_FIXTURE)await fs.writeFile(process.env.FLOW_LONG_DOC_FIXTURE,file.bytes);
});
test('missing assigned topic or insufficient body retries once; repeated provider failure or cancellation saves no partial document',async()=>{
  const base={prompt:exact,format:'pdf'};
  for(const failure of ['omitted-topic','short-body','interrupted','unknown','cancelled']){
    let calls=0,saves=0;const controller=new AbortController();
    const stream=async args=>{
      calls++;
      if(calls===1)return {text:JSON.stringify(partPlan(args))}; // earlier group succeeds
      if(failure==='cancelled'){controller.abort();return {aborted:true,text:''};}
      if(failure==='interrupted')throw Object.assign(Error('explicit interruption'),{code:'PROVIDER_INTERRUPTED'});
      if(failure==='unknown')throw Object.assign(Error('unknown outcome'),{code:'OUTCOME_UNKNOWN'});
      return {text:JSON.stringify(partPlan(args,{omit:failure==='omitted-topic',short:failure==='short-body'}))};
    };
    const work=a.generateArtifact({...base,signal:controller.signal,stream,store:{create:async()=>{saves++;}}});
    if(failure==='cancelled')assert.equal(await work,null);
    else await assert.rejects(work,{code:failure==='interrupted'?'FLOW_ARTIFACT_GATEWAY_INTERRUPTED':failure==='unknown'?'FLOW_ARTIFACT_GATEWAY_FAILED':'FLOW_ARTIFACT_PLAN_INVALID'});
    assert.equal(saves,0);assert.equal(calls,['unknown','cancelled'].includes(failure)?2:3,failure);
  }
});
test('generic long request uses one validated outline; small document keeps the original single request',async()=>{
  let outlines=0,parts=0,saves=0;
  const result=await a.generateArtifact({format:'pdf',prompt:'Create a 10-page PDF on climate adaptation.',stream:async args=>{
    if(args.systemInstruction.startsWith('Create ONLY a compact JSON outline')){
      outlines++;return{text:JSON.stringify({title:'Climate adaptation',parts:[{heading:'Risk',topics:['Risk assessment']},{heading:'Solutions',topics:['Adaptation solutions']}]})};
    }
    parts++;return{text:JSON.stringify(partPlan(args))};
  },store:{create:async(raw,ext)=>{saves++;assert.equal(a.parsePlan(raw,ext).sections.length,2);return{id:'ok'}}}});
  assert.equal(outlines,1);assert.equal(parts,2);assert.equal(saves,1);assert.equal(result.longDocument.parts,2);
  let small=0;
  const smallResult=await a.generateArtifact({format:'pdf',prompt:'Create a 2-page brief PDF on Java.',stream:async()=>{small++;return{text:JSON.stringify({filename:'Brief.pdf',title:'Brief',sections:[{heading:'Java',paragraphs:['A brief note.']}]})}},store:{create:async()=>({id:'small'})}});
  assert.equal(small,1);assert.equal(smallResult.longDocument,undefined);
});

test('PDF-only linear diagrams are optional, strictly bounded text data; DOCX rejects the field',()=>{
  const base={filename:'Study.pdf',title:'Flow',sections:[{heading:'JVM',diagrams:[{title:'Execution flow',steps:['Source','Compiler','Bytecode','JVM']}]}]};
  const plan=a.parsePlan(JSON.stringify(base),'pdf');assert.deepEqual(plan.sections[0].diagrams,base.sections[0].diagrams);
  const plain={filename:'Study.pdf',title:'Plain',sections:[{heading:'Notes',bullets:['Concise bullet']}]};
  assert.deepEqual(a.parsePlan(JSON.stringify(plain),'pdf').sections[0].diagrams,[]);
  const invalid=[
    {title:'Short',steps:['One','Two']},
    {title:'Long',steps:Array.from({length:9},(_,i)=>String(i))},
    {title:'Injected',steps:['One','Two','Three'],svg:'<svg/>'},
    {title:'Bad step',steps:['One','Two','x'.repeat(181)]}
  ];
  for(const diagram of invalid)assert.throws(()=>a.parsePlan(JSON.stringify({...base,sections:[{heading:'JVM',diagrams:[diagram]}]}),'pdf'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
  assert.throws(()=>a.parsePlan(JSON.stringify({...base,sections:[{heading:'JVM',diagrams:Array(3).fill(base.sections[0].diagrams[0])}]}),'pdf'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
  assert.throws(()=>a.parsePlan(JSON.stringify({...base,filename:'Study.docx'}),'docx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
});
