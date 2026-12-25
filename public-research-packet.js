'use strict';
const {createHash}=require('node:crypto');
const {types}=require('node:util');
const {publicTopicAllowed,canonicalPublicUrl}=require('./public-research-evidence');
const {openPublicPage}=require('./public-research-fetch');
const {parseLiteralResearchPage}=require('./public-research-literal');
const SCHEMA='public-research-packet-v1',MAX_PACKET=128*1024;
const HEX=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const fail=()=>Object.assign(Error('Verified research evidence is unavailable.'),{code:'FLOW_RESEARCH_EVIDENCE_UNAVAILABLE'});
const check=x=>{if(!x)throw fail();};
const digest=x=>createHash('sha256').update(x).digest('hex');
// Canonical data writer avoids inherited JSON hooks and unsafe getters/proxies.
function canonical(value,depth=0){
 check(depth<=12);
 if(value===null||typeof value==='boolean')return JSON.stringify(value);
 if(typeof value==='number'){check(Number.isSafeInteger(value)&&!Object.is(value,-0));return JSON.stringify(value);}
 if(typeof value==='string'){check(value.isWellFormed());return JSON.stringify(value);}
 check(value&&typeof value==='object'&&!types.isProxy(value));
 const d=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(d);check(keys.length<=200);
 if(Array.isArray(value)){
  check(Object.getPrototypeOf(value)===Array.prototype&&keys.length===value.length+1&&value.length<=160);const out=[];
  for(let i=0;i<value.length;i++){const row=d[String(i)];check(row&&Object.hasOwn(row,'value')&&row.enumerable);out.push(canonical(row.value,depth+1));}return '['+out.join(',')+']';
 }
 check([Object.prototype,null].includes(Object.getPrototypeOf(value))&&keys.every(k=>typeof k==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k)&&!['constructor','prototype','toJSON'].includes(k)));
 return '{'+keys.sort().map(k=>{check(Object.hasOwn(d[k],'value')&&d[k].enumerable);return JSON.stringify(k)+':'+canonical(d[k].value,depth+1);}).join(',')+'}';
}
const copy=value=>JSON.parse(canonical(value));
const deepFreeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(deepFreeze);Object.freeze(value);}return value;};
const domain=(label,value)=>digest(Buffer.from('aimagic-g4/v1/'+label+'\0'+canonical(value),'utf8'));
function strictScope(input){const s=copy(input);check(Object.keys(s).sort().join(',')==='allowPartial,kind,publicTopic,requestedCount'&&['news','official','official_release','research'].includes(s.kind)&&publicTopicAllowed(s.publicTopic)&&Number.isSafeInteger(s.requestedCount)&&s.requestedCount>=1&&s.requestedCount<=6&&typeof s.allowPartial==='boolean');return deepFreeze(s);}
function strictPolicy(input){
 const policy=copy(input);check(Object.keys(policy).sort().join(',')==='id,rules,version'&&typeof policy.id==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(policy.id)&&Number.isSafeInteger(policy.version)&&policy.version>=1&&Array.isArray(policy.rules)&&policy.rules.length<=24);
 const seen=new Set();for(const rule of policy.rules){
  check(Object.keys(rule).sort().join(',')==='exactPath,origin,publisher'&&typeof rule.origin==='string'&&typeof rule.exactPath==='string'&&typeof rule.publisher==='string'&&rule.publisher.trim()===rule.publisher&&Buffer.byteLength(rule.publisher,'utf8')<=150&&rule.publisher.length>0);
  const origin=new URL(rule.origin);check(origin.origin===rule.origin&&origin.protocol==='https:'&&!origin.port&&/\.(?:invalid|test|example)$/.test(origin.hostname));
  const full=rule.origin+rule.exactPath;check(canonicalPublicUrl(full)===full&&new URL(full).pathname===rule.exactPath&&!seen.has(full));seen.add(full);
 }
 return deepFreeze(policy);
}
function ruleFor(url,policy){const u=new URL(url);const matches=policy.rules.filter(r=>u.origin===r.origin&&u.pathname===r.exactPath);return matches.length===1?matches[0]:null;}
function dateWindow(scope,page,now){
 if(scope.kind!=='news')return true;
 const day=page.dates.publication?.day;if(!day)return false;
 const today=new Date(now).toISOString().slice(0,10),ms=Date.parse(day+'T00:00:00Z'),base=Date.parse(today+'T00:00:00Z');
 return day<=today&&(/\btoday\b/i.test(scope.publicTopic)?day===today:ms>=base-7*86400000);
}
function sourceFrom(page,url,publisher){
 const sourceId='S-'+digest(Buffer.from(url,'utf8')).slice(0,24);
 return deepFreeze({sourceId,canonicalUrl:url,publisher,title:page.title,bytesSha256:page.bytesSha256,textSha256:page.textSha256,retrievedAtMs:page.retrievedAtMs,dates:page.dates,claims:page.claims.map((c,i)=>({claimId:sourceId+'-'+(i+1),...c}))});
}
function verifySpans(source,proof){
 const bytes=Buffer.from(proof.visibleText,'utf8');check(bytes.length<=11*1024&&digest(bytes)===source.textSha256&&proof.bytesSha256===source.bytesSha256&&proof.url===source.canonicalUrl&&proof.publisher===source.publisher);
 const rows=[...Object.values(source.dates),...source.claims];
 for(const row of rows){check(Number.isSafeInteger(row.start)&&Number.isSafeInteger(row.end)&&row.start>=0&&row.end>row.start&&row.end<=bytes.length&&row.end-row.start<=600);const span=bytes.subarray(row.start,row.end);check(span.equals(Buffer.from(row.span,'utf8'))&&digest(span)===row.spanSha256);}
 return true;
}
function createOpenedResearchSession({lease,runId,queryDigest,scope:rawScope,policy:rawPolicy={id:'empty',version:1,rules:[]},isCurrent,resolve,request,now=Date.now}){
 check(lease&&Object.isFrozen(lease)&&typeof lease.issuer==='string'&&typeof lease.accountId==='string'&&typeof lease.installationId==='string'&&Number.isSafeInteger(lease.epoch)&&UUID.test(runId||'')&&HEX.test(queryDigest||'')&&typeof isCurrent==='function'&&typeof now==='function');
 const scope=strictScope(rawScope),policy=strictPolicy(rawPolicy),owner=[lease.issuer,lease.accountId,lease.installationId,lease.epoch],scopeDigest=domain('scope',[owner,runId,queryDigest,scope,policy.id,policy.version,domain('policy',policy)]);
 // This local implementation only accepts injected reserved-domain fixture
 // transports. Empty production policy never performs discovery or I/O.
 const configured=policy.rules.length>0&&typeof resolve==='function'&&typeof request==='function';
 const current=()=>{try{return isCurrent(lease)===true&&!lease.signal?.aborted&&lease.issuer===owner[0]&&lease.accountId===owner[1]&&lease.installationId===owner[2]&&lease.epoch===owner[3];}catch{return false;}};
 const branded=new WeakMap(),usedFormats=new WeakMap();let collecting=false,finished=false;
 function verifyPacket(packet){
  try{check(current()&&branded.has(packet));const proof=branded.get(packet);check(packet.scopeDigest===scopeDigest&&packet.schema===SCHEMA&&domain('packet',packet)===proof.packetDigest&&packet.sources.length===proof.sources.length);packet.sources.forEach((source,i)=>verifySpans(source,proof.sources[i]));return Object.freeze({packetDigest:proof.packetDigest,scopeDigest});}catch{return null;}
 }
 function claimFormat(packet,format){const proof=verifyPacket(packet);if(!proof)return null;const used=usedFormats.get(packet);if(used.has(format))return null;used.add(format);return proof;}
 const unavailable=(reason,status='unavailable')=>({status,packet:null,coverage:{requested:scope.requestedCount,verified:0,missing:scope.requestedCount,reason}});
 async function collect({search,signal}={}){
  if(!configured||typeof search!=='function'||collecting||finished||!current()||signal?.aborted)return unavailable('no_approved_opened_source_policy');
  collecting=true;const deadline=AbortSignal.timeout(15000),combined=signal?AbortSignal.any([signal,deadline]):deadline;
  const active=()=>current()&&!combined.aborted;
  try{
   if(!active()||!publicTopicAllowed(scope.publicTopic))return unavailable('cancelled','cancelled');
   // The only outbound discovery text is the original approved public topic.
   const result=await new Promise((resolve,reject)=>{let done=false;const finish=(fn,value)=>{if(!done){done=true;combined.removeEventListener('abort',abort);fn(value);}},abort=()=>finish(reject,fail());combined.addEventListener('abort',abort,{once:true});if(combined.aborted){abort();return;}Promise.resolve().then(()=>{check(active());return search(scope.publicTopic,{signal:combined,history:[],withStatus:true});}).then(value=>finish(resolve,value),error=>finish(reject,error));});if(!active())return unavailable('cancelled','cancelled');
   const own=(o,k)=>{if(!o||typeof o!=='object'||types.isProxy(o))return undefined;const d=Object.getOwnPropertyDescriptor(o,k);return d&&Object.hasOwn(d,'value')?d.value:undefined;};
   const input=Array.isArray(result)?result:own(result,'results'),rows=Array.isArray(input)&&!types.isProxy(input)?input:[],candidates=[];
   for(let row=0;row<Math.min(rows.length,24);row++){
    const item=own(rows,String(row)),rawUrl=own(item,'url'),url=typeof rawUrl==='string'?canonicalPublicUrl(rawUrl):null;
    if(!url||url!==rawUrl||candidates.some(x=>x.url===url))continue;
    const rule=ruleFor(url,policy);if(!rule)continue;candidates.push({url,rule});if(candidates.length>=6)break;
   }
   const sources=[],proofs=[],titles=new Set(),urls=new Set(),claimSets=new Set();
   const similar=(a,b)=>{const x=new Set(a.split(' ').filter(Boolean)),y=new Set(b.split(' ').filter(Boolean)),overlap=[...x].filter(w=>y.has(w)).length;return overlap>=3&&overlap/Math.max(1,Math.min(x.size,y.size))>=.85;};
   for(let i=0;i<candidates.length&&sources.length<scope.requestedCount&&active();i+=2){
    const opened=await Promise.all(candidates.slice(i,i+2).map(async c=>{
     if(!active())return null;
     const page=await openPublicPage(c.url,{policy:policy.rules,strictPublisher:c.rule.publisher,requireRawBytes:true,resolve,request,signal:combined,isCurrent:active});
     if(!active()||page.status!=='opened')return null;
     const finalRule=ruleFor(page.url,policy);if(!finalRule||finalRule.publisher!==c.rule.publisher)return null;
     const parsed=parseLiteralResearchPage(page.bytes,{url:page.url,publisher:finalRule.publisher,scope,retrievedAtMs:now()});
     if(!parsed||!dateWindow(scope,parsed,now()))return null;
     const source=sourceFrom(parsed,page.url,finalRule.publisher),proof={url:page.url,publisher:finalRule.publisher,visibleText:parsed.visibleText,bytesSha256:parsed.bytesSha256};
     verifySpans(source,proof);return {source,proof};
    }));
    for(const item of opened.filter(Boolean)){
     if(sources.length>=scope.requestedCount)break;
     const title=item.source.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim(),claimKey=domain('claims',item.source.claims.map(c=>c.span));
     if(titles.has(title)||[...titles].some(old=>similar(old,title))||urls.has(item.source.canonicalUrl)||claimSets.has(claimKey))continue;
     titles.add(title);urls.add(item.source.canonicalUrl);claimSets.add(claimKey);sources.push(item.source);proofs.push(item.proof);
    }
   }
   if(!active())return unavailable('cancelled','cancelled');
   const coverage={requested:scope.requestedCount,verified:sources.length,missing:scope.requestedCount-sources.length,reason:sources.length===scope.requestedCount?'complete':'insufficient_verified_sources'};
   if(!sources.length||coverage.missing&&!scope.allowPartial)return {status:'insufficient',packet:null,coverage};
   const packet=deepFreeze({schema:SCHEMA,scope,scopeDigest,sources,coverage});check(Buffer.byteLength(canonical(packet),'utf8')<=MAX_PACKET);
   const proof={packetDigest:domain('packet',packet),sources:proofs};branded.set(packet,proof);usedFormats.set(packet,new Set());
   return {status:'ok',packet,coverage};
  }catch{return unavailable(active()?'verified_source_unavailable':'cancelled',active()?'unavailable':'cancelled');}
  finally{collecting=false;finished=true;}
 }
 return Object.freeze({collect,verifyPacket,claimFormat});
}
module.exports={createOpenedResearchSession,canonicalResearchPacket:canonical,RESEARCH_PACKET_SCHEMA:SCHEMA};
