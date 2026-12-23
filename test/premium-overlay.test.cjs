// Real Electron fixture for the theme-aware floating pill. No hardware, user session or gateway.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

if (!process.versions.electron) {
  require('node:test')('floating pill preserves actual status, theme and click-through bounds', {skip:process.platform !== 'win32'}, () => {
    const tmp=fs.realpathSync(os.tmpdir()), profile=fs.mkdtempSync(path.join(tmp,'flow-overlay-ui-test-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try {
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:30000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);
    } finally {
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-overlay-ui-test-'))
        fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
} else {
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
    const root=path.resolve(__dirname,'..'), widths=[], errors=[];let clicks=0;
    ipcMain.on('overlay:pill',(_e,w)=>widths.push(w));ipcMain.on('overlay:click',()=>clicks++);
    const w=new BrowserWindow({show:false,width:260,height:64,frame:false,transparent:true,focusable:false,skipTaskbar:true,webPreferences:{preload:path.join(root,'flow-dist/preload.js'),sandbox:true,contextIsolation:true}});
    w.webContents.on('console-message',({level,message})=>{if(level==='error')errors.push(message)});
    const run=fn=>w.webContents.executeJavaScript('('+fn.toString()+')()');
    const wait=async fn=>{const cutoff=Date.now()+3000;while(!await run(fn)){assert.ok(Date.now()<cutoff,'Overlay fixture did not settle');await delay(20)}};
    await w.loadFile(path.join(root,'flow-dist/overlay.html'));
    await run(()=>{const style=document.createElement('style');style.textContent='*{transition:none!important;animation:none!important}';document.head.append(style)});
    w.webContents.send('overlay:status',{state:'idle'});await wait(()=>document.querySelector('#label').textContent==='Flow settings');
    assert.ok(widths.at(-1)>40&&widths.at(-1)<=240);
    assert.deepEqual(await run(()=>({height:document.querySelector('.pill').offsetHeight,hit:getComputedStyle(document.querySelector('.pill')).pointerEvents,outer:getComputedStyle(document.querySelector('#icon')).pointerEvents})),{height:40,hit:'auto',outer:'none'});
    await run(()=>document.querySelector('#icon').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'})));await delay(50);assert.equal(clicks,1);
    for(const [state,message] of [['listening','Listening'],['processing','Finishing dictation.'],['done','Inserted'],['error','Network timeout'],['reminder','2']]){
      w.webContents.send('overlay:status',{state,message});await delay(60);
      const label=await run(()=>document.querySelector('#label').textContent);
      if(['listening','processing','done'].includes(state)) assert.ok(label.startsWith(message + ' · '),label); else assert.equal(label,message);
      assert.ok(await run(()=>document.querySelector('.pill').offsetHeight===40&&document.querySelector('.pill').offsetWidth<=240));
    }
    w.webContents.send('overlay:status',{state:'listening',message:'Listening'});await wait(()=>document.querySelector('#icon').classList.contains('listening'));
    for(const theme of ['dark','light','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']){
      const r=await w.webContents.executeJavaScript(`(()=>{const root=document.documentElement,id=${JSON.stringify(theme)};root.classList.remove('theme-dark','theme-light');if(['dark','light'].includes(id)){delete root.dataset.palette;root.classList.add('theme-'+id)}else{root.dataset.palette=id;root.classList.add(id==='coatcard-light'?'theme-light':'theme-dark')}const p=document.createElement('span');p.style.backgroundColor='var(--flow-glass)';p.style.color='var(--flow-accent)';p.style.boxShadow='inset 0 0 0 1px var(--flow-accent), var(--flow-shadow)';document.body.append(p);const expected=getComputedStyle(p),actual=getComputedStyle(document.querySelector('.pill')),bar=getComputedStyle(document.querySelector('.g-bars rect'));return{surface:actual.backgroundColor,paletteSurface:expected.backgroundColor,wave:bar.fill,paletteWave:expected.color,ring:actual.boxShadow,expectedRing:expected.boxShadow,halo:getComputedStyle(document.querySelector('.halo')).borderTopColor}})()`);
      assert.equal(r.surface,r.paletteSurface,theme);assert.equal(r.wave,r.paletteWave,theme);assert.equal(r.ring,r.expectedRing,theme+' listening ring');assert.equal(r.halo,r.paletteWave,theme+' halo');
    }
    w.webContents.send('overlay:status',{state:'listening',message:'Mic is muted'});await wait(()=>document.querySelector('#icon').classList.contains('mic-silent'));
    assert.equal(await run(()=>document.getElementById('label').textContent),'Mic is muted');
    w.webContents.send('overlay:status',{state:'processing',message:'Gmail action',quickAsk:true});
    await wait(()=>document.querySelector('#label').textContent.startsWith('Gmail action'));
    assert.equal(await run(()=>document.querySelector('#icon').getAttribute('aria-label')),'Stop Quick Ask; drag to move');
    await run(()=>document.querySelector('#icon').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'})));await delay(50);assert.equal(clicks,2);
    w.webContents.send('overlay:status',{state:'processing',message:'Finishing dictation.'});
    await wait(()=>document.querySelector('#label').textContent.startsWith('Finishing dictation.'));
    assert.equal(await run(()=>document.querySelector('#icon').getAttribute('aria-label')),'Open Flow settings; drag to move');
    assert.ok(widths.every(w=>w>=40&&w<=240));assert.deepEqual(errors,[]);
    w.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
