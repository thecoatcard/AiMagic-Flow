
'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('Curated Skills marketplace in actual Electron: discover, preview, install/enable/disable, persistence, isolation, themes and focus',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-skills-ui-'));const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-skills-ui-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.setPermissionCheckHandler(()=>false);
  let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>{external++;reply({cancel:true});});
  const root=path.resolve(__dirname,'..');
  // Standalone UI candidate uses the exact narrow contract. Once integrated,
  // automatically use the real production preload's skills bridge.
  let preload=path.join(root,'preload.js');
  if(!/\bskills\s*:/.test(fs.readFileSync(preload,'utf8'))){
    const source=fs.readFileSync(preload,'utf8').replace("contextBridge.exposeInMainWorld('api', {",`contextBridge.exposeInMainWorld('api', {
       skills:{list:r=>ipcRenderer.invoke('skills:list',r),set:(p,r)=>ipcRenderer.invoke('skills:set',p,r)},`);
    preload=path.join(process.argv[2],'mock-skills-preload.js');fs.writeFileSync(preload,source);
  }
  const w=new BrowserWindow({show:false,width:1440,height:900,useContentSize:true,webPreferences:{preload,sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const user=email=>({authenticated:true,phase:'authenticated',email,user:{accountId:'fixture-'+email.split('@')[0]},privateStorageRevision:1,baseUrl:'https://fixture.invalid',installationId:'test-device'});
  let auth=user('first@example.invalid'),changed=[],fail=false,defer=null;
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  const seed=[
    {id:'notion-notes',name:'Notion Notes',description:'Find, organize and publish clear notes in the right Notion page.',toolkit:'notion',category:'Notes',permissions:['Connected Notion search/read','Reviewed Notion page and block changes'],version:'1.0.0',installed:true,enabled:true,defaultInstalled:true},
    {id:'gmail-workflow',name:'Gmail Workflow',description:'Find relevant emails and prepare replies grounded in the right thread.',toolkit:'gmail',category:'Communication',permissions:['Connected Gmail search/read','Reviewed draft and send actions'],version:'1.0.0',installed:false,enabled:false,defaultInstalled:false},
    {id:'sheets-workflow',name:'Google Sheets Workflow',description:'Locate the correct spreadsheet and range before analyzing or updating rows.',toolkit:'googlesheets',category:'Productivity',permissions:['Connected Google Sheets search/read','Reviewed spreadsheet changes'],version:'1.0.0',installed:false,enabled:false,defaultInstalled:false}
  ];
  const records=new Map();const record=()=>{if(!records.has(auth.email))records.set(auth.email,structuredClone(seed));return records.get(auth.email);};
  const result=()=>({ok:true,skills:structuredClone(record())});
  const storeMap=new Map();
  const realSkills=fs.existsSync(path.join(root,'flow-skills.js'))?require('./support/skill-fixture.cjs').createSkills({
    getAccount:()=>auth.email,isSignedIn:()=>auth.authenticated===true,
    store:{read:key=>storeMap.get(key),write:(key,value)=>storeMap.set(key,value)}
  }):null;
  // Exercise installation for an explicit saved opt-out; a new account defaults to reviewed guidance.
  if(realSkills){for(const id of ['gmail-workflow','sheets-workflow'])assert.equal(realSkills.set({id,installed:false}).ok,true);}
  const handlers={
   'auth:session-status':()=>auth,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
   'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
   'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,enabled:false,available:true}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]}),'voice:end':()=>({ok:true}),
   'skills:list':async revision=>{assert.equal(revision,auth.privateStorageRevision);const data=await (realSkills?realSkills.list():result());if(defer)await defer;if(fail)return {ok:false,error:'Skills temporarily unavailable.'};return data;},
   'skills:set':(p,revision)=>{assert.equal(revision,auth.privateStorageRevision);changed.push(structuredClone(p));if(realSkills)return realSkills.set(p);const item=record().find(x=>x.id===p.id);assert.ok(item);if('installed'in p)item.installed=p.installed;if('enabled'in p)item.enabled=p.enabled;return result();}
  };
  for(const [ch,fn] of Object.entries(handlers))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const run=fn=>w.webContents.executeJavaScript('('+fn.toString()+')()');
  const wait=async fn=>{const until=Date.now()+8000;while(!await run(fn)){assert.ok(Date.now()<until,'Timed out '+fn);await delay(20)}};
  const shot=async name=>{
   const folder=process.env.AIMAGIC_SKILLS_SNAPSHOT_DIR;if(!folder)return;const dir=fs.realpathSync(folder),tmp=fs.realpathSync(os.tmpdir());assert.ok(dir.startsWith(tmp+path.sep)&&path.basename(dir).startsWith('flow-skills-snapshots-'));
   await delay(260);const pending=new Promise(resolve=>w.webContents.once('paint',(_e,_d,img)=>resolve(img)));w.webContents.invalidate();const img=await Promise.race([pending,delay(1200).then(()=>w.webContents.capturePage())]);assert.ok(!img.isEmpty());fs.writeFileSync(path.join(dir,name+'.png'),img.toPNG());
  };
  await w.loadFile(path.join(root,'index.html'));await wait(()=>document.getElementById('aiMagic-chat-input').checkVisibility()&&!document.getElementById('auth-gate').checkVisibility());
  await run(()=>document.getElementById('skills-nav').click());
  await wait(()=>document.querySelectorAll('.skill-card').length===46&&document.getElementById('skills-nav').getAttribute('aria-current')==='page');
  assert.ok(await run(()=>document.querySelector('[data-skill-id="aimagic-prompt-authoring"]')?.textContent.includes('Prompt Authoring')));
  assert.ok(await run(()=>document.querySelector('[data-skill-id="aimagic-code-review"]')?.textContent.includes('Code Review')));
  await w.webContents.executeJavaScript("applyTheme('coatcard-dark')");await delay(240);await shot('marketplace-wide');
  assert.ok(await run(()=>document.querySelector('[data-skill-id="notion-notes"]').textContent.includes('Installed · Enabled')));
  assert.equal(changed.length,0);
  await run(()=>document.querySelector('[data-skill-id="aimagic-visual-presentation"] .skill-card-footer button').click());
  await wait(()=>document.getElementById('skills-detail').checkVisibility());
  assert.equal(await run(()=>document.getElementById('skills-required-app').textContent),'None');
  assert.equal(await run(()=>document.getElementById('skills-manage-apps').hidden),true);
  await run(()=>document.getElementById('skills-detail-close').click());
  await run(()=>{const s=document.getElementById('skills-search');s.value='Gmail';s.dispatchEvent(new Event('input'))});
  await wait(()=>document.querySelectorAll('.skill-card').length===1);
  await run(()=>document.querySelector('.skill-card button').click());
  await wait(()=>document.getElementById('skills-detail').checkVisibility());
  assert.ok(await run(()=>document.activeElement===document.getElementById('skills-detail-title')&&document.getElementById('skills-detail').textContent.includes('Connected Gmail search/read')));
  assert.equal(changed.length,0);
  await shot('preview-wide');
  await run(()=>document.getElementById('skills-action').click());
  await wait(()=>document.getElementById('skills-action').textContent==='Enable');
  assert.deepEqual(changed,[{id:'gmail-workflow',installed:true,enabled:false}]);
  await run(()=>document.getElementById('skills-action').click());
  await wait(()=>document.getElementById('skills-action').textContent==='Disable');
  assert.deepEqual(changed.at(-1),{id:'gmail-workflow',enabled:true});
  await run(()=>document.getElementById('skills-action').click());
  await wait(()=>document.getElementById('skills-action').textContent==='Enable');
  assert.deepEqual(changed.at(-1),{id:'gmail-workflow',enabled:false});
  await run(()=>document.getElementById('skills-detail-close').click());
  assert.ok(await run(()=>document.activeElement===document.querySelector('.skill-card button')));
  await run(()=>{const s=document.getElementById('skills-search');s.value='missing fixture';s.dispatchEvent(new Event('input'))});
  assert.ok(await run(()=>document.getElementById('skills-list').textContent.includes('No matching skills')));
  await run(()=>{const s=document.getElementById('skills-search');s.value='';s.dispatchEvent(new Event('input'));document.getElementById('skills-installed').click()});
  await wait(()=>document.querySelectorAll('.skill-card').length===45);
  await w.loadFile(path.join(root,'index.html'));await wait(()=>document.getElementById('aiMagic-chat-input').checkVisibility()&&!document.getElementById('auth-gate').checkVisibility());
  await run(()=>document.getElementById('skills-nav').click());await wait(()=>document.querySelectorAll('.skill-card').length===46);
  assert.ok(await run(()=>document.querySelector('[data-skill-id="gmail-workflow"]').textContent.includes('Installed · Disabled')));
  await run(()=>document.querySelector('[data-skill-id="gmail-workflow"] button').click());
  const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  for(const [width,height] of [[720,500],[1440,900]]){
    w.setContentSize(width,height);await delay(120);
    for(const theme of palettes){
      await w.webContents.executeJavaScript('applyTheme('+JSON.stringify(theme)+')');await delay(230);
      const m=await run(()=>{
        const p=document.getElementById('page-skills'),main=document.getElementById('settings-main'),card=p.querySelector('.skill-card'),body=card.querySelector('.skill-card-description'),button=document.getElementById('skills-action'),cs=getComputedStyle;
        const can=document.createElement('canvas');can.width=can.height=1;const ctx=can.getContext('2d',{willReadFrequently:true});
        const lum=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0)};
        const ratio=(x,y)=>{const v=[lum(x),lum(y)].sort((a,b)=>a-b);return(v[1]+.05)/(v[0]+.05)};
        return {overflow:Math.max(p.scrollWidth-p.clientWidth,main.scrollWidth-main.clientWidth),body:ratio(cs(body).color,cs(card).backgroundColor),action:ratio(cs(button).color,cs(button).backgroundColor),minButton:Math.min(...[...p.querySelectorAll('button')].filter(e=>e.checkVisibility()).map(e=>e.getBoundingClientRect().height))};
      });
      assert.ok(m.overflow<=2&&m.body>=4.5&&m.action>=4.5&&m.minButton>=32,theme+' '+width+' '+JSON.stringify(m));
      if(theme==='coatcard-dark'||theme==='coatcard-light')await shot(width+'-'+theme+'-detail');
    }
  }
  const debug=w.webContents.debugger;debug.attach('1.3');await debug.sendCommand('DOM.enable');await debug.sendCommand('CSS.enable');const {root:doc}=await debug.sendCommand('DOM.getDocument');
  const {nodeId}=await debug.sendCommand('DOM.querySelector',{nodeId:doc.nodeId,selector:'#skills-action'});await debug.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['focus-visible']});
  assert.equal(await run(()=>getComputedStyle(document.getElementById('skills-action')).outlineStyle),'solid');
  await debug.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});assert.ok(await run(()=>matchMedia('(prefers-reduced-motion:reduce)').matches&&parseFloat(getComputedStyle(document.getElementById('skills-action')).transitionDuration)<=0.001));debug.detach();
  fail=true;await run(()=>document.getElementById('skills-refresh').click());await wait(()=>document.getElementById('skills-status').textContent.includes('temporarily unavailable'));
  fail=false;await run(()=>document.getElementById('skills-refresh').click());await wait(()=>document.getElementById('skills-status').textContent==='');
  let release;defer=new Promise(resolve=>release=resolve);
  await run(()=>document.getElementById('skills-refresh').click());await wait(()=>document.getElementById('skills-refresh').textContent.includes('Loading'));
  auth={authenticated:false,phase:'signed-out'};w.webContents.send('auth:session-changed',auth);
  await wait(()=>document.getElementById('skills-list').textContent.includes('Sign in')&&document.getElementById('skills-detail').hidden);
  release();defer=null;await delay(100);assert.equal(await run(()=>document.querySelectorAll('.skill-card').length),0);
  auth=user('second@example.invalid');w.webContents.send('auth:session-changed',auth);
  await wait(()=>document.querySelectorAll('.skill-card').length===46);
  assert.ok(await run(()=>document.querySelector('[data-skill-id="gmail-workflow"]').textContent.includes('Enabled')));
  assert.equal(changed.length,3);
  await run(()=>document.getElementById('skills-anthropic').click());
  await wait(()=>document.querySelectorAll('.skill-card').length===19);
  assert.equal(await run(()=>document.querySelectorAll('.skill-toggle').length),19);
  if(process.env.AIMAGIC_SKILLS_SNAPSHOT_DIR){
    w.setContentSize(1250,850);
    await w.webContents.executeJavaScript("applyTheme('coatcard-dark');document.getElementById('settings-main').scrollTop=0");
    await shot('anthropic-catalog');
  }
  await run(()=>document.querySelector('[data-skill-id="anthropic-frontend-design"] .skill-toggle').click());
  await wait(()=>document.querySelector('[data-skill-id="anthropic-frontend-design"] .skill-toggle')?.textContent==='Enable');
  assert.deepEqual(changed.at(-1),{id:'anthropic-frontend-design',enabled:false});
  await run(()=>document.querySelector('[data-skill-id="anthropic-frontend-design"] .skill-toggle').click());
  await wait(()=>document.querySelector('[data-skill-id="anthropic-frontend-design"] .skill-toggle')?.textContent==='Disable');
  assert.deepEqual(changed.at(-1),{id:'anthropic-frontend-design',enabled:true});
  await run(()=>document.querySelector('[data-skill-id="anthropic-frontend-design"] .skill-toggle').click());
  await wait(()=>document.querySelector('[data-skill-id="anthropic-frontend-design"] .skill-toggle')?.textContent==='Enable');
  assert.deepEqual(changed.at(-1),{id:'anthropic-frontend-design',enabled:false});
  await run(()=>document.getElementById('skills-enabled').click());
  await wait(()=>document.querySelectorAll('.skill-card').length===45);
  assert.equal(external,0);w.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}

