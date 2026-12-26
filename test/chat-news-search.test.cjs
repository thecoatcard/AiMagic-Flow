'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {planNewsSearch,isArticleUrl,parseNewsFeed,filterSearchArticles,diversify,collectNewsEvidence,renderNewsDigest,runPublicNewsRequest,boundedResponseText}=require('../chat-news-search');
const {runChatWithWebSearch,createPublicSearchSession}=require('../chat-web-search');
const NOW=Date.parse('2026-12-21T20:00:00Z'); // Dec 22 in India, still Dec 21 UTC.
const recent='Mon, 21 Dec 2026 19:30:00 GMT',old='Mon, 21 Dec 2026 18:00:00 GMT';
const india=planNewsSearch("today's news of india",[],{now:NOW});
const link=n=>'https://news.google.com/rss/articles/'+String(n).padStart(24,'A')+'?oc=5';
function item({title,date=recent,publisher='The Hindu',source='https://www.thehindu.com',url=link(1)}){
  return '<item><title><![CDATA['+title+' - '+publisher+']]></title><link>'+url+'</link><pubDate>'+date+'</pubDate><source url="'+source+'">'+publisher+'</source></item>';
}
const rss=(rows)=>'<rss><channel>'+rows.join('')+'</channel></rss>';

test('both screenshot questions plan India-local today and separate requested national topics',()=>{
  assert.equal(india.region,'India');assert.equal(india.day,'2026-12-22');assert.equal(india.exactToday,true);
  const follow=planNewsSearch('i want you to get todays Comprehensive coverage of national politics, policy, and current affairs.',[
    {role:'user',text:"today's news of india"},{role:'model',text:'publisher homepage links about other countries'}
  ],{now:NOW});
  assert.equal(follow.region,'India');assert.equal(follow.day,'2026-12-22');assert.deepEqual(follow.topics.map(x=>x.name),['National politics','Policy and economy','National current affairs']);
  assert.ok(follow.topics.every(t=>t.query.startsWith('India ')));
  assert.notEqual(follow.topics[0].query,follow.topics[1].query);
  assert.equal(planNewsSearch('read my Gmail and send the news to me',[],{now:NOW}),null);
  assert.equal(planNewsSearch('Summarize today news from the uploaded attachment',[],{now:NOW}),null);
  assert.equal(planNewsSearch('news yesterday India',[],{now:NOW}),null);
  assert.notEqual(planNewsSearch('news of Fiji',[{role:'user',text:'news of India'}],{now:NOW}).region,'India');
  assert.equal(planNewsSearch('explain national politics',[],{now:NOW}),null);
});

test('article URL and strict publication date reject index pages, unsafe URLs, stale/future stories and unrelated foreign headlines',()=>{
  const rows=[
    item({title:'India Parliament debates a new national policy',url:link(1)}),
    item({title:'India Parliament debates stale legislation',url:link(2),date:old}),
    item({title:'India government announces tomorrow decision',url:link(3),date:'Tue, 22 Dec 2026 21:00:00 GMT'}),
    item({title:'Latest News India – read top headlines',url:'https://www.thehindu.com/news/national'}),
    item({title:'India parliament passes laws',url:'https://news.google.com/topstories'}),
    item({title:'India parliament passes laws',url:'https://127.0.0.1/article/123456'}),
    item({title:'Fiji set to vote on new government on February 3',url:link(4)}),
  ];
  const result=parseNewsFeed(rss(rows),india,india.topics[0]);
  assert.deepEqual(result.map(r=>r.title),['India Parliament debates a new national policy']);
  assert.equal(result[0].publishedAt,'2026-12-21T19:30:00.000Z');
  assert.equal(isArticleUrl('https://indianexpress.com/article/india/parliament-passes-bill-123456/'),true);
  assert.equal(isArticleUrl('https://indianexpress.com/india'),false);
  assert.equal(isArticleUrl('https://news.google.com/rss/articles/short'),false);
  assert.equal(isArticleUrl('https://user:password@example.com/india-parliament-passes-bill'),false);
});

test('fixed-date fallback accepts explicit article-specific publication evidence, not unknown publication dates or generic directories',()=>{
  const stories=filterSearchArticles([
    {title:'India Parliament approves a new funding bill',url:'https://indianexpress.com/article/india/parliament-approves-funding-bill-123456/',snippet:'10 minutes ago · Details reported.'},
    {title:'India Parliament approves new budget',url:'https://hindustantimes.com/india/india-parliament-approves-new-budget-123456/',snippet:'No publication date available'},
    {title:'India news - latest headlines today',url:'https://indianexpress.com/india',snippet:'10 minutes ago · Read all latest headlines'},
    {title:'India Parliament acted on earlier proposal',url:'https://www.thehindu.com/india/parliament-earlier-proposal-123456/',snippet:'4 hours ago · Earlier story'}
  ],india,india.topics[0]);
  assert.equal(stories.length,1);assert.match(stories[0].title,/funding bill/);
});

