
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron) {
  require('node:test')('Tasks startup race, auth refresh, timeout recovery and sidebar geometry in actual Electron',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-task-loading-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
    finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-task-loading-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
  });
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();app.commandLine.appendSwitch('disable-background-networking');
  app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));session.defaultSession.setPermissionCheckHandler(()=>false);
    let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>{external++;reply({cancel:true});});
    const root=path.resolve(__dirname,'..');
    const win=new BrowserWindow({show:false,width:1100,height:800,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
    const publicSession={authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid',installationId:'install-fixture',baseUrl:'https://fixture.invalid'};
    const syntheticSession={generation:1,account:'fixture-fixture',installationId:'install-fixture',accessToken:'fixture-token',baseUrl:'https://fixture.invalid'};
    const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    const handlers={'auth:session-status':()=>publicSession,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:[]}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),
      'approval:auto-status':()=>({ok:true,available:true,enabled:false,expiresAt:null}),'dictation:status':()=>({state:'hidden'})};
    for(const [ch,fn] of Object.entries(handlers))ipcMain.handle(ch,fn);
    let mode='delayed',release,previewCalls=0,listCalls=0,writes=0,rejectedConfirms=0;
    const reordered='Every day at 8 PM, check my job application emails.',displayedRun=new Date(Date.now()+3600000).toISOString();
    const json=data=>({ok:true,status:200,json:async()=>data});
    const {createScheduledTasks}=require('../scheduled-tasks-device');
    const lease={accountId:syntheticSession.account,installationId:syntheticSession.installationId,issuer:syntheticSession.baseUrl,epoch:1,signal:new AbortController().signal};
    const service=createScheduledTasks({getSession:()=>syntheticSession,isCurrent:g=>g===1,getOwnerLease:()=>lease,isOwnerCurrent:l=>l===lease,isDeviceEnabled:()=>false,getWindow:()=>win,
      confirmReminder:async()=>false,requestTimeoutMs:900,fetchImpl:async(url,req)=>{
        assert.equal(req.headers.Authorization,'Bearer fixture-token');
        if(url.endsWith('/capabilities'))return json(require('./support/g4-task-catalog.cjs').catalog());
        if(url.endsWith('/preview')) {previewCalls++;const body=JSON.parse(req.body);assert.equal(body.instruction,previewCalls===1?'Check my job application emails every day at 8 PM':reordered);
          assert.notEqual(body.timezone,'Asia/Calcutta');return json({ok:true,preview:{id:'receipt-'+previewCalls,digest:String(previewCalls).repeat(64),policyVersion:1,expiresAt:new Date(Date.now()+300000).toISOString(),title:'Email check',instruction:body.instruction,timezone:body.timezone,schedule:{kind:'daily',time:'20:00'},scope:{kind:'cloud_read',app:'gmail',operation:'check_job_application_emails',query:'newer_than:1d {subject:application subject:interview subject:assessment subject:recruiter}',limit:25},nextRunAt:displayedRun}});}
        if(req.method==='POST'&&url.endsWith('/v1/flow/tasks')){
          rejectedConfirms++;const body=JSON.parse(req.body);
          // Synthetic stale response: prove the exact preview crosses real preload,
          // main service and JSON boundary. Never create an actual task.
          assert.equal(body.previewId,'receipt-2');assert.equal(body.previewDigest,'2'.repeat(64));assert.equal(body.instruction,undefined);
          assert.equal(body.confirmed,true);assert.equal(body.clientRequestId,req.headers['Idempotency-Key']);
          return {ok:false,status:409,json:async()=>({ok:false,code:'TASK_PREVIEW_CHANGED'})};
        }
        if(req.method!=='GET'){writes++;throw Error('Unexpected mutating request');}
        listCalls++;
        if(mode==='delayed')return new Promise(resolve=>{release=()=>resolve(json({ok:true,items:[]}));});
        if(mode==='hung')return new Promise(()=>{});
        if(mode==='error')return {ok:false,status:403,json:async()=>({ok:false})};
        return json({ok:true,items:[]});
      }});
    service.register(ipcMain);
    const run=fn=>win.webContents.executeJavaScript('('+fn.toString()+')()');
    const wait=async fn=>{const end=Date.now()+8000;while(!await run(fn)){assert.ok(Date.now()<end,'Timed out: '+fn);await delay(20)}};
    await win.loadFile(path.join(root,'index.html'));
    await wait(()=>document.getElementById('aiMagic-chat-input').checkVisibility()&&!document.getElementById('auth-gate').checkVisibility());
    {const end=Date.now()+8000;while(!release){assert.ok(Date.now()<end,'Initial list was not requested');await delay(10);}}
    // Open the page before the initial quiet empty-list response has returned.
    await run(()=>document.getElementById('tasks-nav').click());
    await wait(()=>document.getElementById('tasks-list').textContent.includes('Loading'));
    assert.ok(await run(()=>!document.getElementById('tasks-refresh').disabled));
    await run(()=>{document.getElementById('tasks-example').click();});
    assert.ok(await run(()=>!document.getElementById('tasks-preview-button').disabled));
    mode='success';release();
    await wait(()=>document.getElementById('tasks-list').textContent.includes('No scheduled tasks yet'));
    win.webContents.send('auth:session-changed',{...publicSession});
    await delay(120);assert.ok(await run(()=>document.getElementById('tasks-instruction').value.includes('job application emails')));
    await run(()=>document.getElementById('tasks-preview-button').click());
    await wait(()=>document.getElementById('tasks-preview').checkVisibility());
    assert.equal(previewCalls,1);assert.equal(writes,0);
    await run(()=>document.getElementById('tasks-cancel').click());
    assert.equal(rejectedConfirms,0);
    await run(()=>{const field=document.getElementById('tasks-instruction');field.value='Every day at 8 PM, check my job application emails.';field.dispatchEvent(new Event('input'));document.getElementById('tasks-preview-button').click();});
    await wait(()=>document.getElementById('tasks-preview').checkVisibility()&&document.getElementById('tasks-preview-detail').textContent.includes('Every day at 8 PM'));
    assert.equal(previewCalls,2);assert.equal(rejectedConfirms,0);
    await run(()=>document.getElementById('tasks-confirm').click());
    await wait(()=>document.getElementById('tasks-status').textContent.includes('The preview expired or the next run changed. Preview the schedule again.')&&document.getElementById('tasks-preview').hidden);
    assert.equal(rejectedConfirms,1);assert.equal(writes,0);
    mode='hung';await run(()=>document.getElementById('tasks-refresh').click());
    await wait(()=>document.getElementById('tasks-status').textContent.includes('timed out')&&!document.getElementById('tasks-refresh').disabled);
    assert.ok(await run(()=>document.getElementById('tasks-list').textContent.includes('timed out')));
    mode='error';await run(()=>document.getElementById('tasks-refresh').click());
    await wait(()=>document.getElementById('tasks-list').textContent.includes('not authorized'));
    mode='success';await run(()=>document.getElementById('tasks-refresh').click());
    await wait(()=>document.getElementById('tasks-list').textContent.includes('No scheduled tasks yet'));
    const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
    for(const [w,h] of [[720,500],[1440,900]]) {
      win.setContentSize(w,h);await delay(100);
      for(const palette of palettes) {
        await win.webContents.executeJavaScript('applyTheme('+JSON.stringify(palette)+')');await delay(230);
        const m=await run(()=>{const search=document.querySelector('#nav > [data-page="chat-history"]'),tasks=document.getElementById('tasks-nav'),a=search.getBoundingClientRect(),b=tasks.getBoundingClientRect();
          return {gap:b.top-a.bottom,selected:tasks.getAttribute('aria-current'),indicator:getComputedStyle(document.querySelector('.nav-ind')).display,height:b.height,shadow:getComputedStyle(tasks).boxShadow};});
        assert.ok(m.gap>=3,palette+' sidebar row spacing '+JSON.stringify(m));assert.equal(m.indicator,'none');assert.equal(m.selected,'page');assert.ok(m.height>=34&&m.shadow!=='none');
      }
    }
    assert.equal(writes,0);assert.equal(external,0);assert.ok(listCalls>=4);
    console.log('Reproduced startup quiet-list race, verified successful empty response, same-account refresh draft retention, timeout/retry, exact reordered preview, stale confirmation denial and 18 theme/sidebar checks through real preload and main service.');
    win.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
