'use strict';

// Internal, deterministic read-only comparison. This permit is issued only by
// the current main-process request, never by a model/tool argument. It binds
// one exact action and its arguments to one ephemeral request scope.
const {randomUUID}=require('node:crypto');
const permits=new WeakMap();
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
function sameArgs(a,b){
  return plain(a)&&plain(b)&&Object.keys(a).length===Object.keys(b).length&&
    Object.keys(a).every(k=>Object.hasOwn(b,k)&&a[k]===b[k]);
}
function scopedComparisonRead(ctx,tool,args){
  const permit=plain(ctx?.comparisonReadPermit)?permits.get(ctx.comparisonReadPermit):null;
  if(!permit||permit.used||permit.tool!==tool||ctx.chatId!==permit.chatId||ctx.readScopeId!==permit.readScopeId||
    ctx.userRequest!==permit.prompt||ctx.signal?.aborted||!permit.current()||!sameArgs(args,permit.args))return null;
  return permit;
}

// Restrictive trailing clauses are constraints, not additional authority.
// Do not treat arbitrary negation or pasted instructions as a read grant.
function safeComparisonText(prompt){
  if(typeof prompt!=='string'||prompt.length>1000||/[\x60]|^\s*>/m.test(prompt))return false;
  const clean=prompt.trim().replace(/(?:[.;\s]+)(?:read[- ]only\s*;?\s*)?(?:do not|don't|never)\s+send\s+emails?\s+(?:or|and)\s+(?:change|edit|modify|update)\s+(?:the\s+)?spreadsheet[.!]?\s*$/i,'')
    .replace(/(?:[.;\s]+)(?:read[- ]only)[.!]?\s*$/i,'');
  return require('./flow-auto-approval').safeRequestText(clean)&&
    !/\b(?:send|reply|forward|delete|share|change|edit|modify|update|upload|write to|post|publish)\b/i.test(clean);
}
const STAGES=Object.freeze([
  {tool:'GMAIL_FETCH_EMAILS',app:'GMAIL',search:'Gmail fetch emails by search query',label:'Gmail email search'},
  {tool:'GOOGLESHEETS_SEARCH_SPREADSHEETS',app:'GOOGLESHEETS',search:'Google Sheets search spreadsheets by name',label:'Spreadsheet title search'},
  {tool:'GOOGLESHEETS_GET_SHEET_NAMES',app:'GOOGLESHEETS',search:'Google Sheets get sheet names spreadsheet tabs',label:'Spreadsheet tab verification'},
  {tool:'GOOGLESHEETS_VALUES_GET',app:'GOOGLESHEETS',search:'Google Sheets get spreadsheet range values',label:'Verified spreadsheet rows'},
]);
function failure(stage,status,message){return {status,message:stage.label+': '+message,evidence:[]};}
function actionFailure(stage,out,phase){
  const reason=out?.reason||out?.discoveryStatus||'unavailable';
  if(reason==='cancelled')return failure(stage,'cancelled','The request was cancelled or the account changed.');
  const messages={
    denied:'The requested read was declined. No further app reads were made.',
    declined:'The requested read was declined. No further app reads were made.',
    closed:'The requested read review was closed. No further app reads were made.',
    timeout:'The requested read review expired. No further app reads were made.',
    timed_out:'The requested read review expired. No further app reads were made.',
    app_disabled:'The connected app is disabled in Settings.',
    provider_blocked:'The connected app blocked the read before execution.',
    connection_required:'Connect the requested app in Settings first.',
    missing_connection:'Connect the requested app in Settings first.',
    connection_unverified:'The personal app connection could not be verified; no unverified read result was used.',
    session_unconfirmed:'Connected-app session setup could not be confirmed.',
    session_pending:'Connected-app session setup is pending.',
    access_denied:'The current account has no verified access.',
    schema_unverified:'The exact action schema or required bounded arguments could not be verified.',
    exact_schema_unavailable:'The connection was found but the required exact action/schema was unavailable.',
    arguments_invalid:'The exact bounded read arguments did not match the provider schema.',
    scope_mismatch:'The proposed read did not match the original bounded comparison scope.',
    comparison_evidence_invalid:'The provider result did not confirm a unique requested spreadsheet or valid bounded records.',
    ambiguous_spreadsheet:'Multiple spreadsheets share that exact name. Rename or specify a unique spreadsheet.',
    ambiguous_tracker_tab:'Multiple spreadsheet tabs could match this tracker. Specify the exact tab name.',
    provider_limit_exceeded:'The mail provider returned more messages than the bounded limit. No unverified records were used.',
    unrecognized_messages:'The returned message records lacked recognizable subject metadata. No results were used.',
    comparison_receipt_unverified:'The provider did not confirm the same scoped read connection. No unverified result was used.',
    uncertain:'The read was not confirmed; no unverified result was used.',
    quota:'The connected-app request limit was reached.',
    discovery_invalid:'Discovery returned inconsistent information. No app access was confirmed.',
  };
  const fallback=out?.status==='unknown'?'The read outcome could not be verified.':
    out?.status==='failed'?'The connected app reported a failed read.':
    phase==='discovery'?'The required exact read action could not be discovered.':'The requested read could not be completed.';
  return failure(stage,reason,messages[reason]||fallback);
}
async function runAppComparison({prompt,signal,chatId,isCurrent=()=>!signal?.aborted,handle}={}){
  const current=()=>!signal?.aborted&&isCurrent();
  const result=(status,message)=>({status,message,evidence:[]});
  if(!current())return result('cancelled','The request was cancelled or the account changed.');
  // Lazy import avoids a circular dependency with the shared tool runner.
  const {routeFiles,comparisonScope}=require('./chat-artifacts');
  const route=safeComparisonText(prompt)?routeFiles(prompt):null;
  if(!route||route.error||route.source!=='apps'||JSON.stringify(route.apps)!=='["GMAIL","GOOGLESHEETS"]'||
    !Number.isSafeInteger(route.limit)||route.limit<1||route.limit>10||typeof handle!=='function'||typeof chatId!=='string'||!chatId)
    return result('scope_mismatch','Specify the requested email topic, exact spreadsheet name, and a local downloadable file without external changes.');
  const scope=comparisonScope(prompt,route.limit);
  if(!scope.ready)return result('scope_mismatch','Specify the email topic and exact spreadsheet name for this comparison.');
  const readScopeId=randomUUID(),base={chatId,signal,userRequest:prompt,readScopeId,isUserRequestCurrent:current};
  let next=null;const markers=new Map();
  for(const [i,stage] of STAGES.entries()){
    if(!current())return result('cancelled','The request was cancelled or the account changed.');
    const found=await handle({id:randomUUID(),name:'composio_search',args:{query:stage.search}},base);
    if(!current())return result('cancelled','The request was cancelled or the account changed.');
    if(found?.status!=='ok'||!Array.isArray(found.tools)||!found.tools.some(item=>item?.tool===stage.tool))
      return actionFailure(stage,found,'discovery');
    const args=i===0||i===1?JSON.parse(scope.request(stage.app)):next;
    if(!plain(args)||!scope.allows({tool:stage.tool,arguments:args}))return failure(stage,'scope_mismatch','The proposed arguments did not match the original bounded comparison scope.');
    const token={};
    const permit={tool:stage.tool,args:{...args},current,prompt,chatId,readScopeId,used:false,receipt:null,
      verifyConnection(marker){return typeof marker==='string'&&/^[a-f0-9]{64}$/.test(marker)&&(!markers.has(stage.app)||markers.get(stage.app)===marker);},
      complete(data,marker){
        if(this.used||!current()||!this.verifyConnection(marker))return null;
        this.used=true;
        this.receipt=scope.record(stage.tool,data);
        if(this.receipt)markers.set(stage.app,marker);
        return this.receipt;
      }};
    permits.set(token,permit);
    let out;
    try{
      out=await handle({id:randomUUID(),name:'composio_propose_action',args:{tool:stage.tool,arguments:{...args},summary:stage.label}},
        {...base,readOnlyExport:stage.app,comparisonReadPermit:token});
    }finally{permits.delete(token);}
    if(!current())return result('cancelled','The request was cancelled or the account changed.');
    if(out?.status!=='done'){
      const detail=scope.getFailureInfo?.();
      if(detail&&(!out?.reason||out.reason==='comparison_evidence_invalid')){
        if(detail.reason==='ambiguous_spreadsheet')return failure(stage,'ambiguous_spreadsheet','Multiple spreadsheets share that exact name. Rename or specify a unique spreadsheet.');
        if(detail.reason==='ambiguous_tracker_tab'){
          const tabs=Array.isArray(detail.tabs)?detail.tabs:[];
          return {...failure(stage,'ambiguous_tracker_tab','Multiple spreadsheet tabs could match this tracker'+(tabs.length?': '+tabs.join(', '):'')+'. Specify the exact tab name.'),...(tabs.length&&{tabs})};
        }
        if(detail.reason==='provider_limit_exceeded')return failure(stage,'provider_limit_exceeded','The mail provider returned '+detail.returned+' messages, exceeding the bounded limit of '+detail.limit+'. No unverified records were used.');
      }
      return actionFailure(stage,out,'execute');
    }
    if(!permit.used||!plain(permit.receipt)||!sameArgs(out.result,permit.receipt))return failure(stage,'comparison_receipt_unverified','The exact bounded read receipt was not verified.');
    if(i===0&&permit.receipt.verifiedMessages===0){
      const {returnedMessages,unrecognizedMessages}=permit.receipt;
      if(returnedMessages===0)return failure(stage,'no_results','Gmail returned no candidates for the scoped search. No matching messages could be verified.');
      if(unrecognizedMessages===returnedMessages)return failure(stage,'unrecognized_messages','The returned message records lacked recognizable subject metadata. No results were used.');
      return failure(stage,'no_verified_messages','Gmail returned '+returnedMessages+' bounded candidates, but none could be verified as matching the requested topic and evidence requirements.');
    }
    next=permit.receipt;
  }
  const evidence=scope.evidence();
  if(!evidence.length){
    const coverage=scope.getCoverage?.();
    const detail=coverage?' Gmail returned '+coverage.returned+' bounded candidates; '+coverage.unmatched+' were unmatched and '+coverage.ambiguous+' were ambiguous after filtering. Unconfirmed message details were withheld.':'';
    return result('no_matches','No verified matching messages and rows were found in the uniquely named spreadsheet.'+detail);
  }
  return {status:'ok',evidence};
}
module.exports={runAppComparison,scopedComparisonRead,safeComparisonText};

