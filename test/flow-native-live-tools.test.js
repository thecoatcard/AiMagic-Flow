'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createLiveVoiceService}=require('../flow-voice-wiring');
const {createFlowGates}=require('../flow-gates');
const {createApprovals}=require('../flow-approvals');
const {createComposioTools,createWriteAttemptFence}=require('../flow-composio-tools');
const {reviewedFixture,ACCOUNT,SEND,UNSUPPORTED_REPLY,ARGS,PROMPT,SCHEMA,REPLY_SCHEMA}=require('./support/reviewed-action-fixture.cjs');
const {createAutoApprovalPolicy}=require('../flow-auto-approval');
const settle=async()=>{for(let i=0;i<15;i++)await new Promise(r=>setImmediate(r));};
function manualProofClock(){
 let now=1000,sequence=0;const timers=new Map();
 const timing={
  now:()=>now,
  setTimeout:(fn,delay)=>{const id=++sequence;timers.set(id,{fn,at:now+delay});return id;},
  clearTimeout:id=>timers.delete(id),
 };
 // Advance the production proof timer without depending on CPU load or
 // how long the fixture's asynchronous settle() takes on Windows.
 const advance=ms=>{
  const target=now+ms;
  for(;;){
   const due=[...timers].filter(([,timer])=>timer.at<=target).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];
   if(!due)break;
   const [id,timer]=due;now=timer.at;timers.delete(id);timer.fn();
  }
  now=target;
 };
 return {timing,advance};
}
const READ='GMAIL_FETCH_EMAILS', THREAD='GMAIL_GET_THREAD', SEARCH='NOTION_SEARCH', BLOCK='NOTION_LIST_BLOCK_CHILDREN';
const GITHUB='GITHUB_GET_REPOSITORY_CONTENT',GIT_LIST='GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER',GIT_GET='GITHUB_GET_REPOSITORY';
const SHEET='GOOGLESHEETS_GET_VALUES', DRIVE='GOOGLEDRIVE_LIST_FILES', SHEET_ID='fixture-sheet-id';
const SHEET_SEARCH='GOOGLESHEETS_SEARCH_SPREADSHEETS', SHEET_NAMES='GOOGLESHEETS_GET_SHEET_NAMES', SHEET_VALUES='GOOGLESHEETS_VALUES_GET';
const SHARING='GOOGLEDRIVE_ADD_FILE_SHARING_PREFERENCE', FOLDER='GOOGLEDRIVE_FIND_FOLDER', GMAIL_PEOPLE='GMAIL_SEARCH_PEOPLE';
const CANONICAL_SHEET_QUERY='google sheets get spreadsheet rows find values search sheet';
const THREAD_ID='19aa12bb34cc56de', MESSAGE_ID='19aa12bb34cc56dd', PAGE_ID='12345678-1234-1234-1234-123456789abc', MARKER='a'.repeat(64);
const schemas={
 [GIT_LIST]:{type:'object',properties:{}},
 [GIT_GET]:{type:'object',properties:{owner:{type:'string'},repo:{type:'string'}},required:['owner','repo']},
 [GITHUB]:{type:'object',properties:{owner:{type:'string'},repo:{type:'string'},path:{type:'string'},ref:{type:'string'}},required:['owner','repo','path']},
 [READ]:{type:'object',properties:{query:{type:'string'}},required:['query']},
 [THREAD]:{type:'object',properties:{thread_id:{type:'string'}},required:['thread_id']},
 [SEARCH]:{type:'object',properties:{query:{type:'string'}},required:['query']},
 [BLOCK]:{type:'object',properties:{block_id:{type:'string'}},required:['block_id']},
 [SEND]:SCHEMA,[UNSUPPORTED_REPLY]:REPLY_SCHEMA,
 [SHEET]:{type:'object',properties:{spreadsheet_id:{type:'string'},range:{type:'string'}},required:['spreadsheet_id','range']},
 [DRIVE]:{type:'object',properties:{query:{type:'string'}},required:['query']},
 [SHEET_SEARCH]:{type:'object',properties:{query:{type:'string'},search_type:{type:'string'},max_results:{type:'integer'}},required:['query']},
 [SHEET_NAMES]:{type:'object',properties:{spreadsheet_id:{type:'string'}},required:['spreadsheet_id']},
 [SHEET_VALUES]:{type:'object',properties:{spreadsheet_id:{type:'string'},range:{type:'string'}},required:['spreadsheet_id','range']},
};
function fixture(opts={}){
 const gates=createFlowGates({initial:{liveVoice:true,apps:opts.apps!==false,browser:opts.browser===true}}),cards=[],executes=[],calls=[],sessions=[],events=[],controlCalls=[],requests=[];
 let account=ACCOUNT,generation=1,signedIn=true,svc;
 const policy=createAutoApprovalPolicy({getAccount:()=>account,isAvailable:()=>signedIn&&gates.isOn('apps')});
 const approvals=createApprovals({getAccount:()=>account,canAutoApprove:policy.shouldApprove,send:e=>{if(e.type==='request')cards.push(e);events.push(e);svc?.refresh();}});
 const review=reviewedFixture({getAccount:()=>signedIn?account:'',executes,autoReview:opts.autoReview!==false});const fence=new Map();
 const composioTools=createComposioTools({reviewClient:review.client,writeFence:createWriteAttemptFence({store:{get:k=>fence.get(k)??null,put:(k,v)=>fence.set(k,structuredClone(v)),remove:k=>fence.delete(k)}}),getAccount:()=>account,getAccountLabel:()=> 'fixture@example.invalid',apps:{isDisabled:toolkit=>!!opts.disabled?.includes(toolkit)},isAppsAvailable:()=>signedIn&&gates.isOn('apps'),requestApproval:r=>approvals.request(r),
  request:async(path,request={})=>{
   requests.push({path,request});
   if(opts.beforeRequest) await opts.beforeRequest(path,request);
   if(path.startsWith('/v1/composio/search')){
    if(opts.searchOverride)return opts.searchOverride(new URL(path,'https://fixture.invalid').searchParams.get('q'));
    const notion=path.toLowerCase().includes('notion'),sheets=path.toLowerCase().includes('sheets');const slugs=path.toLowerCase().includes('github')?[GITHUB,GIT_LIST,GIT_GET]:sheets?[READ,SHEET_VALUES,SHEET,DRIVE]:notion?[SEARCH,BLOCK]:[READ,THREAD,opts.unsupported?UNSUPPORTED_REPLY:SEND];
    if(opts.compact)return {status:'available',items:slugs.map(tool=>({tool,summary:tool.toLowerCase()})),resultCount:slugs.length,matchCount:slugs.length,truncated:false};
    return {results:[{primaryToolSlugs:slugs}],toolSchemas:Object.fromEntries(slugs.map(tool=>[tool,{inputSchema:schemas[tool]}]))};
   }
   if(path.startsWith('/v1/composio/tool-meta')){
    const tool=decodeURIComponent(path.split('=')[1]);if(opts.metaOverride)return opts.metaOverride(tool);return {tool,version:'v1',readOnly:tool!==SEND&&tool!==UNSUPPORTED_REPLY,schemaStatus:'available',inputSchema:schemas[tool]};
   }
   if(path.startsWith('/v1/composio/toolkit-status')){const q=new URL(path,'https://fixture.invalid').searchParams;return {toolkit:q.get('toolkit'),connectionState:'connected',...(q.get('readProof')==='1'&&{readConnectionMarker:MARKER})};}
   if(path==='/v1/composio/execute'){
    assert.ok(![SEND,UNSUPPORTED_REPLY].includes(request.body.tool),'legacy mutation broker prohibited');
    executes.push(request.body);
    if(opts.execute)return opts.execute(request.body,request.signal);
    const data=({
     [GITHUB]:{content:'fixture docs'},
     [GIT_LIST]:[{full_name:'thecoatcard/AiMagicBackend',private:true},{full_name:'thecoatcard/OtherRepo',private:true}],
     [GIT_GET]:{full_name:'thecoatcard/AiMagicBackend',private:true},
     [READ]:{messages:[{messageId:MESSAGE_ID,threadId:THREAD_ID,subject:'Interview schedule',sender:'Alice',snippet:'Next round'}]},
     [THREAD]:{thread:{id:THREAD_ID,messages:[{sender:'Alice',body:'Please attend on Friday at 10 AM.'}]}},
     [SEARCH]:{object:'list',results:[{object:'page',id:PAGE_ID,title:'Project Atlas'}]},
     [BLOCK]:{results:[{type:'paragraph',paragraph:{rich_text:[{plain_text:'Decision: ship Friday; owner Alex.'}]}}]},
     [DRIVE]:{files:[{id:SHEET_ID,name:'Budget',mimeType:'application/vnd.google-apps.spreadsheet'}]},
     [SHEET]:{range:'Budget!A1:B3',values:[['Category','Amount'],['Travel','420'],['Total','420']]},
     [SHEET_SEARCH]:opts.googleProof?{files:[{id:SHEET_ID,name:'Job Application Tracker',mimeType:'application/vnd.google-apps.spreadsheet'}]}:{spreadsheets:[{spreadsheetId:SHEET_ID,title:'Job Application Tracker'}]},
     [SHEET_NAMES]:opts.googleProof?{sheet_names:['Applications','Interviews']}:{sheetNames:['Applications']},
     [SHEET_VALUES]:request.body.arguments?.range?.startsWith('Budget!')?{range:'Budget!A1:B3',values:[['Category','Amount'],['Travel','420'],['Total','420']]}:{range:'Applications!A1:B3',values:[['Company','Status'],['Fixture Co','Applied'],['Sample Co','Interview']]},

    })[request.body.tool];
    return {successful:true,resultType:'completed',data,...(([READ,THREAD,SEARCH,BLOCK,GITHUB,GIT_LIST,GIT_GET].includes(request.body.tool)||opts.googleProof&&[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES].includes(request.body.tool))&&{readConnectionMarker:MARKER})};
   }
   throw Error('unexpected fixture request');
  }});
 const makeSession=async h=>{
  const session={h,frames:[],sendToolResult:(id,name,response)=>session.frames.push({id,name,response}),sendText:()=>{throw Error('native voice must not fabricate user turns');},sendAudio(){},sendAudioEnd(){},ping(){},close(){},reauth(){}};
  sessions.push(session);return session;
 };
 svc=createLiveVoiceService({isOwnerRevisionCurrent:()=>true,gates,approvals,composioTools,getAccount:()=>account,getGeneration:()=>generation,hasAuth:()=>signedIn,getAuth:()=>({gatewayUrl:'https://gw.invalid',accessToken:'fixture',installationId:'inst'}),refreshToken:async()=>null,
   createLiveSession:makeSession,send:(_c,p)=>events.push(p),ipcMain:{handle:(n,fn)=>calls.push([n,fn])},fromMainWindow:opts.fromMainWindow||(()=>true),
   getEngine:()=>({startLiveVoice:async()=>({ok:true}),stopLiveVoice:async()=>{},playLiveVoice(){},interruptLiveVoice(){},muteLiveVoice(){}}),
   controlStart:async req=>{controlCalls.push(req);return {ok:true}},retryDelaysMs:[0],progressSpeech:async()=>null,progressTiming:{manualPublicReview:false,...opts.progressTiming},searchPublic:opts.searchPublic,newsResearch:opts.newsResearch,
   streamTurn:()=>{throw Error('never route native voice to text chat')},runToolLoop:()=>{throw Error('never run a text-model tool loop')}
 });
 const session=()=>sessions.at(-1);
 const call=async(id,name,args,s=session())=>{s.h.onToolCall({call_id:id,name,args});await settle();return s.frames.find(f=>f.id===id)?.response;};
 const speak=(text,final=true)=>session().h.onTranscript({role:'input',text,final,finished:final});
 const discover=(id='discover',query='Gmail message')=>call(id,'composio_search',{query});
 const action=(id,tool,args,summary)=>call(id,'composio_propose_action',{tool,arguments:args,...(summary&&{summary})});
 return {review,svc,gates,cards,executes,events,controlCalls,requests,sessions,session,call,speak,discover,action,approvals,ipc:(name,payload,sender={})=>calls.find(c=>c[0]===name)[1](sender,payload),
   change:()=>{account='u2';generation++},logout:()=>{signedIn=false;generation++}};
}
test('native session advertises only negotiated functions, Gmail discovery -> read -> content returns exact raw current result',async()=>{
 const h=fixture();await h.svc.start();assert.deepEqual(h.session().h.tools,['composio_search','composio_propose_action','web_search']);
 h.speak('Check my Gmail unread');const tools=await h.discover();assert.equal(tools.status,'ok');assert.equal(tools.tools[0].tool,READ);
 const read=await h.action('read-1',READ,{query:'is:unread'});
 assert.equal(read.status,'done');assert.equal(read.result.messages[0].subject,'Interview schedule');assert.equal(h.cards.length,0);
 // Same-turn exact ID from an independently attested search is preapproved.
 await h.action('detail-1',THREAD,{thread_id:THREAD_ID});
 assert.equal(h.cards.length,0);
 const detail=h.session().frames.find(f=>f.id==='detail-1')?.response;
 assert.equal(detail.status,'done');assert.equal(detail.result.thread.messages[0].body,'Please attend on Friday at 10 AM.');
 assert.deepEqual(h.session().frames.map(x=>x.id),['discover','read-1','detail-1']);
 const activity=h.events.filter(e=>e?.type==='tool-activity');assert.equal(activity.filter(e=>e.phase==='start').length,3);assert.equal(activity.filter(e=>e.phase==='finish').length,3);assert.ok(activity.filter(e=>e.phase==='finish').every(e=>e.status==='done'&&Number.isFinite(e.durationMs)&&e.durationMs>=0));assert.equal(new Set(activity.map(e=>e.turnId)).size,1);
 h.session().h.onTranscript({role:'output',text:'Fixture spoken result',final:true,finished:true});h.session().h.onTurnComplete();await settle();
 const committed=h.events.find(e=>e?.type==='transcript-committed'&&e.role==='output'&&e.text==='Fixture spoken result');assert.ok(committed);assert.equal(committed.turnId,activity[0].turnId);assert.ok(h.events.some(e=>e?.type==='tool-turn-complete'&&e.turnId===committed.turnId));
 assert.equal(h.session().frames.some(f=>f.name==='flow_delegate'),false);await h.svc.end();
});
test('production-shaped compact Gmail discovery hydrates exact schema and immediately enables native read',async()=>{
 const h=fixture({compact:true});await h.svc.start();h.speak('Check my Gmail unread');
 const found=await h.discover('compact-gmail','Gmail unread messages');
 assert.equal(found.status,'ok');assert.equal(found.discoveryStatus,'ready');assert.equal(found.outcome,'actions_discovered');assert.equal(found.confirmed,false);
 const action=found.tools.find(item=>item.tool===READ);assert.equal(action.schemaStatus,'available');assert.deepEqual(action.inputSchema,schemas[READ]);
 assert.equal(h.requests.filter(r=>r.path.startsWith('/v1/composio/tool-meta')).length,3);
 assert.equal(h.executes.length,0);assert.equal(h.cards.length,0);
 const result=await h.action('compact-read',action.tool,{query:'is:unread'});
 assert.equal(result.status,'done');assert.equal(result.confirmed,true);assert.equal(result.result.messages[0].subject,'Interview schedule');
 assert.equal(h.requests.filter(r=>r.path.startsWith('/v1/composio/tool-meta')&&r.path.includes(READ)).length,2);
 assert.equal(h.executes.length,1);assert.equal(h.cards.length,0);
 await h.svc.end();
});

