/* Deterministic SVG repair does not replace the strict renderer. It only
 * normalizes complete, inert XML and passes the result through that same gate.
 * No guessed shapes, stripped unsafe tags, external resources or CSS engine. */
import {renderStaticVector} from './chat-static-vector.mjs';
import diagramSpec from './chat-diagram-spec.js';
const {renderDiagramSpec}=diagramSpec;
const NS='http://www.w3.org/2000/svg';
const MAX_BYTES=65536;
const PRESENTATION=new Set('fill stroke color stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit fill-rule vector-effect opacity fill-opacity stroke-opacity font-size font-weight font-style font-family text-anchor dominant-baseline alignment-baseline letter-spacing word-spacing shape-rendering text-rendering paint-order'.split(' '));
const PX_ATTRS=new Set('width height x y x1 y1 x2 y2 cx cy r rx ry dx dy stroke-width font-size'.split(' '));
const COLOR_ATTRS=new Set(['fill','stroke','color','stop-color']);
const fail=(reason='REPAIR_UNSUPPORTED')=>{const e=Error('Vector could not be recovered safely.');e.code=reason;throw e;};
const comment=/<!--(?:(?!--)[\s\S])*-->/g;
const declaration=/^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?(?:\s+standalone=(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>\s*/i;
const numericPx=/^([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)px$/;
const dim=value=>/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)&&Number(value)>=1&&Number(value)<=4096;
function trimWrappers(source){
 const lines=source.trim().split(/\r?\n/);let first=0,last=lines.length;
 // Only allow unmistakable format wrappers. Never delete general prose or
 // markup inside the SVG, and never guess how an unfinished element closes.
 const pre=/^\s*(?:`{3,}|~{3,})(?:flow-svg|svg|xml|html|text)?\s*$/i;
 const title=/^\s*(?:downloadable svg(?: image)?|(?:here is |here's )?(?:the |a )?svg(?: diagram| image| vector)?|svg source)\s*:\s*$/i;
 const post=/^\s*(?:`{3,}|~{3,})\s*$/;
 while(first<last&&first<4&&(pre.test(lines[first])||title.test(lines[first])||!lines[first].trim()))first++;
 let removed=0;while(last>first&&removed<4&&(post.test(lines[last-1])||!lines[last-1].trim())){last--;removed++;}
 return lines.slice(first,last).join('\n').trim();
}
function literalAttribute(name,value){
 const text=value.trim();
 if(PX_ATTRS.has(name)){const px=numericPx.exec(text);if(px)return px[1];}
 if(COLOR_ATTRS.has(name)){
  const rgb=/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(text);
  if(rgb&&rgb.slice(1).every(n=>Number(n)<=255))return '#'+rgb.slice(1).map(n=>Number(n).toString(16).padStart(2,'0')).join('');
  const rgbSpace=/^rgba?\(\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s*\/\s*(\d+(?:\.\d+)?|\.\d+))?\s*\)$/i.exec(text);
  if(rgbSpace&&rgbSpace.slice(1,4).every(n=>Number(n)<=255)){
   const [r,g,b]=rgbSpace.slice(1,4).map(Number);
   if(rgbSpace[4]===undefined)return '#'+[r,g,b].map(n=>n.toString(16).padStart(2,'0')).join('');
   const a=Number(rgbSpace[4]);
   if(Number.isFinite(a)&&a>=0&&a<=1)return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  const rgba=/^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d+(?:\.\d+)?|\.\d+)\s*\)$/i.exec(text);
  if(rgba&&rgba.slice(1,4).every(n=>Number(n)<=255)){
   const [r,g,b]=rgba.slice(1,4).map(Number),a=Number(rgba[4]);
   if(Number.isFinite(a)&&a>=0&&a<=1)return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
 }
 return text;
}
export function repairStaticVector(source,doc=document){
 if(typeof source!=='string'||new TextEncoder().encode(source).length>MAX_BYTES||!source.trim())fail('REPAIR_SIZE_LIMIT');
 let original=trimWrappers(source).replace(declaration,'');
 if(/<\s*[!?]/.test(original.replace(comment,'')))fail('REPAIR_XML_INVALID');
 let parsed=new DOMParser().parseFromString(original,'application/xml');
 if(parsed.querySelector('parsererror')||parsed.doctype||parsed.documentElement?.localName!=='svg'||parsed.documentElement.prefix)fail('REPAIR_XML_INVALID');
 let root=parsed.documentElement;
 if(!root.namespaceURI&&!root.hasAttribute('xmlns')){
  // Root namespace is an unambiguous format omission. Insert it only at
  // the actual root opening, not a quoted/comment occurrence.
  const start=/^(?:\s*<!--(?:(?!--)[\s\S])*-->)*\s*<svg(?=[\s>])/;
  const match=start.exec(original);if(!match)fail('REPAIR_NS');
  original=original.slice(0,match[0].length)+' xmlns="'+NS+'"'+original.slice(match[0].length);
  parsed=new DOMParser().parseFromString(original,'application/xml');root=parsed.documentElement;
 }
 if(parsed.querySelector('parsererror')||root.namespaceURI!==NS||root.localName!=='svg')fail('REPAIR_NS');
 if([...parsed.childNodes].some(n=>n!==root&&n.nodeType!==8&&(n.nodeType!==3||n.textContent.trim())))fail('REPAIR_XML_INVALID');
 const nodes=[root,...root.querySelectorAll('*')];if(nodes.length>300)fail('REPAIR_NODE_LIMIT');
 for(const node of nodes){
  if(node.namespaceURI!==NS||node.prefix)fail('REPAIR_NS');
  if(node.hasAttribute('style')){
   const css=node.getAttribute('style');if(css.length>2048||/[\\{}@!]|\/\*|\*\//.test(css))fail('REPAIR_STYLE');
   const seen=new Set();for(const decl of css.split(';')){
    if(!decl.trim())continue;
    const colon=decl.indexOf(':');if(colon<1)fail('REPAIR_STYLE');const name=decl.slice(0,colon).trim().toLowerCase();const raw=decl.slice(colon+1).trim();
    if(!PRESENTATION.has(name)||seen.has(name)||!raw)fail('REPAIR_STYLE');seen.add(name);
    const value=literalAttribute(name,raw);
    if(node.hasAttribute(name)&&literalAttribute(name,node.getAttribute(name))!==value)fail('REPAIR_STYLE');
    node.setAttribute(name,value);
   }
   if(!seen.size)fail('REPAIR_STYLE');node.removeAttribute('style');
  }
  for(const attr of [...node.attributes])if(!attr.namespaceURI&&(PX_ATTRS.has(attr.name)||COLOR_ATTRS.has(attr.name)))node.setAttribute(attr.name,literalAttribute(attr.name,attr.value));
 }
 // Explicit absolute root dimensions, not inferred content extents, determine
 // the exact original viewport. Missing/invalid dimensions are not guessed.
 if(!root.hasAttribute('viewBox')){
  const width=root.getAttribute('width')||'',height=root.getAttribute('height')||'';
  if(!dim(width)||!dim(height))fail('REPAIR_VIEWBOX');root.setAttribute('viewBox',`0 0 ${Number(width)} ${Number(height)}`);
 }
 return new XMLSerializer().serializeToString(root);
}
export function renderRecoverableVector(source,doc=document){
 // Structured diagram specs are data only and produce trusted SVG geometry.
 // Keep malformed JSON fail-closed; never parse it as XML or executable markup.
 if(typeof source==='string'&&source.trimStart().startsWith('{')){
  const svg=renderDiagramSpec(source);if(!svg)fail('DIAGRAM_SPEC_INVALID');
  return {svg:renderStaticVector(svg,doc),recovered:false,structured:true};
 }
 try{return {svg:renderStaticVector(source,doc),recovered:false};}
 catch(firstError){
  // An absent end tag suggests an incomplete reply. Never guess missing geometry.
  if(firstError?.code==='SVG_XML_INVALID'&&/<svg\b/.test(source)&&!/<\/svg\s*>/.test(source)) {
   firstError.code='SVG_POSSIBLY_TRUNCATED';
   throw firstError;
  }
  let repaired;
  try{repaired=repairStaticVector(source,doc);}
  catch(repairError){
   if(typeof repairError?.code==='string'&&/^REPAIR_[A-Z0-9_]+$/.test(repairError.code))throw repairError;
   throw firstError;
  }
  return {svg:renderStaticVector(repaired,doc),recovered:true};
 }
}
