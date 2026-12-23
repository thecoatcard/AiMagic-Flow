'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {prepareVisualRegeneration,runVisualRegeneration,validateRegeneratedVisual,UNRECOVERED}=require('../chat-visual-regeneration');
const {streamFlowChat}=require('../gateway-client');
const fence=(kind,source)=>'```'+kind+'\n'+source+'\n```';
const source='<svg viewBox="0 0 10 10"><text>Original label</text>';
const plan=()=>prepareVisualRegeneration({kind:'flow-svg',source,request:'Draw a Java schematic'});
test('visual repair accepts bounded source and only one inert visualization block',()=>{
 assert.ok(plan());for(const input of [null,{kind:'widget',source,request:''},{kind:'flow-svg',source:'x'.repeat(25*1024),request:''},{kind:'flow-svg',source,request:'x'.repeat(2049)},{kind:'flow-svg',source,request:'',history:[]}])assert.equal(prepareVisualRegeneration(input),null);
 const good=fence('flow-svg','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><text x="0" y="10">Original label</text></svg>');assert.equal(validateRegeneratedVisual(good,plan()),good);
 for(const value of [fence('widget','<script>bad</script>'),fence('html','<div>bad</div>'),good+'\n'+good,'<script>bad</script>',fence('flow-svg','<svg>\n```html\n<iframe/>\n```\n</svg>'),fence('chart','{}')])assert.equal(validateRegeneratedVisual(value,plan()),null,value);
});
test('chart regeneration refuses truncated/unverified data and any changed data or provenance',()=>{
 const data={type:'line',labels:['2000','2010'],series:[{name:'Synthetic values',data:[100,120]}],unit:'million',title:'Illustrative',subtitle:'Supplied synthetic fixture'};
 const valid=prepareVisualRegeneration({kind:'chart',source:JSON.stringify(data),request:'Repair this graph'});assert.ok(valid);assert.equal(validateRegeneratedVisual(fence('chart',JSON.stringify(data)),valid),fence('chart',JSON.stringify(data)));
 for(const changed of [{...data,labels:['2000','2020']},{...data,series:[{name:'Synthetic values',data:[100,130]}]},{...data,subtitle:'Invented source'}])assert.equal(validateRegeneratedVisual(fence('chart',JSON.stringify(changed)),valid),null);
 assert.equal(prepareVisualRegeneration({kind:'chart',source:'{"type":"line","data":[1,',request:''}),null);
});
test('real gateway payload for one repair has no history, tools, attachments or model HTML and respects cancellation',async()=>{
 const auth={gatewayUrl:'https://gateway.aimagic.test',accessToken:'test-token'};let calls=0,payload;
 const good=fence('mermaid','flowchart TD\nA[Original label] --> B[End]');
 const stream=params=>streamFlowChat({...params,fetchImpl:async(_url,init)=>{calls++;payload=JSON.parse(init.body);return new Response('event: started\ndata: {"event_id":"e1","request_id":"req"}\n\nevent: delta\ndata: '+JSON.stringify({event_id:'e2',request_id:'req',text:good})+'\n\nevent: completed\ndata: {"event_id":"e3","request_id":"req"}\n\n',{status:200,headers:{'Content-Type':'text/event-stream'}});}});
 const result=await runVisualRegeneration({plan:plan(),stream,auth});assert.equal(result.text,good);assert.equal(calls,1);assert.match(payload.input.systemInstruction,/VISUAL REGENERATION ONLY/);assert.match(payload.input.systemInstruction,/Do not invent missing factual data/);assert.equal(payload.input.functionDeclarations,undefined);assert.equal(payload.input.tools?.length||0,0);assert.equal(payload.input.history?.length||0,0);assert.equal(payload.input.images?.length||0,0);assert.equal(payload.input.files?.length||0,0);assert.match(JSON.stringify(payload.input),/Original label/);
 assert.equal((await runVisualRegeneration({plan:plan(),auth,stream:async()=>({text:fence('widget','<script>bad</script>')})})).text,UNRECOVERED);
 const ctl=new AbortController();ctl.abort();assert.equal((await runVisualRegeneration({plan:plan(),stream,auth,signal:ctl.signal})).aborted,true);assert.equal(calls,1);
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../main.js'),'utf8');assert.match(main,/if\(visualRepair!==undefined\)[\s\S]*?quick\|\|chatAbort\|\|quickAsk\?\.getState\(\)\|\|liveVoiceService\?\.audioBusy\(\)[\s\S]*?runVisualRegeneration\(/);
});
