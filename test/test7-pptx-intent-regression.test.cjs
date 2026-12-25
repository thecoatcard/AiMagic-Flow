const test=require('node:test'),assert=require('node:assert/strict'),JSZip=require('jszip');
const a=require('../chat-artifacts');
const source='## Attached fixture\nThe source lists three values.\n- Alpha\n- Beta\n- Gamma';
const evidence=a.historyArtifactEvidence([{role:'user',text:'Read the attachment.'},{role:'model',text:source}]);
const full='Use the Visual Presentation and PowerPoint skills to create an editable five-slide PPTX on Java architecture';
const deck={filename:'Java.pptx',title:'Java Architecture',theme:'teal',slides:['Runtime','Development tools','Class loading','Memory management','Concurrency'].map((title,i)=>({title,body:['Java runtime executes bytecode.','Compiler creates bytecode.','Class loader resolves classes.','Heap stores objects.','Threads run tasks concurrently.'][i]}))};
test('explicit skill-prefaced requests use the artifact planner on the first turn, not generic SVG/code chat',async()=>{
 for(const p of [full,'Use the Visual Presentation skill to create a five-slide editable PPTX on Java','Using the Visual Presentation skill, design a five-slide editable PPTX on Java','Apply the PowerPoint skill. Create a 5-slide presentation about Java']){
   assert.deepEqual(a.routeFiles(p).formats,['pptx'],p);assert.equal(a.routeFiles(p).source,'model',p);assert.equal(a.exactPptxSlideCount(p),5,p);
 }
 for(const p of ['Use the Visual Presentation skill to generate SVG code for a PPTX','Use the Visual Presentation skill to generate a Python script to create a downloadable PPTX','Use the Visual Presentation skill to create a diagram in SVG only','Use the Visual Presentation skill to create a PPTX but do not actually create a file','What is the Visual Presentation skill?', 'Create a diagram using SVG on population growth of India'])assert.equal(a.routeFiles(p),null,p);
 assert.ok(a.routeFiles('Use the Visual Presentation skill to create a PPTX on Java and email it to my inbox').error);
 assert.equal(a.routeFiles('Use the Visual Presentation skill to create a PPTX from my Gmail inbox').app,'GMAIL');
 const route=a.routeFiles(full),store=a.makeStore({owner:()=>'fixture'});
 const {createSkills}=require('./support/skill-fixture.cjs'),{streamFlowChat}=require('../gateway-client');
 const registry=createSkills({getAccount:()=> 'fixture',isSignedIn:()=>true,store:{read:()=>({})}});
 let calls=0;
 const result=await a.generateArtifact({format:route.formats[0],prompt:full,guidance:registry.guidanceDetails(full,'pptx').text||registry.guidance(full,'pptx'),store,stream:params=>streamFlowChat({...params,gatewayUrl:'https://fixture.example',accessToken:'fixture',fetchImpl:async(_url,opts)=>{
  calls++;const body=JSON.parse(opts.body);assert.deepEqual(body.tools,[]);assert.equal(body.input.text,full);assert.equal(body.input.responseFormat,'json');assert.match(body.input.systemInstruction,/Exactly 5 slides total/);assert.match(body.input.systemInstruction,/Visual Presentation guidance/);
  const enc=new TextEncoder(),stream=new ReadableStream({start(c){for(const [event,data] of [['started',{request_id:'fixture'}],['delta',{text:JSON.stringify(deck)}],['completed',{state:'SUCCEEDED'}]])c.enqueue(enc.encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));c.close();}});
  return{ok:true,status:200,body:stream};
 }})});
 assert.equal(calls,1);assert.equal(result.card.slideCount,5);
 const zip=await JSZip.loadAsync((await store.read(result.card.id)).bytes);
 for(let i=0;i<5;i++){
   const xml=await zip.file('ppt/slides/slide'+(i+1)+'.xml').async('string');
   assert.match(xml,/<p:sp>/);assert.doesNotMatch(xml,/<p:pic>/);assert.ok(xml.includes(deck.slides[i].title));
   const preview=store.preview(result.card.id,i);assert.equal(preview.title,deck.slides[i].title);
   assert.ok(Buffer.from(preview.svgDataUrl.split(',')[1],'base64').toString().includes(deck.slides[i].title));
 }
 assert.equal(store.preview(result.card.id,5),null);
});
test('spelled and uppercase slide counts, attachment-reference grammar and exact source-only export',async()=>{
 const prompts=['Create a downloadable TWO-slide PPT based on that PDF','downloadable TWO-slide PPT based on that PDF','Create a two-slide editable PPTX based on this attachment'];
 for(const prompt of prompts){
  const route=a.routeFiles(prompt);assert.deepEqual(route.formats,['pptx'],prompt);assert.equal(route.source,'history');assert.equal(a.exactPptxSlideCount(prompt),2);
 }
 for(const p of ['Create a PPT with roughly five slides','Make a five-to-eight-slide deck','Create five slides plus cover slide','Create five slides if possible'])assert.equal(a.exactPptxSlideCount(p),null,p);
 assert.equal(a.exactPptxSlideCount('Create a twenty-one-slide editable PPTX'),21);
 assert.equal(a.routeFiles('Create a PPT about that PDF library').source,'model');
 const store=a.makeStore({owner:()=> 'fixture'});
 const route=a.routeFiles(prompts[0]);const result=await a.generateHistoryArtifact({format:route.formats[0],prompt:prompts[0],evidence,synthesize:route.synthesize,store,stream:async()=>assert.fail('Short source-only conversion must not reinvent source text')});
 assert.equal(result.card.slideCount,2);assert.equal(result.localCopy,true);
 const zip=await JSZip.loadAsync((await store.read(result.card.id)).bytes);
 const slides=await Promise.all([1,2].map(i=>zip.file('ppt/slides/slide'+i+'.xml').async('string')));
 assert.equal(Object.keys(zip.files).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n)).length,2);
 const joined=slides.join('');for(const item of ['Alpha','Beta','Gamma'])assert.equal(joined.split(item).length-1,1,item);
 assert.doesNotMatch(joined,/Category A|Category B|<p:pic>/);
 const previews=[0,1].map(i=>Buffer.from(store.preview(result.card.id,i).svgDataUrl.split(',')[1],'base64').toString());
 for(const item of ['Alpha','Beta','Gamma'])assert.equal(previews.join('').split(item).length-1,1,item);
 assert.equal(store.preview(result.card.id,2),null);
});
test('grounded exact deck retries wrong model slide count, attaches real provenance without adding slides, and never saves wrong count',async()=>{
 const plan={filename:'Fixture.pptx',title:'Fixture',theme:'navy',slides:[{title:'Alpha',body:'Alpha [S1]'},{title:'Beta and Gamma',body:'Beta and Gamma [S1]'}]};
 const store=a.makeStore({owner:()=> 'fixture'});let calls=0;
 const result=await a.generateEvidenceArtifact({format:'pptx',prompt:'Create a TWO-slide PPT with analysis',evidence,store,stream:async args=>{
   calls++;assert.match(args.systemInstruction,/exactly 2 slides total/);
   if(calls===1)return{text:JSON.stringify({...plan,slides:[...plan.slides,{title:'Extra',body:'Extra [S1]'}]})};
   assert.match(args.systemInstruction,/Verify exactly 2 slides/);return{text:JSON.stringify(plan)};
 }});
 assert.equal(calls,2);assert.equal(result.card.slideCount,2);
 const zip=await JSZip.loadAsync((await store.read(result.card.id)).bytes);
 const notes=await Promise.all([1,2].map(i=>zip.file('ppt/notesSlides/notesSlide'+i+'.xml').async('string')));
 assert.ok(notes.every(xml=>xml.includes('Previous conversation answer')));
 assert.equal(Object.keys(zip.files).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n)).length,2);
 let saves=0;calls=0;
 await assert.rejects(a.generateEvidenceArtifact({format:'pptx',prompt:'Create a TWO-slide PPT',evidence,store:{create:async()=>{saves++;}},stream:async()=>{calls++;return{text:JSON.stringify({...plan,slides:[plan.slides[0]]})}}}),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
 assert.equal(calls,2);assert.equal(saves,0);
});

