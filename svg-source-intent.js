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
  // SVG-like code is still source when recovery prose, a broken fence or an
  // XML declaration comes before its root. Inspect the first real markup tag;
  // ordinary HTML/XML documents containing a nested SVG stay ordinary code.
  function isStandaloneSvgSource(value){
    if(typeof value!=='string')return false;
    const markup=value.replace(/<!--(?:(?!--)[\s\S])*-->|<\?[^?]*\?>/g,'');
    const first=/<\s*(?:!DOCTYPE\s+([A-Za-z_][\w:.-]*)|([A-Za-z_][\w:.-]*))(?=[\s/>"'=]|$)/i.exec(markup);
    if(!first)return false;
    const root=(first[1]||first[2]).toLowerCase().split(':').at(-1);
    if(root==='svg')return true;
    // If recovery prose before a broken <svg> includes angle-bracket tokens
    // (e.g. <note>), still treat it as SVG source unless it is a real HTML doc.
    if(root==='html')return false;
    return /<\s*svg\b/i.test(markup);
  }
  // Safe plain-text placeholder while Markdown's lazy bundle loads; never briefly
  // expose model SVG just because the renderer isn't ready yet.
  function mayContainVector(value){
    return typeof value==='string'&&/(?:^|\n) {0,3}(?:```+|~~~+)\s*(?:flow-svg|svg|mermaid)\b|<\s*svg\b/i.test(value);
  }
  return {wantsSvgSource:value=>wantsDiagramSource(value,'svg'),wantsMermaidSource:value=>wantsDiagramSource(value,'mermaid'),mayContainVector,isStandaloneSvgSource};
});
