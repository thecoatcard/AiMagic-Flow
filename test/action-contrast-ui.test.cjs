'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('filled primary and danger actions retain contrast in every theme and pointer/keyboard state',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-action-contrast-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  if(env.AIMAGIC_ACTION_SNAPSHOTS==='1'){env.AIMAGIC_ACTION_SNAPSHOT_DIR=fs.mkdtempSync(path.join(tmp,'flow-action-snapshots-'));console.log('SNAPSHOTS='+env.AIMAGIC_ACTION_SNAPSHOT_DIR);}
  try{const out=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:90000});if(out.error)throw out.error;assert.equal(out.status,0,out.stdout+out.stderr);console.log(out.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-action-contrast-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,ipcMain,session}=require('electron');
 app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
  let external=0;
  session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  const root=path.resolve(__dirname,'..'),w=new BrowserWindow({show:false,width:1100,height:750,useContentSize:true,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
  for(const [ch,fn] of Object.entries({'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:[]}),'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),'dictation:status':()=>({state:'hidden'}),'tasks:list':()=>({ok:true,items:[]})}))ipcMain.handle(ch,(_e,...args)=>fn(...args));
  const run=fn=>w.webContents.executeJavaScript('('+fn.toString()+')()');
  await w.loadFile(path.join(root,'index.html'));
  const deadline=Date.now()+7000;while(!await run(()=>document.getElementById('aiMagic-chat-input').checkVisibility()&&!document.getElementById('auth-gate').checkVisibility())){assert.ok(Date.now()<deadline,'Renderer did not start');await delay(25);}
  // Reveal the actual state-owned controls within the synthetic renderer, never
  // invoke capture, audio, generation or a destructive action. Dialog and auth
  // descendants can be measured even while their parent is hidden.
  await run(()=>{
   for(const id of ['voice-bar','voice-end','control-bar','control-stop','aiMagic-chat-stop-btn','voice-attachment-panel','voice-attachment-send','aiMagic-chat-send-btn']){const e=document.getElementById(id);e.hidden=false;e.disabled=false;}
   document.getElementById('voice-line').textContent='Live Voice fixture';document.getElementById('control-line').textContent='Control fixture';
   document.getElementById('voice-attachment-name').textContent='Synthetic attachment';document.getElementById('dlgok').textContent='Delete fixture';
  });
  const selectors=['#voice-end','#aiMagic-chat-stop-btn','#control-stop','#dlgok','#aiMagic-chat-send-btn','#voice-attachment-send','#chat-history-new','#tasks-preview-button','#tasks-confirm','#auth-email-btn','#auth-verify-btn'];
  w.webContents.debugger.attach('1.3');const cmd=(name,args={})=>w.webContents.debugger.sendCommand(name,args);
  await cmd('DOM.enable');await cmd('CSS.enable');const {root:doc}=await cmd('DOM.getDocument');
  const nodes=await Promise.all(selectors.map(async selector=>{const {nodeId}=await cmd('DOM.querySelector',{nodeId:doc.nodeId,selector});assert.ok(nodeId,selector);return nodeId;}));
  const themes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  const states=[['normal',[]],['hover',['hover']],['focus',['focus','focus-visible']],['active',['hover','active']]];
  const failures=[];let count=0;const normal=new Map();const danger=new Set(['#voice-end','#aiMagic-chat-stop-btn','#control-stop','#dlgok']);
  const screenshot=async name=>{const out=process.env.AIMAGIC_ACTION_SNAPSHOT_DIR;if(!out)return;const dir=fs.realpathSync(out),parent=path.dirname(fs.realpathSync(process.argv[2]));assert.ok(path.dirname(dir)===parent&&path.basename(dir).startsWith('flow-action-snapshots-'));const pending=new Promise(resolve=>w.webContents.once('paint',(_e,_d,img)=>resolve(img)));w.webContents.invalidate();const image=await Promise.race([pending,delay(1200).then(()=>w.webContents.capturePage())]);assert.ok(!image.isEmpty());fs.writeFileSync(path.join(dir,name+'.png'),image.toPNG());};
  for(const theme of themes){
   await w.webContents.executeJavaScript('applyTheme('+JSON.stringify(theme)+')');
   for(const [state,pseudo] of states){
    await Promise.all(nodes.map(nodeId=>cmd('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:pseudo})));await delay(180);
    const rows=await w.webContents.executeJavaScript(`(()=>{const selectors=${JSON.stringify(selectors)},c=document.createElement('canvas');c.width=c.height=1;const x=c.getContext('2d',{willReadFrequently:true});const rgb=color=>{x.clearRect(0,0,1,1);x.fillStyle='#000';x.fillStyle=color;x.fillRect(0,0,1,1);return [...x.getImageData(0,0,1,1).data].slice(0,3)};const lum=color=>rgb(color).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);const ratio=(a,b)=>{const [l,h]=[lum(a),lum(b)].sort((a,b)=>a-b);return(h+.05)/(l+.05)};return selectors.map(selector=>{const e=document.querySelector(selector),s=getComputedStyle(e),svg=e.querySelector('svg');return {selector,foreground:s.color,background:s.backgroundColor,filter:s.filter,backgroundRgb:rgb(s.backgroundColor),ratio:ratio(s.color,s.backgroundColor),icon:svg?ratio(getComputedStyle(svg).color,s.backgroundColor):null,outline:s.outlineStyle,outlineWidth:s.outlineWidth};});})()`);
    for(const row of rows){count++;if(row.ratio<4.5||row.icon!==null&&row.icon<3)failures.push({theme,state,...row});if(state==='normal')normal.set(theme+'|'+row.selector,row.background);if(danger.has(row.selector)&&(row.filter!=='none'||row.backgroundRgb[0]<=row.backgroundRgb[1]||row.backgroundRgb[0]<=row.backgroundRgb[2]||['hover','active'].includes(state)&&row.background===normal.get(theme+'|'+row.selector)))failures.push({theme,state,reason:'danger semantic state lost',...row});if(state==='focus'&&['#voice-end','#aiMagic-chat-stop-btn','#control-stop','#aiMagic-chat-send-btn'].includes(row.selector)&&row.outline==='none')failures.push({theme,state,reason:'missing focus indicator',...row});}
    if(theme==='coatcard-light'&&['normal','hover','active'].includes(state))await screenshot('coatcard-light-'+state);
   }
  }
  w.webContents.debugger.detach();assert.equal(external,0);assert.deepEqual(failures,[],JSON.stringify(failures));
  console.log(count+' computed contrast checks: 11 actual primary/danger controls x 9 themes x 4 interaction states, plus focus rings.');w.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1);});
}
