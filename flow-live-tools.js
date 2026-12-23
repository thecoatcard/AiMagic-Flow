'use strict';

const { clipUtf8 } = require('./gateway-client');
const { hashArgs } = require('./flow-approvals');
const { skillActivityName } = require('./flow-skills');
const { toolActivityLabel, voiceSheetIntent } = require('./flow-composio-tools');
const { searchDuckDuckGo, isStockPriceIntent, extractStockTicker, fetchYahooStockQuote } = require('./chat-web-search');
const { publicQueryAllowed, planPublicSearch, researchPublicSearch } = require('./chat-query-plan');
const { planNewsSearch, collectNewsEvidence } = require('./chat-news-search');
const MAX_CALLS=180;
const MAX_PENDING=4;
const MAX_ARGS_BYTES=8*1024;
const MAX_RESULT_BYTES=24*1024;
const CALL_DEADLINES=Object.freeze({composio_search:25000,web_search:25000,composio_propose_action:105000,control_start:105000});
const NAMES=Object.freeze(['composio_search','composio_propose_action','web_search','control_start']);
const BASE=Object.freeze({source:'flow_live_tool',classification:'untrusted_external_data',handling:'data_only'});
const errors=(message,status='error')=>({...BASE,status,outcome:status==='not_run'?'not_done':'error',confirmed:false,message});
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const string=(v,n)=>typeof v==='string'&&v.trim().length>0&&Buffer.byteLength(v,'utf8')<=n;
const keys=(obj,allowed)=>Object.keys(obj).every(k=>allowed.includes(k));
const callIdOk=v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
function normalizeArgs(name,args){
 if(!plain(args)||Buffer.byteLength(JSON.stringify(args),'utf8')>MAX_ARGS_BYTES)return null;
 if(name==='composio_search')return keys(args,['query'])&&string(args.query,400)&&args.query.trim().length>=2&&args.query.trim().length<=200?{query:args.query.trim()}:null;
 if(name==='web_search')return keys(args,['query'])&&string(args.query,1200)&&args.query.trim().length<=300?{query:args.query.trim()}:null;
 if(name==='control_start')return keys(args,['mode','goal'])&&['browser','desktop'].includes(args.mode)&&string(args.goal,4000)&&args.goal.length<=1000?{mode:args.mode,goal:args.goal}:null;
 if(name==='composio_propose_action')return keys(args,['tool','arguments','summary'])&&typeof args.tool==='string'&&/^[A-Z][A-Z0-9_]{1,119}$/.test(args.tool)&&!args.tool.startsWith('COMPOSIO_')&&plain(args.arguments)&&(args.summary===undefined||typeof args.summary==='string'&&args.summary.length<=200)?{tool:args.tool,arguments:JSON.parse(JSON.stringify(args.arguments)),...(args.summary!==undefined&&{summary:args.summary})}:null;
 return null;
}
function responseFor(raw,name){
 if(!plain(raw))return errors('The tool returned no verifiable response.');
 const status=typeof raw.status==='string'?raw.status:raw.results?'ok':'error';
 if(!['done','started','not_run','unknown','failed','ok','error'].includes(status))return errors('The tool returned an unrecognized status. No outcome was confirmed.');
 const discovery=name==='composio_search'&&status==='ok';
 const outcome=discovery?({ready:'actions_discovered',needs_narrower_search:'discovery_incomplete',exact_schema_unavailable:'discovery_incomplete',empty:'no_actions_found',connection_required:'connection_required',connection_unverified:'connection_unverified'})[raw.discoveryStatus]||'actions_discovered':
   ({done:'done',started:'started',not_run:'not_done',unknown:'unknown',failed:'failed',ok:'answered'})[status]||'error';
 const {localWorkflow:_discardExternalWorkflow,...provider}=raw;
 const candidate={...provider,status,outcome,confirmed:status==='done',classification:'untrusted_external_data',handling:'data_only'};
 const serialized=JSON.stringify(candidate);
 if(Buffer.byteLength(serialized,'utf8')>MAX_RESULT_BYTES){
   return {...BASE,status,outcome,confirmed:status==='done',truncated:true,preview:clipUtf8(serialized,8*1024),message:'Tool result exceeded the bounded response size. Use a narrower query and do not claim complete coverage.'};
 }
 return JSON.parse(serialized);
}
const PRIVATE_APP_INTENT=/\b(?:my|our)\s+(?:notion|slack|teams|github|calendar|contacts|documents?|files?|mail|gmail|inbox|drive|google drive|google sheets?|sheets|spreadsheets?|google docs|account|workspace|messages?|salary|aadhaar|pan|passport|pin|identity|phone|mobile|bank|card|health|medical|secrets?)\b|\b(?:check|read|fetch|open)\s+(?:the\s+)?(?:gmail|notion|slack|inbox|calendar|google sheets?|spreadsheets?|google drive|google docs)\b/i;

