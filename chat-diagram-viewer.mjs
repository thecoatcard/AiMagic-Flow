// Static diagrams are already rendered by the strict Mermaid bundle. Import only SVG nodes;
// the viewer never interprets Markdown or arbitrary HTML, and saving requires the trusted native bridge.
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_EXPORT_BYTES = 2 * 1024 * 1024;
let activeViewer = null;
const button = (label, className, action) => {
  const el = document.createElement('button');
  el.type = 'button'; el.className = className; el.textContent = label;
  el.addEventListener('click', action);
  return el;
};
function label(text, className, tag='div') {
  const el = document.createElement(tag); el.className = className; el.textContent = text; return el;
}
function verifyStatic(svg) {
  if (!svg || svg.localName !== 'svg' || svg.namespaceURI !== SVG_NS ||
      svg.querySelector('script, a, foreignObject, iframe, object, embed, image, animate, animateMotion, animateTransform, set, video, audio'))
    throw new Error('This diagram contains unsupported content.');
  const externalUrl = value => [...value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)].some(match=>!/^#[\w.-]+$/.test(match[2]));
  const unsafeCss = value => {
    const clean = value.replace(/\/\*[\s\S]*?\*\//g, '');
    return /\/\*|\*\/|\\|@(?:import|font-face|namespace)\b|image-set\s*\(/i.test(clean) || externalUrl(clean);
  };
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    if (el.namespaceURI !== SVG_NS) throw new Error('This diagram contains unsupported content.');
    for (const attr of el.attributes) {
      const name=attr.localName.toLowerCase();
      if (name.startsWith('on') || (name==='href' && !/^#[\w.-]+$/.test(attr.value)) ||
          name==='src' || (name==='base' && attr.namespaceURI==='http://www.w3.org/XML/1998/namespace') ||
          (name==='style' ? unsafeCss(attr.value) : externalUrl(attr.value))) throw new Error('This diagram contains unsupported links.');
    }
    if(el.localName==='style' && unsafeCss(el.textContent)) throw new Error('This diagram contains unsupported styles.');
  }
  return svg;
}
function importStatic(svgText) {
  if(typeof svgText !== 'string') throw new Error('Diagram is unavailable.');
  const parsed=new DOMParser().parseFromString(svgText,'image/svg+xml');
  if(parsed.querySelector('parsererror')) throw new Error('Diagram is unavailable.');
  return document.importNode(verifyStatic(parsed.documentElement),true);
}
function intrinsic(svg) {
  const box=svg.viewBox?.baseVal;
  if(!box || ![box.x,box.y,box.width,box.height].every(Number.isFinite)||box.width<=0||box.height<=0)
    throw new Error('Diagram size is unavailable.');
  return box;
}
function hasOpaqueFullBackgroundRect(svg, box) {
  let first = svg.firstElementChild;
  while (first && first.namespaceURI === SVG_NS && (first.localName === 'title' || first.localName === 'desc')) {
    first = first.nextElementSibling;
  }
  if (!first || first.localName !== 'rect' || first.namespaceURI !== SVG_NS) return false;
  if (first.hasAttribute('transform')) return false;
  const rx = Number(first.getAttribute('rx') || 0), ry = Number(first.getAttribute('ry') || 0);
  if ((Number.isFinite(rx) && rx > 0) || (Number.isFinite(ry) && ry > 0)) return false;
  const dim = (attr, fallback, ref) => {
    const raw = (first.getAttribute(attr) ?? '').trim();
    if (!raw) return fallback;
    if (raw.endsWith('%')) {
      const pct = Number(raw.slice(0, -1));
      return Number.isFinite(pct) ? (pct / 100) * ref : NaN;
    }
    return Number(raw);
  };
  const x = dim('x', 0, box.width), y = dim('y', 0, box.height);
  const w = dim('width', NaN, box.width), h = dim('height', NaN, box.height);
  if (![x, y, w, h].every(Number.isFinite)) return false;
  if (x > box.x + 0.5 || y > box.y + 0.5 || x + w < box.x + box.width - 0.5 || y + h < box.y + box.height - 0.5) return false;
  const opacity = first.getAttribute('opacity'), fillOpacity = first.getAttribute('fill-opacity');
  if ((opacity !== null && Number(opacity) < 1) || (fillOpacity !== null && Number(fillOpacity) < 1)) return false;
  const fill = (first.getAttribute('fill') || '').trim().toLowerCase();
  if (!fill || fill === 'none' || fill === 'transparent' || fill.startsWith('url(')) return false;
  if (/^#(?:[0-9a-f]{4})$/.test(fill) && fill[4] !== 'f') return false;
  if (/^#(?:[0-9a-f]{8})$/.test(fill) && fill.slice(7) !== 'ff') return false;
  const rgba = /^rgba?\(([^)]+)\)$/.exec(fill);
  if (rgba) {
    const parts = rgba[1].split(/[,\s/]+/).filter(Boolean);
    if (parts.length === 4 && Number(parts[3]) < 1) return false;
  }
  return true;
}
function exportDiagram(svg) {
  const box=intrinsic(svg);
  const copy=verifyStatic(svg.cloneNode(true));
  // Remove transient presentation sizing/zoom and anchor all dimensions to the viewBox.
  copy.setAttribute('width',Math.ceil(box.width));
  copy.setAttribute('height',Math.ceil(box.height));
  copy.removeAttribute('style');
  copy.removeAttribute('tabindex');
  for(const el of copy.querySelectorAll('[class]')) {
    el.classList.remove('edge-animation-fast','edge-animation-slow');
  }
  // Standalone downloads should look like the displayed theme even when opened on a different background.
  // Skip adding a panel backdrop when the SVG already starts with an opaque full-viewBox rect.
  if (!hasOpaqueFullBackgroundRect(copy, box)) {
    const background=document.createElementNS(SVG_NS,'rect');
    background.setAttribute('x',String(box.x));background.setAttribute('y',String(box.y));
    background.setAttribute('width',String(box.width));background.setAttribute('height',String(box.height));
    // The SVG's own trusted Mermaid style reflects the theme; the current panel behind it is resolved locally.
    const panel=svg.closest('.aiMagic-mermaid,.flow-diagram-viewport') || svg.parentElement;
    const fill=panel ? getComputedStyle(panel).backgroundColor : '';
    const rootProbe=document.createElement('span');rootProbe.hidden=true;rootProbe.style.color='var(--panel)';document.body.append(rootProbe);
    const resolved=getComputedStyle(rootProbe).color;rootProbe.remove();
    const color=/^rgb\(\d+,\s*\d+,\s*\d+\)$/.test(fill) ? fill : resolved;
    if(/^rgb\(\d+,\s*\d+,\s*\d+\)$/.test(color))background.setAttribute('fill',color);
    else background.setAttribute('fill','#ffffff');
    copy.insertBefore(background,copy.firstChild);
  }
  const text=new XMLSerializer().serializeToString(copy);
  if(new TextEncoder().encode(text).length>MAX_EXPORT_BYTES)throw new Error('Diagram is too large to save as SVG.');
  return text;
}
async function download(svg, control, status, ownerRevision) {
  if(control.disabled || !svg||!Number.isSafeInteger(ownerRevision))return;
  if(!window.api?.downloadChatAsset){status.textContent='Saving is unavailable.';return;}
  control.disabled=true;status.textContent='';
  try {
    const result=await window.api.downloadChatAsset({kind:'diagram',name:'diagram.svg',content:exportDiagram(svg)},ownerRevision);
    status.textContent=result?.ok?'Diagram saved.':result?.cancelled?'':result?.error||'Could not save the diagram.';
  }catch(error){status.textContent=error?.message||'Could not save the diagram.';}
  finally {control.disabled=false;}
}
// Proportional preview: never enlarge beyond the original dimensions, never
// crop a viewBox, and cap tall diagrams while preserving the entire composition.
function fitInline(svg) {
  const box=intrinsic(svg);
  const aspect=box.width/box.height;
  svg.setAttribute('width',String(box.width));
  svg.setAttribute('height',String(box.height));
  svg.setAttribute('preserveAspectRatio','xMidYMid meet');
  svg.style.minWidth='0';
  svg.style.maxWidth='100%';
  svg.style.width=`min(100%, ${box.width}px, calc(clamp(200px, 55vh, 480px) * ${aspect}))`;
  svg.style.height='auto';
}
function resizeViewer(viewer) {
  if (!viewer.svg) return;
  const box=intrinsic(viewer.svg);
  const width=Math.ceil(box.width*viewer.zoom);
  viewer.svg.style.width=width+'px';viewer.svg.style.minWidth=width+'px';
  viewer.svg.style.maxWidth='none';viewer.svg.style.height='auto';
  viewer.zoomText.textContent=Math.round(viewer.zoom*100)+'%';
  viewer.minus.disabled=viewer.zoom<=.5;
  viewer.plus.disabled=viewer.zoom>=2.5;
}
function renderExpanded(viewer) {
  const generation=++viewer.generation;
  viewer.status.textContent='Loading diagram…';
  viewer.save.disabled=true;
  return Promise.resolve().then(viewer.render).then(markup=>{
    if(activeViewer!==viewer||!viewer.dialog.open||viewer.generation!==generation)return;
    const svg=importStatic(markup);
    // Unique generated IDs avoid marker/title collisions while the original remains in chat.
    viewer.svg=svg;viewer.viewport.replaceChildren(svg);
    resizeViewer(viewer);viewer.status.textContent='';viewer.save.disabled=false;
  }).catch(()=>{
    if(activeViewer!==viewer||!viewer.dialog.open||viewer.generation!==generation)return;
    viewer.status.textContent='Could not open the diagram.';
    viewer.save.disabled=true;
  });
}
function finishViewer(viewer) {
  if(activeViewer!==viewer)return;
  activeViewer=null;viewer.generation++;viewer.observer.disconnect();
  if(viewer.dialog.open)viewer.dialog.close();
  viewer.dialog.remove();
  const target=viewer.opener?.isConnected ? viewer.opener : viewer.host.querySelector('.flow-diagram-expand');
  if(target?.isConnected)target.focus({preventScroll:true});
}
function openViewer(host,render,opener,ownerRevision) {
  if(activeViewer)finishViewer(activeViewer);
  const dialog=document.createElement('dialog');dialog.className='flow-diagram-dialog';
  dialog.setAttribute('aria-label','Expanded diagram');
  const toolbar=label('','flow-diagram-viewer-toolbar');
  const title=label('Diagram','flow-diagram-viewer-title','h2');
  const tools=label('','flow-diagram-viewer-controls');
  const minus=button('−','btn quiet flow-diagram-zoom',()=>{viewer.zoom=Math.max(.5,viewer.zoom-.25);resizeViewer(viewer);});
  minus.setAttribute('aria-label','Zoom out');
  const zoomText=label('100%','flow-diagram-zoom-label','span');
  const plus=button('+','btn quiet flow-diagram-zoom',()=>{viewer.zoom=Math.min(2.5,viewer.zoom+.25);resizeViewer(viewer);});
  plus.setAttribute('aria-label','Zoom in');
  const reset=button('Reset','btn quiet flow-diagram-reset',()=>{viewer.zoom=1;resizeViewer(viewer);});
  const save=button('Download','btn quiet flow-diagram-download',()=>download(viewer.svg,save,status,ownerRevision));
  const close=button('Close','btn flow-diagram-close',()=>finishViewer(viewer));
  close.setAttribute('autofocus','');
  const viewport=label('','flow-diagram-viewport');viewport.tabIndex=0;
  viewport.setAttribute('aria-label','Diagram canvas, scroll to inspect all details');
  const status=label('','flow-diagram-viewer-status');status.setAttribute('role','status');
  tools.append(minus,zoomText,plus,reset,save,close);
  toolbar.append(title,tools);
  dialog.append(toolbar,viewport,status);
  document.body.append(dialog);
  const observer=new MutationObserver(()=>{if(!host.isConnected)finishViewer(viewer);});
  observer.observe(document.body,{childList:true,subtree:true});
  const viewer={dialog,host,render,opener,viewport,save,status,zoom:1,zoomText,minus,plus,observer,generation:0,svg:null};
  activeViewer=viewer;save.disabled=true;
  dialog.addEventListener('cancel',event=>{event.preventDefault();finishViewer(viewer);});
  dialog.addEventListener('close',()=>finishViewer(viewer));
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();finishViewer(viewer);}});
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)finishViewer(viewer);
  });
  try { dialog.showModal();close.focus();renderExpanded(viewer); }
  catch { finishViewer(viewer); }
}
// Theme changes recreate the standalone SVG with fresh IDs/colors.
export function refreshDiagramViewer() {
  if(activeViewer?.dialog.open)renderExpanded(activeViewer);
}
export function mountStaticDiagram(host,svgMarkup,render) {
  const ownerRevision=Number(host.closest('[data-owner-revision]')?.dataset.ownerRevision);
  const svg=importStatic(svgMarkup);
  fitInline(svg);
  const card=label('','flow-diagram-card');
  const bar=label('','flow-diagram-bar');
  const title=label('Diagram','flow-diagram-bar-title','span');
  const controls=label('','flow-diagram-actions');
  const status=label('','flow-diagram-inline-status','span');status.setAttribute('role','status');
  const expand=button('Expand','btn quiet flow-diagram-expand',()=>openViewer(host,render,expand,ownerRevision));
  expand.setAttribute('aria-label','Expand diagram');
  const save=button('Download','btn quiet flow-diagram-download',()=>download(svg,save,status,ownerRevision));
  save.setAttribute('aria-label','Download diagram as SVG');
  const canvas=label('','aiMagic-mermaid');canvas.tabIndex=0;canvas.setAttribute('aria-label','Diagram preview, fit to frame; expand for full-size detail');
  canvas.append(svg);
  svg.addEventListener('click',()=>{if(!window.getSelection()?.toString())openViewer(host,render,expand,ownerRevision);});
  controls.append(status,expand,save);bar.append(title,controls);card.append(bar,canvas);
  const current=document.activeElement,hadFocus=host.contains(current);
  const previousAction=current?.classList.contains('flow-diagram-download')?save:current?.classList.contains('flow-diagram-expand')?expand:canvas;
  host.replaceChildren(card);
  if(hadFocus)previousAction.focus({preventScroll:true});
}

// Charts already have a trusted interactive inline renderer. Reuse the same
// expanded canvas and validated Save As bridge without replacing its tooltips.
export function attachChartVisualActions(host,figure,render) {
  const ownerRevision=Number(host.closest('[data-owner-revision]')?.dataset.ownerRevision);
  const controls=label('','flow-diagram-actions');
  const status=label('','flow-diagram-inline-status','span');status.setAttribute('role','status');
  const expand=button('Expand','btn quiet flow-diagram-expand',()=>openViewer(host,render,expand,ownerRevision));expand.setAttribute('aria-label','Expand chart');
  const save=button('Download','btn quiet flow-diagram-download',()=>{try{download(importStatic(render()),save,status,ownerRevision);}catch{status.textContent='Could not save the chart.';}});save.setAttribute('aria-label','Download chart as SVG');
  controls.append(status,expand,save);figure.prepend(controls);
}