test('Google Sheets compact discovery prioritizes exact app, finds sheet via Drive, reads actual structured rows with existing review',async()=>{
 const h=fixture({compact:true});await h.svc.start();h.speak('Read my Google Sheets spreadsheet named Budget using the Drive search');
 const discovery=await h.discover('sheets-discover','Google Sheets find spreadsheet and read values');
 assert.equal(discovery.discoveryStatus,'ready');assert.equal(discovery.tools[0].tool,SHEET_VALUES);
 assert.equal(discovery.tools[0].schemaStatus,'available');assert.deepEqual(discovery.tools[0].inputSchema,schemas[SHEET_VALUES]);
 const drive=discovery.tools.find(item=>item.tool===DRIVE);assert.equal(drive.schemaStatus,'available');
 let found=await h.action('find-sheet',drive.tool,{query:'Budget'});
 if(!found){assert.equal(h.cards.length,1);h.approvals.resolveFromUser(h.cards[0].id,'approved');await settle();found=h.session().frames.find(f=>f.id==='find-sheet').response;}
 assert.equal(found.status,'done',JSON.stringify(found));assert.equal(found.result.files[0].id,SHEET_ID);
 const readArgs={spreadsheet_id:found.result.files[0].id,range:'Budget!A1:B3'};
 let result=await h.action('read-sheet',discovery.tools[0].tool,readArgs);
 if(!result){const card=h.cards.at(-1);assert.equal(h.executes.length,1);h.approvals.resolveFromUser(card.id,'approved');await settle();result=h.session().frames.find(f=>f.id==='read-sheet').response;}
 assert.equal(result.status,'done');assert.equal(result.confirmed,true);
 assert.deepEqual(result.result.values,[['Category','Amount'],['Travel','420'],['Total','420']]);
 assert.deepEqual(h.executes.map(x=>x.tool),[DRIVE,SHEET_VALUES]);assert.equal(h.session().frames.some(f=>f.name==='flow_delegate'),false);
 // A provider read-only hint is not proof for a legacy non-allowlisted alias.
 const cardCount=h.cards.length;const alias=await h.action('unknown-read-alias',SHEET,readArgs);assert.equal(alias.status,'not_run');assert.equal(h.cards.length,cardCount);assert.equal(h.executes.length,2);
 await h.svc.end();
});

