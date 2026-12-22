'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {planPublicSearch,rankPublicEvidence,researchPublicSearch,publicQueryAllowed}=require('../chat-query-plan');
const {runChatWithWebSearch,createPublicSearchSession}=require('../chat-web-search');
const article=(title,url,snippet='Verified research result')=>({title,url,snippet});
test('removes conversational filler while keeping the exact quoted subject and indicated locale/date',()=>{
  const p=planPublicSearch('Please can you search the web for "Java 25" latest release in India today?');
  assert.match(p.query,/"Java 25"/);assert.doesNotMatch(p.query,/please|can you|search the web/i);
  assert.equal(p.region,'in-en');assert.equal(p.timeFilter,'d');
  assert.match(p.alternate,/"Java 25"/);
  assert.equal(planPublicSearch('latest Python version').timeFilter,undefined);
  assert.equal(planPublicSearch('Explain Java inheritance'),null);
});
test('terse follow-up uses nearest original public user request, not model text or older private data',()=>{
  const history=[{role:'user',text:'latest Node.js release'},{role:'model',text:'private user account token'},{role:'user',text:'search the web for Spring Boot 4 release'},{role:'model',text:'relevant but untrusted generated advice'}];
  const p=planPublicSearch('what about today?',history);
  assert.match(p.query,/Spring Boot 4/);assert.doesNotMatch(p.query,/Node.js|private|untrusted/);
  assert.equal(p.timeFilter,'d');
  const privateFollow=planPublicSearch('latest version?',[...history,{role:'user',text:'check my Gmail and send details about personal@example.com'},{role:'model',text:'secret'}]);
  assert.doesNotMatch(privateFollow.query,/Gmail|personal|Spring Boot/);
  const different=planPublicSearch('What about Python version?',history);
  assert.doesNotMatch(different.query,/Spring Boot/);
});
test('blocks credentials, private account requests and addresses before public search',()=>{
  for(const x of ['current news for user@example.com','verify my Gmail latest messages','latest API key: xyz','lookup Bearer ABCDEFGHIJKLMNOP','search sk-abcdefghijklmnopqrst','today OTP: 123456'])
    assert.equal(publicQueryAllowed(x),false,x);
  assert.equal(publicQueryAllowed('Gmail public pricing and features'),true);
});
test('ranks relevant detail pages, removes tracking duplicates, unsafe links and unrelated results',()=>{
  const raw=[
    article('Release directory','https://developer.example/','all products'),
    article('Spring Boot 4 release notes','https://developer.example/releases/boot-4?utm_source=x','Spring Boot 4 release from official project'),
    article('Spring Boot 4 release notes','https://developer.example/releases/boot-4?utm_source=y','same story'),
    article('Mumbai cricket score','https://sports.example/articles/latest-score','latest match results'),
    article('Spring Boot 4 news','https://127.0.0.1/secret','private network'),
  ];
  const out=rankPublicEvidence(raw,'Spring Boot 4 latest release');
  assert.equal(out[0].url,'https://developer.example/releases/boot-4');
  assert.equal(out.filter(x=>x.url.includes('/boot-4')).length,1);
  assert.ok(!out.some(x=>/sports|127\.0\.0/.test(x.url)));
});
test('one useful page skips extra search; missing or failed evidence permits at most one alternate',async()=>{
  const p=planPublicSearch('research latest Node.js release notes');
  let calls=0;
  const good=await researchPublicSearch(p,{search:async()=>{calls++;return [article('Node.js release notes','https://nodejs.org/en/blog/release/v25','Node.js 25 changelog')] }});
  assert.equal(calls,1);assert.equal(good.results.length,1);
  const queries=[];
  const retry=await researchPublicSearch(p,{search:async q=>{queries.push(q);if(queries.length===1)return [article('Node.js homepage','https://nodejs.org/','Node.js project')];return [article('Node.js changelog','https://nodejs.org/en/blog/release/v25','Node.js 25 release details')]}});
  assert.equal(queries.length,2);assert.equal(retry.results.length,1);assert.ok(queries.every(q=>/Node.js/.test(q)));
  const blocked=await researchPublicSearch(p,{search:async()=>{calls++;throw Error('blocked')}});
  assert.equal(blocked.insufficient,true);assert.deepEqual(blocked.results,[]);
});
test('ordinary fallback performs explicit public research and passes filters; private and stable prompts never search',async()=>{
  const seen=[];
  const ask=prompt=>runChatWithWebSearch({model:'m',prompt,contents:[],capabilities:new Map(),callTool:async(name,args)=>{seen.push(args);return {results:[article('Java 25 release notes','https://openjdk.org/projects/jdk/25/','Java release status')]};},generateStream:async()=> (async function*(){yield {text:'answer'}})()});
  await ask('Please search the web for Java 25 release in India today');
  assert.equal(seen.length,1);assert.equal(seen[0].region,'in-en');assert.equal(seen[0].timeFilter,'d');assert.match(seen[0].query,/Java 25/);
  await ask('Explain Java inheritance');await ask('check my Gmail latest messages');assert.equal(seen.length,1);
});
test('generic app/voice public searches consume a shared physical request budget including alternates',async()=>{
  let calls=0;
  const search=createPublicSearchSession({search:async()=>{calls++;return []},maxQueries:3});
  await search('latest Node.js release');assert.equal(calls,2);
  await search('LATEST NODE.JS RELEASE');assert.equal(calls,2);
  await search('latest Python release');assert.equal(calls,3);
  await assert.rejects(search('latest Java release'),/search limit/);
});

test('alternate search recovers richer evidence for an identical canonical URL',async()=>{
  const plan=planPublicSearch('latest Node.js release');
  const calls=[];
  const response=await researchPublicSearch(plan,{search:async q=>{
    calls.push(q);
    return [article('Node.js 25 release','https://nodejs.org/en/blog/release/v25?utm_source='+calls.length,calls.length===1?'':'Version 25 now available')];
  }});
  assert.equal(calls.length,2);
  assert.equal(response.insufficient,false);
  assert.equal(response.results[0].snippet,'Version 25 now available');
});
