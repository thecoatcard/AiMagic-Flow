'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const a=require('../chat-artifacts');
const {streamFlowChat}=require('../gateway-client');
// The single-plan recovery contract is independent of automatic grouped planning.
// Broad, count-free and exact long-request coverage lives in the grouped planner suite.
const prompt='Create a short downloadable PDF about core Java with a practical code example, comparison table and one interview question.';
const plan=JSON.stringify({filename:'Java-study.pdf',title:'Java Notes',sections:[{heading:'Core Java',paragraphs:['public class Main {\n    public static void main(String[] args) { System.out.println("Hello"); }\n}', 'Use generics with List<String> and stream operations.'],tables:[{headers:['Concept','Use'],rows:[['ArrayList','Indexed access'],['HashMap','Key-value pairs']]}]},{heading:'Interview questions',bullets:['What is polymorphism?']}]});
test('single-plan Java PDF planner recovers exactly once from a malformed completed plan',async()=>{
 const calls=[];
 const store=a.makeStore({owner:()=> 'fixture'});
 const result=await a.generateArtifact({format:'pdf',prompt,store,stream:async params=>{calls.push(params);assert.deepEqual(params.tools,[]);assert.equal(params.continuationRetry,true);return calls.length===1?{text:'{"filename":"Java.pdf","sections":[{"heading":"Core Java","code":"public class Main"}]}',usage:{input_tokens:100,output_tokens:30}}:{text:plan,usage:{input_tokens:125,output_tokens:200}}}});
 assert.equal(calls.length,2);assert.match(calls[1].systemInstruction,/Regenerate the requested document from scratch/);assert.equal(calls[1].text,prompt);assert.ok(result.card.bytes>1000);assert.equal((await store.read(result.card.id)).bytes.subarray(0,5).toString(),'%PDF-');assert.deepEqual(result.usage,{input_tokens:225,output_tokens:230});
});
test('truncated response must not create even a syntactically valid partial artifact; retry once only',async()=>{
 let calls=0,saves=0;
 const store={create:async()=>{saves++;throw Error('unexpected save')}};
 await assert.rejects(a.generateArtifact({format:'pdf',prompt,store,stream:async()=>{calls++;return{text:plan,truncated:true}}}),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
 assert.equal(calls,2);assert.equal(saves,0);assert.match(a.artifactExportError({code:'FLOW_ARTIFACT_PLAN_INVALID'}),/complete valid document plan/);
});
test('generation cancellation and failed renderer or disk storage never trigger extra model calls',async()=>{
 const controller=new AbortController();let calls=0;
 const cancelled=await a.generateArtifact({format:'pdf',prompt,signal:controller.signal,store:{create:async()=>{throw Error('unexpected save')}},stream:async()=>{calls++;controller.abort();return{text:plan}}});
 assert.equal(cancelled,null);assert.equal(calls,1);
 for(const [store,code] of [[a.makeStore({owner:()=> 'fixture',render:async()=>{throw Error('fixture rendering failure')}}),'FLOW_ARTIFACT_RENDER_FAILED'],[a.makeStore({owner:()=> 'fixture',vault:{put(){throw Error('disk unavailable')}}}),'FLOW_ARTIFACT_STORAGE_FAILED']]){
  calls=0;await assert.rejects(a.generateArtifact({format:'pdf',prompt,store,stream:async()=>{calls++;return{text:plan}}}),{code});assert.equal(calls,1);
 }
});
test('actual missing PDF glyph rejects promptly rather than hanging or silently losing content',async()=>{
 const invalid=a.parsePlan(JSON.stringify({filename:'glyph.pdf',title:'Unicode',sections:[{heading:'Fixture',paragraphs:['\u{10FFFF}']}]}),'pdf');
 await assert.rejects(a.renderBuffer(invalid,'pdf'),{code:'FLOW_ARTIFACT_FONT_UNAVAILABLE'});
});
test('gateway completed truncated indicator is passed to artifact planner',async()=>{
 const enc=new TextEncoder();const stream=new ReadableStream({start(c){for(const [event,data] of [['started',{request_id:'r'}],['delta',{text:'{"filename":'}],['completed',{state:'SUCCEEDED',truncated:true}]])c.enqueue(enc.encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));c.close();}});
 const out=await streamFlowChat({gatewayUrl:'https://gateway.example',accessToken:'fixture',text:'Java PDF',tools:[],fetchImpl:async()=>({ok:true,status:200,body:stream})});
 assert.equal(out.truncated,true);assert.equal(out.text,'{"filename":');
});

test('original reported broad eight-topic Java PDF deliberately groups and produces all requested coverage',async()=>{
 const original='Create a downloadable PDF of detailed Java study notes, covering core Java, OOP, collections, exception handling, generics, multithreading, streams and JVM internals. Use clear headings, beginner-friendly explanations, practical code examples, comparison tables and interview questions. Apply the PDF skill to create a professional, well-formatted document';
 const spec=a.longDocumentSpec('pdf',original);assert.ok(spec.inferred);assert.equal(spec.parts,3);
 const store=a.makeStore({owner:()=> 'grouped-original-fixture'}),calls=[];
 const result=await a.generateArtifact({format:'pdf',prompt:original,store,stream:async p=>{
  const task=JSON.parse(p.text.split('\n')[0]);calls.push(task.currentPart);assert.deepEqual(p.tools,[]);
  const sections=task.assignedTopics.map(topic=>{const words=Array.from({length:Math.ceil(task.approximateWordTarget/task.assignedTopics.length/15)},(_,i)=>topic+' example '+i+' explains the concept, practical use, relevant tradeoffs, an application and limitations.').join(' ').split(' ');return {heading:topic,paragraphs:Array.from({length:Math.ceil(words.length/120)},(_,i)=>words.slice(i*120,(i+1)*120).join(' '))};});
  return {text:JSON.stringify({filename:'Java-study.pdf',title:'Java Notes',sections})};
 }});
 assert.deepEqual(calls,[1,2,3]);assert.equal(result.longDocument.parts,3);assert.equal(result.longDocument.targetPages,undefined);
 assert.equal((await store.read(result.card.id)).bytes.subarray(0,5).toString(),'%PDF-');assert.ok(result.card.pageCount>0);
});