test('diversification retains separate topic coverage, removes duplicate stories and caps any publisher',()=>{
  const mk=(n,topic,publisher,title)=>({title,url:link(n),topic,publisher,publisherHost:publisher,publishedAt:new Date(NOW).toISOString()});
  const buckets=[
    [mk(1,'National politics','a','India Parliament passes national funding bill'),mk(2,'National politics','b','National funding bill wins support in India Parliament'),mk(3,'National politics','a','India Lok Sabha reviews tribal issue'),mk(4,'National politics','a','India government faces new opposition motion')],
    [mk(5,'Policy and economy','c','India RBI revises borrowing and inflation forecast'),mk(6,'Policy and economy','a','India cabinet changes public tax framework')],
    [mk(7,'National current affairs','d','India opens national science research centre')]
  ];
  const out=diversify(buckets);
  assert.equal(new Set(out.map(x=>x.title)).size,out.length);
  assert.ok(out.filter(x=>/funding bill/.test(x.title)).length===1);
  assert.equal(out.filter(x=>x.publisherHost==='a').length,2);
  assert.deepEqual([...new Set(out.map(x=>x.topic))],india.topics.map(x=>x.name));
  assert.ok(new Set(out.map(x=>x.publisherHost)).size>=3);
});

test('bounded public feed queries run in parallel on one fixed host with locale and recency, no publisher fetch',async()=>{
  const calls=[],activity=[];
  const fixtures=[
    rss([item({title:'India Parliament debates national election bill',url:link(1)})]),
    rss([item({title:'India RBI publishes economy outlook',publisher:'Reuters',source:'https://www.reuters.com',url:link(2)})]),
    rss([item({title:'India opens national science centre',publisher:'Indian Express',source:'https://indianexpress.com',url:link(3)})])
  ];
  const evidence=await collectNewsEvidence(india,{
    fetchImpl:async (url,options)=>{calls.push({url,options});return new Response(fixtures[calls.length-1]);},
    onActivity:s=>activity.push(s),searchFallback:async()=>{throw Error('Fallback should be unnecessary')}
  });
  assert.equal(evidence.length,3);assert.equal(calls.length,3);
  for(const c of calls){const url=new URL(c.url);assert.equal(url.origin,'https://news.google.com');assert.equal(url.pathname,'/rss/search');assert.equal(url.searchParams.get('gl'),'IN');assert.equal(url.searchParams.get('hl'),'en-IN');assert.match(url.searchParams.get('q'),/when:1d/);assert.equal(c.options.redirect,'error');}
  assert.match(activity.join('|'),/Received 3 web search results/);
  const answer=renderNewsDigest(india,evidence);
  for(const story of evidence){assert.ok(answer.includes(story.title));assert.ok(answer.includes(story.url));}
  assert.match(answer,/22 Dec 2026/);assert.match(answer,/Full article bodies were not fetched/);
  assert.match(answer,/Coverage is limited/);
});

