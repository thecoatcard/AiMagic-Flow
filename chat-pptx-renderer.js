'use strict';

// One deterministic slide scene drives both the local SVG thumbnail and the
// editable PowerPoint shapes/text. Never interpret model markup or resources.
const W=1280,H=720,SCALE=96;
const {THEMES:themes,isTheme,validateCustomPalette,validatePresentationStyle,contrast}=require('./chat-artifact-palettes');
const esc=v=>String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const hex=v=>'#'+v;
const seg=new Intl.Segmenter(undefined,{granularity:'grapheme'});
function widthOf(text,size){
 let width=0;
 for(const {segment:g} of seg.segment(text)){
  if(/^\s$/u.test(g))width+=.34;
  else if(/^[ilI.,:;!|'`]$/u.test(g))width+=.31;
  else if(/^[mwMW@%]$/u.test(g))width+=.89;
  else if(/^[A-Z0-9]$/u.test(g))width+=.67;
  else if(/^[\x20-\x7E]$/u.test(g))width+=.57;
  else width+=1.06;
 }
 return width*size;
}
function wrap(text,width,size){
 const lines=[];
 for(const paragraph of String(text).replace(/\r\n?/g,'\n').replace(/\t/g,'    ').split('\n')){
  if(!paragraph){lines.push('');continue;}
  const tokens=paragraph.match(/\S+\s*|\s+/gu)||[];
  let row='';
  const flush=()=>{if(row){lines.push(row.trimEnd());row='';}};
  for(const token of tokens){
   if(widthOf(row+token,size)<=width){row+=token;continue;}
   flush();
   if(widthOf(token,size)<=width){row=token;continue;}
   for(const {segment:g} of seg.segment(token)){
    if(row&&widthOf(row+g,size)>width)flush();
    row+=g;
   }
  }
  flush();
 }
 return lines.length?lines:[''];
}
// Lightweight static per-line lexical coloring, not a parser or interpreter.
// The source remains literal data and is never executed.
const CODE_KEYWORDS={
 java:new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public record return short static strictfp super switch synchronized this throw throws transient try var void volatile while yield true false null'.split(' ')),
 js:new Set('async await break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield'.split(' ')),
 python:new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' ')),
 sql:new Set('SELECT FROM WHERE JOIN INNER LEFT RIGHT FULL ON GROUP BY ORDER HAVING LIMIT OFFSET INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE DROP ALTER INDEX AS AND OR NOT NULL IS IN BETWEEN LIKE UNION DISTINCT COUNT SUM AVG MIN MAX CASE WHEN THEN ELSE END'.split(' ')),
 go:new Set('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil'.split(' ')),
 rust:new Set('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'.split(' ')),
};
function codeKeywordsFor(language){
 const lang=String(language||'').toLowerCase().trim();
 if(/^(?:java|kotlin)$/.test(lang))return CODE_KEYWORDS.java;
 if(/^(?:js|javascript|jsx|ts|typescript|tsx|node|mjs|cjs)$/.test(lang))return CODE_KEYWORDS.js;
 if(/^(?:py|python|python3)$/.test(lang))return CODE_KEYWORDS.python;
 if(/^(?:sql|postgres|postgresql|mysql|sqlite)$/.test(lang))return CODE_KEYWORDS.sql;
 if(/^(?:go|golang)$/.test(lang))return CODE_KEYWORDS.go;
 if(/^(?:rs|rust)$/.test(lang))return CODE_KEYWORDS.rust;
 return null;
}
const CODE_TOKENS=/\/\/.*$|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|\b\d+(?:\.\d+)?\b|[A-Za-z_$][\w$]*|./g;
const PY_CODE_TOKENS=/\/\/.*$|\/\*.*?(?:\*\/|$)|#.*$|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|\b\d+(?:\.\d+)?\b|[A-Za-z_$][\w$]*|./g;
function codeRuns(value,colors,language='java'){
 const keywords=codeKeywordsFor(language);
 const isPy=/^(?:py|python|python3)$/i.test(String(language||'').trim());
 const tokens=value.match(isPy?PY_CODE_TOKENS:CODE_TOKENS)||[];
 const runs=[];
 for(const token of tokens){
  const isComment=/^\/[/*]/.test(token)||(isPy&&/^#/.test(token));
  const isKw=keywords&&(keywords.has(token)||keywords.has(token.toUpperCase())&&keywords===CODE_KEYWORDS.sql);
  const color=isComment?colors.muted:/^["']/.test(token)?colors.string:isKw?colors.keyword:/^\d/.test(token)?colors.string:colors.text;
  if(runs.at(-1)?.color===color)runs.at(-1).text+=token;else runs.push({text:token,color});
 }
 return runs;
}
function sceneFor(plan,index){
 const slide=plan.slides[index];if(!slide)throw Error('Unknown slide.');
 const custom=plan.customPalette?validateCustomPalette(plan.customPalette):null;
 const palette=custom?{dark:custom.background,accent:custom.accent,soft:custom.surface,paper:custom.background,ink:custom.text}:isTheme(plan.theme)?themes[plan.theme]:themes.navy,items=[];
 const style=plan.presentationStyle?validatePresentationStyle(plan.presentationStyle):{minimal:false,showNumbers:true,firstSlide:'auto'};
 const requestedLayout=index===0&&style.firstSlide!=='auto'?style.firstSlide:slide.layout;
 const cover=!slide.visual&&(requestedLayout==='cover'||requestedLayout!=='content'&&index===0&&(!slide.bullets||slide.bullets.length===0));
 const bg=cover?palette.dark:palette.paper,ink=custom?custom.text:cover?'FFFFFF':palette.ink;
 const muted=custom?custom.muted:cover?palette.soft:palette.dark;
 const panel=custom?custom.surface:'FFFFFF',rule=custom?custom.secondaryAccent:'D7E1EC',labelDark=custom?custom.text:palette.dark;
 const on=(background,legacy='FFFFFF')=>custom?(contrast(custom.background,background)>=contrast(custom.text,background)?custom.background:custom.text):legacy;
 const accentText=on(palette.accent),secondary=custom?custom.secondaryAccent:palette.accent;
 const headerText=custom?custom.text:'FFFFFF';
 const box=(x,y,w,h,fill,r=0,stroke=null)=>items.push({kind:'rect',x,y,w,h,fill,r,stroke});
 const circle=(x,y,w,fill)=>items.push({kind:'ellipse',x,y,w,h:w,fill});
 const line=(x1,y1,x2,y2,color,width=2)=>items.push({kind:'line',x1,y1,x2,y2,color,width});
 function text(value,x,y,w,h,{size=27,min=14,color=ink,bold=false,align='left',middle=false}={}){
  if(!String(value).trim())return;
  let rows,step,fit;
  // Estimate conservatively and use the same wrapped line breaks for both
  // renderers. If even a readable smaller font cannot fit, fail, not clip.
  for(fit=size;fit>=min;fit--){
   rows=wrap(value,w-8,fit);step=Math.ceil(fit*1.25);
   if(rows.length*step<=h)break;
  }
  if(fit<min)throw Error('Slide content exceeds readable layout limits.');
  let yy=y+(middle?Math.floor((h-rows.length*step)/2):0);
  for(const row of rows){
   if(row)items.push({kind:'text',text:row,x,y:yy,w,h:step,size:fit,bold,color,align});
   yy+=step;
  }
 }
 box(0,0,W,H,bg);
 // Content is never branded with the app name. Keep optional geometry quiet.
 if(!style.minimal){box(0,0,12,H,palette.accent);box(64,42,38,6,palette.accent,3);}
 if(style.showNumbers&&!style.minimal){circle(1138,35,72,cover?palette.accent:palette.soft);text(String(index+1).padStart(2,'0'),1138,35,72,72,{size:27,min:22,bold:true,color:cover?accentText:labelDark,align:'center',middle:true});}
 text(slide.title,64,89,1040,105,{size:cover?52:43,min:29,bold:true,color:ink});
 if(style.showNumbers)text(String(index+1)+' / '+plan.slides.length,1020,674,190,25,{size:14,min:14,color:muted,align:'right'});
 if(!style.minimal)line(64,658,1216,658,custom?custom.secondaryAccent:cover?palette.accent:'D7E1EC',1);
 const bullets=slide.bullets||[];
 // A compact intro and optional one-two takeaways accompany a visual, never
 // overlay it. The plan validator keeps this combination bounded.
 if(slide.visual){
  const v=slide.visual;
  if(slide.body)text(slide.body,68,184,1140,59,{size:22,min:19,color:palette.ink});
  const top=slide.body?254:218,bottom=bullets.length?568:636,area=bottom-top;
  if(v.kind==='hierarchy'){
   const n=v.groups.length, gap=20,cw=(1152-(n-1)*gap)/n;
   const rw=Math.min(500,540),rx=(W-rw)/2;
   box(rx,top,rw,60,custom?panel:palette.dark,12,custom?secondary:null);
   text(v.root,rx+16,top+8,rw-32,44,{size:27,min:20,color:headerText,bold:true,align:'center',middle:true});
   const branchY=top+87,groupY=top+103;
   line(W/2,top+60,W/2,branchY,palette.accent,3);
   const centers=Array.from({length:n},(_,i)=>64+i*(cw+gap)+cw/2);
   line(centers[0],branchY,centers[n-1],branchY,secondary,3);
   v.groups.forEach((g,i)=>{
    const x=64+i*(cw+gap);
    line(centers[i],branchY,centers[i],groupY,palette.accent,3);
    box(x,groupY,cw,60,palette.accent,10);
    text(g.title,x+8,groupY+6,cw-16,48,{size:22,min:17,color:accentText,bold:true,align:'center',middle:true});
    const innerY=groupY+72,innerH=bottom-innerY,step=(innerH-(g.items.length-1)*8)/g.items.length;
    if(step<30)throw Error('Hierarchy nodes exceed slide bounds.');
    g.items.forEach((label,j)=>{
     const y=innerY+j*(step+8);
     box(x+7,y,cw-14,step,palette.soft,8,custom?rule:'D5E1EB');
     text(label,x+15,y+4,cw-30,step-8,{size:19,min:14,color:labelDark,bold:true,align:'center',middle:true});
    });
   });
  }else if(v.kind==='process'){
   const n=v.steps.length,cols=Math.min(3,n),rows=Math.ceil(n/cols),gap=24,cw=(1152-(cols-1)*gap)/cols,ch=(area-(rows-1)*gap)/rows;
   v.steps.forEach((step,i)=>{
    const x=64+(i%cols)*(cw+gap),y=top+Math.floor(i/cols)*(ch+gap);
    box(x,y,cw,ch,panel,14,rule);box(x,y,8,ch,palette.accent,3);
    circle(x+18,y+16,40,palette.accent);text(String(i+1),x+18,y+16,40,40,{size:19,min:17,color:accentText,bold:true,align:'center',middle:true});
    text(step.title,x+68,y+14,cw-82,56,{size:22,min:16,color:labelDark,bold:true,middle:true});
    if(step.detail)text(step.detail,x+22,y+77,cw-44,ch-91,{size:19,min:14,color:palette.ink});
   });
  }else if(v.kind==='comparison'){
   const n=v.columns.length,gap=22,cw=(1152-(n-1)*gap)/n;
   v.columns.forEach((column,i)=>{
    const x=64+i*(cw+gap);box(x,top,cw,area,panel,14,rule);const headingFill=custom?(i===0?secondary:palette.accent):i===0?palette.dark:palette.accent;box(x,top,cw,64,headingFill,12);
    text(column.title,x+18,top+8,cw-36,48,{size:26,min:18,color:on(headingFill),bold:true,middle:true});
    const step=(area-86)/column.points.length;
    column.points.forEach((point,j)=>{
     const y=top+77+j*step;circle(x+20,y+16,10,palette.accent);
     text(point,x+42,y+6,cw-60,step-10,{size:22,min:15,color:palette.ink});
    });
   });
  }else if(v.kind==='code'){
   // Native text lines, not a code screenshot. No wrap; line sizing reserves
   // a conservative .67 em per character for Consolas and substitutions.
   const colors=custom?{bg:panel,output:bg,text:custom.text,muted:custom.muted,keyword:custom.accent,string:custom.secondaryAccent}:
    {bg:'161B22',output:'0D1117',text:'F0F6FC',muted:'A6B1C0',keyword:'FBBF76',string:'7EE7D7'};
   const outputRows=v.output.length,n=v.lines.length,headers=outputRows?104:52;
   const size=Math.min(22,Math.floor(Math.floor((area-headers)/(n+outputRows))/1.25),Math.floor(1040/(82*.67)));
   if(size<15)throw Error('Code panel exceeds readable layout limits. Split across slides.');
   const step=Math.ceil(size*1.25),codeH=45+n*step+7;
   box(64,top,1152,codeH,colors.bg,12,custom?rule:null);
   line(64,top+35,1216,top+35,colors.muted,1);
   text(v.language+' / CODE',84,top+8,1000,24,{size:16,min:15,color:colors.keyword,bold:true});
   const mono=(value,x,y,w,runs,color)=>{if(value)items.push({kind:'text',text:value,x,y,w,h:step,size,bold:false,color,align:'left',font:'mono',...(runs&&{runs})});};
   v.lines.forEach((row,i)=>{
    const y=top+40+i*step;
    mono(String(i+1).padStart(2,' '),84,y,40,null,colors.muted);
    mono(row,142,y,1050,codeRuns(row,colors,v.language),colors.text);
   });
   if(outputRows){
    const outputTop=top+codeH+8;
    box(64,outputTop,1152,36+outputRows*step+6,colors.output,10,custom?rule:null);
    text('ILLUSTRATIVE OUTPUT (not executed)',84,outputTop+5,1000,24,{size:15,min:14,color:colors.string,bold:true});
    v.output.forEach((row,i)=>mono(row,84,outputTop+31+i*step,1090,null,colors.text));
   }
  }else if(v.kind==='canvas'){
   const colors={...palette,white:custom?custom.text:'FFFFFF',secondaryAccent:secondary,muted:custom?custom.muted:palette.dark,error:custom?custom.error:palette.accent};
   const sx=x=>64+x*1152/1000,sy=y=>top+y*area/1000;
   const backgrounds=[];
   for(const e of v.elements.filter(e=>e.kind!=='text')){
    if(e.kind==='line')line(sx(e.x1),sy(e.y1),sx(e.x2),sy(e.y2),colors[e.color],2);
    else{
     const x=sx(e.x),y=sy(e.y),w=e.w*1152/1000,h=e.h*area/1000,fill=colors[e.fill];
     backgrounds.push({x:e.x,y:e.y,w:e.w,h:e.h,fill});
     if(e.kind==='rect')box(x,y,w,h,fill,8);
     else items.push({kind:'ellipse',x,y,w,h,fill});
    }
   }

   // Keep all labels above graphical shapes regardless of model order, and
   // choose a legible foreground when its requested semantic color conflicts.
   for(const e of v.elements.filter(e=>e.kind==='text')){
    const x=sx(e.x),y=sy(e.y),w=e.w*1152/1000,h=e.h*area/1000;
    const under=backgrounds.findLast(b=>e.x+e.w/2>=b.x&&e.x+e.w/2<=b.x+b.w&&e.y+e.h/2>=b.y&&e.y+e.h/2<=b.y+b.h)?.fill||palette.paper;
    const requested=colors[e.color];
    const color=contrast(requested,under)>=4.5?requested:custom?on(under):contrast(palette.ink,under)>=contrast('FFFFFF',under)?palette.ink:'FFFFFF';
    if(custom&&contrast(color,under)<4.5)throw Error('Custom canvas labels do not meet readable contrast.');
    text(e.text,x,y,w,h,{size:e.size,min:14,color,bold:e.bold,align:e.align,middle:true});
   }
  }else if(v.kind==='table'){
   const rows=[v.headers,...v.rows],cw=1152/v.headers.length,rowH=area/rows.length;
   rows.forEach((row,i)=>row.forEach((cell,j)=>{
    const x=64+j*cw,y=top+i*rowH;box(x,y,cw,rowH,i===0?(custom?secondary:palette.dark):custom?(i%2?panel:bg):i%2?'FFFFFF':palette.soft,0,rule);
    text(cell,x+10,y+6,cw-20,rowH-12,{size:i===0?22:20,min:14,color:i===0?(custom?on(secondary):'FFFFFF'):palette.ink,bold:i===0,align:'center',middle:true});
   }));
  }
  bullets.forEach((value,i)=>{
   const w=(1152-(bullets.length-1)*18)/bullets.length,x=64+i*(w+18);
   box(x,583,w,58,palette.soft,10);
   text(value,x+14,588,w-28,48,{size:20,min:14,color:labelDark,bold:true,middle:true});
  });
 }else{
  let y=195;
  if(slide.body){
   const h=bullets.length?110:240;
   if(!style.minimal){box(64,y,1152,h,cover?palette.accent:panel,14,cover?null:rule);box(64,y,7,h,cover?palette.soft:palette.accent,3);}
   text(slide.body,86,y+16,1107,h-32,{size:cover?29:27,min:18,color:style.minimal?ink:cover?accentText:labelDark,bold:cover,middle:true});
   y+=h+18;
  }
  if(bullets.length){
   const cols=bullets.length===1?1:2,rows=Math.ceil(bullets.length/cols),gap=20,cw=(1152-(cols-1)*gap)/cols,ch=(641-y-(rows-1)*gap)/rows;
   bullets.forEach((point,i)=>{
    const x=64+(i%cols)*(cw+gap),yy=y+Math.floor(i/cols)*(ch+gap);
    if(style.minimal){circle(x+18,yy+26,9,cover?ink:palette.accent);text(point,x+41,yy+13,cw-58,ch-26,{size:cover?24:25,min:17,color:ink,bold:false,middle:true});}
    else{box(x,yy,cw,ch,cover?palette.soft:panel,14,cover?null:rule);circle(x+18,yy+19,37,palette.accent);text(String(i+1),x+18,yy+19,37,37,{size:19,min:17,color:accentText,bold:true,align:'center',middle:true});text(point,x+69,yy+13,cw-86,ch-26,{size:cover?24:25,min:17,color:palette.ink,bold:true,middle:true});}
   });
  }
 }
 return {items,title:slide.title,notes:slide.notes||''};
}
function renderSlideSvg(plan,index){
 const scene=sceneFor(plan,index);
 let svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720" role="img" aria-label="'+esc(scene.title)+'">';
 svg+='<title>'+esc(scene.title)+'</title>';
 for(const e of scene.items){
  if(e.kind==='rect')svg+='<rect x="'+e.x+'" y="'+e.y+'" width="'+e.w+'" height="'+e.h+'" rx="'+e.r+'" fill="'+hex(e.fill)+'"'+(e.stroke?' stroke="'+hex(e.stroke)+'"':'')+'/>';
  else if(e.kind==='ellipse')svg+='<ellipse cx="'+(e.x+e.w/2)+'" cy="'+(e.y+e.h/2)+'" rx="'+(e.w/2)+'" ry="'+(e.h/2)+'" fill="'+hex(e.fill)+'"/>';
  else if(e.kind==='line')svg+='<line x1="'+e.x1+'" y1="'+e.y1+'" x2="'+e.x2+'" y2="'+e.y2+'" stroke="'+hex(e.color)+'" stroke-width="'+e.width+'"/>';
  else if(e.kind==='text')svg+='<text x="'+(e.align==='center'?e.x+e.w/2:e.align==='right'?e.x+e.w:e.x)+'" y="'+(e.y+e.size)+'" text-anchor="'+(e.align==='center'?'middle':e.align==='right'?'end':'start')+'" font-family="'+(e.font==='mono'?'Consolas, monospace':'Arial, sans-serif')+'"'+(e.font==='mono'?' xml:space="preserve"':'')+' font-size="'+e.size+'" font-weight="'+(e.bold?'700':'400')+'" fill="'+hex(e.color)+'">'+(e.runs?e.runs.map(run=>'<tspan fill="'+hex(run.color)+'">'+esc(run.text)+'</tspan>').join(''):esc(e.text))+'</text>';
 }
 return svg+'</svg>';
}
async function renderPresentation(plan){
 const PptxGenJS=require('pptxgenjs'),deck=new PptxGenJS();
 deck.layout='LAYOUT_WIDE';deck.author='AiMagic Flow';deck.subject=plan.title;deck.title=plan.title;
 const inch=value=>value/SCALE;
 for(let i=0;i<plan.slides.length;i++){
  const scene=sceneFor(plan,i),slide=deck.addSlide();
  for(const e of scene.items){
   if(e.kind==='rect'||e.kind==='ellipse')slide.addShape(e.kind==='ellipse'?deck.ShapeType.ellipse:e.r?deck.ShapeType.roundRect:deck.ShapeType.rect,
    {x:inch(e.x),y:inch(e.y),w:inch(e.w),h:inch(e.h),radius:inch(e.r||0),rectRadius:inch(e.r||0),fill:{color:e.fill},line:e.stroke?{color:e.stroke,width:.8}:{color:e.fill,transparency:100}});
   else if(e.kind==='line')slide.addShape(deck.ShapeType.line,{x:inch(Math.min(e.x1,e.x2)),y:inch(Math.min(e.y1,e.y2)),w:inch(Math.abs(e.x2-e.x1)),h:inch(Math.abs(e.y2-e.y1)),flipV:(e.x2-e.x1)*(e.y2-e.y1)<0,line:{color:e.color,width:e.width*.75}});
   else if(e.kind==='text')slide.addText(e.runs?e.runs.map(run=>({text:run.text,options:{color:run.color}})):e.text,{x:inch(e.x),y:inch(e.y),w:inch(e.w),h:inch(e.h),fontFace:e.font==='mono'?'Consolas':'Arial',fontSize:e.size*.75,bold:e.bold,color:e.color,align:e.align,margin:0,valign:'mid',fit:'shrink',breakLine:false});
  }
  if(scene.notes)slide.addNotes(scene.notes);
 }
 const bytes=Buffer.from(await deck.write({outputType:'nodebuffer'}));
 // PptxGenJS 4.0.1 emits one phantom slide-master content-type override
 // per additional slide, though the actual deck uses one shared master.
 // Canonicalize only its exact generated absent-master declarations; any other
 // manifest defect is left for the native package validator to reject.
 const zip=await require('jszip').loadAsync(bytes);
 const part=zip.file('[Content_Types].xml');
 if(!part)throw Error('Missing presentation content types.');
 const xml=await part.async('string');
 const fixed=xml.replace(/<Override PartName="\/(ppt\/slideMasters\/slideMaster\d+\.xml)" ContentType="application\/vnd\.openxmlformats-officedocument\.presentationml\.slideMaster\+xml"\s*\/>/g,(entry,name)=>zip.file(name)?entry:'');
 if(fixed===xml)return bytes;
 zip.file('[Content_Types].xml',fixed);
 return Buffer.from(await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}));
}
module.exports={sceneFor,renderSlideSvg,renderPresentation};
