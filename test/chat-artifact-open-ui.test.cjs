'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('generated file Open uses opaque id, accurate status, keeps Download, and wraps controls in narrow Electron chat',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-open-ui-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const out=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(out.status,0,out.stdout+out.stderr);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-open-ui-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,reply)=>reply({cancel:true}));
  const win=new BrowserWindow({show:false,width:560,height:600,webPreferences:{preload:path.resolve(__dirname,'../preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  for(const [ch,fn] of Object.entries({'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]})}))ipcMain.handle(ch,fn);
  const id='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';let openCalls=[],downloadCalls=[],result={ok:false,error:'No default association'};
  ipcMain.handle('chat:open-file',(_e,value)=>{openCalls.push(value);return result;});
  ipcMain.handle('chat:download-file',(_e,value)=>{downloadCalls.push(value);return {ok:true};});
  await win.loadFile(path.resolve(__dirname,'../index.html'));
  const run=s=>win.webContents.executeJavaScript(s);const wait=async s=>{const deadline=Date.now()+5000;while(!await run(s)){assert.ok(Date.now()<deadline,s);await delay(15)}};
  await wait("document.getElementById('aiMagic-chat-input').checkVisibility()&&acctSession?.privateStorageRevision===1");
  await run("appendDownload(document.getElementById('aiMagic-chat-messages'),"+JSON.stringify({id,name:'fixture.pdf',format:'pdf',bytes:1024,expiresAt:Date.now()+60_000})+");");
  assert.equal(await run("[...document.querySelectorAll('.generated-file-actions button')].map(b=>b.textContent).join('|')"),'Open|Download|Delete file');
  await run("document.querySelector('.generated-file-actions button').click()");await wait("document.querySelector('.generated-file small').textContent==='No default association'");
  assert.deepEqual(openCalls,[id]);
  result={ok:true};await run("document.querySelector('.generated-file-actions button').click()");await wait("document.querySelector('.generated-file small').textContent.includes('temporary copy')");
  assert.deepEqual(openCalls,[id,id]);
  await run("document.querySelectorAll('.generated-file-actions button')[1].click()");await wait("document.querySelector('.generated-file small').textContent==='Saved'");assert.deepEqual(downloadCalls,[id]);
  assert.equal(await run("getComputedStyle(document.querySelector('.generated-file-actions')).flexWrap"),'wrap');
  assert.ok(await run("document.querySelector('.generated-file-actions').scrollWidth<=document.querySelector('.generated-file').clientWidth"));
  const snapshotDir=process.env.AIMAGIC_STITCH_SNAPSHOT_DIR;
  if(snapshotDir){
    const dir=fs.realpathSync.native(snapshotDir),tmp=fs.realpathSync.native(os.tmpdir());
    assert.ok(path.dirname(dir).toLowerCase()===tmp.toLowerCase()&&path.basename(dir).startsWith('flow-stitch-renderer-'),JSON.stringify({dir,tmp}));
    win.setContentSize(1920,1024);await delay(300);
    await run(String.raw`(() => {
      applyTheme('coatcard-dark');
      const host=document.getElementById('aiMagic-chat-messages');host.replaceChildren();
      const prompt='Create a Java and System Design learning roadmap as a PDF.';
      const answer='**Your roadmap is ready.**\n\n- Stage 1: Core Java and concurrency.\n- Stage 2: Spring Boot and data.\n- Stage 3: System design and distributed systems.';
      chatAppendBubble('user',prompt);
      chatAppendBubble('model',answer);
      const row=host.querySelector('.aiMagic-chat-message.ai .aiMagic-chat-message-content');
      const view=new AimagicActivity.ActivityView({mode:'tools'});
      view.tool({id:'skill-anthropic-pdf',kind:'skill',label:'Skill selected: PDF',phase:'finish',status:'done',durationMs:2400});
      view.tool({id:'search',label:'Search sources (fixture)',phase:'start'});
      view.tool({id:'search',label:'Search sources (fixture)',phase:'finish',status:'done',durationMs:1100});
      view.setMetrics({outputTokens:276,elapsedMs:5200,tokensPerSecond:53});view.finish('done');row.prepend(view.el);view.head.click();
      appendDownload(row,{id:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',name:'Java roadmap.pdf',format:'pdf',bytes:254000,expiresAt:Date.now()+60_000});
      chatAppendBubble('user','How much time should I spend on Java concurrency?');
      chatAppendBubble('model','Plan on 2–3 weeks for concurrency before moving into distributed caching and message queues.');
      activeConversationId='fixture-roadmap';conversations=[{id:activeConversationId,title:'Java and System Design roadmap (fixture)',updatedAt:new Date().toISOString(),messages:[]}];renderSidebarHistory();
      setRailCollapsed(false);
      host.scrollTop=0;
    })()`);
    const capture=async name=>{
      await delay(350);const painted=new Promise(resolve=>win.webContents.once('paint',(_e,_d,img)=>resolve(img)));win.webContents.invalidate();
      const img=await Promise.race([painted,delay(1000).then(()=>win.webContents.capturePage())]);assert.ok(!img.isEmpty());fs.writeFileSync(path.join(dir,name+'.png'),img.toPNG());
    };
    await capture('sidebar-open');
    await run("document.getElementById('chat-rail-toggle').click()");await delay(350);
    await capture('sidebar-closed');
  }
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
