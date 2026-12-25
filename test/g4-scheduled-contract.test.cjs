'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {decodeCatalog,decodeClarification,decodePreview,clarificationMessage}=require('../flow-scheduled-contract');
const common=['time','recurrence','timezone'];
const rows=[
 ['check_job_application_emails','cloud_read',[],25,'last_day'],
 ['check_gmail_metadata','cloud_read',['filter'],25,'last_day'],
 ['india_daily_news','cloud_read',[],6,'today_in'],
 ['public_topic_news','cloud_read',['topic'],6,'today_utc'],
 ['review_reminder','device',['reminder_text'],null,null],
 ['review_handoff','device',['device_draft'],null,null],
];
const catalog=()=>({ok:true,catalog:{version:1,capabilities:rows.map(([id,scopeKind,extra,maxRecords,period])=>({id,scopeKind,requiredFields:[...common,...extra],permission:scopeKind==='device'?'manual_review':'read_only',limits:{maxRecords,period},availability:'advisory'})),recurrence:['daily','weekdays','weekly','once'],clock:'12_or_24h',timezone:'iana',dst:{fold:'earlier',gap:'forward'}}});
const clarification=(reason,requiredFields)=>({ok:false,code:'INVALID_SCHEDULE',error:'The schedule could not be previewed. Review the required details and try again.',clarification:{version:1,reason,requiredFields}});
const basePreview=()=>({id:'preview-fixture',digest:'a'.repeat(64),policyVersion:1,expiresAt:'2026-12-25T18:05:00.000Z',title:'Job email check',instruction:'Every day at 8 PM check job application emails',timezone:'Asia/Kolkata',schedule:{kind:'daily',time:'20:00'},scope:{kind:'cloud_read',app:'gmail',operation:'check_job_application_emails',query:'newer_than:1d {subject:application subject:interview subject:assessment subject:recruiter}',limit:25},nextRunAt:'2026-12-26T14:30:00.000Z',warnings:['Reads metadata only.']});
test('catalog is closed, bounded, advisory only, with exact known scope and permissions',()=>{
 const wire=catalog();assert.deepEqual(decodeCatalog(wire),wire.catalog);
 for(const mutate of [x=>x.catalog.capabilities.pop(),x=>x.catalog.capabilities[1].requiredFields.pop(),x=>x.catalog.capabilities[0].permission='write',x=>x.catalog.capabilities[0].limits.maxRecords=1000,x=>x.catalog.capabilities[2].availability='authorized',x=>x.catalog.capabilities[0].extra='private',x=>x.catalog.capabilities[1].id=x.catalog.capabilities[0].id,x=>x.catalog.version=2,x=>x.catalog.capabilities[0].limits.period='forever']){const bad=catalog();mutate(bad);assert.equal(decodeCatalog(bad),null);}
});
test('clarification reason and exact required fields are closed; arbitrary text is never trusted',()=>{
 for(const [reason,fields] of [['missing_time',['time']],['ambiguous_clock',['time']],['missing_recurrence',['recurrence']],['missing_filter',['topic']],['missing_date',['date']],['ambiguous_zone',['timezone']],['multiple_clocks',['time']],['conflict',[]],['unsupported',['capability']],['prohibited',[]],['negated',[]],['unavailable',[]],['expired',['date','time']]]){
  const wire=clarification(reason,fields);assert.deepEqual(decodeClarification(wire),wire.clarification);assert.ok(clarificationMessage(wire.clarification));
 }
 for(const wire of [clarification('unknown',[]),clarification('missing_time',['filter']),{...clarification('unsupported',['capability']),error:'secret bearer value'},{...clarification('prohibited',[]),extra:'bad'}])assert.equal(decodeClarification(wire),null);
});
test('preview validates exact bounded known scope, schedule, expiry and original instruction; not task creation authority',()=>{
 const p=basePreview(),now=Date.parse('2026-12-25T18:00:00.000Z');
 assert.deepEqual(decodePreview(p,{instruction:p.instruction,now}),p);
 for(const mutate of [v=>v.scope.limit=100,v=>v.scope.query='in:anywhere',v=>v.scope.write=true,v=>v.schedule.kind='hourly',v=>v.schedule.time='25:00',v=>v.expiresAt='2026-12-25T17:59:00.000Z',v=>v.instruction='Different instruction',v=>v.timezone='EST',v=>v.extra='private']){const bad=basePreview();mutate(bad);assert.equal(decodePreview(bad,{instruction:p.instruction,now}),null);}
});

test('preview rejects unapproved sensitive public topics and past next-run time',()=>{
 const p=basePreview(),now=Date.parse('2026-12-25T18:00:00.000Z');
 const topic={...p,scope:{kind:'cloud_read',app:'web',operation:'public_topic_news',topic:'Aadhaar 1234 5678 9012',period:'today_utc',limit:6}};
 assert.equal(decodePreview(topic,{instruction:p.instruction,now}),null);
 const {publicTopicAllowed}=require('../public-research-evidence');
 for(const value of ['Java release','Python 3.13.0 release','renewable energy','artificial intelligence','Aadhaar 1234 5678 9012','employee payroll','private email','UnknownOrganization','Java account 123456']){
  assert.equal(!!decodePreview({...topic,scope:{...topic.scope,topic:value}},{instruction:p.instruction,now}),publicTopicAllowed(value),value);
 }
 assert.equal(decodePreview({...p,nextRunAt:'2026-12-25T17:59:00.000Z'},{instruction:p.instruction,now}),null);
});

test('browser-compatible decoder also refuses unsafe public topic and accepts exact public fixture',()=>{
 const vm=require('node:vm'),fs=require('node:fs'),env={};
 const p=basePreview(),now=Date.parse('2026-12-25T18:00:00.000Z');
 vm.runInNewContext(fs.readFileSync(require.resolve('../flow-scheduled-contract'),'utf8'),env);
 const check=topic=>vm.runInNewContext('!!FlowScheduledContract.decodePreview('+JSON.stringify({...p,scope:{kind:'cloud_read',app:'web',operation:'public_topic_news',topic,period:'today_utc',limit:6}})+','+JSON.stringify({instruction:p.instruction,now})+')',env);
 assert.equal(check('Java release'),true);assert.equal(check('Aadhaar 1234 5678 9012'),false);
});
