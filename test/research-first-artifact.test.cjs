const test=require('node:test'),assert=require('node:assert/strict'),zlib=require('node:zlib');
const a=require('../chat-artifacts'),r=require('../chat-research-artifact'),{streamFlowChat}=require('../gateway-client');
const fixtureOpenPage=fetcher=>(url,opts)=>require('../public-research-fetch').openPublicPage(url,{...opts,resolve:async()=>[{address:'93.184.216.34',family:4}],request:async(target,transport)=>{
 assert.equal(transport.address,'93.184.216.34');const response=await fetcher(target.href,{redirect:'error',credentials:'omit',headers:{accept:'text/html'},signal:transport.signal});
 return {status:response.status,type:response.headers.get('content-type'),body:await response.text()};
}});
const exact='Research the official OpenJDK 21 release page and Oracle JDK 21 migration guide for a team upgrading from Java 17 to 21. Compare three important changes and migration risks. Then create a downloadable PDF checklist with a comparison table, steps, exact release date, and official source URLs. Use only verified details and clearly state gaps.';
const release='https://openjdk.org/projects/jdk/21/',guide='https://docs.oracle.com/en/java/javase/21/migrate/';
const urls=[release,guide+'index.html',guide+'significant-changes-jdk-release.html',guide+'preparing-migration.html'];
const sourcePages={
 [urls[0]]:'<h1>JDK 21</h1><table><tr><td>2023/08/10</td><td>Final Release Candidate</td></tr><tr><td>2023/09/19</td><td>General Availability</td></tr></table><p>Record patterns, virtual threads and pattern matching for switch are features in this release.</p>',
 [urls[1]]:'<h1>Oracle JDK 21 Migration Guide</h1><p>Official guide for migrating applications to release 21, including preparation and compatibility information for earlier Java versions.</p>',
 [urls[2]]:'<h1>Significant Changes in JDK 21</h1><p>Record patterns and switch pattern matching support new syntax. Virtual threads support lightweight concurrency. Test the application and dependencies for behavioral differences.</p>',
 [urls[3]]:'<h1>Preparing for Migration</h1><p>Run the existing application before recompiling. Upgrade third-party libraries, compile if needed, and run jdeps. Confirm behavior using regression tests.</p>'
};
const fixtureFetch=async(url,opts)=>{
 assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.equal(opts.headers.accept,'text/html');
 assert.ok(sourcePages[url],url);
 return new Response('<html><head><title>'+(['JDK 21','Migration guide','Significant changes','Preparing'][urls.indexOf(url)])+'</title></head><body><main>'+sourcePages[url]+'</main></body></html>',{status:200,headers:{'content-type':'text/html'}});
};
test('research-first actual file output is recognized without replacing the requested research with PDF wording',()=>{
 const route=a.routeFiles(exact);
 assert.deepEqual(route.formats,['pdf']);assert.equal(route.source,'web');assert.equal(route.synthesize,true);
 assert.deepEqual(route.research.queries,['the official OpenJDK 21 release page','Oracle JDK 21 migration guide']);
 assert.equal(route.research.exactDate,true);assert.equal(route.research.blocked,false);
 assert.equal(a.routeFiles('Research Java syntax. Then explain the result.'),null);
 assert.equal(a.routeFiles('Research Python libraries. Then create a script for a PDF generator.'),null);
 for(const p of ['Research my Gmail inbox. Then create a downloadable PDF checklist.','Research my Notion documents. Then create a PDF.','Research official Java docs and then email my colleague. Then create a PDF.','Research private data such as API key: fake-token. Then create a PDF.'])assert.ok(a.routeFiles(p)?.error,p);
});
test('bounded explicit official retrieval never follows arbitrary links, verifies the date from the GA milestone and reports missing sources',async()=>{
 const plan=a.routeFiles(exact).research,seen=[];
 const result=await r.collectResearchArtifact(plan,{openPage:fixtureOpenPage(async(url,opts)=>{seen.push(url);return fixtureFetch(url,opts);}),search:()=>assert.fail('Known official pages use direct safe retrieval')});
 assert.deepEqual(seen,urls);assert.equal(result.status,'ok');assert.equal(result.verifiedDate,'2023-09-19');assert.equal(result.evidence.length,4);
 assert.ok(result.evidence[0].text.includes('2023-09-19'));assert.doesNotMatch(result.evidence[0].text,/Verified General Availability date: 2023-08-10/);
 assert.equal(r.exactGaDate('<tr><td>2023/08/10</td><td>Last updated: release candidate</td></tr>'),null);
 for(const url of ['http://openjdk.org/projects/jdk/21/','https://openjdk.org.evil.example/projects/jdk/21/','https://user@openjdk.org/projects/jdk/21/','https://127.0.0.1/projects/jdk/21/','https://openjdk.org/projects/jdk/21/?token=private','https://docs.oracle.com/other'])assert.equal(r.safeOfficialUrl(url),null);
 const missing=await r.collectResearchArtifact(plan,{openPage:fixtureOpenPage((url,opts)=>url===urls[0]?new Response('Not found',{status:404}):fixtureFetch(url,opts))});
 assert.equal(missing.status,'insufficient');assert.equal(missing.verifiedDate,null);assert.ok(missing.missing.includes('Exact General Availability date'));
 const unfamiliar=await r.collectResearchArtifact(a.routeFiles('Research the official Example Product 7 guide. Then create a PDF.').research,{openPage:fixtureOpenPage(()=>assert.fail('Unknown publisher must not trigger arbitrary page fetch'))});
 assert.equal(unfamiliar.status,'unverified_official_source');assert.deepEqual(unfamiliar.evidence,[]);
});
test('generic multiple public research queries remain separate, bounded, and require source coverage',async()=>{
 const route=a.routeFiles('Research the climate research paper and the renewable energy report. Then create a downloadable PDF summary.');
 assert.equal(route.source,'web');assert.equal(route.research.queries.length,2);
 const queries=[];const result=await r.collectResearchArtifact(route.research,{search:async(q,opts)=>{queries.push(q);assert.deepEqual(opts.history,[]);return{results:[{title:q,url:'https://example.org/'+queries.length,snippet:'Retrieved excerpt '+queries.length}]}}});
 assert.equal(result.status,'ok');assert.equal(queries.length,2);assert.equal(result.requiredGroups.length,2);
 assert.equal(r.validateResearchArtifact({url:result.evidence[0].url},result),false);
 const missing=await r.collectResearchArtifact(route.research,{search:async()=>({results:[]})});assert.equal(missing.status,'insufficient');
});
test('exact research-first fixture runs real grounded gateway client and persists one actual PDF with checklist, table, exact date and official URLs',{skip:process.platform!=='win32'},async()=>{
 const route=a.routeFiles(exact),retrieved=await r.collectResearchArtifact(route.research,{openPage:fixtureOpenPage(fixtureFetch)});
 const store=a.makeStore({owner:()=> 'fixture'});let calls=0,saves=0,finalPlan;
 const raw={filename:'Java-migration-checklist.pdf',title:'Java 17 to 21 Migration Checklist',theme:'forest',sections:[
  {heading:'Release and scope',blocks:[{kind:'prose',text:'General Availability: 2023-09-19 [S1]. Oracle migration guide [S2].'}]},
  {heading:'Three important changes and risks',blocks:[
   {kind:'table',headers:['Change','Migration considerations'],rows:[['Record patterns','Test syntax compatibility [S3]'],['Switch pattern matching','Test behavior [S3]'],['Virtual threads','Evaluate concurrency effects [S1]']]},
   {kind:'bullet',text:'Run regression tests [S4]'},
   {kind:'bullet',text:'Update dependencies and run jdeps [S4]'},
   {kind:'prose',text:'Coverage is limited to retrieved excerpts; team-specific compatibility remains unverified [S4].'}]}
 ]};
 const result=await a.generateEvidenceArtifact({format:route.formats[0],prompt:exact,evidence:retrieved.evidence,store:{create:async(text,fmt,opts)=>{
  finalPlan=a.parsePlan(text,fmt);assert.ok(r.validateResearchArtifact(finalPlan,retrieved));saves++;return store.create(text,fmt,opts);
 }},stream:params=>streamFlowChat({...params,gatewayUrl:'https://fixture.example',accessToken:'fixture',fetchImpl:async(_url,opts)=>{
  calls++;const body=JSON.parse(opts.body),packet=JSON.parse(body.input.text);
  assert.equal(packet.request,exact);assert.equal(packet.sourceData.length,4);assert.deepEqual(body.tools,[]);assert.deepEqual(body.input.history||[],[]);
  assert.match(packet.sourceData[0].text,/Verified General Availability date: 2023-09-19/);
  assert.match(body.input.systemInstruction,/ONLY from sourceData/);
  const enc=new TextEncoder(),stream=new ReadableStream({start(c){for(const[event,data] of [['started',{request_id:'fixture'}],['delta',{text:JSON.stringify(raw)}],['completed',{state:'SUCCEEDED'}]])c.enqueue(enc.encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));c.close();}});
  return{ok:true,status:200,body:stream};
 }})});
 assert.equal(calls,1);assert.equal(saves,1);assert.equal(result.card.name,'Java-migration-checklist.pdf');
 assert.equal(finalPlan.sections[1].blocks[0].rows.length,3);assert.ok(finalPlan.sections[1].blocks.some(b=>b.kind==='bullet'));
 for(const url of urls)assert.ok(JSON.stringify(finalPlan).includes(url),url);
 const pdf=(await store.read(result.card.id)).bytes;assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
 const s=pdf.toString('latin1'),page=/\/Type \/Page\b[^]*?\/Contents (\d+) 0 R/.exec(s);assert.ok(page);
 const stream=new RegExp('(?:^|\\n)'+page[1]+' 0 obj\\r?\\n[^]*?\\/Length (\\d+)[^]*?stream\\r?\\n').exec(s),start=stream.index+stream[0].length;
 const content=zlib.inflateSync(pdf.subarray(start,start+Number(stream[1]))).toString('latin1');
 assert.match(content,/2023-09-19/);assert.match(content,/Record patterns/);assert.match(content,/Virtual threads/);
 assert.equal(r.validateResearchArtifact({body:'2023-09-20',sources:urls},retrieved),false);
 assert.equal(r.validateResearchArtifact({body:'2023-09-19',sources:[urls[0]]},retrieved),false);
});
test('public research overlaps at most two workers and preserves request order',async t=>{
 const queries=['tectonics','climatology','botany'],timings={};
 let active=0,peak=0;
 const search=async q=>{
   timings[q]={start:performance.now()};
   peak=Math.max(++active,peak);
   await new Promise(resolve=>setTimeout(resolve,q==='tectonics'?80:20));
   timings[q].finish=performance.now();active--;
   return {results:[{title:q,snippet:q,url:'https://example.org/'+q}]};
 };
 const result=await r.collectResearchArtifact({queries},{search});
 assert.deepEqual(result.evidence.map(row=>row.heading),queries);
 assert.equal(peak,2);assert.ok(timings.climatology.start<timings.tectonics.finish);
 t.diagnostic(JSON.stringify(timings));
 let valid=true;
 const stale=await r.collectResearchArtifact({queries},{isScopeCurrent:()=>valid,search:async()=>{valid=false;return {results:[]};}});
 assert.equal(stale.status,'cancelled');assert.deepEqual(stale.evidence,[]);
});

