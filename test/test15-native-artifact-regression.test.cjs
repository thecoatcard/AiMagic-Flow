'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const XLSX=require('exceljs'),JSZip=require('jszip'),a=require('../chat-artifacts');
const excelPrompt='Create a downloadable Excel project tracker with two sheets, 12 sample tasks, owners, priorities, due dates and status. Include a progress dashboard with formulas, conditional formatting and a useful chart. Disclose anything that cannot be supported instead of pretending it was created.';
const pptPrompt='Create a detailed, editable 100-slide Java masterclass PowerPoint, progressively covering OOP, collections, streams, exceptions, concurrency, JVM, Spring Boot and interview preparation. Use topic-appropriate visuals, varied layouts, practical examples and an elegant theme. Exactly 100 slides, downloadable PPTX and in-chat preview.';
const plan={
 filename:'Project-tracker.xlsx',title:'Project tracker and progress dashboard',theme:'teal',
 sheets:[
   {name:'Tasks',headers:['Task','Owner','Priority','Due date','Status'],rows:Array.from({length:12},(_,i)=>['Task '+(i+1),['Alex','Sam','Jo'][i%3],['High','Medium','Low'][i%3],'2026-12-'+String(10+i).padStart(2,'0'),['Done','In progress','Pending'][i%3]]),
    conditionalFormats:[
      {range:'E2:E13',operator:'equal',value:'Done',color:'success'},
      {range:'E2:E13',operator:'equal',value:'In progress',color:'warning'},
      {range:'E2:E13',operator:'equal',value:'Pending',color:'neutral'}]},
   {name:'Dashboard',headers:['Metric','Value'],rows:[['Done',null],['In progress',null],['Pending',null],['Total',null],['Completion rate',null]],
    formulas:[
      ...['Done','In progress','Pending'].map((criterion,i)=>({cell:'B'+(i+2),operation:'countif',source:{sheet:'Tasks',range:'E2:E13'},criterion,display:'integer'})),
      {cell:'B5',operation:'counta',source:{sheet:'Tasks',range:'A2:A13'}},
      {cell:'B6',operation:'divide',refs:[{sheet:'Dashboard',cell:'B2'},{sheet:'Dashboard',cell:'B5'}],display:'percent'}],
    charts:[{kind:'column',title:'Task status breakdown',categories:{sheet:'Dashboard',range:'A2:A4'},series:[{name:'Tasks',source:{sheet:'Dashboard',range:'B2:B4'}}]}]}
 ]};
