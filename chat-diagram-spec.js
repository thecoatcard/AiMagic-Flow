'use strict';
// A compact semantic graph has no model-controlled geometry, executable markup,
// URLs, CSS or resource references. Resolve labels and edges against a bounded
// typed graph and draw using trusted local SVG primitives.
const LIMITS=Object.freeze({bytes:16000,title:85,nodesMin:2,nodesMax:20,nodeId:32,nodeLabel:52,nodeLines:3,nodeLineUnits:26,edgesMin:1,edgesMax:26,edgeLabel:28,legendMax:4,legendLabel:36,levels:10,nodesPerLevel:5});
const ROLES=new Set(['primary','decision','storage','terminal','neutral']);
const EDGE_KINDS=new Set(['extends','implements','composition','dependency','association']);
const COLOR=/^#[0-9a-fA-F]{6}$/;
function paletteFrom(raw){
 if(raw===undefined)return null;
 if(!fields(raw,['surface','primary','terminal','decision','storage','neutral'])||
    !['surface','primary','terminal'].every(k=>typeof raw[k]==='string'&&COLOR.test(raw[k]))||
    Object.values(raw).some(v=>typeof v!=='string'||!COLOR.test(v)))return false;
 return Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,v.toLowerCase()]));
}
function contrastInk(color){
 const l=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
 const luminance=.2126*l[0]+.7152*l[1]+.0722*l[2];
 return (luminance+.05)/.05>=1.05/(luminance+.05)?'#000000':'#ffffff';
}
const ID=/^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const CONTROL=/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const plain=(v,n)=>typeof v==='string'&&v.trim().length>0&&[...v].length<=n&&!CONTROL.test(v)&&v.isWellFormed();
// Newline is an intentional node-label line break, never raw XML. No other
// control characters, empty lines, or unbounded multiline text are admitted.
const nodeLabel=v=>typeof v==='string'&&[...v].length<=LIMITS.nodeLabel&&v.split('\n').length<=LIMITS.nodeLines&&v.split('\n').every(line=>plain(line,LIMITS.nodeLabel));
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const fields=(v,names)=>object(v)&&Object.keys(v).every(k=>names.includes(k));
const xml=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const units=c=>/[\u2e80-\u9fff\uf900-\ufaff\u{1f000}-\u{1ffff}]/u.test(c)?2:1;
function wrap(text,limit){
 const rows=[];let line='',length=0;
 for(const word of text.trim().split(/\s+/u)){
  const size=[...word].reduce((n,c)=>n+units(c),0);
  if(line&&length+1+size>limit){rows.push(line);line='';length=0;}
  if(line){line+=' ';length++;}
  for(const c of word){const cost=units(c);if(length+cost>limit&&line){rows.push(line);line='';length=0;}line+=c;length+=cost;}
 }
 if(line)rows.push(line);return rows;
}
function parseDiagramSpec(value){
 let raw=value;
 if(typeof value==='string'){
  if(new TextEncoder().encode(value).length>LIMITS.bytes)return null;
  try{raw=JSON.parse(value);}catch{return null;}
 }
 if(!fields(raw,['type','title','nodes','edges','legend','orientation','palette'])||raw.type!=='diagram'||!plain(raw.title,LIMITS.title)||
    !Array.isArray(raw.nodes)||raw.nodes.length<LIMITS.nodesMin||raw.nodes.length>LIMITS.nodesMax||
    !Array.isArray(raw.edges)||raw.edges.length<LIMITS.edgesMin||raw.edges.length>LIMITS.edgesMax)return null;
 const orientation=raw.orientation===undefined?'vertical':raw.orientation,palette=paletteFrom(raw.palette);
 if(!['vertical','horizontal'].includes(orientation)||palette===false)return null;
 const seen=new Set(),nodes=[];
 for(const n of raw.nodes){
  if(!fields(n,['id','label','role'])||typeof n.id!=='string'||!ID.test(n.id)||n.id.length>LIMITS.nodeId||seen.has(n.id)||!nodeLabel(n.label)||!ROLES.has(n.role||'neutral'))return null;
  const lines=n.label.split('\n').flatMap(line=>wrap(line,LIMITS.nodeLineUnits));if(lines.length>LIMITS.nodeLines)return null;
  seen.add(n.id);nodes.push({id:n.id,label:n.label,role:n.role||'neutral',lines});
 }
 const edges=[],pairs=new Set();
 for(const e of raw.edges){
  if(!fields(e,['from','to','label','kind'])||!seen.has(e.from)||!seen.has(e.to)||e.from===e.to||
    (e.label!==undefined&&!plain(e.label,LIMITS.edgeLabel))||
    (e.kind!==undefined&&(typeof e.kind!=='string'||!EDGE_KINDS.has(e.kind))))return null;
  const key=e.from+'\0'+e.to;if(pairs.has(key))return null;pairs.add(key);
  edges.push({from:e.from,to:e.to,label:e.label||'',...(e.kind?{kind:e.kind}:{})});
 }
 const legends=[];
 if(raw.legend!==undefined){
  if(!Array.isArray(raw.legend)||raw.legend.length>LIMITS.legendMax)return null;
  const used=new Set();
  for(const l of raw.legend){
   if(!fields(l,['role','label'])||!ROLES.has(l.role)||used.has(l.role)||!plain(l.label,LIMITS.legendLabel)||!nodes.some(n=>n.role===l.role))return null;
   used.add(l.role);legends.push({role:l.role,label:l.label});
  }
 }
 // Stable topological layout: no guessing cycle direction or missing nodes.
 const indegree=new Map(nodes.map(n=>[n.id,0])),depth=new Map(nodes.map(n=>[n.id,0]));
 const outgoing=new Map(nodes.map(n=>[n.id,[]]));
 for(const e of edges){indegree.set(e.to,indegree.get(e.to)+1);outgoing.get(e.from).push(e.to);}
 const queue=nodes.filter(n=>indegree.get(n.id)===0).map(n=>n.id);let visited=0;
 while(queue.length){const id=queue.shift();visited++;for(const to of outgoing.get(id)){
  depth.set(to,Math.max(depth.get(to),depth.get(id)+1));
  indegree.set(to,indegree.get(to)-1);if(indegree.get(to)===0)queue.push(to);
 }}
 if(visited!==nodes.length)return null;
 const count=Math.max(...depth.values())+1;
 if(count>LIMITS.levels)return null;
 const layers=Array.from({length:count},()=>[]);
 for(const n of nodes)layers[depth.get(n.id)].push(n);
 if(layers.some(layer=>layer.length>LIMITS.nodesPerLevel))return null;
 return {title:raw.title,layers,edges,legends,orientation,palette};
}
function renderDiagramSpec(value){
 const graph=parseDiagramSpec(value);if(!graph)return null;
 const {layers,edges,legends,palette}=graph,BH=86,GX=36,GY=90,M=42;
 const maxLineUnits=Math.max(0,...layers.flat().flatMap(n=>n.lines.map(line=>[...line].reduce((sum,c)=>sum+units(c),0))));
 const BW=Math.max(224,Math.min(340,Math.ceil(maxLineUnits*10+44)));
 const horizontal=graph.orientation==='horizontal',maxCols=Math.max(...layers.map(l=>l.length));
 const width=horizontal?Math.max(540,layers.length*BW+(layers.length-1)*GY+2*M):Math.max(540,maxCols*BW+(maxCols-1)*GX+2*M);
 const titleLines=wrap(graph.title,Math.floor((width-2*M)/15)),head=M+titleLines.length*31+20;
 const bodyHeight=horizontal?maxCols*BH+(maxCols-1)*GX:layers.length*(BH+GY)-GY;
 const legendStart=head+bodyHeight+34,height=legendStart+Math.ceil(legends.length/2)*44+M;
 const paint=role=>palette?(palette[role]||({neutral:palette.surface,decision:palette.primary,storage:palette.terminal}[role])):role;
 const ink=palette?contrastInk(palette.surface):'ink',muted=palette?ink:'muted',edge=palette?ink:'edge',surface=palette?palette.surface:'surface';
 const border=role=>palette?contrastInk(paint(role)):role+'-border';
 const nodeInk=role=>palette?contrastInk(paint(role)):'ink';
 const position=new Map();
 layers.forEach((layer,row)=>layer.forEach((node,col)=>{
  const x=horizontal?M+row*(BW+GY):(width-layer.length*BW-(layer.length-1)*GX)/2+col*(BW+GX),
    y=horizontal?head+(bodyHeight-layer.length*BH-(layer.length-1)*GX)/2+col*(BH+GX):head+row*(BH+GY);
  position.set(node.id,{...node,x,y,row});
 }));
 const out=[`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img"><title>${xml(graph.title)}</title>`];
 if(palette)out.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${surface}"/>`);
 titleLines.forEach((line,i)=>out.push(`<text x="${M}" y="${M+i*31}" font-size="25" font-weight="700" fill="${ink}">${xml(line)}</text>`));
 // Draw edges before nodes so routed connectors never obscure labels.
 edges.forEach(({from,to,label,kind},i)=>{
  const a=position.get(from),b=position.get(to);
  const dashed=kind==='implements'||kind==='dependency';
  const hollow=kind==='extends'||kind==='implements';
  const composition=kind==='composition';
  const dashAttr=dashed?' stroke-dasharray="6 4"':'';
  if(horizontal){
   const sx=a.x+BW,sy=a.y+BH/2,tx=b.x,ty=b.y+BH/2,bend=sx+(tx-sx)/2;
   const route=b.row-a.row>1?(i%2===0?head-M/2:head+bodyHeight+M/2):null;
   const endX=hollow?tx-11:composition?tx-1:tx-8;
   const points=route===null?`${sx} ${sy} ${bend} ${sy} ${bend} ${ty} ${endX} ${ty}`:
    `${sx} ${sy} ${sx+22} ${sy} ${sx+22} ${route} ${tx-22} ${route} ${tx-22} ${ty} ${endX} ${ty}`;
   out.push(`<polyline points="${points}" fill="none" stroke="${edge}" stroke-width="2.2" stroke-linejoin="round"${dashAttr}/>`);
   if(hollow)out.push(`<polygon points="${tx-11} ${ty-6} ${tx-11} ${ty+6} ${tx-1} ${ty}" fill="${surface}" stroke="${edge}" stroke-width="2" stroke-linejoin="round"/>`);
   else if(composition)out.push(`<polygon points="${sx+1} ${sy} ${sx+8} ${sy-5} ${sx+15} ${sy} ${sx+8} ${sy+5}" fill="${edge}"/>`);
   else out.push(`<polygon points="${tx-10} ${ty-5} ${tx-10} ${ty+5} ${tx-1} ${ty}" fill="${edge}"/>`);
   if(label){const labelLines=wrap(label,12),lx=route===null?bend:tx-45,ly=route===null?Math.min(sy,ty)-12:route-8;labelLines.forEach((line,j)=>out.push(`<text x="${lx}" y="${ly-j*15}" font-size="13" text-anchor="middle" fill="${muted}" stroke="${surface}" stroke-width="3" paint-order="stroke fill">${xml(line)}</text>`));}
   return;
  }
  const sx=a.x+BW/2,sy=a.y+BH,tx=b.x+BW/2,ty=b.y;
  const bend=sy+(ty-sy)/2, route= b.row-a.row>1 ? (i%2===0?M/2:width-M/2) : null;
  const endY=hollow?ty-11:composition?ty-1:ty-8;
  const points=route===null?`${sx} ${sy} ${sx} ${bend} ${tx} ${bend} ${tx} ${endY}`:
    `${sx} ${sy} ${sx} ${sy+22} ${route} ${sy+22} ${route} ${ty-22} ${tx} ${ty-22} ${tx} ${endY}`;
  out.push(`<polyline points="${points}" fill="none" stroke="${edge}" stroke-width="2.2" stroke-linejoin="round"${dashAttr}/>`);
  if(hollow)out.push(`<polygon points="${tx-6} ${ty-11} ${tx+6} ${ty-11} ${tx} ${ty-1}" fill="${surface}" stroke="${edge}" stroke-width="2" stroke-linejoin="round"/>`);
  else if(composition)out.push(`<polygon points="${sx} ${sy+1} ${sx-5} ${sy+8} ${sx} ${sy+15} ${sx+5} ${sy+8}" fill="${edge}"/>`);
  else out.push(`<polygon points="${tx-5} ${ty-10} ${tx+5} ${ty-10} ${tx} ${ty-1}" fill="${edge}"/>`);
  if(label){
   // Compact edge label in the connector gap, retaining every character.
   const labelLines=wrap(label,18),lx=Math.max(M+80,Math.min(width-M-80,route===null?(sx+tx)/2:tx)),ly=route===null?bend-10:ty-35;
   labelLines.forEach((line,j)=>out.push(`<text x="${lx}" y="${ly-j*15}" font-size="13" text-anchor="middle" fill="${muted}" stroke="${surface}" stroke-width="3" paint-order="stroke fill">${xml(line)}</text>`));
  }
 });
 for(const node of position.values()){
  const {x,y,lines,role}=node;
  out.push(`<rect x="${x}" y="${y}" width="${BW}" height="${BH}" rx="12" fill="${paint(role)}" stroke="${border(role)}" stroke-width="1.8"/>`);
  lines.forEach((line,i)=>out.push(`<text x="${x+BW/2}" y="${y+BH/2+(i-(lines.length-1)/2)*20+6}" font-size="16" font-weight="600" text-anchor="middle" fill="${nodeInk(role)}">${xml(line)}</text>`));
 }
 legends.forEach(({role,label},i)=>{
  const x=M+(i%2)*(width-2*M)/2,y=legendStart+Math.floor(i/2)*44;
  out.push(`<rect x="${x}" y="${y-12}" width="18" height="18" rx="4" fill="${paint(role)}" stroke="${border(role)}" stroke-width="1.5"/>`);
  wrap(label,Math.floor((width-2*M-52)/20)).forEach((line,j)=>out.push(`<text x="${x+26}" y="${y+2+j*15}" fill="${muted}" font-size="13">${xml(line)}</text>`));
 });
 out.push('</svg>');return out.join('');
}
// Keep the model-facing contract attached to the actual parser's limits.
// The structural example is generic and validated in the same production path.
const DIAGRAM_EXAMPLE=JSON.stringify({type:'diagram',title:'Workflow',nodes:[{id:'start',label:'Input',role:'terminal'},{id:'process',label:'Process',role:'primary'},{id:'end',label:'Output',role:'terminal'}],edges:[{from:'start',to:'process'},{from:'process',to:'end'}],legend:[{role:'primary',label:'Processing'}]});
const DIAGRAM_SPEC_GUIDANCE=[
 'For flowcharts, dependencies, hierarchies and other directed acyclic graphs, return exactly one flow-svg fenced block containing a JSON object with required type:"diagram", title, nodes and edges; legend, orientation and palette are optional. No SVG/XML in this preferred format; the app lays it out and generates a real SVG. JSON keys and strings must be double-quoted, no comments, prose, trailing commas or extra properties.',
 'title: plain text up to '+LIMITS.title+' characters. nodes: '+LIMITS.nodesMin+'-'+LIMITS.nodesMax+' objects containing id (unique, starts with ASCII letter, then letters/digits/_/-, up to '+LIMITS.nodeId+' characters), label (plain text up to '+LIMITS.nodeLabel+' characters, at most '+LIMITS.nodeLines+' short lines; optional escaped newline between lines; prefer concise labels) and optional role ('+[...ROLES].join(', ')+'; defaults to neutral).',
 'edges: '+LIMITS.edgesMin+'-'+LIMITS.edgesMax+' objects containing from and to (exact existing node IDs, different endpoints; no duplicate directional pair), optional label (plain text up to '+LIMITS.edgeLabel+' characters), and optional kind ('+[...EDGE_KINDS].join(', ')+'). No cycles, up to '+LIMITS.levels+' levels, at most '+LIMITS.nodesPerLevel+' nodes per level. Use only semantically correct relationships and identify their actual direction: distinguish inheritance, implementation, composition, dependency, association and sequence. Never fabricate extends Object relationships or connect unrelated categories into a hierarchy to fit the schema.',
 'Optional legend: up to '+LIMITS.legendMax+' objects containing role (a role used by a node, once per role) and label (plain text up to '+LIMITS.legendLabel+' characters). Whole JSON at most '+LIMITS.bytes+' UTF-8 bytes; use separate smaller diagrams if needed. orientation: "horizontal" for left-to-right or "vertical" for top-to-bottom (default). Always encode explicit requested orientation. For requested custom colors use palette:{surface,primary,terminal,decision?,storage?,neutral?} with six-digit hex colors, surface/primary/terminal required; select these to match the requested theme and assign node roles accordingly. The renderer uses fixed high-contrast text and safe geometry. Without a custom palette roles adapt to the chat theme. Do not add coordinates, CSS, URLs, styles, scripts or arbitrary markup.',
 'Structure example only (replace all content with the requested concepts and verified relationships): '+DIAGRAM_EXAMPLE
].join(' ');
module.exports={parseDiagramSpec,renderDiagramSpec,DIAGRAM_SPEC_GUIDANCE,DIAGRAM_EXAMPLE};
