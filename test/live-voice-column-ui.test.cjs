
'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('Live Voice shares the persisted chat and composer column across palettes and resize',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-live-column-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});
   if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-live-column-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.setPermissionCheckHandler(()=>false);
  let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>{external++;reply({cancel:true});});
  const root=path.resolve(__dirname,'..'),w=new BrowserWindow({show:false,width:1440,height:900,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const account={authenticated:true,phase:'authenticated',email:'preview@example.invalid',user:{accountId:'fixture-preview'},privateStorageRevision:1,baseUrl:'https://fixture.invalid',baseUrl:'https://gateway.example.invalid'};
  let callId='',serial=0;
  const send=e=>protectedGui.sendVoice(e);
  const state=(s)=>send({type:'state',state:s,chatId:callId,muted:false,busy:false});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  const handlers={
   'auth:session-status':()=>account,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
   'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
   'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,enabled:false,available:true}),
   'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]}),'chat:generate-title':()=> 'Release Checklist','voice:start':(requested,_history,revision)=>{callId='fixture-voice-'+(++serial);const result=protectedGui.voiceStart(callId,requested,revision);state('listening');return result;},
   'voice:end':()=>{state('idle');return{ok:true}},'voice:mute':()=>({ok:true}),
  };
  for(const [ch,fn] of Object.entries(handlers))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const run=code=>w.webContents.executeJavaScript(code);
  const wait=async code=>{const until=Date.now()+8000;while(!await run(code)){assert.ok(Date.now()<until,code);await delay(25)}};
  const caption=(role,id,text,final=false)=>send({type:'transcript',chatId:callId,role,id,text,final});
  const commit=(role,id,text)=>send({type:'transcript-committed',chatId:callId,role,id,text,final:true});
  const start=async()=>{const next='fixture-voice-'+(serial+1);await run("document.getElementById('aiMagic-live-voice-btn').click()");await wait("voiceBinding?.chatId==="+JSON.stringify(next));};
  const stop=async()=>{await run("document.getElementById('voice-end').click()");await wait("liveVoiceState==='idle'");};
  const shot=async name=>{
    const folder=process.env.AIMAGIC_LIVE_COLUMN_SNAPSHOT_DIR;if(!folder)return;
    const dir=fs.realpathSync(folder),tmp=fs.realpathSync(os.tmpdir());assert.ok(dir.startsWith(tmp+path.sep)&&path.basename(dir).startsWith('flow-live-column-snapshots-'));
    await delay(260);const painted=new Promise(resolve=>w.webContents.once('paint',(_e,_d,img)=>resolve(img)));w.webContents.invalidate();
    const img=await Promise.race([painted,delay(1000).then(()=>w.webContents.capturePage())]);assert.ok(!img.isEmpty());fs.writeFileSync(path.join(dir,name+'.png'),img.toPNG());
  };
  const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:w,getStatus:()=>account});
  await w.loadFile(path.join(root,'index.html'));await wait("acctSession?.authenticated===true&&historyReady&&privateHistoryReadable&&document.getElementById('aiMagic-live-voice-btn').checkVisibility()");
  await start();
  const oldUser='Can you summarize the release checklist?';
  const oldAi='Of course. Verify the installer, review permissions and inspect the results before releasing.';
  caption('input','1',oldUser,true);commit('input','1',oldUser);caption('output','2',oldAi,true);commit('output','2',oldAi);
  await wait("conversations.find(c=>c.voiceOwner)?.messages.length===2");
  const voiceId=await run('voiceBinding.conversationId');
  await stop();await run('openConversation('+JSON.stringify(voiceId)+')');
  await wait("document.querySelectorAll('#aiMagic-chat-messages > .aiMagic-chat-message').length===2");
  await start();assert.equal(await run('voiceBinding.conversationId'),voiceId);
  caption('input','1','What should I check next?');caption('output','2','Check the app at compact and wide window sizes.');
  send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'t1',phase:'start',label:'Read release notes'});
  state('speaking');
  await wait("document.querySelectorAll('.flow-live-conversation .flow-voice-caption').length===2&&document.querySelector('.flow-voice-activity')");
  const measure=()=>run(`(()=>{
    const m=document.getElementById('aiMagic-chat-messages'),host=m.querySelector('.flow-live-conversation'),priorA=m.querySelector(':scope > .aiMagic-chat-message.ai'),priorU=m.querySelector(':scope > .aiMagic-chat-message.user'),liveA=host.querySelector('.aiMagic-chat-message.ai'),liveU=host.querySelector('.aiMagic-chat-message.user'),composer=document.querySelector('.aimagic-composer-inner'),voiceBar=document.getElementById('voice-bar');
    const bounds=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}};
    return {priorA:bounds(priorA),priorU:bounds(priorU),liveA:bounds(liveA),liveU:bounds(liveU),priorABubble:bounds(priorA.querySelector('.aiMagic-chat-message-content')),liveABubble:bounds(liveA.querySelector('.aiMagic-chat-message-content')),priorUBubble:bounds(priorU.querySelector('.aiMagic-chat-message-content')),liveUBubble:bounds(liveU.querySelector('.aiMagic-chat-message-content')),host:bounds(host),activity:bounds(host.querySelector('.flow-voice-activity')),composer:bounds(composer),voiceBar:bounds(voiceBar),controls:[...voiceBar.querySelectorAll('button')].filter(e=>e.checkVisibility()).map(e=>e.textContent),horizontal:m.scrollWidth-m.clientWidth};
  })()`);
  const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  let maxDisplacement=0;const exceptions=[];
  for(const [label,width,height] of [['wide',1440,900],['compact',720,500],['fullscreen'],['resized-wide',1280,770]]){
    const fullscreen=label==='fullscreen';
    w.setFullScreen(fullscreen);
    await delay(240);
    assert.equal(w.isFullScreen(),fullscreen);
    if(!fullscreen)w.setContentSize(width,height);
    await delay(160);
    for(const theme of palettes){
      await run('applyTheme('+JSON.stringify(theme)+')');await delay(240);
      const m=await measure();const parity=Math.max(...['left','right','width'].flatMap(k=>[Math.abs(m.priorA[k]-m.liveA[k]),Math.abs(m.priorU[k]-m.liveU[k]),Math.abs(m.priorA[k]-m.host[k]),Math.abs(m.priorABubble[k]-m.liveABubble[k])]),Math.abs(m.priorUBubble.right-m.liveUBubble.right),Math.abs(m.host.left-m.activity.left),Math.abs(m.host.right-m.activity.right));
      maxDisplacement=Math.max(maxDisplacement,parity);
      const composer=Math.max(Math.abs(m.host.left-m.composer.left),Math.abs(m.host.right-m.composer.right),Math.abs(m.voiceBar.left-m.composer.left),Math.abs(m.voiceBar.right-m.composer.right));
      if(parity>1||composer>5||m.horizontal>2)exceptions.push({label,theme,parity,composer,horizontal:m.horizontal,m});
      assert.deepEqual(m.controls,['Mute','End']);
      if(theme==='coatcard-dark'&&label!=='resized-wide')await shot(label+'-active');
    }
  }
  console.log('Maximum persisted/live column displacement:',maxDisplacement,'px; exceptions:',JSON.stringify(exceptions.map(({label,theme,parity,composer,horizontal})=>({label,theme,parity,composer,horizontal}))));
  if(process.env.AIMAGIC_LIVE_COLUMN_BASELINE!=='1')assert.deepEqual(exceptions,[]);
  // With the rail closed, the page and composer share a centered 70% width.
  w.setContentSize(1440,900);await delay(300);
  await run("setRailCollapsed(false)");await delay(300);
  const open=await measure();
  assert.equal(await run("document.getElementById('flow-chat-title').textContent"),'Release Checklist');
  await run("document.getElementById('chat-rail-toggle').click()");await delay(350);
  const closed=await measure();
  const page=await run("(()=>{const r=document.querySelector('.aimagic-chat-page').getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,transition:getComputedStyle(document.querySelector('.aimagic-composer-inner')).transitionDuration}})()");
  assert.ok(Math.abs(closed.composer.width/page.width-.7)<.015,JSON.stringify({closed,page}));
  assert.ok(Math.abs((closed.composer.left-page.left)-(page.right-closed.composer.right))<3);
  assert.ok(closed.composer.width>open.composer.width);
  assert.ok(Math.abs(closed.host.width-closed.composer.width)<7,JSON.stringify(closed));
  assert.ok(parseFloat(page.transition)>0);
  assert.equal(await run("document.getElementById('chat-rail-toggle').getAttribute('aria-expanded')"),'false');
  assert.equal(await run("document.getElementById('aimagic-rail-toggle').getAttribute('aria-expanded')"),'false');
  const header=await run("(()=>{const r=document.querySelector('.flow-chat-heading-inner').getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}})()");
  assert.ok(Math.abs(header.left-closed.composer.left)<3&&Math.abs(header.right-closed.composer.right)<3);
  const debug=w.webContents.debugger;debug.attach('1.3');
  await debug.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.ok(parseFloat(await run("getComputedStyle(document.querySelector('.aimagic-composer-inner')).transitionDuration"))<.01);
  debug.detach();
  await shot('sidebar-closed-active');
  await run("document.getElementById('chat-rail-toggle').click()");await delay(350);
  // Replacing interim text with final text must not shift either column.
  caption('input','1','What should I check next, specifically?',true);commit('input','1','What should I check next, specifically?');
  caption('output','2','Check the app at compact and wide window sizes. Then test each theme.',true);commit('output','2','Check the app at compact and wide window sizes. Then test each theme.');
  await wait("conversations.find(c=>c.voiceOwner)?.messages.length===4");
  const final=await measure();if(process.env.AIMAGIC_LIVE_COLUMN_BASELINE!=='1')assert.ok(Math.abs(final.liveA.left-final.priorA.left)<=1);
  await stop();await run('openConversation('+JSON.stringify(voiceId)+')');await wait("document.querySelectorAll('#aiMagic-chat-messages > .aiMagic-chat-message').length===4");
  const persisted=await run(`(()=>[...document.querySelectorAll('#aiMagic-chat-messages > .aiMagic-chat-message')].map(e=>{const r=e.getBoundingClientRect();return[r.left,r.right]}))()`);
  assert.ok(persisted.every(r=>Math.abs(r[0]-persisted[0][0])<=1&&Math.abs(r[1]-persisted[0][1])<=1));
  assert.equal(external,0);w.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
