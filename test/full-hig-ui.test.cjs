
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('Flow whole-app desktop HIG polish: layouts, palettes, keyboard and motion',{skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-hig-fixture-'));const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:120000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
    finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-hig-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
  });
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();app.commandLine.appendSwitch('disable-background-networking');
  app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
    const root=path.resolve(__dirname,'..'),baseline=process.env.AIMAGIC_HIG_BASELINE==='1',snapshotDir=process.env.AIMAGIC_HIG_SNAPSHOT_DIR;
    session.defaultSession.setPermissionRequestHandler((_w,_p,r)=>r(false));session.defaultSession.setPermissionCheckHandler(()=>false);
    let network=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,r)=>{network++;r({cancel:true});});
    const auth={authenticated:true,phase:'authenticated',email:'preview@example.invalid',user:{accountId:'fixture-preview'},privateStorageRevision:1,baseUrl:'https://fixture.invalid',installationId:'fixture',baseUrl:'https://fixture.invalid'};
    const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    const tasks=[{id:'fixture-task',title:'Job application email check',instruction:'Check job application emails every day at 8 PM',timezone:'Asia/Kolkata',schedule:{kind:'daily',time:'20:00'},scope:{kind:'cloud_read',app:'gmail',operation:'search'},status:'active',nextRunAt:'2026-12-24T14:30:00Z',unreadCount:1}];
    const handlers={'auth:session-status':()=>auth,'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:[]}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),
      'approval:auto-status':()=>({ok:true,available:true,enabled:false,expiresAt:null}),'dictation:status':()=>({state:'hidden'}),
      'apps:list':()=>({ok:true,items:[{slug:'gmail',name:'Gmail',connected:true,connectionState:'connected',connectionLabel:'a1b2c3',disconnectMarker:'a'.repeat(64)},{slug:'googledrive',name:'Google Drive',connected:true,connectionState:'connected',connectionLabel:'d4e5f6',disconnectMarker:'b'.repeat(64)}],cursor:null}),
      'apps:featured':()=>({ok:true,items:[{slug:'slack',name:'Slack',connected:false,connectionState:'disconnected'},{slug:'notion',name:'Notion',connected:false,connectionState:'disconnected'}]}),
      'tasks:list':()=>({ok:true,items:tasks}),'tasks:preview':()=>({ok:true,preview:{...tasks[0],id:'preview-fixture',digest:'a'.repeat(64),policyVersion:1,expiresAt:new Date(Date.now()+300000).toISOString(),warnings:['Read only.']}}),
      'tasks:runs':()=>({ok:true,items:[{id:'r1',taskId:'fixture-task',status:'succeeded',scheduledAt:'2026-12-23T14:30:00Z',summary:'No new interview invitations found.',unread:true}]}),
      'quick-ask-panel:ready':()=>({type:'snapshot',kind:'working',id:'q-fixture',status:'Reviewing the answer',theme:'dark',layoutRevision:1,steps:['Searching','Preparing summary'],pending:[]}),
      'quick-ask-panel:layout':()=>true,'quick-ask-panel:close':()=>true,'approval:pending':()=>[],
    };
    for(const [k,fn] of Object.entries(handlers))ipcMain.handle(k,fn);
    const opts={show:false,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}};
    const w=new BrowserWindow({...opts,width:1440,height:900});
    const call=(win,fn)=>win.webContents.executeJavaScript('('+fn.toString()+')()');
    const wait=async (win,fn)=>{const end=Date.now()+8000;while(!await call(win,fn)){assert.ok(Date.now()<end,'Timed out '+fn);await delay(20)}};
    const shot=async(win,name)=>{if(!snapshotDir)return;const dir=fs.realpathSync(snapshotDir),tmp=fs.realpathSync(os.tmpdir());assert.ok(dir.startsWith(tmp+path.sep)&&path.basename(dir).startsWith('flow-hig-snapshots-'));await delay(300);const pending=new Promise(resolve=>win.webContents.once('paint',(_e,_dirty,img)=>resolve(img)));win.webContents.invalidate();const img=await Promise.race([pending,delay(1200).then(()=>win.webContents.capturePage())]);assert.ok(!img.isEmpty());fs.writeFileSync(path.join(dir,name+'.png'),img.toPNG());};
    const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:w,getStatus:()=>auth});
  await w.loadFile(path.join(root,'index.html'));await wait(w,()=>!document.getElementById('auth-gate').checkVisibility()&&document.getElementById('aiMagic-chat-input').checkVisibility());
    let req;ipcMain.on('chat:start',(_e,p)=>req=protectedGui.accept(_e,p));
    await call(w,()=>{const i=document.getElementById('aiMagic-chat-input');i.value='Summarize the launch checklist';i.dispatchEvent(new Event('input'));document.getElementById('aiMagic-chat-send-btn').click()});
    for(let i=0;!req&&i<200;i++)await delay(20);assert.ok(req);
    w.webContents.send('chat:activity',{requestId:req.requestId,value:{message:'Reviewing the launch checklist'}});
    protectedGui.send(req.requestId,'chat:done','## Launch checklist\n\nThe candidate is ready for review.\n\n- **Test** the Windows installer.\n- **Review** the permissions and contrast.\n- **Confirm** before release.');
    await wait(w,()=>document.querySelector('.aiMagic-chat-message.ai')?.textContent.includes('Launch checklist'));
    const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
    const go=async page=>{await w.webContents.executeJavaScript('navigateFlowPage('+JSON.stringify(page)+')');await delay(90)};
    const failures=[];
    const measure=()=>call(w,()=>{
      const main=document.getElementById('settings-main'),p=[...main.querySelectorAll(':scope > .page')].find(x=>!x.hidden),cs=getComputedStyle;
      if(!p)return {missing:true};
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d',{willReadFrequently:true});
      const lum=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);};
      const ratio=(a,b)=>{const v=[lum(a),lum(b)].sort((x,y)=>x-y);return (v[1]+.05)/(v[0]+.05)};
      const primary=[...p.querySelectorAll('.btn.primary')].filter(e=>e.checkVisibility()&&!e.disabled).map(e=>({id:e.id,ratio:ratio(cs(e).color,cs(e).backgroundColor)}));
      return {page:p.id,overflow:Math.max(p.scrollWidth-p.clientWidth,main.scrollWidth-main.clientWidth,document.documentElement.scrollWidth-innerWidth),primary,
        controls:[...p.querySelectorAll('button.btn')].filter(e=>e.checkVisibility()&&!e.disabled).map(e=>e.getBoundingClientRect().height)};
    });
    for(const [size,width,height] of [['compact',720,500],['wide',1440,900]]){
      w.setContentSize(width,height);await delay(100);
      for(const theme of palettes){
        await w.webContents.executeJavaScript('applyTheme('+JSON.stringify(theme)+')');await delay(220);
        for(const page of ['chat','tasks','account','apps','dictation','app','live-voice','control','access','updates','memory','history','words','style','backup','usage','referrals','news','feedback','chat-history']){
          await go(page);const m=await measure();
          if(m.missing||m.overflow>2||m.primary.some(x=>x.ratio<4.5))failures.push({size,theme,page,...m});
          if(['coatcard-dark','coatcard-light'].includes(theme)&&['chat','tasks','apps','dictation','account'].includes(page))await shot(w,size+'-'+theme+'-'+page);
        }
      }
    }
    console.log('Layout/contrast audit exceptions:',JSON.stringify(failures.map(f=>({size:f.size,theme:f.theme,page:f.page,overflow:f.overflow,low:f.primary?.filter(x=>x.ratio<4.5)}))));
    if(!baseline)assert.deepEqual(failures,[]);
    await go('chat');
    const d=w.webContents.debugger;d.attach('1.3');await d.sendCommand('DOM.enable');await d.sendCommand('CSS.enable');const {root:doc}=await d.sendCommand('DOM.getDocument');
    const {nodeId}=await d.sendCommand('DOM.querySelector',{nodeId:doc.nodeId,selector:'#chat-file-attach'});await d.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['focus-visible']});
    const focus=await call(w,()=>getComputedStyle(document.getElementById('chat-file-attach')).outlineStyle);assert.equal(focus,'solid');
    await d.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await go('tasks');const reduced=await call(w,()=>({match:matchMedia('(prefers-reduced-motion: reduce)').matches,animation:getComputedStyle(document.getElementById('page-tasks')).animationDuration,transform:getComputedStyle(document.getElementById('page-tasks')).transform}));console.log('Reduced motion:',JSON.stringify(reduced));assert.ok(reduced.match);if(!baseline)assert.ok(parseFloat(reduced.animation)<=0.001);d.detach();
    assert.equal(network,0);w.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
