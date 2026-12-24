'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('typed assistant SVG defaults to image, explicit source stays code, and persisted history preserves per-turn intent',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-svg-source-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-svg-source-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  const root=path.resolve(__dirname,'..'),win=new BrowserWindow({show:false,width:1000,height:780,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  const requests=[],downloads=[];
  for(const [ch,fn] of Object.entries({
   'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),'settings:get':()=>settings,
   'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,
   'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,enabled:false,available:true}),
   'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]}),
   'chat:download-asset':payload=>{downloads.push(payload);return{ok:true}},
  }))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  ipcMain.on('chat:start',(_e,req)=>requests.push(protectedGui.accept(_e,req)));
  ipcMain.on('chat:stop',()=>{});
  const run=code=>win.webContents.executeJavaScript(code);
  const wait=async code=>{const end=Date.now()+8000;while(!await run(code)){assert.ok(Date.now()<end,code);await delay(20);}};
  const send=(id,ch,value)=>protectedGui.send(id,ch,value);
  const ask=async(text,index)=>{
   await run(`document.getElementById('aiMagic-chat-input').value=${JSON.stringify(text)};chatSend()`);
   const end=Date.now()+5000;while(requests.length<=index){assert.ok(Date.now()<end);await delay(20);}
   return requests[index].requestId;
  };
  const fence=(type,source)=>'\x60\x60\x60'+type+'\n'+source+'\n\x60\x60\x60';
  const visual='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 160"><title>Java visual</title><defs><linearGradient id="local"><stop offset="0%" stop-color="primary"/><stop offset="100%" stop-color="storage"/></linearGradient></defs><rect x="15" y="15" width="310" height="130" rx="10" fill="url(#local)"/><text x="170" y="85" text-anchor="middle" fill="ink" font-size="19">Java hierarchy</text></svg>';
  const unsafe='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><script>window.__pwned=1</script><filter id="unsupported"/></svg>';
  const firstAnswer='Here is a visual explanation.\n\n'+fence('svg',visual)+'\n\n'+fence('svg',unsafe);
  const lastAI="document.querySelector('.aiMagic-chat-message.ai:last-child')";
  const ready="historyReady&&privateHistoryReadable&&acctSession?.authenticated&&document.getElementById('aiMagic-chat-input').checkVisibility()";
  const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:win});
  await win.loadFile(path.join(root,'index.html'));await wait(ready);
  assert.ok(await run('loadChatMarkdown().then(x=>!!x)'));
  const first=await ask('Explain Java using a diagram; do not show SVG code.',0),conversationId=await run('activeConversationId');
  send(first,'chat:chunk','Here is a visual explanation.\n\n'+fence('svg',visual).slice(0,150));
  await wait("!!chatStreamEl?.querySelector('[data-kind=flow-svg] .aiMagic-rich-pending')");
  assert.equal(await run("chatStreamEl.querySelectorAll('pre,.aiMagic-code-container').length"),0);
  assert.doesNotMatch(await run("chatStreamEl.textContent"),/<svg|linearGradient|viewBox/);
  send(first,'chat:done',firstAnswer);
  await wait("!chatStreaming&&!!document.querySelector('.flow-diagram-card .aiMagic-mermaid svg')&&!!document.querySelector('.aiMagic-vector-fallback')");
  assert.equal(await run("document.querySelectorAll('.aiMagic-code-container').length"),0);
  assert.doesNotMatch(await run("document.querySelector('.aiMagic-chat-message.ai').textContent"),/<svg|<script>|linearGradient/);
  await run("document.querySelector('.flow-diagram-card .flow-diagram-download').click()");
  await wait("document.querySelector('.flow-diagram-inline-status').textContent==='Diagram saved.'");
  const {parseAsset}=require('../chat-asset-download');
  assert.equal(downloads[0].name,'diagram.svg');assert.ok(parseAsset(downloads[0]));
  await run("document.querySelector('.aiMagic-vector-fallback summary').click()");
  await wait("!!document.querySelector('.aiMagic-vector-fallback .aiMagic-code-container')");
  assert.equal(await run("document.querySelector('.aiMagic-vector-fallback .aiMagic-download-btn').dataset.fileName"),'code.txt');
  assert.equal(await run("window.__pwned||0"),0);
  const second=await ask('Please give me the raw SVG source for this diagram.',1);
  send(second,'chat:chunk',fence('svg',visual).slice(0,100));await wait("!!chatStreamEl?.querySelector('pre code')");
  send(second,'chat:done',fence('svg',visual));
  await wait("!chatStreaming&&!!"+lastAI+"?.querySelector('.aiMagic-code-container')");
  assert.equal(await run(lastAI+".querySelector('.aiMagic-download-btn').dataset.fileName"),'code.txt');
  assert.equal(await run(lastAI+".querySelectorAll('.flow-diagram-card').length"),0);
  await run(lastAI+".querySelector('.aiMagic-download-btn').click()");await delay(50);
  assert.equal(downloads[1].name,'code.txt');assert.equal(downloads[1].content,visual);assert.ok(parseAsset(downloads[1]));
  const third=await ask('Explain this quoted request: show me SVG code',2);
  send(third,'chat:done',fence('svg',visual));await wait("!chatStreaming&&!!"+lastAI+"?.querySelector('.flow-diagram-card')");
  assert.equal(await run(lastAI+".querySelectorAll('.aiMagic-code-container').length"),0);
  const fourth=await ask('Please show me Mermaid source code.',3);
  send(fourth,'chat:done',fence('mermaid','flowchart TD\nA[Start] --> B[End]'));
  await wait("!chatStreaming&&!!"+lastAI+"?.querySelector('.aiMagic-code-container')");
  assert.equal(await run(lastAI+".querySelector('.aiMagic-download-btn').dataset.fileName"),'code.txt');
  const fifth=await ask('Draw a Java Mermaid diagram, no code.',4);
  send(fifth,'chat:done',fence('mermaid','flowchart TD\nA --> B\nclick A "https://example.invalid"'));
  await wait("!chatStreaming&&!!"+lastAI+"?.querySelector('.aiMagic-vector-fallback')");
  assert.equal(await run(lastAI+".querySelectorAll('.aiMagic-code-container').length"),0);
  win.reload();await wait(ready);await wait("activeConversationId==="+JSON.stringify(conversationId)+"&&document.querySelectorAll('.aiMagic-chat-message.ai').length===5");
  // Let the restored chat's scheduled initial scroll settle before the user scrolls to its first visual.
   await run("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
   await run("document.getElementById('aiMagic-chat-messages').scrollTop=0");
  await wait("!!document.querySelectorAll('.aiMagic-chat-message.ai')[0].querySelector('.flow-diagram-card')&&!!document.querySelectorAll('.aiMagic-chat-message.ai')[0].querySelector('.aiMagic-vector-fallback')");
  assert.equal(await run("document.querySelectorAll('.aiMagic-chat-message.ai')[0].querySelectorAll('.aiMagic-code-container').length"),0);
  assert.equal(await run("document.querySelectorAll('.aiMagic-chat-message.ai')[1].querySelector('.aiMagic-download-btn').dataset.fileName"),'code.txt');
  assert.equal(await run("document.querySelectorAll('.aiMagic-chat-message.ai')[2].querySelectorAll('.aiMagic-code-container').length"),0);
  assert.equal(await run("document.querySelectorAll('.aiMagic-chat-message.ai')[3].querySelector('.aiMagic-download-btn').dataset.fileName"),'code.txt');
  await run("document.getElementById('aiMagic-chat-messages').scrollTop=document.getElementById('aiMagic-chat-messages').scrollHeight");
  await wait("!!document.querySelectorAll('.aiMagic-chat-message.ai')[4].querySelector('.aiMagic-vector-fallback')");
  assert.equal(await run("document.querySelectorAll('.aiMagic-chat-message.ai')[4].querySelectorAll('.aiMagic-code-container').length"),0);
  const broken='Downloadable SVG:\n~~~svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" aria-label="raw < input">\nRecovery prose\n<rect width="40" height="40"/></svg>';
  const sixth=await ask('Draw another diagram and let me download it.',5);
  const mixed=fence('svg',visual)+'\n\n'+fence('xml',broken);
  send(sixth,'chat:chunk',mixed.slice(0,-3));await wait("chatStreamEl?.querySelectorAll('[data-kind=flow-svg] .aiMagic-rich-pending').length===2");
  assert.equal(await run("chatStreamEl.querySelectorAll('.aiMagic-code-container').length"),0);
  send(sixth,'chat:done',mixed);await wait("!chatStreaming&&!!"+lastAI+"?.querySelector('.flow-diagram-card')&&!!"+lastAI+"?.querySelector('.aiMagic-vector-fallback')");
  assert.equal(await run(lastAI+".querySelectorAll('.aiMagic-code-container').length"),0);
  await run(lastAI+".querySelector('.aiMagic-vector-fallback summary').click()");await wait("!!"+lastAI+"?.querySelector('.aiMagic-vector-fallback .aiMagic-download-btn')");
  await run(lastAI+".querySelector('.aiMagic-vector-fallback .aiMagic-download-btn').click()");await delay(50);
  assert.equal(downloads.at(-1).name,'code.txt');assert.equal(downloads.at(-1).content,broken);assert.ok(parseAsset(downloads.at(-1)));
  // Explicit one-shot repair is only available for the latest completed model reply.
  const before=requests.length;
  await run("document.querySelectorAll('.aiMagic-chat-message.ai')[0].querySelector('.flow-visual-regenerate').click()");assert.equal(requests.length,before,'stale source refused');
  await run("document.getElementById('aiMagic-chat-input').value='My unsent draft';"+lastAI+".querySelector('.flow-visual-regenerate').click()");assert.equal(requests.length,before,'draft preserved');assert.equal(await run("document.getElementById('aiMagic-chat-input').value"),'My unsent draft');
  await run("document.getElementById('aiMagic-chat-input').value='';"+lastAI+".querySelector('.flow-visual-regenerate').click()");
  const end=Date.now()+5000;while(requests.length<=before){assert.ok(Date.now()<end);await delay(20);}
  const repair=requests.at(-1);assert.deepEqual(repair.visualRepair,{kind:'flow-svg',source:broken,request:'Draw another diagram and let me download it.'});assert.equal(repair.history,undefined);assert.equal(repair.systemInstruction,undefined);assert.equal(repair.attachments,undefined);assert.equal(repair.imageData,undefined);
  send(repair.requestId,'chat:done',fence('svg',unsafe));await wait("!chatStreaming&&!!"+lastAI+"?.querySelector('.aiMagic-vector-fallback')");
  await run(lastAI+".querySelector('.flow-visual-regenerate').click()");await delay(80);assert.equal(requests.length,before+1,'second repair refused');
  assert.equal(await run('chatHistory.at(-2).visualRepair'),true);
  assert.equal(external,0);
  console.log('Real typed IPC, image-first streaming, explicit source, opt-in unsafe text, exact .svg/.txt downloads, and three-turn reload all passed.');
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
