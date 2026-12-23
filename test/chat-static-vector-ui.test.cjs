'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
 require('node:test')('safe explanatory SVG renders in real Markdown UI with responsive theme, export and malicious-input fallback',{skip:process.platform!=='win32'},()=>{
  const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-vector-ui-'));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  try{const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);}
  finally{if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-vector-ui-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
 });
}else{
 const {app,BrowserWindow,session}=require('electron');app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  let external=0;session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,cb)=>{external++;cb({cancel:true});});
  const win=new BrowserWindow({show:false,width:1100,height:900,useContentSize:true,webPreferences:{sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
  await win.loadFile(path.join(__dirname,'diagram-playground.html'));
  const run=code=>win.webContents.executeJavaScript(code);
  const wait=async code=>{const end=Date.now()+5000;while(!await run(code)){assert.ok(Date.now()<end,code);await delay(20);}};
  const fence=(kind,content)=>'\x60\x60\x60'+kind+'\n'+content+'\n\x60\x60\x60';
  const svg=body=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 240">'+body+'</svg>';
  const example=svg('<title>Java compilation and execution</title><desc>Source is compiled to bytecode, then executed by JVM.</desc><g fill="surface" stroke="accent" stroke-width="2"><rect x="12" y="55" width="170" height="65" rx="12"/><rect x="235" y="55" width="170" height="65" rx="12"/><rect x="458" y="55" width="170" height="65" rx="12"/></g><g stroke="muted" stroke-width="2"><line x1="182" y1="87" x2="229" y2="87"/><line x1="405" y1="87" x2="452" y2="87"/></g><g fill="accent"><polygon points="229 82 235 87 229 92"/><polygon points="452 82 458 87 452 92"/></g><g fill="ink" text-anchor="middle" font-size="18"><text x="97" y="95">Java source</text><text x="320" y="95">Bytecode</text><text x="543" y="95">JVM</text><text x="320" y="156" font-size="14" fill="muted">Compiler transforms code; JVM runs bytecode.</text></g>');
  const render=async(text,streaming=false)=>run(`(()=>{const out=document.getElementById('out');out.innerHTML=AiMagicMessageRenderer.render(${JSON.stringify(text)},{streaming:${streaming}});if(!${streaming})AiMagicMessageRenderer.hydrate(out);})()`);
  const safeText='Java source becomes bytecode, which the JVM executes.\n\n'+fence('flow-svg',example);
  await render(safeText,true);assert.ok(await run("document.querySelector('[data-kind=flow-svg] .aiMagic-rich-pending')&&!document.querySelector('[data-kind=flow-svg] svg')"));
  await render(safeText);await wait("!!document.querySelector('[data-kind=flow-svg] .flow-diagram-card svg')");
  assert.equal(await run("document.querySelector('[data-kind=flow-svg] svg').getAttribute('aria-label')"),'Java compilation and execution');
  const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  let colors=new Set();
  for(const size of [[1100,900],[480,580]]){
   win.setContentSize(...size);await delay(100);
   for(const theme of palettes){
    await run(`(()=>{const r=document.documentElement,t=${JSON.stringify(theme)};r.classList.remove('theme-dark','theme-light');delete r.dataset.palette;if(['dark','light'].includes(t))r.classList.add('theme-'+t);else if(t!=='system'){r.dataset.palette=t;r.classList.add(t==='coatcard-light'?'theme-light':'theme-dark')}})()`);
    await delay(120);
    const m=await run("(()=>{const node=document.querySelector('[data-kind=flow-svg] svg'),canvas=node.closest('.aiMagic-mermaid'),r=node.getBoundingClientRect(),c=canvas.getBoundingClientRect();return {width:r.width,height:r.height,canvas:c.width,ink:node.querySelector('g[font-size]').getAttribute('fill'),text:node.textContent,script:node.querySelectorAll('script,foreignObject,image').length}})()");
    assert.ok(m.width>0&&m.height>0&&m.width<=m.canvas+1,JSON.stringify({size,theme,m}));
    assert.match(m.ink,/^rgb/);assert.ok(m.text.includes('Java source'));assert.equal(m.script,0);colors.add(m.ink);
    if(size[0]===1100&&theme==='coatcard-dark'&&process.env.AIMAGIC_STATIC_VECTOR_SNAPSHOT_DIR){
      const dir=fs.realpathSync.native(process.env.AIMAGIC_STATIC_VECTOR_SNAPSHOT_DIR),tmp=fs.realpathSync.native(os.tmpdir());
      assert.ok(path.dirname(dir).toLowerCase()===tmp.toLowerCase()&&path.basename(dir).startsWith('flow-vector-snapshot-'));
      const painted=new Promise(resolve=>win.webContents.once('paint',(_e,_d,img)=>resolve(img)));win.webContents.invalidate();
      const img=await Promise.race([painted,delay(1000).then(()=>win.webContents.capturePage())]);assert.ok(!img.isEmpty());fs.writeFileSync(path.join(dir,'java-compilation-vector.png'),img.toPNG());
    }
   }
  }
  assert.ok(colors.size>=4);
  await run("window.savedVectors=[];window.api={downloadChatAsset:async x=>{savedVectors.push(x);return {ok:true}}};document.querySelector('[data-kind=flow-svg] .flow-diagram-expand').click()");
  await wait("!!document.querySelector('.flow-diagram-viewport svg')");
  await run("document.querySelector('.flow-diagram-dialog .flow-diagram-download').click()");
  await wait("savedVectors.length===1");const expanded=await run("savedVectors[0]");
  const {parseAsset}=require('../chat-asset-download');assert.ok(parseAsset(expanded));assert.equal(expanded.kind,'diagram');assert.match(expanded.content,/Java source/);
  await run("document.querySelector('.flow-diagram-close').click()");await wait("!document.querySelector('.flow-diagram-dialog')");
  await run("document.querySelector('[data-kind=flow-svg] .flow-diagram-download').click()");await wait("savedVectors.length===2");assert.ok(parseAsset(await run('savedVectors[1]')));
  const attacks=[
    svg('<script>window.__pwned=1</script>'),svg('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">evil</div></foreignObject>'),
    svg('<image href="https://example.invalid/x"/>'),svg('<a href="javascript:alert(1)"><text>bad</text></a>'),
    svg('<rect onload="alert(1)" width="50" height="20"/>'),svg('<rect style="fill:url(https://example.invalid/x)"/>'),
    svg('<style>@import "https://example.invalid/x";</style>'),svg('<rect fill="url(&#x68;ttps://example.invalid/x)"/>'),
    svg('<use href="#foo"/>'),svg('<rect xml:base="https://example.invalid/"/>'),svg('<animate attributeName="x"/>'),
    svg('<g xmlns="http://www.w3.org/1999/xhtml"><div/></g>'),svg('<rect id="bad"/>'),svg('<rect fill="var(--bad)"/>'),
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>'+svg('<text>&x;</text>'),
    '<?xml-stylesheet href="https://example.invalid/x"?>'+svg('<text>bad</text>'),
    svg('<path d="M0 0 L1e309 3"/>'),svg('<g>'.repeat(14)+'</g>'.repeat(14)),svg('<rect/>'.repeat(301)),svg('<text>'+'a'.repeat(70000)+'</text>'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 20"><text>bad</text></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><text>bad</text></svg>',
  ];
  await render(attacks.map(c=>fence('flow-svg',c)).join('\n\n')+'\n\n'+fence('svg',example));
  assert.equal(await run("document.querySelectorAll('#out .flow-diagram-card').length"),0);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),attacks.length+1);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-rich-pending[role=status]').length"),attacks.length);
  assert.ok(await run("!document.querySelector('#out img,#out iframe,#out script,#out foreignObject')"));
  assert.equal(await run("window.__pwned||0"),0);
  assert.equal(external,0);console.log('18 theme/viewport fits, two native-validated SVG exports, '+attacks.length+' hostile cases safely shown as source.');
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
