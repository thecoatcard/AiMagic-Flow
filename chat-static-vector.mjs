/* Model-authored static vectors are an intentionally tiny SVG subset. Parse
 * inert XML, reject anything outside the grammar, and rebuild in a detached
 * document. No CSS, scripts, external references or source IDs in mounted DOM.
 * A bounded root defs may provide strictly rewritten local paints only. */
import { makeDiagramPalette } from './chat-diagram-theme.mjs';
const NS='http://www.w3.org/2000/svg';
const XMLNS='http://www.w3.org/2000/xmlns/';
const TAGS=new Set('svg g rect circle ellipse line polyline polygon path text tspan title desc defs linearGradient radialGradient stop pattern marker'.split(' '));
const PAINTS=new Set(['linearGradient','radialGradient','pattern','marker']);
const MARKER_SHAPES=new Set(['path','polygon','polyline','circle','ellipse','rect','line']);
const TILE_SHAPES=new Set(['rect','circle','ellipse','line']);
let vectorSerial=0;
const TEXT=new Set(['text','tspan','title','desc']);
const COMMON=new Set('fill stroke color stroke-width stroke-linecap stroke-linejoin stroke-dasharray opacity fill-opacity stroke-opacity font-size font-weight font-style font-family text-anchor dominant-baseline marker-start marker-mid marker-end letter-spacing word-spacing shape-rendering text-rendering paint-order transform'.split(' '));
const GEOMETRY={
  svg:new Set(['viewBox','width','height','role','aria-label','preserveAspectRatio']),g:new Set(),rect:new Set(['x','y','width','height','rx','ry']),
  circle:new Set(['cx','cy','r']),ellipse:new Set(['cx','cy','rx','ry']),line:new Set(['x1','y1','x2','y2']),
  polyline:new Set(['points']),polygon:new Set(['points']),path:new Set(['d']),
  text:new Set(['x','y','dx','dy']),tspan:new Set(['x','y','dx','dy']),title:new Set(),desc:new Set(),
  defs:new Set(),linearGradient:new Set(['id','x1','y1','x2','y2','gradientUnits']),
  radialGradient:new Set(['id','cx','cy','r','fx','fy','fr','gradientUnits']),
  stop:new Set(['offset','stop-color','stop-opacity']),pattern:new Set(['id','x','y','width','height','patternUnits','patternContentUnits']),
  marker:new Set(['id','viewBox','refX','refY','markerWidth','markerHeight','markerUnits','orient','preserveAspectRatio']),
};
const SEMANTIC={ink:'ink',muted:'muted',primary:'primary','primary-border':'primaryBorder',decision:'decision','decision-border':'decisionBorder',storage:'storage','storage-border':'storageBorder',terminal:'terminal','terminal-border':'terminalBorder',neutral:'neutral','neutral-border':'neutralBorder',edge:'edge'};
const PALETTE_KEY=Symbol('palette');
const THEME={ink:'--ink',muted:'--ink-2',accent:'--brand',surface:'--panel',border:'--line',success:'--ok',warning:'--warn',danger:'--danger'};
const N='[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?';
const NUM=new RegExp('^'+N+'$'), NUM_LIST=new RegExp('^'+N+'(?:[ ,\\t\\n\\r]+'+N+')*$');
const NUM_IN=new RegExp(N,'g');
const fail=()=>{throw new Error('Unsupported static vector');};
const finite=n=>NUM.test(n)&&Number.isFinite(Number(n))&&Math.abs(Number(n))<=10000;
function values(s,min,max){
  if(!NUM_LIST.test(s))fail();
  const list=s.match(NUM_IN)||[];
  if(list.length<min||list.length>max||!list.every(finite))fail();
  return list.map(Number);
}
function themeColor(key,doc,cache) {
  const cacheKey='theme:'+key;
  if(cache.has(cacheKey))return cache.get(cacheKey);
  const probe=doc.createElement('span');probe.hidden=true;probe.style.color='var('+THEME[key]+')';doc.body.append(probe);
  const resolved=doc.defaultView.getComputedStyle(probe).color;probe.remove();
  // Resolve CSS Color 4/mixed palette values through trusted local CSS only.
  const canvas=doc.createElement('canvas');canvas.width=canvas.height=1;
  const ctx=canvas.getContext('2d');ctx.fillStyle=resolved;ctx.fillRect(0,0,1,1);
  const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;
  if(a!==255)fail();
  const color='rgb('+r+', '+g+', '+b+')';cache.set(cacheKey,color);return color;
}
function resolveColor(value,doc,cache) {
  if(value==='none')return value;
  if(value==='white')return '#ffffff';if(value==='black')return '#000000';
  if(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value))return value;
  const key=value==='currentColor'?'ink':value;
  if(Object.hasOwn(SEMANTIC,key)){
    if(!cache.has(PALETTE_KEY)){
      cache.set(PALETTE_KEY,makeDiagramPalette({
        surface:themeColor('surface',doc,cache),ink:themeColor('ink',doc,cache),
        muted:themeColor('muted',doc,cache),brand:themeColor('accent',doc,cache),
        highContrast:doc.documentElement.dataset.palette==='high-contrast',
      }));
    }
    const color=cache.get(PALETTE_KEY)[SEMANTIC[key]];
    if(!/^#[0-9a-f]{6}$/i.test(color))fail();
    // Store only opaque numeric colors, never CSS/URI supplied by the model.
    return 'rgb('+[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)).join(', ')+')';
  }
  if(!Object.hasOwn(THEME,key))fail();
  return themeColor(key,doc,cache);
}
function transformScale(s){
  let x=1,y=1;
  for(const m of s.matchAll(/scale\(\s*([^)]+)\s*\)/g)){
    const args=values(m[1].trim(),1,2);
    x*=args[0];
    y*=args.length===2?args[1]:args[0];
    if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>10||Math.abs(y)>10)fail();
  }
  return {x,y};
}
const PATH_ARITY={m:2,l:2,t:2,h:1,v:1,s:4,q:4,c:6,a:7,z:0};
function markerMidVertexCount(node){
  const tag=node.localName;
  if(tag==='path'){
    const d=node.getAttribute('d')||'';
    let count=0;
    for(const seg of d.matchAll(/([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g)){
      const arity=PATH_ARITY[seg[1].toLowerCase()];
      if(!arity)continue;
      const nums=seg[2].match(NUM_IN)||[];
      if(!nums.length)continue;
      count+=Math.ceil(nums.length/arity);
    }
    return count;
  }
  if(tag==='polyline'||tag==='polygon'){
    const pts=node.getAttribute('points')||'';
    const nums=pts.match(NUM_IN)||[];
    return Math.floor(nums.length/2);
  }
  return 0;
}
function attribute(name,value,tag,doc,cache,defs,inDefinitions,state){
  if(value.length>4096||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))fail();
  if(!GEOMETRY[tag].has(name)&&(!COMMON.has(name)||PAINTS.has(tag)||tag==='defs'||tag==='stop'))fail();
  const s=value.trim();
  if(name==='role'){if(tag!=='svg'||s!=='img')fail();return 'img';}
  if(name==='aria-label'){if(tag!=='svg'||!s||s.length>180)fail();return s;}
  if(name==='preserveAspectRatio'){if((tag!=='svg'&&tag!=='marker')||!(/^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/.test(s)))fail();return s;}
  if(name==='id'){if(!PAINTS.has(tag)||!defs.has(s))fail();return defs.get(s).id;}
  if(['fill','stroke','color','marker-start','marker-mid','marker-end'].includes(name)){
    const local=/^url\(#([A-Za-z][A-Za-z0-9_-]{0,39})\)$/.exec(s);
    if(local){
      if(inDefinitions||tag==='svg'||name==='color'||!defs.has(local[1]))fail();
      const def=defs.get(local[1]);
      if(name.startsWith('marker-')){
        if(def.kind!=='marker'||++state.markerUses>64)fail();
      }else if(def.kind!=='paint')fail();
      return 'url(#'+def.id+')';
    }
    if(name.startsWith('marker-')){if(s==='none')return s;fail();}
    return resolveColor(s,doc,cache);
  }
  if(name==='markerUnits'){if(tag!=='marker'||!['strokeWidth','userSpaceOnUse'].includes(s))fail();return s;}
  if(name==='orient'){if(tag!=='marker'||!(s==='auto'||s==='auto-start-reverse'||finite(s)))fail();return s;}
  if(name==='shape-rendering'){if(!['auto','optimizeSpeed','crispEdges','geometricPrecision'].includes(s))fail();return s;}
  if(name==='text-rendering'){if(!['auto','optimizeSpeed','optimizeLegibility','geometricPrecision'].includes(s))fail();return s;}
  if(name==='paint-order'){if(!['normal','stroke','fill','stroke fill','fill stroke'].includes(s))fail();return s;}
  if(name==='transform'){
    if(tag==='svg'||inDefinitions||s.length>256)fail();
    const parts=[...s.matchAll(/(translate|scale|rotate)\(\s*([^)]+)\s*\)/g)];
    if(!parts.length||parts.map(m=>m[0]).join('').replace(/[\s,]+/g,'')!==s.replace(/[\s,]+/g,''))fail();
    const out=[];
    for(const m of parts){
      const fn=m[1],args=values(m[2].trim(),fn==='rotate'?1:1,fn==='rotate'?3:2);
      if(fn==='rotate'&&args.length===2)fail();
      if(fn==='scale'&&args.some(v=>Math.abs(v)>10))fail();
      out.push(`${fn}(${args.join(' ')})`);
    }
    return out.join(' ');
  }
  if(name==='stop-color')return resolveColor(s,doc,cache);
  if(name==='gradientUnits'){if(!['userSpaceOnUse','objectBoundingBox'].includes(s))fail();return s;}
  if(name==='patternUnits'||name==='patternContentUnits'){if(s!=='userSpaceOnUse')fail();return s;}
  if(name==='offset'){const percent=s.endsWith('%'),n=percent?s.slice(0,-1):s;if(!finite(n)||Number(n)<0||Number(n)>(percent?100:1))fail();return s;}
  if(PAINTS.has(tag)&&tag!=='pattern'&&s.endsWith('%')){const n=s.slice(0,-1);if(!finite(n)||Math.abs(Number(n))>1000||(['r','fr'].includes(name)&&Number(n)<0))fail();return s;}
  // Responsive root dimensions and background rectangles are common in XML SVGs.
  // The viewer anchors root sizing to the verified viewBox. Keep only bounded
  // percentages on ordinary rectangles; paint-definition geometry stays numeric.
  if(s.endsWith('%')&&((tag==='svg'&&['width','height'].includes(name))||(tag==='rect'&&!inDefinitions&&['x','y','width','height'].includes(name)))){
    const n=s.slice(0,-1);if(!finite(n)||Number(n)<0||Number(n)>100)fail();return String(Number(n))+'%';
  }
  if(name==='viewBox'){const [x,y,w,h]=values(s,4,4);if(w<1||h<1||w>4096||h>4096)fail();return [x,y,w,h].join(' ');}
  if(name==='points'){const p=values(s,4,512);if(p.length%2)fail();return p.join(' ');}
  if(name==='d'){
    if(!/^[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]+$/.test(s))fail();
    const n=s.match(NUM_IN)||[];if(!n.length||n.length>256||!n.every(finite))fail();return s;
  }
  if(name==='stroke-dasharray'){
    if(s==='none')return s;
    const list=values(s,1,32);if(list.some(n=>n<0)||!list.some(n=>n>0))fail();return list.join(' ');
  }
  if(name==='font-style'){if(!['normal','italic'].includes(s))fail();return s;}
  if(name==='font-family'){
    const local=/^(?:segoe ui|arial|inter|roboto|helvetica|helvetica neue|sans-serif|system-ui|ui-sans-serif|serif|ui-serif|georgia|times|times new roman|garamond|palatino|calibri|cambria|trebuchet ms|noto sans|liberation sans|dejavu sans|-apple-system|blinkmacsystemfont|consolas|menlo|monaco|courier|courier new|monospace|verdana|tahoma)$/i;
    const names=s.split(',').map(n=>n.trim().replace(/^["']|["']$/g,''));
    if(!names.length||names.length>6||!names.every(n=>local.test(n)))fail();
    if(/^(?:consolas|menlo|monaco|courier|courier new|monospace)$/i.test(names[0]))return 'monospace';
    if(/^(?:serif|ui-serif|georgia|times|times new roman|garamond|palatino|cambria)$/i.test(names[0]))return 'Georgia, serif';
    return 'Segoe UI, Arial, sans-serif';
  }
  if(name==='stroke-linecap'){if(!['butt','round','square'].includes(s))fail();return s;}
  if(name==='stroke-linejoin'){if(!['miter','round','bevel'].includes(s))fail();return s;}
  if(name==='text-anchor'){if(!['start','middle','end'].includes(s))fail();return s;}
  if(name==='dominant-baseline'){if(!['auto','central','middle','hanging','alphabetic'].includes(s))fail();return s;}
  if(name==='font-weight'){if(!['normal','bold','400','500','600','700'].includes(s))fail();return s;}
  if(['dx','dy','x','y'].includes(name)&&TEXT.has(tag)){return values(s,1,25).join(' ');}
  if(!finite(s))fail();
  const n=Number(s);
  if(['width','height','r','rx','ry','stroke-width','font-size','markerWidth','markerHeight'].includes(name)&&n<0)fail();
  if(['markerWidth','markerHeight'].includes(name)&&n>64)fail();
  if(name.endsWith('opacity')&&(n<0||n>1))fail();
  if(name==='font-size'&&(n<4||n>100))fail();
  return s;
}
export function renderStaticVector(code,doc=document){
  if(typeof code!=='string'||new TextEncoder().encode(code).length>65536||!code.trim())fail();
  // Remove a conventional XML declaration only; no stylesheet PI or DOCTYPE.
  const xml=code.trim().replace(/^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?(?:\s+standalone=(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>\s*/i,'');
  // Valid XML comments are inert and are never copied to the rebuilt document.
  // Exclude comments from the declaration precheck, but let XML parser prove their syntax.
  if(/<\s*[!?]/.test(xml.replace(/<!--(?:(?!--)[\s\S])*-->/g,'')))fail();
  const parsed=new DOMParser().parseFromString(xml,'image/svg+xml');
  if(parsed.querySelector('parsererror')||parsed.doctype||parsed.documentElement?.localName!=='svg')fail();
  // Only whitespace and inert comments may surround the root; no processing instructions.
  if([...parsed.childNodes].some(n=>n!==parsed.documentElement&&n.nodeType!==8&&(n.nodeType!==3||n.textContent.trim())))fail();
  const rawRoot=parsed.documentElement;
  const viewBox=values(rawRoot.getAttribute('viewBox')||'',4,4);
  if(viewBox[2]<1||viewBox[3]<1||viewBox[2]>4096||viewBox[3]>4096)fail();
  const definitions=[...rawRoot.children].filter(n=>n.localName==='defs');
  if(definitions.length>1)fail();
  const defs=new Map(), prefix='flowVector'+(++vectorSerial)+'_';
  for(const def of definitions){
    if(def.children.length>16)fail();
    for(const paint of def.children){
      const id=paint.getAttribute('id')||'';
      if(!PAINTS.has(paint.localName)||!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(id)||defs.has(id))fail();
      defs.set(id,{id:prefix+defs.size,kind:paint.localName==='marker'?'marker':'paint'});
    }
  }
  const safe=doc.implementation.createDocument(NS,'svg',null);
  let count=0;const cache=new Map();const state={markerUses:0};
  const visit=(node,parent,depth,inDefinitions=false,scale={x:1,y:1},inheritedMarkerMid=false)=>{
    const tag=node.localName;
    if(++count>300||depth>12||node.namespaceURI!==NS||node.prefix||!TAGS.has(tag)||(depth===0?tag!=='svg':tag==='svg'))fail();
    const parentTag=node.parentElement?.localName;
    if(tag==='defs'&&parentTag!=='svg'||PAINTS.has(tag)&&parentTag!=='defs'||tag==='stop'&&!['linearGradient','radialGradient'].includes(parentTag))fail();
    if(parentTag==='defs'&&!PAINTS.has(tag)||['linearGradient','radialGradient'].includes(parentTag)&&tag!=='stop'||parentTag==='pattern'&&!TILE_SHAPES.has(tag)||parentTag==='marker'&&!MARKER_SHAPES.has(tag))fail();
    const isDefinition=inDefinitions||tag==='defs';
    if(tag==='linearGradient'||tag==='radialGradient'){if(node.children.length<2||node.children.length>16)fail();}
    if(tag==='marker'){if(!node.children.length||node.children.length>8)fail();}
    if(tag==='pattern'){
      const w=node.getAttribute('width')||'',h=node.getAttribute('height')||'';
      if(node.getAttribute('patternUnits')!=='userSpaceOnUse'||!finite(w)||!finite(h)||Number(w)<8||Number(h)<8||Number(w)>4096||Number(h)>4096||!node.children.length||node.children.length>8||Math.ceil(viewBox[2]/Number(w))*Math.ceil(viewBox[3]/Number(h))>4096)fail();
    }
    const out=depth===0?safe.documentElement:safe.createElementNS(NS,tag);
    let nextScale=scale,localMarkerMid=inheritedMarkerMid;
    for(const a of node.attributes){
      if(a.namespaceURI===XMLNS&&depth===0&&a.name==='xmlns'&&a.value===NS)continue;
      if(a.namespaceURI||a.prefix)fail();
      const val=attribute(a.name,a.value,tag,doc,cache,defs,isDefinition,state);
      if(a.name==='transform'){
        const local=transformScale(val);
        nextScale={x:nextScale.x*local.x,y:nextScale.y*local.y};
        if(!Number.isFinite(nextScale.x)||!Number.isFinite(nextScale.y)||Math.abs(nextScale.x)>10||Math.abs(nextScale.y)>10)fail();
      }
      if(a.name==='marker-mid')localMarkerMid=val!=='none';
      out.setAttribute(a.name,val);
    }
    if(localMarkerMid&&markerMidVertexCount(node)>32)fail();
    if(depth===0&&!out.hasAttribute('viewBox'))fail();
    if(depth!==0)parent.appendChild(out);
    for(const child of node.childNodes){
      if(child.nodeType===3){
        if(!TEXT.has(tag)&&child.textContent.trim())fail();
        if(TEXT.has(tag)){if(child.textContent.length>1500)fail();out.appendChild(safe.createTextNode(child.textContent));}
      }else if(child.nodeType===8){
        // Discard comments entirely; no source markup survives.
      }else if(child.nodeType===1){
        if((TEXT.has(tag)&&!(tag==='text'&&child.localName==='tspan'))||(!['svg','g','text','defs','linearGradient','radialGradient','pattern','marker'].includes(tag)))fail();
        visit(child,out,depth+1,isDefinition,nextScale,localMarkerMid);
      }else fail();
    }
    return out;
  };
  const root=visit(parsed.documentElement,null,0);
  root.setAttribute('role','img');
  root.setAttribute('aria-label',root.querySelector('title')?.textContent?.trim().slice(0,180)||root.getAttribute('aria-label')||'Explanatory vector diagram');
  if(!root.hasAttribute('fill'))root.setAttribute('fill',resolveColor('ink',doc,cache));
  root.setAttribute('font-family','Segoe UI, Arial, sans-serif');
  return new XMLSerializer().serializeToString(root);
}
