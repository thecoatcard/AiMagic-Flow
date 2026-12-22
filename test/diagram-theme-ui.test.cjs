'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('actual Mermaid diagrams preserve geometry, labels and switch all theme palettes safely',{skip:process.platform!=='win32'},()=>{
    const temp=fs.realpathSync(os.tmpdir()), profile=fs.mkdtempSync(path.join(temp,'flow-diagram-fixture-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try{
      const bundle=path.join(profile,'mermaid.js');
      require('esbuild').buildSync({entryPoints:[path.resolve(__dirname,'../chat-mermaid.mjs')],bundle:true,minify:true,format:'iife',platform:'browser',outfile:bundle});
      const r=require('node:child_process').spawnSync(require('electron'),[__filename,profile,bundle],{env,encoding:'utf8',windowsHide:true,timeout:120000});
      if(r.error)throw r.error;assert.equal(r.status,0,r.stdout+r.stderr);console.log(r.stdout);
    }finally{
      if(path.dirname(fs.realpathSync(profile))===temp&&path.basename(profile).startsWith('flow-diagram-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
  const {app,BrowserWindow,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    let externalRequests=0;
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_details,reply)=>{externalRequests++;reply({cancel:true})});
    const win=new BrowserWindow({show:false,width:920,height:740,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:true,backgroundThrottling:false}});
    await win.loadFile(path.join(__dirname,'diagram-playground.html'));
    await win.webContents.executeJavaScript(`window.AiMagicMermaidUrl=${JSON.stringify(pathToFileURL(process.argv[3]).href)}`);
    const run=fn=>win.webContents.executeJavaScript('('+fn.toString()+')()');
    const waitFor=async fn=>{const limit=Date.now()+12000;while(!await run(fn)){assert.ok(Date.now()<limit,'Timeout: '+fn);await delay(30);}};
    const render=async blocks=>win.webContents.executeJavaScript(`(()=>{const out=document.getElementById('out');out.innerHTML=AiMagicMessageRenderer.render(${JSON.stringify(blocks.join('\n\n'))});AiMagicMessageRenderer.hydrate(out);})()`);
    const fence=(code)=>'\x60\x60\x60mermaid\n'+code+'\n\x60\x60\x60';
    const overview='## Java architecture\n\n'+fence('flowchart TD\n  subgraph JDK["Java Development Kit · JDK"]\n    C["Java compiler"]\n    subgraph JRE["Java Runtime Environment · JRE"]\n      JVM["Java Virtual Machine · JVM"]\n      Lib["Runtime class libraries"]\n    end\n  end\n  Source["Java source"] --> C\n  C -->|bytecode| JVM\n  JVM --- Lib');
    await render([overview]);
    await waitFor(()=>!!document.querySelector('.aiMagic-mermaid svg')&&!document.querySelector('[aria-busy=true]'));
    const read=()=>run(()=>{
      const svg=document.querySelector('.aiMagic-mermaid svg');
      const node=svg.querySelector('.node rect, .node path, .node polygon');const probe=document.createElement('span');probe.style.color='var(--panel)';document.body.append(probe);
      const surface=getComputedStyle(probe).color;probe.style.color='var(--brand)';const brand=getComputedStyle(probe).color;probe.style.color='var(--ink)';const ink=getComputedStyle(probe).color;probe.style.color='var(--ink-2)';const muted=getComputedStyle(probe).color;
      const result={id:svg.id,fill:getComputedStyle(node).fill,surface,brand,ink,muted,labels:svg.textContent,role:svg.getAttribute('role'),shapes:[...svg.querySelectorAll('.node')].map(n=>({class:n.getAttribute('class'),shape:n.dataset.shape,children:[...n.children].map(c=>c.tagName)}))};probe.remove();return result;
    });
    const palettes=['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
    const {makeDiagramPalette,rgbToHex}=await import(pathToFileURL(path.join(__dirname,'../chat-diagram-theme.mjs')).href);
    const fills=new Set(), surfaces=new Set();
    for(const theme of palettes){
      const before=(await read()).id;
      await win.webContents.executeJavaScript(`(()=>{const root=document.documentElement,t=${JSON.stringify(theme)};root.classList.remove('theme-dark','theme-light');delete root.dataset.palette;if(['dark','light'].includes(t))root.classList.add('theme-'+t);else if(t!=='system'){root.dataset.palette=t;root.classList.add(t==='coatcard-light'?'theme-light':'theme-dark')}})()`);
      const deadline=Date.now()+12000;
      for(;;){ const current=await run(()=>({id:document.querySelector('.aiMagic-mermaid svg')?.id,busy:!!document.querySelector('[aria-busy=true]')}));if(current.id&&current.id!==before&&!current.busy)break;assert.ok(Date.now()<deadline,'Theme update timed out '+theme);await delay(30); }
      const result=await read();assert.match(result.labels,/Java Virtual\s*Machine/);assert.match(result.labels,/Runtime class\s*libraries/);assert.equal(result.role,'img');
      const expected=makeDiagramPalette({...result,highContrast:theme==='high-contrast'});
      console.log(theme, result.fill, expected.primary, result.surface, result.id);
      assert.equal(rgbToHex(result.fill),expected.primary,theme+' exact fill matches active palette');
      fills.add(result.fill);surfaces.add(result.surface);
      const dir=process.env.AIMAGIC_DIAGRAM_SNAPSHOT_DIR;
      if(dir&&['coatcard-dark','coatcard-light'].includes(theme)){
        const verified=fs.realpathSync(dir),temp=fs.realpathSync(os.tmpdir());assert.ok(verified.startsWith(temp+path.sep));
        const pendingPaint=new Promise(resolve=>win.webContents.once('paint',(_e,_dirty,image)=>resolve(image)));win.webContents.invalidate();
        const png=await Promise.race([pendingPaint,delay(2000).then(()=>win.webContents.capturePage())]);
        fs.writeFileSync(path.join(verified,'diagram-'+theme+'.png'),png.toPNG());
      }
    }
    assert.ok(fills.size>=5,'node fills adapt to palette');assert.ok(surfaces.size>=5,'fixture uses app palettes');
    await render([
      fence('flowchart TD\n A([Start]) --> B{Valid?}\n B -->|Yes| C[(Data)]\n B -->|No| D[Retry]\n D --> B'),
      fence('sequenceDiagram\n User->>Service: Request\n Service-->>User: Response'),
      fence('classDiagram\n class Animal\n class Dog\n Animal <|-- Dog'),
      fence('stateDiagram-v2\n [*] --> Idle\n Idle --> Active\n Active --> [*]'),
      fence('erDiagram\n CUSTOMER ||--o{ ORDER : places'),
      fence('gantt\n title Schedule\n dateFormat YYYY-MM-DD\n Build :2026-01-01, 2d\n Test :2026-01-03, 1d'),
      fence('pie title Example shares\n "Alpha": 60\n "Beta": 40'),
    ]);
    await waitFor(()=>!document.querySelector('[aria-busy=true]'));
    const fallback=await run(()=>[...document.querySelectorAll('.aiMagic-code-container')].map(n=>n.textContent));
    if(fallback.length) console.log('Fallback:',JSON.stringify(fallback));
    assert.equal(await run(()=>document.querySelectorAll('.aiMagic-mermaid svg').length),7);
    const valid=await run(()=>({labels:[...document.querySelectorAll('.aiMagic-mermaid svg')].map(svg=>svg.textContent),unsafe:document.querySelectorAll('.aiMagic-mermaid :is(a,image,script,foreignObject,[onclick])').length,shapeInfo:[...document.querySelectorAll('.node')].map(n=>({class:n.getAttribute('class'),shape:n.dataset.flowShape,id:n.id,fill:n.querySelector('rect,path,polygon')?getComputedStyle(n.querySelector('rect,path,polygon')).fill:null}))}));
    assert.equal(valid.unsafe,0);assert.ok(valid.labels.some(text=>text.includes('Alpha')));assert.ok(valid.labels.some(text=>text.includes('Response')));
    const roles=valid.shapeInfo.filter(n=>n.shape);
    assert.deepEqual(roles.map(n=>n.shape).sort(),['decision','storage','terminal']);
    assert.equal(new Set(roles.map(n=>n.fill)).size,3,'semantic shapes receive separate colors');
    const snapshotDir=process.env.AIMAGIC_DIAGRAM_SNAPSHOT_DIR;
    if(snapshotDir){
      await run(()=>{const root=document.documentElement;root.classList.remove('theme-light');root.classList.add('theme-dark');root.dataset.palette='coatcard-dark';});
      await render(['## File validation workflow\n\n'+fence('flowchart LR\n Start([Start]) --> Check{Valid file?}\n Check -->|Yes| Store[(Store file)]\n Store --> End([End])\n Check -->|No| Correct[Correct input]\n Correct --> Check')]);
      await waitFor(()=>document.querySelectorAll('.aiMagic-mermaid svg').length===1&&!document.querySelector('[aria-busy=true]'));
      const verified=fs.realpathSync(snapshotDir),temp=fs.realpathSync(os.tmpdir());assert.ok(verified.startsWith(temp+path.sep));
      const pending=new Promise(resolve=>win.webContents.once('paint',(_e,_dirty,image)=>resolve(image)));win.webContents.invalidate();
      const png=await Promise.race([pending,delay(2000).then(()=>win.webContents.capturePage())]);
      fs.writeFileSync(path.join(verified,'diagram-semantic-coatcard-dark.png'),png.toPNG());
    }
    await render([
      fence('%%{init: {"securityLevel":"loose"}}%%\nflowchart TD\nA --> B'),
      fence('flowchart TD\nA --> B\nclick A "https://example.invalid"'),
      fence('flowchart TD\nA --> B\nstyle A fill:red'),
      fence('flowchart TD\nA@{img:"https://example.invalid/p.png",shape:img} --> B'),
    ]);
    await waitFor(()=>document.querySelectorAll('.aiMagic-code-container').length===4);
    assert.equal(externalRequests,0);
    win.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
