'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {routeFiles,parsePlan,renderBuffer,verifyMagic,generateEvidenceArtifact}=require('../chat-artifacts');
const {planArtifactNews,collectArtifactNews,newsExcerptPptPlan,newsVisibleSourceSlides,matchingDetail,shouldComposeNewsLocally}=require('../chat-artifact-news');
const {planNewsSearch,worldStoryMatches,filterBingNews,filterSearchArticles,parseNewsFeed}=require('../chat-news-search');
const qaPrompt='Today\u2019s India and world news PPT, with article details and sources. Make it useful as a morning briefing with clearly labeled India and World stories, dates, and article URLs.';
const now=Date.parse('2026-12-23T12:00:00Z');
const dated='2026-12-23T10:00:00.000Z';
const link=id=>'https://news.google.com/rss/articles/ABCDEFGHIJKLMNOPQRSTUVWXYZA'+id;
const wrong={title:'Central government initiatives to support farmers amid global economic disruptions',publisher:'India Today',publisherHost:'indiatoday.in',url:'https://www.indiatoday.in/india/video/central-government-initiatives-to-support-farmers-amid-global-economic-disruptions-ytvd-3067463-2026-12-23',snippet:'New relief initiatives are intended to expand agricultural financing and provide support to producers facing international trade disruptions and higher costs.',publishedAt:dated,publishedDate:'2026-12-23'};
const world={title:'Japan government announces public infrastructure investment',publisher:'India Today',publisherHost:'indiatoday.in',url:'https://www.indiatoday.in/world/story/japan-infrastructure-plan-123456',snippet:'The new package allocates funding for transport maintenance, resilient public utilities and regional development projects with a multi-year implementation schedule.',publishedAt:dated,publishedDate:'2026-12-23'};
const india={title:'India announces new national health infrastructure programme',publisher:'Example News',publisherHost:'example.org',url:'https://example.org/india/health-infrastructure-plan-123456',snippet:'The programme will improve rural hospitals, diagnostic centres and teaching facilities with investment in additional equipment and clinical staff.',publishedAt:dated,publishedDate:'2026-12-23'};
const plan=()=>planArtifactNews(routeFiles(qaPrompt).query,qaPrompt);
const publicArticle=(row)=>({...row,snippet:'2026-12-23 - '+row.snippet});
const feed=(row,id)=>'<item><title>'+row.title+' - '+row.publisher+'</title><link>'+link(id)+'</link><pubDate>Wed, 23 Dec 2026 10:00:00 GMT</pubDate><source url="https://'+row.publisherHost+'">'+row.publisher+'</source></item>';
test('exact signed-in QA prompt stays a factual local briefing despite generic synthesis keyword; smart apostrophe retains today',()=>{
 const route=routeFiles(qaPrompt),p=plan();assert.equal(route.synthesize,true);assert.equal(p.detailed,true);assert.deepEqual(p.regions.map(x=>x.query),["today's India news","today's world news"]);
 assert.equal(planNewsSearch(qaPrompt,[],{now}).exactToday,true);
 assert.equal(shouldComposeNewsLocally('pptx',true,route.synthesize,qaPrompt),true);
 assert.equal(shouldComposeNewsLocally('pptx',true,true,'Analyze the implications of the verified India and World stories.'),false);
 assert.equal(planNewsSearch('recent AI stories with dates and URLs',[],{now}).worldScope,false);
});
test('World gate rejects the exact domestic IndiaToday article across direct Bing, DDG and opaque Google RSS, while accepting a foreign story from the same Indian publisher',()=>{
 const p=planNewsSearch("today's world news",[],{now});assert.equal(p.worldScope,true);
 assert.equal(worldStoryMatches(wrong.title,wrong.snippet,wrong.url,wrong.publisherHost),false);
 assert.equal(worldStoryMatches(wrong.title,'',link(1),wrong.publisherHost),false);
 assert.equal(worldStoryMatches(world.title,world.snippet,world.url,world.publisherHost),true);
 assert.equal(worldStoryMatches('Central bank cuts rates after inflation update','','https://example.org/news/central-bank-interest-rate-cut-123456'),false);
 assert.equal(worldStoryMatches('Ukraine announces peace talks in Europe','India monitors the proposal','https://www.indiatoday.in/world/story/ukraine-peace-talks-123456'),true);
 const bing=filterBingNews([wrong,world],p,p.topics[0]);assert.deepEqual(bing.map(x=>x.url),[world.url]);
 const ddg=filterSearchArticles([publicArticle(wrong),publicArticle(world)],p,p.topics[0]);assert.deepEqual(ddg.map(x=>x.url),[world.url]);
 const google=parseNewsFeed('<rss>'+feed(wrong,1)+feed(world,2)+'</rss>',p,p.topics[0]);assert.deepEqual(google.map(x=>x.title),[world.title]);
 const ip=planNewsSearch("today's India news",[],{now});assert.deepEqual(filterBingNews([wrong,world],ip,ip.topics[0]).map(x=>x.url),[wrong.url]);
 const ambiguous=planNewsSearch('world cup news',[],{now});assert.equal(ambiguous.worldScope,false);
});
test('final evidence cannot mislabel the domestic story when a future provider skips its own filter, and partial regional coverage stays explicit',async()=>{
 const p=plan();const r=await collectArtifactNews(p,{search:async q=>q.includes('India')?[india]:[wrong,world],lookup:async()=>{throw Error('direct excerpts must not trigger lookup')}});
 assert.deepEqual(r.evidence.map(x=>x.url),[india.url,world.url]);assert.deepEqual(r.missing,['India: only 1 verified story','World: only 1 verified story']);assert.match(r.evidence[1].heading,/^World: Japan/);
 const partial=await collectArtifactNews(p,{search:async q=>q.includes('India')?[india]:[wrong]});assert.deepEqual(partial.missing,['India: only 1 verified story','World']);assert.deepEqual(partial.evidence.map(x=>x.url),[india.url]);
 const deck=parsePlan(JSON.stringify(newsExcerptPptPlan(partial.evidence,partial.missing,{presentationGuidance:true})),'pptx');
 assert.match(deck.slides[0].bullets[0],/Limited coverage: .*World/);assert.ok(deck.slides.every(s=>!s.title.startsWith('World:')));
 const visible=deck.slides.filter(s=>s.title.startsWith('Sources ')).map(s=>[s.body,...s.bullets].join('\n')).join('\n');
 assert.match(visible,/2026-12-23/);assert.match(visible,/Example News/);assert.ok(visible.includes(india.url));assert.doesNotMatch(JSON.stringify(deck),/farmers amid global economic/);
 const bytes=await renderBuffer(deck,'pptx');verifyMagic(bytes,'pptx');const zip=await require('jszip').loadAsync(bytes);const xml=await Promise.all(Object.keys(zip.files).filter(name=>/^ppt\/slides\/slide\d+\.xml$/.test(name)).map(name=>zip.file(name).async('string')));assert.ok(xml.some(x=>x.includes('Example News')&&x.includes('2026-12-23')));assert.ok(xml.some(x=>x.includes('health-infrastructure-plan-123456')));
});
test('requested regional story budget is fair and verified direct World details survive a provider throttle on India',async()=>{
 const p=plan();const extra={...india,title:'India opens new regional emergency medical centre',url:'https://example.org/india/emergency-medical-centre-123457',snippet:'The new centre adds specialised clinical facilities, trauma response teams and dedicated equipment for emergency patient care.'};
 const fair=await collectArtifactNews({...p,requestedStories:2},{search:async q=>q.includes('India')?[india,extra]:[wrong,world]});assert.deepEqual(fair.evidence.map(x=>x.url),[india.url,world.url]);
 // The World excerpt is already verified. It must not be lost because a
 // different region's missing article triggers a provider throttle.
 const unavailable=await collectArtifactNews(p,{search:async q=>q.includes('India')?[{...india,snippet:''}]:[world],lookup:async()=>{throw Error('HTTP 429');}});assert.deepEqual(unavailable.evidence.map(x=>x.url),[world.url]);assert.ok(unavailable.missing.includes('India'));assert.ok(unavailable.missing.includes('World: only 1 verified story'));assert.ok(unavailable.missing.includes('Additional article lookups unavailable'));
 const regionPlan=planNewsSearch("today's world news",[],{now});assert.equal(matchingDetail(world,[{...publicArticle(world),url:'https://other.example/world/japan-infrastructure-plan-123456'}],regionPlan),null,'No false publisher attribution');
});
test('explicit analytical presentation reserves and appends visible exact-count source/coverage slides; false World relabeling fails closed',async()=>{
 const p=plan(),partial=await collectArtifactNews(p,{search:async q=>q.includes('India')?[india]:[wrong]});
 const prompt='Create a 5-slide PPT analysis of the verified India and world news';let saved=null;
 const sourceSlides=items=>newsVisibleSourceSlides(items,partial.missing);assert.equal(sourceSlides(partial.evidence).length,2);
 const model={filename:'Analysis.pptx',title:'Analysis',theme:'navy',slides:[{title:'India: Infrastructure',body:'The programme covers rural hospitals [S1]'}, {title:'Delivery context',body:'Diagnostic centres are included [S1]'}, {title:'Verified scope',body:'Clinical staff and equipment are included [S1]'}]};
 const args={format:'pptx',prompt,evidence:partial.evidence,pptxSourceSlides:sourceSlides,store:{create:async(text,ext)=>{saved=parsePlan(text,ext);return {id:'ok'}}},stream:async params=>{assert.match(params.systemInstruction,/Return exactly 3 slides total/);assert.match(params.systemInstruction,/Runtime appends 2 native/);assert.deepEqual(params.tools,[]);return {text:JSON.stringify(model)}}};
 assert.equal((await generateEvidenceArtifact(args)).card.id,'ok');assert.equal(saved.slides.length,5);assert.match(saved.slides[3].bullets.join(' '),/World/);assert.ok([saved.slides[4].body,...saved.slides[4].bullets].join(' ').includes(india.url));verifyMagic(await renderBuffer(saved,'pptx'),'pptx');
 await assert.rejects(generateEvidenceArtifact({...args,stream:async()=>({text:JSON.stringify({...model,slides:[{...model.slides[0],title:'World: Infrastructure'},...model.slides.slice(1)]})})}),{code:'FLOW_ARTIFACT_EVIDENCE_INVALID'});
});
test('only broad current World briefing gets a date-aware explicit market, with no extra provider requests',async()=>{
 const {collectNewsEvidence}=require('../chat-news-search');
 const calls=[];const fetchImpl=async()=>new Response('<rss></rss>');const newsRss=async(q,opts)=>{calls.push({q,region:opts.region});return {results:[],status:'no_results'}};
 const p=planNewsSearch("today's world news",[],{now});await collectNewsEvidence(p,{fetchImpl,newsRss,preferExcerpts:true});assert.equal(calls.length,3);assert.ok(calls.every(x=>x.region==='us-en'&&x.q.includes('23 Dec 2026')));
 calls.length=0;const historical=planNewsSearch('world news in 2024-2025',[],{now});await collectNewsEvidence(historical,{fetchImpl,newsRss,preferExcerpts:true});assert.ok(calls.every(x=>x.region===undefined&&!x.q.includes('23 Dec 2026')));
 calls.length=0;const topical=planNewsSearch("today's world technology news",[],{now});await collectNewsEvidence(topical,{fetchImpl,newsRss,preferExcerpts:true});assert.equal(calls.length,1);assert.ok(calls.every(x=>x.region===undefined&&!x.q.includes('23 Dec 2026')));
});
test('exceptional long publisher article URL is fully visible in balanced editable segments, with intact copy in speaker notes',async()=>{
 const url='https://example.org/india/'+('extended-publisher-article-title-'.repeat(8))+'123456.html';assert.ok(url.length>230);
 const row={...india,url};const p=plan();const r=await collectArtifactNews(p,{search:async q=>q.includes('India')?[row]:[]});const deck=parsePlan(JSON.stringify(newsExcerptPptPlan(r.evidence,r.missing)),'pptx');
 const sources=deck.slides.filter(s=>/^Sources /.test(s.title));assert.ok(sources.every(s=>s.notes.includes(url)));const segments=sources.flatMap(s=>s.bullets).map(x=>x.match(/URL \d+\/\d+: (.*)$/)?.[1]).filter(Boolean);assert.equal(segments.join(''),url);assert.ok(segments.every(x=>x.length>80));verifyMagic(await renderBuffer(deck,'pptx'),'pptx');
});
test('current broad World exact-headline detail retrieves dated news RSS with matching publisher and rejects a conflicting publication day or trader blog',async()=>{
 const p=plan();const today=new Date().toISOString();const day=today.slice(0,10);
 const headline={...world,url:link(8),snippet:'',publishedAt:today,publishedDate:day};
 const direct={...world,publishedAt:today,publishedDate:day};
 const trader={...world,title:'Global markets rise after early trading changes',url:'https://sample.example/analytics/traders-blog/global-markets-rise-123456',publisher:'Trade Blog',publisherHost:'sample.example',snippet:'US stocks advanced as technology shares changed direction while analysts discussed several speculative strategies and trading indicators.',publishedAt:today,publishedDate:day};
 let lookups=0;const r=await collectArtifactNews(p,{search:async q=>q.includes('India')?[]:[headline,trader],lookup:async(q,options)=>{lookups++;assert.equal(options.news,true);assert.equal(options.region,'us-en');assert.match(q,/Japan/);return [direct]}});
 assert.equal(lookups,1);assert.deepEqual(r.evidence.map(e=>e.url),[world.url]);
 const regionPlan=planNewsSearch("today's world news",[],{now});assert.equal(matchingDetail({...world,url:link(8)},[{...world,publishedAt:'2026-12-22T10:00:00.000Z'}],regionPlan),null);
});