'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createOwnerSession}=require('../flow-owner-session');
const {createRunRegistry}=require('../flow-run-registry');const {randomUUID}=require('node:crypto');
const main=fs.readFileSync(require.resolve('../main.js'),'utf8'), renderer=fs.readFileSync(require.resolve('../renderer.js'),'utf8');
const section=(source,from,to)=>{const a=source.indexOf(from),b=source.indexOf(to,a);assert.ok(a>=0&&b>a);return source.slice(a,b);};
const pending=section(main,"  ipcMain.handle('approval:pending'","  ipcMain.handle('gates:get'");
const chat=section(main,"  ipcMain.on('chat:start'","  ipcMain.on('window:hide'");
function control(id='review',step=2){return{id,kind:'control',operation:'desktop.click',chatId:'control:task-1',callId:'task-1:'+step,expiresAt:Date.now()+30000};}
function handlers({state={taskId:'task-1',step:2,state:'awaiting_approval'},items=[],signedIn=true,signingOut=false,voiceActive=false}={}){
 const map={},calls=[];const runs=new Map([['run-1',{controller:{abort:()=>calls.push(['abort','run-1'])},conversationId:'c1',owner:'a',generation:1,source:voiceActive?'voice':'chat',startedAt:1,potentialWrite:false}]]);
 const engineOwnerSession=createOwnerSession({identity:()=>signedIn?{issuer:'https://fixture.example',accountId:'fixture-owner',installationId:'fixture-install'}:null});
 const lease=engineOwnerSession.sync();let used=false;
 const protectedRuns=createRunRegistry({session:engineOwnerSession});const controller=new AbortController();controller.signal.addEventListener('abort',()=>calls.push(['abort','run-1']));
 const entry=lease&&protectedRuns.reserve({lease,chatId:randomUUID(),runId:randomUUID(),requestId:randomUUID(),userMessageId:randomUUID(),assistantMessageId:randomUUID(),controller,source:voiceActive?'voice':'chat'});
 const preparedChat={consume:(current,id)=>{if(current!==lease||id!=='fixture-prepared'||used)throw Error('Invalid prepared request.');used=true;return {request:{prompt:'ok'},bindingDigest:'fixture-digest'};}};
 const env={engineOwnerSession,protectedRuns,draftHandoffHost:{revoke:reason=>calls.push(['draft-revoke',reason])},ipcMain:{on:(k,fn)=>map[k]=fn,handle:(k,fn)=>map[k]=fn},fromMainWindow:e=>e?.sender==='main'&&e?.frame==='top',hasGatewayAuth:()=>signedIn,signingOut,liveVoiceService:{active:()=>voiceActive},controlController:{getState:()=>state},flowApprovals:{listPending:()=>items},preparedChat,startChat:(req,quick,voice,binding)=>calls.push(['start',JSON.parse(JSON.stringify(req)),binding]),sendWindowMessage:(channel,payload)=>calls.push([channel,payload.requestId]),files:{clearLongCheckpoints:()=>calls.push(['clear'])},activeRuns:runs,activeRunList:()=>[...runs.entries()].map(([requestId,r])=>({requestId,conversationId:r.conversationId,source:r.source,potentialWrite:r.potentialWrite,startedAt:r.startedAt})),abortRun:id=>{const e=runs.get(id);if(!e)return false;runs.delete(id);e.controller.abort();return true;},toolContinuations:new Map()};
 vm.runInNewContext(pending+chat,env);return{map,calls,runs,identity:entry?.identity,ownerRevision:engineOwnerSession.revision()};
}
const top={sender:'main',frame:'top'};
test('only main top frame can start or cancel a chat; malformed payload does nothing',()=>{
 const{map,calls,ownerRevision,identity}=handlers();for(const e of [{sender:'other',frame:'top'},{sender:'main',frame:'subframe'}]){map['chat:start'](e,{prompt:'x',ownerRevision});map['chat:stop'](e,identity);}
 for(const req of [null,[],42,'bad'])map['chat:start'](top,req);assert.deepEqual(calls,[]);
 for(const revision of [undefined,null,ownerRevision+1])map['chat:start'](top,{prompt:'private stale',ownerRevision:revision});assert.deepEqual(calls,[]);
 map['chat:start'](top,{requestId:'raw',prompt:'ignored',ownerRevision,preparedId:'fixture-prepared'});
 assert.deepEqual(calls,[['chat:rejected','raw']]);calls.length=0;
 map['chat:start'](top,{requestId:'valid',preparedId:'fixture-prepared',ownerRevision});map['chat:stop'](top);map['chat:stop'](top,{...identity,ownerRevision:ownerRevision+1});map['chat:stop'](top,identity);assert.deepEqual(calls,[['start',{prompt:'ok',requestId:'valid'},'fixture-digest'],['draft-revoke','stop'],['abort','run-1']]);
 map['chat:start'](top,{requestId:'replay',preparedId:'fixture-prepared',ownerRevision});assert.deepEqual(calls.at(-1),['chat:rejected','replay']);
 assert.equal(map['chat:active-runs']({sender:'main',frame:'subframe'}).ok,false);
});
test('chat:stop can stop a stuck shared voice workflow and never wipes global checkpoints',()=>{
 const{map,calls,identity}=handlers({voiceActive:true});map['chat:stop'](top,'run-1');assert.deepEqual(calls,[]);map['chat:stop'](top,identity);assert.deepEqual(calls,[['draft-revoke','stop'],['abort','run-1']]);
});
test('pending snapshot exposes the exact awaiting independent control step only',()=>{
 const exact=control(),items=[exact,control('old',1),{...control('voice'),chatId:'voice-call'},{...control('app'),kind:'composio',operation:'GMAIL_SEND_EMAIL'}, {...control('other'),callId:'task-2:2'}];
 const {map}=handlers({items});const res=map['approval:pending'](top);assert.deepEqual(res.items.map(i=>i.id),['review']);
 assert.equal(map['approval:pending']({sender:'main',frame:'subframe'}).ok,false);
 assert.deepEqual(JSON.parse(JSON.stringify(handlers({items,state:{state:'idle'}}).map['approval:pending'](top).items)),[]);
 assert.equal(handlers({items,signingOut:true}).map['approval:pending'](top).ok,false);
});
const restore=section(renderer,'async function restoreControlApproval()','// Shared control:');
async function restoreFixture({item=control(),state={ok:true,state:'awaiting_approval',taskId:'task-1',step:2},switched=false,resolved=false,unauth=false}={}){
 const calls=[];let resolve;const env={acctSession:{authenticated:!unauth,owner:'a'},historyOwner:'a',accountSessionRevision:0,voiceHistoryOwner:s=>s?.authenticated?s.owner:'',approvalCards:new Map(),resolvedApprovalIds:new Set(resolved?[item.id]:[]),isControlStepCard:i=>i.kind==='control'&&/^(desktop|browser)\./.test(i.operation),window:{api:{approvalPending:()=>new Promise(r=>resolve=r)},controlApi:{state:async()=>state}},controlUpdate:()=>calls.push('control'),handleApprovalEvent:i=>calls.push(i.id)};
 const run=vm.runInNewContext(restore+'\nrestoreControlApproval();',env);if(!unauth){if(switched){env.historyOwner='b';env.acctSession={authenticated:true,owner:'b'};env.accountSessionRevision++;}resolve({ok:true,items:[item]});}await run;return calls;
}
test('renderer only mounts current control snapshot and ignores account switches, completed and stale results',async()=>{
 assert.deepEqual(await restoreFixture(),['control','review']);
 for(const opts of [{switched:true},{resolved:true},{unauth:true},{state:{ok:true,state:'done',taskId:'task-1',step:2}},{item:control('old',1)},{item:{...control(),expiresAt:0}},{item:{...control(),kind:'composio'}}])assert.deepEqual(await restoreFixture(opts),[]);
});