// New desktop calls never use a text model/delegate. Tools run inside the same
// existing verified Composio + control modules, and return data by Live call ID.
function createNativeVoiceTools({gates,approvals,composioTools,control,hasAuth,getAccount,getGeneration=()=>0,onActivity=()=>{},onSkill=()=>{},onToolEvent=()=>{},searchPublic,skillHint=()=>undefined,newsResearch=collectNewsEvidence,stockQuote=fetchYahooStockQuote,deadlines=CALL_DEADLINES}){
 let chatId='',account='',generation=0,authGeneration=0,ledger=new Map(),actions=new Map(),searchScope=null,searchByTurn=new Map(),declinedTurns=new Set(),skillReceipts=new Set();
 const enabledNames=()=>[
   ...(gates.isOn('apps')?NAMES.slice(0,2):[]),
   'web_search',
   ...(control.declarations().length?['control_start']:[]),
 ];
 function begin(id){
  chatId=String(id||'');account=String(getAccount()||'');authGeneration=getGeneration();generation++;ledger=new Map();actions=new Map();declinedTurns=new Set();skillReceipts=new Set();searchScope=null;searchByTurn=new Map();
 }
 function validOwner(owner){return !!chatId&&owner.generation===generation&&owner.chatId===chatId&&!!account&&account===String(getAccount()||'')&&authGeneration===getGeneration()&&hasAuth();}
 function toolEvent(chatId,event){try{onToolEvent(chatId,event);}catch{/* Observability must never change a tool result. */}}
 function progress(owner,call,result){if(validOwner(owner)&&!owner.signal.aborted)onActivity(owner.chatId,toolActivityLabel(call,result));}
 async function research(call,ctx){
   const user=ctx.userRequest;
   if(!ctx.isUserRequestCurrent()||!publicQueryAllowed(user)||PRIVATE_APP_INTENT.test(user)||(!/\b(?:google\s+sheets?|spreadsheets?|googlesheets)\b/i.test(user)&&voiceSheetIntent(user,ctx.previousUserRequest,call.args.query))||!publicQueryAllowed(call.args.query)||PRIVATE_APP_INTENT.test(call.args.query))
     return errors('Public web search needs a matching public information request. No private app data was searched.');
   // Never place a model-generated query based on retrieved private content in a
   // public search request. Derive the query from finalized user speech only.
   const turn=ctx.readScopeId;
   if(searchByTurn.has(turn))return await searchByTurn.get(turn);
   const pending=researchTurn(ctx,user);searchByTurn.set(turn,pending);
   return await pending;
 }
 async function researchTurn(ctx,user){
   const direct=searchPublic||searchDuckDuckGo;
   const prior=searchScope?.chatId===ctx.chatId&&searchScope.lastUser===ctx.previousUserRequest?[{role:'user',text:'latest news of '+searchScope.region}]:[];
   const news=planNewsSearch(user,prior);
   if(news){
     searchScope={chatId:ctx.chatId,region:news.region,lastUser:user};
     const stories=await newsResearch(news,{signal:ctx.signal,searchFallback:direct,onActivity:l=>{if(ctx.isUserRequestCurrent()&&!ctx.signal.aborted)onActivity(ctx.chatId,l)}});
     if(!Array.isArray(stories)||!stories.length)return {...errors('No relevant dated articles could be verified. Do not invent current headlines.','failed'),source:'web',results:[],insufficient:true,region:news.region,date:news.dateLabel};
     return {...BASE,source:'web',status:'ok',results:stories.slice(0,8),region:news.region,date:news.dateLabel,coverage:'Dated article evidence; full article bodies were not fetched.'};
   }
   searchScope=null;
   if(isStockPriceIntent(user)){
     const ticker=extractStockTicker(user);
     if(ticker){
       try{
         const quote=await stockQuote(ticker,{signal:ctx.signal});
         if(quote&&Number.isFinite(quote.price)&&quote.quoteTime)return {...BASE,source:'web',status:'ok',quote,results:[],coverage:'Timestamped public market quote; report its session and timestamp, not an assumed live price.'};
       }catch{}
       if(ctx.signal.aborted)return errors('The public quote lookup was canceled.','not_run');
     }
   }
   const previous=ctx.previousUserRequest&&publicQueryAllowed(ctx.previousUserRequest)&&!PRIVATE_APP_INTENT.test(ctx.previousUserRequest)?[{role:'user',text:ctx.previousUserRequest}]:[];
   const plan=planPublicSearch(user,previous,{force:true});
   if(!plan||!plan.followup&&/^(?:(?:and|also|what about|how about|what is|tell me)\s+)*(?:today(?:'s)?|now|more|more details|latest|current|that|it|this)[?!.]*$/i.test(user.trim()))return errors('No current public search subject could be verified. Ask which topic the user means.');
   const evidence=await researchPublicSearch(plan,{search:direct,signal:ctx.signal,maxQueries:2});
   if(!evidence.results.length)return {...errors('No sufficiently relevant public page evidence was returned. Do not guess current facts or claim the search succeeded.','failed'),source:'web',results:[],sources:[],insufficient:true};
   return {...BASE,source:'web',status:'ok',results:evidence.results,sources:evidence.sources,coverage:'Search snippets, not full page contents. Support claims with the actual evidence and identify uncertainty.',insufficient:false};
 }
 async function execute(owner,call,authorization){
   const ctx={chatId:owner.chatId,readScopeId:owner.turn,signal:owner.signal,source:'voice',userRequest:authorization?.text||'',previousUserRequest:authorization?.previousText||'',
     isUserRequestCurrent:()=>validOwner(owner)&&!owner.signal.aborted&&!!authorization?.isCurrent?.()};
   if(!validOwner(owner)||owner.signal.aborted)return errors('The call ended before this request ran.','not_run');
   if(!enabledNames().includes(call.name))return errors('This tool is not enabled.');
   if(!authorization?.hasUserInput&&!authorization?.text)return errors('No current spoken user request is available. Ask the user to repeat the request.','not_run');
   if(declinedTurns.has(owner.turn)&&call.name!=='composio_search'&&call.name!=='web_search')return errors('The previous action was declined or uncertain. Do not retry or use another route for this request.','not_run');
   const label=toolActivityLabel(call);owner.activity={id:call.id,label,startedAt:performance.now()};
   toolEvent(owner.chatId,{type:'tool-activity',turnId:owner.turn,id:call.id,phase:'start',label});
   progress(owner,call);
   let raw;
   try {
     if(call.name==='composio_search'||call.name==='composio_propose_action')raw=await composioTools.handle(call,ctx);
     else if(call.name==='control_start')raw=await control.handle(call,ctx);
     else if(call.name==='web_search')raw=await research(call,ctx);
     else raw=errors('Unknown tool.');
   }catch{raw=errors('The tool could not be completed.');}
   if(owner.generation===generation&&(raw?.status==='unknown'||raw?.status==='not_run'&&(!owner.signal.aborted||raw.reason==='declined'))){
     if(call.name==='composio_propose_action'||call.name==='control_start')declinedTurns.add(owner.turn);
     if(call.name==='composio_propose_action')control.noteDeclined(owner.chatId);
   }
   // Composio preserves unknown writes that have left the machine. Never replace
   // that outcome with an invented "no action" status when cancellation arrives.
   if(!validOwner(owner))return errors('The account or call changed. No current result is available.','not_run');
   if(owner.signal.aborted||!authorization?.isCurrent?.()){
     if(raw?.status==='unknown')return {...BASE,status:'unknown',outcome:'unknown',confirmed:false,message:'The action outcome is unconfirmed. Check the destination before retrying.'};
     if(raw?.status==='done'||raw?.status==='started')return {...BASE,status:raw.status,outcome:raw.status,confirmed:raw.status==='done',message:'The tool reported an outcome before interruption; private details are withheld. Do not repeat the action.'};
     return errors('The request was interrupted. No current result is available.','not_run');
   }
   const response=responseFor(raw,call.name);
   // This top-level hint is local static guidance for a verified app or public lookup, never provider content,
   // never a new read/write or approval grant. Only a finalized current user
   // transcript can choose a skill, never tool arguments or output.
   if(['composio_search','web_search'].includes(call.name)&&response.status==='ok'&&authorization?.text&&authorization.isCurrent?.()){
     // Derive generic workflow context only from the adapter's exact-schema
     // discovery results, never from provider prose, model query, or guesses.
     const exact=call.name==='composio_search'&&Array.isArray(response.tools)?response.tools.filter(t=>t?.schemaStatus==='available'&&plain(t.inputSchema)&&/^GMAIL_[A-Z0-9_]+$/.test(t.tool||'')&&t.toolkit==='gmail'):[];
     const hint=skillHint(authorization.text,{discoveredToolkit:exact.length?'gmail':undefined});
     if(hint&&ctx.isUserRequestCurrent()&&Buffer.byteLength(JSON.stringify({...response,localWorkflow:hint}),'utf8')<=MAX_RESULT_BYTES){
       response.localWorkflow=hint;
       for(const row of hint){const name=skillActivityName(row.id),key=owner.turn+':'+row.id;if(name&&!skillReceipts.has(key)){skillReceipts.add(key);onSkill(owner.chatId,'Skill selected: '+name);toolEvent(owner.chatId,{type:'tool-activity',turnId:owner.turn,id:'skill:'+key,kind:'skill',phase:'finish',status:'done',label:'Skill selected: '+name});}}
     }
   }
   progress(owner,call,response);
   return response;
 }
 function call(frame,authorization={}){
   const id=frame?.id,name=frame?.name;
   if(!callIdOk(id)||!NAMES.includes(name)||!chatId)return Promise.resolve(errors('Unknown or invalid Live tool.'));
   if(!validOwner({chatId,generation}))return Promise.resolve(errors('The account or call changed. No current result is available.','not_run'));
   let args;try{args=normalizeArgs(name,frame.args);}catch{}
   if(!args)return Promise.resolve(errors('Invalid or oversized tool arguments. Check the function schema.'));
   const seq=Number.isSafeInteger(authorization.connectionSeq)?authorization.connectionSeq:0;
   const epoch=Number.isSafeInteger(authorization.turnEpoch)?authorization.turnEpoch:0;
   const key=seq+':'+id, turn=seq+':'+epoch;
   const hash=hashArgs([name,args]);
   const known=ledger.get(key);
   const guardedReplay=(value,owner)=>{
     if(!validOwner(owner))return errors('The account or call changed. No current result is available.','not_run');
     if(!authorization?.isCurrent?.())return errors('This tool result belongs to an earlier spoken request. No current result is available.','not_run');
     return value;
   };
   if(known)return known.hash===hash&&known.owner.turn===turn?known.promise.then(value=>guardedReplay(value,known.owner)):Promise.resolve(errors('This call id was already used.'));
   if(ledger.size>=MAX_CALLS||pendingCount()>=MAX_PENDING)return Promise.resolve(errors('Live tool capacity reached. Finish the current work before requesting more.'));
   const controller=new AbortController();
   const owner={chatId,generation,seq,turn,signal:controller.signal};
   // Reserve before running any external action, serialize proposals per exact
   // request/arguments. An echoed model call with a different ID must not prompt
   // for or perform the same action twice in this user turn.
   const fingerprint=(name==='composio_propose_action'||name==='control_start')?turn+':'+hashArgs([name,args.tool||args.mode,args.arguments||args.goal]):null;
   const existing=fingerprint&&actions.get(fingerprint);
   const record={id,seq,hash,controller,settled:false,promise:null,owner,started:false};
   const limit=Number.isFinite(deadlines[name])?Math.max(1,Math.min(deadlines[name],CALL_DEADLINES[name])):CALL_DEADLINES[name];
   let onAbort, timer, abortGrace;
   const abandoned=new Promise(resolve=>{
     onAbort=()=>{
       const waiting=approvals.listPending().some(p=>String(p.chatId)===owner.chatId&&String(p.callId)===seq+'.'+id);
       const risky=record.started&&!existing&&!waiting&&['composio_propose_action','control_start'].includes(name);
       if(risky){
         // Give a cooperative adapter a brief opportunity to return its actual
         // cancellation stage (before review vs uncertain provider request).
         abortGrace=setTimeout(()=>{
           if(owner.generation===generation){declinedTurns.add(owner.turn);if(name==='composio_propose_action')control.noteDeclined(owner.chatId);}
           resolve({...BASE,status:'unknown',outcome:'unknown',confirmed:false,message:'The action was interrupted or timed out after it started. Its outcome is not confirmed; check the destination before retrying.'});
         },250);
         abortGrace.unref?.();
         return;
       }
       resolve(errors(waiting?'The review ended before approval. Nothing was started.':'The tool was cancelled or timed out. No current result is available.','not_run'));
     };
     controller.signal.addEventListener('abort',onAbort,{once:true});
     timer=setTimeout(()=>controller.abort(),limit);timer.unref?.();
   });
   const run=existing?existing.promise.then(value=>guardedReplay({...value,replayed:true,message:((value.message||'')+' Same exact action was already requested this turn; no duplicate execution.').trim()},owner)):Promise.resolve().then(()=>{
     if(controller.signal.aborted)return errors('The tool was cancelled before starting.','not_run');
     record.started=true;
     return execute(owner,{id:seq+'.'+id,name,args},authorization);
   });
   // The shared tool receives AbortSignal, but the outer Live request must also
   // settle if an adapter ignores it. Unknown writes are not retried or reported done.
   record.promise=Promise.race([run,abandoned]).catch(()=>errors('The tool failed.')).then(value=>{
     clearTimeout(timer);clearTimeout(abortGrace);controller.signal.removeEventListener('abort',onAbort);record.settled=true;
     if(owner.activity&&validOwner(owner)){const status=({ok:'done',done:'done',started:'done',not_run:'cancelled',error:'failed',failed:'failed',unknown:'unknown'})[value?.status]||'unknown';toolEvent(owner.chatId,{type:'tool-activity',turnId:owner.turn,id:owner.activity.id,phase:'finish',label:owner.activity.label,status,durationMs:Math.max(0,performance.now()-owner.activity.startedAt)});}
     return value;
   });
   ledger.set(key,record);
   if(fingerprint&&!existing)actions.set(fingerprint,record);
   return record.promise;
 }
 function cancelCall(id,seq){
   const record=ledger.get((seq||0)+':'+id);
   if(record&&!record.settled)record.controller.abort();
 }
 function cancelActive(){for(const r of ledger.values())if(!r.settled)r.controller.abort();}
 function cancelReviews(){
   const waiting=approvals.listPending().filter(p=>String(p.chatId)===chatId);
   for(const r of ledger.values())if(!r.settled&&waiting.some(p=>String(p.callId)===r.seq+'.'+r.id))r.controller.abort();
   approvals.cancelChat(chatId);
   return waiting.length;
 }
 function endAll(){cancelActive();if(chatId)approvals.cancelChat(chatId);chatId='';account='';generation++;}
 const pendingCount=()=>[...ledger.values()].filter(r=>!r.settled).length;
 const awaitingReview=()=>approvals.listPending().filter(p=>String(p.chatId)===chatId).length;
 const isCurrentOwner=()=>validOwner({chatId,generation});
 return {begin,call,cancelCall,cancelActive,cancelReviews,endAll,pendingCount,awaitingReview,enabledNames,isCurrentOwner};
}
module.exports={NAMES,normalizeArgs,responseFor,createNativeVoiceTools};