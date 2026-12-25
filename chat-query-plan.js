'use strict';
const { publicUrl, isArticleUrl } = require('./chat-news-search');
const FRESH = /\b(?:current|currently|latest|today(?:['’]s|s)?|right now|live|recent|news|weather|forecast|price|release|version)\b/i;
const EXPLICIT = /^(?:(?:please|can you|could you|i want you to)\s+)*(?:research\b|search\b|look up\b|browse\b|find (?:me )?(?:information|details|sources|articles|studies|research|scientific papers|official website|official site|website|homepage|links?)|verify (?:online|on the web)|check (?:online|on the web))/i;
const DATE_QUESTION = /\b(?:exact (?:release |launch |publication )?date|release date|launch date|publication date|date (?:of|when)|when (?:was|were|did|is|will)|(?:released|launched|published) (?:on|when)|which day)\b/i;
const PRIVATE = /\b(?:my|our)\s+(?:gmail|outlook|email(?:s)?|mail(?:s)?|inbox|drive|files?|documents?|messages?|contacts?|drafts?|accounts?|password|api key|access token|otp|address|phone|bank account|medical record|company internal)\b|\b(?:access[_ -]?token|api[_ -]?key|password|otp|verification code|secret key)\s*[:=]|\bBearer\s+[A-Za-z0-9_-]{12,}|\b(?:sk-[A-Za-z0-9_-]{15,}|gh[pousr]_[A-Za-z0-9]{15,}|AIza[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,})|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
// Public documentation labels are a capability allowlist, not a model planner.
// Unknown technology/organisation names and arbitrary qualifiers need a narrower
// public scope. Never infer that a capitalized string is a public resource.
const PUBLIC_DOC_FAMILY=/^(?:(?:public|official|technical)\s+)*(java(?:script)?|python|openjdk|oracle jdk|jdk|tcp|http(?:s|\/2|\/3)?|ipv[46]|udp|dns|tls|html|css|typescript|node(?:\.js)?|react|rust|go|golang|kubernetes|docker|postgresql|mysql|sqlite|linux|spring(?: boot)?|c\+\+|c#|\.net|webassembly|git|redis)\b/i;
const PUBLIC_DOC_TOPIC=new Set('concurrency asyncio streams stream threading threads multithreading async asynchronous await synchronization collections collection generics exceptions exception operators syntax functions classes class objects object types typing modules module packages package memory garbage collector collection jvm virtual machine networking network protocol protocols sockets socket routing transport request requests response responses headers encryption certificate certificates parsing parser security authentication authorization api apis standard library reference runtime compiler performance installation setup configuration language framework release releases notes migration guide project page documentation docs specification spec manual tutorial tutorials reference version overview examples introduction basic advanced basics'.split(' '));
const DOC_END=/(?:\b(?:documentation|docs|spec(?:ification)?|reference|manual|guide|tutorials?|release(?: notes?| page)?|project page))$/i;
const DOC_LEAD=/^(?:(?:please|can you|could you|would you)\s+)*(?:research|search(?: the web)?(?: for)?|look up|verify online|browse(?: the web for)?)\s+/i;
const DOC_NEXT=/(?:[,;]\s*|\s+)(?:and\s+then|then|finally|after that)\s+/i;
const DOC_TEXT=/\b(?:in (?:this )?chat|text[- ]only|as (?:plain )?text|answer here)\b/i;
const DOC_RESULT=/^(?:please\s+)?(?:write|give|produce|prepare|create|make|draft)\s+(?:(?:a|an|the|me)\s+)?(?:(?:concise|brief|detailed|clear|readable|short|side-by-side|structured|technical|simple|public|source-based)\s+)*(?:comparison|summary|analysis|explanation|overview|report)(?:\s+(?:with (?:citations|sources|references|links)|of (?:the )?(?:sources|documentation|results)))?\s+(?:in (?:this )?chat|text[- ]only|as (?:plain )?text)\s*[.!?]?$/i;
const PRIVATE_VALUE=/\b(?:aadhaar|aadhar|social security|ssn|passport|employee|customer|patient|taxpayer|bank account|credit card|debit card|account|payroll|medical record|phone|mobile|contact|routing|tracking)\s*(?:number|id|no\.?|identifier|code|[:=])?\s*(?:[A-Za-z]{0,3}[- ]?)?\d{3,}\b|\b\d{4}[- ]\d{4}[- ]\d{4}\b|\b\d{3}[- ]\d{3}[- ]\d{4}\b|\b\d{8,}\b|\b(?:slack|teams|discord|notion|gmail|outlook|sharepoint|jira)\b[^\r\n]{0,80}\b(?:channel|workspace|mailbox|inbox|employee|internal|hr|record|account|messages?|project id)\b|\b(?:employee|payroll|customer|patient|personal|confidential|internal|proprietary|private)\s+(?:records?|data|id|number|documentation|files?|details?|account|database|project)\b|\b(?:our|my)\s+(?:hr|company|organisation|organization|employee|payroll|internal|private|client|customer|project|team|repository)\b|\b(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/i;
function publicDocumentationLabel(raw){
 if(typeof raw!=='string'||raw.length>120||!DOC_END.test(raw))return false;
 const family=PUBLIC_DOC_FAMILY.exec(raw);if(!family)return false;
 const rest=raw.slice(family[0].length).trim().toLowerCase();
 if(!rest)return false;
 const words=rest.split(/\s+/);
 // Versions are bounded, position-specific; numbers in arbitrary qualifiers,
 // arbitrary names, addresses and opaque identifiers cannot become topics.
 if(/^(?:v)?\d{1,2}(?:\.\d{1,2}){0,2}$/.test(words[0]))words.shift();
 return words.length>0&&words.length<=9&&words.every(w=>PUBLIC_DOC_TOPIC.has(w));
}
function publicDocumentationScope(raw){
 const lead=DOC_LEAD.exec(raw);if(!lead||!DOC_TEXT.test(raw))return null;
 const boundary=DOC_NEXT.exec(raw.slice(lead[0].length));
 if(!boundary){
  const remainder=raw.slice(lead[0].length);
  return /\b(?:and|plus|along with)\b/i.test(remainder)&&/\b(?:documentation|docs|guide|manual|specification|release page|reference|spec)\b/i.test(remainder)?{labels:[],allowed:false}:null;
 }
 const research=raw.slice(lead[0].length,lead[0].length+boundary.index).trim();
 const output=raw.slice(lead[0].length+boundary.index+boundary[0].length).trim();
 const labels=research.split(/\s+(?:and|plus|along with)\s+/i).map(x=>x.trim());
 // Only this composite documentation-in-chat intent is scoped here; ordinary
 // unrelated public search still uses the original classification path.
 if(labels.length<2||!labels.some(label=>/\b(?:documentation|docs|guide|manual|specification|release page|reference|spec)\b/i.test(label)))return null;
 return {labels,allowed:labels.length<=3&&labels.every(publicDocumentationLabel)&&DOC_RESULT.test(output)};
}
function publicQueryAllowed(raw){
  if(typeof raw!=='string'||!raw.trim()||raw.length>4000||PRIVATE.test(raw)||PRIVATE_VALUE.test(raw))return false;
  const scope=publicDocumentationScope(raw.trim());
  return !scope||scope.allowed;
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
module.exports={standalonePublicDate,publicQueryAllowed,publicDocumentationScope,publicDocumentationLabel,planPublicSearch,rankPublicEvidence,researchPublicSearch,searchStatusMessage,exactDateExcerpt};
