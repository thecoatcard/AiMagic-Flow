'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('actual Electron carousel previews the selected deck slide, navigates accessibly and keeps real opaque download/open/delete actions',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-presentation-ui-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const result=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,windowsHide:true,encoding:'utf8',timeout:45000});assert.equal(result.status,0,result.stdout+result.stderr);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-presentation-ui-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,reply)=>reply({cancel:true}));
  const win=new BrowserWindow({show:false,width:810,height:720,webPreferences:{preload:path.resolve(__dirname,'../preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  for(const [ch,fn] of Object.entries({'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]})}))ipcMain.handle(ch,fn);
  const store=require('../chat-artifacts').makeStore({owner:()=> 'fixture'});
  const card=await store.create(JSON.stringify({filename:'Java-components.pptx',title:'Java Components',theme:'teal',slides:[{title:'Java learning roadmap',body:'Understand the runtime and development tools.',bullets:['Core Java foundations','Memory and concurrency']},{title:'Java platform hierarchy',body:'Connect the development kit, runtime and component libraries.',visual:{kind:'hierarchy',root:'Java platform',groups:[{title:'JDK',items:['Compiler','Debugger']},{title:'JRE',items:['Runtime libraries','Java Virtual Machine']},{title:'Applications',items:['Source code','Bytecode']}]}}]}),'pptx');
  let previews=[],opened=[],downloads=[],deleted=[];
  ipcMain.handle('chat:preview-slide',(_e,id,index)=>{previews.push([id,index]);return store.preview(id,index)});
  ipcMain.handle('chat:open-file',(_e,id)=>{opened.push(id);return{ok:!!store.card(id)}});
  ipcMain.handle('chat:download-file',(_e,id)=>{downloads.push(id);return{ok:!!store.card(id)}});
  ipcMain.handle('chat:delete-file',(_e,id)=>{deleted.push(id);return store.remove(id)});
  await win.loadFile(path.resolve(__dirname,'../index.html'));
  const run=s=>win.webContents.executeJavaScript(s);const wait=async s=>{const deadline=Date.now()+7000;while(!await run(s)){assert.ok(Date.now()<deadline,s);await delay(15)}};
  await wait("document.getElementById('aiMagic-chat-input').checkVisibility()&&acctSession?.privateStorageRevision===1");
  await run("appendDownload(document.getElementById('aiMagic-chat-messages'),"+JSON.stringify(card)+");");
  await wait("document.querySelector('.slide-preview-image')?.complete&&document.querySelector('.slide-preview-image').naturalWidth>0");
  assert.deepEqual(previews,[[card.id,0]]);
  assert.equal(await run("document.querySelector('.slide-preview-count').textContent"),'Slide 1 of 2');
  assert.equal(await run("document.querySelector('.slide-preview-toolbar button').disabled"),true);
  await run("document.querySelectorAll('.slide-preview-toolbar button')[1].click()");
  await wait("document.querySelector('.slide-preview-image').alt.includes('Java platform hierarchy')");
  assert.deepEqual(previews,[[card.id,0],[card.id,1]]);
  assert.equal(await run("document.querySelectorAll('.slide-preview-toolbar button')[1].disabled"),true);
  const snapshot=process.env.FLOW_PPTX_UI_FIXTURE;
  if(snapshot){win.setContentSize(1080,800);await delay(80);await run("document.querySelector('.slide-preview').scrollIntoView({block:'center'})");await delay(200);const img=await win.webContents.capturePage();assert.ok(!img.isEmpty());fs.writeFileSync(snapshot,img.toPNG())}
  await run("document.querySelector('.slide-preview').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))");
  await wait("document.querySelector('.slide-preview-image').alt.includes('Java learning roadmap')");
  assert.deepEqual(previews,[[card.id,0],[card.id,1],[card.id,0]]);
  assert.equal(await run("[...document.querySelectorAll('.generated-file-actions button')].map(b=>b.textContent).join('|')"),'Open|Download PPTX|Delete file');
  await run("document.querySelectorAll('.generated-file-actions button')[1].click()");await wait("document.querySelector('.generated-file-details small').textContent==='Saved'");
  await run("document.querySelector('.generated-file-actions button').click()");await wait("document.querySelector('.generated-file-details small').textContent.includes('temporary copy')");
  assert.deepEqual(downloads,[card.id]);assert.deepEqual(opened,[card.id]);
  win.setContentSize(480,650);
  for(const theme of ['coatcard-dark','light','high-contrast']){
    await run("applyTheme("+JSON.stringify(theme)+")");await delay(40);
    assert.ok(await run("document.querySelector('.slide-preview').scrollWidth<=document.querySelector('.generated-file').clientWidth"));
    assert.ok(await run("document.querySelector('.slide-preview-frame').getBoundingClientRect().width>100"));
  }
  await run("window.confirmFlowAction=async()=>true; document.querySelectorAll('.generated-file-actions button')[2].click()");
  await wait("document.querySelector('.generated-file').textContent==='File deleted'");
  assert.deepEqual(deleted,[card.id]);assert.equal(store.preview(card.id,0),null);
  // The actual source-only two-slide conversion must be previewed using the
  // same generated card, not another overview or hand-built SVG.
  const artifacts=require('../chat-artifacts'),prompt='Create a downloadable TWO-slide PPT based on that PDF';
  const route=artifacts.routeFiles(prompt);
  const local=await artifacts.generateHistoryArtifact({format:route.formats[0],prompt,evidence:artifacts.historyArtifactEvidence([{role:'model',text:'## Attached fixture\nThree recorded labels\n- Alpha\n- Beta\n- Gamma'}]),synthesize:route.synthesize,store,stream:async()=>assert.fail('No model reconstruction for this short source')});
  assert.equal(local.card.slideCount,2);
  await run("appendDownload(document.getElementById('aiMagic-chat-messages'),"+JSON.stringify(local.card)+");");
  await wait("document.querySelector('.slide-preview-image')?.complete&&document.querySelector('.slide-preview-image').naturalWidth>0");
  assert.equal(await run("document.querySelector('.slide-preview-count').textContent"),'Slide 1 of 2');
  assert.ok(await run("document.querySelector('.slide-preview-image').alt.includes('Attached fixture')"));
  assert.ok(Buffer.from(store.preview(local.card.id,0).svgDataUrl.split(',')[1],'base64').toString().includes('Alpha'));
  await run("document.querySelectorAll('.slide-preview-toolbar button')[1].click()");
  await wait("document.querySelector('.slide-preview-count').textContent==='Slide 2 of 2'&&document.querySelector('.slide-preview-image')?.complete&&document.querySelector('.slide-preview-image').naturalWidth>0");
  const svg=Buffer.from(store.preview(local.card.id,1).svgDataUrl.split(',')[1],'base64').toString();
  assert.ok(svg.includes('Beta')&&svg.includes('Gamma'));assert.doesNotMatch(svg,/Category A|Category B/);
  assert.deepEqual(previews.slice(-2),[[local.card.id,0],[local.card.id,1]]);
  win.destroy();app.exit(0);
 }).catch(error=>{console.error(error);app.exit(1)});
}
