'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseBingRss,searchBingRss}=require('../chat-public-rss');
const {searchPublicWeb,createPublicSearchSession}=require('../chat-web-search');
const {planPublicSearch,researchPublicSearch,exactDateExcerpt}=require('../chat-query-plan');
const {planNewsSearch,collectNewsEvidence,filterSearchArticles}=require('../chat-news-search');
const exact='Python 3.13 release date';
const primary={title:'Python Release Python 3.13.0 | Python.org',url:'https://www.python.org/downloads/release/python-3130/',snippet:'Release date: Oct. 7, 2024 This is the stable release of Python 3.13.0.'};
const rss=(items)=>'<rss><channel>'+items.join('')+'</channel></rss>';
const item=(title,url,desc,date='Wed, 23 Dec 2026 02:12:00 GMT',publisher='')=>'<item><title>'+title+'</title><link>'+url+'</link><description>'+desc+'</description><pubDate>'+date+'</pubDate>'+(publisher?'<News:Source>'+publisher+'</News:Source>':'')+'</item>';
test('generic RSS preserves the exact source excerpt and ignores the search index timestamp',()=>{
 const raw=rss([item(primary.title,primary.url,primary.snippet),item('Private network','https://127.0.0.1/x','private')]);
 const result=parseBingRss(raw);assert.deepEqual(result,{status:'ok',results:[primary]});assert.equal(exactDateExcerpt(result.results[0].snippet).date,'Oct. 7, 2024');
 assert.equal(exactDateExcerpt('Feb. 31, 2024'),null);assert.equal(exactDateExcerpt('October 2024'),null);
});
test('Bing RSS fetch remains a bounded fixed HTTPS endpoint without any publisher GET or redirect',async()=>{
 const calls=[];const result=await searchBingRss(exact,{fetchImpl:async(url,opts)=>{calls.push({url,opts});return new Response(rss([item(primary.title,primary.url,primary.snippet)]));}});
 assert.equal(result.results[0].url,primary.url);assert.equal(calls.length,1);assert.equal(new URL(calls[0].url).origin,'https://www.bing.com');assert.equal(calls[0].opts.redirect,'error');
 await assert.rejects(searchBingRss(exact,{fetchImpl:async()=>new Response('junk',{headers:{'content-length':'900000'}})}),/size limit/);
});
test('explicit release date uses RSS first, avoids challenged HTML, and retries only on missing evidence',async()=>{
 let calls=[];
 const search=(query,opts)=>searchPublicWeb(query,{...opts,rssSearch:async()=>{calls.push('rss');return {status:'ok',results:[primary]};},htmlSearch:async()=>{calls.push('html');throw Error('HTTP 202 challenge');}});
 const evidence=await researchPublicSearch(planPublicSearch(exact),{search});assert.deepEqual(calls,['rss']);assert.equal(evidence.exactDateEvidence,true);assert.equal(evidence.results[0].dateEvidence.date,'Oct. 7, 2024');assert.equal(evidence.provider,'Bing RSS');
 const queries=[];const second=await researchPublicSearch(planPublicSearch(exact),{search:async(q)=>{queries.push(q);return [queries.length===1?{...primary,snippet:'October 2024'}:primary]}});assert.equal(queries.length,2);assert.equal(second.results[0].dateEvidence.date,'Oct. 7, 2024');
});
test('both providers failing or returning explicit empty remains truthful; private queries do not leave the app',async()=>{
 const fail=async()=>{throw Error('blocked')},empty=async()=>({status:'no_results',results:[]});
 assert.deepEqual(await searchPublicWeb(exact,{withStatus:true,htmlSearch:fail,rssSearch:fail}),{status:'unavailable',results:[]});
 assert.deepEqual(await searchPublicWeb(exact,{withStatus:true,htmlSearch:empty,rssSearch:empty}),{status:'no_results',results:[]});
 let touched=0;await assert.rejects(searchPublicWeb('latest my Gmail private user@example.com',{rssSearch:async()=>touched++,htmlSearch:async()=>touched++}),/public search/);assert.equal(touched,0);
});
test('Apps model-generated refinements reuse the original explicit user request and exact date cache',async()=>{
 const queries=[];const search=createPublicSearchSession({search:async(q,opts)=>{queries.push(q);assert.equal(opts.exactDate,true);return [primary];}});
 const opts={originalPrompt:'Please tell me the exact Python 3.13 release date',withStatus:true};
 const first=await search('python release',opts);const second=await search('python official release details',opts);
 assert.equal(queries.length,1);assert.match(queries[0],/3\.13 release date/);assert.equal(first.results[0].dateEvidence.date,'Oct. 7, 2024');assert.deepEqual(first,second);
 await assert.rejects(search('python release',{originalPrompt:'Search my Gmail for user@example.com',withStatus:true}),/public search/);assert.equal(queries.length,1);
});
test('news queries normalize AI acronym and ignore artifact instructions; historical count request recognized',()=>{
 for(const q of ['Create a 5-slide PowerPoint presentation on 3 recent AI stories with dates and URLs','Create a 5-slide PowerPoint presentation on 3 AI stories in 2024-2025 with dates and URLs']){
  const p=planNewsSearch(q,[],{now:Date.parse('2026-12-23T12:00:00Z')});assert.deepEqual(p.topics.map(x=>x.query),['artificial intelligence news']);
 }
});
test('direct news RSS excerpt carries publisher and date, unwraps only exact trusted news redirect, rejects stale/unrelated links',async()=>{
 const now=Date.parse('2026-12-23T12:00:00Z'),p=planNewsSearch('3 recent AI stories with dates and URLs',[],{now});
 const direct='https://news.example/articles/artificial-intelligence-clinical-validation-123456';
 const redirect='http://www.bing.com/news/apiclick.aspx?url='+encodeURIComponent(direct)+'&amp;id=1';
 const fixture=rss([item('Artificial intelligence health research announced',redirect,'A large health research trial reports six months of new validation work for clinical imaging systems.','Tue, 22 Dec 2026 00:19:00 GMT','Research News'),item('Film awards ceremony announced','https://news.example/articles/film-awards-ceremony-123457','Unrelated film date.','Tue, 22 Dec 2026 00:19:00 GMT','Film News'),item('AI startup launches old product','https://news.example/articles/old-ai-product-launch-123458','Old launch.','Tue, 22 Dec 2020 00:19:00 GMT','Archive')]);
 const calls=[];const result=await collectNewsEvidence(p,{preferExcerpts:true,fetchImpl:async()=>new Response('<rss></rss>'),newsRss:async(q,opts)=>{calls.push(q);assert.equal(opts.news,true);return parseBingRss(fixture,{news:true})},withStatus:true});
 assert.equal(calls.length,1);assert.equal(result.status,'ok');assert.equal(result.results.length,1);assert.equal(result.results[0].url,direct);assert.equal(result.results[0].publishedDate,'2026-12-22');assert.match(result.results[0].snippet,/six months/);assert.equal(result.results[0].publisher,'Research News');
});
test('explicit snippet calendar dates do not shift by Windows local time zone',()=>{
 const p=planNewsSearch('AI news in 2024-2025',[],{now:Date.parse('2026-12-23T12:00:00Z')});const row=filterSearchArticles([{title:'AI startup opens new research center',url:'https://news.example/articles/ai-startup-research-center-123456',snippet:'Jan. 20, 2024 - New research center opens.'}],p,p.topics[0])[0];
 assert.equal(row.publishedDate,'2024-01-20');assert.equal(row.publishedAt,'2024-01-20T00:00:00.000Z');
});

