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
