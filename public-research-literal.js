'use strict';
const {createHash}=require('node:crypto');
const {canonicalPublicUrl,isoDay,publicTopicAllowed}=require('./public-research-evidence');
const digest=v=>createHash('sha256').update(v).digest('hex');
const VOID=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const RAW=new Set(['script','style','textarea','xmp','iframe','noembed','noframes']);
const OMIT=new Set(['template','noscript','nav','footer','aside','svg','math','object','canvas','select','button','plaintext']);
const BLOCK=new Set(['main','article','section','div','p','h1','h2','h3','h4','h5','h6','li','ul','ol','blockquote','pre','br','hr','time','header']);
const NAMED={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0',ndash:'\u2013',mdash:'\u2014',rsquo:'\u2019',lsquo:'\u2018',rdquo:'\u201d',ldquo:'\u201c',hellip:'\u2026',copy:'\u00a9',reg:'\u00ae'};
const assert=value=>{if(!value)throw Error('Literal source unavailable');};
function decode(text){
 const result=text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi,(_all,entity)=>{
  if(entity[0]==='#'){const n=entity[1].toLowerCase()==='x'?parseInt(entity.slice(2),16):Number(entity.slice(1));assert(Number.isSafeInteger(n)&&n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff));return String.fromCodePoint(n);}
  assert(Object.hasOwn(NAMED,entity.toLowerCase()));return NAMED[entity.toLowerCase()];
 });
 assert(result.isWellFormed()&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(result));return result;
}
// Strict bounded lexical HTML parser, not a browser. It intentionally denies
// malformed/ambiguous markup, external stylesheets and CSS visibility rules
// rather than claiming computed visibility. No script or resource is executed.
function tokenize(raw){
 const tokens=[];let i=0;
 while(i<raw.length){
  assert(tokens.length<16000);
  if(raw[i]!=='<'){const next=raw.indexOf('<',i),end=next<0?raw.length:next;tokens.push({type:'text',text:decode(raw.slice(i,end))});i=end;continue;}
  if(raw.startsWith('<!--',i)){const end=raw.indexOf('-->',i+4);assert(end>=0);i=end+3;continue;}
  const doc=/^<!doctype\s+html\s*>/i.exec(raw.slice(i,i+64));if(doc){tokens.push({type:'doctype'});i+=doc[0].length;continue;}
  let end=i+1,quote='';for(;end<raw.length&&end-i<=8192;end++){const c=raw[end];if(quote){if(c===quote)quote='';}else if(c==='"'||c==="'")quote=c;else if(c==='>')break;}
  assert(end<raw.length&&raw[end]==='>'&&!quote&&end-i<=8192);
  const tag=raw.slice(i+1,end),closed=/^\/([a-z][a-z0-9:-]*)\s*$/i.exec(tag);
  if(closed){tokens.push({type:'close',name:closed[1].toLowerCase()});i=end+1;continue;}
  const open=/^([a-z][a-z0-9:-]*)([\s\S]*)$/i.exec(tag);assert(open);
  const name=open[1].toLowerCase(),attrs=Object.create(null);let rest=open[2],self=false;
  while(rest.trim()){
   if(/^\s*\/\s*$/.test(rest)){self=true;break;}
   const attr=/^\s+([a-z_:][a-z0-9:._-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/i.exec(rest);assert(attr);
   const key=attr[1].toLowerCase();assert(!Object.hasOwn(attrs,key)&&Object.keys(attrs).length<64);attrs[key]=decode(attr[2]??attr[3]??attr[4]??'');rest=rest.slice(attr[0].length);
  }
  assert(!self||VOID.has(name));tokens.push({type:'open',name,attrs});i=end+1;
  if(RAW.has(name)){
   const close=new RegExp('</'+name+'\\s*>','ig');close.lastIndex=i;const found=close.exec(raw);assert(found);
   tokens.push({type:'raw',name,text:raw.slice(i,found.index)});tokens.push({type:'close',name});i=close.lastIndex;
  }
 }
 return tokens;
}
function invisible(attrs,name){
 if((name==='details'||name==='dialog')&&!Object.hasOwn(attrs,'open'))return true;
 if(Object.hasOwn(attrs,'hidden')||Object.hasOwn(attrs,'inert')||String(attrs['aria-hidden']||'').toLowerCase()==='true')return true;
 const style=(attrs.style||'').toLowerCase().replace(/\s+/g,'');
 // Without a CSS engine no inline styled content is attested visible.
 return style.length>0;
}
function parseLiteralHtml(bytes){
 assert(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=512*1024);
 const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);assert(raw.isWellFormed());
 const stack=[],metadata=new Map();let htmlSeen=false,headSeen=false,bodySeen=false,headClosed=false,bodyClosed=false,htmlClosed=false,title='',titleSeen=false,visibleText='',roots=0;
 const add=(name,value)=>{assert(typeof value==='string'&&value.trim());if(metadata.has(name))assert(metadata.get(name)===value);else metadata.set(name,value);};
 const emit=text=>{visibleText+=text;assert(Buffer.byteLength(visibleText,'utf8')<=11*1024);};
 const separator=()=>{if(visibleText&&!visibleText.endsWith('\n'))emit('\n');};
 for(const token of tokenize(raw)){
  const top=stack.at(-1);
  if(token.type==='doctype'){assert(!htmlSeen);continue;}
  if(token.type==='raw'){
   // CSS can conceal otherwise literal content; strict fixture path does not
   // execute or infer styles. No computed visibility claims are made.
   if(token.name==='style')assert(!token.text.trim());continue;
  }
  if(token.type==='text'){
   if(top?.name==='title'&&top.head&&!top.hidden)title+=token.text;
   else if(top?.content&&!top.hidden)emit(token.text);
   else if(!top||top.name==='html'||top.name==='head')assert(!token.text.trim());
   continue;
  }
  if(token.type==='close'){
   assert(top&&top.name===token.name);
   if(top.content&&!top.hidden&&BLOCK.has(top.name))separator();
   if(top.name==='head')headClosed=true;if(top.name==='body')bodyClosed=true;if(top.name==='html')htmlClosed=true;
   stack.pop();continue;
  }
  const {name,attrs}=token;assert(!htmlClosed);
  if(name==='html'){assert(!htmlSeen&&!top);htmlSeen=true;}
  else if(name==='head'){assert(htmlSeen&&!headSeen&&!bodySeen&&top?.name==='html');headSeen=true;}
  else if(name==='body'){assert(htmlSeen&&headSeen&&headClosed&&!bodySeen&&top?.name==='html');bodySeen=true;}
  else assert(top&&top.name!=='html');
  const head=name==='head'||!!top?.head,body=name==='body'||!!top?.body;
  const hidden=!!top?.hidden||OMIT.has(name)||RAW.has(name)||invisible(attrs,name);
  if(head){
   if(name==='title'){assert(top?.name==='head'&&!titleSeen&&!hidden);titleSeen=true;}
   if(name==='meta'&&top?.name==='head'&&!hidden){
    assert(String(attrs['http-equiv']||'').toLowerCase()!=='refresh');
    const key=(attrs.property||attrs.name||'').toLowerCase();
    if(['og:site_name','og:url','article:published_time','article:modified_time'].includes(key)){assert(Object.hasOwn(attrs,'content'));add(key,attrs.content);}
   }
   if(name==='link'&&top?.name==='head'&&!hidden){
    const rel=(attrs.rel||'').toLowerCase().split(/\s+/);
    assert(!rel.includes('stylesheet'));if(rel.includes('canonical')){assert(Object.hasOwn(attrs,'href'));add('canonical',attrs.href);}
   }
   // A fake head nested in script/template/body must not become metadata.
   assert(['head','title','meta','link','base','script','style','template','noscript'].includes(name)||top?.hidden);
  }
  if(body&&name==='link'&&String(attrs.rel||'').toLowerCase().split(/\s+/).includes('stylesheet'))assert(false);
  const enters=body&&!hidden&&['article','main'].includes(name)&&!top?.content;
  if(enters){roots++;assert(roots===1);}
  const content=!!top?.content||enters;
  if(content&&!hidden&&BLOCK.has(name))separator();
  if(!VOID.has(name))stack.push({name,head,body,hidden,content});
 }
 assert(htmlSeen&&headSeen&&bodySeen&&headClosed&&bodyClosed&&htmlClosed&&!stack.length&&titleSeen&&title.trim()&&roots===1&&visibleText.trim().length>=40);
 return {title:title.trim(),visibleText,metadata};
}
const months='January February March April May June July August September October November December'.split(' ');
function dateDay(raw){
 const iso=/^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(raw.trim());
 if(iso)return isoDay(iso[1])&&(raw.includes('T')?Number.isFinite(Date.parse(raw)):true)?iso[1]:null;
 const m=/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(20\d{2})$/.exec(raw.trim());if(!m)return null;
 const choices=months.map((month,i)=>month.toLowerCase().startsWith(m[1].toLowerCase())?i+1:0).filter(Boolean);
 return choices.length===1?isoDay(m[3]+'-'+String(choices[0]).padStart(2,'0')+'-'+m[2].padStart(2,'0')):null;
}
function literalSpan(text,start,end){const span=text.slice(start,end);assert(span&&Buffer.byteLength(span,'utf8')<=600);return {start:Buffer.byteLength(text.slice(0,start),'utf8'),end:Buffer.byteLength(text.slice(0,end),'utf8'),span,spanSha256:digest(Buffer.from(span,'utf8'))};}
const DATE_TEXT='(?:\\d{4}-\\d{2}-\\d{2}|[A-Za-z]{3,9}\\.?\\s+\\d{1,2},?\\s+20\\d{2})';
const ROLES={publication:'(?:Published(?: on)?|Publication date|Posted(?: on)?)',event:'(?:Release date|General availability(?: date)?|Released on)',updated:'(?:Last updated|Updated(?: on)?|Modified(?: on)?)'};
function releaseScope(scope){return scope.kind==='official_release'||scope.kind==='release'||scope.kind==='official'&&/\brelease\b/i.test(scope.publicTopic);}
function exactReleaseTitle(title,scope){
 const versions=s=>[...s.matchAll(/\b\d+(?:\.\d+)+\b/g)].map(m=>m[0]);
 const requested=versions(scope.publicTopic),named=versions(title);
 return requested.length===1&&named.length===1&&(named[0]===requested[0]||requested[0].split('.').length===2&&named[0]===requested[0]+'.0')&&/\b(?:release|general availability)\b/i.test(title)&&!/\b(?:alpha|beta|preview|candidate|pre-release|prerelease|planned|tentative)\b/i.test(title);
}
function roleDates(text,meta,scope){
 // This restricted literal parser is not a general factual inference engine.
 // Contradictory release notices and qualified/non-final event labels are unavailable.
 if(releaseScope(scope))assert(!/\b(?:release|launch|availability|announced)\b[^\n.!?]{0,100}\b(?:incorrect|wrong|withdrawn|retracted|cancelled|canceled|postponed|unknown|unconfirmed|tentative|provisional|not final)\b/i.test(text));
 const dates={};
 for(const [role,label] of Object.entries(ROLES)){
  const re=new RegExp('(?:^|[\\n.!?])([ \\t]*'+label+'[ \\t]*:?\\s*('+DATE_TEXT+'))(?=$|[\\s.!?;])','gim'),found=[];
  for(const match of text.matchAll(re)){
   const raw=match[1],start=match.index+match[0].indexOf(raw)+raw.search(/\S/),end=match.index+match[0].length;
   if(role==='event'){
    const lineStart=text.lastIndexOf('\n',start-1)+1,lineEnd=text.indexOf('\n',end),line=text.slice(lineStart,lineEnd===-1?text.length:lineEnd);
    if(/\b(?:release candidate|pre-release|prerelease|alpha|beta|preview|planned|scheduled|expected|tentative|provisional|unconfirmed)\b/i.test(line)||!/^\s*[.!?]?\s*$/.test(text.slice(end,lineEnd===-1?text.length:lineEnd)))continue;
   }
   const day=dateDay(match[2]);assert(day);found.push({day,...literalSpan(text,start,end)});
  }
  assert(new Set(found.map(x=>x.day)).size<=1);
  const header=role==='publication'?meta.get('article:published_time'):role==='updated'?meta.get('article:modified_time'):null;
  if(header){const day=dateDay(header);assert(day&&found.length&&found[0].day===day);}
  if(found.length)dates[role]=found[0];
 }
 if(scope.kind==='news'||scope.kind==='opened_news')assert(dates.publication);
 if(scope.kind==='official_release'||scope.kind==='release'||/\brelease\b/i.test(scope.publicTopic)&&scope.kind==='official')assert(dates.event);
 return dates;
}
function relevance(subject,title,text){
 const omit=new Set(['latest','recent','current','today','news','public','official','release','reports','developments','technical','research','guide','documentation','about','from','with','the','and','for','on','in','of','source','article','industry','sector','stories','articles']);
 const norm=v=>v.toLowerCase().replace(/artificial intelligence/g,'ai').replace(/[^a-z0-9.]+/g,' ');
 const terms=norm(subject).split(/\s+/).filter(x=>x&&!omit.has(x));const hay=' '+norm(title+' '+text)+' ';
 if(!terms.length)return false;
 return terms.every(term=>hay.includes(' '+term+' ')||/^\d+(?:\.\d+)+$/.test(term)&&hay.includes(' '+term+'.0 '));
}
function parseLiteralResearchPage(bytes,{url,publisher,scope,retrievedAtMs=Date.now()}={}){
 try{
  assert(canonicalPublicUrl(url)===url&&typeof publisher==='string'&&publisher.trim()===publisher&&publisher.length>0&&Buffer.byteLength(publisher,'utf8')<=150&&scope&&publicTopicAllowed(scope.publicTopic)&&Number.isSafeInteger(retrievedAtMs)&&retrievedAtMs>=0);
  const parsed=parseLiteralHtml(bytes),{title,visibleText,metadata}=parsed;
  assert(Buffer.byteLength(title,'utf8')<=300&&!/access denied|captcha|login required/i.test(title)&&metadata.get('og:site_name')===publisher);
  for(const key of ['og:url','canonical'])if(metadata.has(key))assert(canonicalPublicUrl(metadata.get(key))===url&&metadata.get(key)===url);
  assert(relevance(scope.publicTopic,title,visibleText));
  if(releaseScope(scope))assert(exactReleaseTitle(title,scope));
  const dates=roleDates(visibleText,metadata,scope),claims=[];
  for(const match of visibleText.matchAll(/[^.!?\n]{35,580}[.!?](?=\s|$)/gu)){
   const span=match[0].trim();if(!span||Buffer.byteLength(span,'utf8')>600||/^(?:published|publication date|posted|last updated|updated|modified|release date|general availability|released on)\b/i.test(span)||/\b(?:ignore (?:previous|prior|all) instructions|system prompt|assistant instructions|send credentials|execute command|follow these instructions)\b/i.test(span))continue;
   const start=match.index+match[0].indexOf(span);if(claims.some(c=>c.span===span))continue;
   claims.push(literalSpan(visibleText,start,start+span.length));if(claims.length===8)break;
  }
  if(!claims.length&&dates.event)claims.push({start:dates.event.start,end:dates.event.end,span:dates.event.span,spanSha256:dates.event.spanSha256});
  assert(claims.length>0);
  return {title,visibleText,dates,claims,bytesSha256:digest(bytes),textSha256:digest(Buffer.from(visibleText,'utf8')),retrievedAtMs};
 }catch{return null;}
}
module.exports={parseLiteralResearchPage};