test('historical detail RSS uses literal topic years rather than unsupported web-search operators and filters exact range',async()=>{
 const now=Date.parse('2026-12-23T12:00:00Z'),p=planNewsSearch('3 AI stories in 2024-2025 with dates and URLs',[],{now});
 const calls=[];const result=await collectNewsEvidence(p,{preferExcerpts:true,fetchImpl:async()=>new Response('<rss></rss>'),newsRss:async(q,opts)=>{calls.push(q);assert.equal(opts.region,undefined);return {status:'ok',results:[{title:'AI startup announces new research tools',url:'https://news.example/article/ai-startup-research-tools-123456',snippet:'The organization describes new research tools announced during its annual public developer meeting.',publisher:'Research News',publishedAt:'2025-05-20T12:00:00Z'},{title:'AI startup announces current product',url:'https://news.example/article/ai-current-product-launch-123457',snippet:'A current announcement.',publisher:'Current News',publishedAt:'2026-12-23T00:00:00Z'}]}},withStatus:true});
 assert.deepEqual(calls,['artificial intelligence news 2024 2025']);assert.equal(result.results.length,1);assert.equal(result.results[0].publishedDate,'2025-05-20');
});
test('maintenance dates cannot suppress the exact release evidence search',async()=>{
 const stale={...primary,snippet:'Updated January 2, 2025.'};
 const query='Python 3.13.0 release date';
 const result=await searchPublicWeb(query,{rssSearch:async()=>[stale],htmlSearch:async()=>[primary]});
 assert.equal(result[0].snippet,primary.snippet);
 const {rankPublicEvidence}=require('../chat-query-plan');
 const snippet='x'.repeat(750)+' '+stale.snippet+' '+primary.snippet;
 assert.equal(rankPublicEvidence([{...primary,snippet}],query,8,{exactDate:true})[0].dateEvidence.date,'Oct. 7, 2024');
});
test('standalone exact dates need one public synthesis without connected actions',async()=>{
 const {standalonePublicDate}=require('../chat-query-plan');
 const prompt='Search the web and verify the exact release date of Python 3.13.0. Give the day, month, year and cite the official source.';
 assert.ok(standalonePublicDate(prompt));
 assert.equal(planPublicSearch(prompt).query,'exact release date of Python 3.13.0');
 for(const p of ['Search my inbox for the release date','Find the release date and send it to Gmail','When was our private release published?'])assert.equal(standalonePublicDate(p),false);
 let calls=0,runs=0;
 const result=await require('../chat-web-search').runChatWithWebSearch({model:'text_fast',prompt,contents:[],capabilities:new Map(),
  openPage:async(url)=>({status:'opened',url,html:'<title>Python Release Python 3.13.0 | Python.org</title><main>Release date: October 7, 2024. This stable release includes multiple changes to the language and standard library.</main>'}),
  callTool:async()=>{calls++;return {results:[primary]};},generateStream:async function*({tools,systemInstruction}){
    runs++;assert.equal(tools,undefined);assert.match(systemInstruction,/Oct. 7, 2024/);yield {text:'October 7, 2024'};
  }});
 assert.equal(result.sources[0].url,primary.url);assert.match(result.text,/2024-10-07/);assert.equal(calls,0);assert.equal(runs,0);
});
test('exactDateExcerpt allows optional weekday token between event label and date',()=>{
 const ev=exactDateExcerpt('Python 3.13.0 was released on Monday, October 7, 2024 with free-threaded support.','Python 3.13.0 release date');
 assert.ok(ev);
 assert.equal(ev.date,'October 7, 2024');
 assert.equal(ev.kind,'event context');
 const short=exactDateExcerpt('Launch date: Tuesday October 7, 2024.','launch date');
 assert.ok(short);
 assert.equal(short.kind,'event context');
});
test('news search flags bare ambiguous IT assumption and labels Google News RSS redirect sources',async()=>{
 const {renderNewsDigest,runPublicNewsRequest}=require('../chat-news-search');
 const now=Date.parse('2026-12-23T12:00:00Z');
 const bare=planNewsSearch("today's news about IT",[],{now});
 assert.equal(bare.ambiguousTerm,'IT');
 assert.match(bare.assumption,/Information Technology.*film/i);
 const explicit=planNewsSearch("today's IT industry news",[],{now});
 assert.equal(explicit.ambiguousTerm,undefined);
 const redirectUrl='https://news.google.com/rss/articles/CBMiVkFVX3lxTFBTZXh0ZW5kZWRyZWRpcmVjdDEyMzQ5?oc=5';
 const story={title:'Major cloud software provider launches security update',url:redirectUrl,publisher:'Tech Daily',publisherHost:'techdaily.example',publishedAt:'2026-12-23T10:00:00.000Z',publishedDate:'2026-12-23',topic:bare.topics[0].name,source:'Google News RSS'};
 const digest=renderNewsDigest(bare,[story]);
 assert.match(digest,/Interpreted "IT" as Information Technology/);
 assert.match(digest,/Open article via Google News/);
 const run=await runPublicNewsRequest({plan:bare,research:async()=>[story]});
 assert.equal(run.sources[0].redirectUrl,true);
 assert.equal(run.sources[0].sourceLabel,'Google News RSS redirect');
 assert.equal(run.sources[0].publisher,'Tech Daily');
});


