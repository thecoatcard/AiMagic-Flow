const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const a=require('../chat-artifacts'),pptx=require('../chat-pptx-renderer'),JSZip=require('jszip');
const fixture={filename:'Java-architecture.pptx',title:'Java Architecture',theme:'teal',slides:[
  {title:'Java Architecture',body:'Trace an application from source code to execution.',bullets:['Understand the major components','Connect development tools to runtime behavior'],notes:'Explain the learning goals.'},
  {title:'Java components and relationships',body:'The JDK contains development tools and a runtime environment.',visual:{kind:'hierarchy',root:'Java Development Kit',groups:[{title:'Development tools',items:['Compiler','Debugger','Build tools']},{title:'Runtime environment',items:['JVM','Class libraries']},{title:'Platform services',items:['Memory management','Native interfaces']}]}},
  {title:'Execution path',visual:{kind:'process',steps:[{title:'Source code',detail:'Write a Java source file.'},{title:'Compile',detail:'javac creates bytecode.'},{title:'Load',detail:'Class loader resolves classes.'},{title:'Execute',detail:'JVM interprets or compiles.'}]}},
  {title:'Runtime comparison',visual:{kind:'comparison',columns:[{title:'Interpreter',points:['Executes instructions','Fast startup']},{title:'JIT compiler',points:['Optimizes hot code','Improves throughput']}]}},
  {title:'Editable custom layout',visual:{kind:'canvas',elements:[{kind:'rect',x:50,y:100,w:400,h:350,fill:'soft'},{kind:'text',x:70,y:120,w:360,h:240,text:'<script>not executable</script>',size:23,color:'dark',bold:true,align:'center'},{kind:'ellipse',x:580,y:100,w:350,h:350,fill:'accent'},{kind:'text',x:620,y:150,w:270,h:240,text:'Editable shapes',size:23,color:'white',bold:true,align:'center'},{kind:'line',x1:450,y1:275,x2:580,y2:275,color:'dark'}]}},
  {title:'Useful comparison table',visual:{kind:'table',headers:['Component','Purpose'],rows:[['JDK','Development'],['JRE','Runtime environment'],['JVM','Execution engine']]}}
]};
test('one validated deck yields SVG previews and native editable PPTX shapes/text for every slide',async()=>{
 const plan=a.parsePlan(JSON.stringify(fixture),'pptx');
 for(let i=0;i<plan.slides.length;i++){
  const svg=pptx.renderSlideSvg(plan,i);
  assert.match(svg,/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(svg,/viewBox="0 0 1280 720"/);
  assert.doesNotMatch(svg,/<(?:script|foreignObject|image|iframe)\b|\bon[a-z]+=/i);
  assert.ok(Buffer.byteLength(svg)<128*1024);
  if(i===4)assert.match(svg,/&lt;script&gt;not executable&lt;\/script&gt;/);
  if(process.env.FLOW_PPTX_FIXTURE_DIR)await fs.writeFile(path.join(process.env.FLOW_PPTX_FIXTURE_DIR,'slide-'+i+'.svg'),svg);
 }
 const bytes=await a.renderBuffer(plan,'pptx');const zip=await JSZip.loadAsync(bytes);
 assert.equal(Object.keys(zip.files).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n)).length,6);
 for(let i=1;i<=6;i++){
  const xml=await zip.file('ppt/slides/slide'+i+'.xml').async('string');
  assert.match(xml,/<p:sp>/);assert.match(xml,/<a:t>/);assert.doesNotMatch(xml,/<p:pic>|<a:blip/);
 }
 assert.match(await zip.file('ppt/slides/slide2.xml').async('string'),/Java Development Kit/);
 assert.match(await zip.file('ppt/slides/slide5.xml').async('string'),/&lt;script&gt;not executable&lt;\/script&gt;/);
 const rels=Object.keys(zip.files).filter(n=>n.endsWith('.rels'));
 for(const name of rels)assert.doesNotMatch(await zip.file(name).async('string'),/TargetMode="External"/i);
 if(process.env.FLOW_PPTX_FIXTURE_DIR)await fs.writeFile(path.join(process.env.FLOW_PPTX_FIXTURE_DIR,'java-architecture.pptx'),bytes);
});
test('preview lookup uses the same opaque ID, account, expiry and encrypted record as the actual PPTX',async()=>{
 let account='A',now=10;
 const records=new Map(),vault={put:(_k,id,value)=>records.set(account+':'+id,structuredClone(value)),get:(_k,id)=>records.get(account+':'+id),remove:(_k,id)=>records.delete(account+':'+id)};
 const store=a.makeStore({owner:()=>account,vault,now:()=>now});
 const card=await store.create(JSON.stringify(fixture),'pptx');assert.equal(card.slideCount,6);
 const first=store.preview(card.id,0);assert.equal(first.title,'Java Architecture');assert.equal(first.index,0);assert.ok(first.svgDataUrl.startsWith('data:image/svg+xml;base64,'));
 assert.equal(store.preview(card.id,6),null);assert.equal(store.preview(card.id,'0'),null);assert.equal(store.preview(card.id,-1),null);
 const saved=records.get('A:'+card.id);assert.equal(saved.previewPlan.slides[0].notes,undefined);
 store.clear();const recovered=store.preview(card.id,1);assert.equal(recovered.title,'Java components and relationships');
 account='B';assert.equal(store.preview(card.id,0),null);
 account='A';now=card.expiresAt;assert.equal(store.preview(card.id,0),null);
 now=11;assert.equal(store.remove(card.id),true);assert.equal(store.preview(card.id,0),null);
});
test('reject arbitrary SVG/HTML, external resources, bad dimensions, shape type, color, or unsafe oversized visual plans',()=>{
 const invalid=[
  {kind:'canvas',elements:[{kind:'svg',svg:'<svg/>'}]},
  {kind:'canvas',elements:[{kind:'text',x:0,y:0,w:1001,h:200,text:'X',size:20,color:'ink',bold:true,align:'left'}]},
  {kind:'canvas',elements:[{kind:'text',x:0,y:0,w:200,h:200,text:'X',size:20,color:'https://evil.invalid',bold:true,align:'left'}]},
  {kind:'canvas',elements:[{kind:'text',x:0,y:0,w:200,h:200,text:'X',size:20,color:'ink',bold:true,align:'left',href:'https://evil.invalid'}]},
  {kind:'hierarchy',root:'A',groups:Array.from({length:4},()=>({title:'G',items:['X']}))}
 ];
 for(const visual of invalid)assert.throws(()=>a.parsePlan(JSON.stringify({...fixture,slides:[{title:'X',visual}]}),'pptx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
 assert.throws(()=>a.parsePlan(JSON.stringify({...fixture,slides:[{title:'X',visual:fixture.slides[1].visual,bullets:['X'.repeat(73)]}]}),'pptx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
});
test('local visual presentation skill auto-selects only relevant deliverables, honors account disable and receipts',()=>{
 const {createSkills,createSkillReceiptTracker}=require('../flow-skills');let data={};
 const s=createSkills({getAccount:()=> 'fixture',isSignedIn:()=>true,store:{read:()=>data,write:(_k,v)=>data=v}});
 const prompt='Make a visually rich PPT on Java architecture';
 let details=s.guidanceDetails(prompt,'pptx');
 assert.ok(details.entries.some(e=>e.id==='aimagic-visual-presentation'));
 assert.ok(details.entries.some(e=>e.id==='anthropic-pptx'));
 assert.ok(!s.select('What is a PPT file?').some(e=>e.id==='aimagic-visual-presentation'));
 assert.ok(!s.select('Write a Java program to read a PPT file').some(e=>e.id==='aimagic-visual-presentation'));
 const used=[];const tracker=createSkillReceiptTracker((id)=>used.push(id));tracker.remember(details);
 tracker.observe('unrelated');assert.equal(used.length,0);
 tracker.observe(a.artifactInstruction('pptx',details.text));assert.ok(used.includes('aimagic-visual-presentation'));
 assert.equal(s.set({id:'aimagic-visual-presentation',enabled:false}).ok,true);
 details=s.guidanceDetails(prompt,'pptx');assert.ok(!details.entries.some(e=>e.id==='aimagic-visual-presentation'));
 assert.ok(details.entries.some(e=>e.id==='anthropic-pptx'));
});

test('actual gateway client receives bounded JSON slide-plan schema and the selected local design guidance',async()=>{
 const {createSkills,createSkillReceiptTracker}=require('../flow-skills');
 const {streamFlowChat}=require('../gateway-client');
 const registry=createSkills({getAccount:()=> 'fixture',isSignedIn:()=>true,store:{read:()=>({})}});
 const prompt='Create a visual PowerPoint on a library lending workflow with a custom diagram';
 const used=[],tracker=createSkillReceiptTracker(id=>used.push(id));const guidance=tracker.remember(registry.guidanceDetails(prompt,'pptx'));
 const synthetic={filename:'Library.pptx',title:'Library lending',theme:'forest',slides:[{title:'Borrowing flow',visual:{kind:'process',steps:[{title:'Find book',detail:'Choose a title.'},{title:'Borrow',detail:'Record checkout.'},{title:'Return',detail:'Check book in.'}]}}]};
 let dispatched=0;
 const store=a.makeStore({owner:()=> 'fixture'});
 const result=await a.generateArtifact({format:'pptx',prompt,guidance,store,stream:params=>{
  tracker.observe(params.systemInstruction);
  return streamFlowChat({...params,gatewayUrl:'https://gateway.example',accessToken:'fixture',fetchImpl:async(_url,opts)=>{
   dispatched++;const body=JSON.parse(opts.body);assert.deepEqual(body.tools,[]);
   assert.equal(body.input.responseFormat,'json');assert.equal(body.input.text,prompt);
   assert.match(body.input.systemInstruction,/Visual Presentation guidance/);assert.match(body.input.systemInstruction,/canvas/);
   assert.match(body.input.systemInstruction,/semantic tokens/);assert.doesNotMatch(body.input.systemInstruction,/Java architecture/);
   const enc=new TextEncoder(),stream=new ReadableStream({start(c){for(const [event,data] of [['started',{request_id:'fixture'}],['delta',{text:JSON.stringify(synthetic)}],['completed',{state:'SUCCEEDED'}]])c.enqueue(enc.encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));c.close();}});
   return{ok:true,status:200,body:stream};
  }});
 }});
 assert.equal(dispatched,1);assert.ok(used.includes('aimagic-visual-presentation'));assert.ok(used.includes('anthropic-pptx'));
 assert.equal(store.preview(result.card.id,0).title,'Borrowing flow');assert.ok((await store.read(result.card.id)).bytes.length>1000);
});

test('comparison bullet markers align with their labels',async()=>{
 const plan=a.parsePlan(JSON.stringify(fixture),'pptx');
 const items=pptx.sceneFor(plan,3).items;
 const label=items.find(e=>e.kind==='text'&&e.text==='Executes instructions');
 const dot=items.find(e=>e.kind==='ellipse'&&e.w===10&&Math.abs(e.y-label.y)<20);
 assert.ok(dot);assert.ok(Math.abs((dot.y+5)-(label.y+label.h/2))<=3);
});
