'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('tall chat widgets and diagrams retain their final content and scroll padding',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-tall-visual-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-tall-visual-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  const root=path.resolve(__dirname,'..'),win=new BrowserWindow({show:false,width:1100,height:800,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  const requests=[],downloads=[];
  for(const [ch,fn] of Object.entries({
   'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),'settings:get':()=>settings,
   'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,
   'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,enabled:false,available:true}),
   'chat:generate-title':()=>({ok:true,title:'Roadmap'}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]}),'chat:download-asset':payload=>{downloads.push(payload);return{ok:true}},
  }))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  ipcMain.on('chat:start',(_e,req)=>requests.push(protectedGui.accept(_e,req)));ipcMain.on('chat:stop',()=>{});
  const run=code=>win.webContents.executeJavaScript(code);
  const wait=async fn=>{const end=Date.now()+10000;while(!await fn()){assert.ok(Date.now()<end,'wait for fixture');await delay(25);}};
  const fence=(type,source)=>'\x60\x60\x60'+type+'\n'+source+'\n\x60\x60\x60';
  const ask=async(text,response)=>{
   const index=requests.length;await run(`document.getElementById('aiMagic-chat-input').value=${JSON.stringify(text)};chatSend()`);
   await wait(()=>requests.length>index);protectedGui.send(requests[index].requestId,'chat:done',response);await wait(()=>run('!chatStreaming'));
  };
  const last="document.querySelector('.aiMagic-chat-message.ai:last-child')";
  const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:win});
  await win.loadFile(path.join(root,'index.html'));await wait(()=>run("historyReady&&privateHistoryReadable&&acctSession?.authenticated&&document.getElementById('aiMagic-chat-input').checkVisibility()"));
  assert.ok(await run('loadChatMarkdown().then(x=>!!x)'));
  const widget='<section>'+Array.from({length:6},(_,i)=>`<article style="min-height:220px;margin-bottom:12px;padding:16px;border:1px solid var(--line)"><h2>Month ${i+1}</h2><p>Study and practice milestone</p></article>`).join('')+'<button id="short" type="button" onclick="document.querySelector(\'section\').innerHTML=\'<p>Short content</p>\'">Collapse roadmap</button></section>';
  await ask('Roadmap widget',fence('widget',widget));
  await wait(()=>run(last+"?.querySelector('iframe')?.getBoundingClientRect().height>=899"));
  const frame=win.webContents.mainFrame.frames.find(f=>f.url.includes('widget-frame.html'));assert.ok(frame);
  const frameRun=code=>frame.executeJavaScript(code);
  // Genuine scrolling contract: Chromium cannot wheel-scroll overflow:hidden.
  let m=await frameRun(`(()=>{const el=document.querySelector('article:last-of-type');return {height:innerHeight,bottom:el.getBoundingClientRect().bottom,scrollHeight:document.scrollingElement.scrollHeight,overflow:getComputedStyle(document.documentElement).overflowY}})()`);
  console.log('Tall widget initial sizing',JSON.stringify(m));
  assert.ok(m.bottom>m.height);assert.ok(m.scrollHeight>m.height);assert.ok(['auto','scroll'].includes(m.overflow),'Last roadmap card is inaccessible when scrolling is hidden');
  const checkChatBottom=async()=>{
   const m=await run(`(()=>{const scroll=document.getElementById('aiMagic-chat-messages');scroll.scrollTop=scroll.scrollHeight;const a=${last},content=a.querySelector('.aiMagic-chat-message-content'),composer=document.querySelector('.aimagic-composer-inner'),s=scroll.getBoundingClientRect(),c=content.getBoundingClientRect(),p=composer.getBoundingClientRect();return {bottom:s.bottom-a.getBoundingClientRect().bottom,contentLeft:c.left,contentRight:c.right,composerLeft:p.left,composerRight:p.right,clip:scroll.scrollWidth>scroll.clientWidth}})()`);
   assert.ok(m.bottom>=18,JSON.stringify(m));assert.ok(!m.clip,JSON.stringify(m));assert.ok(m.contentLeft>=m.composerLeft-2&&m.contentRight<=m.composerRight+2,JSON.stringify(m));
  };
  for(const theme of ['dark','light']){
   for(const size of [[1100,800],[640,540]]){
    win.setContentSize(...size);await run(`applyTheme('${theme}')`);await delay(200);
    await checkChatBottom();await frameRun('window.scrollTo(0,document.scrollingElement.scrollHeight)');await delay(50);
    const p=await frameRun(`(()=>{const el=document.querySelector('article:last-of-type');return {bottom:el.getBoundingClientRect().bottom,top:el.getBoundingClientRect().top,view:innerHeight,scrollY,h:document.scrollingElement.scrollHeight,buttonBottom:document.getElementById('short').getBoundingClientRect().bottom}})()`);
    assert.ok(p.scrollY>0&&p.top>=0&&p.bottom<p.view&&p.buttonBottom<=p.view-4,JSON.stringify({theme,size,p}));
   }
  }
  await frameRun("document.getElementById('short').click()");await wait(()=>run(last+".querySelector('iframe').getBoundingClientRect().height<180"));
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 1800"><title>Six month plan</title>'+Array.from({length:6},(_,i)=>`<rect x="20" y="${20+i*290}" width="320" height="250" rx="14" fill="primary" stroke="primary-border"/><text x="40" y="${80+i*290}" font-size="24" fill="ink">Month ${i+1}</text>`).join('')+'</svg>';
  await ask('Tall SVG diagram',fence('xml',svg));await wait(()=>run(last+"?.querySelector('.flow-diagram-card svg')!==null"));
  for(const size of [[1100,800],[640,540]]){
    win.setContentSize(...size);await delay(220);await checkChatBottom();
    const p=await run(`(()=>{const svg=${last}.querySelector('.flow-diagram-card svg');const panel=svg.closest('.aiMagic-mermaid');const r=svg.getBoundingClientRect(),b=panel.getBoundingClientRect();return {w:r.width,h:r.height,top:r.top-b.top,bottom:b.bottom-r.bottom,left:r.left-b.left,right:b.right-r.right,labels:[...svg.querySelectorAll('text')].map(t=>t.textContent)}})()`);
    assert.ok(p.h>0&&p.w>0&&p.top>=13&&p.bottom>=13&&p.left>=13&&p.right>=13&&p.labels.at(-1)==='Month 6',JSON.stringify(p));
  }
  await run(last+".querySelector('.flow-diagram-expand').click()");await wait(()=>run("!!document.querySelector('.flow-diagram-viewport svg')"));
  const expanded=await run(`(()=>{const v=document.querySelector('.flow-diagram-viewport');v.scrollTop=v.scrollHeight;const svg=v.querySelector('svg'),last=svg.querySelector('rect:last-of-type'),r=last.getBoundingClientRect(),b=v.getBoundingClientRect();return {max:v.scrollHeight-v.clientHeight,scroll:v.scrollTop,bottom:b.bottom-r.bottom,visible:r.bottom<=b.bottom}})()`);
  assert.ok(expanded.scroll>0&&expanded.visible&&expanded.bottom>=12,JSON.stringify(expanded));
  await run("document.querySelector('.flow-diagram-dialog .flow-diagram-download').click()");await wait(()=>downloads.length===1);assert.ok(require('../chat-asset-download').parseAsset(downloads[0]));assert.match(downloads[0].content,/Month 6/);
  await run("document.querySelector('.flow-diagram-close').click()");
  await ask('Tall Mermaid diagram',fence('mermaid','flowchart TD\n'+Array.from({length:6},(_,i)=>`A${i+1}[Month ${i+1}]`).join(' --> ')));try{await wait(()=>run(last+"?.querySelector('.flow-diagram-card svg')!==null"));}catch(e){console.error('Tall Mermaid DOM:',await run(last+'?.outerHTML'));throw e;}await checkChatBottom();assert.match(await run(last+".querySelector('.flow-diagram-card svg').textContent"),/Month 6/);
  assert.equal(external,0);console.log('Tall widget scroll and shrink, final SVG/Mermaid card, actual chat-column margins, expanded scroll and native SVG download all passed.');win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
