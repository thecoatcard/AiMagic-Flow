'use strict';
const {explicitArtifactTheme}=require('./chat-artifact-palettes');
// This route only handles explicitly requested public news documents. It
// never follows arbitrary publisher URLs or sends private conversation data.
const {NEWS_INTENT,planNewsSearch,publicUrl,isArticleUrl,filterSearchArticles,filterBingNews,worldStoryMatches}=require('./chat-news-search');
const {publicQueryAllowed}=require('./chat-query-plan');
const {publicEvidence}=require('./chat-artifacts');
const clean=(text,max=300)=>String(text||'').replace(/\s+/g,' ').trim().slice(0,max);
const DETAIL=/\b(?:detailed|in.depth|comprehensive|proper news|full (?:news|articles?|details)|not (?:only|just) headlines|more than headlines|news details|article details|article summaries|with dates? and (?:urls?|sources?)|with (?:urls?|sources?) and dates?)\b/i;
function planArtifactNews(query,prompt){
  if(!publicQueryAllowed(query)||!publicQueryAllowed(prompt))return null;
  query=query.replace(/\u2019/g,"'");prompt=prompt.replace(/\u2019/g,"'");
  // Instructions not to invent/fabricate are positive evidence of a factual request.
  // Exclude the negated verb from creative-intent detection, not the news topic.
  const factualIntent=prompt.replace(/\b(?:do not|don't|never|must not|should not|avoid)\s+(?:invent(?:ing)?|fabricat(?:e|ing)|mak(?:e|ing) up)\b/gi,'');
  if(/\b(?:fictional|imaginary|mock news|creative writing|invent(?:ing)?|fabricat(?:e|ing))\b/i.test(factualIntent))return null;
  let subject=clean(query.replace(/[’‘]/g,"'").replace(/\s+(?:and\s+)?(?:make sure|ensure)(?=\s)[\s\S]*$/i,'').replace(/\s+(?:and\s+)?(?:not (?:only|just) headlines|(?:with|including|containing) (?:proper |full |detailed )?(?:news|article) (?:details|summaries)(?: and sources)?|with (?:dates? and (?:urls?|sources?)|(?:urls?|sources?) and dates?))\s*[.!?]*$/i,''),300);
  if(!subject)return null;
  const counted=prompt.match(/\b([1-9]|one|two|three|four|five|six|seven|eight|nine)\s+((?:[a-z0-9-]+,?\s+){0,9})(stories|articles|headlines)\b/i);
  if(counted&&/\b(?:recent|latest|dated|current|today|top|major)\b/i.test(counted[2])){
    // Separate editorial qualifiers and output instructions from the topic.
    // Keep any explicit date/subject after "stories" in the search.
    const tail=prompt.slice(counted.index+counted[0].length).split(/(?:[.!?;\n]|\s+(?:and\s+)?(?:then\s+)?(?:make|create|build|prepare|generate|export|produce|write)\b)/i)[0];
    const topic=counted[2].replace(/\b(?:genuinely|relevant|verified|credible|important|distinct|major|reliable|real|well-sourced|news)\b|,/gi,' ');
    subject=clean(topic+' news'+(/^\s+(?:on|about|from|in|during|between|for|related to)\s+/i.test(tail)?tail:''),300);
  }
  // Output-prefix routing can consume 'daily news presentation' and leave only
  // the subject. Recover explicit news framing from the original user request,
  // never infer it from arbitrary source text or an assistant/tool response.
  if(!NEWS_INTENT.test(subject)&&NEWS_INTENT.test(prompt)){
    const year=prompt.match(/\b20\d{2}\s*(?:[-–—]|to|through)\s*20\d{2}\b|\b(?:in|during|from)\s+20\d{2}\b/i)?.[0];
    const when=year?' in '+year.replace(/^in\s+/i,''):/\b(?:today(?:['’]s)?|daily)\b/i.test(prompt)?" today's":/\brecent\b/i.test(prompt)?' recent':' latest';
    subject=clean(year?'news about '+subject+when:when.trim()+' news about '+subject,300);
  }
  if(!planNewsSearch(subject,[]))return null;
  const broad=/\b(?:india(?:n)?\s+(?:and|to|plus|as well as|&|through)\s+(?:the\s+)?(?:world|international|global)|(?:world|international|global)\s+(?:and|plus|&|as well as)\s+india(?:n)?)\b/i.test(subject);
  const datePlan=planNewsSearch(subject,[]);
  const fresh=/\b(?:today(?:['’]s|s)?|this morning|this evening)\b/i.test(subject)?"today's":"latest";
  const window=datePlan.range?' in '+datePlan.range.start.slice(0,4)+'–'+String(Number(datePlan.range.end.slice(0,4))-1):'';
  const technology=datePlan.topics.some(t=>t.technology);
  const topic=technology?' technology IT industry':'';
  const regions=broad?[{name:'India',query:fresh+' India'+topic+' news'+window},{name:'World',query:fresh+' world'+topic+' news'+window}]:[{name:planNewsSearch(subject,[]).region,query:subject}];
  // A news presentation needs reported developments, not a headline-only
  // directory. Only an explicit headline-only request opts out.
  const presentation=/\b(?:pptx?|powerpoint|presentation|slide deck|slides)\b/i.test(prompt);
  const headlinesOnly=/\b(?:headlines only|only (?:the )?headlines|just (?:the )?headlines)\b/i.test(prompt)&&!DETAIL.test(prompt);
  const count=counted?.[1]||prompt.match(/\b([1-9]|one|two|three|four|five|six|seven|eight|nine)\s+(?:(?:recent|latest|top|major|dated|technology|IT|AI|news)\s+){0,4}(?:stories|articles|headlines)\b/i)?.[1];
  const requested=count?(Number(count)||({one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9}[count.toLowerCase()])):null;
  return {detailed:DETAIL.test(prompt)||(presentation&&!headlinesOnly),requireOpened:/\b(?:verify|verified)\b/i.test(prompt)&&/\b(?:exact publication date|article URL|article link)\b/i.test(prompt),regions,...(broad&&!requested&&/\b(?:brief(?:ing)?|roundup)\b/i.test(prompt)&&{minRegionalStories:2}),...(requested&&{requestedStories:requested})};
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
    if(!samePublisher)continue; // Cite the same publisher/date as the excerpt instead of misattributing another outlet.
    // News RSS detail hits carry their own publication timestamps. Reject
    // a stale detail even if its headline and publisher match the feed.
    const directlyDated=typeof hit?.publishedAt==='string';
    const checked=directlyDated?filterBingNews([hit],regionPlan,{name:'Detail',terms:null,query:regionPlan.topic}):filterSearchArticles([hit],regionPlan,{name:'Detail',terms:null});
    if(directlyDated&&!checked.length)continue;
    const independentlyDated=checked.length>0;
    if(independentlyDated&&story.publishedDate&&checked[0].publishedDate!==story.publishedDate)continue;
    // A search result without a verified date can only corroborate a close
    // headline match from the *same* publisher as the dated RSS record.
    if(!independentlyDated&&(!samePublisher||score<.8))continue;
    if(!independentlyDated&&/^(?:\d{1,2}\s+(?:minute|hour|day)s?\s+ago|\d{4}-\d{2}-\d{2}|[A-Za-z]{3,9}\s+\d{1,2},?\s+20\d{2})\b/i.test(snippet))continue;
    candidates.push({url,title,snippet,score:score+(samePublisher?.2:0)});
  }
  candidates.sort((a,b)=>b.score-a.score||b.snippet.length-a.snippet.length);
  return candidates[0]||null;
}
async function collectArtifactNews(plan,{search,lookup,openArticle,signal,isCurrent=()=>true,onActivity=()=>{},now=Date.now}={}){
  if(plan?.requireOpened)return collectOpenedNews(plan,{search,openArticle,signal,isCurrent,onActivity,now});
  if(!plan||signal?.aborted)return {evidence:[],missing:[],aborted:!!signal?.aborted};
  // Pass through the explicit World evidence gate even for a future search
  // provider that supplies candidates without the shared planner's filtering.
  const worldScoped=region=>region.name==='World'&&(plan.regions.length>1||planNewsSearch(region.query,[])?.worldScope===true);
  const eligible=(region,story)=>!worldScoped(region)||worldStoryMatches(story?.title,story?.snippet,story?.url,story?.publisherHost);
  const groups=await Promise.all(plan.regions.map(async region=>{
    const original=planNewsSearch(region.query,[]);
    if(!original)return {region,rows:[],status:'insufficient'};
    const retrieve=async query=>{
      if(signal?.aborted)return {rows:[],status:'cancelled'};
      const result=await Promise.resolve().then(()=>search(query,{signal,history:[],withStatus:true})).catch(()=>({status:'unavailable',results:[]}));
      const rows=Array.isArray(result)?result:Array.isArray(result?.results)?result.results:[];
      const accepted=rows.filter(story=>eligible(region,story));
      return {rows:accepted,status:rows.length&&!accepted.length?'insufficient':Array.isArray(result)?(rows.length?'ok':'no_results'):(result?.status||'unavailable')};
    };
    const first=await retrieve(region.query);
    const wanted=plan.requestedStories?Math.max(1,Math.ceil(plan.requestedStories/plan.regions.length)):plan.minRegionalStories||1;
    const usable=first.rows.filter(story=>!plan.detailed||(!isEditorialSource(story)&&story?.title&&story.publisher&&story.publishedAt&&isArticleUrl(story.url)));
    // A second bounded query may help sparse, insufficient or unavailable results.
    // It only changes harmless editorial search wording, never the date/region
    // or the required topic. The original gate checks alternate candidates again.
    let alternate=region.query.replace(/\b(?:industry|sector)\s+(?=news\b)/i,'');
    if(alternate===region.query)alternate=region.query.replace(/\bAI\b/gi,'artificial intelligence');
    if(alternate===region.query)alternate=region.query.replace(/\bnews\b/i,'news reporting');
    const altPlan=alternate!==region.query&&publicQueryAllowed(alternate)?planNewsSearch(alternate,[]):null;
    const sameScope=altPlan&&altPlan.region===original.region&&altPlan.worldScope===original.worldScope&&altPlan.exactToday===original.exactToday&&altPlan.recentDays===original.recentDays&&JSON.stringify(altPlan.range)===JSON.stringify(original.range);
    if(!signal?.aborted&&sameScope&&usable.length<wanted){
      onActivity('Searching an alternate query for missing dated news');
      const second=await retrieve(alternate);
      const accepted=second.rows.filter(story=>original.topics.some(topic=>filterBingNews([story],original,topic).length>0));
      const combined=[...first.rows];
      for(const row of accepted){
        const match=combined.findIndex(old=>old.url===row.url||(similarity(old.title,row.title).overlap>=3&&similarity(old.title,row.title).score>=.85));
        if(match===-1)combined.push(row);
        else if(!providesDetail(combined[match].snippet,combined[match].title)&&providesDetail(row.snippet,row.title))combined[match]=row;
      }
      return {region,rows:combined,status:combined.length?'ok':first.status==='insufficient'||second.status==='insufficient'||second.rows.length?'insufficient':first.status==='no_results'||second.status==='no_results'?'no_results':'unavailable'};
    }
    return {region,...first};
  }));
  if(signal?.aborted)return {evidence:[],missing:[],aborted:true};
  const evidence=[],missing=[];
  const searchStatus=()=>evidence.length?'ok':groups.some(g=>g.rows.length||g.status==='insufficient')?'insufficient':groups.some(g=>g.status==='no_results')?'no_results':'unavailable';
  if(!plan.detailed){
    for(const {region,rows} of groups){const items=publicEvidence(rows);if(!items.length)missing.push(region.name);for(const item of items)evidence.push({...item,text:region.name+'\n'+item.text});}
    return {evidence,missing,aborted:false,status:searchStatus()};
  }
  onActivity('Finding article details');
  // At most twelve detail lookups, batches of three, within a shared deadline.
  // A verified feed headline alone never satisfies a detailed news request.
  const controller=new AbortController(),abort=()=>controller.abort(signal?.reason),timer=setTimeout(()=>controller.abort(),12000);
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  try{
    const perRegion=Math.floor(12/Math.max(1,groups.length));
    const queues=groups.map(({region,rows})=>rows.filter(story=>!isEditorialSource(story)).slice(0,perRegion).map(story=>({region,story})));
    // Alternate category candidates instead of spending the full lookup or
    // story budget on the first region. Already verified publisher excerpts
    // remain useful even if a later detail lookup is throttled.
    const jobs=[];
    for(let index=0;queues.some(queue=>index<queue.length);index++)for(const queue of queues)if(queue[index])jobs.push(queue[index]);
    const verified=jobs.filter(({story})=>story?.title&&story.publisher&&story.publishedAt&&isArticleUrl(story.url));
    const resolved=verified.filter(({story})=>providesDetail(story.snippet,story.title)).map(({region,story})=>({region,story,detail:{title:story.title,url:story.url,snippet:clean(story.snippet,700)}}));
    const pending=verified.filter(({story})=>!providesDetail(story.snippet,story.title));
    let detailBlocked=false,lookups=0,alternateUsed=false;
    const missingRegion=()=>groups.some(({region,rows})=>rows.length>0&&!resolved.some(entry=>entry.region===region));
    for(let i=0;i<pending.length&&!controller.signal.aborted&&!detailBlocked&&(!plan.requestedStories||new Set(resolved.map(entry=>entry.detail.url)).size<plan.requestedStories||missingRegion());i+=3){
      const batch=await Promise.all(pending.slice(i,i+3).map(async({region,story})=>{
        if(!story?.title||!story.publisher||!story.publishedAt||!isArticleUrl(story.url))return null;
        if(providesDetail(story.snippet,story.title))return {region,story,detail:{title:story.title,url:story.url,snippet:clean(story.snippet,700)}};
        if(!lookup)return null;
        const regionPlan=planNewsSearch(region.query,[]);
        if(!regionPlan)return null;
        const query=clean(story.title+' '+story.publisher,240);
        if(!publicQueryAllowed(query))return null;
        const currentWorldBrief=worldScoped(region)&&regionPlan.worldScope&&regionPlan.exactToday&&regionPlan.topics.length>1;
        const retrieve=async q=>{if(lookups>=12||detailBlocked||controller.signal.aborted)return [];lookups++;return Promise.resolve().then(()=>lookup(q,{signal:controller.signal,timeFilter:regionPlan.range?undefined:regionPlan.exactToday?'d':'w',region:regionPlan.gl==='IN'?'in-en':currentWorldBrief?'us-en':undefined,...(currentWorldBrief&&{news:true}),limit:6,timeoutMs:4500})).catch(error=>{if(/limiting automated searches|HTTP (?:429|403)|challenge/i.test(String(error?.message||'')))detailBlocked=true;return [];});};
        const hits=await retrieve(query);
        if(controller.signal.aborted)return null;
        let detail=matchingDetail(story,hits,regionPlan);
        // One alternate exact-headline query per request, only before any provider throttle;
        // share the existing physical budget and do not scrape untrusted article hosts.
        if(!detail&&!alternateUsed&&!detailBlocked&&lookups<12&&Array.isArray(hits)&&hits.length){
          const alternate=clean('"'+story.title+'" '+story.publisher,240);
          if(publicQueryAllowed(alternate)){alternateUsed=true;detail=matchingDetail(story,await retrieve(alternate),regionPlan);}
        }
        return detail&&!isEditorialSource(detail)&&eligible(region,{...story,title:story.title,snippet:detail.snippet,url:detail.url})?{region,story,detail}:null;
      }));
      resolved.push(...batch.filter(Boolean));
    }
    if(signal?.aborted)return {evidence:[],missing:[],aborted:true};
    const used=new Set();
    // Restore category fairness after detail lookups completed in batches.
    const perGroup=groups.map(({region})=>resolved.filter(entry=>entry.region===region));
    const interleaved=[];for(let index=0;perGroup.some(queue=>index<queue.length);index++)for(const queue of perGroup)if(queue[index])interleaved.push(queue[index]);
    for(const {region,story,detail} of interleaved){
      if(plan.requestedStories&&evidence.length>=plan.requestedStories)break;
      if(used.has(detail.url)||evidence.some(item=>{const title=String(item.text||'').split('\n')[1];const match=similarity(title,story.title);return match.overlap>=3&&match.score>=.85;}))continue;used.add(detail.url);
      // Preserve both the timestamp provenance and the exact excerpt link.
      evidence.push({heading:clean(region.name+': '+story.title,150),url:detail.url,publishedAt:story.publishedAt,publisher:story.publisher,text:[region.name,story.title,'Reported by '+story.publisher+'; dated news feed '+(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(story.publishedDate||'')?story.publishedDate:story.publishedAt),'Date source: '+story.url,'Public search excerpt (not full article): '+detail.snippet,'Excerpt source: '+detail.url].join('\n')});
    }
    evidence.sort((a,b)=>groups.findIndex(({region})=>a.text.startsWith(region.name+'\n'))-groups.findIndex(({region})=>b.text.startsWith(region.name+'\n')));
    for(const {region} of groups){
      const count=evidence.filter(item=>item.text.startsWith(region.name+'\n')).length;
      if(!count)missing.push(region.name);
      else if(plan.minRegionalStories&&count<plan.minRegionalStories)missing.push(region.name+': only '+count+' verified '+(count===1?'story':'stories'));
    }
    if(plan.requestedStories&&evidence.length>0&&evidence.length<plan.requestedStories)missing.push('Only '+evidence.length+' of '+plan.requestedStories+' requested stories verified');
    else if(!plan.requestedStories&&groups.length===1&&evidence.length>0&&evidence.length<3)missing.push('Only '+evidence.length+' verified '+(evidence.length===1?'story':'stories')+' available');
    if(detailBlocked&&evidence.length)missing.push('Additional article lookups unavailable');
    return {evidence,missing,aborted:false,status:searchStatus()};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
// Broad news decks prioritize reported developments, rather than editorial
// advice, horoscopes or promotional opinion pieces.
function isEditorialHeadline(title){
  return /^(?:opinion|editorial|commentary|letters to the editor|horoscope|today's horoscope|the world needs|year ender|media alert|press release|sponsored|advertorial|brand spotlight|technology transforms businesses|(?:today(?:['']s)?\s+)?school assembly news|(?:latest )?news bulletin|(?:world|global)\s+20\d{2}\s+in review|news headlines in)\b|\b(?:opinion|editorial|horoscope)\s*[:|]|\b(?:market strategy report|revenue to reach)\b/i.test(String(title||'').trim());
}
function isEditorialSource(story){
  if(isEditorialHeadline(story?.title))return true;
  let path='';try{path=new URL(story?.url).pathname;}catch{}
  return /\/(?:opinion|editorial|advertorial|sponsored|press-releases?|news-releases?|traders-blog)(?:\/|$)/i.test(path);
}
function visibleTitle(value){
  const title=clean(value,500);
  if(title.length<=75)return title;
  let end=title.lastIndexOf(' ',74);
  if(end<12)end=74;
  if(/[\uD800-\uDBFF]/.test(title[end-1]))end--;
  let head=title.slice(0,end).trimEnd();
  // Prefer the last meaningful clause when a comma, colon or dash precedes
  // a dangling subordinate fragment. The region prefix alone is not a clause.
  const clause=[...head.matchAll(/[,;:]|\s[\u2013\u2014]\s/g)].filter(m=>m.index>=20).at(-1);
  const dangling=/\b(?:a|an|the|of|to|in|on|for|with|at|from|by|and|or|but|as|that|which|who|are|is|was|were|be|been|being|has|have|had|can|could|will|would|may|might|should|after|before|about|into|through|over|under|than)$/i;
  if(clause&&(dangling.test(head)||/^\s*(?:how|what|why|where|which|who|when)\b/i.test(head.slice(clause.index+clause[0].length))))head=head.slice(0,clause.index).trimEnd();
  while(dangling.test(head)&&head.lastIndexOf(' ')>=20)head=head.slice(0,head.lastIndexOf(' ')).trimEnd();
  return head.replace(/[.,;:!?\s]+$/u,'')+'\u2026';
}
function splitExcerpt(text,limit){
  const out=[];let rest=String(text||'').trim();
  while(rest.length>limit){
    const sentence=[...rest.slice(0,limit+1).matchAll(/[.!?](?=\s)/g)].at(-1);
    let cut=sentence?sentence.index+1:rest.lastIndexOf(' ',limit);
    if(cut<1)cut=limit;
    if(/[\uD800-\uDBFF]/.test(rest[cut-1]))cut--;
    out.push(rest.slice(0,cut).trim());rest=rest.slice(cut).trim();
  }
  if(rest)out.push(rest);
  return out.filter(part=>/[\p{L}\p{N}]/u.test(part));
}
function visibleExcerpt(text){
  // Feeds often truncate the last sentence. Keep the original in notes.
  const value=text.replace(/^(?:\s*\.{3}|\s*\u2026)\s*/,'').replace(/(?:\.{3}|\u2026)\s*$/,'').trim();
  const boundary=[...value.matchAll(/[.!?](?=\s|$)/g)].at(-1);
  if(boundary&&boundary.index>=30)return value.slice(0,boundary.index+1);
  return value===text?value:value+'\u2026';
}
// Local evidence-only composition: source excerpts never become a fabricated
// full article or a new opinion. The optional curated PowerPoint guidance
// adds a concise regional overview and structured speaker notes.
function newsExcerptPptPlan(evidence,missing=[],{presentationGuidance=false,requestedSlides=null,prompt}={}){
  if(evidence.some(e=>e.record?.kind==="opened_page"))return openedNewsPptPlan(evidence,missing,{requestedSlides,prompt});
  const slides=[{title:'Dated news briefing',body:'Publisher-linked feed/search excerpts. Article pages were not independently opened by this route.',bullets:missing.length?['Limited coverage: '+missing.join(', ')]:['Coverage is based on available publisher-attributed excerpts; publication dates are feed/search metadata.'],notes:'Prepared locally from retrieved article-specific search excerpts. The dates and publisher links come from feed/search metadata, not independent article-page checks. No outside claims are added.'}];
  const references=[],regions=new Map();
  for(const [i,item] of evidence.entries()){
    const lines=String(item.text||'').split('\n');
    const region=lines[0],title=lines[1],attribution=lines[2],dated=lines[3]?.replace(/^Date source: /,''),excerpt=lines[4]?.replace(/^Public search excerpt \(not full article\): /,''),url=lines[5]?.replace(/^Excerpt source: /,'');
    if(lines.length!==6||!region||!title||!attribution?.startsWith('Reported by ')||!isArticleUrl(dated)||!isArticleUrl(url)||url!==item.url||!providesDetail(excerpt,title))throw Error('Incomplete verified news excerpt');
    const label='[S'+(i+1)+']';
    const bodyParts=splitExcerpt(visibleExcerpt(excerpt),200),body=bodyParts.shift();
    const bullets=splitExcerpt(bodyParts.join(' '),140).slice(0,4);
    const notes=[label,region,title,attribution,'Retrieved excerpt (not full article): '+excerpt,...(item.publishedAt?['Feed timestamp: '+item.publishedAt]:[]),'Date source: '+dated,'Excerpt source: '+url].join('\n');
    if(notes.length>2500)throw Error('News excerpt provenance exceeds slide limits');
    slides.push({title:visibleTitle(region+': '+title),body:body+' '+label,bullets,notes});
    references.push({label,title,attribution,url,dated,publishedAt:item.publishedAt});regions.set(region,(regions.get(region)||0)+1);
  }
  if(slides.length<2)throw Error('No verified news excerpts');
  const overview={title:'Coverage at a glance',body:'Dated publisher excerpts by region',bullets:[...regions].map(([region,count])=>region+': '+count+' retrieved '+(count===1?'story':'stories')),notes:'Each article slide has one story and the complete retrieved excerpt in speaker notes. Missing sections remain explicitly disclosed.'};
  // References must be visible, not hidden only in speaker notes. Preserve the complete
  // exact URLs in notes even if a particularly long URL needs multiple visible lines.
  // Pack without silently dropping any publisher, date or URL text.
  const sourceSlides=[];
  for(const x of references){
    const short=x.attribution.replace(/^Reported by /,'').replace('; dated news feed ',' | ').replace(/(\d{4}-\d{2}-\d{2})T[^\s]+/,'$1');
    const attribution=x.label+' '+short,combined=attribution+'\n'+x.url;
    const note=[x.label+' '+x.title,x.attribution,...(x.publishedAt?['Feed timestamp: '+x.publishedAt]:[]),'Date source: '+x.dated,'Excerpt: '+x.url,''].join('\n');
    if(note.length>2500)throw Error('News excerpt provenance exceeds slide limits');
    // An intact URL is a single editable line of text (the renderer can wrap
    // it visually). Do not turn a trailing URL character into its own bullet.
    // Use the larger body field for long links; keep the full URL in notes.
    if(x.label.length+1+x.url.length>230){
      // The existing editable body has a 230-character cap. Keep the whole
      // exceptionally long URL visible as balanced numbered segments instead
      // of silently hiding the rest in notes. The exact intact URL also stays
      // in speaker notes for copying; no shortener or invented destination.
      const chars=[...x.url],total=Math.ceil(chars.length/120),width=Math.ceil(chars.length/total),parts=[];
      for(let j=0;j<total;j++)parts.push(x.label+' URL '+(j+1)+'/'+total+': '+chars.slice(j*width,(j+1)*width).join(''));
      for(let j=0;j<parts.length;j+=4)sourceSlides.push({title:'Sources '+(sourceSlides.length+1),body:attribution+' | Exact full URL in notes; segments below.',bullets:parts.slice(j,j+4),notes:note});
      continue;
    }
    const group=combined.length<=150?{bullets:[combined],body:''}:x.url.length<=150?{bullets:[attribution,x.url],body:''}:{bullets:[attribution],body:x.label+' '+x.url};
    const prev=sourceSlides.at(-1);
    if(prev&&!(group.body&&prev.body)&&prev.bullets.length+group.bullets.length<=4&&prev.notes.length+note.length+1<=2500){prev.bullets.push(...group.bullets);if(group.body)prev.body=group.body;prev.notes+='\n'+note;}
    else sourceSlides.push({title:'Sources '+(sourceSlides.length+1),body:group.body,bullets:[...group.bullets],notes:note});
  }
  for(const slide of sourceSlides)if(!slide.body)slide.body='Publisher, reported date and article URL';
  // An explicit total includes the cover and source slides. Do not insert an
  // optional overview merely because a presentation skill was selected.
  if(requestedSlides===null){if(presentationGuidance)slides.splice(1,0,overview);}
  else if(slides.length+sourceSlides.length===requestedSlides-1)slides.splice(1,0,overview);
  else if(!missing.length&&slides.length+sourceSlides.length===requestedSlides+1)slides.shift();
  slides.push(...sourceSlides);
  if(requestedSlides!==null&&slides.length!==requestedSlides){
    throw Object.assign(Error('Verified stories and visible source details do not fit the requested exact slide count without padding or omitting content.'),{code:'FLOW_NEWS_EXACT_COUNT',availableSlides:slides.length,requestedSlides});
  }
  return {filename:'Dated News Briefing.pptx',title:'Dated news briefing',theme:explicitArtifactTheme(prompt)||(presentationGuidance?'teal':'charcoal'),slides};
}
// Explicit analytical decks still use the same native, source-visible
// provenance appendix, built only from deduplicated retrieved evidence.
function newsVisibleSourceSlides(evidence,missing=[]){
  const sourceSlides=newsExcerptPptPlan(evidence,[],{}).slides.filter(slide=>/^Sources \d+$/.test(slide.title));
  if(missing.length)sourceSlides.unshift({title:'Source coverage limits',body:'These requested categories or article details lacked sufficient dated source evidence.',bullets:missing.slice(0,4).map(item=>clean(item,150)),notes:'No unavailable story was used as an analytical source. Dates are from retrieved feed/search metadata; independent article-page access is not asserted.'});
  return sourceSlides;
}
function newsCoverageError(plan,evidence,prompt,formats){
  if(!formats?.includes('pptx')||!plan?.requestedStories||evidence.length>=plan.requestedStories)return null;
  if(/\b(?:partial briefing|partial deck|as many as (?:you can|available)|whatever (?:you can|is available))\b/i.test(prompt)||/\bif (?:fewer|less) than [a-z0-9]+ (?:stories? )?(?:can be|are) verified,? (?:state|disclose|explain|report|mention) (?:the )?(?:limitation|gap|shortfall)\b/i.test(prompt))return null;
  return 'Only '+evidence.length+' of '+plan.requestedStories+' requested dated stories could be verified. No PPTX was created rather than filling it with unrelated or unverified stories. Retry with a narrower topic, broader date range, or explicitly request a partial briefing.';
}
// Factual reported-news decks already have verified evidence. Do not require
// a second expensive model request unless the user asks for an AI analysis.
function explicitNewsAnalysis(prompt){
  // A brief, digest, summary or a request to make news useful is still a
  // factual briefing. Only an actual request to analyze or compare verified
  // evidence opts into model synthesis.
  return /\b(?:analy[sz](?:e|ing)|analysis|compare|comparison|evaluate|assessment|recommend(?:ations?)?|implications?|interpret(?:ation)?|explain (?:the )?(?:impact|significance|implications|why (?:it|this|they) matters?)|what (?:it|this|they) means?)\b/i.test(String(prompt||''));
}
function shouldComposeNewsLocally(format,detailed,synthesize,prompt){
  const analysis=typeof prompt==='string'?explicitNewsAnalysis(prompt):!!synthesize;
  return format==='pptx'&&detailed===true&&!analysis;
}

// Strict opened-page verification path for requests explicitly requiring
// publisher/date/article confirmation. The opener must have a trusted host
// policy; a search hit never itself authorizes a publisher GET.
function createTrustedNewsOpener({policy=[],openPage=require('./public-research-fetch').openPublicPage}={}){
 return async({story,subject,signal,isCurrent})=>{
  const rule=policy.find(r=>{try{return new URL(story.url).origin===r.origin;}catch{return false;}});
  if(!rule||!rule.publisher||typeof openPage!=='function')return null;
  const page=await openPage(story.url,{policy,signal,isCurrent});
  return require('./public-research-fetch').extractOpenedEvidence(page,{subject,expectedPublisher:rule.publisher});
 };
}
async function collectOpenedNews(plan,{search,openArticle,signal,isCurrent=()=>true,now=Date.now,onActivity=()=>{}}={}){
 const cancelled=()=>signal?.aborted||!isCurrent();
 if(cancelled())return {status:'cancelled',aborted:true,evidence:[],missing:[]};
 const {publicTopicAllowed,canonicalPublicUrl,validateResearchEvidence}=require('./public-research-evidence');
 const deadline=AbortSignal.timeout(15000),combined=signal?AbortSignal.any([signal,deadline]):deadline;
 const current=()=>!combined.aborted&&isCurrent();
 if(typeof openArticle!=='function'||typeof search!=='function')return {status:'insufficient',aborted:false,evidence:[],missing:['No approved article-page verification capability']};
 const jobs=[];let queries=0;
 for(const region of plan.regions){
  const np=planNewsSearch(region.query,[],{now:now()});
  if(!np)continue;
  const subject=region.query.replace(/\b(?:genuinely|relevant|major|credible|verified|recent|latest|today(?:'s)?|news|stories|articles|industry|sector)\b/gi,' ').replace(/\s+/g,' ').trim()||region.name+' news';
  if(!publicTopicAllowed(subject))continue;
  const variants=[region.query,region.query.replace(/\bAI\b/gi,'artificial intelligence').replace(/\bindustry\b/gi,' ')+ ' developments'].map(q=>q.replace(/\s+/g,' ').trim());
  const seen=new Set();
  for(const query of variants){
   if(!current()||queries>=3||seen.has(query)||!publicTopicAllowed(query))continue;
   seen.add(query);queries++;
   onActivity('Searching approved public news scope');
   let result;try{result=await search(query,{signal:combined,history:[],withStatus:true});}catch{continue;}
   const rows=Array.isArray(result)?result:result?.results||[];
   for(const story of rows){
    const url=canonicalPublicUrl(story?.url);
    if(!url||!isArticleUrl(url)||!story.title||!story.publisher||isEditorialSource(story)||jobs.some(x=>x.story.url===url))continue;
    jobs.push({region,story:{...story,url},subject,np});
   }
  }
 }
 const evidence=[],picked=new Set(),wanted=plan.requestedStories||3;
 for(let i=0;i<Math.min(jobs.length,6)&&evidence.length<wanted&&current();i+=2){
  const batch=await Promise.all(jobs.slice(i,i+2).map(async({region,story,subject,np})=>{
   if(!current())return null;
   onActivity('Checking article page provenance');
   try{
    const r=await openArticle({story,subject,signal:combined,isCurrent:current});
    if(!current()||!validateResearchEvidence(r)||r.kind!=='opened_page'||r.url!==story.url||r.subject!==subject||!r.dates.publication||!r.claims.length||r.publisher.toLowerCase()!==String(story.publisher).toLowerCase())return null;
    const pday=r.dates.publication.day,ms=Date.parse(pday+'T00:00:00Z');
    if(!Number.isFinite(ms)||pday>new Date(np.now).toISOString().slice(0,10)||np.range&&(pday<np.range.start||pday>=np.range.end)||!np.range&&(np.exactToday?pday!==np.day:ms<np.now-np.recentDays*86400000-86400000))return null;
    if(story.publishedDate&&story.publishedDate!==pday||story.publishedAt&&String(story.publishedAt).slice(0,10)!==pday)return null;
    const match=similarity(r.title,story.title);if(match.overlap<2||match.score<.7)return null;
    const terms=words(subject),actual=words(r.title+' '+r.passage);
    if(/\bAI\b|artificial intelligence/i.test(subject)&&!/\bAI\b|artificial intelligence/i.test(r.title+' '+r.passage))return null;
    const relevant=[...terms].filter(t=>!['news','industry','sector'].includes(t));
    if(relevant.length&&!relevant.some(t=>actual.has(t))&&!(/\bAI\b|artificial intelligence/i.test(subject)&&/\bAI\b|artificial intelligence/i.test(r.title+' '+r.passage)))return null;
    return {region,r};
   }catch{return null;}
  }));
  for(const item of batch.filter(Boolean)){
   if(evidence.length>=wanted)break;
   const {region,r}=item;
   if(picked.has(r.storyId)||evidence.some(e=>similarity(e.record.title,r.title).score>=.85&&similarity(e.record.title,r.title).overlap>=3))continue;
   picked.add(r.storyId);
   evidence.push({heading:r.title,url:r.url,publisher:r.publisher,publishedAt:r.dates.publication.day,record:r,text:[region.name,r.title,'Verified publisher '+r.publisher+'; publication '+r.dates.publication.day,'Opened source excerpt: '+r.claims.map(c=>c.span).join(' '),'Source: '+r.url].join('\n')});
  }
 }
 if(cancelled())return {status:'cancelled',aborted:true,evidence:[],missing:[]};
 const missing=evidence.length<wanted?['Only '+evidence.length+' of '+wanted+' requested article pages verified']:[]; 
 return {status:evidence.length?'ok':'insufficient',aborted:false,evidence,missing,coverage:{requested:wanted,verified:evidence.length,kind:'opened_page',queries,openedCandidates:Math.min(jobs.length,6)}};
}
function openedNewsPptPlan(evidence,missing=[],{requestedSlides=null,prompt}={}){
 const {validateResearchEvidence}=require('./public-research-evidence');
 if(!evidence.length||evidence.some(e=>!validateResearchEvidence(e.record)||e.record.kind!=='opened_page'))throw Error('Verified article pages required');
 const publishers=new Set(evidence.map(e=>e.record.publisher));const dates=evidence.map(e=>e.record.dates.publication.day).sort();
 const slides=[{title:'Verified news briefing',body:evidence.length+' independently opened article pages from '+publishers.size+' publisher(s). Verified publication window: '+dates[0]+' to '+dates.at(-1)+'.',bullets:missing.length?missing.slice(0,3):['Each cited claim links to its publisher, article URL and publication date.']}];
 for(const [i,{record:r}] of evidence.entries()){
  const claim=r.claims.find(c=>c.span.length<=185);
  if(!claim)throw Error('No source claim fits the native slide contract');
  const label='[S'+(i+1)+']';
  slides.push({title:visibleTitle(r.title),body:claim.span+' '+label,bullets:[r.publisher+' | '+r.dates.publication.day,label+' '+r.url],notes:claim.claimId+' '+claim.span});
 }
 const references=evidence.map(({record:r},i)=>'[S'+(i+1)+'] '+r.publisher+' | '+r.dates.publication.day+' | '+r.url);
 if(references.some(r=>r.length>150)||references.length>4)throw Error('Verified source links exceed visible native layout');
 if(requestedSlides!==null&&slides.length+1<requestedSlides&&missing.length){
  if(slides.length+2===requestedSlides)slides.push({title:'Coverage limitations',body:missing.join('; ').slice(0,230),bullets:['Unverified stories were excluded rather than inventing evidence.']});
 }
 slides.push({title:'Sources and coverage',body:'Publication dates and direct publisher URLs for the displayed claims.',bullets:references});
 if(requestedSlides!==null&&slides.length!==requestedSlides)throw Object.assign(Error('Verified evidence does not fit the requested exact slide count.'),{code:'FLOW_NEWS_EXACT_COUNT'});
 return {filename:'Verified News Briefing.pptx',title:'Verified news briefing',theme:explicitArtifactTheme(prompt)||'teal',slides};
}
function validateOpenedNewsArtifact(plan,evidence,{missing=[],requestedSlides=null,prompt}={}){
 try{
  const expected=openedNewsPptPlan(evidence,missing,{requestedSlides,prompt});
  if(!Array.isArray(plan?.slides)||plan.slides.length!==expected.slides.length)return false;
  return expected.slides.every((row,i)=>{
   const actual=plan.slides[i];
   return actual?.title===row.title&&actual.body===row.body&&JSON.stringify(actual.bullets||[])===JSON.stringify(row.bullets||[])&&(!row.notes||actual.notes===row.notes);
  });
 }catch{return false;}
}
module.exports={createTrustedNewsOpener,collectOpenedNews,openedNewsPptPlan,validateOpenedNewsArtifact,planArtifactNews,collectArtifactNews,matchingDetail,providesDetail,isEditorialHeadline,newsExcerptPptPlan,newsVisibleSourceSlides,newsCoverageError,explicitNewsAnalysis,shouldComposeNewsLocally};



