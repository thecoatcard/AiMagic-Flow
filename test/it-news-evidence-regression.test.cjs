'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {routeFiles,parsePlan,renderBuffer,verifyMagic}=require('../chat-artifacts');
const {planArtifactNews,collectArtifactNews,newsExcerptPptPlan,shouldComposeNewsLocally}=require('../chat-artifact-news');
const {planNewsSearch,filterSearchArticles,collectNewsEvidence}=require('../chat-news-search');
const dateToday=new Date().toISOString().slice(0,10);
const now=Date.now();
const valid=[
 {title:'Major technology companies announce new AI data center investment',publisher:'Example News',url:'https://example.com/technology/ai-data-center-investment-123456',snippet:'Cloud computing providers announced a multi-year data center project including server capacity upgrades and energy efficiency measures for enterprise customers.'},
 {title:'Chipmakers report new advanced semiconductor manufacturing projects',publisher:'Semiconductor News',url:'https://chip.example.org/news/advanced-semiconductor-manufacturing-projects-123457',snippet:'Manufacturers reported expanded production capacity, new fabrication equipment and engineering hiring plans across several facilities to support future demand.'},
 {title:'Software provider issues emergency cybersecurity updates',publisher:'Security News',url:'https://security.example.net/news/emergency-cybersecurity-software-updates-123458',snippet:'The new fix addresses identified security vulnerabilities, adds stronger authentication safeguards and advises administrators to update affected systems promptly.'}
];
const wrong=[
 {title:'Stephen King It movie review and new horror film',url:'https://film.example.com/movies/stephen-king-it-horror-movie-123459',snippet:'Pennywise stars in an upcoming film and there are further details about the cinema releases and reviews of horror characters.'},
 {title:'What is IT meaning of IT in the dictionary',url:'https://dictionary.example.com/words/definition-of-information-technology-123460',snippet:'Information technology is defined as the use of technology for storage and communications, and common abbreviations are described in the dictionary.'},
 {title:'Local leader says it is time for budget reform',url:'https://politics.example.com/news/local-leader-budget-reform-123461',snippet:'The local leader discussed national legislative reform and says it will benefit families across the region.'}
];
const fixture=x=>({...x,snippet:dateToday+' - '+x.snippet});
test('exact reported artifact route preserves news context and expands uppercase IT, not bare pronoun',()=>{
 const prompt='Create a daily news presentation on IT';
 const route=routeFiles(prompt);assert.equal(route.query,'IT');
 const p=planArtifactNews(route.query,prompt);
 assert.equal(p.detailed,true);
 assert.equal(p.regions[0].query,"today's news about IT");
 const n=planNewsSearch(p.regions[0].query,[],{now});
 assert.equal(n.exactToday,true);assert.equal(n.topics[0].technology,true);assert.match(n.topics[0].query,/technology IT industry news/);
 assert.equal(planNewsSearch('latest news about it',[],{now}).topics.some(t=>t.technology),false);
 assert.equal(planArtifactNews('IT','Create a PPT about IT'),null);
});
test('tech stories require topical substance and date; reject film/dictionary/common pronoun and stale dates',()=>{
 const p=planNewsSearch("today's news about IT",[],{now});
 const inputs=[...valid.map(fixture),...wrong.map(fixture),{...fixture(valid[0]),snippet:'2024-01-01 - '+valid[0].snippet}];
 const filtered=filterSearchArticles(inputs,p,p.topics[0]);
 assert.equal(filtered.length,3);assert.deepEqual(filtered.map(x=>x.url),valid.map(x=>x.url));
});
test('5 slide real IT news PPT uses actual article provenance, no dummy plan, and rejects irrelevant-only sources',async()=>{
 const prompt='Create a daily news presentation on IT';
 const a=planArtifactNews(routeFiles(prompt).query,prompt);
 const n=planNewsSearch(a.regions[0].query,[],{now});
 const sources=filterSearchArticles([...valid,...wrong].map(fixture),n,n.topics[0]);
 // Actual output of the news collector has already passed topical and date proof.
 const p=await collectArtifactNews(a,{search:async()=>({status:'ok',results:sources}),lookup:async()=>{throw Error('existing substantive snippets should not require another lookup')}});
 assert.equal(p.status,'ok');assert.equal(p.evidence.length,3);assert.ok(shouldComposeNewsLocally('pptx',a.detailed,false));
 const out=parsePlan(JSON.stringify(newsExcerptPptPlan(p.evidence,p.missing)),'pptx');
 assert.equal(out.slides.length,5);assert.doesNotMatch(JSON.stringify(out),/Pennywise|dictionary|Stephen King/);
 assert.ok(out.slides.every(s=>!s.title.includes('Two Meanings')));
 for(const x of valid)assert.ok(out.slides.some(s=>s.notes?.includes(x.url)));
 verifyMagic(await renderBuffer(out,'pptx'),'pptx');
 const wrongOnly=filterSearchArticles(wrong.map(fixture),n,n.topics[0]);assert.equal(wrongOnly.length,0);
 const empty=await collectArtifactNews(a,{search:async()=>({status:'insufficient',results:wrongOnly})});
 assert.equal(empty.status,'insufficient');assert.deepEqual(empty.evidence,[]);
});
test('explicit technology news preserves same topical scope in both India and world',()=>{
 const prompt='Create a PPT about today India and world technology news';
 const p=planArtifactNews(routeFiles(prompt).query,prompt);
 assert.equal(p.regions.length,2);
 for(const r of p.regions)assert.ok(planNewsSearch(r.query).topics[0].technology);
});


test('blocked article lookup does not start further batches; partial coverage stays explicit',async()=>{
 const p=planArtifactNews('daily IT news','Create a PPT of daily IT news');
 const n=planNewsSearch(p.regions[0].query,[],{now});
 const rows=filterSearchArticles(valid.map(fixture),n,n.topics[0]).map(({snippet,...r})=>r);
 let calls=0;
 const result=await collectArtifactNews(p,{search:async()=>({status:'ok',results:[...rows,...rows]}),lookup:async(q)=>{calls++;if(q.includes('Major technology'))return [fixture(valid[0])];throw Error('DuckDuckGo is limiting automated searches right now.');}});
 assert.equal(calls,3);assert.equal(result.evidence.length,1);
 assert.ok(result.missing.includes('Only 1 verified story available'));assert.ok(result.missing.includes('Additional article lookups unavailable'));
});


test('requested count caps stories, reports partial target, and alternates one exact headline query',async()=>{
 const prompt='Create a PPT of 2 recent IT news stories with dates and URLs';
 const p=planArtifactNews(routeFiles(prompt).query,prompt);assert.equal(p.requestedStories,2);
 const n=planNewsSearch(p.regions[0].query,[],{now});
 const rows=filterSearchArticles(valid.map(fixture),n,n.topics[0]);
 const enough=await collectArtifactNews(p,{search:async()=>rows});assert.equal(enough.evidence.length,2);
 const noSnippets=rows.slice(0,1).map(({snippet,...r})=>r);
 const queries=[];
 const partial=await collectArtifactNews(p,{search:async()=>noSnippets,lookup:async(q)=>{queries.push(q);return queries.length===1?[fixture(wrong[0])]:[fixture(valid[0])];}});
 assert.equal(queries.length,2);assert.match(queries[1],/^"/);assert.equal(partial.evidence.length,1);
 assert.ok(partial.missing.includes('Only 1 of 2 requested stories verified'));
});
