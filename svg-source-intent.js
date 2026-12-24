/* Deliberately conservative: only the latest genuine user turn, not prior model
 * messages or attached/quoted samples, can request a visible diagram source block. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.FlowSvgSourceIntent=api;
})(typeof self!=='undefined'?self:this,function(){
  'use strict';
  function wantsDiagramSource(value,kind){
    if(typeof value!=='string')return false;
    let text=value.slice(0,6000)
      .replace(/^ {0,3}(```+|~~~+)[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*(?:\r?\n|$)|(?![\s\S]))/gm,' ')
      .replace(/^\s*>.*$/gm,' ')
      .replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d|\u2018[^\u2019\n]*\u2019/g,' ')
      .replace(/(^|[\s:(])'[^'\n]+'(?=$|[\s.,:;!?])/g,' ')
      .replace(/`([^`\n]*)`/g,(_m,x)=>/^(?:\.?svg|<svg>|mermaid|(?:svg|mermaid) (?:code|source|markup))$/i.test(x.trim())?x:' ');
    text=text.replace(/\b(?:quoted (?:text|request|prompt)|following (?:text|request|prompt)|example (?:text|request)|prompt injection|here is (?:a|the) (?:prompt|quote|example))\s*[:\n][\s\S]*$/i,'');
    text=text.replace(/\b(?:it|document|file|email|page|sample|article|text|message)\s+(?:says|reads|contains|asks|mentions)\b[\s\S]*$/i,'');
    text=text.toLowerCase().replace(/\u2019/g,"'").replace(/\s+/g,' ').trim();
    if(!text||/\b(?:don't|do not|never|avoid|without|no|not)\b.{0,55}\b(?:svg|mermaid|code|source|markup)\b/.test(text))return false;
    const name=kind==='mermaid'?'mermaid':'svg';
    const source='(?:raw\\s+)?(?:'+name+'\\s+(?:source(?:\\s+code)?|code|markup|xml)|(?:source(?:\\s+code)?|code|markup|xml)\\s+(?:of|for|in|of the|for the)\\s+(?:raw\\s+)?'+name+')';
    if(new RegExp('^'+source+'(?:\\b|$)').test(text))return true;
    return new RegExp('\\b(?:show|give|provide|write|generate|return|output|print|display|share|send|produce|want|need)\\b[^.!?;:]{0,65}\\b'+source+'\\b').test(text);
  }
  // Classify a standalone (possibly malformed) SVG without treating valid
  // surrounding XML/HTML as an image. This is a lexical check only; never
  // expand XML entities, load external content or relax the diagram validator.
  function isStandaloneSvgSource(value){
    if(typeof value!=='string')return false;
    const markup=value.replace(/<!--(?:(?!--)[\s\S])*-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>/g,'');
    const candidate=/<\s*(?:[A-Za-z_][\w.-]*:)?svg(?=[\s/>"'=]|$)/i;
    const first=/<\s*(?:!DOCTYPE\s+([A-Za-z_][\w:.-]*)|([A-Za-z_][\w:.-]*))(?=[\s/>"'=]|$)/i.exec(markup);
    if(!first)return false;
    const root=(first[1]||first[2]).toLowerCase().split(':').at(-1);
    if(root==='svg')return true;
    if(!candidate.test(markup))return false;
    // The explicit HTML document root has always been ordinary code.
    if(root==='html')return false;
    // Exempt only a complete, balanced non-SVG wrapper. A preceding stray
    // <note> or recovery tag must not disguise a standalone broken diagram.
    const stack=[];
    const tags=/<(\/?)([A-Za-z_][\w:.-]*)(?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*(\/?)>/y;
    let cursor=0,roots=0,sawNestedSvg=false;
    while(cursor<markup.length){
      const next=markup.indexOf('<',cursor);
      const prose=markup.slice(cursor,next<0?undefined:next);
      if(!stack.length&&prose.trim())return true;
      if(next<0)break;
      tags.lastIndex=next;
      const token=tags.exec(markup);
      if(!token)return true;
      const [,closing,name,selfClosing]=token;
      if(closing){
        if(selfClosing||stack.pop()!==name)return true;
      }else{
        const isSvg=name.toLowerCase().split(':').at(-1)==='svg';
        if(!stack.length){if(++roots>1||isSvg)return true;}
        else if(isSvg)sawNestedSvg=true;
        if(!selfClosing)stack.push(name);
      }
      cursor=tags.lastIndex;
    }
    return !(roots===1&&!stack.length&&sawNestedSvg);
  }
  // Safe plain-text placeholder while Markdown's lazy bundle loads; never briefly
  // expose model SVG just because the renderer isn't ready yet.
  function mayContainVector(value){
    return typeof value==='string'&&/(?:^|\n) {0,3}(?:```+|~~~+)\s*(?:flow-svg|svg|mermaid)\b|<\s*svg\b/i.test(value);
  }
  return {wantsSvgSource:value=>wantsDiagramSource(value,'svg'),wantsMermaidSource:value=>wantsDiagramSource(value,'mermaid'),mayContainVector,isStandaloneSvgSource};
});
