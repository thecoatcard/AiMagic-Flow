'use strict';
// Strict portable protocol decoder. This validates displayable closed shapes,
// not authorization: only the captured owner-bound main preview receipt can
// support confirmation with the server's existing grant checks.
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.FlowScheduledContract=api;
})(typeof globalThis==='object'?globalThis:this,()=>{
 const FIXED_ERROR='The schedule could not be previewed. Review the required details and try again.';
 const common=['time','recurrence','timezone'];
 const specs=[
  ['check_job_application_emails','cloud_read',[],25,'last_day'],
  ['check_gmail_metadata','cloud_read',['filter'],25,'last_day'],
  ['india_daily_news','cloud_read',[],6,'today_in'],
  ['public_topic_news','cloud_read',['topic'],6,'today_utc'],
  ['review_reminder','device',['reminder_text'],null,null],
  ['review_handoff','device',['device_draft'],null,null],
 ];
 const fields={
  missing_time:[['time']],missing_recurrence:[['recurrence']],missing_filter:[['filter'],['topic']],
  missing_date:[['date']],ambiguous_clock:[['time']],ambiguous_zone:[['timezone']],multiple_clocks:[['time']],
  conflict:[[],['time'],['date']],unsupported:[['capability']],prohibited:[[]],negated:[[]],unavailable:[[]],expired:[['date','time']]
 };
 const messages={
  missing_time:'Specify the time, for example 8 PM or 20:00.',
  missing_recurrence:'Specify a recurrence or one-time date, for example every day or tomorrow.',
  missing_filter:'Specify one supported subject, sender or public news topic.',
  missing_date:'Specify the actual calendar date.',
  ambiguous_clock:'Use an unambiguous time with AM/PM or 24-hour format, for example 10 PM or 22:00.',
  ambiguous_zone:'Specify one valid IANA timezone, such as Asia/Kolkata or UTC.',
  multiple_clocks:'Specify exactly one time for the task.',
  conflict:'The requested schedule details conflict. Specify one clear task, date or recurrence, and time.',
  unsupported:'This task is not supported for scheduling. Review the supported capabilities in Tasks.',
  prohibited:'This action cannot be scheduled. Nothing was created.',
  negated:'The instruction does not request an active schedule. Nothing was created.',
  unavailable:'The schedule could not be verified. Check Tasks or your connection. Nothing was created.',
  expired:'The preview expired or the next run changed. Preview the schedule again.'
 };
 const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
 const keys=(x,expected)=>plain(x)&&Object.keys(x).length===expected.length&&expected.every(k=>Object.hasOwn(x,k));
 const dense=a=>Array.isArray(a)&&Object.keys(a).length===a.length&&Object.keys(a).every((k,i)=>k===String(i));
 const eqArray=(a,b)=>Array.isArray(a)&&a.length===b.length&&dense(a)&&b.every((v,i)=>a[i]===v);
 const bounded=(v,max)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
 const copy=x=>JSON.parse(JSON.stringify(x));
 function decodeCatalog(wire){
  if(!keys(wire,['ok','catalog'])||wire.ok!==true)return null;
  const c=wire.catalog;
  if(!keys(c,['version','capabilities','recurrence','clock','timezone','dst'])||c.version!==1||
     !Array.isArray(c.capabilities)||c.capabilities.length!==specs.length||!dense(c.capabilities)||!eqArray(c.recurrence,['daily','weekdays','weekly','once'])||
     c.clock!=='12_or_24h'||c.timezone!=='iana'||!keys(c.dst,['fold','gap'])||c.dst.fold!=='earlier'||c.dst.gap!=='forward')return null;
  const seen=new Set();
  for(const [index,cap] of c.capabilities.entries()){
   if(!keys(cap,['id','scopeKind','requiredFields','permission','limits','availability'])||seen.has(cap.id))return null;
   const spec=specs[index];if(spec[0]!==cap.id)return null;
   const [id,kind,extra,maxRecords,period]=spec;
   if(cap.scopeKind!==kind||!eqArray(cap.requiredFields,[...common,...extra])||cap.permission!==(kind==='device'?'manual_review':'read_only')||
      !keys(cap.limits,['maxRecords','period'])||cap.limits.maxRecords!==maxRecords||cap.limits.period!==period||cap.availability!=='advisory')return null;
   seen.add(id);
  }
  return copy(c);
 }
 function validClarification(value){
  return keys(value,['version','reason','requiredFields'])&&value.version===1&&typeof value.reason==='string'&&
   Object.hasOwn(fields,value.reason)&&fields[value.reason].some(expected=>eqArray(value.requiredFields,expected));
 }
 function decodeClarification(wire){
  if(!keys(wire,['ok','code','error','clarification'])||wire.ok!==false||wire.code!=='INVALID_SCHEDULE'||wire.error!==FIXED_ERROR||!validClarification(wire.clarification))return null;
  return copy(wire.clarification);
 }
 function clarificationMessage(value){return validClarification(value)?messages[value.reason]:messages.unavailable;}
 function localClarification(reason,requiredFields=[]){
  const value={version:1,reason,requiredFields};
  return validClarification(value)?copy(value):{version:1,reason:'unavailable',requiredFields:[]};
 }
 const exact=(actual,expected)=>keys(actual,Object.keys(expected))&&Object.entries(expected).every(([k,v])=>actual[k]===v);
 const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
 const id=/^[A-Za-z0-9_-]{1,128}$/;
 const iso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
 function timezone(v){if(typeof v!=='string'||v.length>100||!(v==='UTC'||/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(v)))return false;try{new Intl.DateTimeFormat('en',{timeZone:v});return true;}catch{return false;}}
 function scheduleValid(s){
  if(!plain(s)||typeof s.time!=='string'||!time.test(s.time))return false;
  if(['daily','weekdays'].includes(s.kind))return keys(s,['kind','time']);
  if(s.kind==='weekly')return keys(s,['kind','time','dayOfWeek'])&&Number.isInteger(s.dayOfWeek)&&s.dayOfWeek>=0&&s.dayOfWeek<=6;
  return s.kind==='once'&&keys(s,['kind','time','localDate'])&&typeof s.localDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s.localDate)&&
    Number.isFinite(Date.parse(s.localDate))&&new Date(s.localDate).toISOString().slice(0,10)===s.localDate;
 }
 // Version 1 mirrors the existing public-research positive vocabulary and
 // qualifier/version grammar. The browser decoder cannot use a Node crypto module.
 const topicVocabulary=new Set(('java javac openjdk jdk python javascript typescript rust golang go c cpp dotnet nodejs react spring springboot docker kubernetes linux redis postgresql mysql sqlite tcp http https ipv4 ipv6 dns tls css html webassembly git artificial intelligence ai machine learning deep neural networks computing technology tech software hardware cybersecurity cyber security semiconductors chips cloud data centers science scientific astronomy space climate renewable energy environment ecology geology botany tectonics climatology ocean biology physics chemistry mathematics research economics economy markets trade finance inflation central banks policy politics government elections global international world india indian united states uk europe health medicine public agriculture sports education literature history culture arts film music transport aviation automotive robotics industry sector developments public official release releases version news updates announcements reports headlines documentation docs guide guides reference specifications specification project pages page manual tutorial examples migration concurrency networking streams syntax collections generics exceptions performance threads security architecture latest recent current national daily today study paper report and of for in the on about from with technical').split(' '));
 const qualifiers=new Set(['the','a','an','of','for','in','on','and','or','with','from','about','public','official','technical','latest','recent','current','daily','today','news','updates','developments','reports','headlines','industry','sector','research']);
 function publicTopicAllowed(value){
  if(typeof value!=='string'||value.length>120||value.trim()!==value||!/^[-A-Za-z0-9 .&]+$/.test(value))return false;
  const words=value.toLowerCase().replace(/node\.js/g,'nodejs').replace(/[&-]/g,' ').split(/\s+/).filter(Boolean);
  if(!words.length||words.length>16||!words.some(w=>topicVocabulary.has(w)&&!qualifiers.has(w)))return false;
  return words.every((w,i)=>topicVocabulary.has(w)||(/^(?:v)?\d{1,2}(?:\.\d{1,2}){0,2}$/.test(w)&&i>0&&/^(?:java|jdk|openjdk|python|nodejs|http|version|release)$/.test(words[i-1])));
 }
 function scopeValid(s){
  const gmail={kind:'cloud_read',app:'gmail'},web={kind:'cloud_read',app:'web'},device={kind:'device',app:'device'};
  if(exact(s,{...gmail,operation:'check_job_application_emails',query:'newer_than:1d {subject:application subject:interview subject:assessment subject:recruiter}',limit:25}))return true;
  if(s?.operation==='check_gmail_metadata'){
   const subject=s.filter==='subject'&&typeof s.value==='string'&&/^[A-Za-z0-9][A-Za-z0-9 ._&-]{0,79}$/.test(s.value);
   const sender=s.filter==='sender'&&typeof s.value==='string'&&/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,100})\.[A-Za-z]{2,24}$/.test(s.value);
   return !!(subject||sender)&&bounded(s.value,190)&&exact(s,{...gmail,operation:'check_gmail_metadata',filter:s.filter,value:s.value,query:'newer_than:1d '+(subject?'subject':'from')+':"'+s.value+'"',limit:25});
  }
  if(exact(s,{...web,operation:'india_daily_news',region:'IN',period:'today',limit:6}))return true;
  if(s?.operation==='public_topic_news')return bounded(s.topic,80)&&publicTopicAllowed(s.topic)&&/^[A-Za-z0-9][A-Za-z0-9 .&()-]{0,79}$/.test(s.topic)&&/[A-Za-z]{2}/.test(s.topic)&&
    !/\b(?:my|our|your|any|all|private|personal|confidential|secret|password|token|credential|customer|employee|patient|bank account|address|send|delete|execute|ignore|prompt|instructions)\b/i.test(s.topic)&&
    exact(s,{...web,operation:'public_topic_news',topic:s.topic,period:'today_utc',limit:6});
  if(exact(s,{...device,operation:'review_reminder'}))return true;
  return s?.operation==='review_handoff'&&bounded(s.resource,151)&&/^[a-z0-9][a-z0-9 ,.'!?()/\-]{1,150}$/i.test(s.resource)&&
   !/\b(?:delete|erase|wipe|destroy|send|forward|reply|purchase|pay|transfer|password|credential|token|secret|private key|install|grant|permission|bank|credit card|medical|security|malware|execute|shell|terminal|command)\b/i.test(s.resource)&&exact(s,{...device,operation:'review_handoff',resource:s.resource});
 }
 function decodePreview(p,{instruction,now=Date.now()}={}){
  const needed=['id','digest','policyVersion','expiresAt','title','instruction','timezone','schedule','scope','nextRunAt'];
  if(!plain(p)||!keys(p,Object.hasOwn(p,'warnings')?[...needed,'warnings']:needed)||
   typeof p.id!=='string'||!id.test(p.id)||typeof p.digest!=='string'||!/^[a-f0-9]{64}$/.test(p.digest)||p.policyVersion!==1||
   !Number.isFinite(now)||!iso(p.expiresAt)||Date.parse(p.expiresAt)<=now||Date.parse(p.expiresAt)>now+6*60000||
   !bounded(p.title,200)||!bounded(p.instruction,500)||typeof instruction!=='string'||p.instruction!==instruction.trim().replace(/\s+/g,' ')||
   !timezone(p.timezone)||!scheduleValid(p.schedule)||!scopeValid(p.scope)||!iso(p.nextRunAt)||Date.parse(p.nextRunAt)<=now||
   (Object.hasOwn(p,'warnings')&&(!Array.isArray(p.warnings)||p.warnings.length>8||!dense(p.warnings)||!p.warnings.every(w=>bounded(w,500)))))return null;
  return copy(p);
 }
 return Object.freeze({decodeCatalog,decodeClarification,decodePreview,clarificationMessage,localClarification,FIXED_ERROR});
});
