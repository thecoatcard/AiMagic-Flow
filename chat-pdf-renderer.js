'use strict';

// Deterministic, data-only PDF layout. Adapted from the reviewed Anthropic PDF
// skill's paginated-document/legibility/verification guidance. Fonts are fixed
// Windows system fonts; model data cannot name paths, scripts, or resources.
const path=require('node:path');
const PDFDocument=require('pdfkit');
const {pdfPalette,isPaper}=require('./chat-artifact-palettes');
const display=value=>value==null?'':String(value);
const fontError=()=>Object.assign(Error('A required Unicode font is unavailable on this PC.'),{code:'FLOW_ARTIFACT_FONT_UNAVAILABLE'});

function paragraphBlocks(paragraphs){
  const out=[];
  let fenced=null;
  const close=()=>{if(fenced){out.push({kind:'code',language:fenced.language,text:fenced.lines.join('\n')});fenced=null;}};
  for(const raw of paragraphs||[]){
    const text=String(raw).replace(/\r\n?/g,'\n');
    let prose=[];
    const flush=()=>{if(prose.length){const body=prose.join('\n');if(body.trim())out.push({kind:'prose',text:body});prose=[];}};
    // Model plans commonly use one paragraph per snippet, including fences
    // placed in separate array entries. Keep the code state across entries.
    for(const line of text.split('\n')){
      const fence=/^\s*(`{3,}|~{3,})([\w+.#-]{0,30})\s*$/.exec(line);
      if(fence&&(!fenced||fence[1][0]===fenced.marker&&fence[1].length>=fenced.length&&!fence[2])){
        flush();
        if(fenced)close();
        else fenced={language:fence[2]||'Code',marker:fence[1][0],length:fence[1].length,lines:[]};
      }else if(fenced)fenced.lines.push(line);
      else prose.push(line);
    }
    flush();
  }
  close();
  // Older plans may put bare multiline Java/code in a paragraph; recognize
  // only strong source-code cues, not ordinary language containing punctuation.
  return out.map(block=>block.kind==='prose'&&block.text.includes('\n')&&
    /(?:^|\n)\s*(?:public\s+(?:class|static|interface)|class\s+\w+\s*\{|import\s+\w+[.\w]*;|System\.out\.print)/m.test(block.text)
    ?{kind:'code',language:'Code',text:block.text}:block);
}

// Page targets guide typography, not content truncation or padding. Try at
// most two alternative readable densities; balance requested page count with
// meaningful final-page fill. Every profile preserves the same validated plan.
const PROFILES={
  normal:{name:'normal',margin:49,body:10.8,bodyStep:15,proseGap:6,bulletGap:3,code:9.2,codeStep:13,codePad:10,table:9.2,tableStep:13,diagramMin:40,diagramGap:18},
  compact:{name:'compact',margin:43,body:10.3,bodyStep:14,proseGap:5,bulletGap:2,code:9.0,codeStep:12,codePad:8,table:9.0,tableStep:12,diagramMin:36,diagramGap:15},
  comfortable:{name:'comfortable',margin:52,body:11.5,bodyStep:16.5,proseGap:7,bulletGap:4,code:9.7,codeStep:14,codePad:11,table:9.8,tableStep:14,diagramMin:43,diagramGap:19},
};
function pageDistance(count,[min,max]){return count<min?min-count:count>max?count-max:0;}
const sparseTail=layout=>layout.pages>1&&layout.lastFill<.24;
function layoutScore(layout,targetPages){
  const distance=pageDistance(layout.pages,targetPages);
  // Do not inflate a study guide just to move one example to an almost
  // empty final page. A readable partly filled page is fine.
  return distance*3+(sparseTail(layout)?1.5+(.24-layout.lastFill)*3:0);
}
async function renderPdfWithMeta(plan,{maxBytes=12*1024*1024,targetPages,paper}={}){
  if(isPaper(paper))plan={...plan,paper};
  const validTarget=Array.isArray(targetPages)&&targetPages.length===2&&targetPages.every(n=>Number.isInteger(n)&&n>=1&&n<=40)&&targetPages[0]<=targetPages[1];
  const initial=await renderPdfProfile(plan,{maxBytes,profile:PROFILES.normal});
  const warnings=[];
  const withMeta=layout=>({...layout,profile:layout.profile||PROFILES.normal.name,targetMet:validTarget?pageDistance(layout.pages,targetPages)===0:null,warnings});
  if(!validTarget)return withMeta(initial);
  const distance=pageDistance(initial.pages,targetPages);
  if(!distance&&!sparseTail(initial))return withMeta(initial);
  const profile=initial.pages<targetPages[0]?PROFILES.comfortable:PROFILES.compact;
  // No model retry or fabricated sections for a page-count mismatch. If an
  // alternative profile fails a byte/font/layout limit, retain the already
  // complete normal document and surface a structured warning.
  let best=initial;
  try{
    const alternative=await renderPdfProfile(plan,{maxBytes,profile});
    if(layoutScore(alternative,targetPages)<layoutScore(best,targetPages))best=alternative;
    if(profile!==PROFILES.compact&&sparseTail(best)){
      try{
        const compact=await renderPdfProfile(plan,{maxBytes,profile:PROFILES.compact});
        if(layoutScore(compact,targetPages)<layoutScore(best,targetPages))best=compact;
      }catch(err){warnings.push('compact profile failed: '+String(err?.message||'render error').slice(0,160));}
    }
  }catch(err){warnings.push(profile.name+' profile failed: '+String(err?.message||'render error').slice(0,160));}
  return withMeta(best);
}
async function renderPdf(plan,options={}){
  return (await renderPdfWithMeta(plan,options)).bytes;
}

async function renderPdfProfile(plan,{maxBytes,profile}){
  const P=pdfPalette(plan.theme,plan.paper,plan.customPalette);
  const doc=new PDFDocument({size:'A4',margin:0,bufferPages:true,info:{Title:plan.title,Producer:'AiMagic Flow'}});
  let total=0;const chunks=[];
  const output=new Promise((resolve,reject)=>{
    doc.on('data',chunk=>{total+=chunk.length;if(total>maxBytes){doc.destroy(Error('PDF exceeded file limit.'));return;}chunks.push(chunk);});
    doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject);
    doc.on('close',()=>reject(Error('PDF closed before completion')));
  });
  output.catch(()=>{}); // A mid-layout error must not leave an unhandled rejection.
  try{
    const root=path.join(process.env.WINDIR||'C:\\Windows','Fonts');
    const fontFile=(name,face)=>({name:path.join(root,name),face});
    const normal=[fontFile('segoeui.ttf'),fontFile('Nirmala.ttc','NirmalaUI')];
    const heavy=[fontFile('segoeuib.ttf'),fontFile('Nirmala.ttc','NirmalaUI-Bold')];
    const mono=[fontFile('consola.ttf'),fontFile('cour.ttf')];
    const fallback=[fontFile('Nirmala.ttc','NirmalaUI'),fontFile('seguisym.ttf'),fontFile('arial.ttf'),fontFile('malgun.ttf'),fontFile('YuGothR.ttc','YuGothic-Regular'),fontFile('msyh.ttc','MicrosoftYaHei'),fontFile('seguiemj.ttf')];
    const grapheme=new Intl.Segmenter(undefined,{granularity:'grapheme'});
    const fontCache=new Map();
    function fontFor(cluster,style){
      const key=style+'\0'+cluster;
      if(fontCache.has(key))return fontCache.get(key);
      const fonts=[...(style==='code'?mono:style==='bold'?heavy:normal),...fallback];
      for(const candidate of fonts)try{
        doc.font(candidate.name,candidate.face);
        if([...cluster].every(c=>/[\u200c\u200d\ufe0e\ufe0f]/u.test(c)||doc._font.font.hasGlyphForCodePoint(c.codePointAt(0)))){
          fontCache.set(key,doc._font);return doc._font;
        }
      }catch{}
      throw fontError();
    }
    function runs(text,style){
      const out=[];
      for(const{segment}of grapheme.segment(text)){
        const font=fontFor(segment,style),last=out.at(-1);
        if(last?.font===font)last.text+=segment;else out.push({font,text:segment});
      }
      return out;
    }
    function measured(row,size){
      doc.fontSize(size);let sum=0;
      for(const run of row){doc._font=run.font;sum+=doc.widthOfString(run.text);}
      return sum;
    }
    function merge(a,b){
      const out=a.map(r=>({...r}));
      for(const r of b){const last=out.at(-1);if(last?.font===r.font)last.text+=r.text;else out.push({...r});}
      return out;
    }
    // Wrap whole prose words. Only a token larger than the available column
    // is split at grapheme boundaries (never halfway through a surrogate).
    function wrap(text,width,size,style='body'){
      const out=[];
      for(const line of String(text).replace(/\r\n?/g,'\n').replace(/\t/g,'    ').split('\n')){
        let row=[];
        const tokens=line.match(/\S+|\s+/gu)||[];
        for(const token of tokens){
          const next=runs(token,style);
          if(measured(next,size)>width){
            if(row.length){out.push(row);row=[];}
            for(const{segment}of grapheme.segment(token)){
              const unit=runs(segment,style),candidate=merge(row,unit);
              if(measured(candidate,size)>width){if(!row.length)throw Error('A character exceeds available PDF width.');out.push(row);row=[];}
              row=merge(row,unit);
            }
          }else{
            const candidate=merge(row,next);
            if(row.length&&measured(candidate,size)>width){out.push(row);row=next;}
            else row=candidate;
          }
        }
        out.push(row);
      }
      return out;
    }
    function draw(row,x,y,max,size,color){
      doc.fillColor(color).fontSize(size);
      // Measurements of combined runs include shaping and kerning.
      // Extremely small float overflow is resolved by a microscopic scale.
      const w=measured(row,size),actual=size*Math.min(1,max/Math.max(1,w));
      doc.fontSize(actual);
      for(const run of row){
        doc._font=run.font;
        const length=doc.widthOfString(run.text);
        doc.markContent('Span',{actual:run.text});
        doc.text(run.text,x,y,{lineBreak:false});
        doc.endMarkedContent();
        x+=length;
      }
    }
    const margin=profile.margin,top=60,bottom=doc.page.height-55,width=doc.page.width-margin*2,pageBody=bottom-top;
    let y=top;
    function paintPaper(){
      if(P.paper&&P.paper.toUpperCase()!=='#FFFFFF')doc.save().rect(0,0,doc.page.width,doc.page.height).fill(P.paper).restore();
    }
    paintPaper();
    function next(){doc.addPage();paintPaper();y=top;}
    function ensure(height){if(y+height>bottom&&y>top)next();}
    function textBlock(text,size,style='body',opts={}){
      const step=opts.step||Math.ceil(size*1.38),indent=opts.indent||0,lineWidth=width-indent;
      const content=style==='code'?text:String(text).replace(/\n\s*\n(?:\s*\n)+/g,'\n\n').trim();
      const rows=wrap(content,lineWidth,size,style);
      for(let i=0;i<rows.length;i++){
        // Keep at least two lines together at the start/end of multi-line
        // prose where possible instead of stranding a single line on a page.
        if(rows.length>1&&(i===0||i===rows.length-2))ensure(step*2);
        else ensure(step);
        draw(rows[i],margin+indent,y,lineWidth,size,opts.color||P.ink);y+=step;
      }
      y+=opts.gap??6;
    }
    function codeBlock(text,language){
      const size=profile.code,step=profile.codeStep,pad=profile.codePad,head=19;
      const rows=wrap(text,width-2*pad,size,'code');
      const fixed=head+2*pad;
      // Keep short and medium examples (<= 55% of page body) intact when
      // they fit cleanly on one page; longer examples break with >=3 lines each side.
      const short=(fixed+rows.length*step)<=pageBody*0.55;
      let cursor=0;
      while(cursor<rows.length){
        const remaining=rows.length-cursor;
        ensure(fixed+Math.min(remaining,short?remaining:3)*step);
        let count=Math.min(remaining,Math.floor((bottom-y-fixed)/step));
        if(count<1){next();continue;}
        if(count<remaining){
          if(remaining-count<3&&count>5)count=remaining-3;
          // Prefer an actual blank source row near the page boundary.
          for(let i=count;i>=Math.max(3,count-4);i--){
            if(rows[cursor+i-1].every(run=>!run.text.trim())&&remaining-i>=3){count=i;break;}
          }
        }
        const height=head+count*step+2*pad;
        doc.roundedRect(margin,y,width,height,5).fillAndStroke(P.code,P.rule);
        const label=(language||'Code').toUpperCase()+(cursor?' · CONTINUED':'');
        draw(runs(label,'bold'),margin+pad,y+6,width-2*pad,8,P.muted);
        for(let i=0;i<count;i++)draw(rows[cursor+i],margin+pad,y+head+pad+i*step,width-2*pad,size,P.codeInk);
        cursor+=count;y+=height+8;if(cursor<rows.length)next();
      }
    }
    function diagramBlock(diagram){
      const title=String(diagram.title||'Process'),nodeWidth=Math.min(width-42,428),nodeX=margin+(width-nodeWidth)/2;
      const label=()=>textBlock(title,11.5,'bold',{gap:7,color:P.heading,step:16});
      const rows=(diagram.steps||[]).map(step=>wrap(step,nodeWidth-54,10.6,'body'));
      const height=row=>Math.max(profile.diagramMin,row.length*profile.bodyStep+16);
      const labelHeight=wrap(title,width,11.5,'bold').length*16+7;
      const overall=labelHeight+rows.reduce((sum,row,i)=>sum+height(row)+(i?profile.diagramGap:0),0);
      // Keep compact diagrams together, but start longer diagrams when two
      // complete nodes fit rather than leaving half an empty page.
      const firstTwo=labelHeight+(rows[0]?height(rows[0]):0)+(rows[1]?height(rows[1])+profile.diagramGap:0);
      ensure(overall<=pageBody*0.36?overall:firstTwo);label();
      rows.forEach((row,index)=>{
        const h=height(row),connector=index?profile.diagramGap:0;
        if(y+h+connector>bottom){next();textBlock(title+' (continued)',11.5,'bold',{step:16,gap:7,color:P.heading});}
        else if(index){
          const cx=nodeX+nodeWidth/2,tip=profile.diagramGap-4;
          doc.moveTo(cx,y).lineTo(cx,y+tip).lineWidth(1.3).stroke(P.muted);
          doc.moveTo(cx-3.5,y+tip-4).lineTo(cx,y+tip).lineTo(cx+3.5,y+tip-4).stroke(P.muted);y+=profile.diagramGap;
        }
        doc.roundedRect(nodeX,y,nodeWidth,h,6).fillAndStroke(P.stripe,P.rule);
        doc.circle(nodeX+20,y+h/2,12).fill(P.heading);
        const n=runs(String(index+1),'bold');
        draw(n,nodeX+20-measured(n,9.5)/2,y+h/2-6,nodeWidth,9.5,P.onDark||P.white);
        row.forEach((line,k)=>draw(line,nodeX+40,y+(h-row.length*profile.bodyStep)/2+k*profile.bodyStep,nodeWidth-54,10.6,P.ink));y+=h;
      });
      y+=11;
    }
    function tableMetrics(table){
      const pad=6,size=profile.table,step=profile.tableStep,cols=table.headers.length;
      const min=Math.min(60,width/cols),remaining=width-cols*min;
      const weight=table.headers.map((h,i)=>Math.max(5,Math.min(38,Math.max(display(h).length,...table.rows.slice(0,30).map(row=>display(row[i]).length)))));
      const sum=weight.reduce((a,b)=>a+b,0),widths=weight.map(w=>min+remaining*w/sum);
      const cells=(values,style)=>values.map((v,i)=>wrap(display(v),widths[i]-2*pad,size,style));
      const rowHeight=row=>Math.max(1,...row.map(c=>c.length));
      const head=cells(table.headers,'bold'),headRows=rowHeight(head),headHeight=headRows*step+2*pad;
      if(headHeight+step+2*pad>pageBody)throw Error('PDF column headings exceed a page.');
      const firstHeight=table.rows.length?rowHeight(cells(table.rows[0],'body'))*step+2*pad:0;
      const keep=headHeight+(firstHeight+headHeight<=pageBody?firstHeight:step+2*pad);
      return {pad,size,step,widths,cells,rowHeight,head,headRows,keep};
    }
    function tableBlock(table){
      const {pad,size,step,widths,cells,rowHeight,head,headRows,keep}=tableMetrics(table);
      function band(row,offset,count,kind){
        const height=count*step+2*pad;
        let x=margin;
        row.forEach((column,i)=>{
          const fill=kind==='head'?P.heading:kind==='alt'?P.stripe:(P.surface||P.white);
          doc.rect(x,y,widths[i],height).fillAndStroke(fill,P.rule);
          for(let k=0;k<count;k++)if(column[offset+k])draw(column[offset+k],x+pad,y+pad+k*step,widths[i]-2*pad,size,kind==='head'?(P.onDark||P.white):P.ink);
          x+=widths[i];
        });
        y+=height;
      }
      const printHead=()=>band(head,0,headRows,'head');
      const headHeight=headRows*step+2*pad;
      ensure(keep);printHead();
      table.rows.forEach((values,index)=>{
        const row=cells(values,'body'),height=rowHeight(row);let offset=0;
        while(offset<height){
          let available=Math.floor((bottom-y-2*pad)/step);
          // Keep ordinary rows intact when they fit on a fresh page.
          if(available<1||(offset===0&&height>available&&height*step+2*pad+headHeight<=bottom-top)){next();printHead();available=Math.floor((bottom-y-2*pad)/step);}
          const count=Math.min(height-offset,available);
          if(count<1)throw Error('PDF table row could not paginate.');
          band(row,offset,count,index%2?'alt':'normal');offset+=count;
        }
      });
      y+=12;
    }
    textBlock(plan.title,25,'bold',{step:30,gap:13,color:P.heading});
    doc.moveTo(margin,y).lineTo(margin+width,y).lineWidth(1.1).stroke(P.rule);y+=15;
    for(const section of plan.sections){
      // New plans use data-only ordered content blocks. Legacy plans retain
      // their documented category order and fenced paragraph compatibility.
      const blocks=section.blocks||[
        ...paragraphBlocks(section.paragraphs),
        ...(section.codeBlocks||[]).flatMap(b=>typeof b==='string'?[{kind:'code',text:b,language:'Code'}]:typeof b?.code==='string'||typeof b?.text==='string'?[{kind:'code',text:b.code??b.text,language:b.language}]:[]),
        ...(section.bullets||[]).map(text=>({kind:'bullet',text})),
        ...(section.tables||[]).map(table=>({kind:'table',...table})),
        ...(section.diagrams||[]).map(diagram=>({kind:'diagram',...diagram}))
      ];
      // Keep the heading with the real beginning of its first block.
      // The fixed lookahead is deliberate for long blocks that can paginate.
      const first=blocks[0],headingHeight=wrap(section.heading,width,15,'bold').length*20+6;
      let firstHeight=profile.bodyStep*2;
      if(first?.kind==='code'){
        const rows=wrap(first.text,width-2*profile.codePad,profile.code,'code').length;
        const height=19+2*profile.codePad+rows*profile.codeStep;
        firstHeight=height<=pageBody*.55?height:19+2*profile.codePad+Math.min(3,rows)*profile.codeStep;
      }else if(first?.kind==='bullet'){
        const rows=wrap(first.text,width-15,profile.body,'body').length,full=rows*profile.bodyStep;
        firstHeight=full<=pageBody*.25?full:Math.min(2,rows)*profile.bodyStep;
      }else if(first?.kind==='diagram'){
        const steps=(first.steps||[]).map(step=>wrap(step,Math.min(width-42,428)-54,10.6,'body'));
        const h=row=>Math.max(profile.diagramMin,row.length*profile.bodyStep+16);
        const titleHeight=wrap(first.title,width,11.5,'bold').length*16+7;
        const total=titleHeight+steps.reduce((n,row,i)=>n+h(row)+(i?profile.diagramGap:0),0);
        firstHeight=total<=pageBody*.36?total:titleHeight+(steps[0]?h(steps[0]):0)+(steps[1]?h(steps[1])+profile.diagramGap:0);
      }else if(first?.kind==='table')firstHeight=tableMetrics(first).keep;
      ensure(Math.min(headingHeight+firstHeight,pageBody));
      textBlock(section.heading,15,'bold',{step:20,gap:6,color:P.heading});
      for(const b of blocks){
        if(b.kind==='code')codeBlock(b.text,b.language);
        else if(b.kind==='prose')textBlock(b.text,profile.body,'body',{step:profile.bodyStep,gap:profile.proseGap});
        else if(b.kind==='table')tableBlock(b);
        else if(b.kind==='diagram')diagramBlock(b);
        else if(b.kind==='bullet'){
          const rows=wrap(b.text,width-15,profile.body,'body'),step=profile.bodyStep;
          // Ordinary bullets stay whole; exceptionally long ones break with
          // at least two lines at the start and end, like prose paragraphs.
          if(rows.length*step<=pageBody*.25)ensure(rows.length*step);
          for(let j=0;j<rows.length;j++){
            ensure(rows.length>1&&(j===0||j===rows.length-2)?step*2:step);
            if(j===0)doc.circle(margin+4,y+7,2).fill(P.heading);
            draw(rows[j],margin+15,y,width-15,profile.body,P.ink);y+=step;
          }y+=profile.bulletGap;
        }
      }
      y+=8;
    }
    // Headers and numbered footers are laid into reserved whitespace after
    // final pagination. They never consume body flow or spawn blank pages.
    const range=doc.bufferedPageRange(),lastFill=Math.min(1,Math.max(0,(y-top)/pageBody));
    const header=String(plan.title).replace(/\s+/g,' ').trim();
    const wrappedHeader=header?wrap(header,width,9,'bold'):[[]];
    let headerLabel=wrappedHeader[0]||[];
    if(wrappedHeader.length>1){
      let ellipsis;try{ellipsis=runs('…','bold');}catch{ellipsis=runs('...','bold');}
      const clusters=[...grapheme.segment(headerLabel.map(r=>r.text).join(''))].map(s=>s.segment);
      while(clusters.length&&/^\s+$/u.test(clusters.at(-1)))clusters.pop();
      while(clusters.length&&measured(merge(runs(clusters.join(''),'bold'),ellipsis),9)>width){
        clusters.pop();
        while(clusters.length&&/^\s+$/u.test(clusters.at(-1)))clusters.pop();
      }
      headerLabel=clusters.length?merge(runs(clusters.join(''),'bold'),ellipsis):measured(ellipsis,9)<=width?ellipsis:[];
    }
    for(let i=range.start;i<range.start+range.count;i++){
      doc.switchToPage(i);
      draw(headerLabel,margin,25,width,9,P.muted);
      doc.moveTo(margin,42).lineTo(margin+width,42).lineWidth(.65).stroke(P.rule);
      const h=doc.page.height;
      doc.moveTo(margin,h-42).lineTo(margin+width,h-42).lineWidth(.65).stroke(P.rule);
      const pageLabel=runs(String(i-range.start+1)+' / '+range.count,'body');
      draw(pageLabel,margin+width-measured(pageLabel,9),h-31,width,9,P.muted);
    }
    doc.end();return {bytes:await output,pages:range.count,lastFill,profile:profile.name};
  }catch(err){doc.destroy(err);await output.catch(()=>{});throw err;}
}
module.exports={renderPdf,renderPdfWithMeta,paragraphBlocks};