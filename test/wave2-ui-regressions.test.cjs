'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('Wave 2 UI regressions: stop button contrast, auto-approval sync, legacy voice notice, voice task preview, draft preservation',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-wave2-ui-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-wave2-ui-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  const root=path.resolve(__dirname,'..'),win=new BrowserWindow({show:false,width:1100,height:800,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  let appsEnabled=true,voiceEnds=0,voiceStarts=0,autoStatusCalls=0,gateDelay=0;
  const requests=[];
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  const auth={authenticated:true,phase:'authenticated',email:'wave2@example.invalid',user:{accountId:'fixture-wave2'},privateStorageRevision:1,baseUrl:'https://fixture.invalid',baseUrl:'https://fixture.invalid'};
  for(const [ch,fn] of Object.entries({
   'auth:session-status':()=>auth,'settings:get':()=>settings,
   'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),
   'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
   'gates:get':()=>({ok:true,gates:{apps:appsEnabled,liveVoice:true}}),
   'gates:set':async(name,on)=>{if(gateDelay)await delay(gateDelay);if(name==='apps')appsEnabled=on;return {ok:true,gates:{apps:appsEnabled,liveVoice:true}};},
   'approval:auto-status':()=>{autoStatusCalls++;return {ok:true,enabled:false,available:appsEnabled,configured:false,unavailableReason:appsEnabled?undefined:'apps_disabled'};},
   'approval:pending':()=>({ok:true,items:[]}),
   'dictation:status':()=>({state:'hidden'}),
   'tasks:list':()=>({ok:true,items:[]}),
   'tasks:preview':(p)=>p.instruction.toLowerCase().includes('unsupported')?{ok:false,error:'Not supported yet'}:{ok:true,preview:{id:'preview-fixture',digest:'a'.repeat(64),policyVersion:1,expiresAt:new Date(Date.now()+300000).toISOString(),title:'Job check',instruction:p.instruction,timezone:p.timezone,schedule:{kind:'daily',time:'20:00'},scope:{kind:'cloud_read',app:'gmail',operation:'check_job_application_emails',query:'newer_than:1d {subject:application subject:interview subject:assessment subject:recruiter}',limit:25},nextRunAt:'2026-12-25T14:30:00.000Z'}},
   'voice:start':(requested,history,ownerRevision)=>{assert.equal(requested,undefined,'legacy unowned chat must not be sent to voice');assert.equal(history,undefined,'legacy context must not escape to voice');assert.equal(ownerRevision,protectedGui.owner.revision());voiceStarts++;const id=requested||require('node:crypto').randomUUID();win.webContents.send('voice:event',{type:'state',state:'listening',chatId:'v-'+voiceStarts,conversationId:id,muted:false,busy:false});return {ok:true,chatId:'v-'+voiceStarts,conversationId:id};},
   'voice:end':()=>{voiceEnds++;win.webContents.send('voice:event',{type:'state',state:'idle',chatId:'v-'+voiceStarts,muted:false,busy:false});return {ok:true};},
  }))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win,getStatus:()=>auth});
  ipcMain.on('chat:start',(_e,req)=>requests.push(req));ipcMain.on('chat:stop',()=>{});
  const run=code=>win.webContents.executeJavaScript(code);
  const wait=async code=>{const end=Date.now()+6000;while(!await run(code)){assert.ok(Date.now()<end,code);await delay(20);}};
  await win.loadFile(path.join(root,'index.html'));
  await wait("historyReady&&privateHistoryReadable&&acctSession?.authenticated&&document.getElementById('aiMagic-chat-input').checkVisibility()");

  // 1. Bug N: Stop button contrast across themes (including focus-visible styling rule presence).
  const palettes=['dark','light','coatcard-dark','coatcard-light','high-contrast'];
  for(const theme of palettes){
   await run(`applyTheme(${JSON.stringify(theme)})`);await delay(80);
   const m=await run(`(()=>{const b=document.getElementById('aiMagic-chat-stop-btn');const was=b.hidden;b.hidden=false;const cs=getComputedStyle(b);const cv=document.createElement('canvas');cv.width=cv.height=1;const ctx=cv.getContext('2d');const lum=c=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=c;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0)};const bg=lum(cs.backgroundColor),fg=lum(cs.color);const ratio=(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05);b.hidden=was;return {bg:cs.backgroundColor,fg:cs.color,ratio};})()`);
   assert.ok(m.ratio>=4.0,theme+' stop button contrast too low: '+JSON.stringify(m));
  }
  const cssHasStopRules=await run("Array.from(document.styleSheets).some(s=>{try{return Array.from(s.cssRules).some(r=>r.selectorText&&r.selectorText.includes('aimagic-stop-btn:hover'))&&Array.from(s.cssRules).some(r=>r.selectorText&&r.selectorText.includes('aimagic-stop-btn:focus-visible'))}catch{return false}})");
  assert.equal(cssHasStopRules,true,'expected explicit .aimagic-stop-btn:hover and :focus-visible rules');

  // 2. Bug N: auto-approval status waits for apps-chat-toggle to settle (>200ms) instead of fixed timeout.
  gateDelay=350;
  const beforeCalls=autoStatusCalls;
  await run("document.querySelector('[data-settings-page=\"apps\"]')?.click()");await delay(50);
  await run("document.getElementById('apps-chat-toggle').click()");
  await delay(100);
  const midStatus=await run("document.getElementById('auto-approval-status').textContent");
  await wait("document.getElementById('apps-chat-toggle').disabled===false");
  await wait("document.getElementById('auto-approval-status').textContent.includes('Turn on')");
  assert.ok(autoStatusCalls>beforeCalls,'expected auto-approval sync after apps-chat-toggle settled');
  gateDelay=0;

  // 3. Bug G: legacy/unowned chat shows explicit honest notice when starting Live Voice.
  await run("navigateToPage('chat')");
  await run("conversations.unshift({id:'legacy-123',title:'Old unowned',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[{role:'user',text:'Old secret context'}]});openConversation('legacy-123');");
  await run("document.getElementById('aiMagic-live-voice-btn').click()");
  await wait("liveVoiceState==='listening'");
  const notice=await run("document.getElementById('aiMagic-chat-mic-status').textContent");
  assert.match(notice,/legacy or unowned.*cannot be shared/i);

  // 4. Bug G+K: voice-task-preview keeps Live Voice alive; manual navigation ends it.
  await run("window.FlowTasks.openDraft('Check my job application emails every day at 8 PM',{source:'voice-task-preview',ownerRevision:acctSession.privateStorageRevision})");
  await wait("pageIsActive('tasks')&&document.getElementById('tasks-preview').checkVisibility()");
  assert.equal(voiceEnds,0,'voice-task-preview must not end Live Voice');
  assert.equal(await run("liveVoiceState"),'listening');
  await run("navigateToPage('account')");
  await wait("liveVoiceState==='idle'");
  assert.equal(voiceEnds,1,'manual nav away from chat must end Live Voice');

  // 5. Bug K: rejected tasks preview preserves composer draft; accepted preview clears it.
  // Leave the deliberately unowned legacy voice fixture and start a normal current-owner chat.
  await run("startNewChat()");
  await run("(()=>{const i=document.getElementById('aiMagic-chat-input');i.value='Check unsupported action every day at 8 PM';i.dispatchEvent(new Event('input'));chatSend();})()");
  await wait("pageIsActive('tasks')&&document.getElementById('tasks-status').textContent.includes('Not supported yet')");
  assert.equal(await run("document.getElementById('aiMagic-chat-input').value"),'Check unsupported action every day at 8 PM');
  await run("navigateToPage('chat')");
  await run("(()=>{const i=document.getElementById('aiMagic-chat-input');i.value='Check my job application emails every day at 8 PM';i.dispatchEvent(new Event('input'));chatSend();})()");
  await wait("pageIsActive('tasks')&&document.getElementById('tasks-preview').checkVisibility()");
  await wait("document.getElementById('aiMagic-chat-input').value===''");

  assert.equal(requests.length,0,'schedule previews must not start ordinary chat generation');
  assert.equal(external,0);
  console.log('Wave 2 UI regressions passed (stop button contrast, auto-approval sync, legacy voice notice, voice task preview, draft preservation).');
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
