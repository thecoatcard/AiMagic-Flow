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
  assert.deepEqual(stages,['Write document part 1 of 4','Write document part 2 of 4','Write document part 3 of 4','Write document part 4 of 4','Verify PDF page target before saving','Render complete long document']);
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

test('failed final part checkpoints three validated groups; exact repeat resumes split final part and renders actual complete PDF',async()=>{
  a.clearLongCheckpoints();
  const stages=[],calls=[],store=a.makeStore({owner:()=> 'fixture'});
  let first=true,saves=0;
  const scope='account:session1';
  const base={format:'pdf',prompt:exact,resumeScope:scope,currentScope:()=>scope,
    stream:async args=>{
      const assignment=JSON.parse(args.text.split('\n')[0]).assignedTopics;
      calls.push(assignment);
      if(first&&assignment.includes('streams'))throw Object.assign(Error('interrupted'),{code:'PROVIDER_INTERRUPTED'});
      return{text:JSON.stringify(partPlan(args)),usage:{input_tokens:100,output_tokens:1000}};
    },store:{create:async(raw,ext,opts)=>{saves++;assert.deepEqual(a.parsePlan(raw,ext).sections.map(x=>x.heading),topics);return store.create(raw,ext,opts)}},
    runStage:async(label,fn)=>{stages.push(label);return fn()}
  };
  await assert.rejects(a.generateArtifact(base),error=>{
    assert.equal(error.code,'FLOW_ARTIFACT_GATEWAY_INTERRUPTED');assert.equal(error.resumeParts,3);
    assert.match(a.artifactExportError(error),/Repeat the exact request/);return true;
  });
  assert.equal(saves,0);assert.equal(calls.length,5);
  first=false;calls.length=0;stages.length=0;
  const result=await a.generateArtifact(base);
  assert.deepEqual(calls,[['streams'],['JVM internals']]);assert.equal(saves,1);assert.equal(result.longDocument.resumedParts,3);assert.equal(result.usage,null);
  assert.match(stages[0],/Resume 3 validated/);
  const file=await store.read(result.card.id);assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');
  if(process.env.FLOW_LONG_DOC_RESUME_FIXTURE)await fs.writeFile(process.env.FLOW_LONG_DOC_RESUME_FIXTURE,file.bytes);
  calls.length=0;await a.generateArtifact(base);assert.equal(calls.length,4,'completed checkpoint is consumed');
  a.clearLongCheckpoints();
});
test('invalid and truncated final parts resume only exact scope, format, prompt, and guidance; cancellation clears checkpoint',async()=>{
  for(const fail of ['invalid','truncated']){
    a.clearLongCheckpoints();
    let calls=0,first=true,active='A',saves=0;
    const base={format:'pdf',prompt:exact,guidance:'g',resumeScope:'A',currentScope:()=>active,
      stream:async args=>{
        calls++;const t=JSON.parse(args.text.split('\n')[0]).assignedTopics;
        if(first&&t.includes('streams'))return {text:fail==='invalid'?'not JSON':JSON.stringify(partPlan(args)),truncated:fail==='truncated'};
        return {text:JSON.stringify(partPlan(args))};
      },store:{create:async()=>{saves++;return{id:'ok'}}}};
    await assert.rejects(a.generateArtifact(base),e=>e.resumeParts===3);
    assert.equal(saves,0);first=false;calls=0;active='B';
    await a.generateArtifact({...base,resumeScope:'B'});assert.equal(calls,4);
    active='A';calls=0;await a.generateArtifact({...base,guidance:'changed'});assert.equal(calls,4);
    calls=0;await a.generateArtifact({...base,prompt:exact+' Extra'});assert.equal(calls,4);
    a.clearLongCheckpoints();calls=0;await a.generateArtifact(base);assert.equal(calls,4);
  }
});
test('checkpoint never created for unknown, auth/quota, cancelled or stale scope failures',async()=>{
  for(const error of [{code:'OUTCOME_UNKNOWN'},{status:401},{status:429},{code:'PROVIDER_INTERRUPTED',stale:true},{cancel:true}]){
    a.clearLongCheckpoints();let calls=0,active='A',first=true;
    const ctl=new AbortController();
    const base={format:'pdf',prompt:exact,resumeScope:'A',currentScope:()=>active,signal:ctl.signal,
      stream:async args=>{
        calls++;if(first&&calls>=2){
          if(error.cancel){ctl.abort();return {aborted:true};}
          if(error.stale)active='B';
          throw Object.assign(Error('fixture'),error);
        }
        return {text:JSON.stringify(partPlan(args))};
      },store:{create:async()=>({id:'ok'})}};
    if(error.cancel)assert.equal(await a.generateArtifact(base),null);
    else await assert.rejects(a.generateArtifact(base),e=>!e.resumeParts);
    calls=0;first=false;active='A';await a.generateArtifact({...base,signal:undefined});assert.equal(calls,4);
  }
});