test('exact downloadable Excel tracker prompt routes local XLSX, not education or app writes',()=>{
 assert.deepEqual(a.routeFiles(excelPrompt),{formats:['xlsx'],source:'model',app:null});
 for(const text of ['Make an Excel project tracker','Create an editable Excel dashboard','Create a downloadable Excel budget'])assert.equal(a.routeFiles(text)?.formats[0],'xlsx',text);
 for(const text of ['Explain Excel formulas','Write a script to generate an Excel workbook','How do Excel project trackers work?','Create a spreadsheet in Google Sheets'])assert.equal(a.routeFiles(text),null,text);
 assert.equal(a.routeFiles('Create a PDF about Excel project trackers').formats[0],'pdf');
 assert.ok(a.routeFiles('Make a downloadable Excel tracker and send it by email').error);
});
test('native exact 12-task workbook contains dynamic formulas, conditional formatting and editable chart parts',async()=>{
 const store=a.makeStore({owner:()=> 'fixture'}),raw=JSON.stringify(plan),r=await a.generateArtifact({format:'xlsx',prompt:excelPrompt,stream:async()=>({text:raw}),store:{create:(raw,format,opts)=>store.create(a.annotateArtifactLimitations(raw,format,excelPrompt),format,opts)}});
 assert.deepEqual(r.card.xlsxFeatures,{formulaCount:5,conditionalFormatCount:3,chartCount:1});
 assert.deepEqual(a.xlsxLimitations(excelPrompt,r.card),[]);
 const {bytes}=await store.read(r.card.id),book=new XLSX.Workbook();await book.xlsx.load(bytes);
 assert.equal(book.worksheets.length,2);assert.equal(book.getWorksheet('Tasks').rowCount,13);
 const dashboard=book.getWorksheet('Dashboard');
 assert.equal(dashboard.getCell('B2').value.result,4);assert.match(dashboard.getCell('B2').value.formula,/^COUNTIF\(/);
 assert.equal(dashboard.getCell('B5').value.result,12);
 assert.equal(dashboard.getCell('B6').value.result,1/3);assert.equal(dashboard.getCell('B6').numFmt,'0.0%');
 assert.equal(book.getWorksheet('Tasks').conditionalFormattings.length,3);
 const zip=await JSZip.loadAsync(bytes);
 const styles=await zip.file('xl/styles.xml').async('string');
 assert.equal([...styles.matchAll(/<fgColor rgb="([A-F0-9]+)"\/><bgColor rgb="\1"\/>/g)].length,3);
 assert.doesNotMatch(styles,/<name [^>]+\/>(?:(?!<\/font>)[^])*?<sz /);
 const chart=await zip.file('xl/charts/chart1.xml').async('string');
 assert.match(chart,/<c:barChart>/);assert.match(chart,/<c:barDir val="col"\/>/);
 assert.match(chart,/\$A\$2:\$A\$4/);assert.match(chart,/\$B\$2:\$B\$4/);
 assert.match(chart,/<c:ptCount val="3"\/>/);assert.match(chart,/<c:v>4<\/c:v>/);
 assert.match(await zip.file('xl/worksheets/sheet2.xml').async('string'),/<drawing r:id="rIdFlowDrawing"\/>/);
 assert.match(await zip.file('xl/worksheets/_rels/sheet2.xml.rels').async('string'),/Target="\.\.\/drawings\/drawing2\.xml"/);
 assert.match(await zip.file('xl/drawings/_rels/drawing2.xml.rels').async('string'),/Target="\.\.\/charts\/chart1\.xml"/);
 assert.match(await zip.file('[Content_Types].xml').async('string'),/drawingml\.chart\+xml/);
 assert.ok(!Object.keys(zip.files).some(x=>/externalLinks|vbaProject/i.test(x)));
});
test('missing capabilities are honestly disclosed when the provider returns only typed scalar values',async()=>{
 const fallback=structuredClone(plan);delete fallback.sheets[0].conditionalFormats;delete fallback.sheets[1].formulas;delete fallback.sheets[1].charts;
 fallback.sheets[1].rows=[['Done',4],['In progress',4],['Pending',4],['Total',12],['Completion rate',1/3]];
 const p=a.parsePlan(a.annotateArtifactLimitations(JSON.stringify(fallback),'xlsx',excelPrompt),'xlsx');
 assert.equal(p.sheets.length,2);
 assert.deepEqual(p.sheets.at(-1).supplements[0].rows.map(r=>r[0]),['Live Excel formulas','Embedded native chart','Native conditional formatting']);
 const book=new XLSX.Workbook();await book.xlsx.load(await a.renderBuffer(p,'xlsx'));
 assert.equal(book.worksheets.length,2);assert.equal(book.getWorksheet('Dashboard').getCell('D1').value,'Export limitations');
 assert.equal(book.getWorksheet('Dashboard').getCell('B2').value,4);
 assert.equal(book.getWorksheet('Dashboard').getCell('B2').formula,undefined);
});
test('formula and chart plans reject arbitrary expressions, external references, invalid range geometry and cycles',()=>{
 const mutations=[
   p=>p.sheets[1].formulas[0].operation='WEBSERVICE("https://untrusted.invalid")',
   p=>p.sheets[1].formulas[0].source.sheet='[External.xlsx]Tasks',
   p=>p.sheets[1].formulas[0].source.range='E2:E9999',
   p=>{p.sheets[1].formulas[0]={cell:'B2',operation:'add',refs:[{sheet:'Dashboard',cell:'B6'},{sheet:'Dashboard',cell:'B5'}]};},
   p=>p.sheets[0].conditionalFormats[0].value={formula:'WEBSERVICE("x")'},
   p=>p.sheets[1].charts[0].series[0].source.sheet='External.xlsx',
   p=>p.sheets[1].charts[0].series[0].source.range='B2:B6',
   p=>p.sheets[1].charts[0].categories.range='A2:B4',
   p=>p.sheets[1].charts[0].kind='javascript',
 ];
 for(const change of mutations){const p=structuredClone(plan);change(p);assert.throws(()=>a.parsePlan(JSON.stringify(p),'xlsx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});}
});
const modules=[
 ['Java OOP and Class Design',['Object classes and state','Methods in Java OOP','Design encapsulation with fields']],
 ['Java Collections and Data Structures',['Choosing collections for data','Java structures: set and map','Trade-offs in iteration']],
 ['Java Streams and Functional Operations',['Functional operations in Java','Streams and lazy processing','Mapping values']],
 ['Java Exception Handling',['Handling checked exceptions','Java try and catch','Resource cleanup']],
 ['Java Concurrency and Thread Safety',['Thread confinement and safety','Concurrency in Java','Coordinating executor tasks']],
 ['Java JVM and Memory Management',['Memory in the JVM','Java runtime management','Garbage collection']],
 ['Spring Boot and Dependency Injection',['Dependency injection patterns','Boot application configuration','Spring service wiring']],
 ['Spring Boot and REST APIs',['REST endpoints','Spring API routing','Boot request handlers']],
 ['Java Testing and Debugging',['Debugging Java code','Testing unit boundaries','Regression checks']],
 ['Java Interview Preparation',['Preparing for Java interviews','Interview practice','Preparation for code discussion']]
];
test('exact 100-slide masterclass accepts complete distributed heading language and real parallel waves, not a magic exact phrase',async()=>{
 const checkpoints=new Map(),scope='fixture/test15-large-deck',store=a.makeStore({owner:()=>scope}),calls=new Set();
 const checkpointStore={get:async k=>checkpoints.get(k),put:async(k,v)=>checkpoints.set(k,structuredClone(v)),remove:async k=>checkpoints.delete(k)};
 let active=0,peak=0;
 const r=await a.generateArtifact({format:'pptx',prompt:pptPrompt,artifactConcurrency:2,resumeScope:scope,currentScope:()=>scope,checkpointStore,store,
  stream:async p=>{
   if(p.text.includes('"groups":'))return {text:JSON.stringify({title:'Java Masterclass',parts:modules.map(([heading,phrases])=>({heading,detail:phrases.join('; ')}))})};
   const c=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]);
   assert.match(c.taskId,/^[a-f0-9]{16}$/);assert.ok(!calls.has(c.taskId));calls.add(c.taskId);
   const [heading,phrases]=modules.find(([h])=>h===c.group);const [first,last]=c.slideRange;
   active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,15));active--;
   return {text:JSON.stringify({filename:'Java-masterclass.pptx',title:'Java Masterclass',theme:'navy',
    slides:Array.from({length:last-first+1},(_,i)=>({title:phrases[i%phrases.length]+' | '+(first+i),body:'Explain '+phrases[i%phrases.length].toLowerCase()+' through example '+(first+i)+'.',notes:'A scoped practical lesson with no external source claims.'}))})};
  }});
 assert.equal(peak,2);assert.equal(calls.size,10);assert.equal(r.card.slideCount,100);assert.equal(checkpoints.size,0);
 const got=await store.read(r.card.id),zip=await JSZip.loadAsync(got.bytes);
 assert.equal(Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).length,100);
 assert.ok(store.preview(r.card.id,99));assert.equal(store.preview(r.card.id,100),null);
});

