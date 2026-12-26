'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('actual chat actions and connected-app refresh controls preserve scoped copy, playback and authorization gates',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-read-aloud-fixture-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);
    } finally {
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-read-aloud-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
    const root=path.resolve(__dirname,'..'),profile=process.argv[2],writes=[],dialogs=[];
    const win=new BrowserWindow({show:false,width:760,height:540,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    const state={authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'};
    const settings={app:{mode:'hold',hotkey:'F23',micDeviceId:'',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    let refreshed=false,refreshFailed=false;const appCalls=[],connectCalls=[],statusCalls=[],resumeCalls=[];
    const catalogue=()=>[
      {slug:'gmail',name:'Gmail',connected:false,connectionState:'unknown',connectReady:false,connectBlockReason:'authorization_not_configured',connectionAttempt:{state:'verified_active',handle:'old-gmail-attempt',message:'Connection verified. Refresh your apps.'},connectionNote:'Connection could not be uniquely verified. If multiple accounts are linked, check connected apps.'},
      {slug:'slack',name:'Slack',connected:false,connectionState:'disconnected',connectReady:false,connectBlockReason:'authorization_not_configured'},
      {slug:'notion',name:'Notion',connected:false,connectionState:refreshed?'disconnected':'unknown',connectReady:true},
      {slug:'googlecalendar',name:'Calendar',connected:true,connectionState:'connected',connectionLabel:'123abc',disabled:true},
      {slug:'github',name:'GitHub',connected:false,connectionState:'pending',connectReady:true,connectionAttempt:{state:'awaiting_authorization',handle:'pending-github-handle',message:'Complete browser authorization.'}},
      {slug:'googledrive',name:'Drive',connected:false,connectionState:'pending',connectReady:true,connectionAttempt:{state:'paused',handle:'paused-drive-handle',message:'Authorization paused.'}}
    ];
    const handlers={
      'auth:session-status':()=>state,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
      'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),
      'dictation:status':()=>({state:'hidden'}),'capture:list-windows':()=>({ok:true,items:[]}),
      'apps:list':(_event,p)=>{assert.equal(p.ownerRevision,1);appCalls.push(p);if(p.refresh===true)refreshed=true;return refreshFailed?{ok:false,error:'Provider status unavailable'}:{ok:true,items:catalogue(),cursor:null};},
      'apps:capabilities':(_event,p)=>{assert.equal(p.ownerRevision,1);return {ok:true,version:1,readOnlyConnect:false,toolkits:[],capabilities:{readOnlyConnect:false,reconnect:false,disconnect:false,cloudWrites:false,gmailDraft:false,gmailSend:false},unsupportedReasons:{readOnlyConnect:'Enable server verifier to connect apps.',reconnect:'Reconnect is not enabled yet.',disconnect:'Disconnect requires independent review.',cloudWrites:'Write actions require independent review.',gmailDraft:'Gmail drafts require independent review.',gmailSend:'Gmail send requires independent review.'}};},
      'apps:featured':()=>({ok:true,items:[{slug:'gmail',name:'Gmail',connected:true,connectionState:'connected',connectReady:true}]}),
      'apps:connection-status':(_e,p)=>{assert.equal(p.ownerRevision,1);statusCalls.push(p.handle);return {ok:true,state:'awaiting_authorization',handle:p.handle,message:'Pending exact authorization.'};},
      'apps:connection-resume':(_e,p)=>{assert.equal(p.ownerRevision,1);resumeCalls.push(p.handle);return {ok:true,state:'awaiting_authorization',handle:p.handle,message:'Resumed exact authorization.'};},
      'apps:connect':(_e,p)=>{assert.equal(p.ownerRevision,1);connectCalls.push(p.slug);return {ok:true,state:'not_run',message:'Synthetic authorized check did not start.'};},
    };
    for(const [channel,fn]of Object.entries(handlers))ipcMain.handle(channel,fn);
    const calls=[],copies=[];
    ipcMain.handle('clipboard:write',(_e,text,revision)=>{assert.equal(revision,state.privateStorageRevision);copies.push(text);return true;});
    let current;
    const {createReadAloud}=require('../flow-read-aloud');
    const read=createReadAloud({getEngine:()=>({
      speakQuickAskAnswer:(text,done)=>{calls.push(text);current=done;return true;},
      stopQuickAskSpeech:()=>{calls.push('STOP');},
    })});
    ipcMain.handle('chat:read-aloud',(e,req)=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame&&req.ownerRevision===state.privateStorageRevision&&read.start('chat',req.text,error=>win.webContents.send('chat:read-aloud-ended',{id:req.id,...(error&&{error})})));
    ipcMain.handle('chat:stop-read-aloud',e=>e.sender===win.webContents&&read.stop('chat'));
    await win.loadFile(path.join(root,'index.html'));
    const run=src=>win.webContents.executeJavaScript(src);
    const wait=async src=>{const until=Date.now()+10000;while(!await run(src)){assert.ok(Date.now()<until,src);await delay(40)}};
    await wait("document.getElementById('aiMagic-chat-input').checkVisibility()");
    const prompt='My exact prompt\nwith **second line** and  two spaces.';
    await run('chatAppendBubble("user",'+JSON.stringify(prompt)+',false)');
    await run("chatAppendBubble('assistant','Test spoken answer',false)");
    // Simulate private/render-only metadata in the message content; it must not
    // be copied or read aloud as part of either original public text.
    await run("for(const row of document.querySelectorAll('.aiMagic-chat-message')){const metadata=document.createElement('small');metadata.textContent='UI metadata only';row.querySelector('.aiMagic-chat-message-content').append(metadata);}");
    const info=()=>run(`(()=>[...document.querySelectorAll('.aiMagic-chat-message')].map(row=>{const bubble=row.querySelector(':scope > .aiMagic-chat-message-content'),bar=row.querySelector(':scope > .aiMagic-msg-actions'),r=bar.getBoundingClientRect(),b=bubble.getBoundingClientRect();return {after:bar.previousElementSibling===bubble,y:r.top,bottom:b.bottom,aligned:row.classList.contains('user')?Math.abs(r.right-b.right)<2:Math.abs(r.left-b.left)<2,count:row.querySelectorAll('.aiMagic-msg-actions').length,copy:bar.querySelector('[data-copy-message]')?.getAttribute('aria-label'),copyMarker:bar.querySelector('[data-copy-message]')?.dataset.copyMessage,speech:!!bar.querySelector('[data-speak-message]'),opacity:getComputedStyle(bar).opacity};}))()`);
    for(const width of [760,480])for(const theme of ['light','dark']){win.setSize(width,540);await run('applyTheme('+JSON.stringify(theme)+')');await delay(80);const rows=await info();assert.equal(rows.length,2);for(const row of rows){assert.ok(row.after&&row.y>=row.bottom-1&&row.aligned&&row.count===1&&row.copyMarker==='1'&&Number(row.opacity)>0,JSON.stringify(row));}assert.equal(rows[0].copy,'Copy user message');assert.equal(rows[0].speech,false);assert.equal(rows[1].copy,'Copy assistant response');assert.equal(rows[1].speech,true);}
    await run("document.querySelector('.aiMagic-chat-message.user [data-copy-message]').click()");
    for(let i=0;i<40&&copies.length<1;i++)await delay(25);
    await run("document.querySelector('.aiMagic-chat-message.ai [data-copy-message]').click()");
    for(let i=0;i<40&&copies.length<2;i++)await delay(25);
    assert.deepEqual(copies,[prompt,'Test spoken answer']);
    await run("appendChatMessageActions(document.querySelector('.aiMagic-chat-message.ai'),'Test spoken answer','model')");
    assert.equal(await run("document.querySelector('.aiMagic-chat-message.ai').querySelectorAll('.aiMagic-msg-actions').length"),1);
    const btn="document.querySelector('.aiMagic-msg-action-btn[data-speak-message]')";
    await wait(btn+"!==null");
    assert.equal(await run(btn+".getAttribute('aria-label')"),'Read aloud');
    await run(btn+".click()");
    await wait(btn+".getAttribute('aria-pressed')==='true'");
    for(let i=0;i<40&&!calls.length;i++)await delay(25);
    assert.deepEqual(calls,['Test spoken answer']);
    await run(btn+".click()");
    await wait(btn+".getAttribute('aria-pressed')==='false'");
    for(let i=0;i<40&&calls.length<2;i++)await delay(25);
    assert.deepEqual(calls,['Test spoken answer','STOP']);
    await run(btn+".click()");
    for(let i=0;i<40&&calls.length<3;i++)await delay(25);
    assert.equal(calls.length,3);current();
    await wait(btn+".getAttribute('aria-pressed')==='false'");
    await run("window.ttsFailure='';window.showFlowError=message=>window.ttsFailure=message;true");
    await run(btn+".click()");
    for(let i=0;i<40&&calls.length<4;i++)await delay(25);
    current('unavailable');
    await wait("window.ttsFailure.includes('Natural voice is unavailable')");
    await wait(btn+".getAttribute('aria-pressed')==='false'");
    await run("document.getElementById('composer-apps').click()");
    await wait("document.getElementById('apps-all').textContent.includes('Gmail')&&document.getElementById('page-apps').checkVisibility()");
    const row=name=>"(()=>[...document.querySelectorAll('#apps-all .flow-app-row')].find(r=>r.querySelector('.flow-app-name').textContent==="+JSON.stringify(name)+"))()";
    const inspect=(name)=>run("(()=>{const r="+row(name)+";return {text:r.textContent,buttons:[...r.querySelectorAll('button')].map(b=>b.textContent),disabled:[...r.querySelectorAll('button')].filter(b=>b.disabled).map(b=>b.textContent),refresh:[...r.querySelectorAll('button')].find(b=>b.textContent==='Refresh')?.getAttribute('aria-label'),overflow:r.scrollWidth>r.clientWidth+1};})()");
    let gmail=await inspect('Gmail');assert.ok(gmail.text.includes('Connection unverified')&&gmail.text.includes('New connections are unavailable on this build')&&gmail.text.includes('multiple accounts are linked'));assert.ok(!gmail.text.includes('Connection verified. Refresh your apps.'));assert.deepEqual(gmail.buttons,['Connect','Refresh']);assert.deepEqual(gmail.disabled,['Connect']);assert.equal(gmail.refresh,'Refresh Gmail connection status');assert.equal(gmail.overflow,false);
    await wait("document.getElementById('apps-capabilities')?.checkVisibility()");
    const capText=await run("document.getElementById('apps-capabilities').textContent");
    for(const phrase of ['Reconnect is not enabled yet.','Disconnect requires independent review.','Write actions require independent review.','Gmail drafts require independent review.','Gmail send requires independent review.'])assert.ok(capText.includes(phrase),phrase);
    assert.equal(await run("document.getElementById('apps-connected').textContent.includes('Gmail')"),false);
    assert.deepEqual((await inspect('Slack')).buttons,['Connect','Refresh']);assert.ok((await inspect('Slack')).text.includes('Not connected'));assert.deepEqual((await inspect('Notion')).disabled,['Connect']);
    const calendar=await inspect('Calendar');assert.deepEqual(calendar.buttons,['Disconnect','Refresh']);assert.deepEqual(calendar.disabled,['Disconnect']);assert.ok(calendar.text.includes('Local access is restricted by app policy.')&&!calendar.text.includes('turned off in Flow'));
    assert.deepEqual((await inspect('GitHub')).disabled,['Connect']);assert.deepEqual((await inspect('Drive')).disabled,['Connect']);
    const clickRefresh=name=>run(row(name)+".querySelector('button[aria-label^=Refresh]').click()");
    await clickRefresh('GitHub');await wait("document.getElementById('apps-msg').textContent.includes('Pending exact authorization.')");assert.deepEqual(statusCalls,['pending-github-handle']);
    await clickRefresh('Drive');await wait("document.getElementById('apps-msg').textContent.includes('Resumed exact authorization.')");assert.deepEqual(resumeCalls,['paused-drive-handle']);await run('stopAttemptWatch()');
    const beforeRefresh=appCalls.length;
    await clickRefresh('Gmail');
    await wait("document.getElementById('apps-msg').textContent.includes('Unverified connections still need verification')");
    assert.ok(appCalls.length>beforeRefresh&&appCalls.at(-1).refresh===true);
    assert.deepEqual((await inspect('Gmail')).disabled,['Connect']);assert.deepEqual((await inspect('Notion')).buttons,['Connect','Refresh']);assert.deepEqual((await inspect('Notion')).disabled,[]);assert.deepEqual(connectCalls,[]);
    await run(row('Notion')+".querySelector('button').click()");
    for(let i=0;i<40&&connectCalls.length<1;i++)await delay(25);
    assert.deepEqual(connectCalls,['notion']);
    await wait("document.getElementById('apps-msg').textContent.includes('Synthetic authorized check did not start')");
    refreshFailed=true;
    await clickRefresh('Slack');
    await wait("document.getElementById('apps-msg').textContent.includes('Provider status unavailable')");
    assert.equal(await run("document.getElementById('apps-connected').textContent.includes('Calendar')"),false);
    assert.ok((await inspect('Calendar')).text.includes('Connection unverified'));
    assert.deepEqual((await inspect('Notion')).buttons,['Connect','Refresh']);assert.deepEqual((await inspect('Notion')).disabled,['Connect']);assert.deepEqual(connectCalls,['notion']);
    win.destroy();app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1)});
}
