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
test('classic PDF generated profile denies escaped action key and unsupported filter array without opening',()=>{
 const {validateArtifactBytes}=require('../artifact-native-validation');
 const fixture=(catalogSuffix='',filter='')=>{
  const objects=[
   '<<\n/Type /Catalog\n/Pages 2 0 R\n'+catalogSuffix+'\n>>',
   '<<\n/Type /Pages\n/Count 1\n/Kids [3 0 R]\n>>',
   '<<\n/Type /Page\n/Parent 2 0 R\n/Contents 4 0 R\n/Resources 5 0 R\n>>',
   '<<\n/Length 3\n'+filter+'\n>>\nstream\nq Q\nendstream',
   '<<\n>>'
  ];
  let pdf='%PDF-1.3\n';const offsets=[];
  objects.forEach((obj,i)=>{offsets.push(Buffer.byteLength(pdf,'latin1'));pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';});
  const xref=Buffer.byteLength(pdf,'latin1');
  pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<<\n/Size 6\n/Root 1 0 R\n>>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(pdf,'latin1');
 };
 assert.equal(validateArtifactBytes(fixture(),'pdf').pageCount,1);
 for(const bytes of [fixture('/OpenAction null'),fixture('/Open#41ction null'),fixture('/Type /ObjStm'),fixture('','/Filter [/FlateDecode]')])
  assert.throws(()=>validateArtifactBytes(bytes,'pdf'),{code:'FLOW_ARTIFACT_NATIVE_INVALID'});
});
test('presentation validator rejects an active action tag or unknown internal relationship type',async()=>{
 const {validateArtifactBytes}=require('../artifact-native-validation'),plan=a.parsePlan(raw('pptx'),'pptx'),good=await a.renderBuffer(plan,'pptx');
 for(const mutate of [
  async zip=>{const file='ppt/slides/slide1.xml',text=await zip.file(file).async('string');zip.file(file,text.replace('</p:sld>','<a:hlinkClick action="ppaction://program"/></p:sld>'));},
  async zip=>{const file='ppt/_rels/presentation.xml.rels',text=await zip.file(file).async('string');zip.file(file,text.replace('/relationships/slideMaster"','/relationships/unverifiedAction"'));}
 ]){
  const zip=await JSZip.loadAsync(good);await mutate(zip);
  assert.throws(()=>validateArtifactBytes(Buffer.alloc(0),'pptx'),{code:'FLOW_ARTIFACT_NATIVE_INVALID'});
  const bytes=await zip.generateAsync({type:'nodebuffer'});
  assert.throws(()=>validateArtifactBytes(bytes,'pptx',plan),{code:'FLOW_ARTIFACT_NATIVE_INVALID'});
 }
});
test('native workbook readback verifies exact cell values, formula result, CF criteria and chart source/cache',async()=>{
 const {validateArtifactBytes}=require('../artifact-native-validation');
 const plan=a.parsePlan(JSON.stringify({filename:'fixture.xlsx',title:'Fixture',sheets:[
  {name:'Tasks',headers:['Task','Status'],rows:[['A','Ready'],['B','Ready'],['C','Pending']],
   conditionalFormats:[{range:'B2:B4',operator:'equal',value:'Ready',color:'success'}]},
  {name:'Dashboard',headers:['Status','Count'],rows:[['Ready',null],['Pending',null]],
   formulas:[{cell:'B2',operation:'countif',source:{sheet:'Tasks',range:'B2:B4'},criterion:'Ready'},{cell:'B3',operation:'countif',source:{sheet:'Tasks',range:'B2:B4'},criterion:'Pending'}],
   charts:[{kind:'column',title:'Status of tasks',categories:{sheet:'Dashboard',range:'A2:A3'},series:[{name:'Tasks',source:{sheet:'Dashboard',range:'B2:B3'}}]}]}
 ]}),'xlsx');
 const good=await a.renderBuffer(plan,'xlsx');
 assert.equal(validateArtifactBytes(good,'xlsx',plan).chartCount,1);
 const cases=[
  ['xl/sharedStrings.xml',s=>s.replace('Ready','Wrong')],
  ['xl/worksheets/sheet1.xml',s=>s.replace('sqref="B2:B4"','sqref="B2:B3"')],
  ['xl/worksheets/sheet2.xml',s=>s.replace('<v>2</v>','<v>9</v>')],
  ['xl/worksheets/sheet2.xml',s=>{
   const changed=s.replace(/(<f>[^<]+<\/f>)/,'$1$1').replace(/(<c r="B3"[^>]*>)(<f>[^<]+<\/f>)/,'$1');
   assert.equal((changed.match(/<f>/g)||[]).length,(s.match(/<f>/g)||[]).length,'duplicate substitutes a missing formula without altering total');
   return changed;
  }],
  ['xl/worksheets/sheet2.xml',s=>s.replace('<v>2</v>','<v>2</v><v>2</v>')],
  ['xl/charts/chart1.xml',s=>s.replace('$A$2:$A$3','$B$2:$B$3')],
  ['xl/charts/chart1.xml',s=>s.replace('<c:v>2</c:v>','<c:v>9</c:v>')],
  ['xl/charts/chart1.xml',s=>s.replace('barDir val="col"','barDir val="bar"')],
 ];
 for(const [path,mutate] of cases){
  const z=await JSZip.loadAsync(good),xml=await z.file(path).async('string'),changed=mutate(xml);
  assert.notEqual(changed,xml,path);z.file(path,changed);
  const bytes=await z.generateAsync({type:'nodebuffer'});
  assert.throws(()=>validateArtifactBytes(bytes,'xlsx',plan),{code:'FLOW_ARTIFACT_NATIVE_INVALID'},path);
 }
});
test('native editable document and deck reject substituted text or layout even at correct count',async()=>{
 const {validateArtifactBytes}=require('../artifact-native-validation');
 for(const [format,path,mutate] of [
  ['docx','word/document.xml',s=>s.replace('Café','Wrong')],
  ['pptx','ppt/slides/slide1.xml',s=>s.replace('Native editable example','Wrong')],
  ['pptx','ppt/slides/slide1.xml',s=>{
   let suffix='',n=0;
   return s.replace(/<a:t>([^<]+)<\/a:t>/g,(whole,value)=>{
    if(n++===0){suffix=value.slice(-1);return '<a:t>'+value.slice(0,-1)+'</a:t>';}
    if(n===2)return '<a:t>'+suffix+value+'</a:t>';
    return whole;
   });
  }],
  ['pptx','ppt/slides/slide1.xml',s=>s.replace(/<a:off x="\d+"/,'<a:off x="123456789"')]
 ]){
  const plan=a.parsePlan(raw(format),format),z=await JSZip.loadAsync(await a.renderBuffer(plan,format)),xml=await z.file(path).async('string'),changed=mutate(xml);
  assert.notEqual(changed,xml,path);z.file(path,changed);
  const bytes=await z.generateAsync({type:'nodebuffer'});
  assert.throws(()=>validateArtifactBytes(bytes,format,plan),{code:'FLOW_ARTIFACT_NATIVE_INVALID'});
 }
});
test('durable native receipts require exact readback, reject reserved duplicate, and recover only exact digest',async()=>{
 const records=new Map();let writes=0;
 const vault={get(kind,id){return structuredClone(records.get(id));},put(kind,id,value){writes++;records.set(id,structuredClone(value));}};
 let owner='fixture';
 const now=()=>1000,id=require('node:crypto').randomUUID(),first=a.makeStore({owner:()=>owner,vault,now});
 const card=await first.create(raw('pptx'),'pptx',{publication:{id,createdAt:1000}}),saved=await first.read(id);
 assert.equal(card.id,id);assert.equal(writes,1);
 assert.match(saved.planDigest,/^[a-f0-9]{64}$/);assert.match(saved.manifestDigest,/^[a-f0-9]{64}$/);
 const restored=a.makeStore({owner:()=>owner,vault,now});
 const receipt=restored.receipt(id,{sha256:saved.validation.sha256,planDigest:saved.planDigest});
 assert.equal(receipt.artifactId,id);assert.equal(receipt.validatorVersion,saved.validation.version);
 assert.equal(restored.receipt(id,{sha256:'0'.repeat(64)}),null);
 assert.equal(restored.receipt(id,{sha256:saved.validation.sha256,planDigest:'0'.repeat(64)}),null);
 assert.equal(restored.receipt(id,{sha256:saved.validation.sha256}),null);
 await assert.rejects(()=>restored.create(raw('pptx'),'pptx',{publication:{id,createdAt:1000}}),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
 assert.equal(writes,1);
 const exact=records.get(id);records.delete(id);
 assert.equal(first.receipt(id,{sha256:saved.validation.sha256,planDigest:saved.planDigest}),null,'cached file cannot certify lost durable bytes');
 records.set(id,{...exact,bytes:'AAAA'});
 assert.equal(first.receipt(id,{sha256:saved.validation.sha256,planDigest:saved.planDigest}),null);
 records.set(id,exact);
 owner='';assert.equal(restored.receipt(id,{sha256:saved.validation.sha256}),null);
 const noopVault={put(){},get(){return null;}};
 await assert.rejects(()=>a.makeStore({owner:()=> 'fixture',vault:noopVault}).create(raw('docx'),'docx'),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
});
