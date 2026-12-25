const test=require('node:test'),assert=require('node:assert/strict'),JSZip=require('jszip'),zlib=require('node:zlib');
const a=require('../chat-artifacts'),palette=require('../chat-artifact-palettes');
const {streamFlowChat}=require('../gateway-client');
const {createSkills}=require('./support/skill-fixture.cjs');
const registry=createSkills({getAccount:()=> 'fixture',isSignedIn:()=>true,store:{read:()=>({})}});
const plans={
 pptx:{filename:'Fixture.pptx',title:'Fixture',slides:[{title:'First',body:'One important point'},{title:'Second',body:'Another important point'}]},
 pdf:{filename:'Fixture.pdf',title:'Fixture',sections:[{heading:'Learning',blocks:[{kind:'prose',text:'One important point.'},{kind:'table',headers:['Item','Value'],rows:[['A','1']]},{kind:'code',language:'python',text:'print("Hello")'}]}]},
 docx:{filename:'Fixture.docx',title:'Fixture',sections:[{heading:'Learning',paragraphs:['One important point.']}]},
 xlsx:{filename:'Fixture.xlsx',title:'Fixture',sheets:[{name:'Evidence',headers:['Item','Value'],rows:[['A',1]]}]}
};
function gatewayFixture(plan,assertPayload){
 return params=>streamFlowChat({...params,gatewayUrl:'https://fixture.example',accessToken:'fixture',fetchImpl:async(_url,opts)=>{
  const body=JSON.parse(opts.body);assertPayload(body);const enc=new TextEncoder();
  const stream=new ReadableStream({start(c){for(const[event,data] of [['started',{request_id:'fixture'}],['delta',{text:JSON.stringify(plan)}],['completed',{state:'SUCCEEDED'}]])c.enqueue(enc.encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));c.close();}});
  return{ok:true,status:200,body:stream};
 }});
}
function pageContent(pdf){
 const s=pdf.toString('latin1'),page=/\/Type \/Page\b[^]*?\/Contents (\d+) 0 R/.exec(s);
 assert.ok(page);const stream=new RegExp('(?:^|\\n)'+page[1]+' 0 obj\\r?\\n[^]*?\\/Length (\\d+)[^]*?stream\\r?\\n').exec(s);assert.ok(stream);
 const start=stream.index+stream[0].length;return zlib.inflateSync(pdf.subarray(start,start+Number(stream[1]))).toString('latin1');
}
function hasColor(content,hex){
 const rgb=hex.replace('#','').match(/../g).map(c=>parseInt(c,16)/255);
 return [...content.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) scn/g)].some(m=>rgb.every((v,i)=>Math.abs(v-Number(m[i+1]))<.000001));
}
test('themes are bounded preset names; explicit affirmative user selection beats model choice, not topic keywords',()=>{
 assert.equal(palette.THEME_NAMES.length,8);
 for(const name of ['forest','berry','amber','plum','terracotta'])assert.ok(palette.isTheme(name));
 for(const name of ['__proto__','constructor','https://x.invalid','#FF0000',{dark:'FF0000'},'unknown'])assert.equal(palette.isTheme(name),false);
 assert.equal(palette.explicitArtifactTheme('Create a PDF about the navy and forest restoration.'),null);
 assert.equal(palette.explicitArtifactTheme('Do not use navy theme'),null);
 assert.equal(palette.explicitArtifactTheme("Don't use navy theme"),null);
 assert.equal(palette.explicitArtifactTheme('Create a PDF titled "Use amber theme"'),null);
 assert.equal(palette.explicitArtifactTheme('Use amber theme'), 'amber');
 assert.equal(palette.explicitArtifactTheme('Theme: plum'), 'plum');
 const luminance=hex=>hex.match(/../g).map(x=>parseInt(x,16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
 const contrast=(a,b)=>(Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
 for(const name of ['amber','plum','terracotta']){
  const p=palette.THEMES[name];assert.ok(contrast('FFFFFF',p.dark)>=4.5);assert.ok(contrast('FFFFFF',p.accent)>=4.5);assert.ok(contrast(p.paper,p.ink)>=4.5);
 }

 for(const [format,plan] of Object.entries(plans)){
  assert.throws(()=>a.parsePlan(JSON.stringify({...plan,theme:'#AA0000'}),format),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
  assert.throws(()=>a.parsePlan(JSON.stringify({...plan,theme:'__proto__'}),format),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
  assert.equal(a.parsePlan(JSON.stringify({...plan,theme:'terracotta'}),format).theme,'terracotta');
 }
});
test('named theme applies to deterministic history deck without a model reconstruction',async()=>{
 const store=a.makeStore({owner:()=> 'fixture'});
 const result=await a.generateHistoryArtifact({format:'pptx',prompt:'Create a two-slide PPT based on that PDF. Use amber theme.',evidence:[{heading:'Source',text:'## Fixture\nIntroductory statement\n- One\n- Two\n- Three'}],synthesize:true,store,stream:async()=>assert.fail('Theme is a bounded local style choice, not a reason to regenerate content')});
 assert.equal(result.card.slideCount,2);assert.equal(result.localCopy,true);
 assert.ok(Buffer.from(store.preview(result.card.id,0).svgDataUrl.split(',')[1],'base64').toString().includes('#'+palette.THEMES.amber.dark));
 assert.equal(a.evidencePlan('pdf',[{heading:'Source',text:'A fact'}],{prompt:'Use terracotta theme'}).theme,'terracotta');
});
test('actual PPTX model gateway guidance supports topic selection, two different native palettes and explicit user priority',async()=>{
 const store=a.makeStore({owner:()=> 'fixture'});
 for(const [prompt,returned,expected] of [
  ['Create a visual presentation on a woodland conservation workshop','forest','forest'],
  ['Create a PowerPoint on a pottery exhibition for museum visitors','terracotta','terracotta'],
  ['Create a PowerPoint about Java. Use amber theme.','navy','amber']
 ]){
  const guidance=registry.guidance(prompt,'pptx');
  const result=await a.generateArtifact({format:'pptx',prompt,guidance,store,stream:gatewayFixture({...plans.pptx,theme:returned},body=>{
   assert.equal(body.input.text,prompt);assert.equal(body.input.responseFormat,'json');assert.deepEqual(body.tools,[]);
   const instruction=body.input.systemInstruction;
   assert.match(instruction,/subject, audience, purpose, tone/);assert.match(instruction,/user palette first/);assert.match(instruction,/Do not habitually choose navy/);assert.match(instruction,/terracotta/);assert.match(instruction,/Visual Presentation guidance/);
   if(expected==='amber')assert.match(instruction,/REQUIRED THEME: amber/);else assert.doesNotMatch(instruction,/REQUIRED THEME:/);
  })});
  const p=palette.THEMES[expected],zip=await JSZip.loadAsync((await store.read(result.card.id)).bytes);
  const xml=await zip.file('ppt/slides/slide1.xml').async('string');
  assert.ok(xml.includes(p.dark));assert.match(xml,/<p:sp>/);
  const preview=Buffer.from(store.preview(result.card.id,0).svgDataUrl.split(',')[1],'base64').toString();
  assert.ok(preview.includes('#'+p.dark));
 }
});
test('PDF uses real native palette and shaded code, and Word and Excel preserve editable theme styles',{skip:process.platform!=='win32'},async()=>{
 const store=a.makeStore({owner:()=> 'fixture'});
 const result=await a.generateArtifact({format:'pdf',prompt:'Create a PDF study guide for an exhibition. Use plum theme.',guidance:registry.guidance('Create a PDF study guide','pdf'),store,stream:gatewayFixture({...plans.pdf,theme:'forest'},body=>{
  assert.match(body.input.systemInstruction,/user palette first/);assert.match(body.input.systemInstruction,/REQUIRED THEME: plum/);
 })});
 const pdf=(await store.read(result.card.id)).bytes,content=pageContent(pdf),colors=palette.pdfPalette('plum');
 assert.ok(hasColor(content,colors.heading));assert.ok(hasColor(content,colors.code));
 assert.match(content,/ActualText \(Choice\)|ActualText \(Item\)/);assert.match(pdf.toString('latin1'),/Consolas/);
 // Omitted theme on old already validated plans still uses the original navy.
 const legacy=pageContent(await a.renderBuffer(a.parsePlan(JSON.stringify(plans.pdf),'pdf'),'pdf'));
 assert.ok(hasColor(legacy,palette.pdfPalette().heading));assert.ok(hasColor(legacy,palette.pdfPalette().code));
 for(const format of ['docx','xlsx']){
  const bytes=await a.renderBuffer(a.parsePlan(JSON.stringify({...plans[format],theme:'amber'}),format),format);
  const zip=await JSZip.loadAsync(bytes),xml=await zip.file(format==='docx'?'word/styles.xml':'xl/styles.xml').async('string');
  assert.ok(xml.includes(palette.THEMES.amber.dark));
  assert.ok(xml.includes(palette.THEMES.amber.ink));
 }
});
test('first validated long-document palette remains fixed across later draft plans and a checkpoint resume',{skip:process.platform!=='win32'},async()=>{
 const prompt='Create a detailed 10-page PDF covering topic Alpha, topic Beta, topic Gamma, topic Delta.';
 const store=a.makeStore({owner:()=> 'fixture'});let fail=true,seen=0,final;
 const options={format:'pdf',prompt,resumeScope:'palette-fixture',currentScope:()=> 'palette-fixture',skipPageTargetCheck:true,stream:async args=>{
  const task=JSON.parse(args.text.split('\n')[0]);seen++;
  if(seen===1)assert.doesNotMatch(args.systemInstruction,/REQUIRED THEME:/);else assert.match(args.systemInstruction,/REQUIRED THEME: terracotta/);
  if(task.currentPart===2&&fail)throw Object.assign(Error('Temporary interruption'),{code:'PROVIDER_INTERRUPTED'});
  const sections=task.assignedTopics.map(topic=>{
   const words='Useful explanation with practical examples and accurate subject knowledge for our learner.';
   const n=Math.ceil(task.approximateWordTarget/task.assignedTopics.length/12);
   return{heading:topic,paragraphs:[Array.from({length:n},()=>words).join(' ')]};
  });
  return{text:JSON.stringify({filename:'Draft.pdf',title:'Fixture',theme:seen===1?'terracotta':'navy',sections})};
 },store:{create:async(raw,ext,opts)=>{final=a.parsePlan(raw,ext);return store.create(raw,ext,opts);}}};
 try{
  await assert.rejects(a.generateArtifact(options),err=>err.resumeParts===1);
  fail=false;const result=await a.generateArtifact(options);assert.equal(result.longDocument.resumedParts,1);
  assert.equal(final.theme,'terracotta');assert.ok(hasColor(pageContent((await store.read(result.card.id)).bytes),palette.pdfPalette('terracotta').heading));
 }finally{a.clearLongCheckpoints();}
});
test('generalized pdfStyle supports named paper/theme pairs through applyArtifactTheme and preserves onDark vs surface',()=>{
 assert.deepEqual(palette.pdfStyle('with cream/forest-green theme'),{paper:'cream',theme:'forest'});
 assert.deepEqual(palette.pdfStyle('Use ivory and plum palette'),{paper:'ivory',theme:'plum'});
 assert.deepEqual(palette.pdfStyle('Design with parchment and terracotta colors'),{paper:'parchment',theme:'terracotta'});
 assert.deepEqual(palette.pdfStyle('on sage paper'),{paper:'sage'});
 assert.deepEqual(palette.pdfStyle('Avoid ivory and plum'),{});
 assert.deepEqual(palette.pdfStyle('titled "cream and forest green"'),{});
 const styled=palette.applyArtifactTheme({filename:'A.pdf',title:'A',sections:[]},'pdf','Use ivory and plum palette');
 assert.equal(styled.theme,'plum');assert.equal(styled.paper,'ivory');
 const p=palette.pdfPalette('plum','ivory');
 assert.equal(p.paper,'#FFFFF0');assert.equal(p.surface,'#FFFFF0');assert.equal(p.onDark,'#FFFFFF');
});

