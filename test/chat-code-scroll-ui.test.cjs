'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  require('node:test')('real chat code viewports are bounded, independently scrollable and preserve source, focus and scroll', { skip: process.platform !== 'win32' }, () => {
    const tmp = fs.realpathSync(os.tmpdir()), profile = fs.mkdtempSync(path.join(tmp, 'flow-code-scroll-fixture-'));
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    try {
      const result = require('node:child_process').spawnSync(require('electron'), [__filename, profile], { env, encoding: 'utf8', windowsHide:true, timeout: 45000 });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
    } finally {
      if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('flow-code-scroll-fixture-')) {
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
    ipcMain.handle('approval:pending',()=>({ok:true,items:[]}));
    ipcMain.handle('chat:generate-title',()=>({ok:true,title:'Scroll fixture'}));
    const copies=[], downloads=[];
    ipcMain.handle('clipboard:write',(_e,text,revision)=>{assert.equal(revision,1);copies.push(text);return true;});
    ipcMain.handle('chat:download-asset',(_e,request)=>{downloads.push(request);return {ok:true};});
    const requests=[]; let stops=0;
    ipcMain.on('chat:start',(_e, req)=>requests.push(protectedGui.accept(_e,req)));
    ipcMain.on('chat:stop',()=>stops++);
    const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:win});
  await win.loadFile(path.join(root,'index.html'));
    const run=async source=>{try{return await win.webContents.executeJavaScript(source);}catch(err){console.error('Fixture script failed:',source);throw err;}};
    const wait=async source=>{const end=Date.now()+5000;while(!await run(source)){assert.ok(Date.now()<end,source);await delay(15);}};
    const waitRequest=async count=>{const end=Date.now()+5000;while(requests.length<count){assert.ok(Date.now()<end,'chat:start');await delay(10);}return requests[count-1].requestId;};
    const send=(requestId,channel,value)=>protectedGui.send(requestId,channel,value);
    await wait("document.getElementById('aiMagic-chat-input').checkVisibility()");
    assert.equal(await run('loadChatMarkdown().then(value=>!!value)'),true);
    const fence='\x60\x60\x60';
    const lines=Array.from({length:90},(_,i)=>'const line'+i+' = "'+'A'.repeat(200)+'";');
    const source=lines.join('\n');
    const short='const short = 1;';
    const initial=fence+'javascript\n'+lines.slice(0,80).join('\n')+'\n';
    const tail=lines.slice(80).join('\n')+'\n'+fence+'\n\n'+fence+'javascript\n'+short+'\n'+fence+'\n\nInline '+String.fromCharCode(96)+'x'+String.fromCharCode(96)+' and final prose.';
    await run("document.getElementById('aiMagic-chat-input').value='Scroll fixture'; chatSend()");
    const id=await waitRequest(1);
    const conversation=await run('activeConversationId');
    const inspect=`(()=>{const pre=document.querySelector('.aiMagic-code-container > pre'),box=pre.parentElement,fragment=box.closest('.aiMagic-markdown-fragment'),head=box.querySelector('.aiMagic-code-header'),rect=box.getBoundingClientRect(),fr=fragment.getBoundingClientRect(),p=pre.getBoundingClientRect(),h=head.getBoundingClientRect(),style=getComputedStyle(pre);
      return {height:pre.clientHeight,scrollHeight:pre.scrollHeight,width:pre.clientWidth,scrollWidth:pre.scrollWidth,
        top:pre.scrollTop,left:pre.scrollLeft,headerY:h.y,headerBottom:h.bottom,preY:p.y,
        bounded:rect.right<=fr.right+1&&rect.left>=fr.left-1&&p.height<=Math.min(400,innerHeight*.55)+1,overflow:style.overflow,
        chain:style.overscrollBehavior,tab:pre.tabIndex,label:pre.getAttribute('aria-label'),focused:document.activeElement===pre,
        thumb:style.scrollbarColor,outer:document.getElementById('aiMagic-chat-messages').scrollTop};})()`;
    const verify=(v,tag)=>{assert.ok(v.bounded&&v.scrollHeight>v.height&&v.scrollWidth>v.width&&v.overflow==='auto'&&v.chain==='contain'&&v.tab===0&&v.label.includes('code')&&v.thumb!=='auto'&&Math.abs(v.headerBottom-v.preY)<2,tag+': '+JSON.stringify(v));};
    send(id,'chat:chunk',initial);
    await wait("chatStreamEl?.querySelector('.aiMagic-code-container > pre')?.scrollHeight>1000");
    for (const width of [740,480]) {
      win.setContentSize(width,540); await delay(100);
      for (const theme of ['light','dark','system','coatcard-light','coatcard-dark','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']) {
        await run('applyTheme('+JSON.stringify(theme)+')'); await delay(20);
        verify(await run(inspect),width+'/'+theme+'/stream');
      }
    }
    // Focus and scroll the code viewport without changing outer chat scroll.
    const before=await run(inspect);
    await run("(()=>{const pre=document.querySelector('.aiMagic-code-container > pre');pre.focus({preventScroll:true});pre.scrollTop=120;pre.scrollLeft=160;})()");
    const scrolled=await run(inspect);
    assert.equal(scrolled.top,120);assert.equal(scrolled.left,160);
    assert.equal(scrolled.outer,before.outer);assert.equal(scrolled.headerY,before.headerY);assert.ok(scrolled.focused);
    // Appending more streamed source and final highlighting must not reset
    // the user's chosen inner scroll offsets or keyboard focus.
    send(id,'chat:chunk',tail);
    await wait("chatStreamEl?.textContent.includes('final prose')");
    const streamed=await run(inspect);assert.equal(streamed.top,120);assert.equal(streamed.left,160);assert.ok(streamed.focused,JSON.stringify(streamed));
    send(id,'chat:done',initial+tail);
    await wait("!chatStreaming&&document.querySelector('.aiMagic-copy-btn[data-code]')!==null");
    const finalized=await run(inspect);assert.equal(finalized.top,120);assert.equal(finalized.left,160);assert.ok(finalized.focused,JSON.stringify(finalized));
    for (const width of [740,480]) {
      win.setContentSize(width,540); await delay(100);
      for (const theme of ['light','dark','system','coatcard-light','coatcard-dark','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']) {
        await run('applyTheme('+JSON.stringify(theme)+')');await delay(20);
        verify(await run(inspect),width+'/'+theme+'/final');
      }
    }
    const shortState=await run(`(()=>{const pre=document.querySelectorAll('.aiMagic-code-container > pre')[1];return {height:pre.clientHeight,scrollHeight:pre.scrollHeight,inline:document.querySelector('.aiMagic-markdown-fragment p code').textContent,text:pre.textContent};})()`);
    assert.ok(shortState.height<80&&shortState.height===shortState.scrollHeight,JSON.stringify(shortState));
    assert.equal(shortState.inline,'x');assert.equal(shortState.text.trim(),short);
    await run("document.querySelector('.aiMagic-code-container .aiMagic-copy-btn').click()");
    await wait("document.querySelector('.aiMagic-code-container .aiMagic-copy-btn span').textContent==='Copied!'");
    assert.equal(copies.length,1);assert.equal(copies[0].trimEnd(),source);
    await run("document.querySelector('.aiMagic-code-container .aiMagic-download-btn').click()");
    await wait("document.querySelector('.aiMagic-code-container .aiMagic-download-btn').getAttribute('aria-label')==='Code saved'");
    assert.equal(downloads.length,1);assert.equal(downloads[0].content.trimEnd(),source);assert.equal(downloads[0].name,'code.js');
    await run('openConversation('+JSON.stringify(conversation)+')');
    await wait("document.querySelector('.aiMagic-code-container > pre')!==null");
    verify(await run(inspect),'reopened');
    assert.equal(await run("document.querySelector('.aiMagic-code-container > pre').textContent.trimEnd()"),source);
    assert.equal(externalRequests,0);
    win.destroy(); app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1);});
}