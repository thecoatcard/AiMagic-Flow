'use strict';
// Layout fixture exercising the real packaged renderer and preloads, with no network,
// account, live microphone, data access, or external actions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
if (!process.versions.electron) {
  require('node:test')('desktop visual polish retains nine palettes, focus, contrast and compact/large composer', {skip: process.platform !== 'win32'}, () => {
    const temp = fs.realpathSync(os.tmpdir()), profile = fs.mkdtempSync(path.join(temp, 'flow-polish-fixture-'));
    const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
    try {
      const result = require('node:child_process').spawnSync(require('electron'), [__filename, profile], {env, encoding:'utf8', windowsHide:true, timeout:90000});
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
      console.log(result.stdout);
    } finally {
      if (path.dirname(fs.realpathSync(profile)) === temp && path.basename(profile).startsWith('flow-polish-fixture-'))
        fs.rmSync(profile, {recursive:true, force:true, maxRetries:5});
    }
  });
} else {
  const {app, BrowserWindow, ipcMain, session} = require('electron');
  app.setPath('userData', process.argv[2]);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.whenReady().then(async () => {
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_w,_p,reply) => reply(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    let external=0;
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']}, (_d,reply)=>{external++;reply({cancel:true});});
    const root=path.resolve(__dirname,'..');
    const win=new BrowserWindow({show:false,width:1100,height:800,useContentSize:true,
      webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
    const state={authenticated:true,phase:'authenticated',email:'preview@example.invalid',user:{accountId:'fixture-preview'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'};
    const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    const calls=[];
    const handlers={
      'auth:session-status':()=>state,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:[]}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
      'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),
      'approval:auto-status':()=>({ok:true,available:true,enabled:false,expiresAt:null}),
      'apps:list':()=>({ok:true,items:[{slug:'gmail',name:'Gmail',connected:true,connectionState:'connected',connectionLabel:'a1b2c3',disconnectMarker:'a'.repeat(64)},{slug:'googledrive',name:'Google Drive',connected:true,connectionState:'connected',connectionLabel:'d4e5f6',disconnectMarker:'b'.repeat(64)}],cursor:null}),
      'apps:featured':()=>({ok:true,items:[{slug:'slack',name:'Slack',connected:false,connectionState:'disconnected'},{slug:'notion',name:'Notion',connected:false,connectionState:'disconnected'}]}),
      'dictation:status':()=>({state:'hidden'}),
    };
    for(const [channel,handler] of Object.entries(handlers))ipcMain.handle(channel,(_e,...args)=>{calls.push(channel);return handler(...args);});
    let request;
    ipcMain.on('chat:start',(_e,p)=>{request=protectedGui.accept(_e,p)});
    const run=fn=>win.webContents.executeJavaScript('('+fn.toString()+')()');
    const waitFor=async fn=>{const end=Date.now()+8000;while(!await run(fn)){assert.ok(Date.now()<end,'Timed out: '+fn);await delay(20)}};
    const errors=[];
    win.webContents.on('console-message',({level,message})=>{if(level==='error')errors.push(message)});
    const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:win,getStatus:()=>state});
  await win.loadFile(path.join(root,'index.html'));
    await waitFor(()=>document.getElementById('aiMagic-chat-input').checkVisibility()&&!document.getElementById('auth-gate').checkVisibility());
    await waitFor(()=>document.getElementById('aiMagic-live-voice-btn').checkVisibility());
    await run(()=>{const i=document.getElementById('aiMagic-chat-input');i.value='Summarize the release checklist';i.dispatchEvent(new Event('input'));document.getElementById('aiMagic-chat-send-btn').click();});
    const deadline=Date.now()+5000;while(!request){assert.ok(Date.now()<deadline,'No chat request');await delay(20)}
    win.webContents.send('chat:activity',{requestId:request.requestId,value:{message:'Reviewing the checklist'}});
    win.webContents.send('chat:activity',{requestId:request.requestId,value:{message:'Preparing the summary'}});
    protectedGui.send(request.requestId,'chat:done','## Release checklist\n\nThe candidate is ready for validation.\n\n- **Verify:** run the Windows smoke tests.\n- **Review:** check keyboard access and contrast.\n- **Approve:** only then publish the release.');
    await waitFor(()=>document.querySelector('.aiMagic-chat-message.ai')?.textContent.includes('Release checklist'));
    await run(()=>{const input=document.getElementById('chat-file-picker'),dt=new DataTransfer();dt.items.add(new File(['Synthetic fixture'],'release-notes.txt'));input.files=dt.files;input.dispatchEvent(new Event('change'));const chat=document.getElementById('aiMagic-chat-input');chat.value='What should I verify next?';chat.dispatchEvent(new Event('input'));});
    await waitFor(()=>document.querySelector('.flow-attachment-chip'));
    const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
    const snapshotDir=process.env.AIMAGIC_POLISH_SNAPSHOT_DIR;
    const screenshot=async name=>{
      if(!snapshotDir)return;
      const dir=fs.realpathSync(snapshotDir),tmp=fs.realpathSync(os.tmpdir());
      assert.ok(dir.startsWith(tmp+path.sep)&&path.basename(dir).startsWith('flow-polish-snapshots-'));
      const pending=new Promise(resolve=>win.webContents.once('paint',(_e,_dirty,image)=>resolve(image)));
      win.webContents.invalidate();
      const img=await Promise.race([pending,delay(1200).then(()=>win.webContents.capturePage())]);
      assert.ok(!img.isEmpty(),'Screenshot unavailable');
      fs.writeFileSync(path.join(dir,name+'.png'),img.toPNG());
    };
    const measure=()=>run(()=>{
      const cs=getComputedStyle, canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d',{willReadFrequently:true});
      const rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle='#000';ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data]};
      const lum=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
      const ratio=(a,b)=>{const nums=[lum(rgba(a)),lum(rgba(b))].sort((x,y)=>x-y);return (nums[1]+.05)/(nums[0]+.05)};
      const frame=document.querySelector('.aimagic-frame'),rootStyle=cs(frame),token=(name)=>{const e=document.createElement('i');e.style.color='var('+name+')';frame.append(e);const out=cs(e).color;e.remove();return out;};
      const input=document.getElementById('aiMagic-chat-input'),composer=document.querySelector('.aimagic-composer'),toolbar=document.querySelector('.flow-composer-tools'),send=document.getElementById('aiMagic-chat-send-btn');
      const rect=e=>{const r=e.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom,r.width,r.height]};
      const outer=rect(composer);
      const buttons=[...toolbar.querySelectorAll('button')].filter(e=>e.checkVisibility()).map(e=>({id:e.id,rect:rect(e)}));
      const notes=document.querySelector('.flow-attachment-chip'),text=cs(input).color,back=cs(composer).backgroundColor;
      const live=document.getElementById('aiMagic-live-voice-btn'),label=live.querySelector('.aimagic-live-label');
      const liveLabelFits=!label.checkVisibility()||rect(label)[2]<=rect(live)[2]+1;
      const result={outer,buttons,liveLabelFits,width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth,toolOverflow:toolbar.scrollWidth>toolbar.clientWidth+1,
        body:ratio(text,back),secondary:ratio(cs(input,'::placeholder').color,back),hint:ratio(token('--polish-secondary'),token('--flow-ui-canvas')),
        chip:ratio(cs(notes).color,cs(notes).backgroundColor),primary:ratio(cs(send).color,cs(send).backgroundColor),
        loaded:[...document.styleSheets].some(s=>s.href?.endsWith('/apple-design-polish.css')),theme:rootStyle.getPropertyValue('--brand'),
        focus:cs(composer).outlineStyle};
      return result;
    });
    for(const [size,width,height] of [['compact',720,500],['large',1440,900]]){
      win.setContentSize(width,height);await delay(100);
      for(const theme of palettes){
        await win.webContents.executeJavaScript('applyTheme('+JSON.stringify(theme)+')');
        await delay(230);
        const m=await measure();
        assert.ok(m.loaded,'Polish CSS missing');
        assert.equal(m.overflow,false,size+' '+theme+' page overflow');
        assert.equal(m.toolOverflow,false,size+' '+theme+' toolbar overflow');
        assert.equal(m.liveLabelFits,true,size+' '+theme+' Live Voice label fits button');
        assert.ok(m.outer[0]>=-1&&m.outer[2]<=m.width+1&&m.outer[3]<=m.height+1,size+' '+theme+' composer outside viewport');
        for(const b of m.buttons) assert.ok(b.rect[4]>=32&&b.rect[5]>=32&&b.rect[0]>=m.outer[0]-1&&b.rect[2]<=m.outer[2]+1&&b.rect[3]<=m.outer[3]+1,size+' '+theme+' invalid toolbar '+b.id);
        for(const k of ['body','secondary','hint','chip','primary'])assert.ok(m[k]>=4.5,size+' '+theme+' '+k+' contrast '+m[k]);
        console.log(size,theme,JSON.stringify({body:m.body,secondary:m.secondary,hint:m.hint,chip:m.chip,primary:m.primary}));
        if(['coatcard-dark','coatcard-light','high-contrast'].includes(theme))await screenshot(size+'-'+theme);
      }
    }
    // Test4 adds a positioned toggle and visible active conversation title.
    // Check the true text range (rather than the full heading box) at the
    // responsive breakpoints, and keyboard focus contrast using computed colors.
    for(const width of [720,760,761,820,1100,1249,1250,1280,1440]){
      win.setContentSize(width,650);await delay(260);
      for(const collapsed of [false,true]){
        await win.webContents.executeJavaScript('setRailCollapsed('+collapsed+')');await delay(270);
        const m=await run(()=>{
          const button=document.getElementById('chat-rail-toggle'),title=document.getElementById('flow-chat-title');
          const r=document.createRange();r.selectNodeContents(title);
          const b=button.getBoundingClientRect(),t=r.getBoundingClientRect();
          return {toggleRight:b.right,titleLeft:t.left,titleWidth:t.width,expanded:button.getAttribute('aria-expanded')};
        });
        assert.ok(m.titleLeft>=m.toggleRight-1,'heading/toggle collision '+width+' '+collapsed+' '+JSON.stringify(m));
        assert.equal(m.expanded,String(!collapsed));
      }
    }
    await win.webContents.executeJavaScript('setRailCollapsed(false)');await delay(260);
    for(const theme of ['dark','light','coatcard-dark','coatcard-light','solarized-dark-like','high-contrast']){
      await win.webContents.executeJavaScript('applyTheme('+JSON.stringify(theme)+')');await delay(230);
      await run(()=>{const input=document.getElementById('aiMagic-chat-input');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}));input.focus();});await delay(230);
      const focus=await run(()=>{
        const box=document.querySelector('.aimagic-composer'),input=document.getElementById('aiMagic-chat-input');
        const cv=document.createElement('canvas');cv.width=cv.height=1;const ctx=cv.getContext('2d',{willReadFrequently:true});
        const rgb=c=>{ctx.clearRect(0,0,1,1);ctx.fillStyle='#000';ctx.fillStyle=c;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3)};
        const lum=c=>rgb(c).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
        const ratio=(a,b)=>{const r=[lum(a),lum(b)].sort((x,y)=>y-x);return (r[0]+.05)/(r[1]+.05)};
        const s=getComputedStyle(box);
        return {mode:document.documentElement.hasAttribute('data-flow-keyboard-focus'),active:document.activeElement===input,inFocus:box.matches(':focus-within'),border:s.borderColor,background:s.backgroundColor,ratio:ratio(s.borderTopColor,s.backgroundColor),outline:s.outlineStyle,shadow:s.boxShadow};
      });
      console.log('Keyboard focus',theme,JSON.stringify(focus));
      assert.ok(focus.ratio>=3,theme+' composer focus indicator contrast '+focus.ratio);
      if(theme!=='high-contrast'){
        await run(()=>document.getElementById('aiMagic-chat-input').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})));await delay(230);
        assert.equal(await run(()=>getComputedStyle(document.querySelector('.aimagic-composer')).boxShadow),'none',theme+' pointer focus should not have a bright inset ring');
      }

    }
    const debug=win.webContents.debugger;
    debug.attach('1.3');
    await debug.sendCommand('DOM.enable');await debug.sendCommand('CSS.enable');
    const {root:docRoot}=await debug.sendCommand('DOM.getDocument');
    const {nodeId}=await debug.sendCommand('DOM.querySelector',{nodeId:docRoot.nodeId,selector:'#chat-file-attach'});
    await debug.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['focus-visible']});
    const ring=await run(()=>{const s=getComputedStyle(document.getElementById('chat-file-attach'));return {style:s.outlineStyle,width:s.outlineWidth}});
    assert.equal(ring.style,'solid');assert.equal(ring.width,'2px');
    await debug.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]});
    debug.detach();
    await run(()=>document.getElementById('aiMagic-chat-input').focus());
    await delay(180);
    const typing=await run(()=>{const input=document.getElementById('aiMagic-chat-input'),composer=document.querySelector('.aimagic-composer'),a=getComputedStyle(input),b=getComputedStyle(composer);return {focus:document.activeElement===input,input:a.outlineStyle,composer:b.outlineStyle,shadow:a.boxShadow,containerShadow:b.boxShadow};});
    assert.equal(typing.focus,true);assert.equal(typing.input,'none');assert.equal(typing.composer,'none');assert.equal(typing.shadow,'none');
    await run(()=>{applyTheme('coatcard-dark');document.getElementById('composer-apps').click()});
    await waitFor(()=>document.querySelector('#apps-connected .flow-app-row'));await delay(300);
    await screenshot('apps-coatcard-dark');
    assert.ok(!calls.includes('approval:auto-set'));
    assert.equal(external,0);
    assert.deepEqual(errors,[]);
    win.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
