'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {publicAddress,openPublicPage}=require('../public-research-fetch');
const {parseLiteralResearchPage}=require('../public-research-literal');
const url='https://research-fixture.invalid/story-one',publisher='Research Fixture';
const html=`<!doctype html><html><head><title>Climate reporting fixture</title><meta property="og:site_name" content="Research Fixture"><meta property="article:published_time" content="2026-12-23T12:00:00Z"><link rel="canonical" href="${url}"></head><body><article><p>Published: 2026-12-23</p><p>Climate observations in this synthetic fixture compare seasonal measurements and explain why local conditions matter.</p></article></body></html>`;
test('strict visible literal parser accepts actual head and body spans and denies hidden or conflicting metadata',()=>{
 const good=parseLiteralResearchPage(Buffer.from(html),{url,publisher,scope:{kind:'news',publicTopic:'climate',requestedCount:1,allowPartial:false}});
 assert.equal(good.dates.publication.day,'2026-12-23');assert.ok(good.claims.length);assert.equal(good.visibleText.includes('Climate observations'),true);
 for(const changed of [html.replace('<p>Published: 2026-12-23</p>','<div hidden><p>Published: 2026-12-23</p></div>'),html.replace('<meta property="og:site_name" content="Research Fixture">','<meta property="og:site_name" content="Wrong"><meta property="og:site_name" content="Research Fixture">'),html.replace('<p>Published: 2026-12-23</p>','<p>Published: 2026-12-22</p>'),html.replace('<title>Climate reporting fixture</title>','<!-- <title>Climate reporting fixture</title> -->')])assert.equal(parseLiteralResearchPage(Buffer.from(changed),{url,publisher,scope:{kind:'news',publicTopic:'climate',requestedCount:1,allowPartial:false}}),null);
});
test('strict opener rejects special use and mixed DNS and does not authorize wrong-publisher path',async()=>{
 assert.equal(publicAddress('192.88.99.1'),false);let requests=0,dns=0;
 const base={policy:[{origin:'https://research-fixture.invalid',exactPath:'/story-one',publisher}],strictPublisher:publisher,requireRawBytes:true,resolve:async()=>{dns++;return [{address:'93.184.216.34',family:4},{address:'192.88.99.1',family:4}];},request:async()=>{requests++;return {status:200,type:'text/html',bytes:Buffer.from(html)};}};
 assert.equal((await openPublicPage(url,base)).status,'unavailable');assert.equal(requests,0);
 assert.equal((await openPublicPage(url,{...base,strictPublisher:'Wrong'})).status,'unavailable');assert.equal(dns,1);
});

