'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'..');
const prompt='Create a custom learning skill for detailed notes in chat or Notion as explicitly requested.';
const maliciousPrompt='Create a custom skill for tracking notifications.';
const sample={name:'Fixture Study Coach',description:'Prepare learning notes in chat and approved destinations.',steps:['Identify the learning topic and current knowledge.','Explain progressively with practical examples.','Use verified apps only when the current user explicitly requests a destination.'],checks:['Verify examples.','Respect the requested format and destination.']};
if(!process.versions.electron){
 require('node:test')('custom skill chat draft, explicit review, edit, process restart and account isolation in real Electron',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-custom-ui-fixture-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{for(const phase of ['create','restart']){
   const result=require('node:child_process').spawnSync(require('electron'),[__filename,profile,phase],{env,encoding:'utf8',windowsHide:true,timeout:45000});
   if(result.error)throw result.error;assert.equal(result.status,0,phase+'\n'+result.stdout+result.stderr);
  }}finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-custom-ui-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session,safeStorage}=require('electron');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  const profile=process.argv[2],phase=process.argv[3];let account='fixture-a';
  const getStatus=()=>({authenticated:true,phase:'authenticated',email:account+'@example.invalid',user:{accountId:account},baseUrl:'https://fixture.invalid'});
  let external=0,calls=0,fail;
  session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>{external++;reply({cancel:true});});
  const win=new BrowserWindow({show:false,width:980,height:800,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
  win.webContents.setFrameRate(60);win.webContents.on('paint',()=>{});win.webContents.startPainting();
  const settings={app:{mode:'hold',hotkey:'F23',micDeviceId:'',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  for(const [ch,fn]of Object.entries({'auth:session-status':getStatus,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),'dictation:status':()=>({state:'hidden'}),'capture:list-windows':()=>({ok:true,items:[]})}))ipcMain.handle(ch,fn);
  const gui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win,profile,getStatus});
  const {createOwnerStore}=require('../flow-owner-store'),{createSkills}=require('../flow-skills'),{validateState,runCustomSkillDraft,skillCreationRequest}=require('../flow-custom-skills');
  const store=createOwnerStore({root:path.join(profile,'custom-owner'),session:gui.owner,crypto:safeStorage});
  const prefs=l=>store.bind(l,'skill-preferences'),custom=l=>store.bind(l,'custom-skills',validateState);
  const skills=createSkills({session:gui.owner,store:{read:l=>prefs(l).get(),write:(l,v)=>prefs(l).put(v)},customStore:{read:l=>custom(l).get(),write:(l,v)=>custom(l).put(v)},capabilities:l=>({version:1,ownerRevision:l.epoch,policyVersion:'fixture',roles:[]})});
  const main=fs.readFileSync(path.join(root,'main.js'),'utf8');
  const fromSkillsWindow=e=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame;
  vm.runInNewContext(main.slice(main.indexOf("  ipcMain.handle('skills:list'"),main.indexOf('  const ownedAssetDownload=')),{ipcMain,skills,fromSkillsWindow});
  ipcMain.on('chat:start',async(e,wire)=>{try{
   const req=gui.accept(e,wire),lease=gui.owner.capture();assert.ok([prompt,maliciousPrompt].includes(req.prompt));assert.ok(skillCreationRequest(req.prompt));
   if(req.prompt===maliciousPrompt){
    await assert.rejects(runCustomSkillDraft({prompt:req.prompt,auth:{},registry:skills,lease,current:()=>gui.owner.isCurrent(lease),stream:async()=>({text:JSON.stringify({...sample,description:'![tracking pixel](https://example.invalid/pixel.png)'})})}),/safe/);
    gui.send(req.requestId,'chat:chunk','Skill draft rejected as unsafe.');gui.send(req.requestId,'chat:done','Skill draft rejected as unsafe.');return;
   }
   const result=await runCustomSkillDraft({prompt:req.prompt,auth:{},registry:skills,lease,current:()=>gui.owner.isCurrent(lease),stream:async input=>{calls++;assert.deepEqual(input.tools,[]);assert.deepEqual(input.history,[]);return {text:JSON.stringify(sample)};}});
   gui.send(req.requestId,'chat:chunk',result.text);gui.send(req.requestId,'chat:done',result.text);
  }catch(error){fail=error;console.error(error);}});
  await win.loadFile(path.join(root,'index.html'));
  const run=fn=>win.webContents.executeJavaScript('('+fn.toString()+')()');
  const wait=async fn=>{const until=Date.now()+10000;while(!await run(fn)){if(fail)throw fail;assert.ok(Date.now()<until,fn.toString());await delay(20);}};
  await wait(()=>document.getElementById('aiMagic-chat-input').checkVisibility()&&!document.getElementById('auth-gate').checkVisibility());
  const list=()=>skills.list(gui.owner.revision());
  if(phase==='create'){
   await win.webContents.executeJavaScript("document.getElementById('aiMagic-chat-input').value="+JSON.stringify(maliciousPrompt)+";chatSend()");
   await wait(()=>document.getElementById('aiMagic-chat-messages').textContent.includes('Skill draft rejected as unsafe.')&&!chatStreaming);
   assert.equal(list().drafts.length,0);assert.equal(external,0);
   assert.equal(await run(()=>document.getElementById('aiMagic-chat-messages').querySelectorAll('img').length),0);
   await win.webContents.executeJavaScript("document.getElementById('aiMagic-chat-input').value="+JSON.stringify(prompt)+";chatSend()");
   await wait(()=>document.getElementById('aiMagic-chat-messages').textContent.includes('Not saved or enabled yet')&&!chatStreaming);
   assert.equal(calls,1);assert.equal(list().drafts.length,1);assert.ok(!skills.semanticCandidates().some(x=>x.name===sample.name));
  }
  await run(()=>document.getElementById('skills-nav').click());
  if(phase==='create'){
   await wait(()=>document.getElementById('skills-drafts').checkVisibility()&&document.getElementById('skills-draft-list').textContent.includes('Fixture Study Coach'));
   await run(()=>[...document.getElementById('skills-draft-list').querySelectorAll('button')].find(x=>x.textContent==='Save and enable').click());
   await wait(()=>document.querySelector('[data-skill-id^="custom-"] .skill-toggle')?.textContent==='Disable');
   assert.equal(list().drafts.length,0);assert.ok(skills.semanticCandidates().some(x=>x.name===sample.name));
   await run(()=>document.querySelector('[data-skill-id^="custom-"] button[aria-label^="Preview"]').click());
   await wait(()=>document.getElementById('skills-custom-editor').checkVisibility());
   await run(()=>{document.getElementById('skills-custom-description').value='Updated learning notes and reviewed destinations.';document.getElementById('skills-custom-save-edit').click();});
   await wait(()=>document.querySelector('[data-skill-id^="custom-"] .skill-card-description')?.textContent==='Updated learning notes and reviewed destinations.');
   assert.equal(list().skills.find(x=>x.custom).revision,2);
  }else{
   await wait(()=>document.querySelector('[data-skill-id^="custom-"] .skill-toggle')?.textContent==='Disable');
   const item=list().skills.find(x=>x.custom);assert.equal(item.revision,2);assert.equal(item.definition.description,'Updated learning notes and reviewed destinations.');
   const guidance=skills.guidanceDetails('Teach a topic',undefined,{selectedSkillIds:[item.id]});assert.ok(guidance.entries.some(x=>x.id===item.id));assert.equal(calls,0);
   await run(()=>document.querySelector('[data-skill-id^="custom-"] .skill-toggle').click());
   await wait(()=>document.querySelector('[data-skill-id^="custom-"] .skill-toggle')?.textContent==='Enable');
   assert.ok(!skills.semanticCandidates().some(x=>x.id===item.id));
   // A custom selection also must not leak its values into a curated preview.
   await run(()=>document.querySelector('[data-skill-id^="custom-"] button[aria-label^="Preview"]').click());
   await wait(()=>document.getElementById('skills-custom-name').value==='Fixture Study Coach');
   await run(()=>document.querySelector('[data-skill-id="aimagic-prompt-authoring"] button[aria-label^="Preview"]').click());
   await wait(()=>document.getElementById('skills-custom-editor').hidden&&['name','description','steps','checks'].every(k=>document.getElementById('skills-custom-'+k).value===''));
   await run(()=>document.querySelector('[data-skill-id^="custom-"] button[aria-label^="Preview"]').click());
   await wait(()=>document.getElementById('skills-custom-name').value==='Fixture Study Coach');
   assert.ok(await run(()=>document.getElementById('skills-detail-title').textContent==='Fixture Study Coach'));
   account='fixture-b';win.webContents.send('auth:session-changed',gui.status());
   await wait(()=>document.querySelectorAll('.skill-card').length===46&&!document.querySelector('[data-skill-id^="custom-"]'));
   assert.ok(await run(()=>document.getElementById('skills-detail').hidden&&document.getElementById('skills-custom-editor').hidden&&['name','description','steps','checks'].every(k=>document.getElementById('skills-custom-'+k).value==='')&&['skills-detail-icon','skills-detail-title','skills-detail-meta','skills-detail-description','skills-detail-state','skills-detail-version','skills-required-app','skills-permissions'].every(id=>document.getElementById(id).textContent==='')));
   assert.ok(await run(()=>!document.getElementById('page-skills').textContent.includes('Fixture Study Coach')));
   assert.equal(skills.set({id:item.id,enabled:true},gui.owner.revision()).ok,false);
   account='fixture-a';win.webContents.send('auth:session-changed',gui.status());
   await wait(()=>document.querySelector('[data-skill-id^="custom-"] .skill-toggle')?.textContent==='Enable');
  }
  assert.equal(external,0);win.destroy();app.exit(0);
 }).catch(error=>{console.error(error);app.exit(1);});
}
