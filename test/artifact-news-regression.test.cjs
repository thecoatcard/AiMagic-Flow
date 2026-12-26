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
 assert.equal(local.theme,'charcoal');assert.match(local.slides[1].title,/Coverage/);
 assert.equal(local.slides.length,5);
 assert.match(local.slides[4].notes,/global\.example\.org/);
});
test('qualified current stories preserve their subject and count independently of slide count',async()=>{
 const request='Research three recent, genuinely relevant AI industry stories and create a five-slide PPTX with sources.';
 const plan=planArtifactNews(routeFiles(request).query,request);
 assert.equal(plan.requestedStories,3);
 const calls=[];
 const empty=await collectArtifactNews(plan,{search:async q=>{calls.push(q);return {status:'no_results',results:[]};}});
 assert.deepEqual(calls,['recent AI industry news','recent AI news']);
 assert.deepEqual(empty.evidence,[]);assert.equal(empty.status,'no_results');
 assert.equal(planArtifactNews('my Gmail',request),null);
});
test('long news titles and snippets retain full speaker notes without orphan ellipses',async()=>{
 const {newsExcerptPptPlan}=require('../chat-artifact-news');
 const title='Research teams report significant progress in artificial intelligence model training efficiency across multiple industries';
 const snippet='The study compared memory consumption and inference throughput across twelve production workloads. Researchers documented efficiency gains and described the methods used in their experiments. A separate unfinished ex...';
 const result=await collectArtifactNews(plan(),{search:async q=>q.includes('India')?[{...india,url:indianExcerpt.url,title,snippet}]:[]});
 const slide=newsExcerptPptPlan(result.evidence).slides[1];
 assert.ok(slide.title.length<=75&&slide.title.isWellFormed());
 assert.ok(('India: '+title).startsWith(slide.title.slice(0,-1)+' '));
 assert.ok(slide.notes.includes(title)&&slide.notes.includes(snippet));
 assert.doesNotMatch([slide.body,...slide.bullets].join(' '),/unfinished/);
 assert.ok(slide.bullets.every(x=>x.length<=140&&/[a-z]/i.test(x)));
});

