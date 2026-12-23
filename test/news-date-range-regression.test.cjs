'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {routeFiles,parsePlan,renderBuffer,verifyMagic}=require('../chat-artifacts');
const {planArtifactNews,collectArtifactNews,newsExcerptPptPlan,newsCoverageError}=require('../chat-artifact-news');
const {planNewsSearch,collectNewsEvidence,filterSearchArticles}=require('../chat-news-search');
const now=Date.UTC(2026,11,23,12);
function hit(title,date,n){return {title,url:'https://example'+n+'.org/news/artificial-intelligence-research-release-'+(123456+n),snippet:date+' - Researchers published evaluation details, improved language processing capabilities, reviewed benchmarks and announced public availability for developers across multiple regions.'};}
const prompt='Create a 5-slide PPT for 3 recent AI stories with dates and URLs';
test('recent AI stories use clean news topic and 7-day bound, not 48h',()=>{
 const r=routeFiles(prompt),a=planArtifactNews(r.query,prompt);assert.equal(a.detailed,true);
 const p=planNewsSearch(a.regions[0].query,[],{now});assert.equal(p.recentDays,7);
 assert.equal(p.topics[0].query,'artificial intelligence news');assert.deepEqual(p.topics[0].topicTerms,['ai']);
 const hits=[hit('Artificial intelligence researchers publish benchmark findings','December 20, 2026',1),hit('AI developers announce new language model','December 15, 2026',2)];
 assert.equal(filterSearchArticles(hits,p,p.topics[0]).length,1);
});
test('historical sources strictly match inclusive requested years with bounded public search and real cited PPT',async()=>{
 const q='Create a 5-slide PPT of 3 AI news stories in 2024–2025 with dates and URLs';
 const a=planArtifactNews(routeFiles(q).query,q),p=planNewsSearch(a.regions[0].query,[],{now});assert.equal(a.detailed,true);assert.deepEqual(p.range,{start:'2024-01-01',end:'2026-01-01'});
 const hits=[hit('AI researchers announce new language model','January 20, 2024',1),hit('Artificial intelligence developers publish new benchmark','November 17, 2025',2),hit('AI laboratory releases additional safety evaluations','December 19, 2025',3),hit('AI laboratory announces unrelated current story','December 20, 2026',4)];
 let queries=0;
 const collected=await collectNewsEvidence(p,{fetchImpl:async raw=>{const u=new URL(raw);assert.equal(u.hostname,'news.google.com');assert.match(u.searchParams.get('q'),/after:2024-01-01 before:2026-01-01/);return {ok:true,text:async()=>'<rss></rss>'};},searchFallback:async(raw,opts)=>{queries++;assert.match(raw,/after:2024-01-01 before:2026-01-01/);assert.equal(opts.timeFilter,undefined);return hits;}});
 assert.equal(queries,1);assert.equal(collected.length,3);
 const evidence=await collectArtifactNews(a,{search:async()=>collected,lookup:async()=>{throw Error('already detailed')}});assert.equal(evidence.evidence.length,3);assert.deepEqual(evidence.missing,[]);
 const out=parsePlan(JSON.stringify(newsExcerptPptPlan(evidence.evidence,evidence.missing,{presentationGuidance:true,requestedSlides:5})),'pptx');assert.equal(out.slides.length,5);
 const bytes=await renderBuffer(out,'pptx');verifyMagic(bytes,'pptx');
 const zip=await require('jszip').loadAsync(bytes);
 assert.equal(Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).length,5);
 const xml=await zip.file('ppt/slides/slide5.xml').async('string');
 const svg=require('../chat-pptx-renderer').renderSlideSvg(out,4);
 for(const [i,hit] of hits.slice(0,3).entries()){
   const day=collected.find(x=>x.url===hit.url).publishedDate;
   const url=hits[i].url;
   assert.equal(day,['2024-01-20','2025-11-17','2025-12-19'][i]);
   assert.ok(out.slides.at(-1).bullets.some(b=>b.includes(url)&&b.includes(day)),JSON.stringify(out.slides.at(-1).bullets));
   assert.ok(xml.includes(day)&&svg.includes(day));
   assert.ok(xml.includes('example'+(i+1)+'.org')&&svg.includes('example'+(i+1)+'.org'));
 }
 assert.ok(out.slides.at(-1).bullets.every(b=>/example\d+\.org/.test(b)));
 assert.throws(()=>newsExcerptPptPlan(evidence.evidence,[],{presentationGuidance:true,requestedSlides:20}),{code:'FLOW_NEWS_EXACT_COUNT'});
 const partial=evidence.evidence.slice(0,1);
 assert.match(newsCoverageError(a,partial,q,['pptx']),/Only 1 of 3.*No PPTX was created/);
 assert.equal(newsCoverageError(a,partial,q+'; partial briefing is fine',['pptx']),null);
 assert.equal(newsCoverageError(a,evidence.evidence,q,['pptx']),null);
 assert.match(out.slides.at(-1).notes,/example1\.org/);assert.match(out.slides.at(-1).notes,/example2\.org/);assert.match(out.slides.at(-1).notes,/example3\.org/);
});
test('an unrelated historical query cannot use current news or a private prompt',()=>{
 assert.equal(planNewsSearch('recent AI stories from 2025 to 2024',[],{now}),null);
 assert.equal(planNewsSearch('recent AI stories from 2026 to 2030',[],{now}),null);
 assert.equal(planNewsSearch('recent AI stories and my email',[],{now}),null);
});

test('long source links remain intact in editable reference fields and exact notes',async()=>{
 const original='https://www.example.org/news/'+('long-publisher-story-segment-'.repeat(5))+'valid-article-123456.html';
 const e=[{heading:'World: Article',url:original,publishedAt:'2025-01-10T12:00:00Z',text:['World','Article about AI research','Reported by Example Publisher; dated news feed 2025-01-10','Date source: '+original,'Public search excerpt (not full article): Researchers published extensive findings about platform adoption, evaluation performance, clinical research, and educational access across multiple regions.','Excerpt source: '+original].join('\n')}];
 const p=parsePlan(JSON.stringify(newsExcerptPptPlan(e,[],{requestedSlides:3})),'pptx');
 assert.equal(p.slides.length,3);
 assert.ok(p.slides[2].body.includes(original));
 assert.ok(p.slides[2].bullets.some(b=>b.includes('Example Publisher')&&b.includes('2025-01-10')));
 assert.ok(p.slides[2].notes.includes(original));
 assert.ok(p.slides[2].bullets.every(b=>b.length>1));
 verifyMagic(await renderBuffer(p,'pptx'),'pptx');
});