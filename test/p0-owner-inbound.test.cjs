'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {createOwnerSession}=require('../flow-owner-session');
const main=fs.readFileSync(require.resolve('../main.js'),'utf8');
test('actual main private chat/title/read-aloud IPC rejects missing or stale owner revision before model/audio work',()=>{
 let identity={issuer:'https://fixture.example',accountId:'A',installationId:'fixture-install'};
 const session=createOwnerSession({identity:()=>identity}),a=session.sync(),trusted={},handlers={},calls=[];
 const source=main.slice(main.indexOf("  ipcMain.handle('chat:read-aloud'"),main.indexOf("  ipcMain.on('chat:stop'"));
 vm.runInNewContext(source,{ipcMain:{handle:(name,fn)=>handlers[name]=fn,on:(name,fn)=>handlers[name]=fn},
  fromMainWindow:e=>e===trusted,engineOwnerSession:session,
  startChat:req=>calls.push(['chat',req.requestId]),chatTitleGenerator:{request:text=>calls.push(['title',text])},
  readAloud:{start:(_channel,text)=>calls.push(['audio',text]),stop:()=>{}},sendWindowMessage:(channel,payload)=>calls.push([channel,payload.requestId])});
 for(const revision of [undefined,null,a.epoch+1]){
   handlers['chat:start'](trusted,{requestId:'bad-request',prompt:'private A text',ownerRevision:revision});
   assert.equal(handlers['chat:generate-title'](trusted,'private A text',revision),null);
   assert.equal(handlers['chat:read-aloud'](trusted,{id:'A',text:'private A text',ownerRevision:revision}),false);
 }
 assert.ok(calls.every(([kind])=>kind==='chat:error'));
 calls.length=0;
 handlers['chat:start']({}, {requestId:'wrong-frame',ownerRevision:a.epoch});
 handlers['chat:start'](trusted,{requestId:'valid-A',ownerRevision:a.epoch});
 assert.deepEqual(calls,[['chat','valid-A']]);
 identity={...identity,accountId:'B'};const b=session.sync();
 handlers['chat:start'](trusted,{requestId:'stale-A',ownerRevision:a.epoch});
 assert.equal(handlers['chat:generate-title'](trusted,'old title',a.epoch),null);
 assert.equal(handlers['chat:read-aloud'](trusted,{id:'A',text:'old answer',ownerRevision:a.epoch}),false);
 handlers['chat:start'](trusted,{requestId:'valid-B',ownerRevision:b.epoch});
 handlers['chat:generate-title'](trusted,'B title',b.epoch);handlers['chat:read-aloud'](trusted,{id:'B',text:'B response',ownerRevision:b.epoch});
 assert.deepEqual(calls,[['chat','valid-A'],['chat:error','stale-A'],['chat','valid-B'],['title','B title'],['audio','B response']]);
 identity={...identity,accountId:'A'};const a2=session.sync();
 handlers['chat:start'](trusted,{requestId:'stale-A-again',ownerRevision:a.epoch});
 assert.equal(calls.at(-1)[0],'chat:error');assert.notEqual(a2.epoch,a.epoch);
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
