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
      if(process.env.AIMAGIC_HIERARCHY_SNAPSHOT==='1')fs.copyFileSync(path.join(profile,'corporate-hierarchy.png'),path.join(__dirname,'corporate-hierarchy-preview.png'));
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
    const win=new BrowserWindow({show:false,width:1100,height:1040,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:true,backgroundThrottling:false}});
    await win.loadFile(path.join(__dirname,'diagram-playground.html'));
  // The real renderer stamps its verified owner before hydration. Model that boundary here.
  await win.webContents.executeJavaScript("window.fixtureOwnerRevision=1;window.fixtureDownloadRevisions=[];document.getElementById('out').dataset.ownerRevision='1'");
    await win.webContents.executeJavaScript(`window.AiMagicMermaidUrl=${JSON.stringify(pathToFileURL(process.argv[3]).href)}`);
    const run=fn=>win.webContents.executeJavaScript('('+fn.toString()+')()');
    const waitFor=async fn=>{const limit=Date.now()+12000;while(!await run(fn)){assert.ok(Date.now()<limit,'Timeout: '+fn);await delay(30);}};
    const render=async blocks=>win.webContents.executeJavaScript(`(()=>{const out=document.getElementById('out');out.innerHTML=AiMagicMessageRenderer.render(${JSON.stringify(blocks.join('\n\n'))});AiMagicMessageRenderer.hydrate(out);})()`);
    const fence=(code)=>'\x60\x60\x60mermaid\n'+code+'\n\x60\x60\x60';
    const overview='## Java architecture\n\n'+fence('flowchart TD\n  subgraph JDK["Java Development Kit · JDK"]\n    C["Java compiler"]\n    subgraph JRE["Java Runtime Environment · JRE"]\n      JVM["Java Virtual Machine · JVM"]\n      Lib["Runtime class libraries"]\n    end\n  end\n  Source["Java source"] --> C\n  C -->|bytecode| JVM\n  JVM --- Lib');
    const architecture=`graph TB
    subgraph Client ["Client Layer"]
      direction LR
      Mob[("Mobile Apps")]
      Web[("Web Browsers")]
      Mark[("Third-Party Marketplaces")]
    end
    subgraph Edge ["Edge & Traffic Management"]
      direction LR
      DNS["Global DNS & CDN"]
      WAF["Web Application Firewall"]
      LB["Load Balancer"]
    end
    subgraph Services ["Application Services"]
      direction LR
      Catalog["Catalog Service"]
      Cart["Shopping Cart"]
      Sale["Flash Sale Service"]
      Checkout["Checkout & Payments"]
      Queue[("Event Queue")]
    end
    subgraph Data ["Persistence Layer"]
      direction LR
      Cache[("Redis Cache")]
      Orders[("Order Database")]
      Inventory[("Inventory Database")]
    end
    Mob --> DNS
    Web --> DNS
    Mark --> DNS
    DNS --> WAF --> LB
    LB --> Catalog
    LB --> Cart
    LB --> Sale
    Sale -->|Reserve inventory| Inventory
    Sale --> Queue
    Cart --> Cache
    Cart --> Checkout
    Checkout --> Orders
    Queue --> Checkout
    Catalog --> Cache`;
    // Plausible screenshot reconstruction: nested layer structure, cylinders, labels,
    // a legitimate cosmetic tail from the model, and an unsafe style to reject.
    const styled=architecture+'\n  classDef client fill:#cceeff,stroke:#003366\n  class Mob,Web,Mark client\n  style Client fill:#eeeeff\n  linkStyle 0 stroke:#000,stroke-width:2px';
    await render([fence(architecture),fence(styled)]);
    await waitFor(()=>!document.querySelector('[aria-busy=true]'));
    const graph=await run(()=>[...document.querySelectorAll('.aiMagic-mermaid svg')].map(s=>({nodes:s.querySelectorAll('.node').length,clusters:s.querySelectorAll('.cluster').length,edges:s.querySelectorAll('.flowchart-link').length,text:s.textContent,unsafe:s.querySelectorAll('script,image,a,foreignObject').length})));
    assert.equal(graph.length,2,JSON.stringify(graph));
    assert.ok(graph[0].nodes>=12&&graph[0].clusters>=4&&graph[0].edges>=12);
    assert.deepEqual(graph.map(({nodes,clusters,edges,unsafe})=>({nodes,clusters,edges,unsafe})),[...Array(2)].map(()=>(({nodes,clusters,edges,unsafe})=>({nodes,clusters,edges,unsafe}))(graph[0])));
    for(const g of graph){assert.ok(g.text.includes('Third-Party Marketplaces')&&g.text.includes('Reserve inventory'));assert.equal(g.unsafe,0);}
    // Corporate hierarchy screenshot starts with this exact safe classDef.
    // Exercise inline classes, role labels and a legitimate escaped dash array.
    const hierarchy='flowchart TD\n%% Styling classes\nclassDef executive fill:#1a365d,stroke:#2b6cb0,stroke-width:2px,color:#fff;\nclassDef department fill:#dbeafe,stroke:#2b6cb0,stroke-width:1.5px,color:#1a365d,stroke-dasharray:5\\,5;\nCEO["Chief Executive Officer"]:::executive --> COO["Chief Operating Officer"]:::executive\nCEO --> CTO["Chief Technology Officer"]:::executive\nCOO --> OPS["Operations Department"]:::department\nCTO --> ENG["Engineering Department"]:::department\nclass OPS,ENG department;';
    const plainHierarchy=hierarchy.split('\n').filter(line=>!line.startsWith('classDef department')).join('\n');
    await render([fence(hierarchy),fence(plainHierarchy)]);
    await waitFor(()=>!document.querySelector('[aria-busy=true]'));
    const hierarchical=await run(()=>[...document.querySelectorAll('.aiMagic-mermaid svg')].map(s=>({nodes:s.querySelectorAll('.node').length,edges:s.querySelectorAll('.flowchart-link').length,text:s.textContent})));
    console.log('Corporate hierarchy rendered count',hierarchical.length);
    assert.equal(hierarchical.length,2,'valid styled corporate hierarchy should render');
    for(const h of hierarchical){assert.equal(h.nodes,5);assert.equal(h.edges,4);assert.match(h.text,/Chief Executive Officer/);assert.match(h.text,/Engineering Department/);}
    assert.equal(await run(()=>document.querySelectorAll('.aiMagic-mermaid :is(script,a,image,foreignObject,[onclick])').length),0);
    if(process.env.AIMAGIC_HIERARCHY_SNAPSHOT==='1')await saveSnapshot(process.argv[2],'corporate-hierarchy.png');

    await render([overview]);
    await waitFor(()=>!!document.querySelector('.aiMagic-mermaid svg')&&!document.querySelector('[aria-busy=true]'));
    const geometry=await run(()=>{
      const svg=document.querySelector('.aiMagic-mermaid svg');
      const scale=svg.getBoundingClientRect().width/svg.viewBox.baseVal.width;
      const rects=[...svg.querySelectorAll('.node rect.label-container')].map(r=>{const s=r.getBoundingClientRect(),l=r.parentElement.querySelector('.label text').getBoundingClientRect();return Math.min(l.left-s.left,s.right-l.right,l.top-s.top,s.bottom-l.bottom)/scale});
      const titles=[...svg.querySelectorAll('.cluster')].map(g=>{const r=g.querySelector('rect').getBoundingClientRect(),label=[...svg.querySelectorAll('.cluster-label')].find(l=>l.dataset.flowClusterTitle===g.id)||g.querySelector('.cluster-label'),t=label.querySelector('text').getBoundingClientRect();return {top:(t.top-r.top)/scale,bottom:(r.bottom-t.bottom)/scale,foreground:!g.contains(label)};});
      return {rects,titles,font:getComputedStyle(svg.querySelector('.node text')).fontSize};
    });
    assert.ok(geometry.rects.every(m=>m>=8), 'Node labels remain inset '+JSON.stringify(geometry));
    assert.ok(geometry.titles.every(m=>m.top>=8&&m.bottom>=8&&m.foreground),'Cluster titles have margins '+JSON.stringify(geometry));
    assert.equal(geometry.font,'15px');
    const read=()=>run(()=>{
      const svg=document.querySelector('.aiMagic-mermaid svg');
      const node=svg.querySelector('.node rect, .node path, .node polygon');
      const color=token=>{const probe=document.createElement('span');probe.hidden=true;probe.style.color='var('+token+')';document.documentElement.append(probe);const value=getComputedStyle(probe).color;probe.remove();return value;};
      const surface=color('--panel'),brand=color('--brand'),ink=color('--ink'),muted=color('--ink-2');
      const result={id:svg.id,fill:getComputedStyle(node).fill,surface,brand,ink,muted,labels:svg.textContent,role:svg.getAttribute('role'),shapes:[...svg.querySelectorAll('.node')].map(n=>({class:n.getAttribute('class'),shape:n.dataset.shape,children:[...n.children].map(c=>c.tagName)}))};return result;
    });
    async function saveSnapshot(directory,name){
      const verified=fs.realpathSync(directory),temp=fs.realpathSync(os.tmpdir());assert.ok(verified.startsWith(temp+path.sep));
      const match=await run(()=>{const area=document.querySelector('.flow-diagram-dialog[open] .flow-diagram-viewport')||document.querySelector('.aiMagic-mermaid');const shape=area.querySelector('.node rect.label-container, .node .label-container path, .node polygon');const r=shape.getBoundingClientRect();return {x:r.left+r.width*.2,y:r.top+r.height*.5,fill:getComputedStyle(shape).fill,w:window.innerWidth,h:window.innerHeight};});
      const rgb=match.fill.match(/\d+/g).slice(0,3).map(Number);
      for(let attempt=0;attempt<12;attempt++){
        const pending=new Promise(resolve=>win.webContents.once('paint',(_e,_dirty,image)=>resolve(image)));win.webContents.invalidate();
        const png=await Promise.race([pending,delay(500).then(()=>win.webContents.capturePage())]);
        const size=png.getSize(),bytes=png.toBitmap(),x=Math.round(match.x*size.width/match.w),y=Math.round(match.y*size.height/match.h),i=(y*size.width+x)*4;
        if(x>=0&&y>=0&&x<size.width&&y<size.height&&Math.abs(bytes[i+2]-rgb[0])<=3&&Math.abs(bytes[i+1]-rgb[1])<=3&&Math.abs(bytes[i]-rgb[2])<=3){fs.writeFileSync(path.join(verified,name),png.toPNG());return;}
        await delay(80);
      }throw new Error('Offscreen image did not match the current node palette: '+name);
    }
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
        await saveSnapshot(dir,'diagram-'+theme+'.png');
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
    // A click opens a modal view, but does not call the save bridge.
    await run(()=>{window.savedDiagrams=[];window.saveMode='cancel';window.api={downloadChatAsset:async (payload,revision)=>{window.fixtureDownloadRevisions.push(revision);if(revision!==window.fixtureOwnerRevision)return {ok:false,error:"Private storage session changed."};window.savedDiagrams.push(payload);return window.saveMode==='cancel'?{ok:false,cancelled:true}:{ok:true};}};});
    await run(()=>document.querySelector('.aiMagic-mermaid svg').dispatchEvent(new MouseEvent('click',{bubbles:true})));
    await waitFor(()=>!!document.querySelector('.flow-diagram-dialog[open] svg'));
    assert.equal(await run(()=>window.savedDiagrams.length),0);
    const expanded=await run(()=>{const dlg=document.querySelector('.flow-diagram-dialog');return {focus:document.activeElement.className,blur:getComputedStyle(dlg,'::backdrop').backdropFilter,unique:new Set([...document.querySelectorAll('svg[id]')].map(s=>s.id)).size===[...document.querySelectorAll('svg[id]')].length};});
    assert.match(expanded.focus,/flow-diagram-close/);assert.match(expanded.blur,/blur\(/);assert.ok(expanded.unique);
    await run(()=>document.querySelector('[aria-label="Zoom in"]').click());
    assert.equal(await run(()=>document.querySelector('.flow-diagram-zoom-label').textContent),'125%');
    await run(()=>document.querySelector('.flow-diagram-reset').click());
    assert.equal(await run(()=>document.querySelector('.flow-diagram-zoom-label').textContent),'100%');
    await run(()=>document.querySelector('.flow-diagram-dialog .flow-diagram-download').click());
    await waitFor(()=>window.savedDiagrams.length===1);
    assert.equal(await run(()=>document.querySelector('.flow-diagram-viewer-status').textContent),'');
    const payload=await run(()=>window.savedDiagrams[0]);
    assert.equal(payload.kind,'diagram');assert.equal(payload.name,'diagram.svg');assert.match(payload.content,/<svg\b/);assert.match(payload.content,/xmlns="http:\/\/www.w3.org\/2000\/svg"/);assert.doesNotMatch(payload.content,/<(?:script|image|foreignObject|a)\s/i);
    assert.ok(await run(()=>{const d=new DOMParser().parseFromString(window.savedDiagrams[0].content,'image/svg+xml');return !d.querySelector('parsererror')&&/^[\d]+$/.test(d.documentElement.getAttribute('width'))&&d.documentElement.firstElementChild?.localName==='rect'}));
    await run(()=>document.querySelector('.flow-diagram-dialog').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})));
    assert.equal(await run(()=>!!document.querySelector('.flow-diagram-dialog')),false);
    assert.match(await run(()=>document.activeElement.className),/flow-diagram-expand/);
    await run(()=>{window.saveMode='ok';document.querySelector('.flow-diagram-card .flow-diagram-download').click()});
    await waitFor(()=>window.savedDiagrams.length===2 && document.querySelector('.flow-diagram-inline-status').textContent==='Diagram saved.');
    await run(()=>document.querySelector('.flow-diagram-expand').click());
    await waitFor(()=>!!document.querySelector('.flow-diagram-dialog[open] svg'));
    await run(()=>document.querySelector('.flow-diagram-close').click());
    assert.equal(await run(()=>!!document.querySelector('.flow-diagram-dialog')),false);
    // Export only a synthetic fixture through the stub bridge for main-process validator compatibility.
    const exportDir=process.env.AIMAGIC_DIAGRAM_SNAPSHOT_DIR;
    if(exportDir){const verified=fs.realpathSync(exportDir),temp=fs.realpathSync(os.tmpdir());assert.ok(verified.startsWith(temp+path.sep));fs.writeFileSync(path.join(verified,'diagram-export-fixture.svg'),payload.content);}
    // The full inline composition must fit both horizontally and vertically at
    // every palette and real viewport size; expanded mode remains intrinsic.
    const pipeline='flowchart LR\n A["Java source code and compilation"] -->|Compile to bytecode| B["Java bytecode portable classes"]\n B --> C["Class loading and verification"]\n C --> D["Java Virtual Machine execution environment"]\n D --> E["Operating system and native hardware"]';
    const tall='flowchart TD\n A["Source"] --> B["Compile"] --> C["Verify"] --> D["Class load"] --> E["Interpret"] --> F["Optimize"] --> G["Run"] --> H["Finish"]';
    await render([fence(pipeline),fence(tall)]);
    await waitFor(()=>document.querySelectorAll('.aiMagic-mermaid svg').length===2&&!document.querySelector('[aria-busy=true]'));
    const fit=()=>run(()=>[...document.querySelectorAll('.aiMagic-mermaid')].map(host=>{
      const svg=host.querySelector('svg'),r=svg.getBoundingClientRect(),h=host.getBoundingClientRect(),v=svg.viewBox.baseVal;
      const nodes=[...svg.querySelectorAll('.node')].map(n=>n.getBoundingClientRect());
      host.scrollLeft=host.scrollWidth;
      return {originalWidth:v.width,originalHeight:v.height,width:r.width,height:r.height,scaleX:r.width/v.width,scaleY:r.height/v.height,
        scrollWidth:host.scrollWidth,clientWidth:host.clientWidth,scrollLeft:host.scrollLeft,tabIndex:host.tabIndex,
        contained:r.left>=h.left-1&&r.right<=h.right+1&&r.top>=h.top-1&&r.bottom<=h.bottom+1,
        centered:Math.abs((r.left+r.right-h.left-h.right)/2)<2,
        allNodes:nodes.length>3&&nodes.every(n=>n.left>=r.left-1&&n.right<=r.right+1&&n.top>=r.top-1&&n.bottom<=r.bottom+1),
        maxHeight:Math.min(480,Math.max(200,window.innerHeight*.55)),labelCount:nodes.length};
    }));
    for(const theme of palettes){
      const previous=(await read()).id;
      await win.webContents.executeJavaScript(`(()=>{const root=document.documentElement,t=${JSON.stringify(theme)};root.classList.remove('theme-dark','theme-light');delete root.dataset.palette;if(['dark','light'].includes(t))root.classList.add('theme-'+t);else if(t!=='system'){root.dataset.palette=t;root.classList.add(t==='coatcard-light'?'theme-light':'theme-dark')}})()`);
      const deadline=Date.now()+12000;for(;;){const current=await run(()=>({id:document.querySelector('.aiMagic-mermaid svg')?.id,busy:!!document.querySelector('[aria-busy=true]')}));if(current.id&&current.id!==previous&&!current.busy)break;assert.ok(Date.now()<deadline,'Fit theme update '+theme);await delay(30);}
      for(const width of [520,1100]){
        win.setContentSize(width,680);
        const until=Date.now()+3000;for(;;){const actual=await run(()=>window.innerWidth);if(width===520?actual<750:actual>800)break;assert.ok(Date.now()<until,`Resize not applied: requested ${width}, actual ${actual}`);await delay(20);}
        const metrics=await fit();assert.equal(metrics.length,2);
        for(const m of metrics){assert.ok(m.scrollWidth<=m.clientWidth+1&&m.scrollLeft===0&&m.tabIndex===0,JSON.stringify(m));assert.ok(m.contained&&m.centered&&m.allNodes,JSON.stringify(m));assert.ok(m.height<=m.maxHeight+1&&m.width<=m.originalWidth+1&&Math.abs(m.scaleX-m.scaleY)<.004,JSON.stringify(m));}
        assert.ok(metrics[0].scaleX<1&&metrics[1].height<=metrics[1].maxHeight+1);
        console.log('fit',theme,width,metrics.map(m=>`${Math.round(m.width)}x${Math.round(m.height)}@${m.scaleX.toFixed(2)}`).join(', '));
      }
    }
    win.setContentSize(520,680);await delay(60);
    const [original]=await fit();
    await run(()=>document.querySelector('.flow-diagram-expand').click());
    await waitFor(()=>!!document.querySelector('.flow-diagram-dialog[open] svg'));
    const expandedFit=()=>run(()=>{const viewport=document.querySelector('.flow-diagram-dialog .flow-diagram-viewport'),svg=viewport.querySelector('svg');viewport.scrollLeft=viewport.scrollWidth;return {width:svg.getBoundingClientRect().width,original:svg.viewBox.baseVal.width,scrollWidth:viewport.scrollWidth,clientWidth:viewport.clientWidth,scrollLeft:viewport.scrollLeft};});
    const full=await expandedFit();assert.ok(full.width>=original.originalWidth-.5&&full.scrollWidth>full.clientWidth&&full.scrollLeft>0,JSON.stringify(full));
    await run(()=>document.querySelector('[aria-label="Zoom in"]').click());const zoomed=await expandedFit();assert.ok(zoomed.width>=full.width*1.24);
    await run(()=>document.querySelector('.flow-diagram-reset').click());assert.ok(Math.abs((await expandedFit()).width-full.width)<1);
    await run(()=>document.querySelector('.flow-diagram-dialog .flow-diagram-download').click());await waitFor(()=>window.savedDiagrams.length===3);
    const savedFit=await run(()=>{const d=new DOMParser().parseFromString(window.savedDiagrams[2].content,'image/svg+xml').documentElement;return {width:Number(d.getAttribute('width')),height:Number(d.getAttribute('height')),viewBox:d.getAttribute('viewBox'),style:d.getAttribute('style')};});
    assert.equal(savedFit.width,Math.ceil(original.originalWidth));assert.equal(savedFit.height,Math.ceil(original.originalHeight));assert.equal(savedFit.style,null);
    await run(()=>document.querySelector('.flow-diagram-close').click());
    await run(()=>document.querySelector('.flow-diagram-card .flow-diagram-download').click());await waitFor(()=>window.savedDiagrams.length===4);
    const inlineSave=await run(()=>{const d=new DOMParser().parseFromString(window.savedDiagrams[3].content,'image/svg+xml').documentElement;return {width:Number(d.getAttribute('width')),height:Number(d.getAttribute('height')),viewBox:d.getAttribute('viewBox'),style:d.getAttribute('style')};});
    assert.deepEqual(inlineSave,savedFit);
    assert.deepEqual(await run(()=>window.fixtureDownloadRevisions),[1,1,1,1]);
    await run(()=>{window.fixtureOwnerRevision=2;document.getElementById('out').dataset.ownerRevision='2';document.querySelector('.flow-diagram-card .flow-diagram-download').click()});
    await waitFor(()=>window.fixtureDownloadRevisions.length===5);assert.equal(await run(()=>window.fixtureDownloadRevisions.at(-1)),1);assert.equal(await run(()=>window.savedDiagrams.length),4);
    await render([fence(pipeline),fence(tall)]);await waitFor(()=>document.querySelectorAll('.aiMagic-mermaid svg').length===2&&!document.querySelector('[aria-busy=true]'));
    await run(()=>document.querySelector('.flow-diagram-card .flow-diagram-download').click());await waitFor(()=>window.savedDiagrams.length===5);assert.equal(await run(()=>window.fixtureDownloadRevisions.at(-1)),2);
    const snapshotDir=process.env.AIMAGIC_DIAGRAM_SNAPSHOT_DIR;
    if(snapshotDir){
      win.setSize(1380,850);
      await run(()=>{document.querySelector('main').style.maxWidth='none';const root=document.documentElement;root.classList.remove('theme-light');root.classList.add('theme-dark');root.dataset.palette='coatcard-dark';});
      await render(['## File validation workflow\n\n'+fence('flowchart LR\n Start([Start]) --> Check{Valid file?}\n Check -->|Yes| Store[(Store file)]\n Store --> End([End])\n Check -->|No| Correct[Correct input]\n Correct --> Check')]);
      await waitFor(()=>document.querySelectorAll('.aiMagic-mermaid svg').length===1&&!document.querySelector('[aria-busy=true]'));
      await saveSnapshot(snapshotDir,'diagram-semantic-coatcard-dark.png');
      await run(()=>document.querySelector('.flow-diagram-expand').click());
      await waitFor(()=>!!document.querySelector('.flow-diagram-dialog[open] svg'));
      await saveSnapshot(snapshotDir,'diagram-expanded-coatcard-dark.png');
      await run(()=>document.querySelector('.flow-diagram-close').click());
    }
    await render([
      fence('%%{init: {"securityLevel":"loose"}}%%\nflowchart TD\nA --> B'),
      fence('flowchart TD\nA --> B\nclick A "https://example.invalid"'),
      fence('flowchart TD\nA --> B\nstyle A fill:url(https://example.invalid/evil.png)'),
      fence('flowchart TD\nA@{img:"https://example.invalid/p.png",shape:img} --> B'),
    ]);
    await waitFor(()=>document.querySelectorAll('.aiMagic-vector-fallback').length===4);
    assert.equal(await run(()=>document.querySelectorAll('.aiMagic-code-container').length),0);
    assert.equal(await run(()=>document.querySelectorAll('.aiMagic-vector-fallback [role=status]').length),4);
    await run(()=>document.querySelectorAll('.aiMagic-vector-fallback summary').forEach(el=>el.click()));
    await waitFor(()=>document.querySelectorAll('.aiMagic-code-container').length===4);
    const fallbackSources=await run(()=>[...document.querySelectorAll('.aiMagic-code-container .aiMagic-copy-btn')].map(n=>AiMagicMessageRenderer.decodeCode(n.dataset.code)));
    assert.ok(fallbackSources.some(s=>s.includes('style A fill:url(https://example.invalid/evil.png)')));
    assert.ok(fallbackSources.some(s=>s.includes('click A \"https://example.invalid\"')));
    assert.equal(await run(()=>document.querySelectorAll('.aiMagic-code-container .aiMagic-download-btn').length),4);
    assert.equal(externalRequests,0);
    win.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
