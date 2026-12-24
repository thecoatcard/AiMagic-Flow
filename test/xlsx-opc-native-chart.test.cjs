'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const JSZip=require('jszip'),path=require('node:path').posix;
const {parsePlan,renderBuffer}=require('../chat-artifacts');
const DRAWING='application/vnd.openxmlformats-officedocument.drawing+xml';
const CHART='application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const chart=(kind,title)=>({kind,title,categories:{sheet:'Sample',range:'A2:A4'},series:[{name:'Tasks',source:{sheet:'Sample',range:'B2:B4'}}]});
test('XLSX native chart OPC package registers exact fixed drawing/chart content types and only internal resolvable relationships',async()=>{
 const plan=parsePlan(JSON.stringify({filename:'Chart-integrity.xlsx',title:'Native chart integrity',sheets:[
  {name:'Sample',headers:['Status','Tasks'],rows:[['Pending',2],['Working',3],['Done',4]],conditionalFormats:[{range:'B2:B4',operator:'greaterThan',value:2,color:'success'}],charts:[chart('bar','Status bar'),chart('line','Status line')]},
  {name:'Dashboard',headers:['Metric','Value'],rows:[['Total',null]],formulas:[{cell:'B2',operation:'sum',source:{sheet:'Sample',range:'B2:B4'}}],charts:[chart('column','Status column')]}
 ]}),'xlsx');
 const zip=await JSZip.loadAsync(await renderBuffer(plan,'xlsx'),{checkCRC32:true});
 const manifest=await zip.file('[Content_Types].xml').async('string');
 const overrides=[...manifest.matchAll(/<Override PartName="([^"]+)" ContentType="([^"]+)"\/>/g)];
 assert.equal(new Set(overrides.map(m=>m[1])).size,overrides.length,'each OPC part has one override');
 const types=new Map(overrides.map(m=>[m[1],m[2]]));
 for(const index of [1,2]){
  const sheet='xl/worksheets/sheet'+index+'.xml',drawing='xl/drawings/drawing'+index+'.xml';
  assert.equal(types.get('/'+drawing),DRAWING,'Excel SpreadsheetDrawing fixed content type');
  const sr=await zip.file('xl/worksheets/_rels/sheet'+index+'.xml.rels').async('string');
  const sheetMatch=sr.match(/<Relationship Id="([^"]+)" Type="[^"]+\/drawing" Target="([^"]+)"\/>/);
  assert.ok(sheetMatch);
  assert.equal(path.normalize(path.join(path.dirname(sheet),sheetMatch[2])),drawing);
  assert.ok((await zip.file(sheet).async('string')).includes('<drawing r:id="'+sheetMatch[1]+'"/>'));
  const dr=await zip.file('xl/drawings/_rels/drawing'+index+'.xml.rels').async('string');
  const chartMatches=[...dr.matchAll(/<Relationship Id="([^"]+)" Type="[^"]+\/chart" Target="([^"]+)"\/>/g)];
  assert.equal(chartMatches.length,index===1?2:1);
  const drawingXml=await zip.file(drawing).async('string');
  for(const match of chartMatches){
   const chartPart=path.normalize(path.join(path.dirname(drawing),match[2]));
   assert.ok(zip.file(chartPart));assert.equal(types.get('/'+chartPart),CHART);
   assert.match(drawingXml,new RegExp('r:id="'+match[1]+'"'));
   assert.match(await zip.file(chartPart).async('string'),/\$B\$2:\$B\$4/);
  }
  assert.doesNotMatch(sr+dr,/TargetMode="External"/);
 }
 assert.doesNotMatch(manifest,/drawingml\.drawing\+xml/);
 assert.equal([...types].filter(([,v])=>v===DRAWING).length,2);
 assert.equal([...types].filter(([,v])=>v===CHART).length,3);
});
test('XLSX font canonicalizer tolerates attributes/whitespace and fails closed on unknown children',async()=>{
 const {attachNativeCharts}=require('../chat-xlsx-native-charts');
 const makeZip=async styles=>{
  const zip=new JSZip();
  zip.file('xl/styles.xml',styles);
  zip.file('[Content_Types].xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  return zip.generateAsync({type:'nodebuffer'});
 };
 const messy='<?xml version="1.0"?><styleSheet><fonts><font x="1">\n  <name val="Arial"/>\n  <sz val="11"></sz>\n  <b/>\n</font></fonts></styleSheet>';
 const out=await attachNativeCharts(await makeZip(messy),[]);
 const fixed=await (await JSZip.loadAsync(out)).file('xl/styles.xml').async('string');
 assert.match(fixed,/<font x="1"><b\/><sz val="11"><\/sz><name val="Arial"\/><\/font>/);
 const unknown='<?xml version="1.0"?><styleSheet><fonts><font><evil/><sz val="11"/></font></fonts></styleSheet>';
 await assert.rejects(attachNativeCharts(await makeZip(unknown),[]),/Unexpected workbook font/);
});
test('XLSX compound disclosures supplement title is rejected on exact sheet count and fallback uses charcoal',async()=>{
 const a=require('../chat-artifacts'),{THEMES,DEFAULT_THEME}=require('../chat-artifact-palettes');
 assert.equal(DEFAULT_THEME,'charcoal');
 const prompt='Create an XLSX with two sheets';
 const bad={filename:'Book.xlsx',title:'Book',sheets:[{name:'One',headers:['A'],rows:[['1']]},{name:'Two',headers:['A'],rows:[['2']],supplements:[{title:'Notes & Disclosures',headers:['Note'],rows:[['Extra']]}]}]};
 const ok={filename:'Book.xlsx',title:'Book',sheets:[{name:'One',headers:['A'],rows:[['1']]},{name:'Two',headers:['A'],rows:[['2']]}]};
 let calls=0;
 const res=await a.generateArtifact({format:'xlsx',prompt,store:a.makeStore({owner:()=> 'fixture'}),stream:async()=>({text:JSON.stringify(++calls===1?bad:ok)})});
 assert.equal(calls,2);assert.equal(res.card.sheetCount,2);assert.equal(res.card.theme,'charcoal');
 const bytes=await renderBuffer({filename:'Default.xlsx',title:'Default',sheets:[{name:'Data',headers:['A'],rows:[['1']]}]},'xlsx');
 const styles=await (await JSZip.loadAsync(bytes)).file('xl/styles.xml').async('string');
 assert.ok(styles.includes(THEMES.charcoal.dark));assert.ok(!styles.includes('193B65'));
});
