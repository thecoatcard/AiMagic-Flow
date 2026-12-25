'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const renderer=fs.readFileSync(require.resolve('../renderer.js'),'utf8');
const source=renderer.slice(renderer.indexOf('function restoreConfirmedTerminalActivity('),renderer.indexOf('function flushStreamRender()'));
function fixture(over={}){
 const parent={},answer={isConnected:true,parentElement:parent},calls=[];
 const view={open:false,userChangedOpen:true,head:{},el:{isConnected:true,parentElement:parent,remove(){calls.push('remove');},replaceWith(){calls.push('replace');}}};
 const run={id:'chat-a',owner:'owner-a',assistantMessageId:'assistant-a',entry:{id:'user-a',run:{id:'run-a',state:'completed'}},history:[{id:'assistant-a',role:'model',activity:{v:2,elapsedMs:1000}}]};
 const captured={view,answer,revision:1,chatId:run.id,runId:run.entry.run.id,userMessageId:run.entry.id,assistantMessageId:run.assistantMessageId};
 const restored={el:{},head:{disabled:false,focus(){calls.push('focus');}},setOpen(x,u){calls.push(['open',x,u]);}};
 const env={pendingChat:run,pendingChats:new Map([[run.id,run]]),pendingChatVisible:()=>true,historyCurrent:(owner,revision)=>owner==='owner-a'&&revision===1,chatStreamEl:answer,document:{activeElement:view.head},AimagicActivity:{ActivityView:{restore:(activity,mode)=>{calls.push([activity,mode]);return activity?restored:null;}}},...over};
 vm.runInNewContext(source,env);
 return {run,captured,env,calls,view,answer,invoke:(confirmed=true)=>env.restoreConfirmedTerminalActivity(run,captured,confirmed)};
}
test('exact completed activity uses only authoritative receipt and preserves deliberate disclosure/focus',()=>{
 const f=fixture();assert.equal(f.invoke(),true);
 assert.deepEqual(f.calls,[[f.run.history[0].activity,'tools'],['open',false,true],'replace','focus']);
 const absent=fixture();delete absent.run.history[0].activity;assert.equal(absent.invoke(),true);assert.deepEqual(absent.calls,[[undefined,'tools'],'remove']);
});
test('stale owner/revision, chat, run, assistant, visibility, DOM/generation and missing proof cannot repaint',()=>{
 for(const mutate of [
  f=>f.captured.revision=2,f=>f.run.owner='other-owner',f=>f.env.pendingChat={},f=>f.env.pendingChats.clear(),
  f=>f.env.pendingChatVisible=()=>false,f=>f.captured.chatId='other-chat',f=>f.captured.runId='old-run',
  f=>f.captured.userMessageId='old-user',f=>f.captured.assistantMessageId='old-assistant',f=>f.run.entry.run.state='running',
  f=>f.env.chatStreamEl={},f=>f.view.el.isConnected=false,f=>f.answer.isConnected=false,f=>f.view.el.parentElement={},
  f=>f.run.history=[]
 ]){const f=fixture();mutate(f);assert.equal(f.invoke(),false);assert.deepEqual(f.calls,[]);}
 const noProof=fixture();assert.equal(noProof.invoke(false),false);assert.deepEqual(noProof.calls,[]);
});
