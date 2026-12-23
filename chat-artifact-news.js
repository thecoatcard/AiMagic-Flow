'use strict';
// This route only handles explicitly requested public news documents. It
// never follows arbitrary publisher URLs or sends private conversation data.
const {planNewsSearch,publicUrl,isArticleUrl,filterSearchArticles}=require('./chat-news-search');
const {publicQueryAllowed}=require('./chat-query-plan');
const {publicEvidence}=require('./chat-artifacts');
const clean=(text,max=300)=>String(text||'').replace(/\s+/g,' ').trim().slice(0,max);
const DETAIL=/\b(?:detailed|in.depth|comprehensive|proper news|full (?:news|articles?|details)|not (?:only|just) headlines|more than headlines|news details)\b/i;
function planArtifactNews(query,prompt){
  if(!publicQueryAllowed(query)||!publicQueryAllowed(prompt))return null;
  const subject=clean(query.replace(/\s+(?:and\s+)?(?:make sure|ensure)(?=\s)[\s\S]*$/i,'').replace(/\s+(?:and\s+)?(?:not (?:only|just) headlines|with (?:proper |full |detailed )?news details)\s*$/i,''),300);
  if(!subject||!planNewsSearch(subject,[]))return null;
  const broad=/\b(?:india(?:n)?\s+(?:and|to|plus|as well as|&|through)\s+(?:the\s+)?(?:world|international|global)|(?:world|international|global)\s+(?:and|plus|&|as well as)\s+india(?:n)?)\b/i.test(subject);
  const fresh=/\b(?:today(?:['’]s|s)?|this morning|this evening)\b/i.test(subject)?"today's":"latest";
  const regions=broad?[{name:'India',query:fresh+' India news'},{name:'World',query:fresh+' world news'}]:[{name:planNewsSearch(subject,[]).region,query:subject}];
  return {detailed:DETAIL.test(prompt),regions};
}
const words=x=>new Set(clean(x,350).toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(w=>!['the','and','for','from','with','news','today','latest','live','updates','says','said','this','that'].includes(w))||[]);
function similarity(a,b){
  const x=words(a),y=words(b),overlap=[...x].filter(w=>y.has(w)).length;
  return {overlap,score:overlap/Math.max(1,Math.min(x.size,y.size))};
}
function host(url){try{return new URL(url).hostname.toLowerCase().replace(/^www\./,'');}catch{return '';}}
function providesDetail(snippet,title){
  const text=clean(snippet,700);if(text.length<65)return false;
  const original=words(title),extra=[...words(text)].filter(w=>!original.has(w));
  return extra.length>=6;
}
function matchingDetail(story,hits,regionPlan){
  if(!Array.isArray(hits))return null;
  const candidates=[];
  for(const hit of hits){
    const url=publicUrl(hit?.url),title=clean(hit?.title,240),snippet=clean(hit?.snippet,700);
    if(!url||!isArticleUrl(url)||!providesDetail(snippet,story.title))continue;
    const {overlap,score}=similarity(story.title,title);
    if(overlap<3||score<.7)continue;
    const samePublisher=host(url)===story.publisherHost;
    const independentlyDated=filterSearchArticles([hit],regionPlan,{name:'Detail',terms:null}).length>0;
    // A search result without a verified date can only corroborate a close
    // headline match from the *same* publisher as the dated RSS record.
    if(!independentlyDated&&(!samePublisher||score<.8))continue;
    if(!independentlyDated&&/^(?:\d{1,2}\s+(?:minute|hour|day)s?\s+ago|\d{4}-\d{2}-\d{2}|[A-Za-z]{3,9}\s+\d{1,2},?\s+20\d{2})\b/i.test(snippet))continue;
    candidates.push({url,title,snippet,score:score+(samePublisher?.2:0)});
  }
  candidates.sort((a,b)=>b.score-a.score||b.snippet.length-a.snippet.length);
  return candidates[0]||null;
}
async function collectArtifactNews(plan,{search,lookup,signal,onActivity=()=>{}}){
  if(!plan||signal?.aborted)return {evidence:[],missing:[],aborted:!!signal?.aborted};
  const groups=await Promise.all(plan.regions.map(async region=>{
    const rows=await Promise.resolve().then(()=>search(region.query,{signal,history:[]})).catch(()=>[]);
    return {region,rows:Array.isArray(rows)?rows:[]};
  }));
  if(signal?.aborted)return {evidence:[],missing:[],aborted:true};
  const evidence=[],missing=[];
  if(!plan.detailed){
    for(const {region,rows} of groups){const items=publicEvidence(rows);if(!items.length)missing.push(region.name);for(const item of items)evidence.push({...item,text:region.name+'\n'+item.text});}
    return {evidence,missing,aborted:false};
  }
  onActivity('Finding article details');
  // At most six detail lookups, batches of three, within a shared deadline.
  // A verified feed headline alone never satisfies a detailed news request.
  const controller=new AbortController(),abort=()=>controller.abort(signal?.reason),timer=setTimeout(()=>controller.abort(),12000);
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  try{
    const perRegion=Math.floor(6/Math.max(1,groups.length));
    const jobs=groups.flatMap(({region,rows})=>rows.slice(0,perRegion).map(story=>({region,story})));
    const resolved=[];
    for(let i=0;i<jobs.length&&!controller.signal.aborted;i+=3){
      const batch=await Promise.all(jobs.slice(i,i+3).map(async({region,story})=>{
        if(!story?.title||!story.publisher||!story.publishedAt||!isArticleUrl(story.url))return null;
        if(providesDetail(story.snippet,story.title))return {region,story,detail:{title:story.title,url:story.url,snippet:clean(story.snippet,700)}};
        if(!lookup)return null;
        const regionPlan=planNewsSearch(region.query,[]);
        if(!regionPlan)return null;
        const query=clean(story.title+' '+story.publisher,240);
        if(!publicQueryAllowed(query))return null;
        const hits=await Promise.resolve().then(()=>lookup(query,{signal:controller.signal,timeFilter:regionPlan.exactToday?'d':'w',region:regionPlan.gl==='IN'?'in-en':undefined,limit:6,timeoutMs:4500})).catch(()=>[]);
        if(controller.signal.aborted)return null;
        const detail=matchingDetail(story,hits,regionPlan);
        return detail?{region,story,detail}:null;
      }));
      resolved.push(...batch.filter(Boolean));
    }
    if(signal?.aborted)return {evidence:[],missing:[],aborted:true};
    const used=new Set();
    for(const {region,story,detail} of resolved){
      if(used.has(detail.url))continue;used.add(detail.url);
      // Preserve both the timestamp provenance and the exact excerpt link.
      evidence.push({heading:clean(region.name+': '+story.title,150),url:detail.url,text:[region.name,story.title,'Reported by '+story.publisher+'; dated news feed '+story.publishedAt,'Date source: '+story.url,'Public search excerpt (not full article): '+detail.snippet,'Excerpt source: '+detail.url].join('\n')});
    }
    for(const {region} of groups)if(!evidence.some(item=>item.text.startsWith(region.name+'\n')))missing.push(region.name);
    return {evidence,missing,aborted:false};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
module.exports={planArtifactNews,collectArtifactNews,matchingDetail,providesDetail};