test('exact signed in news prompt with anti-fabrication and explicit partial permission produces a short subject and scoped alternate recovery',async()=>{
 const {newsCoverageError,newsExcerptPptPlan}=require('../chat-artifact-news');
 const request='Research three recent, genuinely relevant AI industry news stories. Verify each with a publisher, exact publication date and article URL. Create a 5-slide editable PPTX with useful analysis and a source/coverage slide. Do not invent stories, dates or links. If fewer than three can be verified, state the limitation.';
 const p=planArtifactNews(routeFiles(request).query,request);
 assert.deepEqual(p.regions,[{name:'World',query:'recent AI industry news'}]);assert.equal(p.requestedStories,3);
 assert.equal(newsCoverageError(p,[{}],request,['pptx']),null);
 assert.equal(planArtifactNews('recent fictional AI news','Create a PPT of three recent fictional AI news stories'),null);
 const story=(n,title,extra={})=>({publisher:'Example News '+n,publisherHost:'example'+n+'.org',publishedAt:new Date().toISOString(),
  url:'https://example'+n+'.org/news/ai-research-development-'+(123456+n),title,
  snippet:'The development includes new research, implementation details and published evaluation methods for organizations working in this field.',...extra});
 const one=story(1,'AI developers announce new training approach');
 const two=story(2,'AI laboratories introduce independent audit framework');
 const three=story(3,'AI publishers release language accessibility tools');
 const stale=story(4,'AI research reveals older development',{publishedAt:'2020-01-01T00:00:00.000Z'});
 const unrelated=story(5,'Local schools announce new school funding',{snippet:'The school board added specialist classrooms and additional teachers across several local schools.'});
 const calls=[];
 const {createTrustedNewsOpener}=require('../chat-artifact-news');
 const {openPublicPage}=require('../public-research-fetch');
 const all=[one,two,three,stale,unrelated],today=new Date().toISOString().slice(0,10);
 const policy=all.map(x=>({origin:new URL(x.url).origin,path:/^\/news\/[a-z0-9-]+$/,publisher:x.publisher}));
 const openArticle=createTrustedNewsOpener({policy,openPage:(url,options)=>openPublicPage(url,{...options,resolve:async()=>[{address:'93.184.216.34',family:4}],request:async target=>{
   const x=all.find(s=>s.url===target.href);assert.ok(x);
   return {status:200,type:'text/html',body:'<title>'+x.title+'</title><meta property="og:site_name" content="'+x.publisher+'"><meta property="article:published_time" content="'+x.publishedAt+'"><article>'+x.title+'. '+x.snippet+'</article>'};
 }})});
 const result=await collectArtifactNews(p,{openArticle,search:async q=>{
  calls.push(q);return q===p.regions[0].query?{status:'insufficient',results:[one]}:{status:'ok',results:[one,two,three,stale,unrelated]};
 }});
 assert.deepEqual(calls,['recent AI industry news','recent artificial intelligence news developments']);
 assert.deepEqual(result.evidence.map(x=>x.url),[one.url,two.url,three.url]);
 assert.deepEqual(result.missing,[]);
 const deck=parsePlan(JSON.stringify(newsExcerptPptPlan(result.evidence,[],{requestedSlides:5})),'pptx');
 assert.equal(deck.slides.length,5);
 assert.ok(require('../chat-artifact-news').validateOpenedNewsArtifact(deck,result.evidence,{requestedSlides:5}));
 const forged=structuredClone(deck);forged.slides[2].body='Invented event [S2]';assert.equal(require('../chat-artifact-news').validateOpenedNewsArtifact(forged,result.evidence,{requestedSlides:5}),false);
 const bytes=await require('../chat-artifacts').renderBuffer(deck,'pptx');
 const zip=await require('jszip').loadAsync(bytes);
 assert.equal(Object.keys(zip.files).filter(x=>/^ppt\/slides\/slide\d+\.xml$/.test(x)).length,5);
 const refs=(await zip.file('ppt/slides/slide5.xml').async('string')).split('<a:t>').slice(1).map(x=>x.split('</a:t>')[0]).join('');
 for(const x of [one,two,three])assert.ok(refs.includes(x.publisher)&&refs.includes(x.url));
 const unavailable=await collectArtifactNews(p,{openArticle,search:async q=>q===p.regions[0].query?{status:'unavailable',results:[]}:{status:'ok',results:[one]}});
 assert.equal(unavailable.evidence.length,1);
 assert.match(unavailable.missing.join(' '),/Only 1 of 3/);
 const noPolicy=await collectArtifactNews(p,{search:async()=>{throw Error('No approved policy must not fetch');}});assert.equal(noPolicy.evidence.length,0);
});

test('long actual news titles end at complete clauses and source deck calls metadata what it is',()=>{
 const {newsExcerptPptPlan}=require('../chat-artifact-news');
 const titles=['OpenAI launches Voyager programme, gives select firms access to advanced GPT-Ada AI model','Ireland’s AI Investment Boom: How Global Technology Companies Are Expanding European Operations'];
 const excerpts=titles.map((title,i)=>{const url='https://example'+i+'.org/news/artificial-intelligence-story-123456';return {url,publishedAt:'2026-12-22T03:00:00.000Z',text:['World',title,'Reported by Example News; dated news feed 2026-12-22','Date source: '+url,'Public search excerpt (not full article): The report describes expanded capabilities, deployment considerations, supporting studies and publication details for researchers and developers.','Excerpt source: '+url].join('\n')}});
 const p=newsExcerptPptPlan(excerpts);
 assert.equal(p.slides[1].title,'World: OpenAI launches Voyager programme\u2026');
 assert.equal(p.slides[2].title,'World: Ireland’s AI Investment Boom\u2026');
 assert.ok(p.slides[1].notes.includes(titles[0])&&p.slides[2].notes.includes(titles[1]));
 assert.match(p.slides[0].body,/not independently opened/);
 assert.match(p.slides.at(-1).body,/reported date/);
 assert.doesNotMatch(p.title,/Verified/i);
});



