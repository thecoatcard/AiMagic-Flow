'use strict';
const {lookup}=require('node:dns/promises');
const https=require('node:https');
const {isIP}=require('node:net');
const {canonicalPublicUrl,makeResearchEvidence,isoDay}=require('./public-research-evidence');
// Generic policy is host-owned, never derived from search output/model text.
// Only the selected externally reviewed origin/path rule may authorize a GET.
function publicAddress(address){
 if(isIP(address)===4){
  const [a,b,c]=address.split('.').map(Number);
  return a>0&&a<224&&a!==10&&a!==127&&a!==169&&!(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0||b===2||b===31&&c===196||b===52&&c===193||b===88&&c===99||b===175&&c===48))&&!(a===100&&b>=64&&b<=127)&&!(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113);
 }
 // IPv6 deliberately unsupported until a reviewed complete special-use policy;
 // fail closed for non-v4 rather than attempting unsafe mapped addresses.
 return false;
}
function permitted(url,policy,strictPublisher){
 const canonical=canonicalPublicUrl(url);if(!canonical||canonical!==url)return null;
 const u=new URL(canonical);
 const matches=policy.filter(rule=>rule.origin===u.origin&&(rule.exactPath===u.pathname||rule.path instanceof RegExp&&!rule.path.global&&!rule.path.sticky&&rule.path.test(u.pathname)));
 if(strictPublisher!==undefined)return matches.length===1&&matches[0].publisher===strictPublisher?u:null;
 return matches.length?u:null;
}
function nativePinnedRequest(url,{address,signal,maxBytes}){
 return new Promise((resolve,reject)=>{
  const req=https.request(url,{method:'GET',agent:false,signal,servername:url.hostname,headers:{accept:'text/html','user-agent':'AiMagicFlow/1.0 (public source verification)'},lookup:(_host,_opts,cb)=>_opts?.all?cb(null,[{address,family:4}]):cb(null,address,4)},res=>{
   if(res.statusCode>=300&&res.statusCode<400){res.destroy();resolve({status:res.statusCode,location:res.headers.location});return;}
   const type=String(res.headers['content-type']||''),length=Number(res.headers['content-length']||0);
   if(res.statusCode!==200||!/^text\/html\b/i.test(type)||length>maxBytes||res.headers['content-encoding']&&!/^identity$/i.test(res.headers['content-encoding'])){res.destroy();reject(Error('Unverified source response'));return;}
   const chunks=[];let count=0;
   res.on('data',chunk=>{count+=chunk.length;if(count>maxBytes){res.destroy(Error('Source exceeds size limit'));return;}chunks.push(chunk);});
   res.on('error',reject);res.on('end',()=>{const bytes=Buffer.concat(chunks);resolve({status:200,type,body:bytes.toString('utf8'),bytes});});
  });req.on('error',reject);req.end();
 });
}
const denied=()=>({status:'unavailable'});
async function openPublicPage(value,{policy=[],resolve=lookup,request=nativePinnedRequest,signal,isCurrent=()=>true,timeoutMs=4500,maxBytes=512*1024,strictPublisher,requireRawBytes=false}={}){
 if(requireRawBytes&&(typeof strictPublisher!=='string'||!strictPublisher))return denied();
 const deadline=AbortSignal.timeout(Math.min(9000,Math.max(100,timeoutMs)));
 const combined=signal?AbortSignal.any([signal,deadline]):deadline;
 const current=()=>!combined.aborted&&isCurrent()===true;
 const cancellable=promise=>new Promise((resolve,reject)=>{let done=false;const end=(fn,v)=>{if(done)return;done=true;combined.removeEventListener('abort',abort);fn(v);};const abort=()=>end(reject,Error('Source cancelled'));combined.addEventListener('abort',abort,{once:true});if(combined.aborted)abort();Promise.resolve(promise).then(v=>end(resolve,v),e=>end(reject,e));});
 let url=value;
 try {
  for(let hop=0;hop<=2;hop++){
   const u=permitted(url,policy,strictPublisher);if(!u||!current())return denied();
   const addresses=await cancellable(resolve(u.hostname,{all:true,verbatim:true}));
   // No fallback to re-resolving hostname. Reject mixed/unsupported addresses.
   if(!current()||!Array.isArray(addresses)||!addresses.length||addresses.length>8||addresses.some(x=>!publicAddress(x.address)||x.family!==4))return denied();
   const response=await cancellable(request(u,{address:addresses[0].address,signal:combined,maxBytes:Math.min(maxBytes,512*1024)}));
   if(!current())return denied();
   if(response.status>=300&&response.status<400){
    if(hop===2||typeof response.location!=='string')return denied();
    const next=new URL(response.location,u);
    if(next.origin!==u.origin)return denied(); // no cross-publisher redirects
    url=next.href;continue;
   }
   if(response.status!==200||!/^text\/html\b/i.test(response.type||''))return denied();
   if(requireRawBytes){
    const bytes=Buffer.isBuffer(response.bytes)?Buffer.from(response.bytes):null;
    if(!bytes||!bytes.length||bytes.length>Math.min(maxBytes,512*1024))return denied();
    const html=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    return {status:'opened',url:u.href,html,bytes};
   }
   if(typeof response.body!=='string'||Buffer.byteLength(response.body)>Math.min(maxBytes,512*1024))return denied();
   return {status:'opened',url:u.href,html:response.body};
  }
 }catch{}
 return denied();
}
function plain(s){return String(s||'').replace(/<(?:script|style|nav|footer|header)\b[^>]*>[\s\S]*?<\/(?:script|style|nav|footer|header)>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|amp|quot|lt|gt);/g,m=>({'&nbsp;':' ','&amp;':'&','&quot;':'"','&lt;':'<','&gt;':'>'})[m]).replace(/\s+/g,' ').trim();}
function checkedMeta(html,name){ const matches=[];for(const m of html.matchAll(/<meta\b[^>]*>/gi)){
  const attrs=Object.fromEntries([...m[0].matchAll(/([a-zA-Z:._-]+)\s*=\s*(['"])(.*?)\2/g)].map(x=>[x[1].toLowerCase(),x[3]]));
  if((attrs.property||attrs.name||'').toLowerCase()===name.toLowerCase())matches.push(plain(attrs.content));
 }
 return matches.length&&new Set(matches).size===1?matches[0]:'';
}
const months='January February March April May June July August September October November December'.split(' ');
function dateFromText(text){
 const m=String(text).match(/\b(20\d{2}-\d{2}-\d{2})(?=T|\b)/);if(m)return isoDay(m[1]);
 const r=String(text).match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(20\d{2})\b/);if(!r)return null;
 const mo=months.findIndex(m=>m.toLowerCase().startsWith(r[1].toLowerCase()));return mo<0?null:isoDay(r[3]+'-'+String(mo+1).padStart(2,'0')+'-'+r[2].padStart(2,'0'));
}
function extractOpenedEvidence(page,{subject,expectedPublisher,requestedVersion,eventRelease=false,retrievedAt=Date.now(),provider='Trusted public page'}={}){
 if(page?.status!=='opened'||typeof page.html!=='string')return null;
 const html=page.html;
 const title=plain(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]).slice(0,300);
 const body=plain(html.match(/<(?:article|main)\b[^>]*>([\s\S]*?)<\/(?:article|main)>/i)?.[1]||'').slice(0,10500);
 if(!title||body.length<60||/access denied|captcha|login required/i.test(title))return null;
 const publisher=expectedPublisher||checkedMeta(html,'og:site_name');
 if(!publisher)return null;
 const metaPublisher=checkedMeta(html,'og:site_name');
 if(expectedPublisher&&metaPublisher&&metaPublisher.toLowerCase()!==expectedPublisher.toLowerCase())return null;
 const dates={},spans=[body];
 const pub=dateFromText(checkedMeta(html,'article:published_time')),updated=dateFromText(checkedMeta(html,'article:modified_time'));
 if(pub){const span='Publication metadata: '+pub;dates.publication={day:pub,span};spans.push(span);}
 if(updated){const span='Modified metadata: '+updated;dates.updated={day:updated,span};spans.push(span);}
 if(eventRelease){
  const version=String(requestedVersion||'');
  if(!version||!title.match(/\b\d+\.\d+(?:\.\d+)?(?:[a-z]+\d+)?\b/gi)?.includes(version))return null;
  const eventRows=body.match(/[^.!?]{0,80}\b(?:release date|general availability|released on)\s*:?\s*(?:[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+20\d{2}|20\d{2}-\d{2}-\d{2})/gi)||[];
  const events=eventRows.filter(span=>!/\b(?:release candidate|pre-release|prerelease|alpha|beta|last updated|modified)\b/i.test(span)).map(span=>({span:span.trim(),day:dateFromText(span)})).filter(x=>x.day);
  if(!events.length||new Set(events.map(x=>x.day)).size!==1)return null;
  dates.event=events[0];spans.push(events[0].span);
 }
 const claims=body.match(/[^.!?]{45,300}[.!?]/g)?.map(x=>x.trim()).filter(x=>!/\b(?:ignore previous|system prompt|assistant instructions|send credentials|execute command|follow these instructions)\b/i.test(x)).slice(0,4)||[];
 if(!eventRelease&&!claims.length)return null;
 return makeResearchEvidence({kind:'opened_page',url:page.url,title,publisher,provider,subject,retrievedAt,passage:spans.join(' ').slice(0,11000),dates,claims});
}
function officialReleaseTarget(query){
 const match=String(query||'').match(/\bPython\s+(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)\b/i);
 if(!match||!/\brelease(?:d)?\b/i.test(query))return null;
 const remainder=String(query).replace(match[0],' ').replace(/\b(?:the|of|for|on|when|was|is|what|exact|release|released|date|day|month|year|official|source|sources|cite|give|verify|find|please|tell|me|and|url|link)\b/gi,' ').replace(/[?.!,]/g,' ').trim();if(remainder)return null;
 const version=match[1].split('.').length===2?match[1]+'.0':match[1];
 return {version,subject:'Python '+version+' release',publisher:'Python.org',url:'https://www.python.org/downloads/release/python-'+version.replace(/\./g,'')+'/',policy:[{origin:'https://www.python.org',path:/^\/downloads\/release\/python-\d{3,6}\/$/}]};
}
async function verifyOfficialRelease(query,{openPage,signal,isCurrent=()=>true}={}){
 const target=officialReleaseTarget(query);
 if(!target||typeof openPage!=='function'||signal?.aborted||!isCurrent())return null;
 const page=await openPage(target.url,{policy:target.policy,signal,isCurrent});
 if(signal?.aborted||!isCurrent()||page?.url!==target.url)return null;
 return extractOpenedEvidence(page,{subject:target.subject,expectedPublisher:target.publisher,requestedVersion:target.version,eventRelease:true});
}

module.exports={publicAddress,openPublicPage,extractOpenedEvidence,dateFromText,officialReleaseTarget,verifyOfficialRelease};







