'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const JSZip=require('jszip');
const {makeStore,parsePlan}=require('../chat-artifacts');
const {createArtifactBundle}=require('../chat-artifact-bundle');
const {renderPresentationPdf}=require('../chat-pptx-pdf-mirror');
const {sceneFor}=require('../chat-pptx-renderer');
const {vault}=require('../flow-vault');
const deck={filename:'stream-demo.pptx',title:'Stream demo',theme:'forest',slides:[
  {title:'Pipeline basics',body:'Use a source and a terminal operation.',bullets:['source','terminal'],notes:'Presenter note only'},
  {title:'Filter and collect',visual:{kind:'process',steps:[{title:'Source',detail:'List'},{title:'Filter',detail:'Predicate'},{title:'Collect',detail:'Result'}]}}
]};
const deliverables=[{kind:'pptx',role:'primary'},{kind:'pdf',role:'dependent',relationship:'mirror'},{kind:'java',role:'dependent'},{kind:'verification',role:'dependent'}];
function bundle(store,more={}){return createArtifactBundle({deliverables,formats:['pptx'],scope:'account and conversation fixture',prompt:'Create the exact fixture presentation and PDF version',store,...more});}
test('native editable PPTX, same-scene PDF, truthful structural report and unsupported sidecar receipts',async t=>{
  const store=makeStore({owner:()=> 'alice'}),b=bundle(store);
  assert.deepEqual(b.primaryFormats,['pptx']);
  const deckCard=await store.create(JSON.stringify(deck),'pptx');
  b.remember(deckCard);
  const results=await b.complete(),pdfCard=results.find(c=>c.format==='pdf'),report=results.find(c=>c.format==='txt');
  assert.ok(pdfCard&&report);
  assert.equal(pdfCard.derivedFrom,deckCard.id);
  assert.equal(pdfCard.name,'stream-demo.pdf');
  const pptx=(await store.read(deckCard.id)).bytes,pdf=(await store.read(pdfCard.id)).bytes;
  assert.ok(pdf.subarray(0,5).equals(Buffer.from('%PDF-')));
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g)||[]).length,deck.slides.length);
  assert.equal((pdf.toString('latin1').match(/\/MediaBox \[0 0 960 540\]/g)||[]).length,deck.slides.length);
  const zip=await JSZip.loadAsync(pptx);
  for(let i=0;i<deck.slides.length;i++){
    const xml=await zip.file('ppt/slides/slide'+(i+1)+'.xml').async('string');
    assert.ok(xml.includes(deck.slides[i].title));
    assert.equal((xml.match(/<p:sp>/g)||[]).length,sceneFor(parsePlan(JSON.stringify(deck),'pptx'),i).items.length);
  }
  const reportText=(await store.read(report.id)).bytes.toString();
  assert.match(reportText,/Validated editable slide plan: 2 slides/);
  assert.match(reportText,/not a factual audit, visual inspection, Java compilation, or code-execution result/);
  assert.match(b.summary(),/Not generated separately: Java source files/);
  assert.match(b.summary(),/slide-only visual mirror/);
  assert.deepEqual(b.receipts().map(r=>[r.kind,r.state]),[['pptx','done'],['pdf','done'],['java','unsupported'],['verification','done']]);
  assert.deepEqual(bundle(store).primaryFormats,['pptx'],'complete identical requests should not silently reuse old artifacts');
  if(process.env.FLOW_BUNDLE_FIXTURE_OUTPUT){
    await fs.writeFile(path.join(process.env.FLOW_BUNDLE_FIXTURE_OUTPUT,'stream-demo.pptx'),pptx,{flag:'wx'});
    await fs.writeFile(path.join(process.env.FLOW_BUNDLE_FIXTURE_OUTPUT,'stream-demo.pdf'),pdf,{flag:'wx'});
  }
});
test('failed dependent retries across store restart without recreating primary, never cross account or changed prompt',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'flow-bundle-'));
  t.after(async()=>{if(path.basename(root).startsWith('flow-bundle-')&&path.dirname(root)===os.tmpdir())await fs.rm(root,{recursive:true,force:true});});
  let account='alice',now=Date.now();
  const crypto={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
  const v=vault({root,owner:()=>account,crypto,now:()=>now});
  let store=makeStore({owner:()=>account,vault:v,now:()=>now});
  const first=bundle({...store,derivePdf:async()=>{throw Object.assign(Error('synthetic render failure'),{code:'FLOW_ARTIFACT_RENDER_FAILED'});}});
  const card=await store.create(JSON.stringify(deck),'pptx');first.remember(card);
  assert.deepEqual(await first.complete(),[]);
  assert.match(first.summary(),/Incomplete: PDF/);
  assert.ok(store.card(card.id));
  // Secure storage is the retry source even after memory cache is gone.
  store=makeStore({owner:()=>account,vault:v,now:()=>now});
  account='bob';assert.deepEqual(bundle(store).primaryFormats,['pptx']);assert.equal(store.card(card.id),null);
  account='alice';
  assert.deepEqual(bundle(store,{prompt:'Different request'}).primaryFormats,['pptx']);
  const retry=bundle(store);
  assert.deepEqual(retry.primaryFormats,[]);
  assert.equal(retry.reusedCards[0].id,card.id);
  const result=await retry.complete();
  assert.equal(result.find(c=>c.format==='pdf').derivedFrom,card.id);
  assert.match(retry.summary(),/Reused previously completed files/);
  now+=24*60*60_000;
  assert.equal(store.card(card.id),null);
  assert.deepEqual(bundle(store).primaryFormats,['pptx']);
});
test('derivePdf rejects unknown account, source type, cancelled generation and mid-render cancellation',async()=>{
  let account='alice';const store=makeStore({owner:()=>account});
  const card=await store.create(JSON.stringify(deck),'pptx');
  await assert.rejects(store.derivePdf(card.id,{signal:AbortSignal.abort()}),e=>e.code==='FLOW_ARTIFACT_CANCELLED');
  const c=new AbortController();
  await assert.rejects(store.derivePdf(card.id,{signal:c.signal,onPage:({index})=>{if(index===0)c.abort();}}),e=>e.code==='FLOW_ARTIFACT_CANCELLED');
  account='bob';await assert.rejects(store.derivePdf(card.id),e=>e.code==='FLOW_ARTIFACT_SOURCE_EMPTY');
  account='alice';const other=await store.create(JSON.stringify({filename:'test.txt',text:'not a deck'}),'txt');
  await assert.rejects(store.derivePdf(other.id),e=>e.code==='FLOW_ARTIFACT_SOURCE_EMPTY');
  await assert.rejects(renderPresentationPdf(parsePlan(JSON.stringify(deck),'pptx'),{maxBytes:20}));
});
test('independent formats remain independent without mirror relationship; no unsupported role broadens authority',()=>{
  const store=makeStore({owner:()=> 'alice'});
  assert.deepEqual(createArtifactBundle({formats:['pdf','pptx'],store}).primaryFormats,['pdf','pptx']);
  const b=createArtifactBundle({formats:['pptx'],deliverables:[{kind:'pptx',role:'primary'},{kind:'pdf',role:'primary'},{kind:'java',role:'primary'},{kind:'unknown',role:'primary'}],store});
  assert.deepEqual(b.primaryFormats,['pptx','pdf']);
  assert.equal(b.receipts().find(r=>r.kind==='java').state,'unsupported');
});

