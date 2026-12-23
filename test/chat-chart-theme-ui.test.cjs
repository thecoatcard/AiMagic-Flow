'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('chart series adapt to all nine themes with legible contrast and matching labels',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-chart-theme-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-chart-theme-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  const win=new BrowserWindow({show:false,width:1100,height:900,useContentSize:true,webPreferences:{sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  await win.loadFile(path.join(__dirname,'diagram-playground.html'));
  const run=code=>win.webContents.executeJavaScript(code);
  const spec={type:'bar',title:'Illustrative response time by test group',labels:['Sample'],series:Array.from({length:8},(_,i)=>({name:'Group '+(i+1),data:[i+1]}))};
  const content='Illustrative values only.\n\n'+'\x60\x60\x60chart\n'+JSON.stringify(spec)+'\n\x60\x60\x60';
  await run(`(()=>{const out=document.getElementById('out');out.innerHTML=AiMagicMessageRenderer.render(${JSON.stringify(content)});AiMagicMessageRenderer.hydrate(out)})()`);
  const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  const seen=new Set();
  for(const size of [[1100,900],[480,580]]){
   win.setContentSize(...size);await delay(80);
   for(const theme of palettes){
    await run(`(()=>{const r=document.documentElement,t=${JSON.stringify(theme)};r.classList.remove('theme-dark','theme-light');delete r.dataset.palette;if(['dark','light'].includes(t))r.classList.add('theme-'+t);else if(t!=='system'){r.dataset.palette=t;r.classList.add(t==='coatcard-light'?'theme-light':'theme-dark')}})()`);
    await delay(30);
    const m=await run(`(()=>{const chart=document.querySelector('.aiMagic-chart');const bg=getComputedStyle(chart).backgroundColor;const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');
       function rgba(value){ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data]}
       function lum(c){const a=c.slice(0,3).map(v=>{const s=v/255;return s<=.04045?s/12.92:((s+.055)/1.055)**2.4});return a[0]*.2126+a[1]*.7152+a[2]*.0722}
       const back=rgba(bg),marks=[...chart.querySelectorAll('.aiMagic-chart-mark')].map(e=>rgba(getComputedStyle(e).fill)),swatches=[...chart.querySelectorAll('.aiMagic-chart-legend i')].map(e=>rgba(getComputedStyle(e).backgroundColor));
       const labels=[...chart.querySelectorAll('.aiMagic-chart-legend span')].map(e=>e.textContent);
       return {colors:marks,swatches,labels,contrast:marks.map(c=>(Math.max(lum(c),lum(back))+.05)/(Math.min(lum(c),lum(back))+.05)),fit:chart.getBoundingClientRect().width<=document.getElementById('out').getBoundingClientRect().width+1};
    })()`);
    assert.equal(m.colors.length,8,theme);assert.deepEqual(m.colors,m.swatches,theme+' matching legend');assert.equal(new Set(m.colors.map(JSON.stringify)).size,8,theme+' distinct colors');
    assert.ok(m.colors.every(c=>c[3]===255),theme+' opaque marks');assert.ok(m.contrast.every(r=>r>=3),JSON.stringify({theme,contrast:m.contrast}));
    assert.deepEqual(m.labels,Array.from({length:8},(_,i)=>'Group '+(i+1)));assert.equal(m.fit,true);seen.add(JSON.stringify(m.colors));
   }
  }
  assert.ok(seen.size>=3,'light, dark and selected accent variants differ');assert.equal(external,0);
  console.log('18 chart theme/viewport combinations; all series contrast >=3:1, matching labeled legends, no external traffic.');
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
