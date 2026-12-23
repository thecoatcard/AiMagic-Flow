// Build a self-contained SVG from the trusted chart renderer (not model XML).
// Resolve the currently displayed palette to literal colors so the export
// remains readable outside Flow. Never copy event handlers, CSS, URLs or IDs.
const NS='http://www.w3.org/2000/svg';
const SHAPES=new Set(['line','text','rect','polyline','circle','path']);
const GEOMETRY=new Set(['x','y','x1','y1','x2','y2','cx','cy','r','rx','ry','width','height','points','d','text-anchor']);
function wrap(text,limit){
 const result=[];let line='';for(const word of String(text||'').split(/\s+/).filter(Boolean)){
  for(let i=0;i<word.length;i+=limit){const part=word.slice(i,i+limit);if(line&&line.length+1+part.length>limit){result.push(line);line='';}line+=(line?' ':'')+part;if(part.length===limit){result.push(line);line='';}}
 }if(line)result.push(line);return result;
}
export function renderChartSvg(figure,spec,doc=document){
 const source=figure.querySelector('svg');if(!source)throw Error('Chart is unavailable.');
 const box=source.viewBox.baseVal;
 if(!Number.isFinite(box.width)||!Number.isFinite(box.height)||box.width<=0||box.height<=0)throw Error('Chart size unavailable.');
 const target=doc.implementation.createDocument(NS,'svg',null),root=target.documentElement;
 const add=(tag,attrs={},text)=>{const node=target.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));if(text!==undefined)node.textContent=text;return node;};
 const context=doc.createElement('canvas').getContext('2d',{willReadFrequently:true}),colors=new Map();context.canvas.width=context.canvas.height=1;
 function literal(value){if(value==='none')return 'none';if(colors.has(value))return colors.get(value);context.clearRect(0,0,1,1);context.fillStyle='#000';context.fillStyle=value;context.fillRect(0,0,1,1);const [r,g,b,a]=context.getImageData(0,0,1,1).data;const out=a===255?`rgb(${r}, ${g}, ${b})`:`rgba(${r}, ${g}, ${b}, ${a/255})`;colors.set(value,out);return out;}
 const style=element=>doc.defaultView.getComputedStyle(element);
 const base=style(figure),ink=literal(style(figure.querySelector('.aiMagic-chart-title')||figure).color),muted=literal(style(figure.querySelector('.aiMagic-chart-sub')||figure).color),bg=literal(base.backgroundColor);
 const title=spec.title||'Chart';root.setAttribute('role','img');root.setAttribute('aria-label',title);root.setAttribute('font-family','Segoe UI, Arial, sans-serif');root.append(add('title',{},title));
 const data=spec.series.map(s=>`${s.name||'Series'}: ${s.data.map((v,i)=>Array.isArray(v)?`(${v[0]}, ${v[1]})`:`${spec.labels[i]} = ${v}${spec.unit?' '+spec.unit:''}`).join('; ')}`).join('\n');root.append(add('desc',{},[spec.subtitle,data].filter(Boolean).join('\n')));
 let y=24;const header=[];
 for(const line of wrap(title,54)){header.push(add('text',{x:20,y,fill:ink,'font-size':17,'font-weight':600},line));y+=21;}
 for(const line of wrap([spec.subtitle,spec.unit?`Unit: ${spec.unit}`:''].filter(Boolean).join(' · '),82)){header.push(add('text',{x:20,y,fill:muted,'font-size':12},line));y+=16;}
 const plotY=y+12,plot=add('g',{transform:`translate(0 ${plotY})`});
 for(const el of source.children){
  if(!SHAPES.has(el.localName))continue;
  const output=add(el.localName);for(const attr of el.attributes)if(GEOMETRY.has(attr.name))output.setAttribute(attr.name,attr.value);
  const css=style(el);for(const prop of ['fill','stroke'])output.setAttribute(prop,literal(css.getPropertyValue(prop)));
  for(const prop of ['stroke-width','stroke-linecap','stroke-linejoin','stroke-dasharray','font-size','font-weight','opacity','fill-opacity','stroke-opacity']){const v=css.getPropertyValue(prop);if(v)output.setAttribute(prop,v);}
  if(el.localName==='text')output.textContent=el.textContent;
  const tip=el.getAttribute('data-tip');if(tip)output.append(add('title',{},tip));
  plot.append(output);
 }
 y=plotY+box.height+14;const legend=[];
 const items=[...figure.querySelectorAll('.aiMagic-chart-legend span')];
 for(let i=0;i<items.length;i+=2){let rowHeight=0;
  for(let j=0;j<2&&i+j<items.length;j++){const item=items[i+j],x=20+j*310,lines=wrap(item.textContent,39),swatch=item.querySelector('i');legend.push(add('rect',{x,y:y-10,width:10,height:10,rx:2,fill:literal(style(swatch).backgroundColor)}));lines.forEach((line,k)=>legend.push(add('text',{x:x+18,y:y+k*15,fill:ink,'font-size':12},line)));rowHeight=Math.max(rowHeight,Math.max(1,lines.length)*15);}
  y+=rowHeight+8;
 }
 const height=y+12;
 root.setAttribute('viewBox',`0 0 ${box.width} ${height}`);root.setAttribute('width',box.width);root.setAttribute('height',height);
 root.append(add('rect',{x:0,y:0,width:box.width,height,fill:bg}),...header,plot,...legend);
 return new XMLSerializer().serializeToString(root);
}
