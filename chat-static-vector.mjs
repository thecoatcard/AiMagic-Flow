/* Model-authored static vectors are an intentionally tiny SVG subset. Parse
 * inert XML, reject anything outside the grammar, and rebuild in a detached
 * document. No CSS, scripts, external references, URL-bearing attrs or IDs. */
import { makeDiagramPalette } from './chat-diagram-theme.mjs';
const NS='http://www.w3.org/2000/svg';
const XMLNS='http://www.w3.org/2000/xmlns/';
const TAGS=new Set('svg g rect circle ellipse line polyline polygon path text tspan title desc'.split(' '));
const TEXT=new Set(['text','tspan','title','desc']);
const COMMON=new Set('fill stroke color stroke-width stroke-linecap stroke-linejoin opacity fill-opacity stroke-opacity font-size font-weight text-anchor dominant-baseline'.split(' '));
const GEOMETRY={
  svg:new Set(['viewBox','width','height']),g:new Set(),rect:new Set(['x','y','width','height','rx','ry']),
  circle:new Set(['cx','cy','r']),ellipse:new Set(['cx','cy','rx','ry']),line:new Set(['x1','y1','x2','y2']),
  polyline:new Set(['points']),polygon:new Set(['points']),path:new Set(['d']),
  text:new Set(['x','y','dx','dy']),tspan:new Set(['x','y','dx','dy']),title:new Set(),desc:new Set(),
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
function attribute(name,value,tag,doc,cache){
  if(value.length>4096||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))fail();
  if(!COMMON.has(name)&&!GEOMETRY[tag].has(name))fail();
  const s=value.trim();
  if(['fill','stroke','color'].includes(name))return resolveColor(s,doc,cache);
  if(name==='viewBox'){const [x,y,w,h]=values(s,4,4);if(w<1||h<1||w>4096||h>4096)fail();return [x,y,w,h].join(' ');}
  if(name==='points'){const p=values(s,4,512);if(p.length%2)fail();return p.join(' ');}
  if(name==='d'){
    if(!/^[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]+$/.test(s))fail();
    const n=s.match(NUM_IN)||[];if(!n.length||n.length>256||!n.every(finite))fail();return s;
  }
  if(name==='stroke-linecap'){if(!['butt','round','square'].includes(s))fail();return s;}
  if(name==='stroke-linejoin'){if(!['miter','round','bevel'].includes(s))fail();return s;}
  if(name==='text-anchor'){if(!['start','middle','end'].includes(s))fail();return s;}
  if(name==='dominant-baseline'){if(!['auto','central','middle','hanging','alphabetic'].includes(s))fail();return s;}
  if(name==='font-weight'){if(!['normal','bold','400','500','600','700'].includes(s))fail();return s;}
  if(['dx','dy','x','y'].includes(name)&&TEXT.has(tag)){return values(s,1,25).join(' ');}
  if(!finite(s))fail();
  const n=Number(s);
  if(['width','height','r','rx','ry','stroke-width','font-size'].includes(name)&&n<0)fail();
  if(name.endsWith('opacity')&&(n<0||n>1))fail();
  if(name==='font-size'&&(n<4||n>100))fail();
  return s;
}
export function renderStaticVector(code,doc=document){
  if(typeof code!=='string'||new TextEncoder().encode(code).length>65536||!code.trim()||/<\s*[!?]/.test(code))fail();
  const parsed=new DOMParser().parseFromString(code,'image/svg+xml');
  if(parsed.querySelector('parsererror')||parsed.doctype||parsed.documentElement?.localName!=='svg')fail();
  // Reject anything outside the root, including processing instructions.
  if([...parsed.childNodes].some(n=>n!==parsed.documentElement&&(n.nodeType!==3||n.textContent.trim())))fail();
  const safe=doc.implementation.createDocument(NS,'svg',null);
  let count=0;const cache=new Map();
  const visit=(node,parent,depth)=>{
    const tag=node.localName;
    if(++count>300||depth>12||node.namespaceURI!==NS||node.prefix||!TAGS.has(tag)||(depth===0?tag!=='svg':tag==='svg'))fail();
    const out=depth===0?safe.documentElement:safe.createElementNS(NS,tag);
    for(const a of node.attributes){
      if(a.namespaceURI===XMLNS&&depth===0&&a.name==='xmlns'&&a.value===NS)continue;
      if(a.namespaceURI||a.prefix)fail();
      out.setAttribute(a.name,attribute(a.name,a.value,tag,doc,cache));
    }
    if(depth===0&&!out.hasAttribute('viewBox'))fail();
    if(depth!==0)parent.appendChild(out);
    for(const child of node.childNodes){
      if(child.nodeType===3){
        if(!TEXT.has(tag)&&child.textContent.trim())fail();
        if(TEXT.has(tag)){if(child.textContent.length>1500)fail();out.appendChild(safe.createTextNode(child.textContent));}
      }else if(child.nodeType===1){
        if((TEXT.has(tag)&&!(tag==='text'&&child.localName==='tspan'))||(!['svg','g','text'].includes(tag)))fail();
        visit(child,out,depth+1);
      }else fail();
    }
    return out;
  };
  const root=visit(parsed.documentElement,null,0);
  root.setAttribute('role','img');
  root.setAttribute('aria-label',root.querySelector('title')?.textContent?.slice(0,180)||'Explanatory vector diagram');
  if(!root.hasAttribute('fill'))root.setAttribute('fill',resolveColor('ink',doc,cache));
  root.setAttribute('font-family','Segoe UI, Arial, sans-serif');
  return new XMLSerializer().serializeToString(root);
}
