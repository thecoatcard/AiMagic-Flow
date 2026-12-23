'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {researchPublicSearch,planPublicSearch}=require('../chat-query-plan');
const {searchDuckDuckGo,createPublicSearchSession,runChatWithWebSearch}=require('../chat-web-search');
const {planNewsSearch,collectNewsEvidence}=require('../chat-news-search');
const {createChatPerformance}=require('../chat-performance');
const {runToolLoop}=require('../flow-composio-tools');
const plan=planPublicSearch('latest Python 3.13 release');
const result={title:'Python release notes',url:'https://python.org/downloads/release/python-3130/',snippet:'Python 3.13 release details with changes and release date.'};
const mocks={no_results:async()=>[],unavailable:async()=>{throw Error('HTTP 429')},insufficient:async()=>[{...result,snippet:''}],ok:async()=>[result]};
test('public search distinguishes empty, unavailable and unusable evidence; cached detailed receipt spends no extra budget',async()=>{
 for(const [status,search] of Object.entries(mocks)){
   const r=await researchPublicSearch(plan,{search});
   assert.equal(r.status,status);assert.equal(r.results.length,status==='ok'?1:0);
   let calls=0;const session=createPublicSearchSession({search:async(...a)=>{calls++;return search(...a)}});
   const detailed=await session('latest Python 3.13 release',{withStatus:true});
   assert.equal(detailed.status,status);
   assert.deepEqual(await session('latest Python 3.13 release'),detailed.results);
   assert.equal(calls,status==='ok'?1:2);
 }
});
test('explicit HTML empty state differs from layout change or unsafe unusable result markup',async()=>{
 for(const [html,status] of [['<div class="no-results">No results found</div>','no_results'],['<html>New markup</html>','unavailable'],['<div class="result"><a class="result__a" href="javascript:evil">unsafe</a></div>','insufficient']]){
  const r=await searchDuckDuckGo('Python',{withStatus:true,fetchImpl:async()=>new Response(html)});
  assert.equal(r.status,status);assert.deepEqual(r.results,[]);
 }
});
test('dated RSS distinguishes valid empty feed, unavailable source and undated item',async()=>{
 const p=planNewsSearch('recent AI news');
 for(const [raw,status] of [['<rss></rss>','no_results'],['<html>error</html>','unavailable'],['<rss><item><title>No date</title></item></rss>','insufficient']]){
  const r=await collectNewsEvidence(p,{withStatus:true,fetchImpl:async()=>new Response(raw)});
  assert.equal(r.status,status);
 }
});
test('measured status suffix is on the single real tool receipt, not an extra tool',async()=>{
 const events=[];const t=createChatPerformance({emit:(ch,event)=>events.push(event)});
 for(const status of ['no_results','unavailable','insufficient'])await t.trackTool('Web search',async()=>({status,results:[]}));
 assert.deepEqual(events.map(e=>e.phase),['start','finish','start','finish','start','finish']);
 assert.match(events[1].label,/no results/);assert.equal(events[3].status,'failed');assert.match(events[5].label,/insufficient evidence/);
});
test('successful evidence search reports synthesis before model stream, with one model invocation',async()=>{
 const events=[];let models=0;
 await runChatWithWebSearch({model:'test',prompt:'latest Python 3.13 release',contents:[],capabilities:new Map(),callTool:async()=>({results:[result]}),onActivity:m=>events.push(m),generateStream:async()=>{models++;assert.equal(events.at(-1),'Synthesizing retrieved sources');return (async function*(){yield {text:'Final answer'};})()}});
 assert.equal(models,1);
});
test('tool loop reports synthesis separately after real search result without new tool receipt',async()=>{
 const events=[];let models=0,tools=0;
 const out=await runToolLoop({prompt:'latest Python 3.13 release',history:[],onActivity:m=>events.push(m),streamTurn:async()=>{models++;return (async function*(){if(models===1)yield {toolCall:{id:'search',name:'web_search',args:{query:'Python release'}}};else yield {text:'Answer'};})()},handle:async()=>{tools++;return {status:'ok',results:[result]};}});
 assert.equal(models,2);assert.equal(tools,1);assert.match(out.text,/Answer/);assert.ok(events.includes('Synthesizing retrieved sources'));
});
