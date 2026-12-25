
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if (!process.versions.electron) {
  require('node:test')('scheduled tasks actual Electron renderer: preview confirmation, task controls, history, unread, isolation and nine themes',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-tasks-fixture-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);
    }finally{
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-tasks-fixture-'))
        fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
} else {
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.setPermissionCheckHandler(()=>false);
    let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>{external++;reply({cancel:true});});
    const root=path.resolve(__dirname,'..');
    // Independent UI branch can run before the production bridge is merged. After merge
    // the actual preload is used directly rather than fixture injection.
    let preload=path.join(root,'preload.js');
    if(!/\btasks\s*:/.test(fs.readFileSync(preload,'utf8'))) {
      const source=fs.readFileSync(preload,'utf8').replace("contextBridge.exposeInMainWorld('api', {",`contextBridge.exposeInMainWorld('api', {
        tasks: {list:()=>ipcRenderer.invoke('tasks:list'),preview:p=>ipcRenderer.invoke('tasks:preview',p),create:p=>ipcRenderer.invoke('tasks:create',p),
          runs:p=>ipcRenderer.invoke('tasks:runs',p),pause:p=>ipcRenderer.invoke('tasks:pause',p),resume:p=>ipcRenderer.invoke('tasks:resume',p),
          runNow:p=>ipcRenderer.invoke('tasks:run-now',p),markRead:p=>ipcRenderer.invoke('tasks:mark-read',p),
          reviewDevice:p=>ipcRenderer.invoke('tasks:review-device',p),onUpdated:cb=>on('tasks:updated',cb)},`);
      preload=path.join(process.argv[2],'mock-task-preload.js');fs.writeFileSync(preload,source);
    }
    const win=new BrowserWindow({show:false,width:1100,height:800,useContentSize:true,webPreferences:{preload,sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
    let auth={authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'};
    const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    const calls=[],tasks=[],runs=[],deleted=[];
    const preview={title:'Job application email check',instruction:'Check my job application emails every day at 8 PM',timezone:'Asia/Kolkata',
      schedule:{kind:'daily',time:'20:00'},scope:{kind:'cloud_read',app:'gmail',operation:'check_job_application_emails',query:'newer_than:1d {subject:application subject:interview subject:assessment subject:recruiter}',limit:25},nextRunAt:new Date(Date.now()+3600000).toISOString(),warnings:['Only read-only checks are permitted.']};
    const subjectScope={kind:'cloud_read',app:'gmail',operation:'check_gmail_metadata',filter:'subject',value:'QA Report',query:'newer_than:1d subject:"QA Report"',limit:25};
    const senderScope={kind:'cloud_read',app:'gmail',operation:'check_gmail_metadata',filter:'sender',value:'tester@example.invalid',query:'newer_than:1d from:"tester@example.invalid"',limit:25};
    const newsScope={kind:'cloud_read',app:'web',operation:'public_topic_news',topic:'Java release',period:'today_utc',limit:6};
    let offline=false,delayPreview=null,archiveSupported=true,cachedPreview=null;
    function fixturePreview(p){
      assert.equal(p.ownerRevision,protectedGui.owner.revision());const next={...preview,id:'preview-fixture',digest:'a'.repeat(64),policyVersion:1,expiresAt:new Date(Date.now()+300000).toISOString(),instruction:p.instruction,timezone:p.timezone};
      if(p.instruction.includes('QA Report'))Object.assign(next,{title:'Check Gmail by subject',scope:subjectScope,warnings:[]});
      else if(p.instruction.includes('tester@example.invalid'))Object.assign(next,{title:'Check Gmail by sender',scope:senderScope,warnings:[]});
      else if(p.instruction.includes('Java release'))Object.assign(next,{title:'Public news: Java release',scope:newsScope,warnings:[]});
      else if(p.instruction.includes('Tampered scope'))Object.assign(next,{scope:{...subjectScope,query:'in:anywhere'},warnings:[]});
      else if(p.instruction.includes('Unsupported action'))return {ok:false,error:'Other web research and autonomous control are not supported.'};
      return {ok:true,preview:next};
    }
    const handlers={
      'auth:session-status':()=>auth,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:[]}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
      'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false,expiresAt:null}),'approval:pending':()=>({ok:true,items:[]}),
      'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>offline?{ok:false,error:'Tasks temporarily unavailable'}:{ok:true,items:tasks,...(archiveSupported&&{deletedItems:deleted})},
      'tasks:capabilities':()=>require('./support/g4-task-catalog.cjs').catalog(),
      'tasks:verify-preview':p=>p.ownerRevision===protectedGui.owner.revision()&&p.previewId===cachedPreview?.id&&p.previewDigest===cachedPreview?.digest?{ok:true,preview:cachedPreview}:{ok:false},
      'tasks:preview':async p=>{if(delayPreview)await delayPreview;return offline?{ok:false,error:'Tasks temporarily unavailable'}:fixturePreview(p);},
      'tasks:create':p=>{assert.equal(p.confirmed,true);assert.ok(p.clientRequestId);assert.equal(p.previewId,'preview-fixture');assert.equal(p.previewDigest,'a'.repeat(64));assert.equal(p.ownerRevision,protectedGui.owner.revision());tasks.push({...preview,id:'task-1',status:'active',unreadCount:0});return {ok:true,item:tasks[0]};},
      'tasks:pause':p=>{assert.equal(p.id,'task-1');tasks[0].status='paused';return {ok:true,item:tasks[0]};},
      'tasks:resume':p=>{assert.equal(p.id,'task-1');tasks[0].status='active';return {ok:true,item:tasks[0]};},
      'tasks:delete':p=>{assert.deepEqual(p,{id:'task-1',confirmed:true,ownerRevision:protectedGui.owner.revision()});const [item]=tasks.splice(tasks.findIndex(t=>t.id===p.id),1);item.status='deleted';item.nextRunAt=null;deleted.push(item);return {ok:true,item};},
      'tasks:runs':p=>({ok:true,items:runs.filter(r=>r.taskId===p.id)}),
      'tasks:run-now':p=>{assert.equal(p.id,'task-1');assert.ok(p.clientRequestId);runs.push({id:'run-1',taskId:'task-1',scheduledAt:preview.nextRunAt,status:'succeeded',summary:'Synthetic result: no application updates',unread:true,finishedAt:preview.nextRunAt});tasks[0].unreadCount=1;return {ok:true,run:runs[0]};},
      'tasks:mark-read':p=>{assert.deepEqual(p,{id:'task-1',runId:'run-1',ownerRevision:protectedGui.owner.revision()});runs[0].unread=false;tasks[0].unreadCount=0;return {ok:true};},
      'tasks:review-device':p=>{assert.deepEqual(p,{id:'device-1',runId:'run-device',ownerRevision:protectedGui.owner.revision()});runs.find(x=>x.id===p.runId).status='handed_off';return {ok:true,manualReview:true,instruction:'Review synthetic desktop checklist',status:'handed_off'};}
    };
    for(const [ch,fn] of Object.entries(handlers))ipcMain.handle(ch,(_e,...args)=>{calls.push({ch,args});return fn(...args)});
    // Use exactly the protected-history and owner revision IPC used by production.
    const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win,getStatus:()=>auth});
    const run=fn=>win.webContents.executeJavaScript('('+fn.toString()+')()');
    const waitFor=async fn=>{const end=Date.now()+8000;while(!await run(fn)){assert.ok(Date.now()<end,'Timed out: '+fn);await delay(20)}};
    const shot=async name=>{
      const dir=process.env.AIMAGIC_TASKS_SNAPSHOT_DIR;if(!dir)return;
      const resolved=fs.realpathSync(dir),tmp=fs.realpathSync(os.tmpdir());assert.ok(resolved.startsWith(tmp+path.sep)&&path.basename(resolved).startsWith('flow-tasks-snapshots-'));
      await delay(270);const pending=new Promise(resolve=>win.webContents.once('paint',(_e,_dirty,img)=>resolve(img)));win.webContents.invalidate();
      const img=await Promise.race([pending,delay(1200).then(()=>win.webContents.capturePage())]);assert.ok(!img.isEmpty());fs.writeFileSync(path.join(resolved,name+'.png'),img.toPNG());
    };
    let normalChat=0;ipcMain.on('chat:start',(e,wire)=>{const req=protectedGui.accept(e,wire),intent=require('../flow-schedule-intent').classifyScheduleIntent(req.prompt);if(intent.kind==='not_schedule'){normalChat++;return;}const result=fixturePreview({instruction:require('../flow-schedule-intent').scheduleText(req.prompt),timezone:'Asia/Kolkata',ownerRevision:protectedGui.owner.revision()});if(result.ok){cachedPreview=result.preview;protectedGui.send(req.requestId,'chat:task-preview',cachedPreview);}protectedGui.send(req.requestId,'chat:done',result.ok?'Review the proposed schedule. Nothing was scheduled.':result.error);});
    await win.loadFile(path.join(root,'index.html'));
    await waitFor(()=>historyReady&&privateHistoryReadable&&document.getElementById('aiMagic-chat-input').checkVisibility()&&!document.getElementById('auth-gate').checkVisibility());
    await waitFor(()=>!document.getElementById('tasks-instruction').disabled);
    await run(()=>document.getElementById('tasks-nav').click());
    await waitFor(()=>document.getElementById('page-tasks').checkVisibility()&&document.getElementById('tasks-nav').getAttribute('aria-current')==='page');
    await run(()=>{document.getElementById('tasks-example').click();document.getElementById('tasks-preview-button').click();});
    await waitFor(()=>document.getElementById('tasks-preview').checkVisibility());
    assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    await shot('preview-dark');
    await waitFor(()=>document.getElementById('tasks-catalog').textContent.includes('Gmail'));
    await run(()=>document.getElementById('tasks-cancel').click());
    await waitFor(()=>document.getElementById('tasks-preview').hidden);
    assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    await run(()=>document.getElementById('tasks-preview-button').click());
    await waitFor(()=>!document.getElementById('tasks-confirm').disabled);
    await run(()=>{const i=document.getElementById('tasks-instruction');i.value='changed request';i.dispatchEvent(new Event('input'));});
    assert.ok(await run(()=>document.getElementById('tasks-preview').hidden&&document.getElementById('tasks-confirm').disabled));
    assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    await run(()=>{const d=document.getElementById('tasks-instruction');d.value='';d.dispatchEvent(new Event('input'));document.querySelector('[data-page="chat"]').click();startNewChat();const input=document.getElementById('aiMagic-chat-input');input.value='Every day at 10 PM, check my job application emails and give me a summary.';input.dispatchEvent(new Event('input'));document.getElementById('aiMagic-chat-send-btn').click()});
    await waitFor(()=>!chatStreaming&&!!document.querySelector('.flow-schedule-review'));
    assert.ok(await run(()=>pageIsActive('chat')));assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    await run(()=>document.querySelector('.flow-schedule-review').click());
    await waitFor(()=>document.getElementById('tasks-preview').checkVisibility());
    assert.equal(normalChat,0);assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    await run(()=>document.getElementById('tasks-cancel').click());
    // New generic capabilities must disclose the exact scope before any mutation.
    await run(()=>{const d=document.getElementById('tasks-instruction');d.value='';d.dispatchEvent(new Event('input'));document.querySelector('[data-page="chat"]').click();startNewChat();const input=document.getElementById('aiMagic-chat-input');input.value='Every day at 10 PM, check my Gmail for subject "QA Report" and give me a summary.';input.dispatchEvent(new Event('input'));document.getElementById('aiMagic-chat-send-btn').click()});
    await waitFor(()=>!chatStreaming&&!!document.querySelector('.flow-schedule-review'));
    assert.ok(await run(()=>pageIsActive('chat')));assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    await run(()=>document.querySelector('.flow-schedule-review').click());
    await waitFor(()=>document.getElementById('tasks-preview').checkVisibility());
    assert.ok(await run(()=>{const t=document.getElementById('tasks-preview-detail').textContent;return t.includes('Subject filter')&&t.includes('QA Report')&&t.includes('newer_than:1d subject:"QA Report"')&&t.includes('25 per run')&&t.includes('never sends, modifies or reads email bodies')&&t.includes('Timezone')}));
    await run(()=>document.getElementById('tasks-cancel').click());
    await run(()=>{const i=document.getElementById('tasks-instruction');i.value='Check my Gmail from tester@example.invalid every day at 8 PM';i.dispatchEvent(new Event('input'));document.getElementById('tasks-preview-button').click()});
    await waitFor(()=>document.getElementById('tasks-preview').checkVisibility());
    assert.ok(await run(()=>{const t=document.getElementById('tasks-preview-detail').textContent;return t.includes('Sender filter')&&t.includes('tester@example.invalid')&&t.includes('newer_than:1d from:')&&t.includes('read only')}));
    await run(()=>document.getElementById('tasks-cancel').click());
    await run(()=>{const d=document.getElementById('tasks-instruction');d.value='';d.dispatchEvent(new Event('input'));document.querySelector('[data-page="chat"]').click();startNewChat();const input=document.getElementById('aiMagic-chat-input');input.value='Find public news about Java release every day at 8 PM';input.dispatchEvent(new Event('input'));document.getElementById('aiMagic-chat-send-btn').click()});
    await waitFor(()=>!chatStreaming&&!!document.querySelector('.flow-schedule-review'));
    assert.ok(await run(()=>pageIsActive('chat')));assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    await run(()=>document.querySelector('.flow-schedule-review').click());
    await waitFor(()=>document.getElementById('tasks-preview').checkVisibility());
    assert.ok(await run(()=>{const t=document.getElementById('tasks-preview-detail').textContent;return t.includes('Public topic')&&t.includes('Java release')&&t.includes('Today (UTC)')&&t.includes('6 per run')&&t.includes('sent to the news provider')&&t.includes('no article browsing')}));
    await run(()=>document.getElementById('tasks-cancel').click());
    await run(()=>{const i=document.getElementById('tasks-instruction');i.value='Tampered scope every day at 8 PM';i.dispatchEvent(new Event('input'));document.getElementById('tasks-preview-button').click()});
    await waitFor(()=>document.getElementById('tasks-status').textContent.includes('access scope could not be verified'));
    assert.ok(await run(()=>document.getElementById('tasks-preview').hidden&&document.getElementById('tasks-confirm').disabled));
    await run(()=>{const i=document.getElementById('tasks-instruction');i.value='Unsupported action every day at 8 PM';i.dispatchEvent(new Event('input'));document.getElementById('tasks-preview-button').click()});
    await waitFor(()=>document.getElementById('tasks-status').textContent.includes('autonomous control are not supported'));
    assert.ok(await run(()=>document.getElementById('tasks-preview').hidden&&document.getElementById('tasks-confirm').disabled));
    assert.equal(normalChat,0);assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    // Stored scope disclosure also survives refresh; an unrecognized task cannot
    // be started from this UI, but can still be managed safely.
    tasks.push({...preview,id:'subject-stored',title:'Stored subject check',scope:subjectScope,status:'active'},
      {...preview,id:'topic-stored',title:'Stored topic check',scope:newsScope,status:'active'},
      {...preview,id:'unknown-stored',title:'Stored unknown operation',scope:{...subjectScope,query:'in:anywhere'},status:'paused'});
    await run(()=>document.getElementById('tasks-refresh').click());
    await waitFor(()=>document.getElementById('tasks-list').textContent.includes('Stored unknown operation'));
    assert.ok(await run(()=>{const cards=[...document.querySelectorAll('.tasks-card')],subject=cards.find(c=>c.textContent.includes('Stored subject check')),topic=cards.find(c=>c.textContent.includes('Stored topic check')),unknown=cards.find(c=>c.textContent.includes('Stored unknown operation'));return subject.textContent.includes('QA Report')&&topic.textContent.includes('Java release')&&unknown.textContent.includes('scope could not be verified')&&[...unknown.querySelectorAll('button')].find(b=>b.textContent==='Resume').disabled&&[...unknown.querySelectorAll('button')].find(b=>b.textContent==='Delete').disabled===false}));
    tasks.splice(0,tasks.length);await run(()=>document.getElementById('tasks-refresh').click());await waitFor(()=>document.getElementById('tasks-list').textContent.includes('No scheduled tasks yet'));
    await run(()=>{const d=document.getElementById('tasks-instruction');d.value='';d.dispatchEvent(new Event('input'));document.querySelector('[data-page="chat"]').click();startNewChat();const input=document.getElementById('aiMagic-chat-input');input.value='/task Check my job application emails every day at 8 PM';input.dispatchEvent(new Event('input'));document.getElementById('aiMagic-chat-send-btn').click()});
    await waitFor(()=>!chatStreaming&&!!document.querySelector('.flow-schedule-review'));
    assert.ok(await run(()=>pageIsActive('chat')));assert.equal(calls.filter(x=>x.ch==='tasks:create').length,0);
    await run(()=>document.querySelector('.flow-schedule-review').click());
    await waitFor(()=>document.getElementById('tasks-preview').checkVisibility());
    assert.equal(normalChat,0);
    await run(()=>{document.getElementById('tasks-confirm').click();document.getElementById('tasks-confirm').click();});
    await waitFor(()=>document.querySelector('.tasks-card')?.textContent.includes('Active'));
    assert.equal(calls.filter(x=>x.ch==='tasks:create').length,1);
    await run(()=>[...document.querySelectorAll('.tasks-card button')].find(b=>b.textContent==='Pause').click());
    await waitFor(()=>document.querySelector('.tasks-card')?.textContent.includes('Paused'));
    await run(()=>[...document.querySelectorAll('.tasks-card button')].find(b=>b.textContent==='Resume').click());
    await waitFor(()=>document.querySelector('.tasks-card')?.textContent.includes('Active'));
    await run(()=>[...document.querySelectorAll('.tasks-card button')].find(b=>b.textContent==='Run now').click());
    await waitFor(()=>!document.getElementById('tasks-nav-unread').hidden);
    await run(()=>[...document.querySelectorAll('.tasks-card button')].find(b=>b.textContent==='View history').click());
    await waitFor(()=>document.getElementById('tasks-runs').textContent.includes('Synthetic result'));
    await shot('history-dark');
    await run(()=>[...document.querySelectorAll('.tasks-run button')].find(b=>b.textContent==='Mark read').click());
    await waitFor(()=>document.getElementById('tasks-nav-unread').hidden);
    const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
    for(const [width,height] of [[720,500],[1440,900]]) {
      win.setContentSize(width,height);await delay(100);
      for(const palette of palettes) {
        await win.webContents.executeJavaScript('applyTheme('+JSON.stringify(palette)+')');await delay(230);
        const m=await run(()=>{
          const p=document.getElementById('page-tasks'),main=document.getElementById('settings-main'),card=p.querySelector('.tasks-card'),inp=document.getElementById('tasks-instruction'),cs=getComputedStyle;
          const cv=document.createElement('canvas');cv.width=cv.height=1;const ctx=cv.getContext('2d',{willReadFrequently:true});
          const lum=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0)};
          const ratio=(a,b)=>{const v=[lum(a),lum(b)].sort((x,y)=>x-y);return (v[1]+.05)/(v[0]+.05)};
          return {overflow:p.scrollWidth>p.clientWidth+2||main.scrollWidth>main.clientWidth+2,body:ratio(cs(inp).color,cs(inp).backgroundColor),hint:ratio(cs(card.querySelector('dd')).color,cs(card).backgroundColor),btn:Math.min(...[...p.querySelectorAll('button')].filter(e=>e.checkVisibility()).map(e=>e.getBoundingClientRect().height))};
        });
        assert.equal(m.overflow,false,palette+' overflow '+width);assert.ok(m.body>=4.5&&m.hint>=4.5,palette+' contrast '+JSON.stringify(m));assert.ok(m.btn>=32,palette+' control target');
        if(['coatcard-dark','coatcard-light','high-contrast'].includes(palette))await shot(width+'-'+palette);
      }
    }
    // Cancel is nondestructive; confirm removes the schedule from the active
    // list but retains its exact old results in an expandable archive.
    await run(()=>{window.confirmFlowAction=async()=>false;[...document.querySelectorAll('.tasks-card button')].find(b=>b.textContent==='Delete').click();});
    await delay(40);assert.equal(calls.filter(x=>x.ch==='tasks:delete').length,0);assert.equal(tasks.length,1);
    await run(()=>{window.confirmFlowAction=async()=>true;[...document.querySelectorAll('.tasks-card button')].find(b=>b.textContent==='Delete').click();});
    await waitFor(()=>document.querySelector('.tasks-deleted-summary')?.textContent.includes('Deleted schedules (1)'));
    assert.equal(calls.filter(x=>x.ch==='tasks:delete').length,1);assert.equal(tasks.length,0);
    await run(()=>document.querySelector('.tasks-deleted-summary').click());
    await waitFor(()=>document.querySelector('.tasks-deleted[open] .tasks-card')?.checkVisibility());
    assert.deepEqual(await run(()=>[...document.querySelectorAll('.tasks-deleted .tasks-card button')].map(b=>b.textContent)),['View history']);
    await run(()=>document.querySelector('.tasks-deleted .tasks-card button').click());
    await waitFor(()=>document.getElementById('tasks-runs').textContent.includes('Synthetic result'));
    tasks.push({...preview,id:'device-1',title:'Desktop review',scope:{kind:'device',app:'device',operation:'review_handoff',resource:'Review synthetic desktop checklist'},status:'active',unreadCount:0});
    runs.push({id:'run-device',taskId:'device-1',scheduledAt:preview.nextRunAt,status:'waiting_device',unread:false});
    win.webContents.send('tasks:updated',{});
    await waitFor(()=>document.getElementById('tasks-list').textContent.includes('Desktop review'));
    await run(()=>{const card=[...document.querySelectorAll('.tasks-card')].find(e=>e.textContent.includes('Desktop review'));[...card.querySelectorAll('button')].find(b=>b.textContent==='View history').click()});
    await waitFor(()=>document.getElementById('tasks-runs').textContent.includes('Waiting for device'));
    await run(()=>[...document.querySelectorAll('.tasks-run button')].find(b=>b.textContent==='Review on this device').click());
    await waitFor(()=>document.getElementById('tasks-runs').textContent.includes('Handed off · not executed'));
    await run(()=>[...document.querySelectorAll('.tasks-run button')].find(b=>b.textContent==='Open draft in chat').click());
    await waitFor(()=>document.getElementById('aiMagic-chat-input').value==='Review synthetic desktop checklist');
    assert.equal(normalChat,0);
    await run(()=>document.getElementById('tasks-nav').click());
    archiveSupported=false;await run(()=>document.getElementById('tasks-refresh').click());await waitFor(()=>!document.querySelector('.tasks-delete'));
    archiveSupported=true;await run(()=>document.getElementById('tasks-refresh').click());await waitFor(()=>document.querySelector('.tasks-delete')?.checkVisibility());
    offline=true;
    await run(()=>document.getElementById('tasks-refresh').click());await waitFor(()=>document.getElementById('tasks-status').textContent.includes('temporarily unavailable'));
    offline=false;let release;delayPreview=new Promise(resolve=>release=resolve);
    await run(()=>{document.getElementById('tasks-example').click();document.getElementById('tasks-preview-button').click()});
    await run(()=>{window.confirmFlowAction=()=>new Promise(resolve=>{window.releaseDelete=resolve});document.querySelector('.tasks-delete').click();});
    await waitFor(()=>typeof window.releaseDelete==='function');
    auth={authenticated:false,phase:'signed-out'};win.webContents.send('auth:session-changed',protectedGui.status());
    await waitFor(()=>document.getElementById('tasks-instruction').disabled&&!document.getElementById('tasks-list').textContent.includes('Job application'));
    await run(()=>window.releaseDelete(true));release();await delay(200);assert.equal(calls.filter(x=>x.ch==='tasks:delete').length,1);
    assert.ok(await run(()=>document.getElementById('tasks-preview').hidden&&document.getElementById('tasks-history').hidden&&document.getElementById('tasks-nav-unread').hidden));
    assert.equal(external,0);assert.equal(normalChat,0);
    console.log('Verified 18 actual Electron layout/theme combinations, preview confirmation, generic subject/sender/topic scope, blocked tampering, mutations, notifications, offline, account reset.');
    win.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
