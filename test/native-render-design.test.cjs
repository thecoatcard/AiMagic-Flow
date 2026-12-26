'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),JSZip=require('jszip'),zlib=require('node:zlib');
const {nativeDocumentPalette,explicitArtifactPalette,explicitPresentationStyle,validatePresentationStyle,applyArtifactTheme,pdfPalette}=require('../chat-artifact-palettes');
const {sceneFor,renderSlideSvg,renderPresentation}=require('../chat-pptx-renderer');
const {renderPdf}=require('../chat-pdf-renderer');
const {attachNativeCharts}=require('../chat-xlsx-native-charts');
const {compileWorkbookFeatures}=require('../chat-xlsx-features');
const {validateArtifactBytes}=require('../artifact-native-validation');
const request='Use a minimal presentation with no slide numbers and no title slide.\nPrimary background: #0D1117\nSecondary background: #161B22\nPrimary accent: #F89820\nSecondary accent: #2DD4BF\nPrimary text: #F0F6FC\nSecondary text: #8B949E\nError indicators: #F87171';
const custom={background:'0D1117',surface:'161B22',accent:'F89820',secondaryAccent:'2DD4BF',text:'F0F6FC',muted:'8B949E',error:'F87171'};
test('explicit native palettes and presentation options are validated, not fixed topic templates',()=>{
 assert.deepEqual(explicitArtifactPalette(request),custom);
 assert.deepEqual(explicitPresentationStyle(request),{minimal:true,showNumbers:false,firstSlide:'content'});
 assert.throws(()=>validatePresentationStyle({minimal:true,showNumbers:false,firstSlide:'<script>'}));
 for(const format of ['pdf','docx','xlsx','pptx']){
  const p=applyArtifactTheme({theme:'forest',customPalette:{unsafe:true}},format,request);assert.deepEqual(p.customPalette,custom);
 }
 assert.equal(applyArtifactTheme({theme:'forest',customPalette:custom},'pdf','A report.').customPalette,undefined,'model-supplied palette must never take effect');
 assert.equal(nativeDocumentPalette('forest',custom).paper,custom.background);
 assert.equal(pdfPalette('forest',null,custom).onDark,'#'+custom.background);
 assert.throws(()=>explicitArtifactPalette(request.replace('#0D1117','#F0F6FC')));
});
test('actual editable PPTX and preview are unbranded, follow minimal/content choice and skip numbering',async()=>{
 const plan={title:'Wetland water quality',theme:'forest',customPalette:custom,presentationStyle:explicitPresentationStyle(request),slides:[{title:'Sampling locations',body:'Measure nutrient concentration at three sites.',bullets:['Upstream','Downstream']},{title:'Seasonal readings',body:'Compare the wet and dry seasons.',layout:'content'}]};
 for(let i=0;i<2;i++){
  const scene=sceneFor(plan,i),all=scene.items.filter(e=>e.kind==='text').map(e=>e.text).join(' ');
  assert.doesNotMatch(all,/AI MAGIC FLOW|PRESENTATION|\b[01]\d\b|\d \/ 2|2 SLIDES/);
  assert.equal(scene.items[0].fill,custom.background);
  const svg=renderSlideSvg(plan,i);assert.match(svg,new RegExp(plan.slides[i].title));assert.doesNotMatch(svg,/AI MAGIC FLOW/);
 }
 const zip=await JSZip.loadAsync(await renderPresentation(plan),{checkCRC32:true});
 const xml=await zip.file('ppt/slides/slide1.xml').async('string');
 assert.match(xml,/<a:t>Sampling locations<\/a:t>/);assert.match(xml,/<a:t>Upstream<\/a:t>/);assert.doesNotMatch(xml,/AI MAGIC FLOW|2 SLIDES|<a:t>01<\/a:t>/);
 const defaultPlan={title:'Astronomy',theme:'forest',slides:[{title:'Find the Moon',body:'Observe the evening sky.',bullets:['Use binoculars']}]};
 assert.equal(sceneFor(defaultPlan,0).items[0].fill,'F4F8F5','ordinary content does not force a cover');
 assert.equal(sceneFor({...defaultPlan,slides:[{...defaultPlan.slides[0],layout:'cover'}]},0).items[0].fill,'214F3D','explicit layout is honored');
});
test('actual PDF content stream uses explicit dark background and light readable text',{skip:process.platform!=='win32'},async()=>{
 const pdf=await renderPdf({title:'Coral reef monitoring',theme:'forest',customPalette:custom,sections:[{heading:'Survey process',blocks:[{kind:'prose',text:'Observe coral health and light levels.'},{kind:'table',headers:['Metric','Value'],rows:[['Visibility','Good']]}]}]});
 assert.equal(pdf.subarray(0,5).toString(),'%PDF-');assert.ok(validateArtifactBytes(pdf,'pdf').pageCount>=1);
 const streams=[...pdf.toString('latin1').matchAll(/\/Filter \/FlateDecode\s*>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(m=>{try{return [zlib.inflateSync(Buffer.from(m[1],'latin1')).toString('latin1')];}catch{return [];}}).join('\n');
 const rgb=hex=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).join(' ');
 assert.ok(streams.includes(rgb(custom.background)+' scn'),streams.slice(0,1500));assert.ok(streams.includes(rgb(custom.text)+' scn'));
});
test('actual native editable XLSX chart XML follows selected series, chart-fill and text colors',async()=>{
 const ExcelJS=require('exceljs'),book=new ExcelJS.Workbook(),sheet=book.addWorksheet('River');sheet.addRows([['Station','Nitrate','Phosphate'],['North',4,2],['South',5,3]]);
 const chart=kind=>({kind,title:'Nutrients',categories:{sheet:'River',range:'A2:A3'},series:[{name:'Nitrate',source:{sheet:'River',range:'B2:B3'}},{name:'Phosphate',source:{sheet:'River',range:'C2:C3'}}]});
 const compiled=compileWorkbookFeatures([{name:'River',headers:['Station','Nitrate','Phosphate'],rows:[['North',4,2],['South',5,3]],charts:[chart('bar'),chart('line')]}]);
 const bytes=await attachNativeCharts(Buffer.from(await book.xlsx.writeBuffer()),compiled.charts,nativeDocumentPalette('forest',custom));
 assert.equal(validateArtifactBytes(bytes,'xlsx').sheetCount,1);
 const zip=await JSZip.loadAsync(bytes,{checkCRC32:true});
 for(const i of [1,2]){const xml=await zip.file('xl/charts/chart'+i+'.xml').async('string');for(const color of [custom.background,custom.text,custom.accent,custom.secondaryAccent])assert.ok(xml.includes('<a:srgbClr val="'+color+'"/>'),i+': '+color);assert.match(xml,/\$B\$2:\$B\$3/);assert.match(xml,/\$C\$2:\$C\$3/);}
});
