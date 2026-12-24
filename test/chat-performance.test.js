'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createChatPerformance,measuredOutputRate,toolName}=require('../chat-performance');
const ok=(extra={})=>({text:'A response',state:'SUCCEEDED',aborted:false,toolCalls:[],usage:{source:'observed',output_tokens:25,reasoning_tokens:500},...extra});

test('output rate uses only the provider-observed answer tokens, not reasoning or characters',()=>{
  assert.deepEqual(measuredOutputRate(ok(),1000,true,false),{outputTokens:25,elapsedMs:1000,tokensPerSecond:25});
  for(const result of [ok({usage:{source:'estimated',output_tokens:25}}),ok({usage:{source:'observed',reasoning_tokens:25}}),
    ok({usage:{source:'observed',output_tokens:0}}),ok({usage:{source:'observed',output_tokens:1.5}}),ok({aborted:true}),
    ok({state:'FAILED'}),ok({text:''}),ok({toolCalls:[{id:'a'}]})]) assert.equal(measuredOutputRate(result,500,true,false),null);
  assert.equal(measuredOutputRate(ok(),500,true,true),null);
  assert.equal(measuredOutputRate(ok(),500,false,false),null);
  assert.equal(measuredOutputRate(ok(),0,true,false),null);
  assert.equal(measuredOutputRate(ok(),Infinity,true,false),null);
});

test('final answer throughput excludes prior tool rounds and is published only after completion',async()=>{
  let clock=1000;const events=[]; const forwarded=[];
  const m=createChatPerformance({emit:(channel,event)=>events.push([channel,event]),now:()=>clock});
  await m.measureStream(async params=>{
    clock+=1000;params.onToolCall({id:'fixture'});
    return ok({text:'No final answer',toolCalls:[{id:'fixture'}]});
  },{});
  clock+=9000; // waiting for tools should never affect the final model rate
  await m.measureStream(async params=>{
    clock+=50;params.onChunk('A', {event:'delta'});
    clock+=950;params.onChunk(' response');
    return ok();
  },{onChunk:(...args)=>forwarded.push(args)});
  assert.equal(events.length,0);
  assert.deepEqual(forwarded,[['A',{event:'delta'}],[' response']]);
  m.publishMetrics();
  assert.deepEqual(events,[['chat:metrics',{outputTokens:25,elapsedMs:1000,tokensPerSecond:25}]]);
});

test('missing usage, a tool-only response, or a cancelled/failed last stream cannot leak stale speed',async()=>{
  let clock=0;const events=[];const m=createChatPerformance({emit:(...args)=>events.push(args),now:()=>clock});
  const good=async p=>{clock+=100;p.onChunk('A response');return ok();};
  await m.measureStream(good,{});
  await m.measureStream(async p=>{clock+=500;p.onChunk('another');return ok({usage:null});},{});
  m.publishMetrics();assert.equal(events.length,0);
  await m.measureStream(good,{});
  await assert.rejects(m.measureStream(async()=>{clock+=500;throw Error('fixture failure');},{}));
  m.publishMetrics();assert.equal(events.length,0);
});

test('real tools have one correlated start and finish, explicit outcomes, and measured durations',async()=>{
  let clock=20;const events=[];const m=createChatPerformance({emit:(...args)=>events.push(args),now:()=>clock});
  await m.trackTool('Gmail action',async()=>{clock+=350;return {status:'done'};});
  await m.trackTool('Web search',async()=>{clock+=200;return {status:'unknown'};});
  await m.trackTool('Connected-app action',async()=>{clock+=100;return {status:'not_run'};});
  await assert.rejects(m.trackTool('Web search',async()=>{clock+=80;throw Error('fixture');}));
  m.observedTool('Google Search');
  assert.deepEqual(events.map(([channel,e])=>[channel,e.id,e.phase,e.status??null,e.durationMs??null]),[
    ['chat:tool-activity','tool-1','start',null,null],
    ['chat:tool-activity','tool-1','finish','done',350],
    ['chat:tool-activity','tool-2','start',null,null],
    ['chat:tool-activity','tool-2','finish','unknown',200],
    ['chat:tool-activity','tool-3','start',null,null],
    ['chat:tool-activity','tool-3','finish','cancelled',100],
    ['chat:tool-activity','tool-4','start',null,null],
    ['chat:tool-activity','tool-4','finish','failed',80],
    ['chat:tool-activity','tool-5','finish','done',null],
  ]);
  assert.equal(toolName({name:'composio_propose_action',args:{tool:'GMAIL_FETCH_EMAILS',query:'private'}}),'Gmail action');
  assert.equal(toolName({name:'composio_propose_action',args:{tool:'PRIVATE_BODY_OR_PERSON_NAME'}}),'Connected-app action');
  assert.equal(toolName({name:'composio_search',args:{query:'secret'}}),'Find connected-app tools');
});

test('disabled Quick Ask reporter does not reshape callbacks or emit new IPC',async()=>{
  const events=[];const m=createChatPerformance({emit:(...p)=>events.push(p),enabled:false});
  const params={onChunk:()=>{}};
  assert.strictEqual(await m.measureStream(async given=>{assert.strictEqual(given,params);return 'ret';},params),'ret');
  assert.equal(await m.trackTool('Web search',async()=>1),1);
  m.observedTool('Google Search');m.publishMetrics();assert.deepEqual(events,[]);
});

test('main and preload deliver scoped metrics before terminal chat event',()=>{
  const fs=require('node:fs');
  const main=fs.readFileSync(require.resolve('../main.js'),'utf8');
  const preload=fs.readFileSync(require.resolve('../preload.js'),'utf8');
  assert.match(main,/if \(!controller\.signal\.aborted && !response\.aborted\) telemetry\.publishMetrics\(\);\s*if \(\(controller\.signal\.aborted \|\| response\.aborted\) && potentialWrite\)[\s\S]*?else \{\s*if\(voice&&!controller\.signal\.aborted&&!response\.aborted\)voice\.setSpeechAllowed\?\.\([^\n]*\);\s*send\('chat:done'/);
  assert.match(preload,/onToolActivity: \(cb\) => onChat\('chat:tool-activity', cb\)/);
  assert.match(preload,/onChatMetrics: \(cb\) => onChat\('chat:metrics', cb\)/);
  assert.match(preload,/const isTrackedChatRequestId = \(id\) => !!id && id === chatRequestId;/);
  assert.match(preload,/const onChat = \(channel, callback\) => on\(channel, packet => \{\s*if \(!packet \|\| !isTrackedChatRequestId\(packet\.requestId\)\) return;[\s\S]*?if \(channel === 'chat:done' \|\| channel === 'chat:error'\) chatRequestId = null;\s*callback\(packet\.value\);/);
});

test('skill receipt is emitted once per request only when report invoked; no tool time',()=>{
 const rows=[];const m=createChatPerformance({emit:(...e)=>rows.push(e)});
 m.appliedSkill('anthropic-pptx','PowerPoint');m.appliedSkill('anthropic-pptx','PowerPoint');
 assert.deepEqual(rows,[['chat:tool-activity',{id:'skill-anthropic-pptx',label:'Skill selected: PowerPoint',kind:'skill',phase:'finish',status:'done'}]]);
});
