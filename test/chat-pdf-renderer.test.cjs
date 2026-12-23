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