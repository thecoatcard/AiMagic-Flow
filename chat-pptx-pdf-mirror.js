'use strict';

// Identical deterministic scene, not model output, drives the editable deck
// and this slide-only PDF mirror. Draw native PDF vector primitives and text;
// never parse arbitrary SVG, load remote content, or automate Office.
const path=require('node:path');
const PDFDocument=require('pdfkit');
const {sceneFor}=require('./chat-pptx-renderer');
const SCALE=.75;
const point=n=>n*SCALE;
const color=hex=>'#'+hex;
const fontError=()=>Object.assign(Error('A required slide font is unavailable.'),{code:'FLOW_ARTIFACT_FONT_UNAVAILABLE'});
const cancelled=()=>Object.assign(Error('Slide PDF rendering was cancelled.'),{code:'FLOW_ARTIFACT_CANCELLED'});

async function renderPresentationPdf(plan,{signal,maxBytes=12*1024*1024,onPage=()=>{}}={}){
  if(signal?.aborted)throw cancelled();
  if(!Array.isArray(plan?.slides)||plan.slides.length<1||plan.slides.length>150)throw Error('Invalid slide PDF page count.');
  const doc=new PDFDocument({size:[960,540],margin:0,autoFirstPage:false,info:{Title:plan.title,Producer:'AiMagic Flow'}});
  let total=0;const chunks=[];
  const output=new Promise((resolve,reject)=>{
    doc.on('data',chunk=>{total+=chunk.length;if(total>maxBytes){doc.destroy(Error('Slide PDF exceeded file limit.'));return;}chunks.push(chunk);});
    doc.on('end',()=>resolve(Buffer.concat(chunks)));
    doc.on('error',reject);
    doc.on('close',()=>reject(Error('Slide PDF closed before completion.')));
  });
  output.catch(()=>{});
  const root=path.join(process.env.WINDIR||'C:\\Windows','Fonts');
  const seg=new Intl.Segmenter(undefined,{granularity:'grapheme'});
  const fallback=[['Nirmala.ttc','NirmalaUI'],['seguisym.ttf'],['malgun.ttf'],['YuGothR.ttc','YuGothic-Regular'],['msyh.ttc','MicrosoftYaHei']];
  const cache=new Map();
  function selectFont(cluster,bold){
    const key=(bold?'b':'n')+'\0'+cluster;
    if(cache.has(key))return cache.get(key);
    for(const [name,face] of [[bold?'arialbd.ttf':'arial.ttf'],...fallback])try{
      doc.font(path.join(root,name),face);
      if([...cluster].every(c=>/[\u200c\u200d\ufe0e\ufe0f]/u.test(c)||doc._font.font.hasGlyphForCodePoint(c.codePointAt(0)))){
        cache.set(key,doc._font);return doc._font;
      }
    }catch{}
    throw fontError();
  }
  function paintText(e){
    if(e.font==='mono'){
      // Printable ASCII is the validated contract. Do not substitute
      // proportional metrics or silently distort code alignment.
      try{doc.font(path.join(root,'consola.ttf'));}catch{throw fontError();}
      doc.fontSize(point(e.size));
      if(doc.widthOfString(e.text)>point(e.w))throw Error('Code font width exceeds the validated frame.');
      let x=point(e.x);
      for(const run of e.runs||[{text:e.text,color:e.color}]){
        doc.fillColor(color(run.color)).text(run.text,x,point(e.y+e.size),{lineBreak:false,baseline:'alphabetic'});
        x+=doc.widthOfString(run.text);
      }
      return;
    }
    const runs=[];
    for(const {segment} of seg.segment(e.text)){
      const font=selectFont(segment,e.bold),last=runs.at(-1);
      if(last?.font===font)last.text+=segment;
      else runs.push({font,text:segment});
    }
    let size=point(e.size);
    const measure=()=>{doc.fontSize(size);return runs.reduce((w,run)=>{doc._font=run.font;return w+doc.widthOfString(run.text);},0);};
    let width=measure();
    // The scene already wraps; PowerPoint also shrinks when the substituted
    // font's true metrics exceed the frame. A substantial mismatch fails
    // instead of clipping or silently reflowing a different slide.
    if(width>point(e.w)){size*=point(e.w)/width;width=measure();}
    if(size<point(e.size)*.85)throw Error('Slide font width exceeds the validated frame.');
    let x=point(e.x)+(e.align==='center'?(point(e.w)-width)/2:e.align==='right'?point(e.w)-width:0);
    const y=point(e.y+e.size);
    doc.fillColor(color(e.color)).fontSize(size);
    for(const run of runs){
      doc._font=run.font;
      doc.text(run.text,x,y,{lineBreak:false,baseline:'alphabetic'});
      x+=doc.widthOfString(run.text);
    }
  }
  function paint(e){
    if(e.kind==='rect'){
      if(e.r)doc.roundedRect(point(e.x),point(e.y),point(e.w),point(e.h),point(e.r));
      else doc.rect(point(e.x),point(e.y),point(e.w),point(e.h));
      if(e.stroke)doc.lineWidth(.75).fillAndStroke(color(e.fill),color(e.stroke));
      else doc.fill(color(e.fill));
    }else if(e.kind==='ellipse'){
      doc.ellipse(point(e.x+e.w/2),point(e.y+e.h/2),point(e.w/2),point(e.h/2)).fill(color(e.fill));
    }else if(e.kind==='line'){
      doc.lineWidth(point(e.width)).moveTo(point(e.x1),point(e.y1)).lineTo(point(e.x2),point(e.y2)).stroke(color(e.color));
    }else if(e.kind==='text')paintText(e);
    else throw Error('Unsupported slide scene primitive.');
  }
  try{
    for(let i=0;i<plan.slides.length;i++){
      if(signal?.aborted)throw cancelled();
      const scene=sceneFor(plan,i);
      doc.addPage({size:[960,540],margin:0});
      for(const item of scene.items)paint(item);
      onPage({index:i,count:plan.slides.length});
      // Yield between pages so a long deck can be cancelled before commit.
      await new Promise(resolve=>setImmediate(resolve));
    }
    if(signal?.aborted)throw cancelled();
    doc.end();
    return await output;
  }catch(error){doc.destroy();throw error;}
}
module.exports={renderPresentationPdf};
