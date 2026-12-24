'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('Chat and Live approval reviews display bounded multiline data, safe text and reachable decisions across sizes and palettes',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-approval-layout-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const out=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,windowsHide:true,encoding:'utf8',timeout:90000});if(out.error)throw out.error;assert.equal(out.status,0,out.stdout+out.stderr);console.log(out.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-approval-layout-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  let external=0;
  session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>{external++;reply({cancel:true});});
  const root=path.resolve(__dirname,'..'),w=new BrowserWindow({show:false,width:1440,height:900,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const callId='voice-approval-fixture',calls=[],requests=[];
  const state=s=>w.webContents.send('voice:event',{type:'state',state:s,chatId:callId,muted:false,busy:false});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  for(const [channel,fn] of Object.entries({
   'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),
   'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),
   'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),
   'approval:auto-status':()=>({ok:true,enabled:false,available:true}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]}),
   'voice:start':()=>{state('listening');return{ok:true,chatId:callId}},'voice:end':()=>{state('idle');return{ok:true}},
   'approval:resolve':payload=>{calls.push(payload);return{ok:true}},
  }))ipcMain.handle(channel,(_e,...args)=>fn(...args));
  ipcMain.on('chat:start',(_e,req)=>requests.push(protectedGui.accept(_e,req)));
  ipcMain.on('chat:stop',()=>{});
  const run=code=>w.webContents.executeJavaScript(code);
  const wait=async code=>{const end=Date.now()+6000;while(!await run(code)){assert.ok(Date.now()<end,code);await delay(20);}};
  const tag='<img src=x onerror="window.__malicious=1">';
  const multiline='Line one\nLine two\n{"to":"fixture@example.invalid","body":"Plain text"}';
  const payload={type:'request',kind:'composio',callId:'tool-fixture',chatId:'chat-fixture',title:'Review a fixture action '+('LongTitle'.repeat(20)),app:'example_app_'+('x'.repeat(80)),account:'fixture-'+('a'.repeat(100))+'@example.invalid',operation:'GMAIL_SEND_EMAIL_'+('OPERATION'.repeat(35)),details:{risk:'write',reviewReason:tag,fields:[{label:'Body',value:multiline},{label:'HTML literal',value:tag},{label:'Long unbroken '+('label'.repeat(20)),value:'x'.repeat(450)},...Array.from({length:9},(_v,i)=>({label:'Field '+i,value:'Fixture value '+i+' '+('word '.repeat(35))}))]}};
  const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:w});
  await w.loadFile(path.join(root,'index.html'));await wait("acctSession?.authenticated===true&&document.getElementById('aiMagic-live-voice-btn').checkVisibility()");
  const themes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  const check=async(mode,selector)=>{
   await wait("!!document.querySelector("+JSON.stringify(selector)+")");
   const details=await run(`(()=>{const c=document.querySelector(${JSON.stringify(selector)});return {title:c.querySelector('strong').textContent,operation:c.querySelectorAll('.aiMagic-approval-meta dd')[2].textContent,values:[...c.querySelectorAll('.aiMagic-approval-data dd')].map(x=>x.textContent),markup:c.querySelectorAll('img,script').length,malicious:window.__malicious||0,notice:c.querySelector('.aiMagic-approval-preview-note')?.textContent}})()`);
   assert.ok(details.title.endsWith('…'));assert.ok(details.operation.endsWith('…'));assert.equal(details.values[0],multiline);assert.equal(details.values[1],tag);assert.ok(details.values[2].endsWith('…'));assert.equal(details.markup,0);assert.equal(details.malicious,0);assert.match(details.notice,/shortened/);
   for(const [label,width,height] of [['wide',1440,900],['narrow',720,500]]) {
    w.setContentSize(width,height);await delay(260);
    for(const theme of themes){
     await run('applyTheme('+JSON.stringify(theme)+')');await delay(90);
     const m=await run(`(()=>{const c=document.querySelector(${JSON.stringify(selector)}),body=c.querySelector('.aiMagic-approval-body'),actions=c.querySelector('.aiMagic-approval-actions'),scroll=document.getElementById('aiMagic-chat-messages'),voice=document.getElementById('voice-bar');scroll.scrollTop=scroll.scrollHeight;const host=c.parentElement;if(host.id==='voice-approvals')host.scrollTop=host.scrollHeight;const rect=e=>{const r=e.getBoundingClientRect();return{top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width,height:r.height}};body.scrollTop=body.scrollHeight;const last=body.querySelector('.aiMagic-approval-preview-note');const point=e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))};return{body:rect(body),last:rect(last),bodyScroll:body.scrollHeight-body.clientHeight,bodyHorizontal:body.scrollWidth-body.clientWidth,card:rect(c),actions:rect(actions),scroll:rect(scroll),voice:rect(voice),buttons:[...actions.querySelectorAll('button')].map(b=>({visible:b.checkVisibility(),hit:point(b),rect:rect(b)})),viewport:innerHeight}})()`);
     assert.ok(m.bodyScroll>0,mode+' '+label+' '+theme+' details not scrollable');
     assert.ok(m.bodyHorizontal<=2,JSON.stringify({mode,label,theme,m}));
     assert.ok(m.last.bottom<=m.body.bottom+2,JSON.stringify({mode,label,theme,m}));
     assert.ok(m.actions.bottom<=m.viewport&&m.actions.top>=0,JSON.stringify({mode,label,theme,m}));
     assert.ok(m.buttons.every(b=>b.visible&&b.hit&&b.rect.left>=m.card.left&&b.rect.right<=m.card.right+1),JSON.stringify({mode,label,theme,m}));
     if(mode==='chat')assert.ok(m.actions.bottom<=m.scroll.bottom+1,JSON.stringify({mode,label,theme,m}));
     else assert.ok(m.voice.height>0&&m.voice.top>=0&&m.voice.bottom<=m.viewport,JSON.stringify({mode,label,theme,m}));
    }
   }
  };
  await run("document.getElementById('aiMagic-chat-input').value='Review fixture action';chatSend()");
  const deadline=Date.now()+5000;while(!requests.length){assert.ok(Date.now()<deadline);await delay(15);}
  const req=requests[0].requestId;
  w.webContents.send('approval:event',{...payload,id:'chat-card',requestId:req});
  await check('chat','[data-approval-id="chat-card"]');
  await run("document.querySelector('[data-approval-id=chat-card] .aiMagic-approval-actions button:last-child').click()");
  await delay(30);assert.deepEqual(calls[0],{id:'chat-card',decision:'declined',trust:false});
  w.webContents.send('approval:event',{type:'resolved',id:'chat-card',decision:'declined',requestId:req});
  await wait("!document.querySelector('[data-approval-id=chat-card]')");
  // Switching chats must not implicitly stop an active request. Supply the
  // original request's actual terminal event before testing Live Voice.
  protectedGui.send(req,'chat:done','Review declined.');
  await wait("!chatStreaming");
  await run("startNewChat()");
  await run("document.getElementById('aiMagic-live-voice-btn').click()");await wait("liveVoiceChatId==='voice-approval-fixture'");
  w.webContents.send('voice:approval',{...payload,id:'voice-card',chatId:callId});
  await check('voice','[data-approval-id="voice-card"]');
  await run("document.querySelector('[data-approval-id=voice-card] .aiMagic-approval-actions button:first-child').click()");
  await delay(30);assert.deepEqual(calls[1],{id:'voice-card',decision:'approved',trust:false});
  w.webContents.send('voice:approval',{type:'resolved',id:'voice-card',decision:'approved',chatId:callId});
  await wait("document.querySelector('[data-approval-id=voice-card]').classList.contains('is-settled')");
  w.webContents.send('voice:approval',{type:'completed',kind:'composio',callId:'tool-fixture',chatId:callId,status:'done'});
  await wait("!document.querySelector('[data-approval-id=voice-card]')");
  assert.equal(external,0);
  console.log('36 real layout checks: chat/live, wide/narrow, nine palettes; exact multiline/HTML text, clipping indicators and actual decision IPC.');
  w.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