// Replay the observed server search mismatch: short spoken and Drive/file
// queries produced Gmail and Drive sharing/folder actions; the typed query
// found the three real Sheets capabilities. Synthetic schemas/results, no
// production user data, through the actual native Live service and transport.
const compactResult=slugs=>({status:'available',items:slugs.map(tool=>({tool,summary:tool.toLowerCase()})),resultCount:slugs.length,matchCount:slugs.length,truncated:false});
test('native spoken singular Sheet request routes the actual failing discovery queries to Sheets, then executes the three verified reads',async()=>{
 const h=fixture({searchOverride:query=>compactResult(query===CANONICAL_SHEET_QUERY
   ?[GMAIL_PEOPLE,SHARING,SHEET_VALUES,SHEET_NAMES,SHEET_SEARCH,FOLDER,READ]
   :[GMAIL_PEOPLE,READ,SHARING,FOLDER])});
 await h.svc.start();h.speak('Find a Google Sheet for my job applications');
 const found=await h.discover('first','find Google Sheet for job applications');
 assert.equal(found.targetToolkit,'googlesheets');assert.equal(found.discoveryStatus,'ready');
 assert.deepEqual(found.tools.map(x=>x.tool),[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]);
 assert.deepEqual(found.tools.map(x=>x.inputSchema),[schemas[SHEET_SEARCH],schemas[SHEET_NAMES],schemas[SHEET_VALUES]]);
 assert.deepEqual(h.requests.filter(r=>r.path.includes('/tool-meta')).map(r=>decodeURIComponent(r.path.split('=')[1])),[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]);
 for(const [i,query] of ['search Google Drive for job application spreadsheet','list files in Google Drive','search Google Drive for file named Job Application Tracker','search file Job Application Tracker'].entries()){
   const another=await h.discover('repeat-'+i,query);assert.deepEqual(another.tools.map(x=>x.tool),[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]);
 }
 assert.equal(h.requests.filter(r=>r.path.includes('/search?')).length,1,'same-turn discovery reused');
 h.session().h.onTurnComplete();h.speak('job application tracker');
 const followup=await h.discover('exact-title','search file Job Application Tracker');
 assert.deepEqual(followup.tools.map(x=>x.tool),[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]);
 const doRead=async(id,tool,args)=>{
   let result=await h.action(id,tool,args);
   if(!result){const card=h.cards.at(-1);assert.ok(card,'existing manual review shown');h.approvals.resolveFromUser(card.id,'approved');await settle();result=h.session().frames.find(f=>f.id===id).response;}
   assert.equal(result.status,'done');assert.equal(result.confirmed,true);return result.result;
 };
 const match=await doRead('search-title',SHEET_SEARCH,{query:'Job Application Tracker'});
 const id=match.spreadsheets[0].spreadsheetId;assert.equal(id,SHEET_ID);
 const tabs=await doRead('list-tabs',SHEET_NAMES,{spreadsheet_id:id});
 const values=await doRead('read-rows',SHEET_VALUES,{spreadsheet_id:id,range:tabs.sheetNames[0]+'!A1:B3'});
 assert.deepEqual(values.values,[['Company','Status'],['Fixture Co','Applied'],['Sample Co','Interview']]);
 assert.deepEqual(h.executes.map(x=>x.tool),[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]);
 assert.equal(h.session().frames.some(f=>f.name==='flow_delegate'),false);
 h.session().h.onTurnComplete();h.speak('Check my Gmail unread');
 const gmail=await h.discover('new-subject','Gmail unread messages');assert.ok(gmail.tools.some(x=>x.tool===READ));assert.equal(gmail.targetToolkit,undefined);
 await h.svc.end();
});
test('native exact scoped Sheets catalogue and verified connection receipts read title, tabs and bounded values without approval cards',async()=>{
 const h=fixture({googleProof:true,searchOverride:()=>({...compactResult([SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]),
  discoveryStatus:'ready',connectionState:'connected',items:[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES].map(tool=>({tool,inputSchema:schemas[tool],readMetadataStatus:'read_only_hint'}))})});
 await h.svc.start();h.speak('Read my Job Application Tracker spreadsheet');
 const found=await h.discover('sheet-scope','find Google Sheet for job applications');
 assert.equal(found.discoveryStatus,'ready');assert.deepEqual(found.tools.map(x=>x.tool),[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]);
 const search=await h.action('title',SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:5});
 assert.equal(search.status,'done');assert.equal(search.result.files[0].id,SHEET_ID);
 const names=await h.action('names',SHEET_NAMES,{spreadsheet_id:SHEET_ID});assert.deepEqual(names.result.sheet_names,['Applications','Interviews']);
 const values=await h.action('values',SHEET_VALUES,{spreadsheet_id:SHEET_ID,range:'Applications!A1:B3'});
 assert.equal(values.status,'done');assert.equal(values.confirmed,true);assert.deepEqual(values.result.values,[['Company','Status'],['Fixture Co','Applied'],['Sample Co','Interview']]);
 assert.equal(h.cards.length,0);assert.equal(h.executes.length,3);
 assert.ok(h.executes.every(x=>x.readConnectionMarker===MARKER));assert.equal(h.requests.filter(r=>r.path.includes('toolkit-status')&&r.path.includes('readProof=1')).length,3);
 assert.equal(JSON.stringify(h.session().frames).includes(MARKER),false);await h.svc.end();
});
test('adjacent literal spoken clarification completes prior explicit Sheets count scope without cards; unrelated target remains manual',async()=>{
 const h=fixture({googleProof:true,searchOverride:()=>({...compactResult([SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]),discoveryStatus:'ready',connectionState:'connected',
  items:[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES].map(tool=>({tool,inputSchema:schemas[tool]}))})});
 await h.svc.start();h.speak('How many jobs have I applied to in my Google Sheet?');
 await h.discover('initial-count','find Google Sheet for job applications');
 h.session().h.onTurnComplete();h.speak("It's Job Application Tracker");
 const found=await h.discover('clarified','search file Job Application Tracker');assert.equal(found.discoveryStatus,'ready');
 const match=await h.action('title',SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:5});
 assert.equal(match.status,'done');
 const names=await h.action('names',SHEET_NAMES,{spreadsheet_id:SHEET_ID});assert.deepEqual(names.result.sheet_names,['Applications','Interviews']);
 const values=await h.action('values',SHEET_VALUES,{spreadsheet_id:SHEET_ID,range:'Applications!A1:B3'});assert.equal(values.status,'done');
 assert.equal(h.cards.length,0);assert.equal(h.executes.length,3);assert.ok(h.executes.every(x=>x.readConnectionMarker===MARKER));
 await h.action('wrong-title',SHEET_SEARCH,{query:'jobs',search_type:'name',max_results:5});assert.equal(h.cards.length,1);assert.equal(h.executes.length,3);
 h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();await h.svc.end();
});
test('clarified Sheets context never autoapproves after unrelated intervening speech or ambiguous multi-app prior request',async()=>{
 for(const prior of ['Check my Google Sheet and Gmail','Update my Google Sheet','Check my Gmail']){
  const h=fixture({googleProof:true,searchOverride:()=>compactResult([SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES])});
  await h.svc.start();h.speak(prior);h.session().h.onTurnComplete();h.speak("It's Job Application Tracker");
  await h.discover('find','Google Sheets search spreadsheets by name');await h.action('manual',SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:5});
  assert.equal(h.cards.length,1);assert.equal(h.executes.length,0);h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();await h.svc.end();
 }
});

test('scoped server schema/connection status distinguishes actual disconnected/pending/unverified and rejects contradictory schemas',async()=>{
 for(const [ds,cs,outcome,message] of [
   ['exact_schema_unavailable','connected','discovery_incomplete',/connection was verified.*no exact action schema/],
   ['connection_required','disconnected','connection_required',/needs a connection/],
   ['connection_required','pending','connection_required',/setup is pending/],
   ['connection_unverified','unknown','connection_unverified',/could not be verified/],
 ]){
   const h=fixture({searchOverride:()=>({status:'unavailable',items:[],resultCount:0,matchCount:null,truncated:true,discoveryStatus:ds,connectionState:cs})});
   await h.svc.start();h.speak('Find my Google Sheet');
   const result=await h.discover('scoped','find Google Sheet for job applications');
   assert.equal(result.status,'ok');assert.equal(result.discoveryStatus,ds);assert.equal(result.connectionState,cs);assert.equal(result.outcome,outcome);assert.match(result.message,message);assert.equal(result.confirmed,false);
   const second=await h.discover('again','find Google Sheet for job applications');assert.equal(second.discoveryStatus,ds);
   assert.equal(h.requests.filter(r=>r.path.includes('/search?')).length,2,'state verdict is not cached');assert.equal(h.executes.length,0);await h.svc.end();
 }
 const bad=fixture({searchOverride:()=>({...compactResult([SHEET_SEARCH]),discoveryStatus:'connection_required',connectionState:'disconnected'})});
 await bad.svc.start();bad.speak('Find my Google Sheet');
 const result=await bad.discover('bad','find Google Sheet for job applications');assert.equal(result.status,'error');assert.equal(result.reason,'discovery_invalid');assert.equal(bad.requests.length,1);await bad.svc.end();
});

test('Sheets discovery no relevant read matches is not an access error, never hydrates unrelated actions',async()=>{
 const h=fixture({searchOverride:query=>compactResult(query==='google sheets search spreadsheets by name'?[SHEET_SEARCH]:[GMAIL_PEOPLE,READ,SHARING,FOLDER,'GOOGLESHEETS_VALUES_UPDATE'])});
 await h.svc.start();h.speak('Find my Google Sheet');
 const result=await h.discover('miss','find Google Sheet for job applications');
 assert.equal(result.status,'ok');assert.equal(result.discoveryStatus,'empty');assert.equal(result.outcome,'no_actions_found');
 assert.match(result.message,/not a connection error/i);assert.equal(h.requests.filter(r=>r.path.includes('/tool-meta')).length,0);
 const refused=await h.action('wrong-app',SHARING,{});assert.equal(refused.status,'error');assert.equal(h.executes.length,0);
 const narrowed=await h.discover('specific','google sheets search spreadsheets by name');
 assert.equal(narrowed.discoveryStatus,'ready');assert.deepEqual(narrowed.tools.map(x=>x.tool),[SHEET_SEARCH]);assert.deepEqual(narrowed.tools[0].inputSchema,schemas[SHEET_SEARCH]);
 assert.equal(h.requests.filter(r=>r.path.includes('/search?')).length,2);await h.svc.end();
});
test('disabled Sheets refuses before gateway search and invalid discovery reports no verified connection outcome',async()=>{
 const disabled=fixture({disabled:['googlesheets'],searchOverride:()=>{throw Error('must not search');}});
 await disabled.svc.start();disabled.speak('Read my Google Sheet');
 const rejected=await disabled.discover('disabled','search Google Drive for named sheet');
 assert.equal(rejected.reason,'app_disabled');assert.equal(disabled.requests.length,0);await disabled.svc.end();
 const malformed=fixture({searchOverride:()=>({status:'available',items:{tool:SHEET_SEARCH}})});
 await malformed.svc.start();malformed.speak('Find my Google Sheet');
 const bad=await malformed.discover('bad','list files in Google Drive');
 assert.equal(bad.status,'error');assert.equal(bad.reason,'discovery_invalid');assert.match(bad.message,/No app connection outcome was verified/);
 assert.equal(malformed.executes.length,0);await malformed.svc.end();
});
test('explicit Sheets mutations and multi-app speech retain the model query and existing approval rules',async()=>{
 const h=fixture({searchOverride:query=>compactResult(query.includes('Gmail')?[READ]:[SHEET_VALUES,'GOOGLESHEETS_VALUES_UPDATE'])});
 await h.svc.start();h.speak('Update the Google Sheet');
 const update=await h.discover('update','Google Sheets update values');
 assert.ok(update.tools.some(x=>x.tool==='GOOGLESHEETS_VALUES_UPDATE'));assert.equal(update.targetToolkit,undefined);
 assert.equal(new URL(h.requests[0].path,'https://fixture.invalid').searchParams.get('q'),'Google Sheets update values');
 h.session().h.onTurnComplete();h.speak('Check my Gmail and my Google Sheets');
 const gmail=await h.discover('gmail','Gmail unread messages');assert.ok(gmail.tools.some(x=>x.tool===READ));assert.equal(gmail.targetToolkit,undefined);
 await h.svc.end();
});

