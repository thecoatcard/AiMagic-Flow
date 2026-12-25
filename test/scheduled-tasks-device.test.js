'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createScheduledTasks,operation}=require('../scheduled-tasks-device');
const json=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
const previewDTO=(instruction,timezone)=>({id:'preview-fixture',digest:'a'.repeat(64),policyVersion:1,expiresAt:new Date(Date.now()+5*60000).toISOString(),nextRunAt:new Date(Date.now()+3600000).toISOString(),title:'Fixture email check',instruction,timezone,schedule:{kind:'daily',time:'20:00'},scope:{kind:'cloud_read',app:'gmail',operation:'check_job_application_emails',query:'newer_than:1d {subject:application subject:interview subject:assessment subject:recruiter}',limit:25},warnings:[]});
const fixture=({fetch,confirm=async()=>true,gate=true,requestTimeoutMs=12000,createTimeoutMs=25000,now=Date.now}={})=>{
 let active={generation:1,account:'acct-a',installationId:'install-a',accessToken:'token-a',baseUrl:'https://test.invalid',refresh:async()=> 'token-refreshed'};
 let lease={accountId:active.account,installationId:active.installationId,issuer:active.baseUrl,epoch:1,signal:new AbortController().signal};
 let allowed=gate,events=[],calls=[],notices=0,updates=0;
 const webContents={mainFrame:{}};
 const window={isDestroyed:()=>false,webContents,isVisible:()=>true,isFocused:()=>true,isMinimized:()=>false};
 const e={sender:webContents,senderFrame:webContents.mainFrame};
 const tasks=createScheduledTasks({getSession:()=>active,isCurrent:g=>active?.generation===g,getOwnerLease:()=>lease,isOwnerCurrent:l=>l===lease&&!!active,isDeviceEnabled:()=>allowed,getWindow:()=>window,confirmReminder:confirm,delay:async()=>{},notify:()=>notices++,onUpdated:()=>updates++,
   requestTimeoutMs,createTimeoutMs,now,fetchImpl:async(url,req)=>{calls.push({url,...req});return fetch?fetch(url,req,calls.length):json({ok:true});}});
 const raw=tasks.api,review=tasks.reviewDevice,register=tasks.register;tasks.api=(n,p={})=>raw(n,{ownerRevision:lease.epoch,...p});tasks.reviewDevice=(e,p={})=>review(e,{ownerRevision:lease.epoch,...p});tasks.register=ipc=>register({handle:(n,fn)=>ipc.handle(n,(e,p={})=>fn(e,{ownerRevision:lease.epoch,...p}))});
 return {tasks,e,calls,window,session:()=>({...active,lease}),lease:()=>lease,change: v=>{active=v;if(v&&v.generation!==lease.epoch)lease={accountId:v.account,installationId:v.installationId,issuer:v.baseUrl,epoch:v.generation,signal:new AbortController().signal};},gate:v=>{allowed=v;},notices:()=>notices,updates:()=>updates};
};
const claim={ok:true,claim:{task:{id:'t1',scope:{kind:'device',app:'device',operation:'review_reminder'},instruction:'Remind me to review my report'},run:{id:'r1',taskId:'t1'},leaseToken:'lease-secret',expiresAt:new Date(Date.now()+60000).toISOString()}};
test('allowlisted paths, bodies, strict IDs and confirmation; no arbitrary path or account fields',async()=>{
 const f=fixture();const handlers={};
 f.tasks.register({handle:(n,fn)=>handlers[n]=fn});
 assert.equal(Object.keys(handlers).length,12);assert.ok(handlers['tasks:capabilities']);assert.ok(handlers['tasks:verify-preview']);
 assert.equal((await handlers['tasks:list']({sender:f.e.sender,senderFrame:{}})).ok,false);
 assert.equal((await handlers['tasks:create'](f.e,{instruction:'Remind me',timezone:'Asia/Kolkata',clientRequestId:'c1'})).ok,false);
 assert.equal((await handlers['tasks:runs'](f.e,{id:'../user'})).ok,false);
 assert.equal((await handlers['tasks:create'](f.e,{instruction:'Remind me',timezone:'Asia/Kolkata',clientRequestId:'c1',confirmed:true,account:'bad',path:'/evil'})).ok,false);
 assert.equal(f.calls.length,0);
 const scoped=fixture({fetch:async(url,req)=>url.endsWith('/preview')?json({ok:true,preview:previewDTO(JSON.parse(req.body).instruction,JSON.parse(req.body).timezone)}):json({ok:true})});
 const prepared=(await scoped.tasks.api('preview',{instruction:'Remind me',timezone:'Asia/Kolkata'})).preview;
 assert.equal((await scoped.tasks.api('create',{previewId:prepared.id,previewDigest:prepared.digest,clientRequestId:'c1',confirmed:true,account:'bad',path:'/evil'})).ok,true);
 const req=scoped.calls[1];assert.equal(req.url,'https://test.invalid/v1/flow/tasks');assert.equal(req.headers.Authorization,'Bearer token-a');assert.equal(req.headers['Idempotency-Key'],'c1');assert.equal(req.redirect,'error');
 assert.deepEqual(JSON.parse(req.body),{previewId:prepared.id,previewDigest:prepared.digest,confirmed:true,clientRequestId:'c1'});
 assert.deepEqual(operation('runs',{id:'abc'}),['GET','/abc/runs',undefined,true]);
});
test('reads retry transient errors but mutations do not retry ambiguous outcome',async()=>{
 let n=0;const f=fixture({fetch:async()=>{if(++n<=2)return json({ok:false},503);return json({ok:true,items:[]});}});
 assert.equal((await f.tasks.api('list')).ok,true);assert.equal(n,3);
 n=0;assert.equal((await f.tasks.api('pause',{id:'t1'})).ok,false);assert.equal(n,1);
});
test('401 refresh is read-only and mutation never replays',async()=>{
 const f=fixture({fetch:async(_u,_r,n)=>n===1?json({},401):json({ok:true,run:{}})});
 assert.equal((await f.tasks.api('runNow',{id:'t1',clientRequestId:'r-now'})).ok,false);
 assert.equal(f.calls.length,1);
 const read=fixture({fetch:async(_u,_r,n)=>n===1?json({},401):json({ok:true,items:[]})});assert.equal((await read.tasks.api('list')).ok,true);assert.equal(read.calls[1].headers.Authorization,'Bearer token-refreshed');
});
test('response after logout/account switch is discarded; never replays under new token',async()=>{
 let resolve;const f=fixture({fetch:()=>new Promise(r=>resolve=r)});
 const result=f.tasks.api('list');f.change({...f.session(),generation:2,account:'acct-b',installationId:'install-b',accessToken:'token-b'});resolve(json({ok:true,items:['private']}));
 assert.equal((await result).ok,false);assert.equal(f.calls.length,1);
});
test('clear, bounded schedule guidance reaches the preview without exposing arbitrary errors',async()=>{
 const f=fixture({fetch:async()=>json({ok:false,code:'INVALID_SCHEDULE',error:'The schedule could not be previewed. Review the required details and try again.',clarification:{version:1,reason:'missing_recurrence',requiredFields:['recurrence']}},400)});
 const r=await f.tasks.api('preview',{instruction:'check emails sometimes',timezone:'Asia/Kolkata'});assert.deepEqual(r.clarification,{version:1,reason:'missing_recurrence',requiredFields:['recurrence']});assert.match(r.error,/Specify a recurrence/);
 const malformed=fixture({fetch:async()=>json({ok:false,code:'INVALID_SCHEDULE',error:'private arbitrary server value'},400)});
 const bad=await malformed.tasks.api('preview',{instruction:'check emails sometimes',timezone:'Asia/Kolkata'});assert.equal(bad.clarification.reason,'unavailable');assert.doesNotMatch(bad.error,/private arbitrary/);
});

