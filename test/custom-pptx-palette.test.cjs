'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const a=require('../chat-artifacts'),p=require('../chat-artifact-palettes'),renderer=require('../chat-pptx-renderer');
const exact=fs.readFileSync(path.join(__dirname,'fixtures','java-streams-masterclass-user-prompt.txt'),'utf8');
const expected={background:'0D1117',surface:'161B22',accent:'F89820',secondaryAccent:'2DD4BF',text:'F0F6FC',muted:'8B949E',error:'F87171'};
const bulletStyle=`Create a downloadable 2-slide PowerPoint presentation about Java Streams.\n- Primary background: Deep charcoal #0D1117\n- Secondary background: Dark slate #161B22\n- Primary accent: Java orange #F89820\n- Secondary accent: Teal #2DD4BF\n- Primary text: Off-white #F0F6FC\n- Secondary text: Muted gray #8B949E\n- Error indicators: Soft red #F87171`;
const model={filename:'fixture.pptx',title:'Java Streams',theme:'navy',slides:[{title:'Learning roadmap',body:'Java Streams, from foundations to mastery.',bullets:['Pipeline operations','Practical examples']},{title:'Pipeline errors',visual:{kind:'canvas',elements:[{kind:'rect',x:100,y:100,w:800,h:800,fill:'error'},{kind:'text',x:150,y:150,w:700,h:200,text:'Terminal operation consumed the stream',size:25,color:'ink',bold:true,align:'center'}]}}]};
test('exact user masterclass table and update bullets resolve to identical explicit HEX roles',()=>{
 assert.deepEqual(p.explicitPptxPalette(exact),expected);assert.deepEqual(p.explicitPptxPalette(bulletStyle),expected);
 assert.equal(p.explicitPptxPalette('Use a forest theme.'),null);
 assert.equal(p.explicitPptxPalette('Show the color #0D1117 in code samples.'),null);
 assert.equal(p.explicitPptxPalette('```\nPrimary background: #0D1117\n```'),null);
});
test('invalid, conflicting, incomplete, and low-contrast explicit palettes fail before any generation',async()=>{
 for(const request of [bulletStyle.replace('#0D1117','#F0F6FC'),bulletStyle.replace('#F89820','url(https://bad.example)'),bulletStyle.replace('#0D1117','#FFF'),bulletStyle+'\nPrimary accent: #FF00FF']){
  let calls=0;await assert.rejects(a.generateArtifact({format:'pptx',prompt:request,stream:async()=>{calls++;},store:{create:()=>assert.fail('must not publish')}}),{code:'FLOW_ARTIFACT_PALETTE_INVALID'});assert.equal(calls,0);
 }
 assert.throws(()=>p.validateCustomPalette({...expected,background:'url(https://bad.example)'}),{code:'FLOW_ARTIFACT_PALETTE_INVALID'});
});
test('model cannot pass a custom palette; only locally validated palettes pass trusted store parsing',()=>{
 const authored={...model,customPalette:expected};assert.throws(()=>a.parsePlan(JSON.stringify(authored),'pptx'),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
 assert.deepEqual(a.parsePlan(JSON.stringify(authored),'pptx',{trustedPalette:true}).customPalette,expected);
 assert.throws(()=>a.parsePlan(JSON.stringify({...authored,customPalette:{...expected,error:'bad'}}),'pptx',{trustedPalette:true}),{code:'FLOW_ARTIFACT_PLAN_INVALID'});
});
test('real native editable short deck and restored SVG previews use exact seven colors and readable badges', {skip:process.platform!=='win32'},async()=>{
 const store=a.makeStore({owner:()=> 'custom-fixture'});const result=await a.generateArtifact({format:'pptx',prompt:bulletStyle,stream:async()=>({text:JSON.stringify(model)}),store});
 const bytes=(await store.read(result.card.id)).bytes;const zip=await require('jszip').loadAsync(bytes);let xml='';for(let i=1;i<=2;i++)xml+=await zip.file('ppt/slides/slide'+i+'.xml').async('string');
 for(const color of Object.values(expected)){assert.ok(xml.includes('val="'+color+'"'),color);}
 assert.match(xml,/<a:t>Learning roadmap<\/a:t>/);assert.match(xml,/<a:t>Terminal operation consumed the stream<\/a:t>/);
 const svg=Buffer.from(store.preview(result.card.id,0).svgDataUrl.split(',')[1],'base64').toString();for(const role of ['background','surface','accent','secondaryAccent','text','muted'])assert.ok(svg.includes('#'+expected[role]),role);
 const svg2=Buffer.from(store.preview(result.card.id,1).svgDataUrl.split(',')[1],'base64').toString();assert.ok(svg2.includes('#F87171'));
 const plan=a.parsePlan(JSON.stringify({...model,customPalette:expected}),'pptx',{trustedPalette:true});const scene=renderer.sceneFor(plan,0);
 const badge=scene.items.find(e=>e.kind==='text'&&e.text==='01');const backing=scene.items.find(e=>e.kind==='ellipse'&&e.x===1138&&e.y===35);assert.ok(badge&&backing);assert.ok(p.contrast(badge.color,backing.fill)>=4.5);
});
test('original exact 100–150-slide prompt yields real 125-slide editable native deck, same authored palette through every group', {skip:process.platform!=='win32'},async()=>{
 const store=a.makeStore({owner:()=> 'long-custom-fixture'});let calls=0;
 const result=await a.generateArtifact({format:'pptx',prompt:exact,store,stream:async params=>{
  calls++;const ctx=JSON.parse(params.text.split('\nGenerate only this assigned slide group.')[0]);const [first,last]=ctx.slideRange;
  return {text:JSON.stringify({filename:'section.pptx',title:'Java Streams Course',theme:calls%2?'forest':'navy',slides:Array.from({length:last-first+1},(_,i)=>({title:'Lesson '+(first+i),body:(ctx.group+' '+ctx.assignedTopics.filter((_,j)=>j%(last-first+1)===i).join(' ')+' lesson '+(first+i)).slice(0,220),notes:'Example'}))})};
 }});
 assert.ok(calls>12);assert.equal(result.card.slideCount,125);const bytes=(await store.read(result.card.id)).bytes;const zip=await require('jszip').loadAsync(bytes);const files=Object.keys(zip.files).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n));assert.equal(files.length,125);
 for(const n of files){const xml=await zip.file(n).async('string');assert.ok(xml.includes('val="0D1117"')&&xml.includes('val="F89820"')&&xml.includes('val="F0F6FC"'),n);}
 const svg=Buffer.from(store.preview(result.card.id,124).svgDataUrl.split(',')[1],'base64').toString();assert.match(svg,/#0D1117/);assert.match(svg,/#F89820/);assert.match(svg,/#F0F6FC/);
});