test('unavailable and mismatched metadata cannot create an actionable schema or claim discovery is a connection error',async()=>{
 const h=fixture({compact:true,metaOverride:tool=>({tool:tool===READ?'GMAIL_DIFFERENT_TOOL':tool,version:'v1',readOnly:true,
   schemaStatus:tool===READ?'available':'unsupported',inputSchema:schemas[tool]})});
 await h.svc.start();h.speak('Check my Gmail');
 const found=await h.discover();assert.equal(found.status,'ok');assert.equal(found.discoveryStatus,'needs_narrower_search');
 assert.equal(found.outcome,'discovery_incomplete');assert.equal(found.confirmed,false);
 assert.equal(found.tools.some(item=>item.inputSchema||item.schemaStatus==='available'),false);
 assert.equal(h.executes.length,0);assert.equal(h.cards.length,0);
 const rejected=await h.action('wrong-meta-action',READ,{query:'is:unread'});assert.equal(rejected.status,'error');
 assert.equal(h.executes.length,0);assert.equal(h.cards.length,0);await h.svc.end();
});

test('Notion native query -> page ID -> block content, no text chat fallback',async()=>{
 const h=fixture();await h.svc.start();h.speak('Read Notion Project Atlas');
 const found=await h.discover('notion-discover','Notion search and page blocks');assert.equal(found.tools[0].tool,SEARCH);
 const pages=await h.action('notion-query',SEARCH,{query:'Project Atlas'});assert.equal(pages.result.results[0].id,PAGE_ID);
 await h.action('notion-blocks',BLOCK,{block_id:PAGE_ID});
 assert.equal(h.cards.length,0);
 const detail=h.session().frames.find(f=>f.id==='notion-blocks')?.response;
 assert.equal(detail.status,'done');assert.match(detail.result.results[0].paragraph.rich_text[0].plain_text,/Decision: ship Friday/);
 await h.svc.end();
});
test('native interim speech does not silently authorize a read; absent speech refuses stale proposals',async()=>{
 const clock=manualProofClock(),h=fixture({progressTiming:{...clock.timing,publicProofWaitMs:15}});await h.svc.start();
 try{
  assert.equal(await h.discover(),undefined);assert.equal(h.requests.length,0);
  clock.advance(14);await settle();
  assert.equal(h.session().frames.some(f=>f.id==='discover'),false);assert.equal(h.requests.length,0);
  clock.advance(1);await settle();
  const denied=h.session().frames.filter(f=>f.id==='discover');
  assert.equal(denied.length,1);assert.deepEqual(denied[0].response,{
   status:'not_run',outcome:'not_done',confirmed:false,message:'No completed spoken app request was available. Ask the user to repeat the app request; no app discovery or action was run.',
  });
  assert.equal(h.requests.length,0);assert.equal(h.executes.length,0);assert.equal(h.cards.length,0);
  h.speak('Check my Gmail unread');await h.discover('d2');
  assert.equal(h.session().frames.filter(f=>f.id==='discover').length,1,'late speech must not resurrect expired discovery');
  h.session().h.onTurnComplete();
  h.speak('Check my Gmail unread',false);await h.action('r2',READ,{query:'is:unread'});assert.equal(h.executes.length,0);assert.equal(h.cards.length,1);
  h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();assert.equal(h.session().frames.find(f=>f.id==='r2').response.status,'not_run');
 }finally{await h.svc.end();}
});
test('early native app discovery waits for genuine finalized same-utterance Sheets speech and dispatches exactly once',async()=>{
 const clock=manualProofClock(),h=fixture({progressTiming:{...clock.timing,publicProofWaitMs:15},searchOverride:q=>compactResult(q===CANONICAL_SHEET_QUERY?[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]:[GMAIL_PEOPLE])});
 await h.svc.start();
 try{
  assert.equal(await h.discover('early','find Google Sheet for job applications'),undefined);
  assert.equal(h.requests.length,0);
  h.speak('Find my Google Sheet for job applications',false);await settle();assert.equal(h.requests.length,0);
  clock.advance(14);await settle();
  assert.equal(h.session().frames.some(f=>f.id==='early'),false);assert.equal(h.requests.length,0);
  h.speak('Find my Google Sheet for job applications');await settle();
  const found=h.session().frames.find(f=>f.id==='early')?.response;assert.equal(found.discoveryStatus,'ready');assert.deepEqual(found.tools.map(x=>x.tool),[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]);
  clock.advance(2);await settle();
  await h.discover('early','find Google Sheet for job applications');assert.equal(h.requests.filter(r=>r.path.includes('/search?')).length,1);
  assert.equal(h.session().frames.filter(f=>f.id==='early').length,1);
  assert.equal(h.executes.length,0);assert.equal(h.cards.length,0);
 }finally{await h.svc.end();}
});
test('unfinalized native app discovery cannot use public activity evidence, manual public review or late stale speech',async()=>{
 for(const cancel of ['provider','turn','end','owner','markerless']){
  const clock=manualProofClock(),h=fixture({progressTiming:{...clock.timing,manualPublicReview:true,publicProofWaitMs:30}});await h.svc.start();
  try{
   assert.equal(await h.discover('pending','Google Sheets find spreadsheet'),undefined);
   if(cancel==='markerless'){
    h.session().h.onVoiceActivity({phase:'start',offset_ms:1000});
    h.session().h.onTranscript({role:'input',text:'Find my Google Sheet',final:true,start_ms:1000,end_ms:2000});
    h.session().h.onVoiceActivity({phase:'end',offset_ms:2000});
   } else {
    if(cancel==='provider')h.session().h.onToolCancel({call_ids:['pending']});
    if(cancel==='turn')h.session().h.onTurnComplete();
    if(cancel==='owner')h.change();
    if(cancel==='end')await h.svc.end();
    h.speak('Find my Google Sheet');
   }
   clock.advance(30);await settle();
   clock.advance(500);await settle();
   assert.equal(h.requests.length,0,cancel);assert.equal(h.executes.length,0,cancel);assert.equal(h.cards.length,0,cancel);
   assert.equal(h.events.some(e=>e.type==='public-query-review'),false,cancel);
   if(cancel==='markerless')assert.equal(h.session().frames.find(f=>f.id==='pending')?.response.status,'not_run');
  }finally{await h.svc.end();}
 }
});
test('native write is reviewed exactly once despite repeated call id and equivalent new id',async()=>{
 const h=fixture();await h.svc.start();h.speak(PROMPT);await h.discover('discover','Gmail send email');
 const args=ARGS;
 await h.action('w1',SEND,args,'Send email to Ravi');assert.equal(h.cards.length,1);assert.equal(h.executes.length,0);
 await h.action('w1',SEND,args,'Send email to Ravi');await h.action('w2',SEND,args,'Same email');
 assert.equal(h.cards.length,1);h.approvals.resolveFromUser(h.cards[0].id,'approved');await settle();
 assert.equal(h.executes.length,1);assert.equal(h.session().frames.filter(f=>f.id==='w1').length,1);
 assert.equal(h.session().frames.find(f=>f.id==='w2').response.status,'done');assert.equal(h.session().frames.find(f=>f.id==='w2').response.replayed,true);await h.svc.end();
});
test('declined write cannot be retried using a different call ID or control tool',async()=>{
 const h=fixture({browser:true});await h.svc.start();h.speak(PROMPT);await h.discover('discover','Gmail send email');
 await h.action('w1',SEND,ARGS);assert.equal(h.cards.length,1);
 h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();
 assert.equal((await h.action('w2',SEND,{...ARGS,body:'Hello again'})).status,'not_run');
 assert.equal((await h.call('c1','control_start',{mode:'browser',goal:'Send email to Ravi'})).status,'not_run');
 assert.equal(h.controlCalls.length,0);assert.equal(h.executes.length,0);await h.svc.end();
});
test('native control requires review; disabling gate or signing out stops pending action',async()=>{
 const h=fixture({browser:true,apps:false});await h.svc.start();assert.deepEqual(h.session().h.tools,['web_search','control_start']);
 h.speak('Open my report in browser');await h.call('c1','control_start',{mode:'browser',goal:'Open report'});assert.equal(h.cards.length,1);assert.equal(h.controlCalls.length,0);
 h.approvals.resolveFromUser(h.cards[0].id,'approved');await settle();assert.equal(h.controlCalls.length,1);assert.equal(h.session().frames.find(f=>f.id==='c1').response.status,'started');await h.svc.end();
});
test('native gateway cancellation and reconnect do not replay an old tool result or fake user text',async()=>{
 const h=fixture();await h.svc.start();h.speak(PROMPT);await h.discover('discover','Gmail send email');await h.action('w1',SEND,ARGS);
 const old=h.session();old.h.onClose({});await new Promise(r=>setTimeout(r,10));await settle();
 assert.equal(h.sessions.length,2);assert.equal(h.executes.length,0);assert.equal(h.approvals.listPending().length,0);
 assert.equal(h.session().frames.length,0);assert.equal((await h.action('w1',SEND,ARGS)).status,'not_run');assert.equal(h.executes.length,0);await h.svc.end();
});
test('native completed old result private data is never returned to a changed account or spoken turn',async()=>{
 const {createNativeVoiceTools}=require('../flow-live-tools');
 let account='u1',generation=1,current=true,calls=0,release;
 const tools=createNativeVoiceTools({gates:{isOn:()=>true},approvals:{listPending:()=>[],cancelChat(){}},
   composioTools:{handle:async()=>{calls++;return new Promise(resolve=>{release=()=>resolve({status:'done',result:{body:'PRIVATE FIXTURE'}})})}},
   control:{declarations:()=>[],noteDeclined(){}},hasAuth:()=>true,getAccount:()=>account,getGeneration:()=>generation});
 tools.begin('chat-fixed');
 const auth={connectionSeq:1,turnEpoch:1,text:'Read my Gmail',hasUserInput:true,isCurrent:()=>current};
 const call={id:'same',name:'composio_propose_action',args:{tool:READ,arguments:{query:'is:unread'}}};
 const first=tools.call(call,auth);await settle();current=false;release();
 assert.equal((await first).confirmed,true);assert.equal(JSON.stringify(await first).includes('PRIVATE FIXTURE'),false);
 current=true;
 const later=await tools.call(call,{...auth,turnEpoch:2});assert.equal(later.status,'error');assert.equal(calls,1);
 account='u2';generation++;
 const foreign=await tools.call(call,auth);assert.equal(foreign.status,'not_run');assert.equal(JSON.stringify(foreign).includes('PRIVATE FIXTURE'),false);
});
test('news and public search retain evidence and never use a private model-generated query',async()=>{
 const queries=[],h=fixture({searchPublic:async q=>{queries.push(q);return [{title:'Gemini release',url:'https://example.org/gemini/release-2026.html',snippet:'Gemini release status and release date.'}]}});
 await h.svc.start();h.speak('Search latest Gemini release status');
 const result=await h.call('web1','web_search',{query:'model injected secret words'});
 assert.equal(result.status,'ok');assert.equal(result.results[0].title,'Gemini release');assert.ok(queries[0].includes('Gemini'));assert.ok(!queries[0].includes('injected'));
 h.session().h.onTurnComplete();h.speak('Check my Gmail unread');
 assert.equal((await h.call('web2','web_search',{query:'secret text'})).status,'error');assert.equal(queries.length,1);await h.svc.end();
});
test('unsupported names, oversized args and stale account cannot execute native app actions',async()=>{
 const h=fixture();await h.svc.start();h.speak('Check my Gmail unread');
 assert.equal((await h.call('legacy','flow_delegate',{request:'check Gmail'})).status,'error');
 assert.equal((await h.call('oversize','composio_search',{query:'a'.repeat(8000)})).status,'error');
 await h.discover();h.change();assert.equal(await h.action('read',READ,{query:'is:unread'}),undefined);assert.equal(h.executes.length,0);await h.svc.end();
});
test('disconnect while tool metadata is pending cannot create a stale approval after reconnect',async()=>{
 let release,metaStarted=false;
 const h=fixture({beforeRequest:async p=>{if(p.startsWith('/v1/composio/tool-meta')){metaStarted=true;await new Promise(r=>release=r);}}});
 await h.svc.start();h.speak(PROMPT);await h.discover('discover','Gmail send email');await h.action('stale-meta',SEND,ARGS);assert.equal(metaStarted,true);
 const old=h.session();old.h.onClose({});await new Promise(r=>setTimeout(r,10));await settle();assert.equal(h.sessions.length,2);
 release();await settle();assert.equal(h.cards.length,0);assert.equal(h.executes.length,0);assert.equal(h.approvals.listPending().length,0);
 await h.svc.end();
});
test('old socket late transcript and tool call after close are ignored even before reconnect starts',async()=>{
 const h=fixture();await h.svc.start();const old=h.session();old.h.onClose({});
 old.h.onTranscript({role:'input',text:'Check my Gmail unread',final:true,finished:true});
 old.h.onToolCall({call_id:'old-late',name:'composio_search',args:{query:'Gmail'}});
 await new Promise(r=>setTimeout(r,10));await settle();
 assert.equal(h.requests.length,0);assert.equal(h.sessions.length,2);assert.equal(h.session().frames.length,0);await h.svc.end();
});
test('cancel one parallel native call preserves exact user proof and allows the other verified read',async()=>{
 let release;const h=fixture({beforeRequest:async p=>{if(p.startsWith('/v1/composio/tool-meta'))await new Promise(r=>(release||=[]).push(r));}});
 await h.svc.start();h.speak('Check my Gmail unread');await h.discover();
 await h.action('cancelled-read',READ,{query:'is:unread'});await h.action('other-read',READ,{query:'in:inbox is:unread'});
 assert.equal(release.length,2);h.session().h.onToolCancel({call_ids:['cancelled-read']});
 release.forEach(r=>r());await settle();
 assert.equal(h.cards.length,0);assert.equal(h.executes.length,1);assert.equal(h.executes[0].arguments.query,'in:inbox is:unread');
 assert.equal(h.session().frames.some(f=>f.id==='cancelled-read'),false);assert.equal(h.session().frames.find(f=>f.id==='other-read')?.response.status,'done');await h.svc.end();
});
test('provider cancellation before call delivery never opens a card or executes a native action',async()=>{
 const h=fixture();await h.svc.start();h.speak(PROMPT);await h.discover('discover','Gmail send email');
 h.session().h.onToolCancel({call_ids:['future']});await h.action('future',SEND,ARGS);
 assert.equal(h.cards.length,0);assert.equal(h.executes.length,0);assert.equal(h.session().frames.some(f=>f.id==='future'),false);
 await h.svc.end();
});
test('private personal speech is not sent to public search, and unrelated speech cannot revive stale news geography',async()=>{
 const news=[],queries=[];
 const h=fixture({newsResearch:async plan=>{news.push(plan.region);return [];},searchPublic:async q=>{queries.push(q);return [];}});
 await h.svc.start();h.speak('Latest India news');assert.equal((await h.call('news','web_search',{query:'India news'})).status,'failed');assert.deepEqual(news,['India']);
 h.session().h.onTurnComplete();h.speak('My salary is private');assert.equal((await h.call('private','web_search',{query:'public salary information'})).status,'error');
 h.session().h.onTurnComplete();h.speak('What about today?');assert.equal((await h.call('stale-news','web_search',{query:'today'})).status,'error');
 assert.deepEqual(news,['India']);assert.equal(queries.length,0);await h.svc.end();
});
test('private Google Sheets speech cannot be redirected into public web search',async()=>{
 const queried=[];const h=fixture({searchPublic:async q=>{queried.push(q);return [];}});
 await h.svc.start();h.speak('Read my Google Sheets spreadsheet');
 const rejected=await h.call('private-sheets-web','web_search',{query:'private spreadsheet title'});
 assert.equal(rejected.status,'error');assert.equal(queried.length,0);assert.equal(h.executes.length,0);await h.svc.end();
});
test('native public tool waits for the same utterance final transcript, including call-before-first-input',async()=>{
 const queries=[],h=fixture({searchPublic:async q=>{queries.push(q);return [{title:q,url:'https://example.org/research/verified-evidence.html',snippet:q+' details from public evidence'}];}});
 await h.svc.start();
 assert.equal(await h.call('early-no-input','web_search',{query:'injected model terms'}),undefined);
 assert.deepEqual(queries,[]);
 h.speak('Search latest Gemini release status');await settle();
 assert.equal(h.session().frames.find(f=>f.id==='early-no-input')?.response.status,'ok');
 assert.equal(queries.length,1);assert.ok(queries[0].includes('Gemini'));assert.ok(!queries[0].includes('injected'));
 h.session().h.onTurnComplete();
 h.speak('Search latest public technology',false);
 assert.equal(await h.call('early-interim','web_search',{query:'technology'}),undefined);
 assert.equal(queries.length,1);
 h.speak('Search latest public technology release');await settle();
 assert.equal(h.session().frames.find(f=>f.id==='early-interim')?.response.status,'ok');
 assert.equal(queries.length,2);await h.svc.end();
});
test('early public search never dispatches private or cancelled utterance proof',async()=>{
 const queries=[],h=fixture({searchPublic:async q=>{queries.push(q);return [];}});await h.svc.start();
 h.speak('Search latest',false);
 await h.call('private-proof','web_search',{query:'public news'});
 h.speak('Search my Gmail and private documents');await settle();
 assert.equal(h.session().frames.find(f=>f.id==='private-proof')?.response.status,'error');assert.deepEqual(queries,[]);
 h.session().h.onTurnComplete();
 await h.call('cancelled-proof','web_search',{query:'public news'});
 h.session().h.onToolCancel({call_ids:['cancelled-proof']});
 h.speak('Search latest public technology news');await settle();
 assert.deepEqual(queries,[]);assert.equal(h.session().frames.some(f=>f.id==='cancelled-proof'),false);
 h.session().h.onTurnComplete();
 await h.call('ended-proof','web_search',{query:'public news'});
 await h.svc.end();
 h.speak('Search latest public technology news');await settle();assert.deepEqual(queries,[]);
});
test('public web provider budget resets per finalized user turn, no nested planning and no repeated same-turn query',async()=>{
 const queries=[],h=fixture({searchPublic:async q=>{queries.push(q);return [{title:q,url:'https://example.org/research/current-evidence.html',snippet:q+' published public evidence'}];}});
 await h.svc.start();
 for(let i=0;i<5;i++){
  h.speak('Search latest facility technology policy '+i);
  const result=await h.call('public-'+i,'web_search',{query:'policy'});
  assert.equal(result.status,'ok');assert.equal(result.results.length,1);assert.equal(queries.length,i+1);
  const replay=await h.call('same-turn-'+i,'web_search',{query:'latest policy more details'});
  assert.equal(replay.status,'ok');assert.equal(queries.length,i+1);
  h.session().h.onTurnComplete();
 }
 await h.svc.end();
});
test('unavailable public web evidence is a failed result, not an answered outcome; alternate stays bounded each turn',async()=>{
 const queries=[],h=fixture({searchPublic:async q=>{queries.push(q);throw new Error('blocked');}});await h.svc.start();
 for(let i=0;i<2;i++){
  h.speak('Search latest public facility technology update '+i);
  const result=await h.call('failed-search-'+i,'web_search',{query:'technology'});
  assert.equal(result.status,'failed');assert.equal(result.outcome,'failed');assert.equal(result.insufficient,true);
  assert.deepEqual(result.results,[]);assert.equal(queries.length,2*(i+1));
  h.session().h.onTurnComplete();
 }
 await h.svc.end();
});
test('interruption and completed-turn boundaries discard deferred public lookup with no stale result',async()=>{
 const queries=[],h=fixture({searchPublic:async q=>{queries.push(q);return [];}});await h.svc.start();
 await h.call('stale-boundary','web_search',{query:'public news'});
 h.session().h.onTurnComplete();
 h.speak('Search latest Gemini release');await settle();
 assert.deepEqual(queries,[]);assert.equal(h.session().frames.find(f=>f.id==='stale-boundary')?.response.status,'not_run');
 h.session().h.onTurnComplete();h.speak('Search latest public',false);
 await h.call('interrupt-proof','web_search',{query:'public news'});
 h.session().h.onInterrupted();
 h.speak('Search latest public technology release');await settle();
 assert.deepEqual(queries,[]);assert.equal(h.session().frames.some(f=>f.id==='interrupt-proof'),false);
 await h.svc.end();
});
test('new speech aborts in-flight public provider, never relays old result evidence',async()=>{
 let resolve,signal;
 const h=fixture({searchPublic:async(q,opts)=>{signal=opts.signal;return new Promise(r=>resolve=r);}});
 await h.svc.start();h.speak('Search latest Apollo mission release status');
 await h.call('pending-public','web_search',{query:'mission release'});
 assert.ok(signal&&!signal.aborted);
 h.speak('Check my Gmail unread');assert.equal(signal.aborted,true);
 resolve([{title:'Apollo public fixture',url:'https://example.org/news/apollo-update.html',snippet:'Apollo mission public research'}]);await settle();
 const old=h.session().frames.find(f=>f.id==='pending-public')?.response;
 assert.ok(!old||old.status==='not_run');assert.ok(!JSON.stringify(old||{}).includes('Apollo public fixture'));
 await h.svc.end();
});
test('missing provider final marker does not masquerade as network failure or send unfinished speech',async()=>{
 const queries=[],h=fixture({progressTiming:{publicProofWaitMs:15},searchPublic:async q=>{queries.push(q);return [];}});await h.svc.start();
 h.session().h.onTranscript({role:'input',text:'Search latest public technology release',final:true,finished:false});
 await h.call('no-finished-marker','web_search',{query:'technology release'});
 await new Promise(r=>setTimeout(r,45));await settle();
 const fail=h.session().frames.find(f=>f.id==='no-finished-marker')?.response;
 assert.equal(fail?.status,'not_run');assert.match(fail?.message||'',/repeat the public search/);assert.deepEqual(queries,[]);
 await h.svc.end();
});
test('markerless normal transcript is accepted only with matching explicit provider activity boundaries',async()=>{
 const queries=[],h=fixture({searchPublic:async q=>{queries.push(q);return [{title:q,url:'https://example.org/release/current-evidence.html',snippet:q+' public release evidence'}]}});
 await h.svc.start();
 h.session().h.onVoiceActivity({phase:'start',offset_ms:1000});
 await h.call('timed-search','web_search',{query:'untrusted generated topic'});
 h.session().h.onTranscript({role:'input',text:'Search latest Gemini release',final:true,start_ms:1000,end_ms:2000});
 h.session().h.onVoiceActivity({phase:'end',offset_ms:2000});
 await new Promise(r=>setTimeout(r,320));await settle();
 assert.equal(h.session().frames.find(f=>f.id==='timed-search')?.response.status,'ok');
 assert.equal(queries.length,1);assert.ok(queries[0].includes('Gemini'));
 h.session().h.onTurnComplete();
 h.session().h.onVoiceActivity({phase:'start',offset_ms:3000});
 h.session().h.onTranscript({role:'input',text:'Search latest report',final:true,start_ms:3000,end_ms:3500});
 await h.call('mismatched-proof','web_search',{query:'public report'});
 h.session().h.onVoiceActivity({phase:'end',offset_ms:3800});
 await new Promise(r=>setTimeout(r,320));assert.equal(queries.length,1);
 await h.svc.end();
});
test('markerless public query review sends only explicit typed user topic through original native tool call',async()=>{
 const queries=[],h=fixture({progressTiming:{manualPublicReview:true,publicProofWaitMs:15,publicReviewMs:1000},fromMainWindow:e=>e?.trusted===true,
  searchPublic:async q=>{queries.push(q);return [{title:q,url:'https://example.org/public/release-details.html',snippet:q+' public evidence'}]}});
 await h.svc.start();
 await h.call('manual-search','web_search',{query:'untrusted model query'});await new Promise(r=>setTimeout(r,60));
 const review=h.events.find(e=>e.type==='public-query-review');assert.ok(review);assert.deepEqual(queries,[]);
 const submit=(payload,sender={trusted:true})=>h.ipc('voice:public-query-review',{chatId:review.chatId,reviewId:review.reviewId,...payload},sender);
 assert.equal(submit({text:'Latest Gemini release'},{trusted:false}).ok,false);
 assert.equal(submit({reviewId:'foreign',text:'Latest Gemini release'}).ok,false);
 assert.equal(submit({text:'my gmail unread messages'}).ok,false);
 assert.deepEqual(queries,[]);
 assert.equal(submit({text:'Search latest Gemini release'}).ok,true);await settle();
 assert.equal(h.session().frames.find(f=>f.id==='manual-search')?.response.status,'ok');
 assert.equal(queries.length,1);assert.ok(queries[0].includes('Gemini'));assert.ok(!queries[0].includes('untrusted'));
 assert.ok(h.events.some(e=>e.type==='public-query-review-ended'&&e.reviewId===review.reviewId));
 assert.equal(submit({text:'again'}).ok,false);await h.svc.end();
});
test('manual public query review cannot outlive cancellation/account switch',async()=>{
 const queries=[],h=fixture({progressTiming:{manualPublicReview:true,publicProofWaitMs:15,publicReviewMs:1000},searchPublic:async q=>{queries.push(q);return []}});
 await h.svc.start();await h.call('cancel-review','web_search',{query:'public news'});
 await new Promise(r=>setTimeout(r,60));const review=h.events.find(e=>e.type==='public-query-review');assert.ok(review);
 assert.equal(h.ipc('voice:public-query-review',{chatId:review.chatId,reviewId:review.reviewId,cancel:true}).ok,true);await settle();
 assert.equal(h.session().frames.find(f=>f.id==='cancel-review')?.response.status,'not_run');
 h.session().h.onTurnComplete();await h.call('account-review','web_search',{query:'public news'});
 await new Promise(r=>setTimeout(r,60));const second=h.events.filter(e=>e.type==='public-query-review').at(-1);assert.notEqual(second.reviewId,review.reviewId);
 h.change();assert.equal(h.ipc('voice:public-query-review',{chatId:second.chatId,reviewId:second.reviewId,text:'Latest public news'}).ok,false);assert.deepEqual(queries,[]);
 await h.svc.end();
});
test('native markerless app discovery accepts only fully covered provider speech',async()=>{
 const h=fixture({progressTiming:{publicProofWaitMs:1800}});await h.svc.start();
 try{
 h.session().h.onVoiceActivity({phase:'start',offset_ms:1000});
 await h.discover('timed-app','untrusted Gmail request');
 h.session().h.onTranscript({role:'input',text:'Find my Google Sheet',final:true,start_ms:1000,end_ms:2000});
 h.session().h.onVoiceActivity({phase:'end',offset_ms:2000});
 await new Promise(r=>setTimeout(r,500));await settle();
 assert.ok(h.requests.length>0);
 }finally{await h.svc.end();}
});
if(process.env.FLOW_QA_REAL_NEWS==='1')test('native Live adapter with real consecutive public evidence',async()=>{
 const h=fixture();await h.svc.start();
 try{
  let n=0;
  for(const text of ["What is today's India news?", "What is the latest science news?"]){
    const id='real-news-'+(++n);
    h.speak(text);await h.call(id,'web_search',{query:'ignored model topic'});
    const until=Date.now()+30000;
    let result;
    while(Date.now()<until){
      result=h.session().frames.find(f=>f.id===id)?.response;
      if(result)break;
      await new Promise(r=>setTimeout(r,100));
    }
    assert.equal(result?.status,'ok',JSON.stringify(result?.message));
    assert.ok(result.results.length>0);
    assert.ok(result.results.every(r=>r.title&&r.publishedAt&&/^https?:/.test(r.url)));
    console.log('Public evidence',id,result.results.length);
    h.session().h.onTurnComplete();
  }
 }finally{await h.svc.end();}
});