const {randomUUID,createHash}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session');
const {createOpenedResearchSession}=require('../public-research-packet');
const {renderVerifiedResearchArtifact}=require('../chat-verified-research-artifacts');
const {makeStore}=require('../chat-artifacts');
const JSZip=require('jszip');const ExcelJS=require('exceljs');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const NOW=Date.parse('2026-12-24T12:00:00Z');
function fixture(scope={kind:'news',publicTopic:'climate news',requestedCount:3,allowPartial:false},options={}){
 let identity={issuer:'https://owner-fixture.invalid',accountId:'owner-fixture',installationId:'install-fixture'},current=true,queries=0,reads=0,dns=0;
 const sourceOwner=createOwnerSession({identity:()=>identity}),lease=sourceOwner.sync(),records=new Map(),urls=['https://research-fixture.invalid/story-one','https://research-fixture.invalid/story-two','https://research-fixture.invalid/story-three'];
 const titles=['Climate rainfall measurements','Climate coastal monitoring','Climate urban heat observations'],claims=options.claims??['Climate rainfall observations compare seasonal measurements and explain why local conditions influence the result.','Climate coastal monitoring records describe changes in water levels at the selected observation stations.','Climate urban heat observations distinguish shaded areas from exposed surfaces during the measurement period.'];
 const pages=urls.map((u,i)=>Buffer.from(`<!doctype html><html><head><title>${titles[i]}</title><meta property="og:site_name" content="Research Fixture ${i+1}"><meta property="article:published_time" content="2026-12-23T12:00:00Z"><link rel="canonical" href="${u}"></head><body><article><p>Published: 2026-12-23</p><p>${claims[i]}</p></article></body></html>`));
 const policy={id:'fixture-only',version:1,rules:urls.map((u,i)=>({origin:new URL(u).origin,exactPath:new URL(u).pathname,publisher:`Research Fixture ${i+1}`}))};
 const session=createOpenedResearchSession({lease,runId:randomUUID(),queryDigest:createHash('sha256').update(scope.publicTopic).digest('hex'),scope,policy:options.policy??policy,isCurrent:x=>current&&sourceOwner.isCurrent(x),now:()=>NOW,resolve:async()=>{dns++;return [{address:'93.184.216.34',family:4}]},request:async(u,opts)=>{reads++;assert.equal(opts.address,'93.184.216.34');const i=urls.indexOf(u.href);if(i<0||options.missing===i)return {status:404};return {status:200,type:'text/html',bytes:pages[i]};}});
 const search=async query=>{queries++;assert.equal(query,scope.publicTopic);return {results:urls.map(u=>({url:u,title:'untrusted discovery metadata',publisher:'not-authority'}))};};
 const store=makeStore({owner:()=>identity.accountId,vault:{get:(kind,id)=>records.get(kind+':'+id),put:(kind,id,value)=>records.set(kind+':'+id,structuredClone(value)),remove:(kind,id)=>records.delete(kind+':'+id)}});
 return{session,scope,search,store,pages,urls,claims,get queries(){return queries;},get reads(){return reads;},get dns(){return dns;},invalidate:()=>{current=false;},switchOwner:()=>{identity={...identity,accountId:'other-fixture'};sourceOwner.sync();}};
}
function xmlText(xml){return xml.replace(/<[^>]*>/g,'').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'");}
async function actualText(bytes,format,t){
 if(format==='txt'||format==='json')return bytes.toString('utf8');
 if(format==='pptx'||format==='docx'){
  const zip=await JSZip.loadAsync(bytes),names=Object.keys(zip.files).filter(x=>format==='pptx'?/^ppt\/slides\/slide\d+\.xml$/.test(x):x==='word/document.xml');
  const rows=await Promise.all(names.map(async name=>xmlText(await zip.file(name).async('string'))));return rows.join('\n');
 }
 if(format==='xlsx'){
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(bytes);const out=[];for(const sheet of wb.worksheets)sheet.eachRow(row=>row.eachCell(cell=>{assert.notEqual(cell.type,ExcelJS.ValueType.Formula);out.push(String(cell.value));}));return out.join('\n');
 }
 if(format==='pdf'&&process.env.AIMAGIC_G4_VERIFY_PDF_TEXT==='1'){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'g4-pdf-fixture-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));const file=path.join(temp,'research.pdf');fs.writeFileSync(file,bytes);
  const result=require('node:child_process').spawnSync('python',['-c','import sys; from pypdf import PdfReader; print("\\n".join(p.extract_text() or "" for p in PdfReader(sys.argv[1]).pages))',file],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);return result.stdout;
 }
 return null;
}
test('one branded packet generates all six real native formats with exact verified receipt and visible provenance',async t=>{
 const f=fixture(),collected=await f.session.collect({search:f.search});assert.equal(collected.status,'ok');assert.equal(collected.coverage.verified,3);assert.equal(f.queries,1);assert.equal(f.reads,3);
 const packet=collected.packet,proof=f.session.verifyPacket(packet);assert.ok(proof);assert.equal(f.session.verifyPacket(structuredClone(packet)),null);assert.equal(packet.sources[0].dates.publication.day,'2026-12-23');
 for(const format of ['pdf','docx','pptx','txt','json','xlsx']){
  const prompt=format==='pptx'?'Create exactly 5 slides, use a forest theme.':format==='xlsx'?'Create exactly two sheets with verified sources.':'Create a downloadable verified research '+format+'.';
  const r=await renderVerifiedResearchArtifact({session:f.session,packet,format,prompt,store:f.store});assert.equal(r.packetDigest,proof.packetDigest);assert.equal(r.status,'complete');assert.equal(r.receipt.artifactId,r.card.id);assert.equal(r.receipt.format,format);
  const stored=await f.store.read(r.card.id);assert.equal(stored.validation.sha256,r.receipt.sha256);if(format==='pptx'){assert.equal(r.card.slideCount,5);assert.ok(f.store.preview(r.card.id,4));}if(format==='xlsx')assert.equal(r.card.sheetCount,2);
  const text=await actualText(stored.bytes,format,t);if(text!==null){for(let i=0;i<3;i++){assert.ok(text.includes(`Research Fixture ${i+1}`),format);assert.ok(text.replace(/\s+/g,'').includes(f.urls[i]),format);assert.ok(text.includes(`2026-12-23`),format);assert.ok(text.replace(/\s+/g,'').includes(f.claims[i].replace(/\s+/g,'')),format);assert.ok(text.toLowerCase().includes('publication'),format);assert.ok(text.includes(`[S${i+1}:C1]`),format);}}
  await assert.rejects(renderVerifiedResearchArtifact({session:f.session,packet,format,prompt,store:f.store}));
 }
 assert.equal(f.reads,3);
});
test('empty policy, mixed special-use, stale scope, strict missing sources and forged packet deny publication; explicit partial is honest',async()=>{
 const absent=fixture(undefined,{policy:{id:'empty',version:1,rules:[]}});assert.equal((await absent.session.collect({search:absent.search})).status,'unavailable');assert.equal(absent.queries,0);assert.equal(absent.dns,0);
 const strict=fixture(undefined,{missing:1});const no=await strict.session.collect({search:strict.search});assert.equal(no.status,'insufficient');assert.equal(no.packet,null);assert.equal(no.coverage.verified,2);
 const partial=fixture({kind:'news',publicTopic:'climate news',requestedCount:3,allowPartial:true},{missing:1});const got=await partial.session.collect({search:partial.search});assert.equal(got.status,'ok');assert.equal(got.coverage.missing,1);
 const r=await renderVerifiedResearchArtifact({session:partial.session,packet:got.packet,format:'txt',prompt:'Create a TXT.',store:partial.store});assert.equal(r.status,'partial');assert.match((await partial.store.read(r.card.id)).bytes.toString(),/Partial coverage/);
 partial.switchOwner();assert.equal(partial.session.verifyPacket(got.packet),null);await assert.rejects(renderVerifiedResearchArtifact({session:partial.session,packet:got.packet,format:'pdf',prompt:'Create PDF',store:partial.store}));
 const valid=fixture();const p=(await valid.session.collect({search:valid.search})).packet;await assert.rejects(renderVerifiedResearchArtifact({session:valid.session,packet:structuredClone(p),format:'txt',prompt:'Create TXT',store:valid.store}));
 await assert.rejects(renderVerifiedResearchArtifact({session:valid.session,packet:p,format:'pptx',prompt:'Create exactly 100 slides',store:valid.store}));
});

test('literal release event role uses exact UTF8 span and never publication/updated or prerelease date',()=>{
 const releaseUrl='https://official-fixture.invalid/python-3130';
 const release=`<!doctype html><html><head><title>Python 3.13.0 release</title><meta property="og:site_name" content="Official Fixture"><meta property="article:modified_time" content="2026-12-22T00:00:00Z"><link rel="canonical" href="${releaseUrl}"></head><body><main><p>Café observations for the release notes.</p><p>Release Date: Oct. 7, 2024</p><p>Last updated: 2026-12-22</p><p>Python release documentation describes the verified general availability milestone and records the release package information.</p></main></body></html>`;
 const scope={kind:'official_release',publicTopic:'Python 3.13.0 release',requestedCount:1,allowPartial:false},options={url:releaseUrl,publisher:'Official Fixture',scope,retrievedAtMs:NOW};
 const row=parseLiteralResearchPage(Buffer.from(release),options);assert.ok(row);assert.equal(row.dates.event.day,'2024-10-07');assert.equal(row.dates.updated.day,'2026-12-22');assert.equal(row.dates.publication,undefined);
 for(const span of [...Object.values(row.dates),...row.claims]){const bytes=Buffer.from(row.visibleText,'utf8').subarray(span.start,span.end);assert.equal(bytes.toString('utf8'),span.span);assert.equal(createHash('sha256').update(bytes).digest('hex'),span.spanSha256);}
 for(const altered of [
  release.replace('Release Date: Oct. 7, 2024','Release Date: Oct. 7, 2024 (beta preview only)'),
  release.replace('Python 3.13.0 release','Python 3.12.0 release').replace('Python release documentation','Python 3.13.0 release documentation'),
  release.replace('Release Date: Oct. 7, 2024','Release Date: Oct. 7, 2024</p><p>This previously announced release date was incorrect and the actual launch date remains unknown today.')
 ])assert.equal(parseLiteralResearchPage(Buffer.from(altered),options),null);
 for(const altered of [release.replace('Release Date: Oct. 7, 2024','Release candidate Release Date: Oct. 7, 2024'),release.replace('Python 3.13.0 release','Python 3.12.0 release'),release.replace('Release Date: Oct. 7, 2024','<span style="opacity:0.0">Release Date: Oct. 7, 2024</span>'),release.replace('Release Date: Oct. 7, 2024','Release Date: Oct. 7, 2024</p><p>Release Date: Oct. 8, 2024')])assert.equal(parseLiteralResearchPage(Buffer.from(altered),options),null);
});

test('literal parser ignores fake body/head comments/scripts and hidden ancestors; conflicts and off-topic strings deny',()=>{
 const options={url,publisher,scope:{kind:'news',publicTopic:'climate news',requestedCount:1,allowPartial:false},retrievedAtMs:NOW};
 for(const bad of [
   html.replace('<meta property="article:published_time" content="2026-12-23T12:00:00Z">','<script>"<meta property=\'article:published_time\' content=\'2026-12-23\'>"</script>').replace('<p>Published: 2026-12-23</p>','<script>"Published: 2026-12-23"</script>'),
   html.replace('<p>Published: 2026-12-23</p>','<div aria-hidden="true"><article><p>Published: 2026-12-23</p></article></div>'),
   html.replace('<p>Published: 2026-12-23</p>','<details><p>Published: 2026-12-23</p></details>'),
   html.replace('<p>Published: 2026-12-23</p>','<span style="position:absolute;left:-9999px">Published: 2026-12-23</span>'),
   html.replace('Climate reporting fixture','Markets reporting fixture').replace('Climate observations','Markets observations'),
   html.replace('</head>','<link rel="stylesheet" href="https://ignored.invalid/hidden.css"></head>'),
   html.replace('href="'+url+'"','href="https://wrong.invalid/source"'),
   html.replace('Research Fixture','Wrong publisher'),
 ])assert.equal(parseLiteralResearchPage(Buffer.from(bad),options),null);
 const hiddenClaim=html.replace('</article>','<div hidden><p>Fake malicious claim must not appear in the actual source record.</p></div><script>"Fake malicious claim must not appear in the actual source record."</script></article>');
 const good=parseLiteralResearchPage(Buffer.from(hiddenClaim),options);assert.ok(good);assert.doesNotMatch(good.visibleText,/Fake malicious claim/);
});

test('strict native opened transport pins each allowed same-publisher redirect and refuses cross-publisher or malformed raw bytes',async()=>{
 const first='https://research-fixture.invalid/first',next='https://research-fixture.invalid/next';let dns=0,requests=0;
 const policy=[{origin:new URL(first).origin,exactPath:'/first',publisher},{origin:new URL(next).origin,exactPath:'/next',publisher}];
 const opts={policy,strictPublisher:publisher,requireRawBytes:true,resolve:async()=>{dns++;return [{address:'93.184.216.34',family:4}];},request:async(u,meta)=>{requests++;assert.equal(meta.address,'93.184.216.34');return u.href===first?{status:302,location:next}:{status:200,type:'text/html',bytes:Buffer.from(html)};}};
 const result=await openPublicPage(first,opts);assert.equal(result.status,'opened');assert.equal(result.url,next);assert.equal(dns,2);assert.equal(requests,2);
 dns=0;requests=0;assert.equal((await openPublicPage(first,{...opts,policy:[policy[0],{...policy[1],publisher:'Other'}]})).status,'unavailable');assert.equal(dns,1);assert.equal(requests,1);
 dns=0;requests=0;assert.equal((await openPublicPage(first,{...opts,policy:[policy[0],{...policy[0]}]})).status,'unavailable');assert.equal(dns,0);
 assert.equal((await openPublicPage(first,{...opts,request:async()=>({status:200,type:'text/html',bytes:Buffer.from([0xff,0xfe])})})).status,'unavailable');
 assert.equal((await openPublicPage(first,{...opts,request:async()=>({status:200,type:'text/html',body:html})})).status,'unavailable');
});

test('cancelled discovery stops before any pinned page request and no branded packet is produced',async()=>{
 const f=fixture(),controller=new AbortController();const operation=f.session.collect({search:async()=>{controller.abort();return new Promise(()=>{});},signal:controller.signal});const result=await operation;assert.equal(result.status,'cancelled');assert.equal(result.packet,null);assert.equal(f.dns,0);assert.equal(f.reads,0);
});

test('actual receipt corruption or owner loss during native readback cannot return a publication card or retry',async()=>{
 for(const mode of ['corrupt','owner']){
  const f=fixture(),packet=(await f.session.collect({search:f.search})).packet;let creates=0;
  const store={...f.store,create:async(...args)=>{creates++;return f.store.create(...args);},read:async id=>{const result=await f.store.read(id);if(mode==='owner')f.invalidate();return mode==='corrupt'?{...result,bytes:Buffer.from('forged fixture')}:result;}};
  // Text readback and receipt verification are mandatory even for plain TXT.
  await assert.rejects(renderVerifiedResearchArtifact({session:f.session,packet,format:'txt',prompt:'Create TXT',store}));assert.equal(creates,1);
  await assert.rejects(renderVerifiedResearchArtifact({session:f.session,packet,format:'txt',prompt:'Create TXT',store}));assert.equal(creates,1);
 }
});

test('exact official event packet renders the literal Python GA date, not updated date, with source provenance',async t=>{
 const releaseUrl='https://official-fixture.invalid/python-3130',pub='Official Fixture',scope={kind:'official_release',publicTopic:'Python 3.13.0 release',requestedCount:1,allowPartial:false};
 const lease=createOwnerSession({identity:()=>({issuer:'https://owner-fixture.invalid',accountId:'fixture',installationId:'install'})}).sync(),html=`<!doctype html><html><head><title>Python 3.13.0 release</title><meta property="og:site_name" content="${pub}"><meta property="article:modified_time" content="2026-12-22T00:00:00Z"></head><body><article><p>Release Date: Oct. 7, 2024</p><p>Last updated: 2026-12-22</p><p>Python release documentation records the general availability milestone and the package information.</p></article></body></html>`;
 const session=createOpenedResearchSession({lease,runId:randomUUID(),queryDigest:createHash('sha256').update(scope.publicTopic).digest('hex'),scope,policy:{id:'official-fixture',version:1,rules:[{origin:new URL(releaseUrl).origin,exactPath:'/python-3130',publisher:pub}]},isCurrent:x=>x===lease,now:()=>NOW,resolve:async()=>[{address:'93.184.216.34',family:4}],request:async()=>({status:200,type:'text/html',bytes:Buffer.from(html)})});
 const result=await session.collect({search:async()=>[{url:releaseUrl}]});assert.equal(result.status,'ok');assert.equal(result.packet.sources[0].dates.event.day,'2024-10-07');assert.equal(result.packet.sources[0].dates.updated.day,'2026-12-22');assert.equal(result.packet.sources[0].dates.publication,undefined);assert.equal(result.packet.sources[0].bytesSha256,createHash('sha256').update(Buffer.from(html)).digest('hex'));
 const records=new Map(),store=makeStore({owner:()=>lease.accountId,vault:{get:(kind,id)=>records.get(kind+':'+id),put:(kind,id,value)=>records.set(kind+':'+id,structuredClone(value))}});
 for(const format of ['pdf','txt','json']){const r=await renderVerifiedResearchArtifact({session,packet:result.packet,format,prompt:'Create verified Python release date '+format,store});const text=await actualText((await store.read(r.card.id)).bytes,format,t);if(text){assert.ok(text.includes('2024-10-07'));assert.ok(text.includes('2026-12-22'));assert.ok(text.includes('Official Fixture'));assert.ok(text.replace(/\s+/g,'').includes(releaseUrl));assert.ok(text.toLowerCase().includes('event'));}}
});

test('strict public fixture policy denies arbitrary publisher domain and source candidate accessors without invoking them',async()=>{
 let touches=0;const f=fixture(),evil={get url(){touches++;return f.urls[0];}},proxy=new Proxy({url:f.urls[1]},{get(){touches++;return f.urls[1];}});
 const result=await f.session.collect({search:async()=>({results:[evil,proxy,{url:'https://real-publisher.example.com/story'}]})});assert.equal(result.status,'insufficient');assert.equal(touches,0);assert.equal(f.dns,0);
 assert.throws(()=>fixture(undefined,{policy:{id:'not-reviewed',version:1,rules:[{origin:'https://real-publisher.example.com',exactPath:'/story',publisher:'Fake'}]}}));
 for(const ip of ['192.88.99.1','192.31.196.1','192.52.193.1','192.175.48.1','100.64.1.1','198.18.0.1','203.0.113.1','::1'])assert.equal(publicAddress(ip),false);
});

test('valid native bytes with a consistent structural hash but wrong evidence do not reach the receipt gate',async()=>{
 const {parsePlan,renderBuffer}=require('../chat-artifacts');
 const {validateArtifactBytes}=require('../artifact-native-validation');
 for(const format of ['pdf','txt','json','docx','pptx','xlsx']){
  const f=fixture(),packet=(await f.session.collect({search:f.search})).packet;let receipts=0;
  const base={filename:'Wrong.'+format},title='Unrelated fixture';
  const wrong=format==='txt'?{...base,text:title}:format==='json'?{...base,data:{message:title}}:format==='pptx'?{...base,title,theme:require('../chat-artifact-palettes').DEFAULT_THEME,slides:[{title,body:'Unrelated fixture'}]}:format==='xlsx'?{...base,title,sheets:[{name:'Unrelated',headers:['Item'],rows:[['Wrong']]}]}:{...base,title,sections:[{heading:'Unrelated',paragraphs:['This valid document does not contain any verified source evidence.']}]};
  const plan=parsePlan(JSON.stringify(wrong),format),bytes=await renderBuffer(plan,format),validation=validateArtifactBytes(bytes,format,plan);
  const store={...f.store,read:async id=>{const stored=await f.store.read(id);return {...stored,bytes,validation,card:{...stored.card,bytes:bytes.length}};},receipt:()=>{receipts++;throw Error('wrong evidence reached receipt');}};
  await assert.rejects(renderVerifiedResearchArtifact({session:f.session,packet,format,prompt:'Create '+format,store}));
  assert.equal(receipts,0,format);
 }
});

test('native PDF cannot substitute notable for not able by deleting meaningful intra-run space',async()=>{
 const {parsePlan,renderBuffer}=require('../chat-artifacts');
 const {validateArtifactBytes,extractGeneratedPdfText}=require('../artifact-native-validation');
 const f=fixture(undefined,{claims:['The climate service was not able to continue its operations.','Climate coastal monitoring records describe changes in water levels at the selected observation stations.','Climate urban heat observations distinguish shaded areas from exposed surfaces during the measurement period.']});
 const packet=(await f.session.collect({search:f.search})).packet;let wrongBytes,wrongValidation,receipts=0;
 const store={...f.store,create:async(raw,format,opts)=>{
  const wrongRaw=raw.replace('was not able','was notable');assert.notEqual(wrongRaw,raw);
  const wrongPlan=parsePlan(wrongRaw,format,{trustedPalette:true});wrongBytes=await renderBuffer(wrongPlan,format);wrongValidation=validateArtifactBytes(wrongBytes,format,wrongPlan);
  assert.ok(extractGeneratedPdfText(wrongBytes).flat().map(x=>x.text).join('').includes('was notable'));
  return f.store.create(raw,format,opts);
 },read:async id=>{const stored=await f.store.read(id);assert.ok(extractGeneratedPdfText(stored.bytes).flat().map(x=>x.text).join('').includes('was not able'));return {...stored,bytes:wrongBytes,validation:wrongValidation,card:{...stored.card,bytes:wrongBytes.length}};},
 receipt:()=>{receipts++;throw Error('wrong evidence reached receipt');}};
 await assert.rejects(renderVerifiedResearchArtifact({session:f.session,packet,format:'pdf',prompt:'Create PDF',store}));
 assert.equal(receipts,0);
});
