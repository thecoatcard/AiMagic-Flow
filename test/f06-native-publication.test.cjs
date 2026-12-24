'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const JSZip=require('jszip');
const a=require('../chat-artifacts');
const samples={
 docx:{title:'Fixture',sections:[{heading:'One',paragraphs:['Café and नमस्ते']}]},
 pdf:{title:'Fixture',sections:[{heading:'One',paragraphs:['Café and नमस्ते']}]},
 pptx:{title:'Fixture',theme:'charcoal',slides:[{title:'One',body:'Native editable example'}]},
 xlsx:{title:'Fixture',sheets:[{name:'Tasks',headers:['Name','Status'],rows:[['A','Ready']]}]}
};
const raw=f=>JSON.stringify({filename:'fixture.'+f,...samples[f]});
const fakeVault=()=>{const writes=[];return {writes,put(...args){writes.push(args);}};};
for(const f of ['docx','pptx','xlsx','pdf'])test('native '+f+' rejects a magic-only output before card or vault write',async()=>{
 const vault=fakeVault(),bytes=f==='pdf'?Buffer.from('%PDF-1.3'):Buffer.from([80,75,3,4]);
 const store=a.makeStore({owner:()=> 'fixture',vault,render:async()=>bytes});
 await assert.rejects(()=>store.create(raw(f),f),{code:'FLOW_ARTIFACT_RENDER_FAILED'});
 assert.equal(vault.writes.length,0);
});
test('native office rejects a well-formed ZIP with no required document',async()=>{
 const z=new JSZip();z.file('fake.xml','<fake/>');
 const bytes=await z.generateAsync({type:'nodebuffer'});
 const vault=fakeVault(),store=a.makeStore({owner:()=> 'fixture',vault,render:async()=>bytes});
 await assert.rejects(()=>store.create(raw('pptx'),'pptx'),{code:'FLOW_ARTIFACT_RENDER_FAILED'});
 assert.equal(vault.writes.length,0);
});
test('explicit 9-page PDF cannot publish a 1-page generated result',async()=>{
 const vault=fakeVault(),store=a.makeStore({owner:()=> 'fixture',vault});
 await assert.rejects(()=>a.generateArtifact({format:'pdf',prompt:'Create a 9-page PDF',store,stream:async()=>({text:raw('pdf')})}),{code:'FLOW_ARTIFACT_PAGE_TARGET'});
 assert.equal(vault.writes.length,0);
});
test('actual native PDF and Office files still create validated receipts',async()=>{
 const store=a.makeStore({owner:()=> 'fixture'});
 for(const f of Object.keys(samples)){
  const card=await store.create(raw(f),f),record=await store.read(card.id);
  assert.ok(record.bytes.length>1000);
  assert.equal(card.bytes,record.bytes.length);
 }
});
test('native package rejects malformed XML, wrong content type, missing relationship target and external loads',async()=>{
 const plan=a.parsePlan(raw('pptx'),'pptx'),good=await a.renderBuffer(plan,'pptx');
 const mutations=[
  async zip=>zip.file('ppt/slides/slide1.xml','<broken'),
  async zip=>{const path='[Content_Types].xml',text=await zip.file(path).async('string');zip.file(path,text.replace('presentationml.slide+xml','spreadsheetml.worksheet+xml'));},
  async zip=>{zip.remove('ppt/slides/slide1.xml');},
  async zip=>{const path='ppt/_rels/presentation.xml.rels',text=await zip.file(path).async('string');zip.file(path,text.replace('Target="slides/slide1.xml"','Target="https://example.invalid/private" TargetMode="External"'));},
  async zip=>{const path='ppt/slides/slide1.xml',text=await zip.file(path).async('string');zip.file(path,text.replace(/\?>\s*</,'?><!DOCTYPE p:sld [<!ENTITY leaked SYSTEM "file:///fixture">]><'));},
  async zip=>zip.file('ppt/embeddings/unsafe.xml','<fixture/>'),
 ];
 for(const mutate of mutations){
  const zip=await JSZip.loadAsync(good);await mutate(zip);
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  const vault=fakeVault(),store=a.makeStore({owner:()=> 'fixture',vault,render:async()=>bytes});
  await assert.rejects(()=>store.create(raw('pptx'),'pptx'),{code:'FLOW_ARTIFACT_RENDER_FAILED'});
  assert.equal(vault.writes.length,0);
 }
});
test('ZIP native gate rejects central/local inconsistency and CRC corruption before any save',async()=>{
 const plan=a.parsePlan(raw('xlsx'),'xlsx'),good=await a.renderBuffer(plan,'xlsx');
 const bad=[Buffer.from(good),Buffer.from(good),Buffer.from(good)];
 bad[0].writeUInt32LE(0xffffffff,22); // invalid declared local expanded size
 bad[1].writeUInt16LE(1,6); // invalid encrypted local flags
 const firstSize=bad[2].readUInt32LE(18),firstData=30+bad[2].readUInt16LE(26)+bad[2].readUInt16LE(28);
 assert.ok(firstSize>0);bad[2][firstData]^=1; // incorrect payload CRC or compressed stream
 for(const bytes of bad){
  const vault=fakeVault(),store=a.makeStore({owner:()=> 'fixture',vault,render:async()=>bytes});
  await assert.rejects(()=>store.create(raw('xlsx'),'xlsx'),{code:'FLOW_ARTIFACT_RENDER_FAILED'});
  assert.equal(vault.writes.length,0);
 }
});
test('PDF native gate rejects incorrect xref/root and incomplete page tree',async()=>{
 const plan=a.parsePlan(raw('pdf'),'pdf'),good=await a.renderBuffer(plan,'pdf');
 const source=good.toString('latin1'),bad=[
  Buffer.from(source.replace(/(startxref\n)\d+/, '$10'),'latin1'),
  Buffer.from(source.replace(/\/Count 1\b/,'/Count 9'),'latin1'),
  Buffer.from(source.replace(/\/Kids \[\d+ 0 R\]/,'/Kids [0 0 R]'),'latin1')
 ];
 for(const bytes of bad){
  const vault=fakeVault(),store=a.makeStore({owner:()=> 'fixture',vault,render:async()=>bytes});
  await assert.rejects(()=>store.create(raw('pdf'),'pdf'),{code:'FLOW_ARTIFACT_RENDER_FAILED'});
  assert.equal(vault.writes.length,0);
 }
});
test('restored artifact is tied to its validated byte digest; old or changed receipt does not open',async()=>{
 const saved=new Map();
 const vault={put(kind,id,value){saved.set(id,structuredClone(value));},get(kind,id){return structuredClone(saved.get(id));}};
 const first=a.makeStore({owner:()=> 'fixture',vault});
 const card=await first.create(raw('pptx'),'pptx'),record=await first.read(card.id);
 assert.equal(record.validation.slideCount,1);
 const bytes=record.bytes;bytes.fill(0);
 assert.notEqual((await first.read(card.id)).bytes[0],0);
 const fresh=()=>a.makeStore({owner:()=> 'fixture',vault});
 assert.equal((await fresh().read(card.id)).validation.sha256,record.validation.sha256);
 const value=saved.get(card.id),old=structuredClone(value);
 delete value.validation;assert.equal(await fresh().read(card.id),null);
 saved.set(card.id,{...old,bytes:Buffer.from([80,75,3,4]).toString('base64')});assert.equal(await fresh().read(card.id),null);
 saved.set(card.id,{...old,previewDigest:'0'.repeat(64)});assert.equal(await fresh().read(card.id),null);
});
