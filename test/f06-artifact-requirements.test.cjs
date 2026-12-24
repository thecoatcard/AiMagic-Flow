'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {quantity,artifactRequirements}=require('../artifact-requirements');
const a=require('../chat-artifacts');
test('native quantity contracts distinguish output targets, ranges, approximate and source-only counts',()=>{
 assert.deepEqual(quantity('Create a nine-page PDF','page',40),{unit:'page',kind:'exact',min:9,max:9,target:9});
 assert.deepEqual(quantity('Create an 8–10 page study guide','page',40),{unit:'page',kind:'range',min:8,max:10,target:9});
 assert.deepEqual(quantity('Create approximately 10 pages','page',40),{unit:'page',kind:'approx',min:9,max:11,target:10});
 assert.deepEqual(quantity('Summarize this 40-page report into 2-page PDF','page',40),{unit:'page',kind:'exact',min:2,max:2,target:2});
 assert.equal(quantity('Create a PDF titled "9 pages"','page',40),null);
 assert.equal(quantity('Explain the attached 20-page PDF','page',40),null);
 assert.equal(quantity('Create 5 slides per module','slide',150),null);
 assert.throws(()=>quantity('Create 100 pages','page',40),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
 assert.throws(()=>quantity('Create 1000 pages','page',40),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
});
test('requirements are immutable, retain explicit theme and stable topic identity, and grant no tools',()=>{
 const input={format:'pdf',prompt:'Create a 15–20 page PDF. Use cream and forest-green theme.',topics:['Core Java','Collections']};
 const req=artifactRequirements(input),again=artifactRequirements(input);
 assert.equal(req.digest,again.digest);assert.match(req.digest,/^[a-f0-9]{64}$/);
 assert.deepEqual(req.topics,[{id:'topic-1',label:'Core Java',required:true},{id:'topic-2',label:'Collections',required:true}]);
 assert.equal(req.style.theme,'forest');assert.equal(req.style.paper,'cream');
 assert.ok(Object.isFrozen(req)&&Object.isFrozen(req.length)&&Object.isFrozen(req.topics[0]));
 assert.equal(Object.hasOwn(req,'tools'),false);
 assert.notEqual(artifactRequirements({...input,prompt:'Create a 10-page PDF.'}).digest,req.digest);
});
test('short presentation range enforces actual native count, then exact approved receipt',async()=>{
 const store=a.makeStore({owner:()=> 'fixture'});
 let attempts=0;
 const slide=i=>({title:'Topic '+i,body:'Substantive local example '+i});
 const result=await a.generateArtifact({store,format:'pptx',prompt:'Create a 2 to 3 slide presentation about testing',stream:async()=>({text:JSON.stringify({filename:'fixture.pptx',title:'Fixture',theme:'teal',slides:Array.from({length:++attempts===1?4:3},(_,i)=>slide(i))})})});
 assert.equal(attempts,2);assert.equal(result.card.slideCount,3);
 const {validation,requirementsDigest}=await store.read(result.card.id);assert.equal(validation.slideCount,3);assert.match(requirementsDigest,/^[a-f0-9]{64}$/);
});
test('editable Word output states pagination is unverified rather than claiming target pages',async()=>{
 const store=a.makeStore({owner:()=> 'fixture'});
 const result=await a.generateArtifact({format:'docx',prompt:'Create a 3-page Word document about Java',store,stream:async()=>({text:JSON.stringify({filename:'fixture.docx',title:'Fixture',sections:[{heading:'Java',paragraphs:['Native text']}]})})});
 assert.deepEqual(result.card.requestedPages,[3,3]);assert.equal(result.card.pageTargetStatus,'unverified');
 assert.equal(Object.hasOwn(result.card,'pageCount'),false);
 assert.equal((await store.read(result.card.id)).validation.editable,true);
});
test('conflicting explicit lengths require clarification; possessive source length cannot become output',async()=>{
 assert.deepEqual(quantity('Summarize my 40-page source document in 2 pages','page',40),{unit:'page',kind:'exact',min:2,max:2,target:2});
 assert.throws(()=>quantity('Create a 5-slide PPTX with exactly 6 slides','slide',150),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
 assert.equal(artifactRequirements({format:'pptx',prompt:'Create a presentation not 5 slides',exactSlides:5}).length,null);
 let calls=0;
 await assert.rejects(()=>a.generateArtifact({format:'pptx',prompt:'Create a 5-slide PPTX with exactly 6 slides',stream:async()=>{calls++;},store:{create(){calls++;}}}),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
 assert.equal(calls,0);
});
