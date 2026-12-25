const test=require('node:test'),assert=require('node:assert/strict');
const {createSkills}=require('./support/skill-fixture.cjs');
const {composeAssistantInstruction,assistantModeNote}=require('../flow-assistant-answer-policy');
const {streamFlowChat,CHAT_LIMITS}=require('../gateway-client');
const {FUNCTION_DECLARATIONS}=require('../flow-composio-tools');

test('actual gateway request body includes relevant selected skill, exact route declarations and bounded policy',async()=>{
 const data=new Map(),registry=createSkills({getAccount:()=>'fixture',isSignedIn:()=>true,store:{read:k=>data.get(k),write:(k,v)=>data.set(k,v)}});
 const user='Make detailed notes on Java around 10 to 20 pages content and save that on my Notion.';
 const appSkill=registry.systemNote(user,'',true);
 const stream=async({prompt,mode,apps,skill})=>{
   let payload;
   const sys=composeAssistantInstruction({skillGuidance:registry.guidance(prompt),preference:'p'.repeat(4096),notes:[assistantModeNote({mode,apps,web:apps}),skill]});
   const result=await streamFlowChat({gatewayUrl:'https://gateway.aimagic.test',accessToken:'test-token',text:prompt,systemInstruction:sys,tools:[],
     ...(apps?{toolProfile:'flow_apps',functionDeclarations:FUNCTION_DECLARATIONS}:{}),
     fetchImpl:async(_url,init)=>{
       payload=JSON.parse(init.body);
       const body='event: started\ndata: {"event_id":"e1","request_id":"req-1"}\n\nevent: delta\ndata: {"event_id":"e2","request_id":"req-1","text":"Fixture response"}\n\nevent: completed\ndata: {"event_id":"e3","request_id":"req-1"}\n\n';
       return new Response(body,{status:200,headers:{'Content-Type':'text/event-stream'}});
     }});
   assert.equal(result.text,'Fixture response');
   assert.ok(Buffer.byteLength(payload.input.systemInstruction)<=CHAT_LIMITS.systemInstruction);
   return payload;
 };
 const full=await stream({prompt:user,mode:'chat',apps:true,skill:appSkill});
 assert.match(full.input.systemInstruction,/misconceptions/);
 assert.match(full.input.systemInstruction,/95 children/);
 assert.deepEqual(full.input.functionDeclarations.map(d=>d.name),['composio_search','composio_propose_action']);
 registry.set({id:'notion-notes',enabled:false});
 const quick=await stream({prompt:'Explain Java briefly',mode:'quick',apps:false,skill:''});
 assert.match(quick.input.systemInstruction,/Connected-app actions are not exposed/);
 assert.match(quick.input.systemInstruction,/main chat handles supported file creation/);
 assert.doesNotMatch(quick.input.systemInstruction,/misconceptions/);
 assert.equal(quick.input.functionDeclarations,undefined);
});

test('main chat visual policy survives actual gateway payload; source-only and trivial requests are not forced into visuals',async()=>{
 const {CHAT_VISUAL_NOTE,ASSISTANT_PROMPT_MAX_BYTES}=require('../flow-assistant-answer-policy');
 const examples=['Explain Java source compilation and JVM execution step by step','Compare caching strategies and show the system workflow','What is 2 + 2?','Give me the raw SVG source for a rectangle'];
 for(const prompt of examples){
  const sys=composeAssistantInstruction({notes:[CHAT_VISUAL_NOTE,assistantModeNote({mode:'chat',apps:false,web:false})],skillGuidance:'p'.repeat(6000),preference:'z'.repeat(4096)});
  assert.ok(Buffer.byteLength(sys)<=ASSISTANT_PROMPT_MAX_BYTES);
  let body;
  await streamFlowChat({gatewayUrl:'https://gateway.aimagic.test',accessToken:'test-token',text:prompt,systemInstruction:sys,tools:[],
   fetchImpl:async(_url,init)=>{body=JSON.parse(init.body);return new Response('event: started\ndata: {"event_id":"e1","request_id":"req"}\n\nevent: delta\ndata: {"event_id":"e2","request_id":"req","text":"Fixture"}\n\nevent: completed\ndata: {"event_id":"e3","request_id":"req"}\n\n',{status:200,headers:{'Content-Type':'text/event-stream'}});}
  });
  const p=body.input.systemInstruction;assert.match(p,/actively consider a compact visual/i);assert.match(p,/skip decoration, trivial questions/i);assert.match(p,/raw svg fenced block is source code/i);assert.match(p,/no CSS, styles, IDs/i);assert.match(p,/no raster\/photorealism claim/i);assert.match(p,/no extra tool call/i);assert.match(p,/primary \/ primary-border/i);assert.match(p,/storage \/ storage-border/i);assert.match(p,/ink for text on tinted regions/i);assert.match(p,/generous spacing/i);assert.match(p,/Connected-app actions are not exposed/);
 }
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../main.js'),'utf8');
 assert.match(main,/notes:quick\|\|notes\.some\([\s\S]*?READ-ONLY EXPORT:[\s\S]*?\?notes:\[\.\.\.\(host\?\.contextPolicy\?\[host\.contextPolicy\]:\[\]\), CHAT_VISUAL_NOTE, wantsSvgSource\(prompt\)/);
});

test('actual gateway payload for an SVG population graph preserves SVG routing and provenance rules',async()=>{
 const {CHAT_VISUAL_NOTE}=require('../flow-assistant-answer-policy');const {wantsSvgSource}=require('../svg-source-intent');const {routeFiles}=require('../chat-artifacts');
 const prompt='make a detailed daigram using svg on population growth of india';assert.equal(wantsSvgSource(prompt),false);assert.equal(routeFiles(prompt),null);
 const data=new Map(),registry=createSkills({getAccount:()=>'fixture',isSignedIn:()=>true,store:{read:k=>data.get(k),write:(k,v)=>data.set(k,v)}});
 let payload;const systemInstruction=composeAssistantInstruction({skillGuidance:registry.guidance(prompt),notes:[CHAT_VISUAL_NOTE,assistantModeNote({mode:'chat',web:true})]});
 await streamFlowChat({gatewayUrl:'https://gateway.aimagic.test',accessToken:'test-token',text:prompt,history:[{role:'user',text:'Illustrative supplied values only: 2000=100, 2010=120, 2020=140 units. These are not India statistics.'}],systemInstruction,tools:[],fetchImpl:async(_url,init)=>{payload=JSON.parse(init.body);return new Response('event: started\ndata: {"event_id":"e1","request_id":"req"}\n\nevent: delta\ndata: {"event_id":"e2","request_id":"req","text":"Fixture"}\n\nevent: completed\ndata: {"event_id":"e3","request_id":"req"}\n\n',{status:200,headers:{'Content-Type':'text/event-stream'}});}});
 const p=payload.input.systemInstruction;assert.match(p,/SVG-FIRST VISUAL ROUTING/);assert.match(p,/Flow draws a real SVG automatically/);assert.match(p,/explicitly asks for an SVG image/);assert.match(p,/Do not fill missing years/);assert.match(p,/Previous assistant text alone is not independently verified evidence/);assert.match(p,/Visual Explanations guidance:/);assert.match(p,/source beside the graph/);assert.ok(Buffer.byteLength(p)<=CHAT_LIMITS.systemInstruction);
});

