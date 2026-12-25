'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {createOwnerSession}=require('../flow-owner-session');
const main=fs.readFileSync(require.resolve('../main.js'),'utf8');
test('actual main private chat/title/read-aloud IPC rejects missing or stale owner revision before model/audio work',()=>{
 let identity={issuer:'https://fixture.example',accountId:'A',installationId:'fixture-install'};
 const session=createOwnerSession({identity:()=>identity}),a=session.sync(),trusted={},handlers={},calls=[],prepared=new Map();
 const prepare=(lease,id)=>{prepared.set(id,{lease,request:{prompt:'Fixture '+lease.accountId}});return id;};
 const preparedChat={consume:(lease,id)=>{const p=prepared.get(id);if(!p||p.lease!==lease)throw Error('No matching prepared request.');prepared.delete(id);return {request:p.request,bindingDigest:'fixture-digest'};}};
 const source=main.slice(main.indexOf("  ipcMain.handle('chat:read-aloud'"),main.indexOf("  ipcMain.on('chat:stop'"));
 vm.runInNewContext(source,{ipcMain:{handle:(name,fn)=>handlers[name]=fn,on:(name,fn)=>handlers[name]=fn},
  fromMainWindow:e=>e===trusted,engineOwnerSession:session,
  preparedChat,startChat:(req,quick,voice,digest)=>{assert.equal(digest,'fixture-digest');calls.push(['chat',req.requestId]);},chatTitleGenerator:{request:text=>calls.push(['title',text])},
  readAloud:{start:(_channel,text)=>calls.push(['audio',text]),stop:()=>{}},sendWindowMessage:(channel,payload)=>calls.push([channel,payload.requestId])});
 for(const revision of [undefined,null,a.epoch+1]){
   handlers['chat:start'](trusted,{requestId:'bad-request',prompt:'private A text',ownerRevision:revision});
   assert.equal(handlers['chat:generate-title'](trusted,'private A text',revision),null);
   assert.equal(handlers['chat:read-aloud'](trusted,{id:'A',text:'private A text',ownerRevision:revision}),false);
 }
 assert.ok(calls.every(([kind])=>kind==='chat:rejected'));
 calls.length=0;
 handlers['chat:start']({}, {requestId:'wrong-frame',ownerRevision:a.epoch,preparedId:prepare(a,'wrong-frame')});
 handlers['chat:start'](trusted,{requestId:'valid-A',ownerRevision:a.epoch,preparedId:prepare(a,'valid-A')});
 assert.deepEqual(calls,[['chat','valid-A']]);
 const stale=prepare(a,'stale-A');identity={...identity,accountId:'B'};const b=session.sync();
 handlers['chat:start'](trusted,{requestId:'stale-A',ownerRevision:a.epoch,preparedId:stale});
 handlers['chat:start'](trusted,{requestId:'wrong-owner-token',ownerRevision:b.epoch,preparedId:stale});
 assert.equal(handlers['chat:generate-title'](trusted,'old title',a.epoch),null);
 assert.equal(handlers['chat:read-aloud'](trusted,{id:'A',text:'old answer',ownerRevision:a.epoch}),false);
 handlers['chat:start'](trusted,{requestId:'valid-B',ownerRevision:b.epoch,preparedId:prepare(b,'valid-B')});
 handlers['chat:generate-title'](trusted,'B title',b.epoch);handlers['chat:read-aloud'](trusted,{id:'B',text:'B response',ownerRevision:b.epoch});
 assert.deepEqual(calls,[['chat','valid-A'],['chat:rejected','stale-A'],['chat:rejected','wrong-owner-token'],['chat','valid-B'],['title','B title'],['audio','B response']]);
 identity={...identity,accountId:'A'};const a2=session.sync();
 handlers['chat:start'](trusted,{requestId:'stale-A-again',ownerRevision:a.epoch,preparedId:stale});
 handlers['chat:start'](trusted,{requestId:'old-epoch-token',ownerRevision:a2.epoch,preparedId:stale});
 assert.equal(calls.at(-1)[0],'chat:rejected');assert.notEqual(a2.epoch,a.epoch);
});

