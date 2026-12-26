'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {explicitFlowchartLabels,explicitFlowchartAnswer,interruptedVisual,prepareVisualRegeneration,runVisualRegeneration,validateRegeneratedVisual,UNRECOVERED}=require('../chat-visual-regeneration');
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
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../main.js'),'utf8');assert.match(main,/if\(visualRepair!==undefined\)[\s\S]*?quick\|\|hasActiveRun\(\{owner,generation,exceptRequestId:requestId\}\)\|\|quickAsk\?\.getState\(\)\|\|liveVoiceService\?\.audioBusy\(\)[\s\S]*?runVisualRegeneration\(/);
});

const qaPrompt='Draw a flowchart with four boxes Start \u2192 Validate \u2192 Ship \u2192 Done. Show it inline and provide a downloadable SVG.';
test('exact QA label chain generates four real boxes and three connectors without an AI request or file planner',async()=>{
 assert.deepEqual(explicitFlowchartLabels(qaPrompt),['Start','Validate','Ship','Done']);
 assert.equal(require('../chat-artifacts').routeFiles(qaPrompt),null);
 const expected=explicitFlowchartAnswer(qaPrompt);assert.match(expected,/^```flow-svg\n/);assert.equal((expected.match(/<rect /g)||[]).length,4);assert.equal((expected.match(/<polygon /g)||[]).length,3);assert.doesNotMatch(expected,/download control|script>|foreignObject/);
 assert.ok(require('../chat-asset-download').validateSvg(expected.split('\n')[1]));
 assert.deepEqual(explicitFlowchartLabels('Make a simple flowchart: A -> B -> C.'),['A','B','C']);
 assert.match(explicitFlowchartAnswer('Draw a flowchart: Input & output -> Done.'),/Input &amp; output/);
 for(const q of ['Draw a flowchart with three boxes A -> B','Draw a flowchart with four boxes A -> B -> C -> D. Email it to me.','Draw a flowchart: A -> B -> if invalid -> Retry','Draw a flowchart: A -> <script>bad</script>','Draw a flowchart: A -> B and show SVG source code','Draw a flowchart: A -> B and provide Mermaid source','Draw a flowchart of today stock prices','Summarize this request: Draw a flowchart: A -> B','Draw a flowchart: A -> B -> C -> D -> E -> F -> G'])assert.equal(explicitFlowchartAnswer(q),null,q);
 const failed='<svg xmlns="http://www.w3.org/2000/svg"><rect fill="pri\nRecovery prose\n'+fence('flow-svg','<svg');
 const repair=prepareVisualRegeneration({kind:'flow-svg',source:failed,request:qaPrompt});let calls=0;
 const result=await runVisualRegeneration({plan:repair,auth:{},stream:async()=>{calls++;throw Error('must not use AI')}});
 assert.equal(result.text,expected);assert.equal(result.local,true);assert.equal(calls,0);
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../main.js'),'utf8');
 assert.match(main,/const localVisual=!skillDraftRequest&&!promptDraft&&!quick&&!documentAttachments&&!images\.length&&!continuation&&!format&&!controller\.signal\.aborted\?explicitFlowchartAnswer\(prompt\):null;\s*if\(localVisual\)\{send\('chat:chunk',localVisual\);send\('chat:done',localVisual\);return;\}/);
});
test('interrupted fence only isolates the open visual, not completed code/prose or raw examples',()=>{
 const prefix='Keep this complete explanation.';
 const bad='<svg xmlns="http://www.w3.org/2000/svg"><rect x="';
 assert.deepEqual(interruptedVisual(prefix+'\n\n'+fence('flow-svg',bad).slice(0,-4)),{prefix,kind:'flow-svg',source:bad});
 assert.deepEqual(interruptedVisual(prefix+'\n\n'+bad),{prefix,kind:'flow-svg',source:bad});
 assert.equal(interruptedVisual(prefix+'\n\n'+fence('svg',bad)),null);
 assert.equal(interruptedVisual(fence('js','// example\n'+bad)),null);
 assert.equal(interruptedVisual('Text followed by code\n```js\nconst x=1;'),null);
 assert.equal(validateRegeneratedVisual(fence('flow-svg','<svg xmlns="http://www.w3.org/2000/svg"><script>evil()</script></svg>'),plan()),null);
});
test('provider-interrupted SVG is rebuilt as one complete block, not pasted inside the truncated fence',async()=>{
 const prefix='First, a verified explanation.';
 const broken=prefix+'\n\n```flow-svg\n<svg xmlns="http://www.w3.org/2000/svg"><rect x="';
 const repaired=fence('flow-svg','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 60"><title>Original label</title><text x="10" y="25">Original label</text></svg>');
 const delta=text=>'event: delta\ndata: '+JSON.stringify({text})+'\n\n';
 const error='event: error\ndata: {"code":"PROVIDER_INTERRUPTED","state":"FAILED"}\n\n';
 const done='event: completed\ndata: {"state":"SUCCEEDED"}\n\n';
 const respond=text=>new Response(text,{headers:{'content-type':'text/event-stream'}});
 const requests=[],chunks=[];
 const common={gatewayUrl:'https://gateway.aimagic.test',accessToken:'test-token'};
 const out=await streamFlowChat({...common,text:'Draw a schematic labeled Original label',onChunk:x=>chunks.push(x),fetchImpl:async(_url,init)=>{requests.push({body:JSON.parse(init.body),key:init.headers['Idempotency-Key']});return respond(requests.length===1?delta(broken)+error:delta(repaired)+done);}});
 assert.equal(out.text,prefix+'\n\n'+repaired);assert.equal(out.replacedVisual,true);assert.equal(out.recovered,true);assert.equal(chunks.join(''),broken);assert.equal(requests.length,2);assert.notEqual(requests[0].key,requests[1].key);
 let closedCalls=0;const closed=await streamFlowChat({...common,text:'Draw a schematic',fetchImpl:async()=>{closedCalls++;return respond(delta(prefix+'\n\n'+repaired.slice(0,-4))+error)}});assert.equal(closedCalls,1);assert.equal(closed.text,prefix+'\n\n'+repaired);
 assert.match(requests[1].body.input.systemInstruction,/VISUAL REGENERATION ONLY/);assert.equal(requests[1].body.input.history?.length||0,0);assert.equal(requests[1].body.input.tools?.length||0,0);
 let localCalls=0;const local=await streamFlowChat({...common,text:qaPrompt,fetchImpl:async()=>{localCalls++;return respond(delta(broken)+error)}});assert.equal(localCalls,1);assert.equal(local.text,prefix+'\n\n'+explicitFlowchartAnswer(qaPrompt));
 for(const [text,partial] of [['Show SVG source code',broken],['Draw a numeric chart','```chart\n{"type":"line","series":[{"data":[100,']]){
  let hits=0;await assert.rejects(streamFlowChat({...common,text,fetchImpl:async()=>{hits++;return respond(delta(partial)+error)}}),{code:'PROVIDER_INTERRUPTED'});assert.equal(hits,1);
 }
 let invalidCalls=0;await assert.rejects(streamFlowChat({...common,text:'Draw a schematic',fetchImpl:async()=>{invalidCalls++;return respond(invalidCalls===1?delta(broken)+error:delta('Here is a diagram.\n'+repaired)+done)}}),{code:'PROVIDER_INTERRUPTED'});assert.equal(invalidCalls,2);
});
test('final replacement propagates through ordinary chat and tool-loop without duplicate or nested SVG delivery',async()=>{
 const {runChatWithWebSearch}=require('../chat-web-search'),{runToolLoop}=require('../flow-composio-tools');
 const partial='Intro\n```flow-svg\n<svg rect="';const final='Intro\n\n'+explicitFlowchartAnswer(qaPrompt);
 const stream=async function*(){yield {text:partial};yield {replacementText:final};};
 const chunks=[];const result=await runChatWithWebSearch({model:'text_fast',prompt:'Explain regular flowchart',contents:[],capabilities:new Map(),generateStream:stream,sendText:text=>chunks.push(text)});
 assert.equal(result.text,final);assert.equal(chunks.join(''),partial);
 const toolChunks=[];const loop=await runToolLoop({prompt:'Explain a flowchart',streamTurn:stream,chatId:'fixture',handle:async()=>{throw Error('must not call tools')},sendText:text=>toolChunks.push(text)});
 assert.equal(loop.text,final);assert.equal(toolChunks.join(''),partial);
});
test('structured semantic diagram draws every bounded node and edge without executable markup and rejects unknown data',()=>{
 const {parseDiagramSpec,renderDiagramSpec}=require('../chat-diagram-spec');
 const d={type:'diagram',title:'Service hierarchy',nodes:[{id:'base',label:'Base <Type>',role:'neutral'},{id:'svc',label:'Service interface',role:'primary'},{id:'db',label:'Repository & database',role:'storage'}],
 edges:[{from:'base',to:'svc',label:'extends'},{from:'svc',to:'db',label:'uses'}],legend:[{role:'storage',label:'Data access'}]};
 const spec=JSON.stringify(d),svg=renderDiagramSpec(spec);
 assert.ok(parseDiagramSpec(spec));assert.ok(require('../chat-asset-download').validateSvg(svg));
 assert.match(svg,/Base &lt;Type&gt;/);assert.match(svg,/Repository &amp;/);
 assert.equal((svg.match(/<polygon /g)||[]).length,2);
 assert.doesNotMatch(svg,/<script|<foreignObject|href=|onload=/);
 assert.equal(validateRegeneratedVisual(fence('flow-svg',spec),plan()),fence('flow-svg',spec));
 for(const invalid of [{...d,html:'<script/>'},{...d,nodes:[...d.nodes,d.nodes[0]]},{...d,edges:[...d.edges,{from:'db',to:'base'}]},{...d,edges:[{from:'base',to:'missing'}]},
  {...d,nodes:[{...d.nodes[0],role:'url(https://evil.test)'},...d.nodes.slice(1)]},'{"type":"diagram"'])assert.equal(renderDiagramSpec(invalid),null);
});
test('one completed reply repair replaces only the first failed SVG and preserves prose, code, scope and a second good visual',async()=>{
 const {completedVisualRepairPlan,repairCompletedVisual}=require('../chat-visual-regeneration');
 const good=fence('flow-svg','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text x="5" y="20">Original label</text></svg>');
 const failed=fence('flow-svg','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect fill="blue');
 const answer='Explanation.\n'+failed+'\nMore explanation.\n'+good+'\n'+fence('js','console.log("unchanged")');
 const request='Draw the class hierarchy as an SVG image';
 const repair=completedVisualRepairPlan(answer,request);assert.ok(repair);
 let calls=0;
 const result=await repairCompletedVisual({answer,request,auth:{},stream:async args=>{calls++;assert.deepEqual(args.tools,[]);assert.deepEqual(args.history,[]);return {text:good};}});
 assert.equal(result.recovered,true);assert.equal(calls,1);assert.equal(result.text,answer.replace(failed,good));
 assert.equal(completedVisualRepairPlan(answer,'Show me the SVG source code'),null);
 assert.equal(completedVisualRepairPlan(good,request),null);
 assert.equal(completedVisualRepairPlan(fence('js','const text = `'+failed+'`;'),request),null);
 let active=true;
 const stale=await repairCompletedVisual({answer,request,auth:{},scopeCurrent:()=>active,stream:async()=>{active=false;return {text:good}}});
 assert.equal(stale.recovered,false);assert.equal(stale.text,answer);
 const rejected=await repairCompletedVisual({answer,request,auth:{},stream:async()=>({text:'Could not repair'})});assert.equal(rejected.text,answer);
});

test('actual shared active-run fence excludes only the exact own visual-repair reservation, never a different request',()=>{
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../main.js'),'utf8');
 const from=main.indexOf('function hasActiveRun('),to=main.indexOf('function activeRunList()',from),entries=[{identity:{requestId:'own'},generation:3,owner:'A',source:'repair'}],activeRuns=new Map();
 const has=Function('protectedRuns','activeRuns',main.slice(from,to)+'\nreturn hasActiveRun;')({entries:()=>entries},activeRuns);
 assert.equal(has({owner:'A',generation:3,exceptRequestId:'own'}),false);
 entries.push({identity:{requestId:'other'},generation:3,owner:'A',source:'chat'});assert.equal(has({owner:'A',generation:3,exceptRequestId:'own'}),true);entries.pop();
 activeRuns.set('legacy-other',{owner:'A',generation:3,source:'chat'});assert.equal(has({owner:'A',generation:3,exceptRequestId:'own'}),true);activeRuns.delete('legacy-other');
 activeRuns.set('own',{owner:'A',generation:3,source:'repair'});assert.equal(has({owner:'A',generation:3,exceptRequestId:'own'}),false);assert.equal(has({owner:'A',generation:3,exceptRequestId:'different'}),true);
});