test('checkpointed 8-10 page study guide retains explicit whole-document title, removes only scaffold headings and writes one actual PDF', {skip:process.platform!=='win32'},async()=>{
  a.clearLongCheckpoints();
  const prompt='Create a downloadable 8–10 page PDF titled “Software Testing Study Guide”. Write substantive, non-repetitive beginner-friendly sections on test planning, unit tests, integration tests, end-to-end tests, test data, regression testing, accessibility testing, and reporting defects. Include one small comparison table and one short example code block. Use readable formatting, page numbers, and keep headings with their following text.';
  const scope='pdf-qa-account';
  const store=a.makeStore({owner:()=>scope});
  let fail=true,calls=0,saves=0,finalPlan;
  const topics=a.longDocumentSpec('pdf',prompt).topics;
  assert.equal(topics.length,8);
  const base={format:'pdf',prompt,resumeScope:scope,currentScope:()=>scope,stream:async args=>{
    calls++;
    const task=JSON.parse(args.text.split('\n')[0]);
    if(fail&&task.currentPart===2)throw Object.assign(Error('fixture interruption'),{code:'PROVIDER_INTERRUPTED'});
    const sections=task.assignedTopics.map(topic=>{
      const words=Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/12)},(_,i)=>topic+' practice '+i+' provides an example of a check, assertion, and expected result.').join(' ');
      return {heading:topic,blocks:[{kind:'prose',text:words},{kind:'bullet',text:'Review the expected and actual outcomes.'}]};
    });
    if(task.currentPart===1){
      sections.push({heading:'One Small Comparison Table',blocks:[{kind:'table',headers:['Type','Scope'],rows:[['Unit','Single function'],['Integration','Connected components']]}]});
    }
    if(task.currentPart===2&&task.assignedTopics.includes(topics.at(-1))){
      sections.push({heading:'One Short Example Code Block',blocks:[{kind:'code',language:'python',text:'def test_add():\n    assert 1 + 1 == 2'}]});
    }
    return {text:JSON.stringify({filename:'Part '+task.currentPart+'.pdf',title:'Part '+task.currentPart+': '+task.assignedTopics[0],sections}),usage:{input_tokens:10,output_tokens:100}};
  },store:{create:async(raw,ext,opts)=>{
    saves++;finalPlan=a.parsePlan(raw,ext);assert.deepEqual(opts.targetPages,[8,10]);return store.create(raw,ext,opts);
  }}};
  await assert.rejects(a.generateArtifact(base),error=>error.resumeParts===1);
  assert.equal(saves,0);fail=false;
  const result=await a.generateArtifact(base);
  assert.equal(result.longDocument.resumedParts,1);assert.equal(saves,1);
  assert.equal(result.card.name,'Document-Software Testing Study Guide.pdf');
  assert.equal(finalPlan.title,'Software Testing Study Guide');
  assert.deepEqual(finalPlan.sections.filter(s=>topics.includes(s.heading)).map(s=>s.heading),topics);
  assert.ok(finalPlan.sections.some(s=>s.heading==='Comparison table'&&s.blocks[0].rows.length===2));
  assert.ok(finalPlan.sections.some(s=>s.heading==='Worked example (python)'&&s.blocks[0].text.includes('assert 1 + 1 == 2')));
  const pdf=(await store.read(result.card.id)).bytes;
  const pages=[...pdf.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map(m=>Number(m[1]));
  const pageCount=Math.max(...pages);
  assert.ok(pageCount>=5&&pageCount<=15,'page target exceeded readable tolerance: '+pageCount);
  assert.match(pdf.toString('latin1'),/\/Title/);
  assert.doesNotMatch(pdf.toString('latin1'),/\/Title \(Part 1/);
  assert.match(pdf.toString('latin1'),/Software Testing Study Guide/);
  if(process.env.FLOW_TEST_GUIDE_FIXTURE)await fs.writeFile(process.env.FLOW_TEST_GUIDE_FIXTURE,pdf);
  a.clearLongCheckpoints();
});
test('untitled Java final document cannot inherit a draft part title when each group supplies different local titles',{skip:process.platform!=='win32'},async()=>{
  const store=a.makeStore({owner:()=> 'fixture'});
  const result=await a.generateArtifact({prompt:exact,format:'pdf',stream:async args=>{
    const task=JSON.parse(args.text.split('\n')[0]),plan=partPlan(args);
    plan.title='Part '+task.currentPart+': '+task.assignedTopics.join(' & ');
    return {text:JSON.stringify(plan)};
  },store});
  assert.equal(result.card.name,'Document-Java.pdf');
  const pdf=(await store.read(result.card.id)).bytes;
  assert.match(pdf.toString('latin1'),/\/Title [0-9]+ 0 R/);
  assert.doesNotMatch(pdf.toString('latin1'),/\(Part 1: core Java & OOP\)/);
  const pages=[...pdf.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map(m=>Number(m[1]));
  assert.ok(Math.max(...pages)>=10&&Math.max(...pages)<=25);
});

// The exact signed-in QA wording matters: "sections on", not "covering".
const softwareGuidePrompt='Create a downloadable 8–10 page PDF titled “Software Testing Study Guide”. Write substantive, non-repetitive beginner-friendly sections on test planning, unit tests, integration tests, end-to-end tests, test data, regression testing, accessibility testing, and reporting defects. Include one small comparison table and one short example code block. Use readable formatting, page numbers, and keep headings with their following text.';
const guideTopics=['test planning','unit tests','integration tests','end-to-end tests','test data','regression testing','accessibility testing','reporting defects'];
function guidePlan(args){
  const task=JSON.parse(args.text.split('\n')[0]);
  const sections=task.assignedTopics.map(topic=>{
    const body=Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/17)},(_,i)=>topic+' case '+i+' evaluates the software behavior through a specific input, expected result, and observed result.').join(' ');
    const blocks=[{kind:'prose',text:body},{kind:'bullet',text:'Review the expected and actual outcomes.'}];
    if(topic===guideTopics[0])blocks.push({kind:'table',headers:['Method','Purpose'],rows:[['Unit test','Single unit'],['Integration test','Collaborating units']]});
    if(topic===guideTopics.at(-1))blocks.push({kind:'code',language:'python',text:'def test_add():\n    assert 1 + 1 == 2'});
    return {heading:topic,blocks};
  });
  return {filename:'Guide.pdf',title:'Software Testing Study Guide',sections};
}
test('exact signed-in QA prompt recognizes all eight subject topics and does not promote the formatting checklist',()=>{
  const spec=a.longDocumentSpec('pdf',softwareGuidePrompt);
  assert.deepEqual(spec.topics,guideTopics);
  assert.equal(spec.parts,2);assert.deepEqual([spec.min,spec.max],[8,10]);
  assert.deepEqual(a.longDocumentSpec('pdf','Create a 10-page guide covering collections, exceptions, concurrency. Include one small comparison table and one short example code block.').topics,['collections','exceptions','concurrency']);
  assert.deepEqual(a.longDocumentSpec('pdf','Create a 10-page PDF on Java. Include one small comparison table and one short example code block.').topics,[]);
  assert.deepEqual(a.longDocumentSpec('pdf','Create a 10-page PDF about database design. Include table normalization, indexing, and transaction isolation.').topics,['table normalization','indexing','transaction isolation']);
  assert.deepEqual(a.longDocumentSpec('pdf','Create a 10-page PDF about Java. Topics: core Java, OOP, collections.').topics,['core Java','OOP','collections']);
  assert.deepEqual(a.longDocumentSpec('pdf','Create a 10-page PDF about Markdown. Sections on tables, code blocks, headings.').topics,['tables','code blocks','headings']);
});
test('failed first group recovers with one proportional split and emits a complete real study-guide PDF', {skip:process.platform!=='win32'},async()=>{
  for(const failure of ['truncated','heading']){
    const calls=[],stages=[],scope='guide-fixture-'+failure,store=a.makeStore({owner:()=>scope});
    let saves=0,finalPlan;
    const result=await a.generateArtifact({format:'pdf',prompt:softwareGuidePrompt,resumeScope:scope,currentScope:()=>scope,
      guidance:'Use concise educational explanations.',stream:async args=>{
        const task=JSON.parse(args.text.split('\n')[0]);calls.push(task);
        if(task.currentPart===1&&task.assignedTopics.length===4){
          if(failure==='truncated')return {truncated:true,text:'DO NOT DISCLOSE PARTIAL PRIVATE MATERIAL'};
          if(calls.length===2)assert.match(args.systemInstruction,/Validation issue: required topic heading missing/);
          const plan=guidePlan(args);plan.sections[0].heading='A DIFFERENT HEADING';
          return {text:JSON.stringify(plan)};
        }
        return {text:JSON.stringify(guidePlan(args)),usage:{input_tokens:100,output_tokens:100}};
      },store:{create:async(raw,ext,opts)=>{saves++;finalPlan=a.parsePlan(raw,ext);return store.create(raw,ext,opts)}},
      runStage:async(label,fn)=>{stages.push(label);return fn()}});
    assert.equal(saves,1);assert.equal(result.usage,null,'discarded failed group usage cannot be assumed');
    assert.deepEqual(finalPlan.sections.map(s=>s.heading),guideTopics);
    assert.equal(finalPlan.title,'Software Testing Study Guide');
    assert.equal(result.card.name,'Document-Software Testing Study Guide.pdf');
    assert.ok(stages.includes('Recover first document part in two smaller groups'));
    const firstAttempts=failure==='truncated'?1:2;
    assert.equal(calls.length,firstAttempts+3);
    assert.deepEqual(calls.slice(firstAttempts).map(t=>t.assignedTopics),[guideTopics.slice(0,2),guideTopics.slice(2,4),guideTopics.slice(4)]);
    assert.equal(calls[firstAttempts].minimumWords+calls[firstAttempts+1].minimumWords,calls[0].minimumWords);
    const file=await store.read(result.card.id),pdf=file.bytes;
    assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
    const pages=[...pdf.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map(m=>Number(m[1]));
    assert.ok(Math.max(...pages)>=3&&Math.max(...pages)<=15);
    if(process.env.FLOW_TEST9_GUIDE_FIXTURE&&failure==='truncated')await fs.writeFile(process.env.FLOW_TEST9_GUIDE_FIXTURE,pdf);
  }
});
test('permanent first-part schema failure has a bounded split budget and only static diagnostics',async()=>{
  a.clearLongCheckpoints();
  let calls=0,saves=0;const stages=[];
  const base={format:'pdf',prompt:softwareGuidePrompt,resumeScope:'A',currentScope:()=> 'A',stream:async args=>{
    calls++;
    if(calls===2||calls===4){
      assert.match(args.systemInstruction,/Validation issue: schema sections\[\]\.blocks\[\]\.table/);
      assert.doesNotMatch(args.systemInstruction,/PRIVATE-FIELD/);
    }
    const plan=guidePlan(args);plan.sections[0].blocks.push({kind:'table',headers:['x','y'],rows:[['x']], 'PRIVATE-FIELD':'PRIVATE-MATERIAL'});
    return {text:JSON.stringify(plan)};
  },store:{create:async()=>{saves++;}},runStage:async(label,fn)=>{stages.push(label);return fn()}};
  await assert.rejects(a.generateArtifact(base),error=>{
    assert.equal(error.code,'FLOW_ARTIFACT_PLAN_INVALID');
    const msg=a.artifactExportError(error);
    assert.match(msg,/schema sections\[\]\.blocks\[\]\.table/);
    assert.doesNotMatch(msg,/PRIVATE-FIELD|PRIVATE-MATERIAL/);
    assert.equal(error.resumeParts,undefined);return true;
  });
  assert.equal(calls,4);assert.equal(saves,0);
  assert.equal(stages.filter(s=>s==='Recover first document part in two smaller groups').length,1);
  a.clearLongCheckpoints();
});
test('first-part unknown outcomes, auth and quota do not trigger split or retry; stale scope does not split',async()=>{
  for(const kind of ['unknown','auth','quota','stale','cancel']){
    let calls=0,saves=0,active='A';const ctl=new AbortController(),stages=[];
    const work=a.generateArtifact({format:'pdf',prompt:softwareGuidePrompt,resumeScope:'A',currentScope:()=>active,signal:ctl.signal,stream:async()=>{
      calls++;
      if(kind==='cancel'){ctl.abort();return{aborted:true};}
      if(kind==='stale'){active='B';return{truncated:true,text:'partial'};}
      throw Object.assign(Error('fixture'),kind==='auth'?{status:401}:kind==='quota'?{status:429}:{code:'OUTCOME_UNKNOWN'});
    },store:{create:async()=>{saves++;}},runStage:async(label,fn)=>{stages.push(label);return fn()}});
    if(kind==='cancel')assert.equal(await work,null);else await assert.rejects(work);
    assert.equal(calls,1,kind);assert.equal(saves,0);assert.equal(stages.length,1);
  }
});
test('a validated split group checkpoints across later failure and resumes without splitting twice',{skip:process.platform!=='win32'},async()=>{
  a.clearLongCheckpoints();
  const scope='guide-checkpoint',store=a.makeStore({owner:()=>scope});
  let fail=true,calls=[],saves=0;
  const base={format:'pdf',prompt:softwareGuidePrompt,resumeScope:scope,currentScope:()=>scope,stream:async args=>{
    const task=JSON.parse(args.text.split('\n')[0]);calls.push(task.assignedTopics);
    if(fail&&task.currentPart===1&&task.assignedTopics.length===4)return{truncated:true,text:'partial'};
    if(fail&&task.assignedTopics.includes('integration tests'))return{text:'invalid JSON'};
    return{text:JSON.stringify(guidePlan(args))};
  },store:{create:async(raw,ext,opts)=>{saves++;assert.deepEqual(a.parsePlan(raw,ext).sections.map(s=>s.heading),guideTopics);return store.create(raw,ext,opts)}}};
  await assert.rejects(a.generateArtifact(base),error=>error.resumeParts===1);
  assert.equal(saves,0);assert.equal(calls.length,4);
  fail=false;calls=[];
  const result=await a.generateArtifact(base);
  assert.equal(result.longDocument.resumedParts,1);assert.equal(saves,1);
  assert.deepEqual(calls,[guideTopics.slice(2,4),guideTopics.slice(4)]);
  assert.equal((await store.read(result.card.id)).bytes.subarray(0,5).toString(),'%PDF-');
  a.clearLongCheckpoints();
});
test('repeated headings preserve ordered PDF blocks and required final code without reordering',async()=>{
 const store=a.makeStore({owner:()=> 'ordered-heading-fixture'}),expected=[],actual=[];
 let part=0,created=0;
 const result=await a.generateArtifact({format:'pdf',prompt:exact+' End with a Java code example.',stream:async args=>{
   const draft=partPlan(args);part++;
   draft.sections=draft.sections.map(({heading,paragraphs,bullets})=>({heading,blocks:[...paragraphs.map(text=>({kind:'prose',text})),...bullets.map(text=>({kind:'bullet',text}))]}));
   const appendix={heading:'Worked Example',blocks:[
     {kind:'prose',text:'Unique block '+part},
     {kind:'table',headers:['Marker'],rows:[['TABLE-'+part]]},
     {kind:'diagram',title:'Flow '+part,steps:['Start','Process','Finish']},
     {kind:'code',language:'java',text:'System.out.println("CODE-'+part+'");'}
   ]};
   expected.push(appendix);draft.sections.push(appendix);
   return {text:JSON.stringify(draft)};
 },store:{create:async(raw,fmt,options)=>{
   created++;const parsed=a.parsePlan(raw,fmt);
   actual.push(...parsed.sections.filter(s=>s.heading==='Worked Example'));
   assert.equal(parsed.sections.at(-1).blocks.at(-1).kind,'code');
   assert.match(parsed.sections.at(-1).blocks.at(-1).text,/CODE-4/);
   return store.create(raw,fmt,options);
 }}});
 assert.equal(created,1);assert.deepEqual(actual,expected);
 assert.equal((await store.read(result.card.id)).bytes.subarray(0,5).toString(),'%PDF-');
});
test('repeated legacy headings preserve plural tables and diagrams in PDF and DOCX order',async()=>{
 for(const format of ['pdf','docx']){
   let part=0;const expected=[],actual=[],store=a.makeStore({owner:()=> 'legacy-heading-fixture'});
   const result=await a.generateArtifact({format,prompt:exact.replace('PDF',format==='pdf'?'PDF':'Word document'),stream:async args=>{
     const draft=partPlan(args);draft.filename='Java.'+format;part++;
     const repeated={heading:'Worked Example',paragraphs:['Unique legacy text '+part],bullets:['Unique bullet '+part],tables:[{headers:['Marker'],rows:[['TABLE-'+part]]}],...(format==='pdf'&&{diagrams:[{title:'Flow '+part,steps:['Start','Process','Finish']}]})};
     expected.push(repeated);draft.sections.push(repeated);return {text:JSON.stringify(draft)};
   },store:{create:async(raw,fmt,options)=>{
     actual.push(...a.parsePlan(raw,fmt).sections.filter(s=>s.heading==='Worked Example'));
     return store.create(raw,fmt,options);
   }}});
   assert.equal(part,4);assert.deepEqual(actual,expected);
   const bytes=(await store.read(result.card.id)).bytes;
   assert.equal(bytes.subarray(0,format==='pdf'?5:2).toString(),format==='pdf'?'%PDF-':'PK');
 }
});
test('long DOCX recovers from truncated first part via bounded split without wasting a retry',async()=>{
  a.clearLongCheckpoints();
  const scope='docx-split-fixture',store=a.makeStore({owner:()=>scope});
  const docxPrompt=softwareGuidePrompt.replace('PDF','Word document');
  const calls=[],stages=[];
  let saves=0;
  const result=await a.generateArtifact({
    format:'docx',
    prompt:docxPrompt,
    resumeScope:scope,
    currentScope:()=>scope,
    stream:async args=>{
      const task=JSON.parse(args.text.split('\n')[0]);
      calls.push(task);
      if(task.currentPart===1&&task.assignedTopics.length===4)return {truncated:true,text:'partial docx output'};
      const sections=task.assignedTopics.map(topic=>({
        heading:topic,
        paragraphs:[Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/17)},(_,i)=>topic+' case '+i+' evaluates the software behavior through a specific input, expected result, and observed result.').join(' ')],
        bullets:['Review the expected and actual outcomes.'],
      }));
      return {text:JSON.stringify({filename:'Guide.docx',title:'Software Testing Study Guide',sections})};
    },
    store:{create:async(raw,ext,opts)=>{saves++;return store.create(raw,ext,opts);}},
    runStage:async(label,fn)=>{stages.push(label);return fn();},
  });
  assert.equal(saves,1);
  assert.equal(result.orchestratorMetrics.splits,1);
  assert.equal(calls.filter(t=>t.currentPart===1&&t.assignedTopics.length===4).length,1,'truncated attempt 0 should splitEarly without retry');
  assert.equal(stages.filter(s=>s==='Recover first document part in two smaller groups').length,1);
  assert.deepEqual(calls.map(t=>t.assignedTopics),[guideTopics.slice(0,4),guideTopics.slice(0,2),guideTopics.slice(2,4),guideTopics.slice(4)]);
  assert.equal((await store.read(result.card.id)).bytes.subarray(0,2).toString(),'PK');
  for(const kind of ['auth','stale']){
    let guardCalls=0,active='A';
    await assert.rejects(a.generateArtifact({
      format:'docx',prompt:docxPrompt,resumeScope:'A',currentScope:()=>active,
      stream:async()=>{guardCalls++;if(kind==='stale'){active='B';return{truncated:true,text:'partial'};}throw Object.assign(Error('auth'),{status:401});},
      store:{create:async()=>{throw Error('should not save');}},
    }));
    assert.equal(guardCalls,1,kind);
  }
  a.clearLongCheckpoints();
});
test('pre-publish page-range gate blocks out-of-range PDF after 1 bounded repair pass without persisting to vault',{skip:process.platform!=='win32'},async()=>{
  a.clearLongCheckpoints();
  const prompt='Create a 10–12 page PDF covering topic Alpha, topic Beta, topic Gamma.';
  let saves=0,repairs=0;
  const stream=async args=>{
    if(args.text.includes('"action":"expand"')){repairs++;return {text:JSON.stringify({filename:'Repaired.pdf',title:'Repaired',sections:[{heading:'topic Alpha',blocks:[{kind:'prose',text:'Short repaired text.'}]}]})};}
    const task=JSON.parse(args.text.split('\n')[0]);
    const sections=task.assignedTopics.map(t=>({heading:t,blocks:[{kind:'prose',text:Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/10)},(_,i)=>t+' concise sentence number '+i+' with example.').join(' ')}]}));
    return {text:JSON.stringify({filename:'Short.pdf',title:'Short doc',sections})};
  };
  await assert.rejects(
    a.generateArtifact({format:'pdf',prompt,resumeScope:'page-gate-scope',currentScope:()=> 'page-gate-scope',stream,store:{create:async()=>{saves++;return {id:'should-not-exist'};}}}),
    e=>e.code==='FLOW_ARTIFACT_PAGE_TARGET'&&e.documentRecovery==='page-target'&&e.actualPages<10
  );
  assert.equal(saves,0,'must never persist out-of-range PDF to vault');
  assert.equal(repairs,1,'at most 1 bounded repair pass');
  a.clearLongCheckpoints();
});
test('readerSectionHeadings scrubs Part N scaffolding and signal.aborted retains durable document checkpoint',async()=>{
  const scrubbed=a.readerSectionHeadings([{heading:'Part 1: Test Planning',blocks:[{kind:'prose',text:'Text'}]},{heading:'Section II - Unit Tests',blocks:[{kind:'prose',text:'Text'}]}]);
  assert.deepEqual(scrubbed.map(s=>s.heading),['Test Planning','Unit Tests']);
  a.clearLongCheckpoints();
  const disk=new Map();
  const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
  const ctl=new AbortController();
  const res=await a.generateArtifact({format:'pdf',prompt:exact,resumeScope:'cancel-doc',currentScope:()=> 'cancel-doc',runId:'run-abc-123',checkpointStore,signal:ctl.signal,
    stream:async args=>{
      const t=JSON.parse(args.text.split('\n')[0]);
      if(t.currentPart===2){ctl.abort();return {aborted:true,text:''};}
      return {text:JSON.stringify(partPlan(args))};
    },store:{create:async()=>assert.fail('must not publish on cancel')}});
  assert.equal(res,null);
  assert.equal(disk.size,1,'durable checkpoint must be retained on cancel');
  const saved=[...disk.values()][0].completed.state;
  assert.equal(saved.runId,'run-abc-123');
  assert.equal(saved.completed,1);
  assert.ok(!/^Part \d+$/.test(saved.outline.parts[0].heading),'internal placeholder heading replaced with topic label');
  a.clearLongCheckpoints();
});