test('private clipboard IPC only forwards currently verified owner copy; no renderer permission fallback',async()=>{
 let identity={issuer:'https://fixture.example',accountId:'A',installationId:'fixture-install'};
 const session=createOwnerSession({identity:()=>identity}),a=session.sync(),handlers={},trusted={},calls=[];
 const source=main.slice(main.indexOf("  ipcMain.handle('clipboard:write'"),main.indexOf("  ipcMain.handle('links:open-external'"));
 vm.runInNewContext(source,{ipcMain:{handle:(name,fn)=>handlers[name]=fn},fromMainWindow:e=>e===trusted,engineOwnerSession:session,Buffer,
  flowEngine:{copyOwnedText:async(text,lease)=>{calls.push([text,lease.accountId]);return text!=='permission denied';}}});
 assert.equal(await handlers['clipboard:write'](trusted,'missing revision'),false);
 assert.equal(await handlers['clipboard:write']({},'foreign frame',a.epoch),false);
 identity={...identity,accountId:'B'};const b=session.sync();
 assert.equal(await handlers['clipboard:write'](trusted,'private old A text',a.epoch),false);
 assert.deepEqual(calls,[]);
 assert.equal(await handlers['clipboard:write'](trusted,'permission denied',b.epoch),false);
 assert.equal(await handlers['clipboard:write'](trusted,'current B text',b.epoch),true);
 assert.deepEqual(calls,[['permission denied','B'],['current B text','B']]);
 const renderer=fs.readFileSync(require.resolve('../renderer.js'),'utf8');
 const copy=renderer.slice(renderer.indexOf('async function copyChatText('),renderer.indexOf("$('aiMagic-chat-messages').addEventListener"));
 assert.doesNotMatch(copy,/navigator\.clipboard/);
});
test('verified identity refresh loss synchronously aborts old model, review and continuation; same-owner refresh retains run',async()=>{
 const calls=[],mark=name=>()=>calls.push(name),state={issuer:'https://fixture.example',accountId:'A',installationId:'fixture-install'};
 let identity=state;const session=createOwnerSession({identity:()=>identity}),a=session.sync();
 let generation=1;
 const env={engineOwnerSession:session,verifiedEngineIdentity:state,gatewayAuth:{baseUrl:state.issuer,installationId:state.installationId,accessToken:'old',refreshToken:'refresh',user:{accountId:'A'}},signingOut:false,refreshInFlight:null,
  sessionGuard:{current:()=>generation,isCurrent:n=>n===generation,bump:()=>{generation++;calls.push('bump');}},refreshFlowSession:async()=>env.response,
  abortAllRuns:mark('abort'),chatTitleGenerator:{cancel:mark('title')},toolContinuations:{clear:mark('continuations')},
  resetEngineOwner:()=>{identity=null;session.revoke();calls.push('owner');},autoConsentGeneration:0,flowApprovals:{cancelAll:mark('approval')},flowApps:{clear:mark('apps')},composioTools:{clear:mark('tools')},
  controlTool:{clear:mark('control')},controlController:{endSession:mark('end')},generatedFiles:{clear:mark('files')},artifactOpener:{clear:mark('opener')},files:{clearLongCheckpoints:mark('checkpoints')},
  saveGatewaySession:mark('save'),acceptEngineIdentity:mark('accept'),notifySessionChanged:mark('notify'),scheduleGatewayRefresh:mark('schedule'),revokeLocalSession:mark('revoke')};
 const reset=main.slice(main.indexOf('function invalidateEngineIdentityForRefresh('),main.indexOf('function resetEngineOwner('));
 const refresh=main.slice(main.indexOf('async function refreshGatewayAccessToken('),main.indexOf('function getGatewayAuth('));
 vm.runInNewContext(reset+refresh,env);
 env.response={gatewayUrl:state.issuer,installationId:state.installationId,accessToken:'new',refreshToken:'new-refresh',user:{accountId:'A'}};
 assert.equal(await env.refreshGatewayAccessToken(Object.freeze({...a})),null);assert.deepEqual(calls,[]);
 assert.equal(await env.refreshGatewayAccessToken(a),'new');assert.equal(await env.refreshGatewayAccessToken(),'new');assert.ok(session.isCurrent(a));assert.equal(generation,1);assert.ok(!calls.includes('abort'));
 calls.length=0;env.response={...env.response,user:{email:'same@example.invalid'}};
 assert.equal(await env.refreshGatewayAccessToken(),null);assert.equal(generation,2);assert.ok(!session.isCurrent(a));
 assert.deepEqual(calls.slice(0,6),['bump','abort','title','continuations','owner','approval']);
 assert.ok(calls.indexOf('apps')>calls.indexOf('owner'));assert.ok(calls.indexOf('save')>calls.indexOf('checkpoints'));assert.equal(env.refreshInFlight,null);
 const afterLoss=calls.slice();assert.equal(await env.refreshGatewayAccessToken(a),null);assert.deepEqual(calls,afterLoss);
 const start=main.slice(main.indexOf('async function startChat('),main.indexOf("app.on('second-instance'"));
 assert.match(start,/const runCurrent=.*engineOwnerSession\.isCurrent\(usageOwner\)/);
 assert.match(start,/if\(!runCurrent\(\)\|\|ctx.signal\?\.aborted\)return/);
 assert.match(start,/scopeCurrent:\(\)=>runCurrent\(\)/);
});
