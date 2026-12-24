'use strict';
const {searchBingRss}=require('./chat-public-rss');
// Public, date-bounded headline research. Only a fixed search/feed host is
// fetched. Publisher article links are returned, never crawled automatically.
const NEWS_ENDPOINT = 'https://news.google.com/rss/search';
const MAX_FEED_BYTES = 750 * 1024;
const MAX_SEARCHES = 3;
const RESULT_LIMIT = 9;
const COUNTRIES = [
  { name:'India', re:/\b(?:india|indian)\b/i, zone:'Asia/Kolkata', hl:'en-IN', gl:'IN', ceid:'IN:en' },
  { name:'United States', re:/\b(?:united states|usa|u\.s\.|american)\b/i, zone:'America/New_York', hl:'en-US', gl:'US', ceid:'US:en' },
  { name:'United Kingdom', re:/\b(?:united kingdom|britain|british|uk)\b/i, zone:'Europe/London', hl:'en-GB', gl:'GB', ceid:'GB:en' },
  { name:'Canada', re:/\b(?:canada|canadian)\b/i, zone:'America/Toronto', hl:'en-CA', gl:'CA', ceid:'CA:en' },
  { name:'Australia', re:/\b(?:australia|australian)\b/i, zone:'Australia/Sydney', hl:'en-AU', gl:'AU', ceid:'AU:en' },
];
const DEFAULT_COUNTRY = { name:'World', zone:'UTC', hl:'en-US', gl:'US', ceid:'US:en' };
const NEWS_INTENT = /\b(?:news|headlines|current affairs|news roundup|national politics|news briefing|news coverage|top stories|daily briefing|(?:recent|latest|top|major|dated)\s+(?:[a-z0-9-]+\s+){0,4}stories)\b/i;
const DATED_STORIES=/\b(?:[1-9]|one|two|three|four|five|six|seven|eight|nine)\s+(?:[a-z0-9-]+\s+){0,4}(?:stories|articles)\b/i;
const YEAR_RANGE=/\b(20\d{2})\s*(?:[-–—]|to|through|and)\s*(20\d{2})\b/i;
const SINGLE_YEAR=/\b(?:in|during|from|of|for)\s+(20\d{2})\b/i;
function newsDateRange(text,now,zone){
  const pair=text.match(YEAR_RANGE),single=text.match(SINGLE_YEAR);
  if(!pair&&!single)return null;
  const start=Number((pair||single)[1]),end=pair?Number(pair[2]):start;
  const currentYear=Number(calendarDay(now,zone).slice(0,4));
  if(start>end||end>currentYear||end-start>4)return null;
  return {start:start+'-01-01',end:(end+1)+'-01-01'};
}
const IT_NEWS_CONTEXT=/(?:\b(?:IT\s+(?:news|headlines|industry|sector|companies|jobs|developments)|(?:news|headlines|current affairs|updates?)\s+(?:(?:related\s+to|about|on|of|for|from|in)\s+)?IT)\b|^IT$)/;
const TECH_ARTICLE=/\b(?:information technology|technology|tech|software|hardware|cloud computing|cloud services|data cent(?:er|re)s?|artificial intelligence|AI|machine learning|cybersecurity|security breach|ransomware|semiconductors?|chipmakers?|chips?|processors?|computing|smartphones?|IT services|IT sector|IT industry|digital infrastructure|digital services|Microsoft|OpenAI|Google|Alphabet|Apple|Nvidia|Intel|AMD|Oracle|Amazon Web Services|AWS|Meta Platforms|IBM|Infosys|Wipro|TCS)\b/i;
const NON_NEWS_TECH=/\b(?:Stephen King|Pennywise|horror (?:movie|film|series)|box office|movie review|film review|dictionary|word definition|meaning of IT|definition of IT|what does IT mean|what is information technology)\b/i;
const TODAY = /\b(?:today(?:['’]s|s)?|this morning|this evening)\b/i;
const FRESH = /\b(?:today(?:['’]s|s)?|latest|current|currently|breaking|recent|now|this morning|this evening)\b/i;
const PRIVATE_OR_ACTION = /\b(?:gmail|outlook|inbox|my emails?|my mails?|my messages?|my files?|my notes?|my documents?|my drafts?|attached|attachment|uploaded|screenshot|my company|my account|my contacts?|send|reply|forward|post|publish|draft|schedule|delete|edit|write (?:a|an|the) (?:mail|email|message)|subscribe|book|buy)\b/i;
const HISTORICAL = /\b(?:yesterday|last week|last month|last year|in 20\d{2}|on \d{1,2} (?:january|february|march|april|may|june|july|august|september|october|november|december))\b/i;
const NEWS_FILLER=new Set(("i want you to get me please can could would tell show give find fetch bring what is are the a an in of from for about on as and or with at how it today todays latest current currently recent breaking news headlines briefing roundup daily coverage comprehensive top stories morning evening this now national politics political policy policies affairs government updates update details detailed full summary india indian").split(' '));
const clean = (s, max=300) => String(s||'').replace(/\s+/g,' ').trim().slice(0,max);
function calendarDay(time, zone) {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(time));
  return ['year','month','day'].map(type=>parts.find(p=>p.type===type)?.value).join('-');
}
function dateLabel(time,zone) {
  return new Intl.DateTimeFormat('en-GB',{timeZone:zone,day:'numeric',month:'short',year:'numeric'}).format(new Date(time));
}
function planNewsSearch(prompt, history=[], {now=Date.now()}={}) {
  const text=clean(prompt,600).replace(/\u2019/g,"'");
  // Only public information requests. Never hijack a connected-app/write request,
  // uploaded document, screenshot, or a request about an older named date.
  if (!(NEWS_INTENT.test(text)||DATED_STORIES.test(text)&&(/\b(?:news|dates?|sources?|urls?)\b/i.test(text)||YEAR_RANGE.test(text)||SINGLE_YEAR.test(text))) || PRIVATE_OR_ACTION.test(text) || (HISTORICAL.test(text)&&!YEAR_RANGE.test(text)&&!SINGLE_YEAR.test(text))) return null;
  const prior = [...(Array.isArray(history)?history:[])].reverse().find(x=>x?.role==='user'&&NEWS_INTENT.test(String(x.text||''))&&!PRIVATE_OR_ACTION.test(String(x.text||'')));
  const explicitRegion=/\b(?:news|headlines|current affairs)\s+(?:in|of|from|about|for)\s+\w+/i.test(text);
  const globalExplicit=/\b(?:world|global|international)\s+(?:news|headlines|current affairs|briefing|top stories)\b/i.test(text);
  const country=COUNTRIES.find(x=>x.re.test(text)) || (!explicitRegion&&!globalExplicit&&prior&&COUNTRIES.find(x=>x.re.test(String(prior.text)))) || DEFAULT_COUNTRY;
  const range=newsDateRange(text,now,country.zone);
  if((YEAR_RANGE.test(text)||SINGLE_YEAR.test(text))&&!range)return null;
  const exactToday=!range&&TODAY.test(text);
  const recentDays=/\brecent\b/i.test(text)?7:2;
  // Generic "news" can also mean what is current. "Explain national politics"
  // alone is a stable question and should not run a latest-headlines search.
  if (!FRESH.test(text) && !/\b(?:news|headlines|current affairs|top stories|daily briefing|stories)\b/i.test(text)) return null;
  const techScope=IT_NEWS_CONTEXT.test(text)||/\bIT\s+(?:today(?:['’]s)?|latest|recent|daily)\s+news\b/.test(text)||/\b(?:information technology|technology|tech industry|tech sector)\b/i.test(text);
  const bareAmbiguousIt=techScope&&/\bIT\b/.test(text)&&!/\b(?:information technology|technology|tech|software|hardware|cloud|cybersecurity|semiconductor|AI|artificial intelligence|IT\s+(?:industry|sector|companies|jobs|developments|services))\b/i.test(text);
  const assumption=bareAmbiguousIt?'Interpreted "IT" as Information Technology (not the film or novel "It"). Specify "film" or "information technology" to change scope.':undefined;
  const national=/\b(?:national politics|policy|policies|current affairs|political|government)\b/i.test(text);
  // Preserve named subjects instead of forcing every country query into
  // generic politics/policy buckets. Exclude only the words used to request
  // a broad briefing, not the actual news topic.
  const countryRe=country.re?new RegExp(country.re.source,country.re.flags.includes('g')?country.re.flags:country.re.flags+'g'):/$^/g;
  const subject = (techScope?text.replace(/\bIT\b/g,' technology '):text).replace(YEAR_RANGE,' ').replace(SINGLE_YEAR,' ').replace(/\b(?:[0-9]+|one|two|three|four|five|six|seven|eight|nine)[ -]+slide[s]?\b/gi,' ').replace(/\b(?:20\d{2}|slide[s]?|pptx?|powerpoint|deck|editable|story|stories|sources?|urls?|dates?|articles?|dated|major|recent|latest|presentation|requested|create|provide|related|include|including|containing|one|two|three|four|five|six|seven|eight|nine|[0-9]+)\b/gi,' ').replace(countryRe,' ').toLowerCase()
    .match(/[a-z0-9][a-z0-9-]{1,}/g)?.filter(w=>!NEWS_FILLER.has(w))||[];
  const topicTerms=[...new Set(subject)].filter(w=>!techScope||!['it','technology','information','tech','industry','sector','world','global','international'].includes(w));
  const explicitTopic=topicTerms.length>0;
  const topicQuery=topicTerms.map(t=>t==='ai'?'artificial intelligence':t).join(' ');
  const queryScope=country.name==='World'?'world':country.name;
  const globalBriefing=country===DEFAULT_COUNTRY&&topicTerms.every(w=>['world','global','international'].includes(w));
  // A World section is a geographic editorial request, distinct from generic
  // topic research whose default locale is US English. Do not treat a query
  // such as "AI news" or "World Cup news" as an exclusive regional section.
  const worldScope=country===DEFAULT_COUNTRY&&(globalExplicit||/\b(?:world|global|international)\s+(?:technology|tech|IT)(?:\s+(?:technology|tech|IT|industry|sector)){0,3}\s+news\b/i.test(text));
  const topics=techScope?[{name:'Technology and IT',query:clean((country===DEFAULT_COUNTRY?'':queryScope+' ')+(topicTerms.length?topicQuery+' ':'')+'technology IT industry news',160),terms:null,topicTerms,technology:true}]:globalBriefing?[
    {name:'International affairs',query:'international diplomacy government news',terms:/\b(?:government|minist(?:er|ry)|president|prime minister|diplomat|diplomatic|diplomacy|summit|election|parliament|legislation|united nations|senate|cabinet|treaty|agreement|sanction|coalition)\b/i},
    {name:'Global economy',query:'global economy markets trade news',terms:/\b(?:economy|economic|markets?|trade|finance|inflation|central bank|budget|investment|shares|stocks|currency|rates|tariffs|oil|growth)\b/i},
    {name:'World current affairs',query:'world news latest',terms:null},
  ]:country!==DEFAULT_COUNTRY&&!explicitTopic?[
    { name:'National politics', query:queryScope+' national politics parliament', terms:/\b(?:politic|political|parliament|election|government|minist(?:er|ry)|cabinet|congress|bjp|senate|president|prime minister|modi|party|assembly|opposition|vote|coalition|court)\b/i },
    { name:'Policy and economy', query:queryScope+' government policy economy', terms:/\b(?:policy|policies|economy|economic|budget|tax|regulation|bill|legislation|law|court|scheme|cabinet|minist(?:er|ry)|government|rbi|trade|finance|inflation|jobs|investment)\b/i },
    { name:'National current affairs', query:queryScope+' latest national news', terms:null },
  ]:[{ name: national?'Politics and current affairs':'Top stories', query:explicitTopic?clean((country===DEFAULT_COUNTRY?'':queryScope+' ')+topicQuery+' news',160):queryScope+' top news', terms:null, topicTerms }];
  const day=calendarDay(now,country.zone);
  return { topic:clean(text,180), region:country.name, zone:country.zone, hl:country.hl, gl:country.gl, ceid:country.ceid,
    day, dateLabel:dateLabel(now,country.zone), exactToday, range, recentDays, now,worldScope, ...(assumption&&{ambiguousTerm:'IT',assumption}), topics:topics.slice(0,MAX_SEARCHES) };
}

function xmlText(value) {
  return String(value||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1')
    .replace(/<[^>]*>/g,' ')
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(all,key)=>{
      const map={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
      if(map[key.toLowerCase()]!==undefined)return map[key.toLowerCase()];
      const code=key.toLowerCase().startsWith('#x')?parseInt(key.slice(2),16):Number(key.slice(1));
      return Number.isInteger(code)&&code>0&&code<=0x10ffff?String.fromCodePoint(code):' ';
    }).replace(/\s+/g,' ').trim();
}
const tag=(xml,name)=>xml.match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'>','i'))?.[1]||'';
function publicUrl(value) {
  try {
    const url=new URL(xmlText(value));
    if(url.protocol!=='https:'||url.username||url.password||(url.port&&url.port!=='443'))return null;
    const host=url.hostname.toLowerCase();
    if(!host.includes('.')||/(?:^|\.)(?:localhost|local|internal|lan|home)$/.test(host)||/^\[|^\d+(?:\.\d+){3}$/.test(host))return null;
    url.hash='';
    return url.href;
  }catch{return null;}
}
function isArticleUrl(value) {
  const safe=publicUrl(value);if(!safe)return false;
  const url=new URL(safe);
  if(url.hostname==='news.google.com')return /^\/(?:rss\/)?articles\/[A-Za-z0-9_-]{20,}\/?$/.test(url.pathname);
  const parts=url.pathname.split('/').filter(Boolean);
  if(!parts.length)return false;
  const tail=parts.at(-1).replace(/\.(?:html?|cms|aspx?)$/i,'');
  if(/^(?:index|home|news|latest(?:-news)?|breaking(?:-news)?|india|national|world|politics|policy|current-affairs|business|economy|news-today|top-stories|live|rss|category|topics|search|articles|story|stories)$/i.test(tail))return false;
  return /\d{5,}|\d{4}[-_/]\d{2}[-_/]\d{2}/.test(url.pathname)||tail.split(/[-_]/).length>=4||/\.(?:html?|cms|aspx?)$/i.test(url.pathname)&&tail.length>=18;
}
function storyTitle(title) {
  return title.split(/\s+/).length>=4&&!/^(?:latest|breaking|top|today(?:'s)?|india|world|national)?\s*(?:news|headlines|current affairs)\s*(?:today|online|live|updates|roundup|headlines|breaking news|news updates|[|:\-–].*)?$/i.test(title);
}
function sourceKey(source, url) {
  try {return new URL(source||url).hostname.toLowerCase().replace(/^www\./,'');}catch{return clean(source,70).toLowerCase();}
}
function dateIsValid(ms,plan) {
  if(!Number.isFinite(ms)||ms>plan.now+60000)return false;
  if(plan.range){const day=calendarDay(ms,plan.zone);return day>=plan.range.start&&day<plan.range.end;}
  if(plan.exactToday)return calendarDay(ms,plan.zone)===plan.day;
  return ms>=plan.now-(plan.recentDays||2)*86400000;
}
// Geography is supported by the story itself, never the search query label
// or the publisher's country. India-based publishers can report world news.
const INDIA_CUE=/\b(?:India|Indian|Delhi|Mumbai|Bengaluru|Bangalore|Chennai|Kolkata|Modi|BJP|AAP|Lok Sabha|Rajya Sabha|RBI|NITI Aayog|Maharashtra|Karnataka|Kerala|Tamil Nadu|Gujarat|Punjab|Uttar Pradesh|Bihar|Rajasthan|West Bengal|Jammu|Kashmir|Telangana|Odisha|Assam|Haryana|Madhya Pradesh|Chhattisgarh|Jharkhand|Uttarakhand|Himachal Pradesh|Goa|Andhra Pradesh|Arunachal Pradesh|Manipur|Meghalaya|Mizoram|Nagaland|Sikkim|Tripura|Puducherry|Ladakh|UP government|Election Commission of India|Union Cabinet|Union Minister|Union Budget|Supreme Court of India|Derek O'Brien)\b/i;
const FOREIGN_ACTOR=/\b(?:United States|USA|United Kingdom|Britain|British|American|Canada|Canadian|Mexico|Mexican|Brazil|Brazilian|Argentina|Argentine|Chile|Colombia|Peru|France|French|Germany|German|Italy|Italian|Spain|Spanish|Portugal|Poland|Dutch|Netherlands|Belgium|Switzerland|Swiss|Sweden|Swedish|Norway|Norwegian|Finland|Denmark|Danish|Ireland|Irish|Scotland|Scottish|Austria|Greece|Greek|Czech|Hungary|Romania|European Union|Europe|European|European Central Bank|Eurozone|Bank of England|Federal Reserve|Wall Street|Washington|White House|New York|London|Paris|Berlin|Brussels|Moscow|Kremlin|Russia|Russian|Ukraine|Ukrainian|Kyiv|China|Chinese|Beijing|Taiwan|Taiwanese|Hong Kong|Japan|Japanese|Tokyo|Korea|Korean|Seoul|Singapore|Malaysia|Indonesia|Philippines|Vietnam|Thailand|Myanmar|Bangladesh|Pakistan|Afghanistan|Nepal|Sri Lanka|Maldives|Bhutan|Australia|Australian|New Zealand|Pacific Islands|Israel|Israeli|Gaza|Palestinian|Palestine|Lebanon|Syria|Iraq|Iran|Iranian|Tehran|Saudi Arabia|Qatar|Kuwait|Bahrain|Oman|Yemen|United Arab Emirates|Turkey|Turkish|Egypt|Egyptian|Sudan|South Africa|Kenya|Nigeria|Ethiopia|Somalia|Congo|Morocco|Algeria|Tunisia|Libya|Zimbabwe|Ghana|Venezuela|Cuba|Haiti|Panama|Greenland|United Nations|UN Security Council|NATO|ASEAN|African Union|International Monetary Fund|IMF|World Bank|World Trade Organization|WTO|G7|G20|OPEC|world leaders|global leaders|global markets|international summit|international treaty|international agreement|international coalition)\b/i;
const FOREIGN_ABBR=/\b(?:US|U\.S\.|UK|U\.K\.|EU|UN)\b/;
function worldStoryMatches(title,snippet='',url='',publisherHost=''){
 const head=clean(title,240),body=clean(snippet,700);
 // A publisher's explicit India desk is positive evidence of the domestic
 // subject. Do not re-label it merely because it mentions a global backdrop.
 let path='',host='';try{const parsed=new URL(url);path=parsed.pathname;host=parsed.hostname;}catch{}
 const indiaDesk=/\/(?:india|india-news)(?:\/|$)/i.test(path)||(/\/(?:national|national-news|states)(?:\/|$)/i.test(path)&&/(?:\.in$|(?:^|\.)(?:thehindu|indianexpress|hindustantimes|ndtv)\.com$)/i.test(host));
 const foreignHead=FOREIGN_ACTOR.test(head)||FOREIGN_ABBR.test(head)||/\b(?:worldwide|global rollout|international rollout)\b/i.test(head);
 if(indiaDesk||INDIA_CUE.test(head.replace(/\b(?:Punjab|Kashmir)\b/gi,' '))||(!foreignHead&&INDIA_CUE.test(head)))return false;
 const indianPublisher=/(?:\.in$|(?:^|\.)(?:thehindu|indianexpress|hindustantimes|ndtv)\.com$)/i.test(String(publisherHost||host));
 if(!foreignHead&&indianPublisher&&/\b(?:central government|union government|state government|national parliament|chief minister|central bank|supreme court)\b/i.test(head))return false;
 // A clear foreign actor may coexist with an incidental India mention in
 // the excerpt. Without one, do not turn an India-local story into World.
 if(!foreignHead&&INDIA_CUE.test(body))return false;
 const foreignBody=FOREIGN_ACTOR.test(body)||FOREIGN_ABBR.test(body);
 const foreignDesk=/\/(?:world|world-news|international|international-news|global-news)(?:\/|$)/i.test(path);
 return foreignHead||foreignBody||foreignDesk;
}
function relevantStory(title, snippet, topic, plan, publisher, url) {
  const text=title+' '+snippet;
  if(topic.technology&&(!TECH_ARTICLE.test(text)||NON_NEWS_TECH.test(title)||/\b(?:dictionary|glossary)\b/i.test(title)))return false;
  if(topic.terms&&!topic.terms.test(text))return false;
  if(topic.topicTerms?.length){
    const stem=w=>w.replace(/(?:ies)$/,'y').replace(/(?:s)$/,'');
    const words=new Set(text.toLowerCase().match(/[a-z0-9][a-z0-9-]{1,}/g)?.map(stem)||[]);
    const required=topic.topicTerms.map(stem);
    if(required.includes('ai')&&/\bartificial intelligence\b/i.test(text))words.add('ai');
    if(required.includes('ai')&&!words.has('ai'))return false;
    if(!required.some(w=>words.has(w)))return false;
  }
  // A national India briefing requires explicit Indian context in the article
  // evidence. A locally based publisher may also cover unrelated foreign news.
  if(plan.region==='India'){
    const india=INDIA_CUE.test(title)||(/\/(?:india|india-news)(?:\/|$)/i.test(new URL(url).pathname))||(!FOREIGN_ACTOR.test(title)&&!FOREIGN_ABBR.test(title)&&INDIA_CUE.test(snippet));
    // A local publisher is not enough: it may cover a foreign-only story.
    // Ambiguous national institutions need an explicitly Indian cue.
    if(!india) return false;
  }
  if(plan.worldScope&&!worldStoryMatches(title,snippet,url,publisher))return false;
  return true;
}
function parseNewsFeed(xml, plan, topic) {
  const result=[];
  for(const m of String(xml||'').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)){
    if(result.length>=16)break;
    const item=m[1],publisher=clean(xmlText(tag(item,'source')),100);
    const sourceUrl=publicUrl(item.match(/<source\b[^>]*\burl=["']([^"']+)["']/i)?.[1]||'');
    const url=publicUrl(tag(item,'link'));
    if(!url||!isArticleUrl(url)||!publisher||!sourceUrl)continue;
    let title=clean(xmlText(tag(item,'title')),240);
    if(title.endsWith(' - '+publisher))title=title.slice(0,-publisher.length-3).trim();
    const ms=Date.parse(xmlText(tag(item,'pubDate')));
    const host=sourceKey(sourceUrl,url);
    if(!dateIsValid(ms,plan)||!storyTitle(title)||!relevantStory(title,'',topic,plan,host,url))continue;
    result.push({title,url,publisher,publisherHost:host,publishedAt:new Date(ms).toISOString(),publishedDate:calendarDay(ms,plan.zone),topic:topic.name,source:'Google News RSS'});
  }
  return result;
}
function relativeOrAbsoluteDate(snippet,now){
  const text=clean(snippet,700),rel=text.match(/^(\d{1,2})\s+(minute|hour|day)s?\s+ago\b/i);
  if(rel)return {ms:now-Number(rel[1])*({minute:60000,hour:3600000,day:86400000}[rel[2].toLowerCase()])};
  const date=text.match(/^(?:[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+20\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\.?\s+20\d{2}|20\d{2}-\d{2}-\d{2})(?=\s*[\u00b7|\u2013\u2014\-:,;)]|\s|$)/);
  if(!date)return {ms:NaN};
  // A calendar date reported by a search source is not a local-midnight
  // instant. Parse in UTC to preserve its day and retain it separately.
  const raw=date[0].replace(/\./g,''),isoMatch=raw.match(/^(20\d{2})-(\d{2})-(\d{2})$/),ms=Date.parse(isoMatch?raw:raw+' GMT');
  if(!Number.isFinite(ms))return {ms:NaN};
  const parsed=new Date(ms);
  if(isoMatch){if(parsed.getUTCFullYear()!==Number(isoMatch[1])||parsed.getUTCMonth()+1!==Number(isoMatch[2])||parsed.getUTCDate()!==Number(isoMatch[3]))return {ms:NaN};}
  else{const day=Number(raw.match(/\b(\d{1,2})\b/)?.[1]);if(!day||parsed.getUTCDate()!==day)return {ms:NaN};}
  return {ms,publishedDate:parsed.toISOString().slice(0,10)};
}
function filterSearchArticles(results,plan,topic){
  return (Array.isArray(results)?results:[]).flatMap(r=>{
    const url=publicUrl(r?.url),title=clean(r?.title,240),snippet=clean(r?.snippet,500);
    const {ms,publishedDate}=relativeOrAbsoluteDate(snippet,plan.now);
    const inWindow=publishedDate?(publishedDate<=plan.day&&(plan.range?publishedDate>=plan.range.start&&publishedDate<plan.range.end:plan.exactToday?publishedDate===plan.day:publishedDate>=calendarDay(plan.now-(plan.recentDays||2)*86400000,plan.zone))):dateIsValid(ms,plan);
    if(!url||!isArticleUrl(url)||!storyTitle(title)||!inWindow)return [];
    const publisher=sourceKey('',url);
    if(!relevantStory(title,snippet,topic,plan,publisher,url))return [];
    return [{title,url,publisher,publisherHost:publisher,publishedAt:new Date(ms).toISOString(),publishedDate:publishedDate||calendarDay(ms,plan.zone),topic:topic.name,source:'DuckDuckGo',snippet}];
  });
}
function filterBingNews(results,plan,topic){
  return (Array.isArray(results)?results:[]).flatMap(row=>{
    const title=clean(row?.title,240),url=publicUrl(row?.url),snippet=clean(row?.snippet,700),publisher=clean(row?.publisher,100),ms=Date.parse(row?.publishedAt);
    if(!url||!isArticleUrl(url)||!publisher||!storyTitle(title)||!dateIsValid(ms,plan)||!relevantStory(title,snippet,topic,plan,publisher,url))return [];
    if(!/\b(?:stocks?|markets?|invest(?:ment|ing)?|finance)\b/i.test(topic.query)&&/\b(?:stock[s]? to buy|stock[s]? under|buy hand over fist|stock that.s a better buy|prediction:|want to make a fortune|investment advice)\b/i.test(title))return [];
    return [{title,url,snippet,publisher,publisherHost:sourceKey('',url),publishedAt:new Date(ms).toISOString(),publishedDate:calendarDay(ms,plan.zone),topic:topic.name,source:'Bing News RSS'}];
  });
}
function wordSet(title){
  return new Set(title.toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(x=>!['the','and','for','with','from','after','said','says','india','indian'].includes(x))||[]);
}
const GENERIC_PAIRS=new Set(['lok sabha','rajya sabha','prime minister','union minister','chief minister','union cabinet','supreme court','high court','election commission','state government','central government','india government','public policy','new delhi','national politics','national news','current affairs','global economy','india news','indian government','today news','latest news','policy economy','national affairs','top headlines','india parliament','government policy']);
function issuePairs(title){
  const words=title.toLowerCase().match(/[a-z0-9]{3,}/g)||[];const skip=/^(?:the|and|for|with|from|after|says|said|will|new|india|indian)$/;const pairs=new Set();
  for(let i=1;i<words.length;i++){if(skip.test(words[i-1])||skip.test(words[i]))continue;const p=words[i-1]+' '+words[i];if(!GENERIC_PAIRS.has(p)&&!/\d/.test(p))pairs.add(p);}
  return pairs;
}
function duplicateStory(a,b){
  if(a.url===b.url)return true;
  const x=wordSet(a.title),y=wordSet(b.title),same=[...x].filter(t=>y.has(t)).length;
  if(same>=3&&same/Math.max(x.size,y.size)>=0.7)return true;
  // Same-day coverage often paraphrases a single event across publishers.
  // Avoid filling one category with repeated specific issues; retain different
  // subjects that merely mention the same common institution.
  return a.topic===b.topic&&same>=3&&same/Math.max(x.size,y.size)>=0.5&&[...issuePairs(a.title)].some(p=>issuePairs(b.title).has(p));
}
function headlinePriority(title){
  // Prefer concrete developments over explainers, calendars and opinion pieces.
  let grade=0;
  if(/\b(?:passes|approved|approves|announces|announced|orders|ordered|launches|launched|reports|published|publishes|opens|opened|offers|urges|meets|signed|signs|issues|released|releases|cautions|warns|raises|cuts|extends|agrees|declares)\b/i.test(title))grade+=2;
  if(/\b(?:opinion|editorial|explained|why|how to|what is|what to know|day 20\d{2})\b/i.test(title)||/\?/.test(title))grade-=2;
  return grade;
}
function diversify(buckets,limit=RESULT_LIMIT){
  const sorted=buckets.map(a=>[...a].sort((x,y)=>Number(!!y.snippet)-Number(!!x.snippet)||headlinePriority(y.title)-headlinePriority(x.title)));
  const chosen=[],counts=new Map(),topicCounts=new Map();
  const maxPerTopic=sorted.length>1?Math.ceil(limit/sorted.length):limit;
  let more=true;
  while(more&&chosen.length<limit){
    more=false;
    for(const bucket of sorted){
      if(chosen.length>=limit)break;
      while(bucket.length){
        const story=bucket.shift();
        if(chosen.some(x=>duplicateStory(x,story))||(counts.get(story.publisherHost)||0)>=2||(topicCounts.get(story.topic)||0)>=maxPerTopic)continue;
        chosen.push(story);counts.set(story.publisherHost,(counts.get(story.publisherHost)||0)+1);topicCounts.set(story.topic,(topicCounts.get(story.topic)||0)+1);more=true;break;
      }
    }
  }
  return chosen;
}
async function boundedResponseText(response,limit=MAX_FEED_BYTES){
  const declared=Number(response.headers?.get?.('content-length'));
  if(Number.isFinite(declared)&&declared>limit)throw Error('Feed exceeds size limit');
  if(!response.body?.getReader){
    const text=await response.text();if(Buffer.byteLength(text)>limit)throw Error('Feed exceeds size limit');return text;
  }
  const reader=response.body.getReader(),chunks=[];let size=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();throw Error('Feed exceeds size limit');}chunks.push(Buffer.from(value));}
    return Buffer.concat(chunks).toString('utf8');
  }finally{reader.releaseLock?.();}
}
async function getFeed(topic,plan,{fetchImpl,signal}){
  const url=new URL(NEWS_ENDPOINT);
  url.searchParams.set('q',topic.query+(plan.range?' after:'+plan.range.start+' before:'+plan.range.end:' when:'+(plan.exactToday?'1d':String(plan.recentDays||2)+'d')));
  url.searchParams.set('hl',plan.hl);url.searchParams.set('gl',plan.gl);url.searchParams.set('ceid',plan.ceid);
  const response=await fetchImpl(url.href,{signal,redirect:'error',headers:{accept:'application/rss+xml, application/xml;q=0.9,text/xml;q=0.8','user-agent':'AiMagicFlow/1.0 (public news headlines)'}});
  if(!response.ok)throw Error('News feed is unavailable');
  const xml=await boundedResponseText(response);
  if(!/<rss\b|<feed\b/i.test(xml))throw Error('News feed format was unrecognized');
  return {stories:parseNewsFeed(xml,plan,topic),rawCount:(xml.match(/<item\b/gi)||[]).length};
}
async function collectNewsEvidence(plan,{fetchImpl=globalThis.fetch,searchFallback,newsRss=fetchImpl===globalThis.fetch?searchBingRss:null,preferExcerpts=false,signal,onActivity=()=>{},timeoutMs=6500,withStatus=false}={}){
  const wrap=(results,status)=>withStatus?{results,status}:results;
  if(!plan||signal?.aborted)return wrap([],signal?.aborted?'cancelled':'unavailable');
  const controller=new AbortController(),abort=()=>controller.abort(signal?.reason),timer=setTimeout(()=>controller.abort(),timeoutMs);
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  try{
    onActivity('Searching the web');
    const feeds=await Promise.all(plan.topics.map(async topic=>{
      const rss=getFeed(topic,plan,{fetchImpl,signal:controller.signal}).catch(()=>null);
      const alt=async()=>{
        if(!newsRss||controller.signal.aborted)return null;
        try{const topicText=preferExcerpts&&!plan.range&&topic.topicTerms?.length?topic.topicTerms.map(t=>t==='ai'?'AI technology':t).join(' ')+' announcements companies research':topic.query;
          // News RSS does not reliably honor web-search after:/before: syntax. Query the literal years, then apply the existing strict range filter locally.
          const text=topicText+(plan.range?' '+plan.range.start.slice(0,4)+' '+String(Number(plan.range.end.slice(0,4))-1):plan.worldScope&&plan.exactToday&&plan.topics.length>1?' '+plan.dateLabel:'');
          const raw=await newsRss(text,{news:true,signal:controller.signal,region:plan.region==='World'?(plan.worldScope&&plan.exactToday&&plan.topics.length>1?'us-en':undefined):plan.gl.toLowerCase()+'-en',limit:15,withStatus:true});
          return {stories:filterBingNews(raw?.results,plan,topic),rawCount:raw?.results?.length||0,status:raw?.status};
        }catch{return null;}
      };
      // Detailed artifacts prefer dated publisher excerpts; acquire them in
      // parallel with Google RSS instead of spending several headline searches.
      let primary,secondary;if(preferExcerpts&&newsRss){[primary,secondary]=await Promise.all([rss,alt()]);}
      else{primary=await rss;if((!primary||primary.stories.length<3)&&newsRss)secondary=await alt();}
      if(!primary&&(!secondary||secondary.status==='unavailable'))return null;
      return {stories:[...(secondary?.stories||[]),...(primary?.stories||[])],rawCount:(primary?.rawCount||0)+(secondary?.rawCount||0)};
    }));
    let successful=feeds.filter(Boolean).length,rawCount=feeds.reduce((n,x)=>n+(x?.rawCount||0),0),insufficient=false;
    const buckets=feeds.map(x=>x?.stories||[]);
    let stories=diversify(buckets);
    // One bounded, date-filtered fallback search for a missing category (or
    // the only topic). Unknown publication dates cannot become today's news.
    if((stories.length<3||plan.topics.some(t=>!stories.some(s=>s.topic===t.name)))&&searchFallback&&!controller.signal.aborted){
      const index=plan.topics.findIndex(t=>!stories.some(s=>s.topic===t.name)),topic=plan.topics[index<0?0:index];
      try{
        const fallback=await searchFallback(topic.query+' '+(plan.range?'after:'+plan.range.start+' before:'+plan.range.end:plan.dateLabel),{signal:controller.signal,timeFilter:plan.range?undefined:plan.exactToday?'d':'w',region:plan.gl==='IN'?'in-en':undefined,limit:12});
        if(Array.isArray(fallback)){successful++;rawCount+=fallback.length;}
        else if(fallback?.status==='ok'||fallback?.status==='no_results'||fallback?.status==='insufficient'){successful++;rawCount+=fallback.results?.length||0;insufficient ||= fallback.status==='insufficient';}
        buckets[index<0?0:index].push(...filterSearchArticles(Array.isArray(fallback)?fallback:fallback?.results,plan,topic));
        stories=diversify(buckets);
      }catch{}
    }
    if(signal?.aborted)return wrap([],'cancelled');
    const status=stories.length?'ok':rawCount||insufficient?'insufficient':successful?'no_results':'unavailable';
    onActivity(stories.length?'Received '+stories.length+' web search results':status==='insufficient'?'News results lacked dated evidence':status==='unavailable'?'News search unavailable':'News search returned no results');
    return wrap(stories,status);
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
const md=s=>clean(s,650).replace(/[\\`*_{}\[\]<>]/g,'\\$&');
const mdUrl=s=>s.replace(/\(/g,'%28').replace(/\)/g,'%29');
function renderNewsDigest(plan,stories,{voice=false}={}){
  const headline=plan.range?'news from '+plan.range.start.slice(0,4)+' through '+String(Number(plan.range.end.slice(0,4))-1):plan.exactToday?'news published '+plan.dateLabel:'latest news as of '+plan.dateLabel;
  const scope=plan.region==='World'?'':plan.region+' ';
  if(!stories.length)return 'I could not verify '+(plan.exactToday?'today\'s':'recent')+' '+(scope?scope.trim()+' ':'')+'headlines for '+plan.dateLabel+'. The available search results did not contain enough dated, article-specific evidence. I won\'t substitute publisher homepages or guess the news.';
  if(voice){
    const lines=[scope+headline+'.'];
    for(const s of stories.slice(0,4))lines.push(s.title+' (reported by '+s.publisher+').');
    if(stories.length<3)lines.push('Coverage is limited; I could not verify a complete roundup.');
    return lines.join(' ');
  }
  const lines=['## '+scope+headline,'Dated, article-specific headlines grouped by topic. Full article bodies were not fetched.'];
  if(plan.assumption)lines.push('*Note: '+plan.assumption+'*');
  for(const topic of plan.topics){
    const rows=stories.filter(s=>s.topic===topic.name);if(!rows.length)continue;
    lines.push('### '+topic.name);
    for(const s of rows){
      lines.push('- **'+md(s.title)+'** — '+md(s.publisher)+', '+(s.publishedDate?dateLabel(Date.parse(s.publishedDate),'UTC'):dateLabel(Date.parse(s.publishedAt),plan.zone))+'. ['+(s.source==='Google News RSS'?'Open article via Google News':'Read article')+']('+mdUrl(s.url)+')'+(s.snippet?' — '+md(s.snippet):''));
    }
  }
  const missed=plan.topics.filter(t=>!stories.some(s=>s.topic===t.name)).map(t=>t.name);
  if(stories.length<5||missed.length)lines.push('Coverage is limited'+(missed.length?'; no verified dated articles for '+missed.join(', '):'')+'. Other stories may exist.');
  return lines.join('\n\n');
}
async function runPublicNewsRequest({plan,signal,onActivity=()=>{},sendText=()=>{},voice=false,research=collectNewsEvidence,searchFallback}){
  const stories=await Promise.resolve().then(()=>research(plan,{signal,onActivity,searchFallback})).catch(()=>[]);
  if(signal?.aborted)return {text:'',usage:null,sources:[],aborted:true,searchProvider:null};
  const text=renderNewsDigest(plan,stories,{voice});
  onActivity('Writing the response');sendText(text);
  return {text,usage:null,sources:stories.map(x=>({title:x.title,url:x.url,...(x.source==='Google News RSS'&&{redirectUrl:true,sourceLabel:'Google News RSS redirect',publisher:x.publisher})})),aborted:false,searchProvider:stories.length?'Public news search':null};
}
module.exports={NEWS_INTENT,IT_NEWS_CONTEXT,worldStoryMatches,planNewsSearch,publicUrl,isArticleUrl,parseNewsFeed,filterSearchArticles,filterBingNews,diversify,collectNewsEvidence,renderNewsDigest,runPublicNewsRequest,boundedResponseText};
