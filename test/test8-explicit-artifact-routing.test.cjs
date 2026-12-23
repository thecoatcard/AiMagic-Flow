const test=require('node:test'),assert=require('node:assert/strict'),zlib=require('node:zlib');
const {routeFiles,generateArtifact,makeStore}=require('../chat-artifacts');
const {streamFlowChat}=require('../gateway-client');
const line='Caf\u00e9 \u2014 na\u00efve; \u0928\u092e\u0938\u094d\u0924\u0947; \u65e5\u672c\u8a9e; \u0394 = 5.';
const prompt='Create a downloadable one-page PDF titled "Unicode and Code QA". Include this exact line: '+line+' Include a small comparison table with two rows. Finish with a shaded monospace Python code block containing print("Hello"). No text after the final code block.';

test('primary file format wins over titles, inline implementation examples and later sample formats',()=>{
 for(const [text,formats] of [
   [prompt,['pdf']],
   ['Create a downloadable one-page PDF titled Unicode and Code QA.',['pdf']],
   ['Downloadable one-page PDF titled Unicode and Code QA.',['pdf']],
   ['Create a PDF titled JSON examples.',['pdf']],
   ['Create a DOCX named PDF notes.',['docx']],
   ['Make a PPTX titled CSV Imports and JSON Code.',['pptx']],
   ['Make a PDF about Java snippets in JSON.',['pdf']],
   ['Create a PDF showing code samples as JSON.',['pdf']],
   ['Make a PDF with code examples',['pdf']],
   ['Create a PDF code examples document.',['pdf']],
   ['Create a report titled Code QA in PDF.',['pdf']],
   ['Create a report on Java as a one-page PDF.',['pdf']],
   ['Give me a Word document of Java examples in Python.',['docx']],
   ['Create a report in English as a PDF.',['pdf']],
   ['Make a PDF and DOCX about Java',['pdf','docx']],
   ['Convert a PDF to DOCX.',['docx']],
   ['Turn a PDF into an editable five-slide PPTX.',['pptx']]
 ])assert.deepEqual(routeFiles(text)?.formats,formats,text);
 assert.equal(routeFiles('Create a downloadable PDF titled "My Gmail report"').source,'model');
 assert.equal(routeFiles('Create a PDF titled "Current News and Code QA"').source,'model');
 assert.equal(routeFiles('Create a PDF titled "Old report" using my Gmail inbox').app,'GMAIL');
 assert.equal(routeFiles('Create a PDF of current news').query,'current news');
 assert.ok(routeFiles('Create a PDF titled "Export Information" and send it to my email').error);
 assert.deepEqual(routeFiles('Make a PDF titled Unsupported EPUB').formats,['pdf']);
 assert.ok(routeFiles('Make an EPUB titled PDF').error);
});

test('code tools, questions and title-only format mentions never become file exports',()=>{
 for(const text of [
  'Write a PDF generator in Java','Create a JSON parser in Java','Write a Java program to read a JSON file',
  'Write a PDF file parser','Create a PowerPoint slide deck generator','Create a program in PDF','Write a script to produce CSV',
  'Create a diagram using SVG on population growth of India','What is a PDF file?',
  'Create a report titled "Examples in PDF"','Create a Python code example that creates a PDF',
  'Use the Visual Presentation skill to generate a Python script to create a downloadable PPTX',
  'Create a PPTX but do not actually create a file','Create a PDF but do not generate a PDF'
 ])assert.equal(routeFiles(text),null,text);
});

function nativeActualText(pdf){
 const source=pdf.toString('latin1'),pages=[...source.matchAll(/\/Type \/Page\b[^]*?\/Contents (\d+) 0 R/g)];
 return pages.map(page=>{
  const ref=page[1],stream=new RegExp('(?:^|\\n)'+ref+' 0 obj\\r?\\n[^]*?\\/Length (\\d+)[^]*?stream\\r?\\n').exec(source);assert.ok(stream);
  const start=stream.index+stream[0].length,content=zlib.inflateSync(pdf.subarray(start,start+Number(stream[1]))).toString('latin1');
  const text=[...content.matchAll(/\/ActualText \(((?:\\[\s\S]|[^\\)])*)\)/g)].map(m=>{
    const literal=m[1].replace(/\\([nrtbf()\\])/g,(_c,esc)=>({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f','(':'(',')':')','\\':'\\'}[esc]));
    const bytes=Buffer.from(literal,'latin1');
    return bytes.subarray(0,2).equals(Buffer.from([0xfe,0xff]))?Buffer.from(bytes.subarray(2)).swap16().toString('utf16le'):literal;
  });
  return {text,content};
 });
}
test('exact signed-in short multilingual titled PDF prompt uses JSON planner and emits a real one-page PDF with final shaded code', {skip:process.platform!=='win32'},async()=>{
 const route=routeFiles(prompt);assert.deepEqual(route.formats,['pdf']);assert.equal(route.source,'model');
 const blocks=[
  {kind:'prose',text:line},
  {kind:'table',headers:['Choice','Result'],rows:[['Alpha','1'],['Beta','2']]},
  {kind:'code',language:'python',text:'print("Hello")'}
 ];
 const plan={filename:'Unicode-Code-QA.pdf',title:'Unicode and Code QA',theme:'navy',sections:[{heading:'Fixture',blocks}]};
 const store=makeStore({owner:()=> 'fixture'});let calls=0;
 const result=await generateArtifact({format:route.formats[0],prompt,store,stream:params=>streamFlowChat({...params,gatewayUrl:'https://fixture.example',accessToken:'fixture',fetchImpl:async(_url,opts)=>{
  calls++;
  const body=JSON.parse(opts.body);assert.deepEqual(body.tools,[]);assert.equal(body.input.text,prompt);assert.equal(body.input.responseFormat,'json');assert.match(body.input.systemInstruction,/kind:code/);
  if(calls===2)assert.match(body.input.systemInstruction,/RECOVERY/);
  const data=calls===1?{...plan,sections:[{heading:'Fixture',blocks:[blocks[0],blocks[2],blocks[1]]}]}:plan;
  const enc=new TextEncoder(),stream=new ReadableStream({start(c){for(const [event,payload] of [['started',{request_id:'fixture'}],['delta',{text:JSON.stringify(data)}],['completed',{state:'SUCCEEDED'}]])c.enqueue(enc.encode('event: '+event+'\ndata: '+JSON.stringify(payload)+'\n\n'));c.close();}});
  return {ok:true,status:200,body:stream};
 }})});
 assert.equal(calls,2,'wrong code/table order must retry');
 const file=await store.read(result.card.id),pdf=file.bytes;
 assert.equal(result.card.name,'Unicode-Code-QA.pdf');
 assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
 assert.match(pdf.toString('latin1'),/Consolas/);
 const pages=nativeActualText(pdf);assert.equal(pages.length,1);
 const actual=pages[0].text,body=actual.join('');
 assert.ok(body.includes(line),'exact Unicode line preserved in real PDF ActualText');
 const alpha=actual.indexOf('Alpha'),beta=actual.indexOf('Beta'),code=actual.indexOf('print("Hello")');
 assert.ok(alpha>0&&beta>alpha&&code>beta);
 assert.deepEqual(actual.slice(code+1),['Unicode and Code QA','1 / 1'],'no body content after code; only actual footer');
 assert.match(pages[0].content,/0\.9372549019607843 0\.9568627450980393 0\.9725490196078431 scn/,'shaded code fill');
});
