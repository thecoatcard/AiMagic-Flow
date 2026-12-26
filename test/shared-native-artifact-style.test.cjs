'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),JSZip=require('jszip'),zlib=require('node:zlib');
const a=require('../chat-artifacts');
const roles='\nPrimary background: #0D1117\nSecondary background: #161B22\nPrimary accent: #F89820\nSecondary accent: #2DD4BF\nPrimary text: #F0F6FC\nSecondary text: #8B949E\nError indicators: #F87171';
const expected={background:'0D1117',surface:'161B22',accent:'F89820',secondaryAccent:'2DD4BF',text:'F0F6FC',muted:'8B949E',error:'F87171'};
const content=[{kind:'prose',text:'First observe the specimen.'},{kind:'code',language:'python',text:'  sample = 42\n    record(sample)'},{kind:'table',headers:['Observation','Value'],rows:[['Temperature','Cool']]},{kind:'bullet',text:'Last check the log.'}];
function doc(format){return {filename:'model-output.'+format,title:'Conservation Notes',theme:'forest',sections:[{heading:'Observation protocol',blocks:content}]};}
async function create(format,request,plan){
 const store=a.makeStore({owner:()=> 'design-fixture'});let calls=0;
 const result=await a.generateArtifact({format,prompt:request+roles,store,stream:async p=>{calls++;assert.deepEqual(p.tools,[]);return {text:JSON.stringify(plan)};}});
 assert.equal(calls,1);assert.deepEqual(result.card.customPalette,expected);
 return {result,bytes:(await store.read(result.card.id)).bytes,store};
}
test('actual PDF planner applies original user palette; raw model palette remains untrusted',async()=>{
 assert.throws(()=>a.parsePlan(JSON.stringify({...doc('pdf'),customPalette:expected}),'pdf'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
 const {bytes}=await create('pdf','Create a PDF of conservation notes.',doc('pdf'));
 const streams=[...bytes.toString('latin1').matchAll(/\/Filter \/FlateDecode\s*>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(m=>{try{return [zlib.inflateSync(Buffer.from(m[1],'latin1')).toString('latin1')];}catch{return [];}}).join('\n');
 const rgb=hex=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).join(' ');
 assert.ok(streams.includes(rgb(expected.background)+' scn'));assert.ok(streams.includes(rgb(expected.text)+' scn'));
});
test('actual DOCX ordered blocks and editable monospace code retain original custom background and text',async()=>{
 assert.throws(()=>a.parsePlan(JSON.stringify({...doc('docx'),customPalette:expected}),'docx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
 const {bytes}=await create('docx','Create an editable DOCX of conservation notes.',doc('docx'));
 const zip=await JSZip.loadAsync(bytes,{checkCRC32:true}),xml=await zip.file('word/document.xml').async('string'),styles=await zip.file('word/styles.xml').async('string');
 assert.match(xml,/w:background[^>]+w:color="0D1117"/);assert.match(styles,/w:color[^>]+w:val="F0F6FC"/);
 const terms=['First observe the specimen.','sample = 42','record(sample)','Temperature','Last check the log.'];
 let previous=-1;for(const term of terms){const now=xml.indexOf(term);assert.ok(now>previous,term);previous=now;}
 assert.match(xml,/Consolas/);assert.match(xml,/xml:space="preserve">  sample = 42/);
});
test('actual XLSX workbook cell colors, conditional text and editable charts honor the custom palette',async()=>{
 const plan={filename:'model-output.xlsx',title:'Museum Visits',theme:'forest',sheets:[{name:'Visits',headers:['Location','Visits','Amount'],rows:[['Gallery',4,2],['Hall',5,3]],conditionalFormats:[{range:'B2:B3',operator:'greaterThan',value:3,color:'success'}],charts:[{kind:'column',title:'Visits',categories:{sheet:'Visits',range:'A2:A3'},series:[{name:'Visits',source:{sheet:'Visits',range:'B2:B3'}},{name:'Amount',source:{sheet:'Visits',range:'C2:C3'}}]}]}]};
 assert.throws(()=>a.parsePlan(JSON.stringify({...plan,customPalette:expected}),'xlsx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
 const {bytes}=await create('xlsx','Create a workbook of museum visits with a chart and conditional formatting.',plan);
 const ExcelJS=require('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(bytes);const s=book.getWorksheet('Visits');
 assert.equal(s.getCell('B2').fill.fgColor.argb,'FF'+expected.background);assert.equal(s.getCell('B2').font.color.argb,'FF'+expected.text);
 assert.equal(s.getCell('B1').fill.fgColor.argb,'FF'+expected.accent);assert.equal(s.getCell('B1').font.color.argb,'FF'+expected.background);
 const zip=await JSZip.loadAsync(bytes,{checkCRC32:true}),chart=await zip.file('xl/charts/chart1.xml').async('string'),styles=await zip.file('xl/styles.xml').async('string');
 for(const hex of [expected.accent,expected.secondaryAccent,expected.background,expected.text])assert.ok(chart.includes('<a:srgbClr val="'+hex+'"/>'),hex);
 assert.match(styles,/111827/);
});
test('actual PPTX planner supports a safe model layout and host-owned user style without application branding',async()=>{
 const plan={filename:'model-output.pptx',title:'River rehabilitation',theme:'forest',slides:[{title:'Observation sites',body:'Assess habitat quality.',layout:'content'},{title:'Conservation choices',body:'Compare the interventions.'}]};
 assert.throws(()=>a.parsePlan(JSON.stringify({...plan,presentationStyle:{minimal:true,showNumbers:false,firstSlide:'content'}}),'pptx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
 const {bytes,result,store}=await create('pptx','Create a minimal 2-slide presentation with no slide numbers and no title slide.',plan);
 const zip=await JSZip.loadAsync(bytes,{checkCRC32:true}),xml=await zip.file('ppt/slides/slide1.xml').async('string');
 assert.match(xml,/Observation sites/);assert.doesNotMatch(xml,/AI MAGIC FLOW|<a:t>01<\/a:t>/);assert.match(xml,/0D1117/);
 assert.equal(store.preview(result.card.id,0).title,'Observation sites');
});
