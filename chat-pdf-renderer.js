'use strict';

// Deterministic, data-only PDF layout. Adapted from the reviewed Anthropic PDF
// skill's paginated-document/legibility/verification guidance. Fonts are fixed
// Windows system fonts; model data cannot name paths, scripts, or resources.
const path=require('node:path');
const PDFDocument=require('pdfkit');
const P={ink:'#243447',heading:'#163553',muted:'#52667A',rule:'#DCE5EE',code:'#EFF4F8',codeInk:'#1C3850',stripe:'#F4F7FA',white:'#FFFFFF'};
const display=value=>value===null?'':String(value);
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

async function renderPdf(plan,{maxBytes=12*1024*1024}={}){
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
    const margin=49,top=60,bottom=doc.page.height-55,width=doc.page.width-margin*2;
    let y=top;
    function next(){doc.addPage();y=top;}
    function ensure(height){if(y+height>bottom&&y>top)next();}
    function textBlock(text,size,style='body',opts={}){
      const step=opts.step||Math.ceil(size*1.38),indent=opts.indent||0,lineWidth=width-indent;
      const rows=wrap(text,lineWidth,size,style);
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
      const size=9.2,step=13,pad=10,head=19;
      const rows=wrap(text,width-2*pad,size,'code');
      let cursor=0;
      while(cursor<rows.length){
        ensure(head+step+2*pad);
        let count=Math.min(rows.length-cursor,Math.floor((bottom-y-head-2*pad)/step));
        if(count<1){next();continue;}
        if(rows.length-cursor-count===1&&count>2)count--;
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
      const height=row=>Math.max(40,row.length*15+16);
      const overall=23+rows.reduce((sum,row,i)=>sum+height(row)+(i?18:0),0);
      // Keep short diagrams together. Longer ones break only between nodes.
      ensure(Math.min(overall,bottom-top));label();
      rows.forEach((row,index)=>{
        const h=height(row),connector=index?18:0;
        if(y+h+connector>bottom){next();textBlock(title+' (continued)',11.5,'bold',{step:16,gap:7,color:P.heading});}
        else if(index){
          const cx=nodeX+nodeWidth/2;
          doc.moveTo(cx,y).lineTo(cx,y+14).lineWidth(1.3).stroke(P.muted);
          doc.moveTo(cx-3.5,y+10).lineTo(cx,y+14).lineTo(cx+3.5,y+10).stroke(P.muted);y+=18;
        }
        doc.roundedRect(nodeX,y,nodeWidth,h,6).fillAndStroke(P.stripe,P.rule);
        doc.circle(nodeX+20,y+h/2,12).fill(P.heading);
        const n=runs(String(index+1),'bold');
        draw(n,nodeX+20-measured(n,9.5)/2,y+h/2-6,nodeWidth,9.5,P.white);
        row.forEach((line,k)=>draw(line,nodeX+40,y+(h-row.length*15)/2+k*15,nodeWidth-54,10.6,P.ink));y+=h;
      });
      y+=11;
    }
    function tableBlock(table){
      const pad=6,size=9.2,step=13,cols=table.headers.length;
      const min=Math.min(60,width/cols),remaining=width-cols*min;
      const weight=table.headers.map((h,i)=>Math.max(5,Math.min(38,Math.max(display(h).length,...table.rows.slice(0,30).map(row=>display(row[i]).length)))));
      const sum=weight.reduce((a,b)=>a+b,0),widths=weight.map(w=>min+remaining*w/sum);
      const cells=(values,style)=>values.map((v,i)=>wrap(display(v),widths[i]-2*pad,size,style));
      const rowHeight=row=>Math.max(1,...row.map(c=>c.length));
      const head=cells(table.headers,'bold'),headRows=rowHeight(head),headHeight=headRows*step+2*pad;
      if(headHeight+step+2*pad>bottom-top)throw Error('PDF column headings exceed a page.');
      function band(row,offset,count,kind){
        const height=count*step+2*pad;
        let x=margin;
        row.forEach((column,i)=>{
          const fill=kind==='head'?P.heading:kind==='alt'?P.stripe:P.white;
          doc.rect(x,y,widths[i],height).fillAndStroke(fill,P.rule);
          for(let k=0;k<count;k++)if(column[offset+k])draw(column[offset+k],x+pad,y+pad+k*step,widths[i]-2*pad,size,kind==='head'?P.white:P.ink);
          x+=widths[i];
        });
        y+=height;
      }
      const printHead=()=>band(head,0,headRows,'head');
      ensure(headHeight+step+2*pad);printHead();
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
      const headingRows=wrap(section.heading,width,15,'bold');
      ensure(Math.min(headingRows.length*20+44,bottom-top));
      textBlock(section.heading,15,'bold',{step:20,gap:6,color:P.heading});
      // New plans use data-only ordered content blocks. Legacy plans retain
      // their documented category order and fenced paragraph compatibility.
      const blocks=section.blocks||[
        ...paragraphBlocks(section.paragraphs),
        ...(section.codeBlocks||[]).flatMap(b=>typeof b==='string'?[{kind:'code',text:b,language:'Code'}]:typeof b?.code==='string'||typeof b?.text==='string'?[{kind:'code',text:b.code??b.text,language:b.language}]:[]),
        ...(section.bullets||[]).map(text=>({kind:'bullet',text})),
        ...(section.tables||[]).map(table=>({kind:'table',...table})),
        ...(section.diagrams||[]).map(diagram=>({kind:'diagram',...diagram}))
      ];
      for(const b of blocks){
        if(b.kind==='code')codeBlock(b.text,b.language);
        else if(b.kind==='prose')textBlock(b.text,10.8,'body',{step:15,gap:6});
        else if(b.kind==='table')tableBlock(b);
        else if(b.kind==='diagram')diagramBlock(b);
        else if(b.kind==='bullet'){
          const rows=wrap(b.text,width-15,10.8,'body');
          for(let j=0;j<rows.length;j++){
            ensure(15);if(j===0)doc.circle(margin+4,y+7,2).fill(P.heading);
            draw(rows[j],margin+15,y,width-15,10.8,P.ink);y+=15;
          }y+=3;
        }
      }
      y+=8;
    }
    // Headers and numbered footers are laid into reserved whitespace after
    // final pagination. They never consume body flow or spawn blank pages.
    const range=doc.bufferedPageRange();
    for(let i=range.start;i<range.start+range.count;i++){
      doc.switchToPage(i);
      const header=String(plan.title).replace(/\s+/g,' ').trim();
      const label=wrap(header,width,9,'bold')[0]||[];
      draw(label,margin,25,width,9,P.muted);
      doc.moveTo(margin,42).lineTo(margin+width,42).lineWidth(.65).stroke(P.rule);
      const h=doc.page.height;
      doc.moveTo(margin,h-42).lineTo(margin+width,h-42).lineWidth(.65).stroke(P.rule);
      const pageLabel=runs(String(i-range.start+1)+' / '+range.count,'body');
      draw(pageLabel,margin+width-measured(pageLabel,9),h-31,width,9,P.muted);
    }
    doc.end();return await output;
  }catch(err){doc.destroy(err);await output.catch(()=>{});throw err;}
}
module.exports={renderPdf,paragraphBlocks};