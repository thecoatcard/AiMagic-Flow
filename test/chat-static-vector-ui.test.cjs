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
  // The real renderer stamps its verified owner before hydration. Model that boundary here.
  await win.webContents.executeJavaScript("window.fixtureOwnerRevision=1;window.fixtureDownloadRevisions=[];document.getElementById('out').dataset.ownerRevision='1'");
  const run=code=>win.webContents.executeJavaScript(code);
  const wait=async code=>{const end=Date.now()+5000;while(!await run(code)){assert.ok(Date.now()<end,code);await delay(20);}};
  const fence=(kind,content)=>'\x60\x60\x60'+kind+'\n'+content+'\n\x60\x60\x60';
  const svg=body=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 240">'+body+'</svg>';
  const example=svg('<title>Java compilation and execution</title><desc>Source is compiled to bytecode, then executed by JVM.</desc><g fill="surface" stroke="accent" stroke-width="2"><rect x="12" y="55" width="170" height="65" rx="12"/><rect x="235" y="55" width="170" height="65" rx="12"/><rect x="458" y="55" width="170" height="65" rx="12"/></g><g stroke="muted" stroke-width="2"><line x1="182" y1="87" x2="229" y2="87"/><line x1="405" y1="87" x2="452" y2="87"/></g><g fill="accent"><polygon points="229 82 235 87 229 92"/><polygon points="452 82 458 87 452 92"/></g><g fill="ink" text-anchor="middle" font-size="18"><text x="97" y="95">Java source</text><text x="320" y="95">Bytecode</text><text x="543" y="95">JVM</text><text x="320" y="156" font-size="14" fill="muted">Compiler transforms code; JVM runs bytecode.</text></g>');
  const spatial='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 840 410"><title>Java JVM memory model: stack vs heap</title><desc>Two thread-local stack frames contain local variables and references to objects in the shared heap.</desc>'
   +'<text x="24" y="34" font-size="26" font-weight="700" fill="ink">JVM memory at a glance</text><text x="24" y="58" font-size="14" fill="muted">Local method state lives in a thread stack; objects live in the shared heap.</text>'
   +'<rect x="24" y="85" width="345" height="285" rx="14" fill="neutral" stroke="neutral-border" stroke-width="1.4"/><rect x="471" y="85" width="345" height="285" rx="14" fill="neutral" stroke="neutral-border" stroke-width="1.4"/>'
   +'<g fill="ink"><text x="44" y="116" font-size="20" font-weight="700">Thread stack</text><text x="491" y="116" font-size="20" font-weight="700">Shared heap</text><text x="44" y="136" font-size="13">Method frames (LIFO)</text><text x="491" y="136" font-size="13">Objects and their fields</text></g>'
   +'<rect x="44" y="151" width="305" height="77" rx="10" fill="primary" stroke="primary-border" stroke-width="2"/><rect x="44" y="245" width="305" height="77" rx="10" fill="primary" stroke="primary-border" stroke-width="2"/>'
   +'<g fill="ink"><text x="60" y="174" font-size="16" font-weight="600">methodA()</text><text x="60" y="196" font-size="13">local int: 42</text><text x="60" y="214" font-size="13">userRef: object A</text><text x="60" y="268" font-size="16" font-weight="600">main()</text><text x="60" y="290" font-size="13">local boolean: true</text><text x="60" y="308" font-size="13">listRef: object B</text></g>'
   +'<rect x="491" y="151" width="305" height="77" rx="10" fill="storage" stroke="storage-border" stroke-width="2"/><rect x="491" y="245" width="305" height="77" rx="10" fill="storage" stroke="storage-border" stroke-width="2"/>'
   +'<g fill="ink"><text x="507" y="174" font-size="16" font-weight="600">Object A  ·  User</text><text x="507" y="196" font-size="13">name: "Ada"</text><text x="507" y="214" font-size="13">id: 101</text><text x="507" y="268" font-size="16" font-weight="600">Object B  ·  ArrayList</text><text x="507" y="290" font-size="13">size: 2</text><text x="507" y="308" font-size="13">elements: [A, …]</text></g>'
   +'<g stroke="edge" stroke-width="2"><line x1="349" y1="205" x2="485" y2="205"/><line x1="349" y1="299" x2="485" y2="299"/></g><g fill="edge"><polygon points="485 200 491 205 485 210"/><polygon points="485 294 491 299 485 304"/><text x="420" y="195" font-size="12" text-anchor="middle">reference</text><text x="420" y="289" font-size="12" text-anchor="middle">reference</text></g>'
   +'<g fill="ink" font-size="13"><text x="44" y="347">Each thread has its own stack.</text><text x="491" y="347">Reachable objects may be shared.</text></g><text x="24" y="397" fill="muted" font-size="12">Illustrative concept; actual JVM memory layout depends on implementation.</text></svg>';
  const render=async(text,streaming=false,svgSource=false)=>run(`(()=>{const out=document.getElementById('out');out.innerHTML=AiMagicMessageRenderer.render(${JSON.stringify(text)},{streaming:${streaming},svgSource:${svgSource}});if(!${streaming})AiMagicMessageRenderer.hydrate(out);})()`);
  const safeText='Java source becomes bytecode, which the JVM executes.\n\n'+fence('flow-svg',example);
  await render(safeText,true);assert.ok(await run("document.querySelector('[data-kind=flow-svg] .aiMagic-rich-pending')&&!document.querySelector('[data-kind=flow-svg] svg')"));
  await render(safeText);await wait("!!document.querySelector('[data-kind=flow-svg] .flow-diagram-card svg')");
  assert.equal(await run("document.querySelector('[data-kind=flow-svg] svg').getAttribute('aria-label')"),'Java compilation and execution');
  await render('The stack holds frames and references; heap objects may be shared.\n\n'+fence('flow-svg',spatial));
  await wait("!!document.querySelector('[data-kind=flow-svg] .flow-diagram-card svg')");
  const {makeDiagramPalette,rgbToHex,contrast}=await import(require('node:url').pathToFileURL(path.join(__dirname,'../chat-diagram-theme.mjs')).href);
  const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  let colors=new Set();
  for(const size of [[1100,900],[480,580]]){
   win.setContentSize(...size);await delay(100);
   for(const theme of palettes){
    await run(`(()=>{const r=document.documentElement,t=${JSON.stringify(theme)};r.classList.remove('theme-dark','theme-light');delete r.dataset.palette;if(['dark','light'].includes(t))r.classList.add('theme-'+t);else if(t!=='system'){r.dataset.palette=t;r.classList.add(t==='coatcard-light'?'theme-light':'theme-dark')}})()`);
    await delay(120);
    const m=await run("(()=>{const node=document.querySelector('[data-kind=flow-svg] svg'),canvas=node.closest('.aiMagic-mermaid'),r=node.getBoundingClientRect(),c=canvas.getBoundingClientRect();return {width:r.width,height:r.height,canvas:c.width,ink:node.querySelector('text').getAttribute('fill'),text:node.textContent,script:node.querySelectorAll('script,foreignObject,image').length,rects:[...node.querySelectorAll('rect')].map(x=>({fill:x.getAttribute('fill'),stroke:x.getAttribute('stroke')})),raw:(()=>{const read=v=>{const p=document.createElement('span');p.hidden=true;p.style.color='var('+v+')';document.body.append(p);const c=getComputedStyle(p).color;p.remove();return c};return {surface:read('--panel'),ink:read('--ink'),muted:read('--ink-2'),brand:read('--brand'),highContrast:document.documentElement.dataset.palette==='high-contrast'}})()}})()");
    assert.ok(m.width>0&&m.height>0&&m.width<=m.canvas+1,JSON.stringify({size,theme,m}));
    assert.match(m.ink,/^rgb/);assert.ok(m.text.includes('Thread stack')&&m.text.includes('Shared heap'));assert.equal(m.script,0);colors.add(m.ink);
    const roles=['neutral','neutral','primary','primary','storage','storage'];
    const expected=makeDiagramPalette(m.raw);
    for(let i=0;i<roles.length;i++){
      const role=roles[i],fill=rgbToHex(m.rects[i].fill),border=rgbToHex(m.rects[i].stroke),ink=rgbToHex(m.ink);
      assert.equal(fill,expected[role],theme+' '+role);assert.equal(border,expected[role+'Border'],theme+' '+role+' border');
      assert.ok(contrast(ink,fill)>=4.5&&contrast(border,fill)>=3,JSON.stringify({theme,role,fill,border,ink}));
    }
    if(size[0]===1100&&['coatcard-dark','coatcard-light'].includes(theme)&&process.env.AIMAGIC_STATIC_VECTOR_SNAPSHOT_DIR){
      const dir=fs.realpathSync.native(process.env.AIMAGIC_STATIC_VECTOR_SNAPSHOT_DIR),tmp=fs.realpathSync.native(os.tmpdir());
      assert.ok(path.dirname(dir).toLowerCase()===tmp.toLowerCase()&&path.basename(dir).startsWith('flow-vector-snapshot-'));
      const painted=new Promise(resolve=>win.webContents.once('paint',(_e,_d,img)=>resolve(img)));win.webContents.invalidate();
      const img=await Promise.race([painted,delay(1000).then(()=>win.webContents.capturePage())]);assert.ok(!img.isEmpty());fs.writeFileSync(path.join(dir,'jvm-stack-heap-'+theme+'.png'),img.toPNG());
    }
   }
  }
  assert.ok(colors.size>=4);
  await run("window.savedVectors=[];window.api={downloadChatAsset:async (x,revision)=>{fixtureDownloadRevisions.push(revision);if(revision!==fixtureOwnerRevision)return {ok:false,error:'Private storage session changed.'};savedVectors.push(x);return {ok:true}}};document.querySelector('[data-kind=flow-svg] .flow-diagram-expand').click()");
  await wait("!!document.querySelector('.flow-diagram-viewport svg')");
  await run("document.querySelector('.flow-diagram-dialog .flow-diagram-download').click()");
  await wait("savedVectors.length===1");const expanded=await run("savedVectors[0]");
  const {parseAsset}=require('../chat-asset-download');assert.ok(parseAsset(expanded));assert.equal(expanded.kind,'diagram');assert.match(expanded.content,/Thread stack/);assert.match(expanded.content,/Shared heap/);
  await run("document.querySelector('.flow-diagram-close').click()");await wait("!document.querySelector('.flow-diagram-dialog')");
  await run("document.querySelector('[data-kind=flow-svg] .flow-diagram-download').click()");await wait("savedVectors.length===2");assert.ok(parseAsset(await run('savedVectors[1]')));
  // Exercise all semantic pairs on every theme, including decision/terminal,
  // and confirm the expanded viewer refreshes the same opaque palette.
  const roleNames=['primary','decision','storage','terminal','neutral'];
  const roleProbe=svg('<title>Semantic palette fixture</title>'+roleNames.map((role,i)=>'<rect x="'+(12+i*124)+'" y="20" width="110" height="60" rx="8" fill="'+role+'" stroke="'+role+'-border" stroke-width="2"/>').join('')+'<rect x="12" y="100" width="60" height="35" fill="#336699"/><text x="20" y="157" fill="ink">Fixture</text>');
  await render(fence('flow-svg',roleProbe));
  await run("document.querySelector('[data-kind=flow-svg] .flow-diagram-expand').click()");
  await wait("!!document.querySelector('.flow-diagram-viewport svg')");
  for(const theme of palettes){
    await run(`(()=>{const r=document.documentElement,t=${JSON.stringify(theme)};r.classList.remove('theme-dark','theme-light');delete r.dataset.palette;if(['dark','light'].includes(t))r.classList.add('theme-'+t);else if(t!=='system'){r.dataset.palette=t;r.classList.add(t==='coatcard-light'?'theme-light':'theme-dark')}})()`);
    await delay(140);
    const pair=await run("(()=>{const inSvg=document.querySelector('[data-kind=flow-svg] svg'),exSvg=document.querySelector('.flow-diagram-viewport svg');const read=s=>[...s.querySelectorAll('rect')].map(x=>({fill:x.getAttribute('fill'),stroke:x.getAttribute('stroke')}));return {inline:read(inSvg),expanded:read(exSvg),ink:inSvg.querySelector('text').getAttribute('fill')}})()");
    assert.deepEqual(pair.inline,pair.expanded,theme+' expanded theme matches inline');
    for(const p of pair.inline.slice(0,5)){const fill=rgbToHex(p.fill),border=rgbToHex(p.stroke),ink=rgbToHex(pair.ink);assert.ok(contrast(ink,fill)>=4.5&&contrast(border,fill)>=3,JSON.stringify({theme,p}));}
    assert.equal(pair.inline[5].fill,'#336699',theme+' explicit hex remains unchanged');
  }
  await run("document.querySelector('.flow-diagram-dialog .flow-diagram-download').click()");
  await wait("savedVectors.length===3");assert.ok(parseAsset(await run('savedVectors[2]')));
  await run("document.querySelector('.flow-diagram-close').click()");await wait("!document.querySelector('.flow-diagram-dialog')");
  // Typical model raw SVG with bounded local paint definitions is rendered,
  // never duplicated as code. Repeated source IDs are rewritten per diagram.
  const painted=svg('<defs><linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="primary"/><stop offset="100%" stop-color="storage"/></linearGradient><radialGradient id="glow"><stop offset="0" stop-color="terminal"/><stop offset="1" stop-color="neutral"/></radialGradient><pattern id="gridDots" patternUnits="userSpaceOnUse" width="24" height="24"><circle cx="3" cy="3" r="1" fill="neutral-border"/></pattern></defs><rect x="0" y="0" width="640" height="240" fill="url(#bgGrad)"/><rect x="0" y="0" width="640" height="240" fill="url(#gridDots)"/><circle cx="320" cy="120" r="70" fill="url(#glow)"/><text x="320" y="120" font-size="18" text-anchor="middle" fill="ink" font-family="Arial, sans-serif" font-style="italic">Local paints</text><line x1="10" y1="10" x2="630" y2="10" stroke="edge" stroke-dasharray="6 3"/>').replace('<svg ','<svg role="img" aria-label="Java hierarchy with local paints" preserveAspectRatio="xMidYMid meet" ');
  await render(fence('svg',painted).slice(0,-3),true);
  assert.ok(await run("document.querySelector('[data-kind=flow-svg] .aiMagic-rich-pending')&&!document.querySelector('#out pre')"));
  await render(fence('svg',painted)+'\n\n'+fence('svg',painted));
  assert.equal(await run("document.querySelectorAll('.flow-diagram-card').length"),2);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),0);
  assert.equal(await run("new Set([...document.querySelectorAll('#out defs [id]')].map(n=>n.id)).size"),6);
  assert.equal(await run("document.querySelector('#out .flow-diagram-card svg').getAttribute('aria-label')"),'Java hierarchy with local paints');
  assert.equal(await run("document.querySelector('#out .flow-diagram-card line').getAttribute('stroke-dasharray')"),'6 3');
  assert.ok(await run("[...document.querySelectorAll('#out .flow-diagram-card svg')].every(s=>[...s.querySelectorAll('[fill^=url]')].every(n=>s.querySelector('#'+n.getAttribute('fill').slice(5,-1))))"));
  await run("document.querySelector('.flow-diagram-card .flow-diagram-download').click()");await wait("savedVectors.length===4");assert.ok(parseAsset(await run('savedVectors[3]')));
  await render(fence('svg',painted),false,true);assert.equal(await run("document.querySelectorAll('.aiMagic-code-container').length"),1);
  assert.equal(await run("document.querySelector('.aiMagic-download-btn').dataset.fileName"),'code.txt');
  assert.equal(await run("document.querySelectorAll('.flow-diagram-card').length"),0);
  // Regression: Test4 emitted a fenced XML org chart with percentage root size
  // and comments in defs. The renderer must recognize the content, not its fence label.
  const hierarchy='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="100%" height="100%">\n'
    +'<defs><!-- Background Gradient --><linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/></linearGradient></defs>\n\n'
    +'<rect width="100%" height="100%" fill="url(#bgGrad)"/><text x="600" y="80" text-anchor="middle" fill="#fff" font-size="30" font-weight="bold">Illustrative organizational hierarchy</text>\n'
    +'<g fill="#1a365d" stroke="#2b6cb0" stroke-width="2"><rect x="450" y="140" width="300" height="95" rx="12"/><rect x="140" y="420" width="370" height="130" rx="12"/><rect x="690" y="420" width="370" height="130" rx="12"/></g>\n'
    +'<g stroke="#94a3b8" stroke-width="4" fill="none"><path d="M600 235 V330 H325 V420"/><path d="M600 330 H875 V420"/></g><g fill="#fff" text-anchor="middle" font-size="28"><text x="600" y="198">Executive team</text><text x="325" y="490">Engineering</text><text x="875" y="490">Operations</text></g>\n</svg>';
  for(const lang of ['xml','html','','text','plaintext','markup']){
    const source=fence(lang,hierarchy);
    await render(source.slice(0,230),true);
    assert.equal(await run("document.querySelectorAll('#out .aiMagic-rich-pending').length"),1,lang+' streaming');
    assert.doesNotMatch(await run("document.getElementById('out').textContent"),/<svg|linearGradient|viewBox/);
    await render(source);
    assert.equal(await run("document.querySelectorAll('#out .flow-diagram-card').length"),1,lang+' hierarchy');
    assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),0);
    assert.ok(await run("document.querySelector('#out .flow-diagram-card svg').textContent.includes('Executive team')"));
    assert.ok(await run("!document.querySelector('#out .flow-diagram-card svg').innerHTML.includes('Background Gradient')"));
  }
  const prefixed='<?xml version="1.0" encoding="UTF-8"?>\n<!-- chart -->\n'+hierarchy;
  await render('A hierarchy.\n\n'+prefixed+'\n\nMore context.');
  assert.equal(await run("document.querySelectorAll('#out .flow-diagram-card').length"),1,'raw multiline with XML declaration and comments');
  assert.match(await run("document.getElementById('out').textContent"),/More context/);
  await render(fence('xml','<config><theme>dark</theme></config>')+'\n\n'+fence('html','<div><svg>example</svg></div>'));
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),2,'non-vector code');
  await render(fence('xml',hierarchy),false,true);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),1,'explicit SVG source');
  assert.equal(await run("document.querySelector('#out .aiMagic-download-btn').dataset.fileName"),'code.txt');
  await render(fence('xml',hierarchy));
  await run("document.querySelector('#out .flow-diagram-card .flow-diagram-download').click()");await wait("savedVectors.length===5");assert.ok(parseAsset(await run('savedVectors[4]')));
  if(process.env.AIMAGIC_SVG_XML_SNAPSHOT){win.setContentSize(1100,900);await delay(180);const painted=new Promise(resolve=>win.webContents.once('paint',(_e,_d,img)=>resolve(img)));win.webContents.invalidate();const img=await Promise.race([painted,delay(1000).then(()=>win.webContents.capturePage())]);assert.ok(!img.isEmpty());fs.writeFileSync(path.join(__dirname,'svg-xml-preview.png'),img.toPNG());}
  // Malformed model-generated duplicate download block with recovery prose and
  // nested fence must not expose invalid XML by default or offer .xml saving.
  const malformed='Downloadable SVG:\n~~~svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 50" aria-label="broken < input">\nRecovery prose\n<rect width="50" height="50"/>\n</svg>';
  const mixed=fence('flow-svg',example)+'\n\n'+fence('xml',malformed);
  await render(mixed.slice(0,-3),true);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-rich-pending').length"),2);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),0);
  await render(mixed);
  assert.equal(await run("document.querySelectorAll('#out .flow-diagram-card').length"),1);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-vector-fallback').length"),1);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),0);
  await run("document.querySelector('#out .aiMagic-vector-fallback summary').click()");await wait("!!document.querySelector('#out .aiMagic-vector-fallback .aiMagic-download-btn')");
  assert.equal(await run("document.querySelector('#out .aiMagic-vector-fallback .aiMagic-download-btn').dataset.fileName"),'code.txt');
  assert.match(await run("document.querySelector('#out .aiMagic-vector-fallback .aiMagic-code-lang').textContent"),/text only/i);
  await render(fence('xml',malformed),false,true);
  assert.equal(await run("document.querySelector('#out .aiMagic-download-btn').dataset.fileName"),'code.txt');
  assert.match(await run("document.querySelector('#out .aiMagic-code-lang').textContent"),/text only/i);
  await render(fence('xml','<config><svg/></config>'));
  assert.equal(await run("document.querySelector('#out .aiMagic-download-btn').dataset.fileName"),'code.xml');
  // Recover only complete, unambiguous benign formatting without changing
  // labels or geometry; unsafe and genuinely truncated XML remains blocked.
  const repaired='<svg width="360px" height="160px"><title>Repair fixture</title><rect x="10px" y="10px" width="340px" height="130px" rx="8" style="fill: rgb(25, 50, 75);stroke:#3388aa;stroke-width: 2px"/><text x="180" y="80" style="font-size:16px;font-weight:bold;fill:#fff;text-anchor:middle">Exact label &amp; data 37</text></svg>';
  const wrapped='Downloadable SVG:\n~~~svg\n'+example+'\n~~~';
  await render(fence('xml',repaired)+'\n\n'+fence('xml',wrapped));
  assert.equal(await run("document.querySelectorAll('#out [data-recovered=true] .flow-diagram-card').length"),2);
  assert.ok(await run("document.querySelector('#out [data-recovered=true] svg').getAttribute('viewBox')==='0 0 360 160'"));
  assert.ok(await run("document.querySelector('#out [data-recovered=true] rect').getAttribute('fill')==='#19324b'"));
  assert.match(await run("document.querySelector('#out [data-recovered=true] svg').textContent"),/Exact label & data 37/);
  assert.equal(await run("document.querySelectorAll('#out [data-recovered=true] svg [style]').length"),0);
  await run("document.querySelector('#out [data-recovered=true] .flow-diagram-expand').click()");await wait("!!document.querySelector('.flow-diagram-viewport svg')");
  assert.match(await run("document.querySelector('.flow-diagram-viewport svg').textContent"),/Exact label & data 37/);
  await run("document.querySelector('.flow-diagram-dialog .flow-diagram-download').click()");await wait("savedVectors.length===6");assert.ok(parseAsset(await run('savedVectors[5]')));
  await run("document.querySelector('.flow-diagram-close').click()");
  const attacks=[
    repaired.replace('fill: rgb(25, 50, 75)','fill:url(https://example.invalid/evil)'),
    repaired.replace('stroke:#3388aa','position:fixed'),
    repaired.replace('stroke:#3388aa','stroke:#3388aa;stroke:#112233'),
    repaired.replace('stroke:#3388aa','stroke:#3388aa!important'),
    repaired.replace('</svg>','<script>window.__pwned=1</script></svg>'),
    repaired.replace('</svg>',''),
    repaired.replace('height="160px"','height="100%"'),
    '<script>window.__pwned=1</script>\n'+repaired,
    repaired+'\n'+repaired,

    svg('<!-- inert comment with <script>bad</script> --><script>window.__pwned=1</script>'),
    svg('<!-- broken -- comment --><rect/>'),
    hierarchy.replace('width="100%"','width="999999%"'),
    hierarchy.replace('<!-- Background Gradient -->','<?xml-stylesheet href="https://example.invalid/x"?>'),

    svg('<script>window.__pwned=1</script>'),svg('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">evil</div></foreignObject>'),
    svg('<image href="https://example.invalid/x"/>'),svg('<a href="javascript:alert(1)"><text>bad</text></a>'),
    svg('<rect onload="alert(1)" width="50" height="20"/>'),svg('<rect style="fill:url(https://example.invalid/x)"/>'),
    svg('<style>@import "https://example.invalid/x";</style>'),svg('<rect fill="url(&#x68;ttps://example.invalid/x)"/>'),
    svg('<use href="#foo"/>'),svg('<rect xml:base="https://example.invalid/"/>'),svg('<animate attributeName="x"/>'),
    svg('<g xmlns="http://www.w3.org/1999/xhtml"><div/></g>'),svg('<rect id="bad"/>'),svg('<rect fill="var(--bad)"/>'),svg('<rect fill="primary-border url(https://example.invalid/x)"/>'),svg('<rect stroke="decision-border;stroke:url(https://example.invalid/x)"/>'),
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>'+svg('<text>&x;</text>'),
    '<?xml-stylesheet href="https://example.invalid/x"?>'+svg('<text>bad</text>'),
    svg('<path d="M0 0 L1e309 3"/>'),svg('<g>'.repeat(14)+'</g>'.repeat(14)),svg('<rect/>'.repeat(301)),svg('<text>'+'a'.repeat(70000)+'</text>'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 20"><text>bad</text></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><text>bad</text></svg>',
    svg('<defs><linearGradient id="p" href="https://example.invalid"><stop offset="0" stop-color="ink"/><stop offset="1" stop-color="surface"/></linearGradient></defs>'),
    svg('<defs><pattern id="p" patternUnits="userSpaceOnUse" width="12" height="12"><rect fill="url(#p)" width="10" height="10"/></pattern></defs><rect fill="url(#p)" width="100" height="100"/>'),
    svg('<defs><pattern id="p" patternUnits="userSpaceOnUse" width=".01" height=".01"><circle r="1"/></pattern></defs>'),
    svg('<defs><linearGradient id="p"><stop offset="0" stop-color="url(#p)"/><stop offset="1" stop-color="ink"/></linearGradient></defs>'),
    svg('<defs><linearGradient id="x"><stop offset="0" stop-color="ink"/><stop offset="1" stop-color="surface"/></linearGradient><radialGradient id="x"><stop offset="0" stop-color="ink"/><stop offset="1" stop-color="surface"/></radialGradient></defs>'),
    svg('<rect fill="url(#unknown)" width="10" height="10"/>'),svg('<rect font-family="evil, url(https://example.invalid)"/>'),svg('<rect role="button"/>'),svg('<rect aria-label="no"/>'),svg('<rect stroke-dasharray="-1 2"/>'),
    svg('<defs><linearGradient id="x"><stop offset="0" stop-color="ink"/><stop offset="1" stop-color="surface"/></linearGradient></defs><rect fill="url(#x) url(https://evil.invalid)" width="10" height="10"/>'),
  ];
  await render(attacks.map(c=>fence('flow-svg',c)).join('\n\n')+'\n\n'+fence('svg',example));
  assert.equal(await run("document.querySelectorAll('#out .flow-diagram-card').length"),1);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),0);
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-vector-fallback [role=status]').length"),attacks.length);
  await run("document.querySelector('#out .aiMagic-vector-fallback summary').click()");
  await wait("!!document.querySelector('#out .aiMagic-vector-fallback .aiMagic-code-container')");
  assert.equal(await run("document.querySelector('#out .aiMagic-vector-fallback .aiMagic-download-btn').dataset.fileName"),'code.txt');
  assert.ok(await run("!document.querySelector('#out img,#out iframe,#out script,#out foreignObject')"));
  assert.equal(await run("window.__pwned||0"),0);
  assert.match(await run("document.querySelector('#out .aiMagic-vector-fallback [role=status]').textContent"),/No downloadable diagram was created/);
  // Render the exact signed-in QA prompt's deterministic reply in both
  // compact and wide views, then exercise the actual native export validator.
  const qaPrompt='Draw a flowchart with four boxes Start \u2192 Validate \u2192 Ship \u2192 Done. Show it inline and provide a downloadable SVG.';
  const local=require('../chat-visual-regeneration').explicitFlowchartAnswer(qaPrompt);assert.ok(local);
  for(const size of [[480,580],[1100,900]]){
   win.setContentSize(...size);await render(local);await wait("!!document.querySelector('#out .flow-diagram-card svg')");
   const counts=await run("(()=>{const svg=document.querySelector('#out .flow-diagram-card svg');return {rects:svg.querySelectorAll('rect').length,arrows:svg.querySelectorAll('polygon').length,lines:svg.querySelectorAll('line').length,labels:[...svg.querySelectorAll('text')].map(x=>x.textContent),fallback:!!document.querySelector('#out .aiMagic-vector-fallback')}})()");
   assert.deepEqual(counts,{rects:4,arrows:3,lines:3,labels:['Flowchart','Start','Validate','Ship','Done'],fallback:false});
  }
  await run("window.savedVectors=[];document.querySelector('#out .flow-diagram-download').click()");await wait("savedVectors.length===1");const exact=await run('savedVectors[0]');
  assert.ok(parseAsset(exact));assert.equal(exact.kind,'diagram');assert.match(exact.content,/Start/);assert.match(exact.content,/Validate/);assert.match(exact.content,/Ship/);assert.match(exact.content,/Done/);assert.equal((exact.content.match(/<rect /g)||[]).length,5);assert.equal((exact.content.match(/<rect [^>]*rx="12"/g)||[]).length,4); // Four nodes plus the trusted standalone background.
  // Exact Test15 prompt through its semantic shortcut. Verify orientation
  // and fixed requested colors across all ambient themes and real SVG export.
  const designedPrompt='Create a four-box horizontal SVG flowchart: Start \u2192 Validate \u2192 Ship \u2192 Done. Use a cream, burgundy and olive color theme, with readable labels and balanced margins. Render it inline in chat and provide the downloadable SVG, not source code.';
  const designed=require('../chat-visual-regeneration').explicitFlowchartAnswer(designedPrompt);assert.ok(designed);
  await render(designed);
  for(const theme of palettes){
   await run(`(()=>{const r=document.documentElement,t=${JSON.stringify(theme)};r.classList.remove('theme-dark','theme-light');delete r.dataset.palette;if(['dark','light'].includes(t))r.classList.add('theme-'+t);else if(t!=='system'){r.dataset.palette=t;r.classList.add(t==='coatcard-light'?'theme-light':'theme-dark')}})()`);
   await delay(110);
   const g=await run("(()=>{const svg=document.querySelector('#out .flow-diagram-card svg'),rects=[...svg.querySelectorAll('rect[rx]')];return {background:svg.querySelector('rect').getAttribute('fill'),x:rects.map(r=>Number(r.getAttribute('x'))),y:rects.map(r=>r.getAttribute('y')),fill:rects.map(r=>r.getAttribute('fill')),arrows:svg.querySelectorAll('polygon').length}})()");
   assert.equal(g.background,'#fffdd0');assert.deepEqual(g.x,[42,356,670,984]);assert.equal(new Set(g.y).size,1);assert.deepEqual(g.fill,['#808000','#800020','#800020','#808000']);assert.equal(g.arrows,3);
  }
  await run("window.savedVectors=[];document.querySelector('#out .flow-diagram-download').click()");await wait("savedVectors.length===1");const designedAsset=await run('savedVectors[0]');assert.ok(parseAsset(designedAsset));assert.match(designedAsset.content,/#fffdd0/);assert.match(designedAsset.content,/#800020/);assert.match(designedAsset.content,/#808000/);assert.match(designedAsset.content,/x="984" y="93"/);
  // Export must not prepend a duplicate panel backdrop rect when the SVG already starts with an opaque full-viewBox rect.
  const inlineRectCount=await run("document.querySelector('#out .flow-diagram-card svg').querySelectorAll('rect').length");
  assert.equal((designedAsset.content.match(/<rect /g)||[]).length,inlineRectCount,'export rect count matches inline DOM (no duplicate backdrop)');
  // Regression: warm cream/burgundy/olive Start -> Validate -> Ship -> Done SVG
  // using <marker>, marker-end, Georgia serif, transform translate, and letter-spacing.
  const authoredFlow='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 180" width="760" height="180">'
    +'<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#6b2737"/></marker></defs>'
    +'<rect x="0" y="0" width="760" height="180" rx="14" fill="#faf3e0" stroke="#556b2f" stroke-width="2"/>'
    +'<g transform="translate(28, 56)"><rect x="0" y="0" width="140" height="68" rx="10" fill="#6b2737"/><text x="70" y="40" text-anchor="middle" font-family="Georgia, serif" font-size="16" letter-spacing="0.5" fill="#faf3e0">Start</text></g>'
    +'<g transform="translate(216, 56)"><rect x="0" y="0" width="140" height="68" rx="10" fill="#556b2f"/><text x="70" y="40" text-anchor="middle" font-family="Georgia, serif" font-size="16" fill="#faf3e0">Validate</text></g>'
    +'<g transform="translate(404, 56)"><rect x="0" y="0" width="140" height="68" rx="10" fill="#6b2737"/><text x="70" y="40" text-anchor="middle" font-family="Georgia, serif" font-size="16" fill="#faf3e0">Ship</text></g>'
    +'<g transform="translate(592, 56)"><rect x="0" y="0" width="140" height="68" rx="10" fill="#556b2f"/><text x="70" y="40" text-anchor="middle" font-family="Georgia, serif" font-size="16" fill="#faf3e0">Done</text></g>'
    +'<line x1="168" y1="90" x2="212" y2="90" stroke="#6b2737" stroke-width="2.5" marker-end="url(#arrow)"/>'
    +'<line x1="356" y1="90" x2="400" y2="90" stroke="#6b2737" stroke-width="2.5" marker-end="url(#arrow)"/>'
    +'<line x1="544" y1="90" x2="588" y2="90" stroke="#6b2737" stroke-width="2.5" marker-end="url(#arrow)"/>'
    +'</svg>';
  await render(fence('svg',authoredFlow));
  await wait("!!document.querySelector('#out .flow-diagram-card svg')");
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-vector-fallback').length"),0,'marker/serif/transform flow renders inline');
  assert.equal(await run("document.querySelectorAll('#out defs marker').length"),1);
  assert.ok(await run("document.querySelector('#out line').getAttribute('marker-end').startsWith('url(#flowVector')"));
  await run("window.savedVectors=[];document.querySelector('#out .flow-diagram-download').click()");await wait("savedVectors.length===1");
  assert.ok(parseAsset(await run('savedVectors[0]')));
  // Unsafe marker/transform variants must remain rejected.
  const hugeMidPts=Array.from({length:40},(_,i)=>`${i*10} ${i%2?20:40}`).join(' ');
  const badAuthored=[
    authoredFlow.replace('marker-end="url(#arrow)"','marker-end="url(https://example.invalid/m)"'),
    authoredFlow.replace('transform="translate(28, 56)"','transform="scale(99)"'),
    authoredFlow.replace('transform="translate(28, 56)"','transform="url(https://example.invalid)"'),
    authoredFlow.replace('</marker>','<script>window.__pwned=1</script></marker>'),
    // Def-kind separation: marker-end -> linearGradient, fill -> marker.
    authoredFlow.replace('</defs>','<linearGradient id="grad"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient></defs>').replace('marker-end="url(#arrow)"','marker-end="url(#grad)"'),
    authoredFlow.replace('fill="#6b2737"','fill="url(#arrow)"'),
    // Oversized markerWidth.
    authoredFlow.replace('markerWidth="6"','markerWidth="500"'),
    // Nested cumulative scale > 10 (4 * 4 = 16).
    authoredFlow.replace('<g transform="translate(28, 56)">','<g transform="scale(4)"><g transform="scale(4)">').replace('</g>','</g></g>'),
    // Excessive marker-mid amplification on a huge polyline (40 vertices > 32).
    authoredFlow.replace('</svg>',`<polyline points="${hugeMidPts}" fill="none" stroke="#000" marker-mid="url(#arrow)"/></svg>`),
    // Implicit-lineto <path> with 40 vertices (> 32) using only M and L commands.
    authoredFlow.replace('</svg>',`<path d="M0 0 L ${hugeMidPts}" fill="none" stroke="#000" marker-mid="url(#arrow)"/></svg>`),
  ];
  await render(badAuthored.map(c=>fence('flow-svg',c)).join('\n\n'));
  assert.equal(await run("document.querySelectorAll('#out .flow-diagram-card').length"),0,'unsafe marker/transform rejected');
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-vector-fallback').length"),badAuthored.length);
  assert.equal(await run("window.__pwned||0"),0);
  // Verify sanitized vector error reason codes are attached on fallback.
  assert.match(await run("document.querySelector('#out .aiMagic-vector-fallback [role=status]').dataset.vectorError||''"),/^(?:SVG|REPAIR)_[A-Z0-9_]+$/);
  // Safe UML/architecture SVG using rgba, #rrggbbaa, transparent, xml:space="preserve",
  // font-weight="800", Fira Code monospace, fill-rule, vector-effect, letter-spacing,
  // translateX, and stroke-dashoffset renders inline without falling back.
  const safeUml='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 180" width="420" height="180">'
    +'<rect x="0" y="0" width="420" height="180" rx="12" fill="rgba(248, 250, 252, 0.95)" stroke="#334155cc" stroke-width="1.5" vector-effect="non-scaling-stroke"/>'
    +'<g transform="translateX(16)">'
    +'<rect x="0" y="20" width="180" height="120" rx="8" fill="#ffffff" stroke="#0f172a" stroke-width="1.5"/>'
    +'<path d="M0 54 L180 54" fill="transparent" fill-rule="evenodd" stroke="#64748b" stroke-dasharray="4 3" stroke-dashoffset="2"/>'
    +'<text x="12" y="42" font-size="14" font-weight="800" letter-spacing="0.05em" fill="#0f172a">ServiceInterface</text>'
    +'<text x="12" y="80" xml:space="preserve" font-family="Fira Code, monospace" font-size="12" fill="#334155">+ getUser(): User</text>'
    +'</g></svg>';
  await render(fence('svg',safeUml));
  await wait("!!document.querySelector('#out .flow-diagram-card svg')");
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-vector-fallback').length"),0,'safe UML/architecture SVG should render inline');
  assert.equal(await run("document.querySelector('#out .flow-diagram-card svg g[transform]').transform.baseVal.consolidate().matrix.e"),16);
  await render(fence('flow-svg',safeUml.slice(0,-6)));
  assert.equal(await run("document.querySelector('#out [role=status]').dataset.vectorError"),'SVG_POSSIBLY_TRUNCATED');
  const {DIAGRAM_EXAMPLE}=require('../chat-diagram-spec');
  await render(fence('flow-svg',DIAGRAM_EXAMPLE));
  await wait("!!document.querySelector('#out .flow-diagram-card svg')");
  assert.ok(await run("document.querySelector('#out .flow-diagram-card svg').textContent.includes('Processing')"));
  // App's structured semantic graph is rendered through the same strict SVG gate.
  const spec={type:'diagram',title:'Class hierarchy',nodes:[{id:'base',label:'Base class',role:'neutral'},{id:'reader',label:'Reader interface',role:'primary'},{id:'repository',label:'Repository',role:'storage'}],edges:[{from:'base',to:'reader',label:'extends'},{from:'reader',to:'repository',label:'uses'}],legend:[{role:'storage',label:'Data access'}]};
  await render(fence('flow-svg',JSON.stringify(spec)));
  await wait("!!document.querySelector('#out .flow-diagram-card svg')");
  assert.equal(await run("document.querySelectorAll('#out svg polygon').length"),2);
  assert.ok(await run("document.querySelector('#out .flow-diagram-card svg').textContent.includes('Reader interface')"));
  assert.equal(await run("document.querySelectorAll('#out .aiMagic-code-container').length"),0);
  await render(fence('flow-svg',JSON.stringify({...spec,edges:[...spec.edges,{from:'repository',to:'base'}]})));
  assert.equal(await run("document.querySelector('#out [role=status]').dataset.vectorError"),'DIAGRAM_SPEC_INVALID');
  // A corrupt hydrated source must not abort theme refresh for other diagrams.
  await render(fence('flow-svg',example)+'\n\n'+fence('flow-svg',spatial));
  await wait("document.querySelectorAll('#out [data-kind=flow-svg] .flow-diagram-card svg').length===2");
  await run("(()=>{const [bad,good]=document.querySelectorAll('#out [data-kind=flow-svg]');bad.dataset.src='%invalid-base64%';window.goodBeforeTheme=good.querySelector('svg');window.themeErrors=[];window.addEventListener('error',e=>window.themeErrors.push(e.message));const root=document.documentElement;root.classList.remove('theme-dark');root.classList.add('theme-light');delete root.dataset.palette;})()");
  await wait("!!document.querySelector('#out .aiMagic-vector-fallback')&&document.querySelector('#out [data-kind=flow-svg] svg')!==window.goodBeforeTheme");
  assert.equal(await run("window.themeErrors.length"),0);
  assert.equal(await run("document.querySelectorAll('#out .flow-diagram-card svg').length"),1);
  assert.equal(await run("document.querySelector('#out .aiMagic-vector-fallback .flow-diagram-download')===null"),true);
  // Existing controls must retain their render-time revision even after the host changes.
  assert.ok(await run('fixtureDownloadRevisions.length>0&&fixtureDownloadRevisions.every(r=>r===1)'));
  await render(fence('flow-svg',example));await wait("!!document.querySelector('#out .flow-diagram-card svg')");
  const prior=await run('fixtureDownloadRevisions.length'),saved=await run('savedVectors.length');
  await run("window.fixtureOwnerRevision=2;document.getElementById('out').dataset.ownerRevision='2';document.querySelector('#out .flow-diagram-download').click()");
  await wait('fixtureDownloadRevisions.length==='+String(prior+1));assert.equal(await run('fixtureDownloadRevisions.at(-1)'),1);assert.equal(await run('savedVectors.length'),saved);
  await render(fence('flow-svg',example));await wait("!!document.querySelector('#out .flow-diagram-card svg')");await run("document.querySelector('#out .flow-diagram-download').click()");await wait('savedVectors.length==='+String(saved+1));assert.equal(await run('fixtureDownloadRevisions.at(-1)'),2);
  assert.equal(external,0);console.log('18 theme/viewport fits, 9 expanded semantic palettes, three native-validated SVG exports, '+attacks.length+' hostile cases safely shown as source.');
  win.destroy();app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
}