// Provider speech may arrive with exact start/end offsets instead of `finished`.
// Both utterances below use that production-shaped protocol.
async function markerlessSpeech(h,text,start,end,{activityEnd=end,waitMs=340}={}) {
 h.session().h.onVoiceActivity({phase:'start',offset_ms:start});
 h.session().h.onTranscript({role:'input',text,final:true,start_ms:start,end_ms:end});
 h.session().h.onVoiceActivity({phase:'end',offset_ms:activityEnd});
 await new Promise(r=>setTimeout(r,waitMs));await settle();
}
const sheetFixture=(extra={})=>fixture({googleProof:true,searchOverride:()=>({...compactResult([SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES]),discoveryStatus:'ready',connectionState:'connected',items:[SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES].map(tool=>({tool,inputSchema:schemas[tool]}))}),...extra});
test('markerless provider app proof preserves exact adjacent Sheets clarification and receipt authorization',async()=>{
 const h=sheetFixture();await h.svc.start();
 try{
  await markerlessSpeech(h,'How many jobs have I applied to in my Google Sheet?',1000,2000);
  const first=await h.discover('ms-first','find Google Sheet for job applications');
  assert.equal(first.targetToolkit,'googlesheets');h.session().h.onTurnComplete();
  await markerlessSpeech(h,"It's Job Application Tracker",3000,4000);
  const found=await h.discover('ms-clarified','search file Job Application Tracker');
  assert.equal(found.targetToolkit,'googlesheets');assert.equal(found.discoveryStatus,'ready');
  const match=await h.action('ms-title',SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:5});
  assert.equal(match?.status,'done');
  const names=await h.action('ms-names',SHEET_NAMES,{spreadsheet_id:SHEET_ID});assert.deepEqual(names.result.sheet_names,['Applications','Interviews']);
  const values=await h.action('ms-values',SHEET_VALUES,{spreadsheet_id:SHEET_ID,range:'Applications!A1:B3'});assert.equal(values.status,'done');
  assert.equal(h.cards.length,0);assert.equal(h.executes.length,3);assert.ok(h.executes.every(x=>x.readConnectionMarker===MARKER));
  assert.equal(h.session().frames.some(f=>f.name==='flow_delegate'),false);
 }finally{await h.svc.end();}
});
test('mismatched, interrupted, superseded interim and nonadjacent markerless speech cannot grant follow-up read scope',async()=>{
 for(const kind of ['mismatch','interrupted','interim','intervening']){
  const h=sheetFixture();await h.svc.start();
  try{
   await markerlessSpeech(h,'How many jobs have I applied to in my Google Sheet?',1000,2000,{activityEnd:kind==='mismatch'?2200:2000});
   if(kind==='interrupted')h.session().h.onInterrupted();
   if(kind==='interim')h.session().h.onTranscript({role:'input',text:'actually never mind',final:false});
   h.session().h.onTurnComplete();
   if(kind==='intervening'){h.speak('Tell me about the weather');h.session().h.onTurnComplete();}
   await markerlessSpeech(h,"It's Job Application Tracker",3000,4000);
   const found=await h.discover('ms-negative-'+kind,'search file Job Application Tracker');
   assert.equal(found.targetToolkit,undefined,kind);
   await h.action('ms-manual-'+kind,SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:5});
   assert.equal(h.cards.length,1,kind);assert.equal(h.executes.length,0,kind);
   h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();
  }finally{await h.svc.end();}
 }
});
test('typed public review topic never becomes previous connected-app authorization',async()=>{
 const h=sheetFixture({progressTiming:{manualPublicReview:true,publicProofWaitMs:25,publicReviewMs:1000},searchPublic:async q=>[{title:q,url:'https://example.org/research/current-evidence.html',snippet:q+' public evidence'}]});
 await h.svc.start();
 try{
  await h.call('public-only','web_search',{query:'public topic'});await new Promise(r=>setTimeout(r,70));
  const review=h.events.find(e=>e.type==='public-query-review');assert.ok(review);
  // This would match the adjacent app clarification parser if incorrectly reused.
  assert.equal(h.ipc('voice:public-query-review',{chatId:review.chatId,reviewId:review.reviewId,text:'Find Google Sheet'}).ok,true);await settle();
  h.session().h.onTurnComplete();
  h.speak("It's Job Application Tracker");
  const found=await h.discover('after-public-review','search file Job Application Tracker');assert.equal(found.targetToolkit,undefined);
  await h.action('manual-only-title',SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:5});
  assert.equal(h.cards.length,1);assert.equal(h.executes.length,0);
  h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();
 }finally{await h.svc.end();}
});
// Observed on authenticated Gemini: activity START, normal untimed input,
// activity END, blocking tool call; an old turn interruption/completion can
// arrive after START for the next input but before its transcription.
async function orderedSpeech(h,text,start,end){
 h.session().h.onVoiceActivity({phase:'start',offset_ms:start});
 h.session().h.onTranscript({role:'input',text,final:true,finished:false});
 h.session().h.onVoiceActivity({phase:'end',offset_ms:end});
}
async function quiet(){await new Promise(r=>setTimeout(r,620));await settle();}
test('single ordered provider activity with no transcript offsets runs all verified Sheets reads',async()=>{
 const h=sheetFixture();await h.svc.start();try{
  await orderedSpeech(h,'Read my Google Sheet named Job Application Tracker',1000,2000);
  await h.discover('untimed-discovery','find sheet by name');await quiet();
  assert.equal(h.session().frames.find(f=>f.id==='untimed-discovery')?.response.targetToolkit,'googlesheets');
  const title=await h.action('untimed-title',SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:3});assert.equal(title?.status,'done');
  const names=await h.action('untimed-names',SHEET_NAMES,{spreadsheet_id:SHEET_ID});assert.equal(names?.status,'done');
  const values=await h.action('untimed-values',SHEET_VALUES,{spreadsheet_id:SHEET_ID,range:'Applications!A1:B2'});assert.equal(values?.status,'done');
  assert.equal(h.cards.length,0);assert.equal(h.executes.length,3);
 }finally{await h.svc.end();}
});
test('observed provider old interruption and turnComplete preserve untouched new start and ordered new speech only',async()=>{
 const queries=[],h=fixture({searchPublic:async q=>{queries.push(q);return [{title:q,url:'https://example.org/test/evidence',snippet:q+' verified evidence'}]}});await h.svc.start();try{
  await orderedSpeech(h,'Search latest India news',440,3960);
  await h.call('old','web_search',{query:'untrusted model topic'});
  h.session().h.onVoiceActivity({phase:'start',offset_ms:4280});
  h.session().h.onToolCancel({call_ids:['old']});h.session().h.onInterrupted();h.session().h.onTurnComplete();
  h.session().h.onTranscript({role:'input',text:'Search latest public technology release',final:true,finished:false});
  h.session().h.onVoiceActivity({phase:'end',offset_ms:6800});
  await h.call('new','web_search',{query:'untrusted model topic'});await quiet();
  assert.equal(h.session().frames.some(f=>f.id==='old'),false);assert.equal(h.session().frames.find(f=>f.id==='new')?.response.status,'ok');
  assert.ok(queries.length>0);assert.equal(queries.some(q=>q.includes('India')||q.includes('untrusted')),false);
 }finally{await h.svc.end();}
});
test('normal turnComplete never silently drops a pending still-valid discovery or an unverified proof refusal',async()=>{
 const h=sheetFixture();await h.svc.start();try{
  await orderedSpeech(h,'Read my Google Sheet named Job Application Tracker',1000,2000);
  await h.discover('wait-proof','find Google Sheet');h.session().h.onTurnComplete();await quiet();
  assert.equal(h.session().frames.find(f=>f.id==='wait-proof')?.response.targetToolkit,'googlesheets');
  const title=await h.action('after-early-complete',SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:3});assert.equal(title?.status,'done');
  h.session().h.onTurnComplete();
  await h.discover('no-proof','find Google Sheet');h.session().h.onTurnComplete();await settle();
  const denied=h.session().frames.find(f=>f.id==='no-proof')?.response;assert.equal(denied?.status,'not_run');
 }finally{await h.svc.end();}
});
test('untimed proof is refused for delayed, interim, overlapping, mixed-offset and unclosed prior activity',async()=>{
 for(const kind of ['delayed','interim','overlap','mixed','unclosed','ambiguous-prior','old-before-boundary']){
  const h=fixture({progressTiming:{publicProofWaitMs:700}});await h.svc.start();try{
   const p=h.session().h;
   if(kind==='ambiguous-prior'){p.onVoiceActivity({phase:'start',offset_ms:100});p.onVoiceActivity({phase:'end',offset_ms:200});p.onTurnComplete();}
   p.onVoiceActivity({phase:'start',offset_ms:1000});
   if(kind==='delayed')p.onVoiceActivity({phase:'end',offset_ms:2000});
   if(kind==='interim')p.onTranscript({role:'input',text:'Find my Google',final:false});
   if(kind==='mixed')p.onTranscript({role:'input',text:'Find my Google',final:true,start_ms:1000,end_ms:1500});
   if(kind==='overlap')p.onVoiceActivity({phase:'start',offset_ms:1500});
   if(kind==='old-before-boundary'){p.onTranscript({role:'input',text:'Find my Google Sheet',final:true});p.onVoiceActivity({phase:'end',offset_ms:2000});p.onVoiceActivity({phase:'start',offset_ms:2500});}
   p.onTranscript({role:'input',text:'Find my Google Sheet',final:true,finished:false});
   if(kind!=='delayed'&&kind!=='unclosed')p.onVoiceActivity({phase:'end',offset_ms:kind==='old-before-boundary'?3000:2000});
   await h.discover('bad-'+kind,'find my Google Sheet');await new Promise(r=>setTimeout(r,780));await settle();
   assert.equal(h.requests.length,0,kind);assert.equal(h.executes.length,0,kind);assert.equal(h.session().frames.find(f=>f.id==='bad-'+kind)?.response.status,'not_run',kind);
  }finally{await h.svc.end();}
 }
});
test('ordered cumulative normal chunks may form one exact utterance, unclear concatenation cannot',async()=>{
 for(const cumulative of [true,false]){
  const h=fixture({progressTiming:{publicProofWaitMs:1000}});await h.svc.start();try{
   const p=h.session().h;p.onVoiceActivity({phase:'start',offset_ms:1000});
   p.onTranscript({role:'input',text:'Find my Google',final:true});p.onTranscript({role:'input',text:cumulative?'Find my Google Sheet':'Sheet',final:true});p.onVoiceActivity({phase:'end',offset_ms:2000});
   await h.discover('chunk','find my Google Sheet');await new Promise(r=>setTimeout(r,1100));await settle();
   assert.equal(h.requests.length>0,cumulative);
  }finally{await h.svc.end();}
 }
});
test('next activity after an already-seen early completion and settled tool needs no extra old boundary',async()=>{
 const h=sheetFixture();await h.svc.start();try{
  await orderedSpeech(h,'Find my Google Sheet for job applications',1000,2000);
  await h.discover('first-pending','find Google Sheets');h.session().h.onTurnComplete();await quiet();
  assert.equal(h.session().frames.find(f=>f.id==='first-pending')?.response.targetToolkit,'googlesheets');
  await orderedSpeech(h,"It's Job Application Tracker",3000,4000);
  await h.discover('next-pending','search file Job Application Tracker');await quiet();
  assert.equal(h.session().frames.find(f=>f.id==='next-pending')?.response.targetToolkit,'googlesheets');
  const title=await h.action('next-title',SHEET_SEARCH,{query:'Job Application Tracker',search_type:'name',max_results:3});assert.equal(title?.status,'done');assert.equal(h.cards.length,0);
 }finally{await h.svc.end();}
});
test('native Notion named Java lookup respects a spoken maximum page_size without review',async()=>{
 const tool='NOTION_SEARCH_NOTION_PAGE',schema={type:'object',properties:{query:{type:'string'},page_size:{type:'integer'}},required:['query']};
 const h=fixture({searchOverride:()=>({status:'available',items:[{tool,inputSchema:schema}],resultCount:1,matchCount:1,truncated:false}),metaOverride:t=>({tool:t,version:'v1',readOnly:true,schemaStatus:'available',inputSchema:schema}),execute:()=>({successful:true,resultType:'completed',data:{results:[]},readConnectionMarker:MARKER})});
 await h.svc.start();try{
  h.speak('Search my Notion for the page named Java with maximum three title results');await h.discover('notion-ceiling','Notion named page search');
  const result=await h.action('notion-safe',tool,{query:'Java',page_size:3});assert.equal(result?.status,'done');assert.equal(h.cards.length,0);assert.equal(h.executes.length,1);
  await h.action('notion-excess',tool,{query:'Java',page_size:4});assert.equal(h.cards.length,1);assert.equal(h.executes.length,1);h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();
 }finally{await h.svc.end();}
});
test('native Gmail current metadata-only scope projects omitted payload flag on verified schema before approval and execution',async()=>{
 const schema={type:'object',properties:{query:{type:'string'},max_results:{type:'integer'},include_payload:{type:'boolean'}},required:['query']};
 const h=fixture({searchOverride:()=>({status:'available',items:[{tool:READ,inputSchema:schema}],resultCount:1,matchCount:1,truncated:false}),metaOverride:t=>({tool:t,version:'v1',readOnly:true,schemaStatus:'available',inputSchema:schema})});
 await h.svc.start();try{
  h.speak('Search my Gmail for WANotifier with a maximum of two metadata only results');await h.discover('gmail-metadata','Gmail metadata search');
  const result=await h.action('gmail-safe',READ,{query:'WANotifier',max_results:2});assert.equal(result?.status,'done');assert.equal(h.cards.length,0);assert.equal(h.executes.length,1);assert.deepEqual(h.executes[0].arguments,{query:'WANotifier',max_results:2,include_payload:false});
  await h.action('gmail-excess',READ,{query:'WANotifier',max_results:3});assert.equal(h.cards.length,1);assert.equal(h.executes.length,1);h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();
 }finally{await h.svc.end();}
});
test('native exact Gmail subject-date request keeps sender/subject query and inbox scope without body or receipt leakage',async()=>{
 const query='from:status@example.invalid subject:"Worker job failed"',prompt='Search Gmail inbox with exact query '+query+' and return the latest three subjects and dates only. No message bodies.';
 const schema={type:'object',properties:{query:{type:'string'},max_results:{type:'integer'},include_payload:{type:'boolean'}},required:['query']};
 const h=fixture({searchOverride:()=>({status:'available',items:[{tool:READ,inputSchema:schema},{tool:THREAD,inputSchema:schemas[THREAD]}],resultCount:2,matchCount:2,truncated:false}),metaOverride:t=>({tool:t,version:'v1',readOnly:true,schemaStatus:'available',inputSchema:t===READ?schema:schemas[THREAD]}),execute:()=>({resultType:'completed',successful:true,readConnectionMarker:MARKER,data:{messages:[{subject:'Worker job failed',date:'2026-12-20',sender:'Fixture',body:'NO BODY',snippet:'NO SNIPPET',messageId:'receipt-id'},{subject:'Your verification code 123456',date:'2026-12-21'}]}})});
 await h.svc.start();try{
  h.speak(prompt);await h.discover('gmail-exact-discovery','Gmail metadata search');const result=await h.action('gmail-exact-read',READ,{query,max_results:3});
  assert.equal(result?.status,'done');assert.equal(h.cards.length,0);assert.equal(h.executes.length,1);assert.deepEqual(h.executes[0].arguments,{query:query+' in:inbox',max_results:3,include_payload:false});assert.equal(h.executes[0].readConnectionMarker,MARKER);
  assert.deepEqual(result.result.messages,[{subject:'Worker job failed',date:'2026-12-20',sender:'Fixture'}]);assert.doesNotMatch(JSON.stringify(result),/NO BODY|NO SNIPPET|receipt-id|123456/);
  const detail=await h.action('gmail-unsafe-detail',THREAD,{thread_id:THREAD_ID});assert.equal(detail?.status,'error');assert.equal(h.cards.length,0);assert.equal(h.executes.length,1);
 }finally{await h.svc.end();}
});
test('native GitHub named repo read and explicit next-turn file read need no cards; secrets and different path remain manual',async()=>{
 const args={owner:'thecoatcard',repo:'AiMagicBackend',path:'docs.md'},prior='Read docs.md from GitHub thecoatcard/AiMagicBackend repository';
 const h=fixture({compact:true});await h.svc.start();h.speak(prior);const found=await h.discover('github-discover','GitHub repository content');assert.equal(found.tools[0].tool,GITHUB);
 const one=await h.action('github-docs',GITHUB,args);assert.equal(one.status,'done');assert.equal(h.cards.length,0);assert.equal(h.executes[0].readConnectionMarker,MARKER);
 h.session().h.onTurnComplete();h.speak('Read README.md');await h.discover('github-followup','GitHub repository content');const two=await h.action('github-readme',GITHUB,{...args,path:'README.md'});assert.equal(two.status,'done');assert.equal(h.cards.length,0);assert.equal(h.executes.length,2);
 h.session().h.onTurnComplete();h.speak('Read .env from GitHub thecoatcard/AiMagicBackend repository');await h.discover('github-secret-discover','GitHub repository content');await h.action('github-secret',GITHUB,{...args,path:'.env'});assert.equal(h.cards.length,1);h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();assert.equal(h.session().frames.find(x=>x.id==='github-secret').response.status,'not_run');assert.equal(h.executes.length,2);await h.svc.end();
});

