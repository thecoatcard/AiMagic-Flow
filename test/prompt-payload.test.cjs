const test=require('node:test'),assert=require('node:assert/strict');
const {createSkills}=require('../flow-skills');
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