test('same-scene mirror renders a 120-slide assembled fixture with bounded PDF bytes and exact pages',async()=>{
  const slides=Array.from({length:120},(_,i)=>({title:'Module '+(i+1),body:'A distinct fixture slide number '+(i+1),bullets:['Trace the stream pipeline.','Observe the result.']}));
  // Every group obeys the original single-model validator. The assembled deck
  // is deterministic, not an oversized untrusted model plan.
  const assembled={filename:'large-mirror.pptx',title:'Large test deck',theme:'forest',slides:[]};
  for(let i=0;i<120;i+=10)assembled.slides.push(...parsePlan(JSON.stringify({...assembled,slides:slides.slice(i,i+10)}),'pptx').slides);
  let pages=0;
  const bytes=await renderPresentationPdf(assembled,{onPage:()=>pages++});
  assert.equal(pages,120);
  assert.equal((bytes.toString('latin1').match(/\/Type \/Page\b/g)||[]).length,120);
  assert.ok(bytes.length<12*1024*1024&&bytes.subarray(0,5).equals(Buffer.from('%PDF-')));
});

test('encrypted artifact-bundle namespace has a 20-checkpoint cap and exact expiration',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'flow-bundle-cap-'));
  t.after(async()=>{if(path.basename(root).startsWith('flow-bundle-cap-')&&path.dirname(root)===os.tmpdir())await fs.rm(root,{recursive:true,force:true});});
  const crypto={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
  let account='alice',now=Date.now();
  const v=vault({root,owner:()=>account,crypto,now:()=>now});
  for(let i=0;i<20;i++)v.put('artifact-bundle',String(i).padStart(64,'0'),{fixture:i});
  assert.throws(()=>v.put('artifact-bundle','f'.repeat(64),{fixture:'overflow'}),/checkpoint limit/);
  const first='0'.repeat(64);
  v.put('artifact-bundle',first,{fixture:'replace'});
  assert.equal(v.get('artifact-bundle',first).fixture,'replace');
  account='bob';assert.equal(v.get('artifact-bundle',first),null);
  account='alice';now+=86400000;
  assert.equal(v.get('artifact-bundle',first),null);
  v.put('artifact-bundle','f'.repeat(64),{fixture:'after-expiry'});
  assert.equal(v.get('artifact-bundle','f'.repeat(64)).fixture,'after-expiry');
});
test('uncertain dependent publication after native file commit retains exact reservation and never duplicates on retry',async()=>{
 const files=new Map();
 const key=(kind,id)=>kind+':'+id;
 const v={get:(kind,id)=>structuredClone(files.get(key(kind,id))||null),put:(kind,id,value)=>files.set(key(kind,id),structuredClone(value)),remove:(kind,id)=>files.delete(key(kind,id))};
 let store=makeStore({owner:()=> 'alice',vault:v});
 const primary=await store.create(JSON.stringify(deck),'pptx');
 let derived=0;
 const b=bundle({...store,derivePdf:async(id,opts)=>{derived++;await store.derivePdf(id,opts);throw Object.assign(Error('lost response after file commit'),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});}});
 b.remember(primary);
 await assert.rejects(()=>b.complete(),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
 assert.equal(derived,1);
 const saved=[...files.entries()].find(([n])=>n.startsWith('artifact-bundle:'))[1].value;
 assert.equal(saved.pendingPublication.kind,'pdf');const reserved=saved.pendingPublication.id;
 assert.ok(files.has(key('file',reserved)));
 store=makeStore({owner:()=> 'alice',vault:v});
 assert.throws(()=>bundle(store),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
 assert.equal([...files.keys()].filter(n=>n.startsWith('file:')).length,2);
});
test('corrupt bundle checkpoint blocks new dispatch and does not silently discard known artifact references',()=>{
 const store=makeStore({owner:()=> 'alice'});
 assert.throws(()=>bundle({...store,bundleRead(){throw Error('fixture corrupted encrypted record');}}),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
 assert.throws(()=>bundle({...store,bundleRead:()=>({version:1,cards:{pptx:'missing'}})}),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
});
test('same-store cached bundle cards cannot certify lost durable parent or child records',async()=>{
 const records=new Map();
 const key=(kind,id)=>kind+':'+id;
 const v={get:(kind,id)=>structuredClone(records.get(key(kind,id))||null),put:(kind,id,value)=>records.set(key(kind,id),structuredClone(value)),remove:(kind,id)=>records.delete(key(kind,id))};
 const store=makeStore({owner:()=> 'alice',vault:v});
 const card=await store.create(JSON.stringify(deck),'pptx'),b=bundle(store);b.remember(card);
 const exact=records.get(key('file',card.id));
 records.delete(key('file',card.id));
 assert.ok(store.card(card.id),'prior in-memory card is still cached');
 assert.throws(()=>bundle(store),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
 await assert.rejects(()=>b.complete(),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
 assert.equal([...records.keys()].filter(n=>n.startsWith('file:')).length,0);
 records.set(key('file',card.id),exact);
 let deleted=false;
 await assert.rejects(()=>store.derivePdf(card.id,{onPage:()=>{if(!deleted){deleted=true;records.delete(key('file',card.id));}}}),{code:'FLOW_ARTIFACT_CANCELLED'});
 assert.equal([...records.keys()].filter(n=>n.startsWith('file:')).length,0);
 records.set(key('file',card.id),exact);
 const retry=bundle(store),created=await retry.complete(),pdf=created.find(c=>c.format==='pdf');
 assert.ok(pdf);
 records.delete(key('file',pdf.id));
 assert.ok(store.card(pdf.id));
 assert.throws(()=>retry.receipts(),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
});