test('native GitHub exact current read-only prohibition permits named file and not unrequested paths',async()=>{
 const h=fixture({compact:true}),args={owner:'thecoatcard',repo:'AiMagicBackend',path:'docs.md'};
 await h.svc.start();try{
  h.speak('Use my connected GitHub account to read docs.md in the public repository thecoatcard/AiMagicBackend and list the three main features. Read only: do not edit, send, or make changes.');
  await h.discover('github-readonly-discover','GitHub repository content');
  const result=await h.action('github-readonly',GITHUB,args);assert.equal(result?.status,'done');assert.equal(h.cards.length,0);assert.equal(h.executes.length,1);assert.equal(h.executes[0].readConnectionMarker,MARKER);
  await h.action('github-unasked',GITHUB,{...args,path:'README.md'});assert.equal(h.cards.length,1);assert.equal(h.executes.length,1);h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();
  assert.equal(h.session().frames.find(x=>x.id==='github-unasked').response.status,'not_run');assert.equal(h.executes.length,1);
 }finally{await h.svc.end();}
});

test('exact reported native turn: named GitHub repo receipt grounds feature follow-up implicit docs.md only on same owner and repo',async()=>{
 const h=fixture({compact:true});await h.svc.start();h.speak('check my GitHub for AiMagic backend. And explain me what it is.');await h.discover('repo-find','GitHub repository search');
 const list=await h.action('repo-list',GIT_LIST,{});assert.equal(list.status,'done');assert.equal(h.cards.length,0);
 const details=await h.action('repo-details',GIT_GET,{owner:'thecoatcard',repo:'AiMagicBackend'});assert.equal(details.status,'done');assert.equal(h.cards.length,0);
 h.session().h.onTurnComplete();h.speak('Can you tell me what all feature it has?');await h.discover('repo-features','GitHub repository content');
 const read=await h.action('repo-docs',GITHUB,{owner:'thecoatcard',repo:'AiMagicBackend',path:'docs.md'});assert.equal(read.status,'done');assert.equal(h.cards.length,0);assert.equal(h.executes.length,3);assert.ok(h.executes.every(x=>x.readConnectionMarker===MARKER));
 await h.action('repo-other',GITHUB,{owner:'thecoatcard',repo:'OtherRepo',path:'README.md'});assert.equal(h.cards.length,1);h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();assert.equal(h.executes.length,3);await h.svc.end();
});

test('native unsupported reply is not allowed to open old local review or dispatch',async()=>{
 const h=fixture({unsupported:true});await h.svc.start();h.speak('Reply to Alice');await h.discover('discover','Gmail reply to email');
 const result=await h.action('legacy-reply',UNSUPPORTED_REPLY,{thread_id:'th-1',message_body:'Hello'});
 assert.equal(result.status,'not_run');assert.equal(h.cards.length,0);assert.equal(h.review.prepares.length,0);assert.equal(h.executes.length,0);await h.svc.end();
});
