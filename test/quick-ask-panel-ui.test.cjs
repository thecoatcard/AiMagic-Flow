'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('Quick Ask panel real Electron renderer: themed controls, exact approval, final result and clearing',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-quick-ask-panel-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try{
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});
      if(r.error)throw new Error(String(r.error)+'\n'+r.stdout+'\n'+r.stderr,{cause:r.error});assert.equal(r.status,0,r.stdout+r.stderr);
    }finally{
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-quick-ask-panel-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_r,reply)=>reply({cancel:true}));
    const root=path.resolve(__dirname,'..'),calls=[],layouts=[];
    const {clampSize}=require('../quick-ask-window');let revision=1,w,speakDelay=0;
    const event=ev=>w.webContents.send('quick-ask-panel:event',{...ev,layoutRevision:++revision});
    ipcMain.handle('quick-ask-panel:ready',()=>({type:'snapshot',kind:'working',id:'quick-ask-fixture',status:'Waiting for approval',theme:'coatcard-dark',layoutRevision:revision,steps:['Listening','Searching Gmail','Reviewing the draft','Waiting for your approval'],pending:[]}));
    ipcMain.handle('quick-ask-panel:decide',(_e,action)=>{calls.push(action);return {ok:true}});
    ipcMain.handle('quick-ask-panel:copy',()=>{calls.push('copy');return true});
    ipcMain.handle('quick-ask-panel:speak',async()=>{calls.push('speak');if(speakDelay)await delay(speakDelay);return true});
    ipcMain.handle('quick-ask-panel:stop-speech',()=>{calls.push('stop-speech');return true});
    ipcMain.handle('quick-ask-panel:layout',(_e,request)=>{if(request.layoutRevision!==revision)return false;const size=clampSize(request);layouts.push(size);const previous=w.getBounds();if(previous.width!==size.width||previous.height!==size.height)w.setBounds({...previous,...size});return true;});
    ipcMain.handle('quick-ask-panel:close',()=>true);
    ipcMain.handle('quick-ask-panel:draft-mode',(e,r)=>{assert.equal(e.senderFrame,w.webContents.mainFrame);assert.equal(r,revision);calls.push('draft-mode');event({type:'snapshot',kind:'working',status:'Draft mode selected. Finish speaking.',draftSelected:true});return true;});
    ipcMain.handle('quick-ask-panel:continue-in-chat',(e,r)=>{assert.equal(e.senderFrame,w.webContents.mainFrame);assert.equal(r,revision);calls.push('continue-chat');return true;});
    w=new BrowserWindow({show:false,width:420,height:380,frame:false,transparent:true,resizable:false,webPreferences:{preload:path.join(root,'quick-ask-preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    await w.loadFile(path.join(root,'quick-ask-panel.html'),{query:{theme:'coatcard-dark'}});
    const run=source=>w.webContents.executeJavaScript(source);
    const wait=async source=>{const stop=Date.now()+5000;while(!await run(source)){assert.ok(Date.now()<stop,source);await delay(20)}};
    await wait("document.getElementById('qa-status').textContent==='Waiting for approval'");
    assert.equal(await run("typeof window.api==='undefined' && typeof window.require==='undefined'"),true);
    for(const theme of ['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']){
      event({type:'theme',theme});
      const expectedState=theme==='system'?':root:not(.theme-dark):not(.theme-light):not([data-palette])':theme==='dark'||theme==='light'?':root.theme-'+theme+':not([data-palette])':':root[data-palette="'+theme+'"]';
      const paletteMatches=`(()=>{if(!document.querySelector(${JSON.stringify(expectedState)}))return false;const p=document.querySelector('.qa-panel'),a=document.createElement('span');a.style.backgroundColor='var(--panel)';document.body.append(a);const ok=getComputedStyle(p).backgroundColor===getComputedStyle(a).backgroundColor;a.remove();return ok;})()`;
      await wait(paletteMatches);
      const result=await run(`(()=>{const p=document.querySelector('.qa-panel'),a=document.createElement('span');a.style.backgroundColor='var(--panel)';document.body.append(a);const result=[getComputedStyle(p).backgroundColor,getComputedStyle(a).backgroundColor,p.scrollWidth,p.getBoundingClientRect().height,innerWidth,innerHeight,document.body.scrollWidth];a.remove();return result;})()`);
      assert.equal(result[0],result[1],theme);assert.ok(result[2]<=result[4]&&result[3]<=result[5],theme+" "+JSON.stringify(result));
    }
    console.log('Quick Ask: nine palettes verified');
    const evt={type:'request',id:'approval-fixture',chatId:'quick-ask-fixture',callId:'call-fixture',kind:'composio',title:'Reply to Gmail',app:'gmail',account:'test@example.invalid',operation:'GMAIL_REPLY_TO_THREAD',details:{risk:'write',fields:[{label:'Body',value:'Fixture reply only'}]}};
    event({type:'approval',id:'ordinary',event:{...evt,chatId:'ordinary'}});
    await delay(30);assert.equal(await run("document.querySelectorAll('#qa-cards .aiMagic-approval-card').length"),0);
    event({type:'approval',id:evt.chatId,event:evt});
    await wait("document.getElementById('qa-cards').textContent.includes('Fixture reply only')");
    for(let i=0;i<100&&(w.getBounds().width!==420||w.getBounds().height!==380);i++)await delay(20);
    assert.equal(w.getBounds().width,420);assert.equal(w.getBounds().height,380);
    assert.equal(calls.length,0);
    assert.equal(await run("document.getElementById('qa-activity')===null && document.getElementById('qa-steps')===null"),true);
    for (const theme of ['coatcard-dark','coatcard-light','monokai-like','high-contrast']){event({type:'theme',theme});await wait(`document.documentElement.dataset.palette===${JSON.stringify(theme)}`);const readColors=`(()=>{const b=document.querySelector('.aiMagic-approval-btn.primary'),p=document.createElement('span');p.style.color='var(--brand-ink)';document.body.append(p);const r=[getComputedStyle(b).color,getComputedStyle(p).color];p.remove();return r})()`;await wait(`(()=>{const c=${readColors};return c[0]===c[1]})()`);const colors=await run(readColors);assert.equal(colors[0],colors[1],theme);}
    console.log('Quick Ask: approval details and colors verified');
    const snapshotDir=process.env.AIMAGIC_QUICKASK_SNAPSHOT_DIR;
    if(snapshotDir){const dest=fs.realpathSync(snapshotDir);assert.ok(dest.startsWith(fs.realpathSync(os.tmpdir())+path.sep));event({type:'theme',theme:'coatcard-dark'});await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await w.webContents.capturePage();await delay(100);fs.writeFileSync(path.join(dest,'quick-ask-approval.png'),(await w.webContents.capturePage()).toPNG());}
    await run("document.querySelector('.aiMagic-approval-btn.primary').click()");
    await delay(30);
    assert.deepEqual(calls,[{id:'approval-fixture',decision:'approved',trust:false,chatId:'quick-ask-fixture'}]);
    event({type:'approval',id:evt.chatId,event:{...evt,type:'resolved',decision:'approved'}});
    event({type:'approval',id:evt.chatId,event:{...evt,type:'completed',status:'done'}});
    await wait("document.querySelectorAll('#qa-cards .aiMagic-approval-card').length===0");
    event({type:'snapshot',kind:'result',theme:'coatcard-dark',question:'Check Gmail',answer:'One fixture result.',steps:['Listening','Searching Gmail','Reviewing the draft','Approved','Done']});
    await wait("document.getElementById('qa-answer').textContent.trim()==='One fixture result.'");
    for(let i=0;i<100&&(w.getBounds().width>=420||w.getBounds().height>=380);i++)await delay(20);
    assert.ok(w.getBounds().width<420&&w.getBounds().height<380,JSON.stringify(w.getBounds()));
    const short={...w.getBounds()};
    assert.equal(await run("document.getElementById('qa-copy').textContent.trim()==='' && document.getElementById('qa-speak').textContent.trim()===''"),true);
    assert.equal(await run("document.getElementById('qa-copy').getAttribute('aria-label')"),'Copy answer');
    assert.equal(await run("document.getElementById('qa-speak').getAttribute('aria-label')"),'Read aloud');
    await run("document.getElementById('qa-copy').dispatchEvent(new MouseEvent('mouseenter'))");
    await delay(800);assert.equal(await run("document.getElementById('qa-copy-tip').hidden"),true);
    await wait("!document.getElementById('qa-copy-tip').hidden");
    await run("document.getElementById('qa-copy').dispatchEvent(new MouseEvent('mouseleave'))");
    assert.equal(await run("document.getElementById('qa-copy-tip').hidden"),true);
    await run("document.getElementById('qa-speak').dispatchEvent(new FocusEvent('focus'))");
    await delay(800);assert.equal(await run("document.getElementById('qa-speak-tip').hidden"),true);
    await wait("!document.getElementById('qa-speak-tip').hidden");
    await run("document.getElementById('qa-speak').dispatchEvent(new FocusEvent('blur'))");
    assert.equal(await run("document.getElementById('qa-speak-tip').hidden"),true);
    await run("document.getElementById('qa-copy').click()");await delay(30);assert.equal(calls.at(-1),'copy');
    assert.equal(await run("document.getElementById('qa-copy').getAttribute('aria-label')"),'Copied');
    await wait("document.getElementById('qa-copy').getAttribute('aria-label')==='Copy answer'");
    await run("document.getElementById('qa-speak').click()");await delay(30);assert.equal(calls.at(-1),'speak');
    assert.equal(await run("document.getElementById('qa-speak').getAttribute('aria-label')"),'Stop reading');
    assert.equal(await run("!document.querySelector('#qa-speak [data-icon=stop]').hasAttribute('hidden')"),true);
    await run("document.getElementById('qa-speak').click()");await delay(30);assert.equal(calls.at(-1),'stop-speech');
    assert.equal(await run("document.getElementById('qa-speak').getAttribute('aria-label')"),'Read aloud');
    await run("document.getElementById('qa-speak').click()");await delay(30);event({type:'speech-ended'});
    await wait("document.getElementById('qa-speak').getAttribute('aria-label')==='Read aloud'");
    speakDelay=200;
    await run("document.getElementById('qa-speak').click()");await delay(30);event({type:'speech-ended'});
    await wait("document.getElementById('qa-speak').getAttribute('aria-label')==='Read aloud'");
    await delay(250);assert.equal(await run("document.getElementById('qa-speak').getAttribute('aria-pressed')"),'false','stale speak RPC must not restore playing state');
    await run("document.getElementById('qa-speak').click()");await delay(30);
    await run("document.getElementById('qa-speak').click()");await delay(250);
    assert.equal(await run("document.getElementById('qa-speak').getAttribute('aria-pressed')"),'false','stop while synthesis request is pending');
    speakDelay=0;
    console.log('Quick Ask: result actions and tooltips verified');
    if(snapshotDir){const dest=fs.realpathSync(snapshotDir);await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await w.webContents.capturePage();await delay(100);fs.writeFileSync(path.join(dest,'quick-ask-result.png'),(await w.webContents.capturePage()).toPNG());}
    for(const theme of ['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']){
      const large='Longer synthetic response. '.repeat(120);
      event({type:'snapshot',kind:'result',theme,question:'Summarize the fixture',answer:large,steps:['Listening','Reviewing','Done']});
      for(let i=0;i<100&&(w.getBounds().width!==420||w.getBounds().height!==380);i++)await delay(20);
      assert.equal(w.getBounds().width,420,theme);assert.equal(w.getBounds().height,380,theme);
      const overflow=await run("document.getElementById('qa-content').scrollHeight>document.getElementById('qa-content').clientHeight && document.getElementById('qa-result-actions').getBoundingClientRect().bottom<=innerHeight");assert.equal(overflow,true,theme);
      if(theme==='coatcard-dark'&&snapshotDir){const dest=fs.realpathSync(snapshotDir);await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await w.webContents.capturePage();await delay(100);fs.writeFileSync(path.join(dest,'quick-ask-large.png'),(await w.webContents.capturePage()).toPNG());}
      event({type:'snapshot',kind:'result',theme,question:'Check Gmail',answer:'One fixture result.',steps:['Listening','Done']});
      for(let i=0;i<100&&(w.getBounds().width>=420||w.getBounds().height>=380);i++)await delay(20);
      assert.ok(w.getBounds().width<420&&w.getBounds().height<380,theme+' compact '+JSON.stringify(w.getBounds()));
      const fits=await run("document.getElementById('qa-content').scrollHeight<=document.getElementById('qa-content').clientHeight+1 && document.getElementById('qa-result-actions').getBoundingClientRect().bottom<=innerHeight");
      assert.equal(fits,true,theme);
    }
    const fixture='## Key findings\n\n**Important:** answer\n\n- First\n- Second\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x=1;\n```\n\n![Tracking image](https://example.invalid/track.png)\n\n[Web link](https://example.invalid/)\n\n<script>alert(1)</script>';
    event({type:'snapshot',kind:'result',theme:'coatcard-dark',question:'Formatted answer',answer:fixture});
    await wait("document.querySelector('#qa-answer h2')?.textContent==='Key findings'");
    assert.equal(await run("document.querySelector('#qa-answer strong').textContent"),'Important:');
    assert.equal(await run("document.querySelectorAll('#qa-answer ul li').length"),2);
    assert.equal(await run("!!document.querySelector('#qa-answer .qa-table-scroll table') && !!document.querySelector('#qa-answer pre code')"),true);
    assert.equal(await run("document.querySelector('#qa-answer .qa-image-fallback').textContent"),'Tracking image');
    assert.equal(await run("document.querySelector('#qa-answer img, #qa-answer a, #qa-answer script, #qa-answer button')===null"),true);
    assert.equal(await run("document.getElementById('qa-answer').textContent.includes('<script>alert(1)</script>')"),true);
    assert.equal(await run("document.getElementById('qa-answer').textContent.includes('## Key findings')"),false);
    const before=layouts.length;await delay(250);assert.equal(layouts.length,before,'adaptive layout converges instead of resizing repeatedly');
    event({type:'snapshot',kind:'working',status:'Listening',draftOffer:true});
    await wait("!document.getElementById('qa-draft-mode').hidden");await run("document.getElementById('qa-draft-mode').click()");
    await wait("document.getElementById('qa-status').textContent==='Draft mode selected. Finish speaking.'");
    assert.equal(calls.at(-1),'draft-mode');assert.equal(await run("document.getElementById('qa-draft-mode').hidden"),true);
    event({type:'snapshot',kind:'draft',status:'Draft ready. Continue in Chat to edit and send it.',question:'Create a synthetic PDF.'});
    await wait("!document.getElementById('qa-continue-chat').hidden");
    assert.equal(await run("document.getElementById('qa-question').textContent"),'Create a synthetic PDF.');
    assert.equal(await run("document.getElementById('qa-result-actions').hidden"),true);
    await run("document.getElementById('qa-continue-chat').click()");await delay(50);
    assert.equal(calls.at(-1),'continue-chat');
    assert.equal(await run("document.getElementById('qa-continue-chat').disabled"),true);
    w.destroy();app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1)});
}