test('fallback is bounded to one request for unavailable sources, no evidence is explicit and no model invents headlines',async()=>{
  let feeds=0,fallback=0,model=0;
  const result=await runChatWithWebSearch({
    model:'test',prompt:"today's news of india",contents:[],capabilities:new Map([['test',true]]),now:()=>NOW,
    generateStream:async()=>{model++;throw Error('No model expected')},
    newsResearch:(plan,opts)=>collectNewsEvidence(plan,{...opts,fetchImpl:async()=>{feeds++;throw Error('blocked')},
      searchFallback:async()=>{fallback++;return [{title:'India news online',url:'https://news.example/india',snippet:'today'}]}})
  });
  assert.equal(feeds,3);assert.equal(fallback,1);assert.equal(model,0);
  assert.deepEqual(result.sources,[]);assert.match(result.text,/could not verify today's India headlines/i);assert.match(result.text,/dated, article-specific evidence/);
  assert.doesNotMatch(result.text,/from model knowledge/);
});

test('voice and ordinary news share deterministic evidence digest with no model-generated facts',async()=>{
  const evidence=parseNewsFeed(rss([item({title:'India Parliament debates national election bill',url:link(1)})]),india,india.topics[0]);
  const sent=[];
  const res=await runPublicNewsRequest({plan:india,research:async()=>evidence,voice:true,sendText:t=>sent.push(t)});
  assert.match(res.text,/India Parliament debates national election bill/);assert.doesNotMatch(res.text,/https?:\/\//);
  assert.equal(res.sources[0].url,evidence[0].url);assert.equal(sent[0],res.text);
});
test('generic tool searches deduplicate, enforce three-query maximum, and refuse obvious private fields',async()=>{
  let calls=0;
  const search=createPublicSearchSession({search:async query=>{calls++;return [{title:query,url:'https://example.com/releases/details',snippet:query+' public details'}]},maxQueries:3});
  assert.equal((await search('latest release'))[0].title,'latest release');
  await search('LATEST RELEASE');assert.equal(calls,1);
  await assert.rejects(search('lookup private test@example.com'),/Only public search/);
  await search('release notes');await search('latest weather');assert.equal(calls,3);
  await assert.rejects(search('another query'),/search limit/);
});
test('oversized evidence bodies and user cancellation are handled without follow-on output',async()=>{
  await assert.rejects(boundedResponseText(new Response('x'.repeat(100)),10),/size limit/);
  const abort=new AbortController();abort.abort();
  let emitted=0;const res=await runPublicNewsRequest({plan:india,signal:abort.signal,sendText:()=>{emitted++},research:async()=>[]});
  assert.equal(res.aborted,true);assert.equal(emitted,0);
});

test('typed chat and Quick Ask share current-news routing without app/control calls for plain public news',()=>{
  const src=require('node:fs').readFileSync(require.resolve('../main'),'utf8');
  assert.match(src,/const directNews = !skillDraftRequest&&!promptDraft&&!documentAttachments && !images\.length && publicQueryAllowed\(prompt\) && planNewsSearch\(prompt, normalizedHistory\)/);
  assert.match(src,/const useToolChat = !skillDraftRequest&&!promptDraft&&continuation\?\.mode!=='text_only' && !directNews && !plainGreeting && \(useApps \|\| controlDeclarations\.length > 0\) && !format/);
  assert.match(src,/runChat: \(request, context\) => startChat\(request, context\)/);
  assert.match(src,/allowPublicNews: !images\.length/);
});

test('specific subjects survive country planning and unrelated headlines are excluded',()=>{
  const railway=planNewsSearch('latest India news about railway accident',[],{now:NOW});
  assert.equal(railway.topics.length,1);
  assert.match(railway.topics[0].query,/railway accident/);
  const rows=[item({title:'India Parliament debates policy',url:link(1)}),item({title:'Indian railway accident prompts safety review',url:link(2)})];
  assert.deepEqual(parseNewsFeed(rss(rows),railway,railway.topics[0]).map(x=>x.title),['Indian railway accident prompts safety review']);
  const tech=planNewsSearch('latest technology news in India',[],{now:NOW});
  assert.equal(tech.topics.length,1);
  assert.deepEqual(parseNewsFeed(rss([item({title:'India launches technology research hub',url:link(3)}),...rows]),tech,tech.topics[0]).map(x=>x.title),['India launches technology research hub']);
});

test('shared subject phrase alone does not collapse distinct developments',()=>{
  const base={topic:'National current affairs',publishedAt:new Date(NOW).toISOString()};
  const rows=[{...base,url:link(1),publisherHost:'one.example',title:'Maharashtra schools reopen after heavy rain'},{...base,url:link(2),publisherHost:'two.example',title:'Maharashtra schools receive new funding'}];
  assert.equal(diversify([rows]).length,2);
});

test('global briefing plans distinct serious topics and never inherits India or filters by the word world',()=>{
 const p=planNewsSearch("today's world news",[{role:'user',text:"today's India news"}],{now:NOW});
 assert.equal(p.region,'World');
 assert.deepEqual(p.topics.map(x=>x.name),['International affairs','Global economy','World current affairs']);
 const rows=[item({title:'European Central Bank cuts interest rates after inflation report',url:link(11)}),item({title:'Central bank cuts interest rates after inflation report',url:link(12)})];
 assert.equal(parseNewsFeed(rss(rows),p,p.topics[1]).length,1);
 const specific=planNewsSearch('latest World Cup news',[],{now:NOW});
 assert.ok(specific.topics[0].topicTerms.includes('cup'));
 assert.equal(specific.topics.length,1);
});
