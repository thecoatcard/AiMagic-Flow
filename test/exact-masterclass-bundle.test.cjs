'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),zip=require('jszip');
const a=require('../chat-artifacts'),{createArtifactBundle}=require('../chat-artifact-bundle');
const prompt=fs.readFileSync(path.join(__dirname,'fixtures','java-streams-masterclass-user-prompt.txt'),'utf8');
test('original complete Java Streams brief drives a 125-slide fixture bundle; no real provider call or claimed technical audit',async()=>{
 const route=a.routeFiles(prompt);assert.equal(route.source,'model');assert.equal(a.longPptxSpec('pptx',prompt).target,125);
 const store=a.makeStore({owner:()=> 'exact-masterclass-fixture'}),scope='fixture-owner/chat',bundle=createArtifactBundle({formats:route.formats,deliverables:route.deliverables,scope,prompt,store,currentScope:()=>scope});
 const stages=[],calls=[];let created=0;
 assert.deepEqual(bundle.primaryFormats,['pptx']);
 const result=await a.generateArtifact({format:'pptx',prompt,guidance:'',resumeScope:scope,currentScope:()=>scope,store:{create:async(raw,fmt,opts)=>{created++;assert.equal(opts.assembledDeck,true);return store.create(raw,fmt,opts);}},runStage:(label,fn)=>{stages.push(label);return fn();},stream:async p=>{
   const c=JSON.parse(p.text.split('\nGenerate only this assigned slide group.')[0]);const [first,last]=c.slideRange,count=last-first+1;assert.ok(count<=10);assert.equal(c.originalRequest,undefined);assert.ok(c.globalLearningAndDesignBrief.includes('Teaching Methodology'));assert.ok(c.globalLearningAndDesignBrief.includes('Code Presentation'));assert.ok(!c.globalLearningAndDesignBrief.includes('Final Deliverables'));assert.ok(!c.globalLearningAndDesignBrief.includes('Module 12: Hands-On Practice'));assert.ok(c.assignedTopics.every(t=>c.groupBrief.includes(t)));assert.deepEqual(p.tools,[]);calls.push(c);
   return {text:JSON.stringify({filename:'masterclass-fixture.pptx',title:'Java Streams structural fixture',theme:'charcoal',slides:Array.from({length:count},(_,i)=>({title:'Fixture slide '+(first+i),body:(c.group+' '+c.assignedTopics.filter((_,j)=>j%count===i).join(' ')+' fixture '+(first+i)).slice(0,220),notes:'Explicitly simulated content, not a technical audit.'}))})};
 }});
 assert.equal(created,1);assert.equal(result.card.slideCount,125);assert.equal(calls.reduce((sum,c)=>sum+c.slideRange[1]-c.slideRange[0]+1,0),125);bundle.remember(result.card);
 const derived=await bundle.complete(),pdf=derived.find(c=>c.format==='pdf'),report=derived.find(c=>c.format==='txt');assert.ok(pdf&&report);assert.equal(pdf.derivedFrom,result.card.id);
 const native=await store.read(result.card.id),archive=await zip.loadAsync(native.bytes);assert.equal(Object.keys(archive.files).filter(name=>/^ppt\/slides\/slide\d+\.xml$/.test(name)).length,125);
 const pageBytes=(await store.read(pdf.id)).bytes;assert.equal((pageBytes.toString('latin1').match(/\/Type \/Page\b/g)||[]).length,125);
 const verification=(await store.read(report.id)).bytes.toString();assert.match(verification,/125 slides/);assert.match(verification,/not a factual audit/);assert.match(bundle.summary(),/Java source files/);assert.deepEqual(bundle.receipts().map(n=>[n.kind,n.state]),[['pptx','done'],['pdf','done'],['java','unsupported'],['exercises','unsupported'],['cheat-sheet','unsupported'],['verification','done']]);
});
