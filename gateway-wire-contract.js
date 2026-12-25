'use strict';
// Portable local wire contract. Server remains authority for capability,
// admission, billing and receipt state. No owner IDs or payloads are logged.
const VERSION=1;
const LIVE_PATH='/v1/ai/live/connect',LIVE_PROTOCOL='aimagic-live.v1';
const ID=/^[A-Za-z0-9._:-]{1,128}$/,TOKEN=/^[A-Za-z0-9_-]{1,512}$/;
const validId=v=>typeof v==='string'&&ID.test(v);
const validToken=v=>typeof v==='string'&&TOKEN.test(v);
const validBearer=v=>typeof v==='string'&&v.length>0&&v.length<=16384&&!/\s|[\x00-\x1f\x7f]/.test(v);
const REASONS=new Set(['concurrent','quota','recovering']);
const KNOWN=new Set(('UNAUTHORIZED CAPABILITY_DENIED QUOTA_EXCEEDED RATE_LIMITED SERVICE_STARTING GATEWAY_UNAVAILABLE GATEWAY_START_TIMEOUT GATEWAY_ERROR INVALID_REQUEST INVALID_RESPONSE INVALID_PROVIDER_RESPONSE MODEL_UNSUPPORTED NOT_FOUND OUTCOME_UNKNOWN REQUEST_CANCELLED IDEMPOTENCY_CONFLICT RECOVERY_IDENTITY_REQUIRED RECOVERY_UNAVAILABLE RESULT_NOT_REPLAYABLE PROVIDER_FAILED PROVIDER_INTERRUPTED PROVIDER_REFUSAL PROVIDER_STREAM_ERROR PROVIDER_GOING_AWAY TIMEOUT TOKEN_EXPIRED SESSION_REVOKED SESSION_LIMIT IDLE_TIMEOUT INVALID_FRAME FRAME_TOO_LARGE UPSTREAM_FAILED SLOW_CONSUMER FORBIDDEN DRAINING TOOL_NOT_ALLOWED TOOL_BUSY TOOL_INVALID_ARGS TOOL_DISABLED_FOR_ATTACHMENTS TOO_MANY_TOOL_CALLS UNEXPECTED_TOOL_CALL STREAM_ERROR STREAM_LIMIT MISSING_THOUGHT_SIGNATURE OTP_INVALID IDENTITY_UNVERIFIED IDENTITY_REAUTH_REQUIRED').split(' '));
const fields=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const knownCode=(code,status)=>KNOWN.has(code)?code:status===401?'UNAUTHORIZED':status===403?'CAPABILITY_DENIED':status===429?'QUOTA_EXCEEDED':[502,503,504].includes(status)?'GATEWAY_UNAVAILABLE':'GATEWAY_ERROR';
function normalizeProblem(status,payload,headers){
 const p=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload:{};
 const code=knownCode(p.code,status),exact=typeof p.error==='string'&&p.error.length<=1024;
 const preAdmissionStarting=status===503&&p.code==='SERVICE_STARTING'&&exact&&fields(p,['code','error']);
 const preAdmissionConcurrent=status===429&&p.code==='QUOTA_EXCEEDED'&&p.quota_reason==='concurrent'&&exact&&fields(p,['code','error','quota_reason'])&&headers?.get?.('retry-after')==='1';
 // Gateway middleware emits token_expired before admission; the same generic
 // 401 'Installation session required' can occur AFTER Live reservation.
 const preAdmissionAuth=status===401&&p.code==='UNAUTHORIZED'&&p.error==='token_expired'&&fields(p,['code','error']);
 const quotaReason=status===429&&p.quota_reason==='concurrent'?'concurrent':null;
 const liveLimitReason=status===429&&p.code==='QUOTA_EXCEEDED'&&REASONS.has(p.limit_reason)?p.limit_reason:null;
 const requestId=validId(p.request_id)?p.request_id:validId(p.session_id)?p.session_id:null;
 const state=['ADMITTED','RESERVED','DISPATCHING','STARTED','SUCCEEDED','FAILED','CANCELLED','UNRESOLVED'].includes(p.state)?p.state:null;
 const message=code==='OTP_INVALID'?'Invalid code':status===401?'Sign in to AiMagic again.':status===403?'This capability is unavailable.':status===429?'AiMagic request limit reached.':code==='OUTCOME_UNKNOWN'?'The previous request outcome is unknown.':code==='SERVICE_STARTING'?'AiMagic is still starting. Try again shortly.':status>=500?'AiMagic is temporarily unavailable. Try again soon.':'Gateway request failed.';
 return Object.freeze({version:VERSION,code,status,message,requestId,state,quotaReason,liveLimitReason,preAdmissionStarting,preAdmissionConcurrent,preAdmissionAuth,outcomeUnknown:status===409&&(code==='OUTCOME_UNKNOWN'||state==='UNRESOLVED')});
}
function validTicket(value,installationId,now=Date.now()){
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&validId(value.session_id)&&validId(installationId)&&value.installation_id===installationId&&validToken(value.ticket)&&
   value.connect_path===LIVE_PATH&&value.subprotocol===LIVE_PROTOCOL&&typeof value.ticket_expires_at==='string'&&Number.isFinite(Date.parse(value.ticket_expires_at))&&Date.parse(value.ticket_expires_at)>now;
}
function validReady(frame,sessionId,now=Date.now()){
 const future=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&Date.parse(v)>now;
 return !!frame&&typeof frame==='object'&&!Array.isArray(frame)&&frame.type==='ready'&&validId(sessionId)&&frame.session_id===sessionId&&future(frame.expires_at)&&future(frame.auth_expires_at);
}
function current(isCurrent,signal){
 return !signal?.aborted&&(typeof isCurrent!=='function'||isCurrent()===true);
}
async function authorizedFetch(fetchFn,url,init,isCurrent){
 if(!current(isCurrent,init?.signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError',code:'REQUEST_CANCELLED'});
 const response=await fetchFn(url,{...init,redirect:'error'});
 if(!current(isCurrent,init?.signal)){try{await response.body?.cancel?.();}catch{}throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError',code:'REQUEST_CANCELLED'});}
 return response;
}
async function boundedJson(response,max=32768){
 if(!response||!Number.isSafeInteger(max)||max<1||max>262144)return null;
 const declared=response.headers?.get?.('content-length');
 if(declared&&/^\d+$/.test(declared)&&Number(declared)>max){try{void response.body?.cancel?.().catch(()=>{});}catch{}return null;}
 try{
  if(!response.body?.getReader){
   // Test or legacy Response-like object; real fetch responses expose a stream.
   const raw=typeof response.text==='function'?await response.text():JSON.stringify(await response.json());
   return typeof raw==='string'&&Buffer.byteLength(raw,'utf8')<=max?JSON.parse(raw):null;
  }
  const reader=response.body.getReader(),chunks=[];let size=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){try{void reader.cancel().catch(()=>{});}catch{}return null;}chunks.push(Buffer.from(value));}}
  finally{reader.releaseLock();}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }catch{return null;}
}
function normalizeCapabilitySnapshot(raw,product){
 if(!raw||raw.product!==product||typeof raw.policy_version!=='string'||!/^\d{4}-\d{2}-\d{2}\.\d+$/.test(raw.policy_version)||!Array.isArray(raw.operations)||raw.operations.length>64)return null;
 const seen=new Set(),names=v=>Array.isArray(v)&&v.length<=64&&v.every(x=>typeof x==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(x))&&new Set(v).size===v.length;
 const operations=[];
 for(const op of raw.operations){
  if(!op||!names([op.operation])||seen.has(op.operation)||!['generate','stream','live','embed','speak','text'].includes(op.kind)||typeof op.enabled!=='boolean'||!names(op.models)||!names(op.tools)||op.exclusive_tools!==undefined&&(!names(op.exclusive_tools)||op.exclusive_tools.some(t=>!op.tools.includes(t)))||!op.limits||typeof op.limits!=='object'||Array.isArray(op.limits))return null;
  const limits={};for(const [k,v] of Object.entries(op.limits)){if(!/^(max_[a-z_]+|dimensions)$/.test(k)||!(k==='max_output_tokens'&&v===null)&&(!Number.isSafeInteger(v)||v<0))return null;limits[k]=v;}
  seen.add(op.operation);operations.push(Object.freeze({operation:op.operation,kind:op.kind,enabled:op.enabled,models:Object.freeze([...op.models]),tools:Object.freeze([...op.tools]),...(op.exclusive_tools&&{exclusiveTools:Object.freeze([...op.exclusive_tools])}),limits:Object.freeze(limits)}));
 }
 return Object.freeze({version:VERSION,policyVersion:raw.policy_version,product,operations:Object.freeze(operations)});
}
module.exports={VERSION,LIVE_PATH,LIVE_PROTOCOL,normalizeProblem,validId,validBearer,validTicket,validReady,current,authorizedFetch,boundedJson,normalizeCapabilitySnapshot};
