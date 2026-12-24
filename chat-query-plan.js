'use strict';
const { publicUrl, isArticleUrl } = require('./chat-news-search');
const FRESH = /\b(?:current|currently|latest|today(?:['’]s|s)?|right now|live|recent|news|weather|forecast|price|release|version)\b/i;
const EXPLICIT = /^(?:(?:please|can you|could you|i want you to)\s+)*(?:research\b|search\b|look up\b|browse\b|find (?:me )?(?:information|details|sources|articles|studies|research|scientific papers|official website|official site|website|homepage|links?)|verify (?:online|on the web)|check (?:online|on the web))/i;
const DATE_QUESTION = /\b(?:exact (?:release |launch |publication )?date|release date|launch date|publication date|date (?:of|when)|when (?:was|were|did|is|will)|(?:released|launched|published) (?:on|when)|which day)\b/i;
const PRIVATE = /\b(?:my|our)\s+(?:gmail|outlook|email(?:s)?|mail(?:s)?|inbox|drive|files?|documents?|messages?|contacts?|drafts?|accounts?|password|api key|access token|otp|address|phone|bank account|medical record|company internal)\b|\b(?:access[_ -]?token|api[_ -]?key|password|otp|verification code|secret key)\s*[:=]|\bBearer\s+[A-Za-z0-9_-]{12,}|\b(?:sk-[A-Za-z0-9_-]{15,}|gh[pousr]_[A-Za-z0-9]{15,}|AIza[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,})|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
function publicQueryAllowed(raw){
  return typeof raw==='string'&&raw.trim().length>0&&raw.length<=4000&&!PRIVATE.test(raw);
}
function stripFiller(raw){
  let text=String(raw||'').trim();
  for(let i=0;i<4;i++){
    const next=text.replace(/^(?:(?:please\s+)|(?:(?:can|could|would)\s+you\s+)|(?:i\s+(?:want|need|would like)\s+(?:you\s+)?to\s+)|(?:what\s+(?:is|are|was|were)\s+(?:the\s+)?|tell\s+me\s+(?:about\s+)?|show\s+me\s+)|(?:(?:search|research|look\s+up|browse|check|verify|find)\s+(?:(?:the\s+web|online|on\s+the\s+web|for|me|information\s+about|details\s+about)\s+)*))/i,'').trim();
    if(next===text)break;text=next;
  }
  text=text.replace(/\s+(?:please|thanks|thank you)[.!?]*$/i,'').replace(/[?]+$/,'').trim();
  if(!text)return '';
  if(text.length<=300)return text;
  // Do not clip an exact quoted phrase mid-way or leak an unchecked suffix.
  const cut=text.slice(0,300),boundary=cut.lastIndexOf(' ');
  return boundary>0?cut.slice(0,boundary):cut;
}
function latestUser(history){
  if(!Array.isArray(history))return '';
  return String([...history].reverse().find(x=>x?.role==='user')?.text||'');
}
function isTerseFollowup(text){
  if(text.length>85)return false;
  return /^(?:(?:and|also|what about|how about|what is|whats|what's|tell me|give me|show me)\s+)*(?:(?:the|its|that|this)\s+)*(?:(?:today(?:['’]s|s)?|now|currently|right now|latest|current|recent)\s*)?(?:(?:version|release|date|price|status|update|updates|details|sources|source|research|study|studies|cost)(?:\s+(?:today|now|please))?|it|that|this|more|today|now|latest|current|recent|more details|more information)[?!.]*$/i.test(text.trim());
}
const REGIONS=[[/\b(?:india|indian)\b/i,'in-en'],[/\b(?:united states|usa|u\.s\.)\b/i,'us-en'],[/\b(?:united kingdom|britain|uk)\b/i,'uk-en'],[/\b(?:canada|canadian)\b/i,'ca-en'],[/\b(?:australia|australian)\b/i,'au-en']];
function planPublicSearch(prompt,history=[],{force=false}={}){
  if(!publicQueryAllowed(prompt))return null;
  const prior=latestUser(history);
  const terse=isTerseFollowup(prompt);
  const priorPublic=terse&&publicQueryAllowed(prior)&&(FRESH.test(prior)||EXPLICIT.test(prior));
  const explicit=EXPLICIT.test(prompt),fresh=FRESH.test(prompt)||DATE_QUESTION.test(prompt);
  if(!force&&!explicit&&!fresh&&!priorPublic)return null;
  let query=stripFiller(prompt);
  if(!query)return null;
  if(standalonePublicDate(prompt))query=query.replace(/^and\s+(?:verify|find)\s+(?:the\s+)?/i,'').replace(/[.!?]\s+(?:give|cite|include|provide|show)\b.*$/i,'');
  if(priorPublic){
    // Only the nearest original user request can supply a follow-up subject.
    // Never use assistant text, tool output, connected content or older history.
    const subject=stripFiller(prior);
    if(subject&&subject.toLowerCase()!==query.toLowerCase())query=(subject+' '+query).slice(0,300);
  }
  if(!publicQueryAllowed(query))return null;
  const region=REGIONS.find(([re])=>re.test(query))?.[1];
  const timeFilter=/\b(?:today(?:['’]s|s)?|last 24 hours|past 24 hours)\b/i.test(prompt)?'d':
    /\b(?:this week|last 7 days|past week|past seven days)\b/i.test(prompt)?'w':undefined;
  const alternate=/(?:official|documentation|release notes)\b/i.test(query)?query+' latest details':query+' '+(/\b(?:release|version|documentation|software|sdk|api)\b/i.test(query)?'official release notes':'reliable primary source details');
  const allowHomepage=/\b(?:official (?:website|site|homepage)|(?:website|homepage|url|link) (?:for|of))\b/i.test(prompt);
  return {exactDate:DATE_QUESTION.test(prompt)||(priorPublic&&DATE_QUESTION.test(query)),query:query.slice(0,300),alternate:alternate.slice(0,300),region,timeFilter,explicit,fresh,allowHomepage,followup:priorPublic===true};
}
const STOP=new Set(['can','you','the','and','for','with','from','about','find','search','what','when','where','latest','current','today','todays','please','research','details','source','sources','information','reliable','primary','official','release','version','update','now','this','that','how','more','was','were','did','when','date','exact','released','launched','published','release-date']);
const tokens=text=>new Set(String(text||'').toLowerCase().match(/[a-z0-9][a-z0-9.+#-]{1,}/g)?.filter(t=>!STOP.has(t))||[]);
function canonical(value){
  const url=publicUrl(value);if(!url)return null;
  const u=new URL(url);
  for(const p of [...u.searchParams.keys()])if(/^utm_|^(?:fbclid|gclid|referrer)$/i.test(p))u.searchParams.delete(p);
  return u.href;
}
function specificPage(url){
  try{
    const u=new URL(url);const parts=u.pathname.split('/').filter(Boolean);
    return isArticleUrl(url)||parts.length>0&&!/^(?:news|home|index|latest|search|topics|articles|blog|category|top-stories|releases?|docs?)$/i.test(parts.at(-1));
  }catch{return false;}
}
const MONTH='(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const DATE=new RegExp('\\b(?:'+MONTH+'\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+20\\d{2}|\\d{1,2}(?:st|nd|rd|th)?\\s+'+MONTH+'\\s+20\\d{2}|20\\d{2}-\\d{2}-\\d{2})\\b','i');
function exactDateExcerpt(text,query=''){
 const snippet=String(text||'').slice(0,8192);
 const release=/\brelease(?:d)?\b/i.test(query);
 const version=query.match(/\b\d+\.\d+(?:\.\d+)?\b/)?.[0];
 let mention=null;
 for(const match of snippet.matchAll(new RegExp(DATE.source,'gi'))){
 const value=match[0].replace(/(\d)(?:st|nd|rd|th)/gi,'$1').replace(/\./g,'');const parsed=Date.parse(/^20\d{2}-/.test(value)?value:value+' GMT');if(!Number.isFinite(parsed))continue;
 const day=Number(value.match(/^20\d{2}-\d{2}-(\d{2})$/)?.[1]||value.match(/\b(\d{1,2})\b/)?.[1]);
 if(!day||new Date(parsed).getUTCDate()!==day)continue;
 // Preserve the source wording around the date. Do not use the result index timestamp as the event date.
 const start=Math.max(0,match.index-80),end=Math.min(snippet.length,match.index+match[0].length+80);
 const excerpt=snippet.slice(start,end).trim();
 const before=snippet.slice(start,match.index),after=snippet.slice(match.index+match[0].length,end);
 const near=before.split(/[.!?]\s+/).pop().match(/\b\d+\.\d+(?:\.\d+)?(?:[a-z]+\d+)?\b/gi)?.at(-1);
 if(version&&near&&near!==version&&near!==version+'.0')continue;
 const label=before.match(/\b(release date|released|launch date|launched|publication date|published|announced|announcement date|available)\s*(?:on|since|was|is)?\s*[:–-]?\s*(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\s+)?$/i)?.[1] || after.match(/^\s*[-–,:]?\s*(?:was the )?(release date|launch date|publication date)\b/i)?.[1];
 if(label&&(!release||/^release/i.test(label)))return {date:match[0],excerpt,kind:'event context'};
 mention??={date:match[0],excerpt,kind:'date mentioned'};
 }
 return mention;
}
function rankPublicEvidence(raw,query,max=8,{exactDate=false}={}){
  const subject=tokens(query),byUrl=new Map();
  for(const item of Array.isArray(raw)?raw:[]){
    const url=canonical(item?.url);if(!url)continue;
    const title=String(item?.title||'').trim().slice(0,240),rawSnippet=String(item?.snippet||'').trim(),snippet=rawSnippet.slice(0,700);
    if(!title)continue;
    const terms=tokens(title+' '+snippet),match=[...subject].filter(t=>terms.has(t)).length;
    const requestedVersion=exactDate?String(query).match(/\b\d+\.\d+(?:\.\d+)?\b/)?.[0]:null;
    // An explicit base release version must not be silently replaced by a later
    // patch or prerelease when searching for its original exact release date.
    if(requestedVersion){const versionPattern=/\b\d+\.\d+(?:\.\d+)?(?:[a-z]+\d+)?\b/gi;const inTitle=title.match(versionPattern)||[];const versions=inTitle.length?inTitle:(title+' '+snippet).match(versionPattern)||[];if(!versions.some(v=>v===requestedVersion||requestedVersion.split('.').length===2&&v===requestedVersion+'.0'))continue;}
    if(subject.size&&match===0)continue;
    // Deduplicate by canonical link and prefer a matching specific page with
    // actual content. Homepages may provide context but cannot be evidence
    // of a current fact without supporting details.
    const specific=specificPage(url),dateEvidence=exactDate?exactDateExcerpt(rawSnippet,query):null,score=match*4+(specific?4:0)+(snippet?2:0)+(dateEvidence?(dateEvidence.kind==='event context'?12:5):0)+(/\b(?:official|documentation|release notes|research paper|government)\b/i.test(title)?1:0);
    const row={title,url,snippet,...(dateEvidence&&{dateEvidence}),score,specific,host:new URL(url).hostname.replace(/^www\./,'')};
    const prior=byUrl.get(url);
    // Alternate searches may recover the same article with an actual snippet.
    if(!prior||(!prior.snippet&&snippet)||!!prior.snippet===!!snippet&&(score>prior.score||score===prior.score&&snippet.length>prior.snippet.length))byUrl.set(url,row);
  }
  const rows=[...byUrl.values()];rows.sort((a,b)=>b.score-a.score);
  const out=[],counts=new Map(),titles=new Set();
  for(const row of rows){
    const key=row.title.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    if(titles.has(key)||(counts.get(row.host)||0)>=2)continue;
    titles.add(key);counts.set(row.host,(counts.get(row.host)||0)+1);out.push(row);if(out.length>=max)break;
  }
  return out;
}
function usableEvidence(rows,plan){return rows.some(r=>(r.specific||plan.allowHomepage)&&r.snippet&&(!plan.exactDate||r.dateEvidence?.kind==='event context'));}
async function researchPublicSearch(plan,{search,signal,maxQueries=2,onActivity=()=>{}}={}){
  if(!plan||!search||signal?.aborted)return {results:[],sources:[],searched:false,status:signal?.aborted?'cancelled':'unavailable',insufficient:true};
  let collected=[],searched=false,successful=0,failed=0,insufficientRaw=false;const providers=new Set();
  const queries=[plan.query,...(plan.alternate&&plan.alternate!==plan.query?[plan.alternate]:[])].slice(0,Math.max(1,Math.min(2,maxQueries)));
  for(const query of queries){
    if(signal?.aborted)break;
    searched=true;
    try{
      const result=await search(query,{signal,region:plan.region,timeFilter:plan.timeFilter,limit:10,exactDate:plan.exactDate,withStatus:true});
      if(result?.status==='unavailable'||result?.status==='error'||(!Array.isArray(result)&&!Array.isArray(result?.results))){failed++;continue;}
      if(result?.status==='cancelled')break;
      successful++;if(result?.provider)providers.add(result.provider);if(result?.status==='insufficient')insufficientRaw=true;
      collected.push(...(Array.isArray(result)?result:result.results));
    }catch{failed++;}
    const ranked=rankPublicEvidence(collected,plan.query,8,{exactDate:plan.exactDate});
    if(usableEvidence(ranked,plan))break;
  }
  const ranked=rankPublicEvidence(collected,plan.query,8,{exactDate:plan.exactDate}),support=ranked.filter(r=>(r.specific||plan.allowHomepage)&&r.snippet);
  const results=(support.length?support:[]).map(({title,url,snippet,dateEvidence})=>({title,url,snippet,...(dateEvidence&&{dateEvidence})}));
  const status=signal?.aborted?'cancelled':results.length?'ok':collected.length||insufficientRaw?'insufficient':successful?'no_results':'unavailable';
  return { results, sources:results.map(({title,url})=>({title,url})), searched, insufficient:!results.length,exactDateEvidence:plan.exactDate?results.some(r=>r.dateEvidence?.kind==='event context'):undefined,provider:providers.size===1?[...providers][0]:providers.size?'Public web search':undefined,status,attempts:successful+failed,failedAttempts:failed };
}
const SEARCH_STATUS_MESSAGES=Object.freeze({ok:'Article-specific search excerpts retrieved',no_results:'Web search returned no results',insufficient:'Search results lacked relevant usable evidence',unavailable:'Web search is unavailable',cancelled:'Web search stopped'});
function searchStatusMessage(status){return SEARCH_STATUS_MESSAGES[status]||'Web search status unavailable';}
function standalonePublicDate(prompt){
 if(!publicQueryAllowed(prompt)||!DATE_QUESTION.test(prompt)||!/\b(?:release[ds]?|launch(?:ed)?|publication|published)\b/i.test(prompt))return false;
 // Mixed and private requests stay with the scoped coordinator.
 return !/\b(?:my|our|internal|private|connected|gmail|mailbox|email|inbox|drive|calendar|notion|slack|github|sheets?|docs?|jira|outlook|files?|attachment|clipboard|screen|draft|share|reply|send|open|click|save|write|add|schedule|create|compare|then)\b/i.test(prompt);
}
module.exports={standalonePublicDate,publicQueryAllowed,planPublicSearch,rankPublicEvidence,researchPublicSearch,searchStatusMessage,exactDateExcerpt};
