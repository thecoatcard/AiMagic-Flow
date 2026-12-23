'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {routeFiles,generateEvidenceArtifact,parsePlan}=require('../chat-artifacts');
const {planArtifactNews,collectArtifactNews,matchingDetail}=require('../chat-artifact-news');
const {planNewsSearch}=require('../chat-news-search');
const prompt="create a ppt having detailed presentation on today's news from india to world and make sure it has proper news not only headlines";
const plan=()=>planArtifactNews(routeFiles(prompt).query,prompt);
const india={title:'India Parliament approves national education funding package',url:'https://news.google.com/rss/articles/ABCDEFGHIJKLMNOPQRSTUVWXYZA1',publisher:'Example News',publisherHost:'example.org',publishedAt:new Date().toISOString(),source:'Google News RSS'};
const world={title:'World leaders agree new international climate finance framework',url:'https://news.google.com/rss/articles/ABCDEFGHIJKLMNOPQRSTUVWXYZA2',publisher:'Global News',publisherHost:'global.example.org',publishedAt:new Date().toISOString(),source:'Google News RSS'};
const indianExcerpt={title:india.title,url:'https://example.org/news/india-parliament-approves-education-funding-123456',snippet:'The bill allocates additional funding to rural schools, teacher training and regional infrastructure over the next three years.'};
const worldExcerpt={title:world.title,url:'https://global.example.org/news/world-leaders-agree-climate-finance-234567',snippet:'Members agreed to a new framework with annual reporting requirements, financing safeguards and a review process for implementation.'};
test('exact reported news PPT separates delivery requirements from India and world news search',()=>{
 const p=plan();assert.equal(p.detailed,true);
 assert.deepEqual(p.regions.map(r=>r.query),["today's India news","today's world news"]);
 assert.equal(planArtifactNews("today's news and my inbox",prompt),null);
 assert.equal(planArtifactNews('latest Java version','make a PDF of latest Java version'),null);
 assert.equal(planArtifactNews("today's India news","make a PPT of today's India news").detailed,true);
 assert.equal(planArtifactNews("today's India news","make a PPT of today's India news, headlines only").detailed,false);
});
test('detailed report enriches actual regional stories and excludes unrelated search results',async()=>{
 const queries=[],lookups=[];
 const result=await collectArtifactNews(plan(),{search:async q=>{queries.push(q);return q.includes('India')?[india]:[world]},lookup:async(q,opts)=>{lookups.push(q);assert.equal(opts.timeFilter,'d');return q.includes('Parliament')?[{title:'Example homepage',url:'https://example.org/',snippet:indianExcerpt.snippet},indianExcerpt]:[worldExcerpt]}});
 assert.equal(queries.length,2);assert.equal(lookups.length,2);
 assert.equal(result.evidence.length,2);assert.deepEqual(result.missing,[]);
 assert.ok(result.evidence.every(e=>e.text.includes('Public search excerpt (not full article):')));
 assert.match(result.evidence[0].text,/rural schools/);assert.match(result.evidence[1].text,/annual reporting/);
 assert.equal(result.evidence[0].url,indianExcerpt.url);
 let stored;
 const out=await generateEvidenceArtifact({format:'pptx',prompt,evidence:result.evidence,stream:async params=>{
   const data=JSON.parse(params.text);assert.deepEqual(params.tools,[]);assert.equal(data.sourceData.length,2);
   return {text:JSON.stringify({filename:'News Briefing.pptx',title:'News briefing',theme:'navy',slides:[{title:'India',body:'Rural school and teacher training funding [S1]'},{title:'World',body:'Annual reporting requirements [S2]'}]})};
 },store:{create:async(text,ext)=>{stored=parsePlan(text,ext);return {id:'ok'}}}});
 assert.equal(out.card.id,'ok');assert.equal(stored.slides.length,4);
 assert.match(stored.slides.at(-1).notes,/global\.example\.org/);
});
test('headlines alone are never detailed content; failed or cancelled lookup is honest',async()=>{
 const empty=await collectArtifactNews(plan(),{search:async q=>q.includes('India')?[india]:[world],lookup:async()=>[]});
 assert.deepEqual(empty.evidence,[]);assert.deepEqual(empty.missing,['India','World']);
 const partial=await collectArtifactNews(plan(),{search:async q=>q.includes('India')?[india]:[world],lookup:async q=>q.includes('Parliament')?[indianExcerpt]:[]});
 assert.equal(partial.evidence.length,1);assert.deepEqual(partial.missing,['World']);
 const c=new AbortController();c.abort();
 assert.equal((await collectArtifactNews(plan(),{search:async()=>{throw Error('must not call')},signal:c.signal})).aborted,true);
});
test('details need dated source or strong same-publisher story match; reject unsafe, stale and title-only',()=>{
 const p=planNewsSearch("today's India news");
 for(const hit of [
  {...indianExcerpt,url:'http://127.0.0.1/news/india-parliament-approves-education-123456'},
  {...indianExcerpt,title:'Unrelated story on a different subject'},
  {...indianExcerpt,snippet:india.title},
  {...indianExcerpt,url:'https://other.example/news/india-parliament-approves-education-123456'},
  {...indianExcerpt,snippet:'January 1, 2020 - '+indianExcerpt.snippet},
 ])assert.equal(matchingDetail(india,[hit],p),null);
 assert.ok(matchingDetail(india,[indianExcerpt],p));
});
test('detail collection caps lookups and preserves partial source attribution',async()=>{
 let calls=0;
 const r=await collectArtifactNews(plan(),{search:async q=>Array.from({length:9},()=>q.includes('India')?india:world),lookup:async()=>{calls++;return []}});
 assert.equal(calls,12);assert.equal(r.evidence.length,0);
});

