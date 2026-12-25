'use strict';

// Research-first file requests have two independent intents: gather public
// evidence, then synthesize an actual local artifact. Never treat the research
// preface as the output format or dispatch the entire task as a search query.
const {runArtifactPlan}=require('./artifact-orchestrator');
const {publicQueryAllowed}=require('./chat-query-plan');
const {publicUrl,boundedResponseText}=require('./chat-news-search');
const MAX_QUERIES=3,MAX_PAGES=4,MAX_HTML=512*1024,MAX_EXCERPT=11000;
const RESEARCH=/^(?:(?:please|can you|could you|would you)\s+)*(?:research|search(?: the web)?(?: for)?|look up|verify online|browse(?: the web for)?)\s+/i;
const NEXT=/(?:[.!?;\n]\s*|,\s*|\s+)(?:and\s+then|then|finally|after that)\s+(?=(?:please\s+)?(?:create|make|generate|prepare|produce|write|build|design|draft|export|give|save)\b)/i;
const PRIVATE=/\b(?:my|our|connected|private|internal|company)\s+(?:notion|google\s+(?:sheets?|docs?|drive)|slack|github|outlook|gmail|emails?|inbox|files?|documents?|contacts?|accounts?|records?|messages?|calendar|credentials?|data)\b|\b(?:from|using|based on|read|check|retrieve|search)\s+(?:my\s+|the\s+|our\s+|connected\s+)?(?:notion|gmail|outlook|slack|google drive|google sheets|private github)\b/i;
const ACTION=/\b(?:and|then|finally)\s+(?:send|email|upload|share|publish|post|write to)\b/i;
const docCue=/\b(?:page|guide|documentation|paper|report|manual|release notes|website|article|study|specification|docs)\b/i;
function planResearchArtifact(prompt){
 const raw=String(prompt||'').trim();
 const lead=RESEARCH.exec(raw);if(!lead)return null;
 const boundary=NEXT.exec(raw);if(!boundary||boundary.index<=lead[0].length)return null;
 const research=raw.slice(lead[0].length,boundary.index).trim();
 const output=raw.slice(boundary.index+boundary[0].length).trim();
 const first=research.split(/[.!?;]\s+|\r?\n/)[0].trim();
 // A delivery audience is not a publisher or search term.
 const source=first.replace(/\s+for\s+(?:a|the|our)\s+(?:team|audience|group|class|company|client)\b[\s\S]*$/i,'').trim();
 const candidates=source.split(/\s+(?:and|plus|along with)\s+/i).map(x=>x.trim()).filter(Boolean);
 const queries=candidates.length>1&&candidates.every(x=>docCue.test(x))?candidates:[source];
 return {output,query:source,queries,officialOnly:/\bofficial\b/i.test(research)||/\bofficial (?:sources?|source urls?)\b/i.test(output),exactDate:/\b(?:exact (?:release |launch |publication )?date|release date)\b/i.test(raw),
   blocked:!publicQueryAllowed(raw)||PRIVATE.test(raw)||ACTION.test(raw)||queries.length>MAX_QUERIES||queries.some(q=>q.length>300||!publicQueryAllowed(q))};
}

