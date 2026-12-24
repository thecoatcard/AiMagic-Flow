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
  // The real renderer stamps its verified owner before hydration. Model that boundary here.
  await win.webContents.executeJavaScript("window.fixtureOwnerRevision=1;window.fixtureDownloadRevisions=[];document.getElementById('out').dataset.ownerRevision='1'");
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
  // User's population-growth style request: explicitly synthetic supplied
  // values, no factual India statistics or unsupported extrapolation.
  const population={type:'line',title:'Illustrative population growth (fixture only)',subtitle:'Source: supplied synthetic test values; not India population statistics.',unit:'million',labels:['2000','2010','2020'],series:[{name:'Synthetic series',data:[100.12345,120.45678,140.78901]}]};
  const render=spec=>run("(()=>{const out=document.getElementById('out');out.innerHTML=AiMagicMessageRenderer.render("+JSON.stringify('\x60\x60\x60chart\n'+JSON.stringify(spec)+'\n\x60\x60\x60')+");AiMagicMessageRenderer.hydrate(out)})()");
  const {parseAsset}=require('../chat-asset-download');
  const {parseChartSpec,renderChartHtml}=await import(require('node:url').pathToFileURL(path.join(__dirname,'../chat-rich.mjs')).href);
  for(const invalid of [{...population,labels:['2000']},{...population,series:[{data:[1,2,null]}]},{...population,series:[{data:[1,2,1e308]}]},{...population,series:[{data:[1,2,5e-324]}]},{...population,type:'pie',series:[{data:[0,0,0]}]},{...population,labels:[{},'2010','2020']}])assert.equal(parseChartSpec(JSON.stringify(invalid)),null);
  for(const series of [[{data:[0,0,0]}],[{data:[1e-100,2e-100,3e-100]}],[{data:[1,2,Number.MAX_SAFE_INTEGER/2]}]]){const html=renderChartHtml(parseChartSpec(JSON.stringify({...population,series})));assert.ok(html);assert.doesNotMatch(html,/NaN|Infinity/);}
  await render({...population,labels:['2000']});assert.equal(await run("document.querySelectorAll('.aiMagic-vector-fallback').length"),1);assert.equal(await run("document.querySelectorAll('.aiMagic-code-container').length"),0);
  await render(population);assert.equal(await run("document.querySelectorAll('#out .aiMagic-chart svg').length"),1);assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),0);assert.match(await run("document.querySelector('.aiMagic-chart-hit').dataset.tip"),/100.12345/);
  await run("window.savedCharts=[];window.api={downloadChatAsset:async (x,revision)=>{fixtureDownloadRevisions.push(revision);if(revision!==fixtureOwnerRevision)return {ok:false,error:'Private storage session changed.'};savedCharts.push(x);return {ok:true}}};document.querySelector('.flow-diagram-download').click()");
  const wait=async code=>{const end=Date.now()+5000;while(!await run(code)){assert.ok(Date.now()<end,code);await delay(20);}};
  await wait('savedCharts.length===1');const inline=await run('savedCharts[0]');assert.ok(parseAsset(inline),inline.content);assert.match(inline.content,/Source: supplied synthetic/);assert.match(inline.content,/140.78901/);assert.doesNotMatch(inline.content,/var\(--chart|<script|foreignObject|data-tip/);
  await run("document.querySelector('.flow-diagram-expand').click()");await wait("!!document.querySelector('.flow-diagram-viewport svg')");
  const oldColor=await run("document.querySelector('.flow-diagram-viewport svg polyline').getAttribute('stroke')");assert.match(oldColor,/^rgb/);
  await run("document.documentElement.classList.remove('theme-dark');document.documentElement.classList.add('theme-light');delete document.documentElement.dataset.palette");await wait("document.querySelector('.flow-diagram-viewport svg polyline')?.getAttribute('stroke')!=="+JSON.stringify(oldColor));
  await run("document.querySelector('.flow-diagram-dialog .flow-diagram-download').click()");await wait('savedCharts.length===2');const expanded=await run('savedCharts[1]');assert.ok(parseAsset(expanded),expanded.content);assert.match(expanded.content,/140.78901/);assert.notEqual(expanded.content,inline.content);
  await run("document.querySelector('.flow-diagram-close').click()");
  assert.deepEqual(await run('fixtureDownloadRevisions'),[1,1]);
  await run("window.fixtureOwnerRevision=2;document.getElementById('out').dataset.ownerRevision='2';document.querySelector('.aiMagic-chart .flow-diagram-download').click()");
  await wait('fixtureDownloadRevisions.length===3');assert.equal(await run('fixtureDownloadRevisions[2]'),1);assert.equal(await run('savedCharts.length'),2,'old hydrated chart cannot export under replacement owner');
  await render(population);await run("document.querySelector('.flow-diagram-download').click()");await wait('savedCharts.length===3');assert.equal(await run('fixtureDownloadRevisions[3]'),2);
  assert.ok(seen.size>=3,'light, dark and selected accent variants differ');assert.equal(external,0);
  console.log('18 chart theme/viewport combinations; all series contrast >=3:1, matching labeled legends, no external traffic.');
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
