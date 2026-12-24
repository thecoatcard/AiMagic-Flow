'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {renderPdf,paragraphBlocks}=require('../chat-pdf-renderer');
const {renderBuffer,parsePlan}=require('../chat-artifacts');
const count=buffer=>[...buffer.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].reduce((max,m)=>Math.max(max,Number(m[1])),0);
test('fenced snippets remain separate, keep indentation and span paragraph array splits',()=>{
  const b=paragraphBlocks(['Intro','```java','public class Demo {','    // Preserve indent','}','```','After']);
  assert.deepEqual(b,[{kind:'prose',text:'Intro'},{kind:'code',language:'java',text:'public class Demo {\n    // Preserve indent\n}'},{kind:'prose',text:'After'}]);
  const old=paragraphBlocks(['public class Demo {\n    System.out.println("test");\n}']);
  assert.equal(old[0].kind,'code');
  assert.equal(paragraphBlocks(['```java\npublic class Demo {'])[0].text,'public class Demo {');
});
test('actual artifact path renders native PDF with Java, Hindi, emoji and table', {skip:process.platform!=='win32'},async()=>{
  const raw=JSON.stringify({filename:'Java.pdf',title:'Java programming',sections:[{heading:'Core Java',paragraphs:['A practical introduction.','```java\npublic class Demo {\n    System.out.println("Hello");\n}\n```','Hindi: हिंदी और Java 🚀 😀'],bullets:['Learn OOP'],tables:[{headers:['Term','Description'],rows:[['Object','State and behavior']]}]}]});
  const pdf=await renderBuffer(parsePlan(raw,'pdf'),'pdf');
  assert.match(pdf.subarray(0,5).toString(),/%PDF-/);
  assert.equal(count(pdf),1);
  const str=pdf.toString('latin1');
  assert.match(str,/Consolas/);
  const compressed=[...str.matchAll(/\/Filter \/FlateDecode\s*>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)];
  const streams=compressed.flatMap(match=>{try{return [require('node:zlib').inflateSync(Buffer.from(match[1],'latin1')).toString('latin1')];}catch{return [];}});
  assert.ok(streams.some(stream=>stream.includes('/ActualText')),'missing exact Unicode ActualText mapping');
  assert.doesNotMatch(str,/\/JavaScript\b/);
});
test('long code/table and diagrams paginate without an empty trailing page or text clipping',{skip:process.platform!=='win32'},async()=>{
  const sections=[{heading:'Core Java',paragraphs:['```java\n'+Array.from({length:115},(_,i)=>'    System.out.println("Line '+String(i).padStart(3,'0')+'");').join('\n')+'\n```'],bullets:['A very long word: '+('LongToken'.repeat(120))],tables:[{headers:['Topic','Description'],rows:Array.from({length:80},(_,i)=>['Row '+i,'Distinct table content '+i+' '+('Some explanation '.repeat(9))])}],diagrams:[{title:'Execution flow',steps:['Java source','Compiler','Bytecode','Class Loader','Verifier','JVM','Runtime','Output']}] }];
  const pdf=await renderPdf({title:'Long Java notes',sections});
  assert.ok(count(pdf)>=5&&count(pdf)<17,'unexpected pagination count '+count(pdf));
  assert.match(pdf.toString('latin1'),/Consolas/);
});
test('ordered PDF blocks preserve multilingual prose, bullet, table, diagram and final literal monospace code', {skip:process.platform!=='win32'},async()=>{
  const fs=require('node:fs/promises');
  const {generateArtifact,artifactInstruction,makeStore}=require('../chat-artifacts');
  const blocks=[
    {kind:'prose',text:'FIRST \u0928\u092e\u0938\u094d\u0924\u0947, \u3053\u3093\u306b\u3061\u306f'},
    {kind:'bullet',text:'SECOND bullet'},
    {kind:'table',headers:['THIRD header','Value'],rows:[['THIRD row','\u092d\u093e\u0937\u093e']]},
    {kind:'diagram',title:'FOURTH process',steps:['Input','Processing','Output']},
    {kind:'code',language:'python',text:'print("Hello")'},
  ];
  const raw={filename:'Example.pdf',title:'Multilingual example',sections:[{heading:'Sample',blocks}]};
  assert.deepEqual(parsePlan(JSON.stringify(raw),'pdf').sections[0].blocks,blocks);
  const instruction=artifactInstruction('pdf');
  assert.doesNotThrow(()=>JSON.parse(instruction.split('schema: ')[1].split('. Do not')[0]));
  assert.match(instruction,/ordered blocks array/);assert.match(instruction,/renders monospace/);
  for(const bad of [
    {...raw,sections:[{heading:'Mixed',blocks,paragraphs:[]}]},
    {...raw,sections:[{heading:'Bad',blocks:[{kind:'code',language:'python',text:'x',script:'evil'}]}]},
    {...raw,sections:[{heading:'Bad',blocks:[{kind:'code',language:'../../bad',text:'x'}]}]},
    {...raw,sections:[{heading:'Bad',blocks:[{kind:'table',headers:['A','B'],rows:[['A']]}]}]},
  ])assert.throws(()=>parsePlan(JSON.stringify(bad),'pdf'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
  assert.throws(()=>parsePlan(JSON.stringify({...raw,filename:'Example.docx'}),'docx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
  let calls=0;
  const store=makeStore({owner:()=> 'fixture'});
  const result=await generateArtifact({format:'pdf',prompt:'Create a PDF with multilingual text and a table, ending with a monospace code block.',stream:async args=>{
    assert.match(args.systemInstruction,/kind:code/);calls++;
    return {text:JSON.stringify(calls===1?{...raw,sections:[{heading:'Bad order',blocks:[blocks[4],...blocks.slice(0,4)]}]}:raw)};
  },store});
  assert.equal(calls,2,'wrong final block should retry once');
  const pdf=(await store.read(result.card.id)).bytes;
  assert.equal(count(pdf),1);
  assert.match(pdf.toString('latin1'),/Consolas/);
  if(process.env.FLOW_ORDERED_PDF_FIXTURE)await fs.writeFile(process.env.FLOW_ORDERED_PDF_FIXTURE,pdf);
});
test('ordered long table remains before ending code across native PDF pages',{skip:process.platform!=='win32'},async()=>{
  const fs=require('node:fs/promises');
  const plan={filename:'LongTable.pdf',title:'Long multilingual table',sections:[{heading:'Rows',blocks:[
    {kind:'prose',text:'BEGIN TABLE'},
    {kind:'table',headers:['ID','Description'],rows:Array.from({length:95},(_,i)=>['ROW-'+String(i).padStart(3,'0'),'Data row '+i+' '+('Detailed value '.repeat(12))])},
    {kind:'code',language:'python',text:'print("END-CODE")'},
  ]}]};
  const pdf=await renderBuffer(parsePlan(JSON.stringify(plan),'pdf'),'pdf');
  assert.ok(count(pdf)>=3&&count(pdf)<15);assert.match(pdf.toString('latin1'),/Consolas/);
  if(process.env.FLOW_ORDERED_TABLE_FIXTURE)await fs.writeFile(process.env.FLOW_ORDERED_TABLE_FIXTURE,pdf);
});

// Extract each native PDFKit page's Flate content stream independently; the
// renderer marks drawn text as ActualText, so this checks the persisted PDF,
// not just the incoming layout plan or an abstract page-count estimate.
function pageContents(pdf){
  const source=pdf.toString('latin1');
  const pages=[...source.matchAll(/\/Type \/Page\b[^]*?\/Contents (\d+) 0 R/g)];
  return pages.map(page=>{
    const reference=page[1],pattern=new RegExp('(?:^|\\n)'+reference+' 0 obj\\r?\\n[^]*?\\/Length (\\d+)[^]*?stream\\r?\\n');
    const stream=pattern.exec(source);assert.ok(stream);
    const start=stream.index+stream[0].length;
    return require('node:zlib').inflateSync(pdf.subarray(start,start+Number(stream[1]))).toString('latin1');
  });
}
test('short code and ordinary bullets move together, long code/diagrams still fit and no blank continuation page remains',{skip:process.platform!=='win32'},async()=>{
  const blocks=[
    {kind:'prose',text:Array.from({length:42},(_,i)=>'Filler line '+i+' with substantive text.').join('\n')},
    {kind:'code',language:'python',text:'CODE-BEGIN\n    marker_2 = 2\n    marker_3 = 3\n    marker_4 = 4\n    marker_5 = 5\nCODE-END'},
    {kind:'prose',text:Array.from({length:35},(_,i)=>'Useful notes line '+i+' to force a boundary.').join('\n')},
    {kind:'bullet',text:'BULLET-BEGIN '+('A meaningful development example helps a learner understand the topic. '.repeat(4))+' BULLET-END'},
    {kind:'diagram',title:'Workflow',steps:Array.from({length:8},(_,i)=>'PROCESS-NODE-'+i+' with explanatory text')},
    {kind:'code',language:'python',text:Array.from({length:95},(_,i)=>'LONG-CODE-'+String(i).padStart(3,'0')).join('\n')},
  ];
  const pdf=await renderPdf({title:'Pagination verification',sections:[{heading:'Layout',blocks}]});
  const streams=pageContents(pdf);
  assert.equal(streams.length,count(pdf));
  const contentPage=marker=>streams.findIndex(page=>page.includes(marker));
  assert.ok(contentPage('CODE-BEGIN')>=0);
  assert.equal(contentPage('CODE-BEGIN'),contentPage('CODE-END'),'short code should be on a single page');
  assert.ok(contentPage('BULLET-BEGIN')>=0);
  assert.equal(contentPage('BULLET-BEGIN'),contentPage('BULLET-END'),'ordinary bullet should be on a single page');
  for(let i=0;i<95;i++)assert.ok(contentPage('LONG-CODE-'+String(i).padStart(3,'0'))>=0,'code was lost');
  for(let i=0;i<8;i++)assert.ok(contentPage('PROCESS-NODE-'+i)>=0,'process node was lost');
  for(const stream of streams)assert.ok((stream.match(/\/ActualText/g)||[]).length>2,'blank page with header/footer only');
  if(process.env.FLOW_PDF_PAGE_FIXTURE)await require('node:fs/promises').writeFile(process.env.FLOW_PDF_PAGE_FIXTURE,pdf);
});
test('explicit page target selects bounded compact or comfortable typography without dropping any code lines',{skip:process.platform!=='win32'},async()=>{
  const plan={title:'Layout density',sections:[{heading:'Code examples',blocks:[
    {kind:'code',language:'python',text:Array.from({length:210},(_,i)=>'DENSITY-LINE-'+String(i).padStart(3,'0')).join('\n')},
  ]}]};
  const normal=await renderPdf(plan),compact=await renderPdf(plan,{targetPages:[2,2]}),comfortable=await renderPdf(plan,{targetPages:[8,8]});
  assert.ok(count(compact)<=count(normal)&&count(comfortable)>=count(normal));
  for(const pdf of [compact,comfortable]){
    const streams=pageContents(pdf);
    for(let i=0;i<210;i++)assert.equal(streams.filter(s=>s.includes('DENSITY-LINE-'+String(i).padStart(3,'0'))).length,1);
  }
});
test('long PDF running header appends ellipsis at grapheme boundary without overflowing; short header has none',{skip:process.platform!=='win32'},async()=>{
  const actualTexts=stream=>[...stream.matchAll(/\/ActualText\s*\(((?:\\.|[^\\)])*)\)/g)].map(m=>{
    const raw=m[1].replace(/\\([()\\])/g,'$1');
    if(raw.startsWith('\xfe\xff')){
      const buf=Buffer.from(raw.slice(2),'latin1');
      let out='';for(let i=0;i+1<buf.length;i+=2)out+=String.fromCharCode(buf.readUInt16BE(i));
      return out;
    }
    return raw;
  }).join('');
  const hasEllipsis=stream=>/[…]/u.test(actualTexts(stream))||actualTexts(stream).includes('...')||/\/ActualText\s*<[^>]*2026[^>]*>/i.test(stream);
  const longTitle='HEADER-START '+('Comprehensive Architecture Overview 🚀 '.repeat(5))+'HEADER-TAIL-END';
  const longPdf=await renderPdf({title:longTitle,sections:[{heading:'Overview',blocks:[{kind:'prose',text:Array.from({length:75},(_,i)=>'Body line '+i+' to force pagination across multiple pages.').join('\n')}]}]});
  const longStreams=pageContents(longPdf);
  assert.ok(longStreams.length>=2,'expected multi-page PDF');
  assert.ok(longStreams[1].includes('HEADER-START'),'missing running header start on page 2');
  assert.ok(!longStreams[1].includes('HEADER-TAIL-END'),'tail should be truncated on page 2 running header');
  assert.ok(hasEllipsis(longStreams[1]),'missing ellipsis marker on truncated running header');
  const shortPdf=await renderPdf({title:'Short Header Title',sections:[{heading:'Overview',blocks:[{kind:'prose',text:'Single page body.'}]}]});
  const shortStreams=pageContents(shortPdf);
  assert.ok(shortStreams[0].includes('Short Header Title'),'missing short header title');
  assert.ok(!hasEllipsis(shortStreams[0]),'short header should not contain ellipsis');
});
test('PDF paper and heading choices paint cream surface on non-striped table rows and return metadata',async()=>{
 const {pdfStyle}=require('../chat-artifact-palettes');
 const {renderPdfWithMeta}=require('../chat-pdf-renderer');
 for(const p of ['with cream/forest-green theme','Use cream and forest green','forest green and cream palette'])
   assert.deepEqual(pdfStyle(p),{paper:'cream',theme:'forest'});
 for(const p of ['Avoid cream and forest green','A guide to cream','titled "cream and forest green"'])
   assert.deepEqual(pdfStyle(p),{});
 const store=require('../chat-artifacts').makeStore({owner:()=> 'test'});
 const card=await store.create(JSON.stringify({filename:'Guide.pdf',title:'Guide',sections:[{heading:'Chapter',blocks:[{kind:'prose',text:'Example text. '.repeat(200)},{kind:'table',headers:['Col A','Col B'],rows:[['R1A','R1B'],['R2A','R2B']]}]}]}),'pdf',{style:pdfStyle('with cream/forest-green theme')});
 assert.equal(card.theme,'forest');assert.equal(card.paper,'cream');
 const bytes=(await store.read(card.id)).bytes;
 const pages=pageContents(bytes).filter(x=>x.includes('0 0 595.28 841.89 re'));
 assert.equal(pages.length,count(bytes));
 for(const page of pages)assert.match(page,/1 0\.972549\d* 0\.905882\d* scn/);
 const meta=await renderPdfWithMeta({title:'Meta',sections:[{heading:'One',blocks:[{kind:'prose',text:'Short text.'}]}]},{targetPages:[1,1],paper:'ivory'});
 assert.ok(Buffer.isBuffer(meta.bytes));
 assert.equal(meta.pages,1);
 assert.equal(meta.profile,'normal');
 assert.equal(meta.targetMet,true);
 assert.ok(Array.isArray(meta.warnings));
});
test('medium code block (<= 55% page body) stays intact on a single page without splitting',{skip:process.platform!=='win32'},async()=>{
 const filler=Array.from({length:30},(_,i)=>'Prose line '+i+' explaining the example carefully.').join('\n');
 const code=Array.from({length:24},(_,i)=>'def step_'+String(i).padStart(2,'0')+'(): return '+i).join('\n');
 const pdf=await renderPdf({title:'Code intact',sections:[{heading:'Example',blocks:[{kind:'prose',text:filler},{kind:'code',language:'python',text:code}]}]});
 const streams=pageContents(pdf);
 assert.ok(streams.length>=2);
 assert.ok(streams[1].includes('step_00')&&streams[1].includes('step_23'),'expected full 24-line code block intact on page 2');
 assert.ok(!streams[0].includes('CONTINUED')&&!streams[1].includes('CONTINUED'));
});
