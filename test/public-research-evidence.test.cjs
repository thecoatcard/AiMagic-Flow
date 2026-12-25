const test=require('node:test'),assert=require('node:assert/strict');
const {publicTopicAllowed,makeResearchEvidence,validateResearchEvidence}=require('../public-research-evidence');
test('strict public topic admission and public evidence cannot be promoted from metadata',()=>{
 for(const value of ['Java release','artificial intelligence','Python 3.13.0 release','renewable energy'])assert.equal(publicTopicAllowed(value),true,value);
 for(const value of ['Aadhaar 1234 5678 9012','employee payroll','private email','UnknownOrganization','Java account 123456','https://private.example'])assert.equal(publicTopicAllowed(value),false,value);
 const raw={kind:'opened_page',url:'https://publisher.example/2026/12/story',title:'Research article',publisher:'Publisher',provider:'fixture',subject:'artificial intelligence',retrievedAt:1,passage:'Published 2026-12-24. Verified statement.',dates:{publication:{day:'2026-12-24',span:'Published 2026-12-24.'}},claims:['Verified statement.']};
 const row=makeResearchEvidence(raw);assert.ok(row);assert.ok(validateResearchEvidence(row));
 assert.equal(makeResearchEvidence({...raw,claims:['Unrelated sentence.']}),null);
 assert.equal(makeResearchEvidence({...raw,kind:'feed_metadata',dates:{event:{day:'2026-12-24',span:'wrong'}}}),null);
 assert.equal(validateResearchEvidence({...row,claims:[{claimId:row.claims[0].claimId,span:'invented'}]}),false);
});

const {openPublicPage,extractOpenedEvidence,officialReleaseTarget}=require('../public-research-fetch');
const {runChatWithWebSearch}=require('../chat-web-search');
const syntheticHost='https://www.python.org',url=syntheticHost+'/downloads/release/python-3130/';
const page=(body,title='Python Release Python 3.13.0 | Python.org')=>'<html><head><title>'+title+'</title><meta property="article:modified_time" content="2025-01-02"></head><body><main>'+body+'</main></body></html>';
test('actual standalone research verifies opened official source, not wrong/index/updated date or model output',async()=>{
 const prompt='What was the exact release date of Python 3.13.0? Give source URL.';
 let requests=0;
 const openPage=(u,opts)=>openPublicPage(u,{...opts,resolve:async()=>[{address:'93.184.216.34',family:4}],request:async(target,opts)=>{
  requests++;assert.equal(target.href,url);assert.equal(opts.address,'93.184.216.34');
  return {status:200,type:'text/html',body:page('Release date: Oct. 7, 2024. This stable release includes changes to the language and standard library.')};
 }});
 const input={model:'text_fast',prompt,contents:[],capabilities:new Map(),openPage,generateStream:()=>assert.fail('Exact date cannot be guessed'),callTool:()=>assert.fail('Search snippets cannot prove the day')};
 const result=await runChatWithWebSearch(input);assert.equal(requests,1);assert.match(result.text,/2024-10-07/);assert.equal(result.sources[0].url,url);assert.equal(result.sources[0].evidence.dates.updated.day,'2025-01-02');
 for(const bad of [page('Last updated January 2, 2025. This updated stable release contains changes to the language and standard library.'),page('Release date: October 7, 2024. This stable release contains many changes.','Python Release Python 3.13.1'),page('Release date: October 7, 2024. Release date: October 8, 2024. This stable release contains many changes.')]){
  const r=await runChatWithWebSearch({...input,openPage:async()=>({status:'opened',url,html:bad})});assert.match(r.text,/could not/);assert.deepEqual(r.sources,[]);
 }
});
test('approved public fetch rejects private/mixed DNS, redirect, stale owner and oversized HTML',async()=>{
 const policy=officialReleaseTarget('Python 3.13.0 release date').policy;let calls=0;
 const request=async()=>{calls++;return {status:200,type:'text/html',body:'x'};};
 for(const addresses of [[{address:'127.0.0.1',family:4}],[{address:'93.184.216.34',family:4},{address:'10.0.0.1',family:4}],[{address:'::ffff:127.0.0.1',family:6}]]){
  assert.equal((await openPublicPage(url,{policy,resolve:async()=>addresses,request})).status,'unavailable');
 }
 assert.equal(calls,0);
 const resolve=async()=>[{address:'93.184.216.34',family:4}];
 assert.equal((await openPublicPage(url,{policy,resolve,request:async()=>({status:302,location:'https://private.example/'})})).status,'unavailable');
 assert.equal((await openPublicPage(url,{policy,resolve,request:async()=>({status:200,type:'text/html',body:'x'.repeat(600000)})})).status,'unavailable');
 let current=true;assert.equal((await openPublicPage(url,{policy,resolve:async()=>{current=false;return resolve()},request,isCurrent:()=>current})).status,'unavailable');assert.equal(calls,0);
});

