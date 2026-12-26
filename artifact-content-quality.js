'use strict';
// Structural quality checks, not a fact checker. Repetition is measured on
// substantive prose only; intentionally repeated code, labels and tables
// retain their exact native content and existing schema contracts.
const segmenter=new Intl.Segmenter(undefined,{granularity:'word'});
const words=text=>[...segmenter.segment(text)].filter(x=>x.isWordLike).map(x=>x.segment.toLocaleLowerCase());
const placeholder=/^(?:\s*(?:lorem ipsum(?:\s+dolor sit amet)?|(?:\[|<)?(?:insert|add|replace with)\s+(?:your\s+)?(?:text|content|details|example|image|chart|title)(?:\s+here)?(?:\]|>)?|content\s+(?:pending|to be added)|placeholder|tbd|todo)\s*[.!:]?\s*)$/iu;
function substantiveUnits(plan,format){
  if(format==='pptx')return plan.slides.flatMap(s=>[s.title,s.body,...(s.bullets||[]),s.notes].filter(x=>typeof x==='string'&&x.trim()));
  if(format==='pdf'||format==='docx')return plan.sections.flatMap(s=>[s.heading,...(s.blocks?s.blocks.filter(b=>['prose','bullet'].includes(b.kind)).map(b=>b.text):[...(s.paragraphs||[]),...(s.bullets||[])])].filter(x=>typeof x==='string'&&x.trim()));
  return [];
}
function contentQuality(plan,format){
  const units=substantiveUnits(plan,format);
  if(units.some(text=>placeholder.test(text)))return {ok:false,reason:'placeholder'};
  const long=units.map(t=>words(t)).filter(tokens=>tokens.length>=12);
  const signatures=new Map();
  for(const tokens of long){
    // Sequentially renumbered otherwise identical prose is not new coverage.
    const signature=tokens.map(w=>/^\p{N}+$/u.test(w)?'#':w).join(' ');
    signatures.set(signature,(signatures.get(signature)||0)+1);
  }
  const duplicateCount=[...signatures.values()].reduce((n,count)=>n+Math.max(0,count-1),0);
  if(long.length>=4&&duplicateCount>=3&&duplicateCount/long.length>=.45)return {ok:false,reason:'repeated_prose'};
  // Detect a paragraph mechanically repeated internally to meet word budgets.
  for(const tokens of long){
    if(tokens.length<48)continue;
    const seen=new Set();let count=0;
    for(let i=0;i+7<tokens.length;i++){
      const gram=tokens.slice(i,i+8).map(w=>/^\p{N}+$/u.test(w)?'#':w).join(' ');count++;seen.add(gram);
    }
    if(count>=40&&seen.size/count<.38)return {ok:false,reason:'repeated_prose'};
  }
  if(format==='pptx'){
    const nonTitle=plan.slides.filter(s=>s.body?.trim()||s.bullets?.some(x=>x.trim())||s.visual||s.notes?.trim());
    if(plan.slides.length>=5&&nonTitle.length<plan.slides.length-2)return {ok:false,reason:'empty_slides'};
    const bodies=plan.slides.map(s=>words([s.body,...(s.bullets||[])].filter(Boolean).join(' '))).filter(xs=>xs.length>=5);
    const distinct=new Set(bodies.map(xs=>xs.map(w=>/^\p{N}+$/u.test(w)?'#':w).join(' ')));
    if(bodies.length>=4&&bodies.length-distinct.size>=3&&distinct.size/bodies.length<.55)return {ok:false,reason:'repeated_slides'};
  }
  return {ok:true};
}
// Direct affirmative deliverable clauses only; topic words, quotations and
// optional examples do not silently become mandatory structural elements.
function explicitStructures(prompt){
  const clean=String(prompt||'').replace(/```[\s\S]*?(?:```|$)|^\s*>.*$/gm,' ');
  const required=new Set();
  for(const clause of clean.split(/[.!?\n;]/)){
    if(/\b(?:do not|don't|without|avoid|omit|never|optional|if useful|where appropriate)\b/i.test(clause))continue;
    const match=clause.match(/\b(?:include|add|provide|finish with|end with|contain)\s+(.+)$/i);if(!match)continue;
    const body=match[1];
    if(/\b(?:comparison\s+)?tables?\b/i.test(body))required.add('table');
    if(/\b(?:code\s+(?:block|example|sample|snippet)s?|(?:runnable|working)\s+example)s?\b/i.test(body))required.add('code');
    if(/\b(?:native\s+)?(?:diagram|flowchart)s?\b/i.test(body))required.add('diagram');
  }
  return required;
}
function hasRequiredStructures(plan,format,prompt){
  const required=explicitStructures(prompt);if(!required.size)return true;
  const found=new Set();
  if(format==='pdf')for(const section of plan.sections){
    for(const block of section.blocks||[])found.add(block.kind);
    if(section.tables?.length)found.add('table');if(section.diagrams?.length)found.add('diagram');
    if(section.paragraphs?.some(text=>/^\s*```[\s\S]*?```\s*$/m.test(text)))found.add('code');
  }
  if(format==='pptx')for(const slide of plan.slides){
    if(slide.visual?.kind==='table'||slide.visual?.kind==='code')found.add(slide.visual.kind);
    if(['hierarchy','process','canvas'].includes(slide.visual?.kind))found.add('diagram');
    if(/```[^\n]*\n[\s\S]+?```/.test(slide.notes||''))found.add('code');
  }
  return [...required].every(kind=>found.has(kind));
}
module.exports={contentQuality,hasRequiredStructures};
