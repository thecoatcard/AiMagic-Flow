'use strict';
// Immutable local requirements derived from the user-authored request after
// artifact routing. This module creates no permissions or tool declarations.
const {createHash}=require('node:crypto');
const {explicitArtifactTheme,pdfStyle,explicitArtifactPalette,explicitPresentationStyle,themedFormat}=require('./chat-artifact-palettes');
const {requestedWorkbookSheetCount}=require('./chat-xlsx-sheet-count');
const VERSION=1;
const units=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
const tens=['twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
const number='(?:\\d{1,6}|'+tens.map(t=>t+'(?:[- ](?:'+units.slice(1,10).join('|')+'))?').join('|')+'|'+units.join('|')+'|one hundred)';
function count(value){
 if(/^\d+$/.test(value))return Number(value);
 if(value==='one hundred')return 100;
 const parts=value.split(/[- ]/),m=tens.indexOf(parts[0]);return m>=0?(m+2)*10+(parts.length===2?units.indexOf(parts[1]):0):units.indexOf(value);
}
const mask=text=>String(text||'').replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>.*$/gm,' ').replace(/\b(?:titled|named|called|entitled)\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|\u201c[^\u201d\r\n]*\u201d)/gi,' ');
function quantity(prompt,unit,maximum){
 const text=mask(prompt).toLowerCase();
 // Match actual quantity expressions, not "page 5", "sheet 2", quoted titles,
 // per-part allocations, source-only lengths or hypothetical examples.
 const expression=new RegExp('\\b('+number+')(?:\\s*(?:[-\\u2013\\u2014]|to)\\s*('+number+'))?\\s*(?:[-\\u2013\\u2014]\\s*)?'+unit+'s?\\b','gi');
 const matches=[];
 for(const match of text.matchAll(expression)){
  const before=text.slice(Math.max(0,match.index-90),match.index),after=text.slice(match.index+match[0].length,match.index+match[0].length+85);
  if(/^(?:\s+per\s+|\s+(?:each|of the (?:source|attached|existing)|from the (?:source|attached|existing))\b)/i.test(after))continue;
  if(/\b(?:do not|don't|never|avoid|not|without)\s+(?:create\s+|make\s+|use\s+|include\s+|need\s+)?(?:an?\s+)?$/i.test(before))continue;
  if(/\b(?:attached|existing|original|source|uploaded|input)\s+(?:is\s+|has\s+|an?\s+)?$/i.test(before))continue;
  if(/\b(?:read|summari[sz]e|analy[sz]e|review|extract|compare|from)\s+(?:(?:the|this|that|my|our|your|an?|attached|existing|source|uploaded)\s+)*$/i.test(before))continue;
  const first=count(match[1]),last=match[2]?count(match[2]):first;
  const approximate=/\b(?:around|approximately|about|roughly|approx\.?)\s*$/i.test(before);
  // Directional quantities are meaningful but not a fixed target. Keep the
  // preferred boundary as the target rather than automatically making max-size.
  let kind=match[2]?'range':approximate?'approx':'exact',min=first,max=last;
  if(!match[2]&&/\b(?:at least|no fewer than|minimum(?: of)?)\s*$/i.test(before)){kind='minimum';max=maximum;}
  else if(!match[2]&&/\b(?:at most|up to|no more than|maximum(?: of)?)\s*$/i.test(before)){kind='maximum';min=1;}
  else if(approximate&&!match[2]){const tolerance=Math.max(1,Math.floor(first*.1));min=Math.max(1,first-tolerance);max=Math.min(maximum,first+tolerance);}
  if(first<1||last<first||last>maximum)throw Object.assign(Error('Requested artifact count is outside the supported limit.'),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
  matches.push({unit,kind,min,max,target:Math.floor((first+last)/2)});
 }
 const unique=new Map(matches.map(m=>[JSON.stringify(m),m]));
 if(unique.size>1)throw Object.assign(Error('Conflicting requested artifact counts. Specify one target or an explicit range.'),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
 return unique.size===1?[...unique.values()][0]:null;
}
function freeze(value){
 if(value&&typeof value==='object'&&!Object.isFrozen(value)){Object.values(value).forEach(freeze);Object.freeze(value);}return value;
}
function artifactRequirements({format,prompt,topics=[],exactSlides,source='model'}){
 if(!['pdf','docx','pptx','xlsx','csv','txt','json'].includes(format))throw Error('Unsupported local artifact format.');
 let length=null;
 if(format==='pdf'||format==='docx')length=quantity(prompt,'page',40);
 if(format==='pptx')length=quantity(prompt,'slide',150)|| (Number.isSafeInteger(exactSlides)&&!(/\b(?:not|avoid|never|without|do not|don't)\s+(?:(?:exactly|a|an)\s+)?(?:\d{1,6}|[a-z]+)\s*[- ]?\s*slides?\b/i.test(mask(prompt)))?{unit:'slide',kind:'exact',min:exactSlides,max:exactSlides,target:exactSlides}:null);
 if(format==='xlsx'){const n=requestedWorkbookSheetCount(prompt);if(n!==null)length={unit:'sheet',kind:'exact',min:n,max:n,target:n};}
 const text=mask(prompt);
 const knownTopics=topics.map((label,i)=>{if(typeof label!=='string'||!label.trim()||label.length>200)throw Error('Invalid requested topic.');return {id:'topic-'+(i+1),label,required:true};});
 const style=themedFormat(format)?{theme:explicitArtifactTheme(prompt)||(format==='pdf'?pdfStyle(prompt).theme:null)||null,...(format==='pdf'&&pdfStyle(prompt).paper&&{paper:pdfStyle(prompt).paper}),...(explicitArtifactPalette(prompt)&&{palette:explicitArtifactPalette(prompt)}),...(format==='pptx'&&explicitPresentationStyle(prompt)&&{presentationStyle:explicitPresentationStyle(prompt)})}:null;
 const flags={editable:/\beditable\b/i.test(text),endingCode:/\b(?:finish|end|conclude)\s+(?:it\s+)?with\b[^.!?\n]{0,110}\bcode\s+(?:block|example|sample)\b/i.test(text)};
 const value={version:VERSION,format,length,topics:knownTopics,style,flags,source:typeof source==='string'&&['model','history','public','web','attached','private','app'].includes(source)?source:'model'};
 const digest=createHash('sha256').update(JSON.stringify(value)).digest('hex');
 return freeze({...value,digest});
}
module.exports={VERSION,quantity,artifactRequirements};
