'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const renderer=fs.readFileSync(require.resolve('../renderer.js'),'utf8');
const start=renderer.indexOf('async function chatStreamDone(fullText) {');
const end=renderer.indexOf('\nasync function chatStreamError(value)',start);
assert.ok(start>=0&&end>start);
const helpers=renderer.slice(renderer.indexOf('function captureTerminalActivity('),renderer.indexOf('function flushStreamRender()'));
const implementation=helpers+'\n'+renderer.slice(start,end);
async function complete({fullText='',files=[],sources=[],visible=true,stopped=false,buffer='',owner='same'}={}){
 const run={id:'fixture',assistantMessageId:'main-assistant-id',owner,entry:{run:{partialPreview:'preview'}},history:[]};
 const cards=[],paint=[],states=[],titles=[],saved=[],rendered=[];
 const sandbox={chatStreaming:true,pendingChat:run,historyOwner:'same',chatActivityView:null,acctSession:{privateStorageRevision:1},chatStreamEl:{closest:()=>({})},chatStreamBuffer:buffer,chatStreamSources:sources,chatStreamQuote:null,generatedFiles:files,chatStopRequested:stopped,
 pendingChatVisible:()=>visible,chatViewportPinned:()=>true,cancelPendingStreamPaint:()=>{},finishChatActivity:state=>({state}),endAllApprovalCards:()=>{},settlePendingRun:(_r,state)=>states.push(state),deletePendingRun:()=>{},pendingChats:new Map(),paintChatMarkdown:(_el,t)=>paint.push(t),appendChatQuote:()=>{},appendChatSources:(_el,s)=>rendered.push(...s),appendDownload:(_el,f)=>cards.push(f.id),appendAiCopyAction:()=>{},appendChatMessageActions:()=>{},refreshMainProjection:async r=>{saved.push(r);assert.equal(r.history.at(-1)?.id,'main-assistant-id');return true;},queueConversationTitle:c=>titles.push(c.id),conversations:[{id:'fixture'}],setStreamingState:()=>{},renderChatHistory:()=>{},scrollChatToBottom:()=>{}};
 await vm.runInNewContext(implementation+'\nchatStreamDone('+ (fullText===undefined?'undefined':JSON.stringify(fullText))+');',sandbox);
 return JSON.parse(JSON.stringify({states,history:run.history,cards,paint,titles,saved:saved.length,rendered}));
}
test('confirmed artifact-only completion keeps visible download cards and main-projected file IDs',async()=>{
 const out=await complete({files:[{id:'file-a'},{id:'file-b'}]});
 assert.deepEqual(out.states,['completed']);assert.deepEqual(out.cards,['file-a','file-b']);
 assert.deepEqual(out.history[0].fileIds,['file-a','file-b']);assert.match(out.history[0].text,/Downloadable file is ready/);
 assert.deepEqual(out.titles,['fixture']);assert.equal(out.saved,1);assert.equal(out.history[0].id,'main-assistant-id');
});
test('artifact-only completion while a different chat is mounted refreshes the original main projection without mounting cards',async()=>{
 const out=await complete({files:[{id:'file-a'}],visible:false});
 assert.deepEqual(out.states,['completed']);assert.deepEqual(out.cards,[]);assert.deepEqual(out.history[0].fileIds,['file-a']);
});
test('confirmed source-only completion is not labeled interrupted',async()=>{
 const out=await complete({sources:[{url:'https://example.invalid'}]});
 assert.deepEqual(out.states,['completed']);assert.match(out.history[0].text,/Retrieved sources/);assert.equal(out.rendered.length,1);
});
test('null or stopped completion never claims confirmed artifact or source success',async()=>{
 for(const args of [{fullText:null,files:[{id:'unconfirmed'}]},{fullText:'',files:[{id:'unconfirmed'}],stopped:true},{fullText:'',buffer:'',files:[],sources:[]}]){
  const out=await complete(args);assert.notEqual(out.states[0],'completed');assert.deepEqual(out.cards,[]);assert.equal(out.history[0].fileIds,undefined);assert.deepEqual(out.titles,[]);
 }
});
test('plain text completed and cross-account stale callbacks still behave normally',async()=>{
 assert.equal((await complete({fullText:'Answer'})).history[0].text,'Answer');
 const stale=await complete({files:[{id:'other'}],owner:'previous-account'});assert.deepEqual(stale.states,[]);assert.deepEqual(stale.history,[]);
});