test('PDF page adjustment preserves original topic and literal ordered structured blocks, permits genuine prose reflow',()=>{
  const prose=Array.from({length:110},(_,i)=>'concept'+i).join(' ');
  const before={heading:'Testing Strategy',blocks:[{kind:'prose',text:prose},{kind:'code',language:'python',text:'print("Hello")'},{kind:'table',headers:['State'],rows:[['Ready']]},{kind:'diagram',title:'Test cycle',steps:['Plan','Run','Review']}]};
  const adopted={...before,heading:'Testing strategy.',blocks:[{kind:'prose',text:prose+' Additional explanation and use case.'},...before.blocks.slice(1)]};
  assert.equal(a.validPdfPageRepair(before,adopted,{tooShort:true}),true);
  assert.equal(a.validPdfPageRepair(before,{...adopted,heading:'Another topic'},{tooShort:true}),false);
  for(const blocks of [
    adopted.blocks.filter(b=>b.kind!=='code'),
    adopted.blocks.map(b=>b.kind==='code'?{...b,text:'print("Changed")'}:b),
    adopted.blocks.map(b=>b.kind==='table'?{...b,rows:[['Wrong']]}:b),
    [adopted.blocks[0],adopted.blocks[2],adopted.blocks[1],adopted.blocks[3]],
    [{kind:'prose',text:'Too short.'},...before.blocks.slice(1)],
  ])assert.equal(a.validPdfPageRepair(before,{...adopted,blocks},{tooShort:false}),false);
  const tightened={...before,blocks:[{kind:'prose',text:prose.split(' ').slice(0,95).join(' ')},...before.blocks.slice(1)]};
  assert.equal(a.validPdfPageRepair(before,tightened,{tooShort:false}),true);
  assert.equal(a.validPdfPageRepair(before,tightened,{tooShort:true}),false);
  const legacy={heading:'Testing Strategy',paragraphs:[prose,'```python\nprint("Hello")\n```'],bullets:[],tables:[{headers:['State'],rows:[['Ready']]}],diagrams:[{title:'Test cycle',steps:['Plan','Run','Review']}]};
  assert.equal(a.validPdfPageRepair(legacy,adopted,{tooShort:true}),true);
});
test('out-of-range native PDF refuses page repair that substitutes a different validated topic',{skip:process.platform!=='win32'},async()=>{
  a.clearLongCheckpoints();
  const prompt='Create a 10-12 page PDF covering topic Alpha, topic Beta, topic Gamma.';
  const disk=new Map(),scope='page-repair-topic';
  const checkpointStore={get:async k=>disk.get(k),put:async(k,v)=>disk.set(k,structuredClone(v)),remove:async k=>disk.delete(k)};
  let repairs=0,writes=0;
  const stream=async args=>{
    if(args.text.includes('"action":"expand"')){
      repairs++;
      return {text:JSON.stringify({filename:'Repaired.pdf',title:'Repaired',sections:[{heading:'Unrelated topic',blocks:[{kind:'prose',text:Array.from({length:500},(_,i)=>'Replacement material '+i+' contains additional content.').join(' ').slice(0,8900)}]}]})};
    }
    const task=JSON.parse(args.text.split('\n')[0]);
    const sections=task.assignedTopics.map(t=>({heading:t,blocks:[{kind:'prose',text:Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/10)},(_,i)=>t+' concise sentence number '+i+' with example.').join(' ')}]}));
    return {text:JSON.stringify({filename:'Short.pdf',title:'Short doc',sections})};
  };
  await assert.rejects(a.generateArtifact({format:'pdf',prompt,resumeScope:scope,currentScope:()=>scope,checkpointStore,stream,store:{create:async()=>{writes++;assert.fail('No file after invalid topic substitution');}}}),e=>e.code==='FLOW_ARTIFACT_PAGE_TARGET'&&e.documentRecovery==='page-target');
  assert.equal(repairs,1);assert.equal(writes,0);assert.equal(disk.size,1);
  const saved=[...disk.values()][0].completed.state;
  assert.deepEqual(saved.sections.map(x=>x.heading),['topic Alpha','topic Beta','topic Gamma']);
  a.clearLongCheckpoints();
});