test('grounded export retries only an invalid completed plan, without refetching or partial files',async()=>{
 let calls=0,saves=0;
 const result=await generateEvidenceArtifact({format:'pptx',prompt,evidence:[{heading:'Article',text:'Verified excerpt'}],stream:async args=>{
   calls++;assert.deepEqual(args.tools,[]);assert.equal(args.continuationRetry,true);
   return calls===1?{text:'{"filename":"bad"',truncated:true}:{text:JSON.stringify({filename:'news.pptx',title:'News',theme:'navy',slides:[{title:'Story',body:'Verified excerpt [S1]'}]})};
 },store:{create:async()=>{saves++;return {id:'saved'}}}});
 assert.equal(calls,2);assert.equal(saves,1);assert.equal(result.card.id,'saved');
});

test('natural noun-phrase news PPT routes to detailed public research without format words as search terms',()=>{
 const p='Today’s India and world news PPT, with article details and sources.';
 const r=routeFiles(p);
 assert.deepEqual(r.formats,['pptx']);assert.equal(r.source,'web');
 const plan=planArtifactNews(r.query,p);
 assert.equal(plan.detailed,true);assert.deepEqual(plan.regions.map(x=>x.query),["today's India news","today's world news"]);
 assert.deepEqual(routeFiles('Java study notes PDF').formats,['pdf']);
 assert.equal(routeFiles('my emails PDF').app,'GMAIL');
 assert.ok(routeFiles('India news PPT and send it to my email').error);
 for(const q of ['What is a PDF','How do I use PPT','Can you explain PDF?','What is a JSON file','Compare Java and Python PDF?'])assert.equal(routeFiles(q),null,q);
});

test('local PPT fallback preserves actual news excerpts, timestamps, source links and limited coverage',async()=>{
 const {newsExcerptPptPlan}=require('../chat-artifact-news');
 const r=await collectArtifactNews(plan(),{search:async q=>q.includes('India')?[india]:[world],lookup:async q=>q.includes('Parliament')?[indianExcerpt]:[]});
 const local=parsePlan(JSON.stringify(newsExcerptPptPlan(r.evidence,r.missing)),'pptx');
 assert.equal(local.slides.length,3);
 assert.match(local.slides[0].bullets[0],/World/);
 assert.match(local.slides[1].notes,/rural schools/);
 assert.match(local.slides[1].notes,/https:\/\/example\.org\//);
 assert.match(local.slides[1].notes,/news\.google\.com/);
 assert.match(local.slides[2].notes,/https:\/\/example\.org\//);
 const {renderBuffer,verifyMagic}=require('../chat-artifacts');
 const bytes=await renderBuffer(local,'pptx');verifyMagic(bytes,'pptx');
});

test('factual requested news decks need no AI planner; explicit analysis can still use it',async()=>{
 const {shouldComposeNewsLocally,newsExcerptPptPlan,isEditorialHeadline}=require('../chat-artifact-news');
 assert.equal(shouldComposeNewsLocally('pptx',true,false),true);
 assert.equal(shouldComposeNewsLocally('pptx',true,true),false);
 assert.equal(shouldComposeNewsLocally('pdf',true,false),false);
 assert.equal(isEditorialHeadline('The world needs more love'),true);
 const bad={...world,title:'The world needs more love'};
 const result=await collectArtifactNews(plan(),{search:async q=>q.includes('India')?[india]:[bad,world],lookup:async q=>q.includes('Parliament')?[indianExcerpt]:[worldExcerpt]});
 assert.equal(result.evidence.length,2);
 const local=parsePlan(JSON.stringify(newsExcerptPptPlan(result.evidence,[],{presentationGuidance:true})),'pptx');
 assert.equal(local.theme,'teal');assert.match(local.slides[1].title,/Coverage/);
 assert.equal(local.slides.length,5);
 assert.match(local.slides[4].notes,/global\.example\.org/);
});
