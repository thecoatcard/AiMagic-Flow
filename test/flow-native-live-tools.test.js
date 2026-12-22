'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createLiveVoiceService}=require('../flow-voice-wiring');
const {createFlowGates}=require('../flow-gates');
const {createApprovals}=require('../flow-approvals');
const {createComposioTools}=require('../flow-composio-tools');
const {createAutoApprovalPolicy}=require('../flow-auto-approval');
const settle=async()=>{for(let i=0;i<15;i++)await new Promise(r=>setImmediate(r));};
const READ='GMAIL_FETCH_EMAILS', THREAD='GMAIL_GET_THREAD', SEARCH='NOTION_SEARCH', BLOCK='NOTION_LIST_BLOCK_CHILDREN', SEND='GMAIL_REPLY_TO_THREAD';
const THREAD_ID='19aa12bb34cc56de', MESSAGE_ID='19aa12bb34cc56dd', PAGE_ID='12345678-1234-1234-1234-123456789abc', MARKER='a'.repeat(64);
const schemas={
 [READ]:{type:'object',properties:{query:{type:'string'}},required:['query']},
 [THREAD]:{type:'object',properties:{thread_id:{type:'string'}},required:['thread_id']},
 [SEARCH]:{type:'object',properties:{query:{type:'string'}},required:['query']},
 [BLOCK]:{type:'object',properties:{block_id:{type:'string'}},required:['block_id']},
 [SEND]:{type:'object',properties:{thread_id:{type:'string'},message_body:{type:'string'}},required:['thread_id','message_body']},
};
function fixture(opts={}){
 const gates=createFlowGates({initial:{liveVoice:true,apps:opts.apps!==false,browser:opts.browser===true}}),cards=[],executes=[],calls=[],sessions=[],events=[],controlCalls=[],requests=[];
 let account='u1',generation=1,signedIn=true,svc;
 const policy=createAutoApprovalPolicy({getAccount:()=>account,isAvailable:()=>signedIn&&gates.isOn('apps')});
 const approvals=createApprovals({getAccount:()=>account,canAutoApprove:policy.shouldApprove,send:e=>{if(e.type==='request')cards.push(e);events.push(e);svc?.refresh();}});
 const composioTools=createComposioTools({getAccount:()=>account,getAccountLabel:()=> 'fixture@example.invalid',apps:{isDisabled:()=>false},isAppsAvailable:()=>signedIn&&gates.isOn('apps'),requestApproval:r=>approvals.request(r),
  request:async(path,request={})=>{
   requests.push({path,request});
   if(opts.beforeRequest) await opts.beforeRequest(path,request);
   if(path.startsWith('/v1/composio/search')){
    const notion=path.toLowerCase().includes('notion');const slugs=notion?[SEARCH,BLOCK]:[READ,THREAD,SEND];
    return {results:[{primaryToolSlugs:slugs}],toolSchemas:Object.fromEntries(slugs.map(tool=>[tool,{inputSchema:schemas[tool]}]))};
   }
   if(path.startsWith('/v1/composio/tool-meta')){
    const tool=decodeURIComponent(path.split('=')[1]);return {tool,version:'v1',readOnly:tool!==SEND,schemaStatus:'available',inputSchema:schemas[tool]};
   }
   if(path.startsWith('/v1/composio/toolkit-status')){const q=new URL(path,'https://fixture.invalid').searchParams;return {toolkit:q.get('toolkit'),connectionState:'connected',...(q.get('readProof')==='1'&&{readConnectionMarker:MARKER})};}
   if(path==='/v1/composio/execute'){
    executes.push(request.body);
    if(opts.execute)return opts.execute(request.body,request.signal);
    const data=({
     [READ]:{messages:[{messageId:MESSAGE_ID,threadId:THREAD_ID,subject:'Interview schedule',sender:'Alice',snippet:'Next round'}]},
     [THREAD]:{thread:{id:THREAD_ID,messages:[{sender:'Alice',body:'Please attend on Friday at 10 AM.'}]}},
     [SEARCH]:{object:'list',results:[{object:'page',id:PAGE_ID,title:'Project Atlas'}]},
     [BLOCK]:{results:[{type:'paragraph',paragraph:{rich_text:[{plain_text:'Decision: ship Friday; owner Alex.'}]}}]},
     [SEND]:{sent:true},
    })[request.body.tool];
    return {successful:true,resultType:'completed',data,...(request.body.tool!==SEND&&{readConnectionMarker:MARKER})};
   }
   throw Error('unexpected fixture request');
  }});
 const makeSession=async h=>{
  const session={h,frames:[],sendToolResult:(id,name,response)=>session.frames.push({id,name,response}),sendText:()=>{throw Error('native voice must not fabricate user turns');},sendAudio(){},sendAudioEnd(){},ping(){},close(){},reauth(){}};
  sessions.push(session);return session;
 };
 svc=createLiveVoiceService({gates,approvals,composioTools,getAccount:()=>account,getGeneration:()=>generation,hasAuth:()=>signedIn,getAuth:()=>({gatewayUrl:'https://gw.invalid',accessToken:'fixture',installationId:'inst'}),refreshToken:async()=>null,
   createLiveSession:makeSession,send:(_c,p)=>events.push(p),ipcMain:{handle:(n,fn)=>calls.push([n,fn])},fromMainWindow:()=>true,
   getEngine:()=>({startLiveVoice:async()=>({ok:true}),stopLiveVoice:async()=>{},playLiveVoice(){},interruptLiveVoice(){},muteLiveVoice(){}}),
   controlStart:async req=>{controlCalls.push(req);return {ok:true}},retryDelaysMs:[0],progressSpeech:async()=>null,searchPublic:opts.searchPublic,newsResearch:opts.newsResearch,
   streamTurn:()=>{throw Error('never route native voice to text chat')},runToolLoop:()=>{throw Error('never run a text-model tool loop')}
 });
 const session=()=>sessions.at(-1);
 const call=async(id,name,args,s=session())=>{s.h.onToolCall({call_id:id,name,args});await settle();return s.frames.find(f=>f.id===id)?.response;};
 const speak=(text,final=true)=>session().h.onTranscript({role:'input',text,final,finished:final});
 const discover=(id='discover',query='Gmail message')=>call(id,'composio_search',{query});
 const action=(id,tool,args,summary)=>call(id,'composio_propose_action',{tool,arguments:args,...(summary&&{summary})});
 return {svc,gates,cards,executes,events,controlCalls,requests,sessions,session,call,speak,discover,action,approvals,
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
 assert.equal(h.session().frames.some(f=>f.name==='flow_delegate'),false);await h.svc.end();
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
 const h=fixture();await h.svc.start();assert.equal((await h.discover()).status,'not_run');assert.equal(h.requests.length,0);
 h.speak('Check my Gmail unread',false);await h.discover('d2');await h.action('r2',READ,{query:'is:unread'});assert.equal(h.executes.length,0);assert.equal(h.cards.length,1);
 h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();assert.equal(h.session().frames.find(f=>f.id==='r2').response.status,'not_run');await h.svc.end();
});
test('native write is reviewed exactly once despite repeated call id and equivalent new id',async()=>{
 const h=fixture();await h.svc.start();h.speak('Reply to Alice saying hello');await h.discover();
 const args={thread_id:'th-1',message_body:'Hello'};
 await h.action('w1',SEND,args,'Reply to Alice');assert.equal(h.cards.length,1);assert.equal(h.executes.length,0);
 await h.action('w1',SEND,args,'Reply to Alice');await h.action('w2',SEND,args,'Same reply');
 assert.equal(h.cards.length,1);h.approvals.resolveFromUser(h.cards[0].id,'approved');await settle();
 assert.equal(h.executes.length,1);assert.equal(h.session().frames.filter(f=>f.id==='w1').length,1);
 assert.equal(h.session().frames.find(f=>f.id==='w2').response.status,'done');assert.equal(h.session().frames.find(f=>f.id==='w2').response.replayed,true);await h.svc.end();
});
test('declined write cannot be retried using a different call ID or control tool',async()=>{
 const h=fixture({browser:true});await h.svc.start();h.speak('Reply to Alice');await h.discover();
 await h.action('w1',SEND,{thread_id:'th-1',message_body:'Hello'});assert.equal(h.cards.length,1);
 h.approvals.resolveFromUser(h.cards[0].id,'declined');await settle();
 assert.equal((await h.action('w2',SEND,{thread_id:'th-1',message_body:'Hello again'})).status,'not_run');
 assert.equal((await h.call('c1','control_start',{mode:'browser',goal:'Reply to Alice'})).status,'not_run');
 assert.equal(h.controlCalls.length,0);assert.equal(h.executes.length,0);await h.svc.end();
});
test('native control requires review; disabling gate or signing out stops pending action',async()=>{
 const h=fixture({browser:true,apps:false});await h.svc.start();assert.deepEqual(h.session().h.tools,['web_search','control_start']);
 h.speak('Open my report in browser');await h.call('c1','control_start',{mode:'browser',goal:'Open report'});assert.equal(h.cards.length,1);assert.equal(h.controlCalls.length,0);
 h.approvals.resolveFromUser(h.cards[0].id,'approved');await settle();assert.equal(h.controlCalls.length,1);assert.equal(h.session().frames.find(f=>f.id==='c1').response.status,'started');await h.svc.end();
});
test('native gateway cancellation and reconnect do not replay an old tool result or fake user text',async()=>{
 const h=fixture();await h.svc.start();h.speak('Reply to Alice');await h.discover();await h.action('w1',SEND,{thread_id:'th-1',message_body:'Hello'});
 const old=h.session();old.h.onClose({});await new Promise(r=>setTimeout(r,10));await settle();
 assert.equal(h.sessions.length,2);assert.equal(h.executes.length,0);assert.equal(h.approvals.listPending().length,0);
 assert.equal(h.session().frames.length,0);assert.equal((await h.action('w1',SEND,{thread_id:'th-1',message_body:'Hello'})).status,'not_run');assert.equal(h.executes.length,0);await h.svc.end();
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
 await h.svc.start();h.speak('Reply to Alice');await h.discover();await h.action('stale-meta',SEND,{thread_id:'th-1',message_body:'hello'});assert.equal(metaStarted,true);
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
 const h=fixture();await h.svc.start();h.speak('Reply to Alice');await h.discover();
 h.session().h.onToolCancel({call_ids:['future']});await h.action('future',SEND,{thread_id:'th-1',message_body:'hello'});
 assert.equal(h.cards.length,0);assert.equal(h.executes.length,0);assert.equal(h.session().frames.some(f=>f.id==='future'),false);
 await h.svc.end();
});
test('private personal speech is not sent to public search, and unrelated speech cannot revive stale news geography',async()=>{
 const news=[],queries=[];
 const h=fixture({newsResearch:async plan=>{news.push(plan.region);return [];},searchPublic:async q=>{queries.push(q);return [];}});
 await h.svc.start();h.speak('Latest India news');assert.equal((await h.call('news','web_search',{query:'India news'})).status,'ok');assert.deepEqual(news,['India']);
 h.session().h.onTurnComplete();h.speak('My salary is private');assert.equal((await h.call('private','web_search',{query:'public salary information'})).status,'error');
 h.session().h.onTurnComplete();h.speak('What about today?');assert.equal((await h.call('stale-news','web_search',{query:'today'})).status,'error');
 assert.deepEqual(news,['India']);assert.equal(queries.length,0);await h.svc.end();
});