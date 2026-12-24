'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),ExcelJS=require('exceljs'),JSZip=require('jszip');
const a=require('../chat-artifacts'),{requestedWorkbookSheetCount}=require('../chat-xlsx-sheet-count');
const plan=n=>({filename:'Workbook.xlsx',title:'Workbook',sheets:Array.from({length:n},(_,i)=>({name:'Sheet '+(i+1),headers:['Topic','Value'],rows:[['Row '+(i+1),i+1]]}))});
const ownStore=()=>a.makeStore({owner:()=> 'fixture'});
test('worksheet count parser recognizes affirmative word and digit quantities, not source, approximate or ambiguous counts',()=>{
 for(const [prompt,count] of [
 ['Create a downloadable Excel tracker with two sheets, 12 sample tasks',2],
 ['Build an XLSX with exactly 7 worksheets',7],
 ['Create a 4-sheet Excel workbook',4],
 ['Create a workbook; I need six sheets named A, B, C, D, E and F',6],
 ['Create exactly 15 worksheets',15],
 ['Create workbook from an existing file with 5 sheets',null],
 ['Create workbook from an existing file with 5 sheets. I need 2 sheets',2],
 ['Create a workbook with 2 sheets or 3 sheets',null],
 ['Create a workbook with 2–3 sheets',null],
 ['Create workbook with at least two sheets',null],
 ['Create two worksheets and another 3 sheets',null],
 ['Create a workbook with three sheets. Include four worksheets.',null],
 ])assert.equal(requestedWorkbookSheetCount(prompt),count,prompt);
});
test('exact two tabs: extra provider-authored unrelated disclosure tab is rejected and repaired once, not silently deleted',async()=>{
 const prompt='Create a downloadable Excel tracker with two sheets. Disclose anything that cannot be supported.';
 const store=ownStore(),invalid=plan(3),correct=plan(2);invalid.sheets[2]={name:'Disclosures',headers:['Feature','Status'],rows:[['Unrequested notifications','Not supported']]};
 let attempts=0,publishes=0;
 const result=await a.generateArtifact({format:'xlsx',prompt,stream:async p=>{assert.match(p.systemInstruction,/Exactly 2 worksheets total/);return{text:JSON.stringify(++attempts===1?invalid:correct)};},store:{create:(raw,f,o)=>{publishes++;return store.create(a.annotateArtifactLimitations(raw,f,prompt),f,o);}}});
 assert.equal(attempts,2);assert.equal(publishes,1);assert.equal(result.card.sheetCount,2);
 const book=new ExcelJS.Workbook();await book.xlsx.load((await store.read(result.card.id)).bytes);
 assert.deepEqual(book.worksheets.map(s=>s.name),['Sheet 1','Sheet 2']);assert.equal(book.getWorksheet('Sheet 2').getCell('A2').value,'Row 2');
});
test('arbitrary exact counts do not publish a mismatched plan; ambiguous count reports actual count, invalid bounds do not dispatch',async()=>{
 const store=ownStore(),prompt='Build an XLSX with exactly 7 worksheets';
 const ok=await a.generateArtifact({format:'xlsx',prompt,stream:async p=>{assert.match(p.systemInstruction,/Exactly 7 worksheets total/);return{text:JSON.stringify(plan(7))};},store});
 assert.equal(ok.card.sheetCount,7);
 let calls=0;
 await assert.rejects(a.generateArtifact({format:'xlsx',prompt,stream:async()=>{calls++;return{text:JSON.stringify(plan(6))};},store:{create:()=>assert.fail('must not publish wrong count')}}),{code:'FLOW_ARTIFACT_PLAN_INVALID',documentReason:'xlsxCount'});assert.equal(calls,2);
 const ambiguous=await a.generateArtifact({format:'xlsx',prompt:'Create workbook with 2 sheets or 3 sheets',stream:async p=>{assert.doesNotMatch(p.systemInstruction,/MANDATORY WORKBOOK LENGTH/);return{text:JSON.stringify(plan(3))};},store});assert.equal(ambiguous.card.sheetCount,3);
 await assert.rejects(a.generateArtifact({format:'xlsx',prompt:'Create XLSX with exactly 13 worksheets',stream:()=>assert.fail('out of bounds must not dispatch'),store}),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
});
test('exact source-backed workbook keeps native verified provenance and missing-feature disclosure beside table, preserving two tabs',async()=>{
 const prompt='Create an XLSX report with two sheets and a live chart from the retrieved data.';
 const p=plan(2);p.sheets[0].rows[0][0]='Retrieved [S1]';
 const store=ownStore(),result=await a.generateEvidenceArtifact({format:'xlsx',prompt,evidence:[{heading:'Retrieved text',text:'Verified source [S1]',url:'https://example.org/source'}],stream:async p=>{assert.match(p.systemInstruction,/Exactly 2 worksheets total/);return{text:JSON.stringify(planWithEvidence())};},store:{create:(raw,fmt,o)=>store.create(a.annotateArtifactLimitations(raw,fmt,prompt),fmt,o)}});
 function planWithEvidence(){return p;}
 assert.equal(result.card.sheetCount,2);
 const book=new ExcelJS.Workbook();await book.xlsx.load((await store.read(result.card.id)).bytes);
 const sheet=book.getWorksheet('Sheet 2');
 assert.equal(sheet.getCell('D1').value,'Retrieved sources');assert.equal(sheet.getCell('F3').value,'https://example.org/source');
 assert.equal(sheet.getCell('D6').value,'Export limitations');assert.equal(sheet.getCell('D8').value,'Embedded native chart');
 assert.equal(sheet.getCell('A2').value,'Row 2');assert.equal(book.worksheets.length,2);
});
test('supplemental notes preserve primary data and move editable chart clear of supplemental columns',async()=>{
 const raw={filename:'Dashboard.xlsx',title:'Dashboard',sheets:[{name:'Dashboard',headers:['Status','Value'],rows:[['Done',3],['Pending',4]],charts:[{kind:'column',title:'Status',categories:{sheet:'Dashboard',range:'A2:A3'},series:[{name:'Count',source:{sheet:'Dashboard',range:'B2:B3'}}]}],supplements:[{title:'Sources and assumptions',headers:['Title','URL'],rows:[['Source','Provided input']]}]}]};
 const bytes=await a.renderBuffer(a.parsePlan(JSON.stringify(raw),'xlsx'),'xlsx'),zip=await JSZip.loadAsync(bytes);
 const book=new ExcelJS.Workbook();await book.xlsx.load(bytes);
 assert.equal(book.worksheets.length,1);assert.equal(book.getWorksheet('Dashboard').getCell('B2').value,3);
 assert.equal(book.getWorksheet('Dashboard').getCell('D1').value,'Sources and assumptions');
 const drawing=await zip.file('xl/drawings/drawing1.xml').async('string');
 assert.match(drawing,/<xdr:col>6<\/xdr:col>/);
});


test('runtime owns disclosure supplements and rejects model duplicate/unrequested disclosures or supplemental content without explicit count',async()=>{
 for(const prompt of ['Create an XLSX with two sheets','Create an XLSX workbook']){
  const bad=plan(2),valid=plan(2),store=ownStore();let calls=0;
  bad.sheets[1].supplements=[{title:prompt.includes('two sheets')?'Disclosures':'Unrequested supplement',headers:['Feature','Status'],rows:[['Unrequested Gantt chart','Not supported']]}];
  const result=await a.generateArtifact({format:'xlsx',prompt,stream:async()=>({text:JSON.stringify(++calls===1?bad:valid)}),store});
  assert.equal(calls,2);assert.equal(result.card.sheetCount,2);
  const book=new ExcelJS.Workbook();await book.xlsx.load((await store.read(result.card.id)).bytes);
  assert.equal(book.getWorksheet('Sheet 2').getCell('D1').value,null);
 }
});