test('unavailable endpoint has graceful marker',async()=>{
 const f=fixture({fetch:async()=>json({},404)});assert.equal((await f.tasks.api('list')).unavailable,true);
});
test('device heartbeat notifies once and never claims or performs control',async()=>{
 const f=fixture({fetch:async(url)=>json({ok:true,pending:[{taskId:'t1',runId:'r1'}]})});
 await f.tasks.heartbeat(f.session(),0);await f.tasks.heartbeat(f.session(),0);
 assert.equal(f.notices(),1);assert.equal(f.updates(),1);assert.equal(f.calls.some(c=>c.url.endsWith('claim')),false);
 f.gate(false);const count=f.calls.length;await f.tasks.heartbeat(f.session(),0);assert.equal(f.calls.length,count);
});
test('exact device review claims server lease and only acknowledges reminder, no automation',async()=>{
 const f=fixture({fetch:async(url)=>url.endsWith('claim')?json(claim):json({ok:true})});
 const result=await f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1',leaseToken:'attacker'});
 assert.deepEqual(result,{ok:true,manualReview:true,instruction:claim.claim.task.instruction,status:'succeeded'});
 assert.equal(f.calls.length,2);assert.deepEqual(JSON.parse(f.calls[0].body),{taskId:'t1',runId:'r1'});
 const finish=JSON.parse(f.calls[1].body);assert.equal(finish.leaseToken,'lease-secret');assert.equal(finish.status,'succeeded');assert.match(finish.summary,/No additional action was executed/);
 assert.equal(f.updates(),1);
});
test('decline cancels without executing, mismatched scope or lease never reports success',async()=>{
 let f=fixture({confirm:async()=>false,fetch:async(url)=>url.endsWith('claim')?json(claim):json({ok:true})});
 assert.equal((await f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1'})).cancelled,true);assert.equal(JSON.parse(f.calls[1].body).status,'cancelled');
 f=fixture({fetch:async()=>json({...claim,claim:{...claim.claim,task:{...claim.claim.task,scope:{kind:'device',app:'device',operation:'run_command'}}}})});
 assert.equal((await f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1'})).ok,false);assert.equal(f.calls.length,1);
});
test('gate off while review is open prevents report and concurrent review',async()=>{
 let resolve;const f=fixture({confirm:()=>new Promise(r=>resolve=r),fetch:async(url)=>url.endsWith('claim')?json(claim):json({ok:true})});
 const first=f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1'});
 while(!resolve) await new Promise(r=>setImmediate(r));
 assert.equal((await f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1'})).ok,false);
 f.gate(false);f.tasks.stop();resolve(true);assert.equal((await first).ok,false);assert.equal(f.calls.length,1);
});
test('failed finish never reports acknowledged success or returns draft',async()=>{
 const f=fixture({fetch:async(url)=>url.endsWith('claim')?json(claim):json({ok:false},409)});
 const out=await f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1'});assert.equal(out.ok,false);assert.equal(out.instruction,undefined);
});
test('explicit PC handoff produces only an unsent action draft and handed_off terminal status',async()=>{
 const handoff={...claim,claim:{...claim.claim,task:{...claim.claim.task,scope:{kind:'device',app:'device',operation:'review_handoff',resource:'Open my report'}}}};
 const f=fixture({fetch:async(url)=>url.endsWith('claim')?json(handoff):json({ok:true}),confirm:async(_win,draft,opts)=>{assert.equal(draft,'Open my report');assert.equal(opts.handoff,true);return true;}});
 const result=await f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1'});
 assert.deepEqual(result,{ok:true,manualReview:true,instruction:'Open my report',status:'handed_off'});
 assert.equal(JSON.parse(f.calls[1].body).status,'handed_off');
 assert.match(JSON.parse(f.calls[1].body).summary,/No desktop action was executed/);
});

test('reconnect starts current device heartbeat immediately, aborts old account and ignores old result',async()=>{
 const pending=[];
 const f=fixture({fetch:async(_url,req)=>new Promise(resolve=>pending.push({req,resolve}))});
 f.tasks.sync();assert.equal(f.calls.length,1);
 f.change({...f.session(),generation:2,account:'acct-b',installationId:'install-b',accessToken:'token-b'});
 f.tasks.sync();assert.equal(f.calls.length,2);
 assert.equal(pending[0].req.signal.aborted,true);assert.equal(f.calls[1].headers.Authorization,'Bearer token-b');
 pending[0].resolve(json({ok:true,pending:[{taskId:'ta',runId:'ra'}]}));
 pending[1].resolve(json({ok:true,pending:[{taskId:'tb',runId:'rb'}]}));
 await new Promise(r=>setImmediate(r));assert.equal(f.notices(),1);
 f.tasks.stop();assert.equal(pending[1].req.signal.aborted,true);
});
test('review display error is unknown, never acknowledged',async()=>{
 const f=fixture({confirm:async()=>{throw Error('dialog failed');},fetch:async(url)=>url.endsWith('claim')?json(claim):json({ok:true})});
 assert.equal((await f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1'})).ok,false);
 assert.equal(JSON.parse(f.calls[1].body).status,'unknown');
});

test('overall task deadline bounds a hung fetch, refresh and response body; late work is discarded',async()=>{
 let release;
 const f=fixture({requestTimeoutMs:30,fetch:()=>new Promise(r=>release=r)});
 const result=await f.tasks.api('list');
 assert.match(result.error,/timed out/);assert.equal(f.calls.length,1);assert.equal(f.calls[0].signal.aborted,true);
 release(json({ok:true,items:['late']}));await new Promise(r=>setImmediate(r));assert.equal(f.calls.length,1);
 const g=fixture({requestTimeoutMs:30,fetch:async()=>json({},401)});
 g.change({...g.session(),refresh:()=>new Promise(()=>{})});
 assert.match((await g.tasks.api('list')).error,/timed out/);assert.equal(g.calls.length,1);
 const h=fixture({requestTimeoutMs:30,fetch:async()=>({ok:true,status:200,json:()=>new Promise(()=>{})})});
 assert.match((await h.tasks.api('list')).error,/timed out/);
});

test('create requires exact prepared receipt and stale preview is specific recoverable guidance',async()=>{
 const instruction='Check my job application emails every day at 8 PM',f=fixture({fetch:async(url,req)=>url.endsWith('/preview')?json({ok:true,preview:previewDTO(instruction,'Asia/Kolkata')}):json({ok:false,code:'TASK_PREVIEW_CHANGED'},409)});
 const p=(await f.tasks.api('preview',{instruction,timezone:'Asia/Kolkata'})).preview;
 assert.equal(f.tasks.verifyPreview(f.lease(),p),true);assert.equal(f.tasks.verifyPreview(f.lease(),{...p,scope:{kind:'device'}}),false);
 const params={previewId:p.id,previewDigest:p.digest,confirmed:true,clientRequestId:'same-preview'};
 const result=await f.tasks.api('create',params);assert.equal(result.previewChanged,true);assert.match(result.error,/Preview the schedule again/i);
 assert.equal(JSON.parse(f.calls[1].body).previewDigest,p.digest);
 assert.equal((await f.tasks.api('create',{...params,previewDigest:'b'.repeat(64)})).ok,false);assert.equal(f.calls.length,2);
 f.change({...f.session(),generation:2,account:'acct-b',installationId:'install-b'});
 assert.equal((await f.tasks.api('create',{...params,ownerRevision:1})).ok,false);assert.equal(f.calls.length,2);
});
test('device review modal receives an abort at the exact server lease deadline',async()=>{
 let observed=false;
 const f=fixture({fetch:async(url)=>url.endsWith('claim')?json({...claim,claim:{...claim.claim,expiresAt:new Date(Date.now()+50).toISOString()}}):json({ok:true}),
 confirm:async(_win,_draft,{cancelSignal})=>new Promise(resolve=>{cancelSignal.addEventListener('abort',()=>{observed=true;resolve(null)},{once:true});})});
 const keep=setTimeout(()=>{},200);
 try{const r=await f.tasks.reviewDevice(f.e,{id:'t1',runId:'r1'});assert.equal(observed,true);assert.equal(r.ok,false);assert.match(r.error,/expired/);assert.equal(f.calls.length,1);}
 finally{clearTimeout(keep);}
});

test('Gmail creation has a distinct bounded deadline after exact preview',async()=>{
 const instruction='Check my job application emails every day at 8 PM';const prepare=(url,req)=>url.endsWith('/preview')?json({ok:true,preview:previewDTO(instruction,'Asia/Kolkata')}):null;
 const f=fixture({requestTimeoutMs:20,createTimeoutMs:120,fetch:(url,req)=>prepare(url,req)||new Promise(resolve=>setTimeout(()=>resolve(json({ok:true,item:{id:'t1'}})),45))});
 const p=(await f.tasks.api('preview',{instruction,timezone:'Asia/Kolkata'})).preview;
 const params={previewId:p.id,previewDigest:p.digest,confirmed:true,clientRequestId:'slow-verified'};
 assert.equal((await f.tasks.api('create',params)).ok,true);
 const h=fixture({requestTimeoutMs:20,createTimeoutMs:30,fetch:(url,req)=>prepare(url,req)||new Promise(()=>{})});const hp=(await h.tasks.api('preview',{instruction,timezone:'Asia/Kolkata'})).preview;
 assert.match((await h.tasks.api('create',{...params,previewId:hp.id,previewDigest:hp.digest})).error,/timed out/);assert.equal(h.calls.length,2);
});
test('confirmed task deletion is strictly scoped, never retried, and archive capability is explicit',async()=>{
 const f=fixture();const handlers={};f.tasks.register({handle:(n,fn)=>handlers[n]=fn});
 assert.equal((await handlers['tasks:delete'](f.e,{id:'task-1'})).ok,false);assert.equal((await handlers['tasks:delete'](f.e,{id:'../bad',confirmed:true})).ok,false);assert.equal((await handlers['tasks:delete']({sender:f.e.sender,senderFrame:{}},{id:'task-1',confirmed:true})).ok,false);assert.equal(f.calls.length,0);
 assert.equal((await handlers['tasks:delete'](f.e,{id:'task-1',confirmed:true,account:'other'})).ok,true);assert.equal(f.calls[0].url,'https://test.invalid/v1/flow/tasks/task-1/delete');assert.deepEqual(JSON.parse(f.calls[0].body),{confirmed:true});
 assert.equal((await f.tasks.api('list')).ok,true);assert.match(f.calls[1].url,/\?includeDeleted=1$/);
 const g=fixture({fetch:async()=>json({ok:false},503)});assert.equal((await g.tasks.api('deleteTask',{id:'task-1',confirmed:true})).ok,false);assert.equal(g.calls.length,1);
});

const catalogDTO=()=>({ok:true,catalog:{version:1,capabilities:[
 ['check_job_application_emails','cloud_read',[],25,'last_day'],
 ['check_gmail_metadata','cloud_read',['filter'],25,'last_day'],
 ['india_daily_news','cloud_read',[],6,'today_in'],
 ['public_topic_news','cloud_read',['topic'],6,'today_utc'],
 ['review_reminder','device',['reminder_text'],null,null],
 ['review_handoff','device',['device_draft'],null,null]
 ].map(([id,scopeKind,extra,maxRecords,period])=>({id,scopeKind,requiredFields:['time','recurrence','timezone',...extra],permission:scopeKind==='device'?'manual_review':'read_only',limits:{maxRecords,period},availability:'advisory'})),recurrence:['daily','weekdays','weekly','once'],clock:'12_or_24h',timezone:'iana',dst:{fold:'earlier',gap:'forward'}}});
test('catalog and exact cached preview are advisory/read only, stale scope or expiry never creates',async()=>{
 let clock=Date.now();const instruction='Check my job application emails every day at 8 PM';
 const f=fixture({now:()=>clock,fetch:async(url)=>url.endsWith('/capabilities')?json(catalogDTO()):json({ok:true,preview:previewDTO(instruction,'Asia/Kolkata')})});
 const catalog=await f.tasks.api('capabilities');assert.deepEqual(catalog,catalogDTO());assert.equal(f.calls[0].method,'GET');
 const p=(await f.tasks.api('preview',{instruction,timezone:'Asia/Kolkata'})).preview;assert.ok(p);
 const query={previewId:p.id,previewDigest:p.digest};
 assert.deepEqual(await f.tasks.api('verifyPreview',query),{ok:true,preview:p});
 assert.equal((await f.tasks.api('verifyPreview',{...query,previewDigest:'b'.repeat(64)})).ok,false);
 assert.equal((await f.tasks.api('verifyPreview',{...query,previewId:'other'})).ok,false);
 assert.equal(f.calls.length,2,'cache verification must make no transport');
 clock=Date.parse(p.expiresAt);assert.equal((await f.tasks.api('verifyPreview',query)).ok,false);
 assert.equal((await f.tasks.api('create',{...query,confirmed:true,clientRequestId:'expired'})).ok,false);assert.equal(f.calls.length,2);
 const bad=fixture({fetch:async()=>{const wire=catalogDTO();wire.catalog.capabilities[0].permission='write';return json(wire);}});
 assert.equal((await bad.tasks.api('capabilities')).ok,false);
});
test('A to B to fresh A and cancelled host preview response cannot return or cache old receipts',async()=>{
 const instruction='Check my job application emails every day at 8 PM',timezone='Asia/Kolkata',p=previewDTO(instruction,timezone);
 let release;const f=fixture({fetch:()=>new Promise(r=>release=r)});
 const old=f.tasks.preparePreview({instruction,timezone,ownerRevision:1});
 f.change({...f.session(),generation:2,account:'acct-b',installationId:'install-b',accessToken:'token-b'});
 f.change({...f.session(),generation:3,account:'acct-a',installationId:'install-a',accessToken:'token-a2'});
 release(json({ok:true,preview:p}));assert.equal((await old).ok,false);
 assert.equal((await f.tasks.api('verifyPreview',{previewId:p.id,previewDigest:p.digest})).ok,false);assert.equal(f.calls.length,1);
 let finish;const controller=new AbortController();const c=fixture({fetch:async()=>({ok:true,status:200,json:()=>new Promise(r=>finish=r)})});
 const pending=c.tasks.preparePreview({instruction,timezone,ownerRevision:1},{signal:controller.signal,guard:()=>true});
 while(!finish)await new Promise(r=>setImmediate(r));controller.abort();finish({ok:true,preview:p});
 assert.equal((await pending).ok,false);assert.equal(c.calls[0].signal.aborted,true);
 assert.equal((await c.tasks.api('verifyPreview',{previewId:p.id,previewDigest:p.digest})).ok,false);assert.equal(c.calls.length,1);
 let late;const k=fixture({fetch:()=>new Promise(r=>late=r)});
 const listing=k.tasks.api('capabilities');k.change({...k.session(),generation:2,account:'acct-b',installationId:'install-b',accessToken:'token-b'});
 late(json(catalogDTO()));assert.equal((await listing).ok,false);
});
test('malformed preview scope and guard rejection never enter cache or ordinary execution',async()=>{
 const instruction='Check my job application emails every day at 8 PM',timezone='Asia/Kolkata';
 const p=previewDTO(instruction,timezone),bad={...p,scope:{...p.scope,limit:100}};
 const f=fixture({fetch:async()=>json({ok:true,preview:bad})});
 assert.equal((await f.tasks.api('preview',{instruction,timezone})).ok,false);
 assert.equal((await f.tasks.api('verifyPreview',{previewId:p.id,previewDigest:p.digest})).ok,false);
 assert.equal((await f.tasks.api('create',{previewId:p.id,previewDigest:p.digest,confirmed:true,clientRequestId:'broaden'})).ok,false);
 assert.equal(f.calls.length,1);
 const past=fixture({fetch:async()=>json({ok:true,preview:{...p,nextRunAt:new Date(Date.now()-60000).toISOString()}})});
 const expired=await past.tasks.api('preview',{instruction,timezone});assert.equal(expired.clarification.reason,'expired');
 assert.equal((await past.tasks.api('verifyPreview',{previewId:p.id,previewDigest:p.digest})).ok,false);assert.equal(past.calls.length,1);
 assert.equal((await f.tasks.preparePreview({instruction,timezone,ownerRevision:1},{guard:()=>false})).ok,false);
 assert.equal(f.calls.length,1);
});