// Explicit source links in a file-first request are retrieval instructions,
// not merely a title hint. Keep URL selection user-authored and avoid
// sending arbitrary URL hosts, private links, or secrets to a fetcher.
const DIRECT_FETCH=/\b(?:retrieve|read|fetch|visit|open|consult|use|verify|research)\s+(?:the\s+|only\s+)*(?:official\s+|public\s+)*(?:guide|source|page|documentation|article|report|website|link|paper|manual|site)\b|\b(?:based on|from)\s+(?:the\s+)?(?:official\s+|public\s+)*(?:guide|source|page|documentation|article|report|website|link|paper|manual|site)\b/i;
function planExplicitSourceLinks(prompt){
 const raw=String(prompt||'');
 if(!DIRECT_FETCH.test(raw))return null;
 const urls=[...new Set([...raw.matchAll(/https?:\/\/[^\s<>"'`]+/gi)].map(m=>m[0].replace(/[),.;!?]+$/,'')))];
 if(!urls.length)return null;
 const safe=urls.map(value=>safeOfficialUrl(value));
 return {query:urls[0],queries:urls,explicitUrls:safe.filter(Boolean),officialOnly:true,exactDate:/\b(?:exact (?:release |launch |publication )?date|release date)\b/i.test(raw),
   blocked:!publicQueryAllowed(raw)||PRIVATE.test(raw)||ACTION.test(raw)||urls.length>MAX_PAGES||safe.some(url=>!url)};
}

// Canonical paths for explicitly named official-document families. These
// are URL resolvers, not canned subject facts. Versions are bounded integers.
// Do not fetch arbitrary result URLs or accept model-generated hostnames.
function officialDocument(query){
 const python=require('./public-research-fetch').officialReleaseTarget(String(query).replace(/\b(?:page|notes)\b/gi,' ').trim());
 if(python)return {name:python.publisher+' '+python.version+' release',pages:[{url:python.url,release:true,pythonVersion:python.version}]};
 const open=String(query).match(/\bOpenJDK\s+(\d{1,2})\s+(?:release(?:\s+(?:page|notes?))?|project\s+page)\b/i);
 if(open&&Number(open[1])>=1){
  const version=Number(open[1]);
  return {name:'OpenJDK '+version+' release page',pages:[{url:'https://openjdk.org/projects/jdk/'+version+'/',release:true}]};
 }
 const oracle=String(query).match(/\bOracle\s+JDK\s+(\d{1,2})\s+migration\s+guide\b/i);
 if(oracle&&Number(oracle[1])>=1){
  const version=Number(oracle[1]),base='https://docs.oracle.com/en/java/javase/'+version+'/migrate/';
  return {name:'Oracle JDK '+version+' migration guide',pages:[
   {url:base+'index.html'},{url:base+'significant-changes-jdk-release.html'},{url:base+'preparing-migration.html'}
  ]};
 }
 return null;
}
function safeOfficialUrl(value){
 let original;try{original=new URL(value);}catch{return null;}
 if(original.search||original.hash)return null;
 const url=publicUrl(value);if(!url)return null;
 const u=new URL(url);
 if(u.hostname==='www.python.org'&&/^\/downloads\/release\/python-\d{3,6}\/$/.test(u.pathname))return u.href;
 if(u.hostname==='openjdk.org'&&/^\/projects\/jdk\/[1-9]\d?\/$/.test(u.pathname))return u.href;
 if(u.hostname==='docs.oracle.com'&&/^\/en\/java\/javase\/[1-9]\d?\/migrate\/(?:index|significant-changes-jdk-release|preparing-migration)\.html$/.test(u.pathname))return u.href;
 // Curated official documentation origins with bounded path syntax. This is
 // a source safety allowlist, not subject-specific content or a model URL.
 if(u.hostname==='spring.io'&&/^\/guides\/(?:gs|tutorials|topicals)\/[a-z0-9-]{1,120}\/?$/.test(u.pathname)){u.pathname=u.pathname.replace(/\/?$/,'/');return u.href;}
 const docHosts=new Set(['docs.spring.io','docs.python.org','developer.mozilla.org','learn.microsoft.com','docs.aws.amazon.com','cloud.google.com','kubernetes.io','go.dev','doc.rust-lang.org','www.postgresql.org','nodejs.org','react.dev','www.typescriptlang.org','developer.android.com']);
 if(docHosts.has(u.hostname)&&/^\/[A-Za-z0-9_./~-]{2,400}$/.test(u.pathname)&&!u.pathname.includes('//'))return u.href;
 return null;
}
function decode(value){
 return String(value||'').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(all,k)=>{
  const key=k.toLowerCase(),map={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  if(Object.hasOwn(map,key))return map[key];
  const cp=key.startsWith('#x')?parseInt(key.slice(2),16):Number(key.slice(1));
  return Number.isInteger(cp)&&cp>0&&cp<=0x10ffff?String.fromCodePoint(cp):' ';
 });
}
function textOnly(html){
 return decode(String(html||'').replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style|noscript|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
 .replace(/<\/(?:p|li|h[1-6]|tr|section|div)>/gi,'\n').replace(/<[^>]*>/g,' '))
 .replace(/[ \t\r\f]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{2,}/g,'\n').trim();
}
function exactGaDate(html){
 // The date is accepted only when tied to a General Availability milestone,
 // never from a last-updated timestamp, release candidate or search index.
 for(const row of String(html||'').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
  const line=textOnly(row[1]).replace(/\s+/g,' ');
  if(!/\bGeneral Availability\b/i.test(line))continue;
  const match=line.match(/\b(20\d{2})[\/-](\d{1,2})[\/-](\d{1,2})\b/);
  if(!match)continue;
  const date=match[1]+'-'+match[2].padStart(2,'0')+'-'+match[3].padStart(2,'0');
  const ms=Date.parse(date+'T00:00:00Z');if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==date)continue;
  return {date,excerpt:line.slice(0,240)};
 }
 return null;
}
async function fetchOfficialPage(page,{fetchImpl=globalThis.fetch,openPage,signal,isCurrent=()=>true,timeoutMs=9000}={}){
 const url=safeOfficialUrl(page.url);if(!url||signal?.aborted)return null;
 const controller=new AbortController(),abort=()=>controller.abort(signal?.reason);
 signal?.addEventListener('abort',abort,{once:true});
 const timer=setTimeout(()=>controller.abort(new Error('Source fetch timed out')),timeoutMs);
 try{
  let html;
  if(openPage||fetchImpl===globalThis.fetch){
   const opener=openPage||require('./public-research-fetch').openPublicPage,u=new URL(url);
   const opened=await opener(url,{policy:[{origin:u.origin,exactPath:u.pathname}],signal:controller.signal,isCurrent,timeoutMs,maxBytes:MAX_HTML});
   if(opened?.status!=='opened'||opened.url!==url||!isCurrent())return null;html=opened.html;
  }else{
   // Injected transport is an existing isolated fixture seam.
   const response=await fetchImpl(url,{signal:controller.signal,redirect:'error',credentials:'omit',headers:{accept:'text/html','user-agent':'AiMagicFlow/1.0 (public documentation research)'}});
   if(!response.ok||response.url&&safeOfficialUrl(response.url)!==url||!/^text\/html\b/i.test(response.headers?.get('content-type')||''))return null;
   html=await boundedResponseText(response,MAX_HTML);
  }
  const title=textOnly(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]||'').slice(0,150);
  const main=html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]||html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1];
  if(!title||!main)return null;
  const body=textOnly(main);
  if(body.length<80||/access denied|you are being redirected|captcha challenge/i.test(title))return null;
  const python=page.pythonVersion?require('./public-research-fetch').extractOpenedEvidence({status:'opened',url,html},{subject:'Python '+page.pythonVersion+' release',expectedPublisher:'Python.org',requestedVersion:page.pythonVersion,eventRelease:true}):null;
  const ga=python?.dates.event?{date:python.dates.event.day,excerpt:python.dates.event.span}:page.release?exactGaDate(html):null;
  const cap=page.url.endsWith('index.html')?1800:MAX_EXCERPT;
  const excerpt=body.length<=cap?body:body.slice(0,cap).replace(/\s+\S*$/,'')+'\n[Excerpt limited to the retrieved first portion; remaining document content not included.]';
  const text=(ga?'Verified General Availability date: '+ga.date+'\nSource milestone text: '+ga.excerpt+'\n':'')+'Official HTML page excerpt (not a claim the entire guide was read):\n'+excerpt;
  return {heading:title,text,url,...(ga&&{dateEvidence:ga.date})};
 }catch{return null;}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
async function collectResearchArtifact(plan,{search,fetchImpl=globalThis.fetch,openPage,signal,onActivity=()=>{},isScopeCurrent,runStage=(_label,fn)=>fn()}={}){
 if(!plan||plan.blocked||signal?.aborted)return {evidence:[],missing:[],status:signal?.aborted?'cancelled':'blocked'};
 const sources=plan.explicitUrls?plan.explicitUrls.map(url=>({name:url,pages:[{url,release:/^https:\/\/openjdk\.org\/projects\/jdk\//.test(url)}]})):plan.queries.map(officialDocument);
 if(plan.officialOnly&&sources.some(x=>!x))return {evidence:[],missing:plan.queries.filter((_,i)=>!sources[i]),status:'unverified_official_source'};
 if(sources.every(Boolean)){
  const pages=sources.flatMap((source,i)=>source.pages.map(page=>({...page,source:i})));
  if(pages.length>MAX_PAGES)return {evidence:[],missing:plan.queries,status:'source_limit'};
  const evidence=[],missing=[];
  for(let i=0;i<pages.length;i+=2){
   if(signal?.aborted||isScopeCurrent&&isScopeCurrent()!==true)return {evidence:[],missing:[],status:'cancelled'};
   const batch=pages.slice(i,i+2);
   onActivity('Reading official documentation ('+(i+1)+'-'+(i+batch.length)+' of '+pages.length+')');
   const rows=await Promise.all(batch.map(page=>fetchOfficialPage(page,{fetchImpl,openPage,signal,isCurrent:isScopeCurrent||(()=>true)})));
   rows.forEach((row,j)=>{if(row)evidence.push(row);else missing.push(batch[j].url);});
  }
  if(signal?.aborted||isScopeCurrent&&isScopeCurrent()!==true)return {evidence:[],missing:[],status:'cancelled'};
  const verifiedDate=evidence.find(x=>x.dateEvidence)?.dateEvidence||null;
  if(plan.exactDate&&!verifiedDate)missing.push('Exact General Availability date');
  return {evidence,missing,verifiedDate,requiredGroups:pages.map(page=>[page.url]),...(plan.explicitUrls&&{explicitUrls:plan.explicitUrls}),status:missing.length?'insufficient':'ok'};
 }
 const evidence=[],missing=[],requiredGroups=[];
 // Only the previously approved, public query list is parallel. Model
 // requests and publication are outside this read-only graph.
 const tasks=plan.queries.map((_,index)=>({id:'search-'+index,kind:'synthesis',scope:{index},dependsOn:[]}));
 if(!tasks.length)return {evidence,missing,status:'insufficient'};
 let groups;
 try{
  const result=await runArtifactPlan({
   plan:{tasks},signal,isScopeCurrent,maxTasks:MAX_QUERIES,maxConcurrency:2,maxRetries:0,maxRepairs:0,maxSplits:0,
   executeTask:({scope:{index}})=>runStage('Public search '+(index+1)+' of '+tasks.length,async()=>{
    onActivity('Searching requested public subject');
    try{
     const result=await search(plan.queries[index],{withStatus:true,history:[],signal});
     return (result?.results||[]).filter(x=>x.title&&x.snippet&&publicUrl(x.url)).slice(0,4);
    }catch{return [];}
   },signal),
   validateTask:(_,rows)=>Array.isArray(rows),assemble:rows=>rows,publish:rows=>rows
  });
  groups=result.published;
 }catch(error){
  if(signal?.aborted||error.code==='SCOPE_CHANGED'||error.code==='CANCELLED')return {evidence:[],missing:[],status:'cancelled'};
  throw error;
 }
 for(const [index,rows] of groups.entries()){
   if(!rows.length){missing.push(plan.queries[index]);continue;}
   requiredGroups.push(rows.map(row=>publicUrl(row.url)));
   for(const row of rows)evidence.push({heading:String(row.title).slice(0,150),text:'Public search excerpt only (not complete source):\n'+String(row.snippet).slice(0,700),url:publicUrl(row.url)});
 }
 // Exact event-date claims from unverified excerpts must not become facts
 // just because a file was requested. Ask for an official source instead.
 if(plan.exactDate)missing.push('Exact event date from an authoritative page');
 return {evidence:[...new Map(evidence.map(x=>[x.url,x])).values()],missing,verifiedDate:null,requiredGroups,status:signal?.aborted?'cancelled':missing.length?'insufficient':'ok'};
}
function validateResearchArtifact(plan,result){
 const text=JSON.stringify(plan);
 if(result.verifiedDate){
  const date=new Date(result.verifiedDate+'T00:00:00Z');
  const month=date.toLocaleString('en-US',{month:'long',timeZone:'UTC'}),day=date.getUTCDate(),year=date.getUTCFullYear();
  const dates=[result.verifiedDate,result.verifiedDate.replaceAll('-','/'),month+' '+day+', '+year,day+' '+month+' '+year];
  const labels=(result.evidence||[]).map((item,i)=>item.dateEvidence===result.verifiedDate?'[S'+(i+1)+']':null).filter(Boolean);
  const visible=[];const collect=node=>{if(typeof node==='string')visible.push(node);else if(Array.isArray(node))node.forEach(collect);else if(node&&typeof node==='object')for(const [key,value] of Object.entries(node))if(key!=='notes')collect(value);};collect(plan);
  if(!visible.some(v=>dates.some(d=>v.includes(d))&&labels.some(label=>v.includes(label))))return false;
 }
 // Each requested official source family must be cited in the actual file,
 // not merely the chat's source chips. Source appendix uses canonical URLs.
 if(result.requiredGroups?.some(group=>!group.some(url=>text.includes(url))))return false;
 if(result.explicitUrls&&Array.isArray(plan.slides)){
  const visible=JSON.stringify(plan.slides.map(({notes,...slide})=>slide));
  if(result.explicitUrls.some(url=>!visible.includes(url)&&!(url.endsWith('/')&&visible.includes(url.slice(0,-1)))))return false;
 }
 return true;
}
module.exports={planResearchArtifact,planExplicitSourceLinks,collectResearchArtifact,validateResearchArtifact,officialDocument,safeOfficialUrl,exactGaDate};

