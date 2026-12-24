'use strict';
// Infer only an explicit affirmative output count. Source descriptions,
// approximate counts, alternatives and competing exact clauses stay unknown.
const COUNT_NAMES=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty'];
const TOKEN='(?:\\d{1,3}|'+COUNT_NAMES.join('|')+')';
const NOUN='(?:worksheets?|sheets?|tabs?)';
const alt=new RegExp('\\b'+TOKEN+'(?:\\s+'+NOUN+')?\\s+(?:or|to|through|and/or)\\s+'+TOKEN+'\\s+'+NOUN+'\\b','i');
const additive=new RegExp('\\b(?:another|additional|extra|plus|and another)\\s+'+TOKEN+'\\s+'+NOUN+'\\b|\\b'+TOKEN+'\\s+(?:additional|extra)\\s+'+NOUN+'\\b','i');
const range=new RegExp('\\b'+TOKEN+'\\s*[-–]\\s*'+TOKEN+'\\s+'+NOUN+'\\b','i');
const nounCount=new RegExp('\\b(?:with|containing|include(?:s)?|comprising|consist(?:ing|s)? of|create|make|build|generate|produce|want|need|return|deliver|have|exactly)\\s+(?:exactly\\s+|a total of\\s+)?('+TOKEN+')\\s+'+NOUN+'\\b','gi');
const hyphenCount=new RegExp('\\b('+TOKEN+')[ -](?:sheet|worksheet|tab)\\s+(?:(?:excel|xlsx)\\s+)?(?:workbook|spreadsheet|file|tracker|dashboard|report|template)\\b','gi');
function asNumber(v){return COUNT_NAMES.includes(v.toLowerCase())?COUNT_NAMES.indexOf(v.toLowerCase()):Number(v);}
function inSource(text,index){
 const prefix=text.slice(0,index).split(/[.!?;\n]/).at(-1)||'';
 const verbs=[...prefix.matchAll(/\b(?:from|based on|using|read|retrieve|inspect|existing|source|create|make|build|generate|produce|want|need|return|deliver|include|output)\b/gi)];
 return !!verbs.length&&/^(?:from|based on|using|read|retrieve|inspect|existing|source)$/i.test(verbs.at(-1)[0]);
}
function requestedWorkbookSheetCount(prompt){
 const text=String(prompt||'').replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|"[^"\r\n]*"|\u201c[^\u201d\r\n]*\u201d|^\s*>.*$/gm,v=>' '.repeat(v.length));
 if(alt.test(text)||range.test(text)||additive.test(text))return null;
 const counts=new Set();
 for(const expression of [nounCount,hyphenCount]){
  for(const m of text.matchAll(expression)){
   const preceding=text.slice(Math.max(0,m.index-35),m.index);
   if(/\b(?:not|never|without|do not|don't|at least|at most|up to|around|approximately|no more than)\s*$/i.test(preceding))continue;
   if(inSource(text,m.index)&&!/^(?:create|make|build|generate|produce|want|need|return|deliver|include|have)\b/i.test(m[0]))continue;
   counts.add(asNumber(m[1]));
  }
 }
 return counts.size===1?[...counts][0]:null;
}
module.exports={requestedWorkbookSheetCount};
