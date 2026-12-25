'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  require('node:test')('real chat renderer batches partials, keeps tool history and final rich content, rejects stale chat IPC', { skip: process.platform !== 'win32' }, () => {
    const tmp = fs.realpathSync(os.tmpdir()), profile = fs.mkdtempSync(path.join(tmp, 'flow-stream-fixture-'));
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    try {
      const result = require('node:child_process').spawnSync(require('electron'), [__filename, profile], { env, encoding: 'utf8', windowsHide:true, timeout: 30000 });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
    } finally {
      if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('flow-stream-fixture-')) {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });
} else {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.setPath('userData', process.argv[2]); app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    let externalRequests=0;
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*','https://*/*','ws://*/*','wss://*/*'] }, (_d,reply)=>{externalRequests++;reply({cancel:true});});
    const win = new BrowserWindow({ show: false, width: 740, height: 540, webPreferences: {
      preload: path.join(root,'preload.js'), sandbox:true, contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true,
    }});
    win.webContents.setFrameRate(60);
    win.webContents.on('paint', () => {});
    win.webContents.startPainting();
    const settings={app:{mode:'hold',hotkey:'F23',micDeviceId:'',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    for(const [channel, fn] of Object.entries({
      'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),
      'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
      'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),
      'dictation:status':()=>({state:'hidden'}),'capture:list-windows':()=>({ok:true,items:[]}),
      'tasks:list':()=>({ok:true,items:[]}),
    })) ipcMain.handle(channel,fn);
    const requests=[]; let stops=0;
    ipcMain.on('chat:start',(_e, req)=>requests.push(protectedGui.accept(_e,req)));
    ipcMain.on('chat:stop',()=>stops++);
    const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:win,useHost:req=>req.prompt==='Design a fixture architecture'});
  await win.loadFile(path.join(root,'index.html'));
    const run=source=>win.webContents.executeJavaScript(source);
    const wait=async source=>{const end=Date.now()+5000;while(!await run(source)){assert.ok(Date.now()<end,source);await delay(15);}};
    const waitRequest=async count=>{const end=Date.now()+5000;while(requests.length<count){assert.ok(Date.now()<end,'chat:start');await delay(10);}return requests[count-1].requestId;};
    const send=(requestId,channel,value)=>protectedGui.send(requestId,channel,value);
    await wait("document.getElementById('aiMagic-chat-input').checkVisibility()");
    assert.equal(await run('loadChatMarkdown().then(value=>!!value)'),true);
    await run(`window.rowPaints=[]; { const previous=AimagicActivity.ActivityView.prototype._paintRows;
      AimagicActivity.ActivityView.prototype._paintRows=function(snapshot, finished, start=0,end=snapshot.steps.length){ rowPaints.push({n:end-start,finished}); return previous.call(this,snapshot,finished,start,end); }}
      document.getElementById('aiMagic-chat-input').value='Fixture history title'; chatSend()`);
    const first=await waitRequest(1);const firstConversation=await run("activeConversationId");
    const fence='\x60\x60\x60';
    const early='FIRST_VISIBLE\n\n'+fence+'javascript\nconst sample = 1;\n'+fence+'\n\n![Fixture image](https://fixture.invalid/image.png)';
    // Exact screenshot state: a model-bound request is pending and no real
    // tool or skill receipt exists. Disclosure is accessible, no phantom count.
    await run("applyTheme('light')");
    await wait("document.querySelector('.wl-head').checkVisibility()");
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-expanded')"),'false');
    assert.equal(await run("document.querySelector('.wl-step')===null"),true);
    await run("document.querySelector('.wl-head').click()");
    await wait("document.querySelector('.wl-empty').checkVisibility() && document.querySelector('.wl-panel').getBoundingClientRect().height>0");
    assert.match(await run("document.querySelector('.wl-empty').textContent"),/No tool calls or skills reported yet/);
    // Deliver through the same real request batcher + telemetry + skill registry
    // used by main; no hand-crafted skill event or inferred provider use.
    const {createChatEventBatcher}=require('../chat-event-batcher');const {createChatPerformance}=require('../chat-performance');const {createSkills,createSkillReceiptTracker}=require('./support/skill-fixture.cjs');
    const batch=createChatEventBatcher({emit:(channel,value)=>send(first,channel,value)});
    const telemetry=createChatPerformance({emit:batch.send,now:()=>clock});let clock=0;
    const r=createSkills({getAccount:()=> 'fixture',isSignedIn:()=>true,store:{read:()=>({})}});
    const tracker=createSkillReceiptTracker((id,name)=>telemetry.appliedSkill(id,name));const guidance=tracker.remember(r.guidanceDetails('Create a PPT about Java','pptx'));
    const ticket=tracker.prepare(guidance),proof={runId:require('crypto').randomUUID(),attemptId:require('crypto').randomUUID(),requestId:require('crypto').randomUUID(),mode:'chat',stage:'execution',state:'completed'};assert.equal(tracker.observe(ticket,proof),true);assert.equal(tracker.observe(ticket,proof),false);
    await wait("document.querySelector('.wl-step[data-kind=skill]')!==null&&document.querySelector('.wl-panel').getBoundingClientRect().height>0");
    assert.equal(await run("document.querySelector('.wl-empty').hidden"),true);
    assert.match(await run("Array.from(document.querySelectorAll('.wl-step[data-kind=skill]'),e=>e.textContent).join(' | ')"),/Skill selected: PowerPoint/);
    assert.match(await run("Array.from(document.querySelectorAll('.wl-step[data-kind=skill]'),e=>e.textContent).join(' | ')"),/Skill selected: Visual Presentation/);
    let endTool;const waiting=telemetry.trackTool('Fixture action 0',()=>new Promise(resolve=>endTool=resolve));
    await wait("document.querySelector('.wl-step[data-status=active]')!==null");
    assert.match(await run("document.querySelector('.wl-step[data-status=active]').textContent"),/Fixture action 0/);
    clock=1200;endTool({status:'failed'});await waiting;
    batch.send('chat:chunk',early);

    for (const message of ['Preparing your request','Requesting an answer','Writing the response']) send(first,'chat:activity',{message});
    for(let i=1;i<20;i++) {
      send(first,'chat:tool-activity',{id:'tool'+i,label:'Fixture action '+i,phase:'start'});
      send(first,'chat:tool-activity',{id:'tool'+i,label:'Fixture action '+i,phase:'finish',status:i===0?'failed':i===1?'unknown':'done',durationMs:1200+i});
    }
    send(first,'chat:tool-activity',{id:'tool-1',label:'Duplicate',phase:'start'});
    send(first,'chat:tool-activity',{id:'tool-1',label:'Duplicate',phase:'finish',status:'done',durationMs:9000});
    await wait("chatStreamEl?.textContent.includes('FIRST_VISIBLE')");
    assert.equal(await run("chatStreamEl.querySelector('.aiMagic-image-fallback')!==null"),true);
    assert.equal(await run("chatStreamEl.querySelector('.aiMagic-download-btn')===null"),true);
    assert.equal(externalRequests,0);
    await wait("chatActivityView?.model.steps.length===22 && chatActivityView?.model.steps[21]?.status==='done'");
    assert.equal(await run("rowPaints.filter(x=>!x.finished).every(x=>x.n<=1)"),true);
    const final=early+'\n\nFINAL_VISIBLE';
    send(first,'chat:chunk','\n\nFINAL_VISIBLE');
    send(first,'chat:metrics',{outputTokens:160,elapsedMs:2000,tokensPerSecond:80});
    send(first,'chat:done',final);
    await wait("!chatStreaming && document.getElementById('aiMagic-chat-messages').textContent.includes('FINAL_VISIBLE')");
    assert.equal(await run("document.querySelector('.aiMagic-download-btn')!==null"),true);
    assert.equal(await run("document.querySelector('.aiMagic-markdown-fragment .hljs-keyword')!==null"),true);
    assert.equal(await run("document.querySelector('.wl').dataset.state"),'done');
    assert.equal(await run("document.querySelectorAll('.wl-step').length"),22);
    assert.equal(await run("document.querySelector('.wl-metric').textContent"),'80 tokens/s');
    assert.equal(await run("document.querySelectorAll('.wl-step[data-kind=skill]').length"),2);
    assert.equal(await run("document.querySelector('.wl-step[data-kind=skill] .wl-step-time').textContent"),'');
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-label').includes('2 skills')"),true);
    assert.equal(await run("document.querySelector('.wl-step[data-status=failed] .wl-step-time').textContent"),'1s');
    assert.equal(await run("document.querySelector('.wl-step[data-status=unknown] .wl-step-time').textContent.includes('Unconfirmed')"),true);
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-label').includes('20 tool calls')"),true);
    assert.equal(await run("!document.querySelector('.wl').textContent.includes('Preparing your request')"),true);
    assert.equal(await run("!document.querySelector('.wl').textContent.includes('Duplicate')"),true);
    assert.equal(await run("chatHistory.at(-1).activity.v"),2);
    assert.equal(await run(`(() => { const view=document.querySelector('.wl-tools'); const button=view.querySelector('.wl-head'); button.focus();const wasOpen=button.getAttribute('aria-expanded')==='true';button.click();const collapsed=view.querySelector('.wl-panel').inert;button.click();return wasOpen&&collapsed&&button.getAttribute('aria-expanded')==='true'&&!view.querySelector('.wl-panel').inert; })()`),true);
    for (const theme of ['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']) {
      // Theme switching invalidates styles and can cross an Electron paint boundary.
      // Do not sample the token and metric in the same task as the theme change.
      await run(`applyTheme(${JSON.stringify(theme)})`);
      const themeState=theme==='system'?':root:not(.theme-dark):not(.theme-light):not([data-palette])':theme==='dark'||theme==='light'?':root.theme-'+theme+':not([data-palette])':':root[data-palette="'+theme+'"]';
      const inspect=`(() => {
        const metric=document.querySelector('.wl-tools .wl-metric'),timer=document.querySelector('.wl-tools .wl-elapsed');
        const sample=document.createElement('span'); sample.style.color='var(--ink-2)'; metric.parentElement.append(sample);
        const result={actual:getComputedStyle(metric).color,expected:getComputedStyle(sample).color,
          visible:metric.checkVisibility(),timer:getComputedStyle(timer).color,timerVisible:timer.checkVisibility(),theme:!!document.querySelector(${JSON.stringify(themeState)})};
        sample.remove(); return result;
      })()`;
      const deadline=Date.now()+5000;
      let result;
      do {
        await delay(20);
        result=await run(inspect);
        if(result.theme && result.visible && result.timerVisible && result.timer===result.expected && result.actual===result.expected) break;
      } while(Date.now()<deadline);
      assert.ok(result.theme && result.visible && result.timerVisible && result.timer===result.expected && result.actual===result.expected,theme+': '+JSON.stringify(result));
    }
    // Real narrow window: the right-aligned clock remains visible even with a
    // long multi-skill/tool summary; narrow text may ellipsize, timer may not.
    win.setContentSize(480,540);
    await wait("window.innerWidth<650");
    const bounds=await run(`(()=>{const row=document.querySelector('.wl-status-row'),head=row.querySelector('.wl-head'),timer=row.querySelector('.wl-elapsed'),r=row.getBoundingClientRect(),h=head.getBoundingClientRect(),t=timer.getBoundingClientRect();return {clockVisible:timer.checkVisibility(),onRight:t.left>=h.right-1,inside:t.right<=r.right+1,nonWrap:getComputedStyle(timer).whiteSpace==='nowrap',anim:getComputedStyle(timer).animationName};})()`);
    assert.ok(bounds.clockVisible&&bounds.onRight&&bounds.inside&&bounds.nonWrap&&bounds.anim==='none',JSON.stringify(bounds));
    win.setContentSize(740,540);
    await run("applyTheme('dark')");
    await run("openConversation(activeConversationId)");
    assert.equal(await run("document.querySelectorAll('.wl-step').length"),22);
    assert.equal(await run("document.querySelector('.wl-metric').textContent"),'80 tokens/s');
    assert.equal(await run("document.querySelectorAll('.wl-step[data-kind=skill]').length"),2);
    assert.equal(await run("document.querySelector('.wl-step[data-kind=skill] .wl-step-time').textContent"),'');
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-label').includes('2 skills')"),true);
    assert.equal(await run("document.getElementById('chat-history-list').querySelector('.chat-history-open')===null"),true);
    await run("navigateToPage('chat-history')");
    await wait("document.getElementById('chat-history-list').textContent.includes('Fixture history title')");
    await run("document.getElementById('chat-history-search').value='NO_FIXTURE_MATCH';document.getElementById('chat-history-search').dispatchEvent(new Event('input'))");
    assert.equal(await run("document.getElementById('chat-history-list').textContent.includes('No matching conversations')"),true);

    await run("startNewChat();document.getElementById('aiMagic-chat-input').value='Second fixture';chatSend()");
    const second=await waitRequest(2);
    send(second,'chat:chunk','SECOND_PARTIAL');
    send(second,'chat:tool-activity',{id:'pending',label:'Pending tool',phase:'start'});
    send(second,'chat:metrics',{outputTokens:40,elapsedMs:1000,tokensPerSecond:40});
    await wait("chatStreamEl?.textContent.includes('SECOND_PARTIAL')");
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-expanded')"),'true');
    send(second,'chat:chunk','-STOP_BUFFER');
    await run("document.getElementById('aiMagic-chat-stop-btn').click()");
    send(second,'chat:done',null);
    await wait("!chatStreaming");
    assert.equal(await run("document.getElementById('aiMagic-chat-messages').textContent.includes('SECOND_PARTIAL-STOP_BUFFER')"),true);
    assert.equal(await run("document.querySelector('.wl').dataset.state"),'cancelled');
    assert.equal(await run("document.querySelector('.wl-step').dataset.status"),'cancelled');
    assert.equal(await run("document.querySelector('.wl-metric').hidden"),true);
    assert.ok(stops>=1);
    await run("startNewChat();document.getElementById('aiMagic-chat-input').value='Third fixture';chatSend()");
    const third=await waitRequest(3);
    await wait("document.querySelector('.wl-elapsed').checkVisibility()");
    assert.equal(await run("document.querySelector('.wl-head').checkVisibility()&&!document.querySelector('.wl-head').disabled"),true);
    assert.equal(await run("document.querySelector('.wl-elapsed').textContent"),'<1s');
    await wait("document.querySelector('.wl-elapsed').textContent !== '<1s'");
    const zeroTimer=await run("document.querySelector('.wl-elapsed').textContent");
    assert.equal(await run("document.querySelectorAll('.wl-step').length"),0);
    send(second,'chat:chunk','STALE_PRIVATE_DATA');
    send(second,'chat:done','STALE_FINAL');
    send(second,'chat:tool-activity',{id:'stale',label:'STALE_TOOL',phase:'start'});
    send(second,'chat:metrics',{outputTokens:333,elapsedMs:1000,tokensPerSecond:333});
    send(third,'chat:activity',{message:'Preparing your request'});
    send(third,'chat:chunk','THIRD_VISIBLE');
    await wait("chatStreamEl?.textContent.includes('THIRD_VISIBLE')");
    assert.equal(await run("document.querySelector('.wl-elapsed').checkVisibility()"),true);
    // The renderer's transient clock includes client-side time that the
    // authoritative main activity receipt does not. Force a clear boundary
    // instead of relying on scheduler jitter crossing a rounded second.
    await run("chatActivityView.model.startedAt -= 5000");
    send(third,'chat:done','THIRD_VISIBLE');
    await wait("!chatStreaming && document.getElementById('aiMagic-chat-messages').textContent.includes('THIRD_VISIBLE')");
    await delay(120);
    assert.equal(await run("!document.getElementById('aiMagic-chat-messages').textContent.includes('STALE')"),true);
    assert.equal(await run("document.querySelector('.wl-tools').hidden"),false);
    const endedTimer=await run("document.querySelector('.wl-elapsed').textContent");assert.ok(endedTimer&&endedTimer!=='<1s'&&zeroTimer!=='<1s');
    assert.ok(await run("chatHistory.at(-1).activity.elapsedMs>=1000"));
    assert.equal(endedTimer,await run("AimagicActivity.formatDuration(chatHistory.at(-1).activity.elapsedMs)"),'completed card must immediately show the authoritative main activity receipt');
    await delay(1100);assert.equal(await run("document.querySelector('.wl-elapsed').textContent"),endedTimer);
    await run("openConversation(activeConversationId)");assert.equal(await run("document.querySelector('.wl-elapsed').textContent"),endedTimer);
    assert.equal(await run("document.querySelectorAll('.wl-step').length"),0);
    await run("startNewChat();document.getElementById('aiMagic-chat-input').value='Fourth fixture';chatSend()");
    const fourth=await waitRequest(4);
    send(fourth,'chat:tool-activity',{id:'skill-pdf',kind:'skill',label:'Skill selected: PDF',phase:'finish',status:'done'});
    await wait("document.querySelector('.wl-step[data-kind=skill]')!==null");
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-expanded')"),'true');
    await wait("document.querySelector('.wl-elapsed').textContent !== '<1s'");
    assert.ok(await run("document.querySelector('.wl-elapsed').getBoundingClientRect().right>document.querySelector('.wl-head').getBoundingClientRect().right"));
    assert.equal(await run("document.querySelector('.wl-step[data-kind=skill] .wl-step-time').textContent"),'');
    await run("document.querySelector('.wl-head').click()");
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-expanded')"),'false');
    send(fourth,'chat:chunk','FOURTH_VISIBLE');
    send(fourth,'chat:metrics',{outputTokens:45,elapsedMs:1500,tokensPerSecond:30});
    send(fourth,'chat:done','FOURTH_VISIBLE');
    await wait("!chatStreaming && document.querySelector('.wl-metric').textContent==='30 tokens/s'");
    assert.equal(await run("document.querySelector('.wl-head').hidden"),false);
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-expanded')"),'false','authoritative repaint preserves deliberate collapse');
    assert.equal(await run("document.querySelectorAll('.wl-step').length"),1);
    assert.ok(await run("document.querySelector('.wl-head').getAttribute('aria-label').includes('Skill selected: PDF')&&!document.querySelector('.wl-head').getAttribute('aria-label').includes('tool call')"));
    await run("openConversation(activeConversationId)");
    assert.equal(await run("document.querySelector('.wl-metric').textContent"),'30 tokens/s');
    assert.equal(await run("document.querySelector('.wl-head').hidden"),false);
    await run("startNewChat();document.getElementById('aiMagic-chat-input').value='Safe retry fixture';chatSend()");
    const safeError=await waitRequest(5);
    await run("chatActivityView.model.startedAt -= 5000");
    send(safeError,'chat:error',{message:'No complete answer.',retrySafe:true});
    await wait("!chatStreaming && document.getElementById('aiMagic-chat-input').value==='Safe retry fixture'");
    assert.equal(await run("document.querySelector('.aiMagic-error').textContent.includes('press Enter')"),true);
    assert.equal(await run("document.querySelector('.wl-elapsed').textContent"),await run("AimagicActivity.formatDuration(chatHistory.at(-1).activity.elapsedMs)"),'error card obeys exact main receipt');
    await run("startNewChat();document.getElementById('aiMagic-chat-input').value='Uncertain write fixture';chatSend()");
    const riskyError=await waitRequest(6);
    send(riskyError,'chat:error',{message:'Check earlier app actions before retrying.',retrySafe:false});
    await wait("!chatStreaming && document.querySelector('.aiMagic-error')!==null");
    assert.equal(await run("document.getElementById('aiMagic-chat-input').value"),'');
    assert.equal(await run("!document.querySelector('.aiMagic-error').textContent.includes('press Enter')"),true);
    assert.equal(await run("chatHistory.at(-2).text"),'Uncertain write fixture');
    assert.equal(await run("chatHistory.at(-1).text"),'Check earlier app actions before retrying.');
    // A partial answer is kept, and Continue is only dispatched by an explicit send.
    await run("startNewChat();document.getElementById('aiMagic-chat-input').value='Design a fixture architecture';chatSend()");
    const partialError=await waitRequest(7);
    send(partialError,'chat:chunk','FIRST_RELIABLE_SECTION');
    await wait("chatStreamEl?.textContent.includes('FIRST_RELIABLE_SECTION')");
    send(partialError,'chat:error',{message:'The stream stopped before confirmation.',retrySafe:true,resumeSafe:true});
    await wait("!chatStreaming");assert.equal(await run("document.getElementById('aiMagic-chat-input').value"),'','unconfirmed host outcome never automatically primes an action');
    assert.ok(await run("chatHistory.at(-1).text.includes('FIRST_RELIABLE_SECTION')"));
    assert.equal(requests.length,7);
    assert.equal(await run("document.querySelector('.aiMagic-error').textContent.includes('Partial response, not confirmed complete')"),true);assert.equal(await run("document.querySelector('.aiMagic-error').textContent.includes('Press Enter')"),false);
    await run("document.getElementById('aiMagic-chat-input').value='Continue';chatSend()");const resume=await waitRequest(8);
    assert.notEqual(resume,partialError);assert.equal(requests[7].prompt,'Continue');
    assert.equal(requests[7].history,undefined,'renderer cannot supply provider history');assert.ok(protectedGui.read(requests[7].conversationId).messages.some(t=>t.role==='model'&&t.text.includes('FIRST_RELIABLE_SECTION')),'confirmed partial preserved by host');
    send(resume,'chat:chunk','RESUMED_SECTION');send(resume,'chat:done','RESUMED_SECTION');
    await wait("!chatStreaming&&document.getElementById('aiMagic-chat-messages').textContent.includes('RESUMED_SECTION')");
    assert.ok(await run("document.getElementById('aiMagic-chat-messages').textContent.includes('FIRST_RELIABLE_SECTION')"));
    await run("startNewChat();document.getElementById('aiMagic-chat-input').value='Missing activity receipt fixture';chatSend()");
    const absent=await waitRequest(9);
    protectedGui.activeRuns.get(absent).activity.toJSON=()=>null;
    send(absent,'chat:chunk','NO_ACTIVITY_RECEIPT');send(absent,'chat:done','NO_ACTIVITY_RECEIPT');
    await wait("!chatStreaming && document.getElementById('aiMagic-chat-messages').textContent.includes('NO_ACTIVITY_RECEIPT')");
    assert.equal(await run("document.querySelector('.wl')===null"),true,'missing authoritative activity removes provisional card');
    await run("openConversation(activeConversationId)");assert.equal(await run("document.querySelector('.wl')===null"),true);
    await run("startNewChat();chatAppendBubble('model','Legacy fixture',false,[],null,{v:1,outcome:'done',ms:2000,steps:[{label:'Preparing your request',ms:2000,status:'done'}]})");
    assert.equal(await run("document.querySelector('.wl')===null"),true);
    await win.loadFile(path.join(root,'index.html'));await wait("historyReady&&privateHistoryReadable&&document.getElementById('aiMagic-chat-input').checkVisibility()");
    await run('openConversation('+JSON.stringify(firstConversation)+')');await wait("document.querySelectorAll('.wl-step').length===22");
    assert.equal(await run("document.querySelector('.wl-head').getAttribute('aria-expanded')"),'true');assert.equal(await run("document.querySelector('.wl-metric').textContent"),'80 tokens/s');assert.ok(await run("document.querySelector('.wl-elapsed').checkVisibility()"));
    win.destroy(); app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1);});
}
