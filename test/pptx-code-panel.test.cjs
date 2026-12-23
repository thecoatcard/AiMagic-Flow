'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parsePlan}=require('../chat-artifacts');
const {sceneFor,renderSlideSvg,renderPresentation}=require('../chat-pptx-renderer');
const {renderPresentationPdf}=require('../chat-pptx-pdf-mirror');
const {contrast}=require('../chat-artifact-palettes');
const palette={background:'0D1117',surface:'161B22',accent:'F89820',secondaryAccent:'2DD4BF',text:'F0F6FC',muted:'8B949E',error:'F87171'};
const visual={kind:'code',language:'Java',lines:[
  'List<Integer> nums = List.of(1, 2, 3);',
  'var result = nums.stream()',
  '    .filter(n -> n > 1)',
  '    .toList(); // keep matching items',
  '',
  'System.out.println(result);',
  'String html = "<script>";'
],output:['[2, 3]']};
const deck={filename:'streams.pptx',title:'Java Streams',theme:'navy',slides:[{title:'Filtering in Java Streams',visual}],customPalette:palette};
const parse=v=>parsePlan(JSON.stringify({...deck,slides:[{title:'Java Streams',visual:v}]}),'pptx',{trustedPalette:true});
test('code schema preserves literal indentation, blank lines and output; rejects nonliteral and oversize inputs',()=>{
 assert.deepEqual(parse(visual).slides[0].visual,visual);
 for(const patch of [{lines:['a\nb']},{lines:['a\tb']},{lines:['x'.repeat(83)]},{lines:Array(11).fill('x')},{output:['one','two','three','four']},{lines:['漢字']},{script:'run'},{language:'<html>'}])
   assert.throws(()=>parse({...visual,...patch}),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
});
test('all code runs preserve their full source and safe colors; worst-case panel remains within slide',()=>{
 const plan=parse({...visual,lines:Array(10).fill(' '.repeat(5)+'x'.repeat(77)),output:Array(3).fill('y'.repeat(82))});
 const scene=sceneFor(plan,0),mono=scene.items.filter(e=>e.font==='mono');
 assert.equal(mono.length,23);
 for(const e of mono){
   assert.ok(e.size>=15&&e.y+e.h<=636&&e.x+e.w<=1216&&e.text.length*e.size*.67<=e.w,JSON.stringify(e));
   if(e.runs){assert.equal(e.runs.map(r=>r.text).join(''),e.text);assert.ok(e.runs.every(r=>contrast(r.color,palette.surface)>=4.5));}
 }
 const svg=renderSlideSvg(parse(visual),0);
 assert.match(svg,/Consolas, monospace/);assert.match(svg,/xml:space="preserve"/);assert.match(svg,/#F89820">var/);assert.match(svg,/#8B949E">\/\/ keep matching items/);
 assert.match(svg,/&lt;script&gt;/);assert.doesNotMatch(svg,/<script>/);
 assert.match(svg,/ILLUSTRATIVE OUTPUT \(not executed\)/);
});
test('real editable PPTX uses native text runs with Consolas and exact colors; PDF uses identical scene and one page', {skip:process.platform!=='win32'},async()=>{
 const plan=parse(visual);
 const bytes=await renderPresentation(plan);
 const zip=await require('jszip').loadAsync(bytes);
 const xml=await zip.file('ppt/slides/slide1.xml').async('string');
 assert.match(xml,/typeface="Consolas"/);assert.match(xml,/val="F89820"/);assert.match(xml,/val="2DD4BF"/);assert.match(xml,/&lt;script&gt;/);
 assert.match(xml,/<a:t[^>]*>var<\/a:t>/);assert.match(xml,/<a:t[^>]*>    \.filter/);assert.match(xml,/<a:t[^>]*>\[2, 3\]<\/a:t>/);
 assert.doesNotMatch(xml,/<p:pic(?:\s|>)/);
 const pdf=await renderPresentationPdf(plan);
 assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g)||[]).length,1);
 assert.match(pdf.toString('latin1'),/Consolas/);
 if(process.env.FLOW_CODE_FIXTURE_PDF)require('node:fs').writeFileSync(process.env.FLOW_CODE_FIXTURE_PDF,pdf);
});