test('B04: 10-page Java Streams PDF accepts natural topic headings, gives targeted retry hints without leaking to UI, and splits structural failure after part 1',{skip:process.platform!=='win32'},async()=>{
  a.clearLongCheckpoints();
  const prompt='Create a 10-page PDF on Java Streams covering stream creation, intermediate operations, terminal operations, collectors and parallel streams.';
  const store=a.makeStore({owner:()=>'b04-scope'});
  const calls=[],stages=[];
  let part2Failed=false,missingHintSeen=false,saves=0;
  const result=await a.generateArtifact({
    format:'pdf',prompt,resumeScope:'b04-scope',currentScope:()=>'b04-scope',skipPageTargetCheck:true,
    store:{create:async(raw,ext,opts)=>{saves++;return store.create(raw,ext,opts);}},
    runStage:async(label,fn)=>{stages.push(label);return fn();},
    stream:async args=>{
      const task=JSON.parse(args.text.split('\n')[0]);
      calls.push(task.assignedTopics);
      // Part 1: natural heading retaining all substantive words passes validation.
      if(task.currentPart===1){
        const sections=task.assignedTopics.map(t=>({
          heading:t==='intermediate operations'?'Working with Intermediate Stream Operations':t,
          blocks:[{kind:'prose',text:Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/12)},(_,i)=>t+' explanation '+i+' covers clear Java Streams semantics with runnable examples.').join(' ')}]
        }));
        return {text:JSON.stringify({filename:'Java-Streams.pdf',title:'Java Streams Guide',sections})};
      }
      // Part 2: fail with missing heading on attempt 0 to verify private repair hint,
      // then fail structurally on full group so bounded split kicks in automatically.
      if(task.assignedTopics.length===3){
        if(!part2Failed){
          part2Failed=true;
          return {text:JSON.stringify({filename:'Java-Streams.pdf',title:'Java Streams Guide',sections:[{heading:task.assignedTopics[0],blocks:[{kind:'prose',text:Array.from({length:120},(_,i)=>'streams example '+i).join(' ')}]}]})};
        }
        assert.match(args.systemInstruction,/Missing section heading\(s\) for:/);
        missingHintSeen=true;
        // Return invalid table shape on the oversized full part 2 to trigger automatic split.
        return {text:JSON.stringify({filename:'Java-Streams.pdf',title:'Java Streams Guide',sections:[{heading:task.assignedTopics[0],blocks:[{kind:'table',headers:['A','B'],rows:[['only-one']]}]}]})};
      }
      // Split subparts succeed cleanly.
      const sections=task.assignedTopics.map(t=>({
        heading:t,
        blocks:[{kind:'prose',text:Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/12)},(_,i)=>t+' example '+i+' shows clear Java Streams pipelines and collectors in practice.').join(' ')}]
      }));
      return {text:JSON.stringify({filename:'Java-Streams.pdf',title:'Java Streams Guide',sections})};
    }
  });
  assert.equal(missingHintSeen,true,'retry instruction should include missing topic hint for model');
  assert.equal(saves,1,'must publish exactly one complete PDF');
  assert.ok(stages.some(s=>s.includes('Recover document part 2 in two smaller groups')),'must split failing part 2 after retaining part 1');
  assert.equal(result.card.format,'pdf');
  const file=await store.read(result.card.id);
  assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');
  assert.equal(file.card.name,'Document-Java Streams Guide.pdf');
  a.clearLongCheckpoints();
});

test('B04: artifactExportError remains static and never leaks private repairHint',()=>{
  const err=Object.assign(Error('private model details'),{code:'FLOW_ARTIFACT_PLAN_INVALID',documentReason:'heading',repairHint:'SECRET-INTERNAL-TOPIC'});
  const msg=a.artifactExportError(err);
  assert.match(msg,/required topic heading missing/);
  assert.doesNotMatch(msg,/SECRET-INTERNAL-TOPIC/);
});
