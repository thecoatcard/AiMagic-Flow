'use strict';
const { normalizeGatewayUrl } = require('./gateway-client');
const {decodeCatalog,decodeClarification,decodePreview,clarificationMessage,localClarification}=require('./flow-scheduled-contract');
const ROOT = '/v1/flow/tasks';
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const ERROR = (error, extra = {}) => ({ ok: false, error, ...extra });
const CLARIFY=(reason,fields=[],extra={})=>{const clarification=localClarification(reason,fields);return ERROR(clarificationMessage(clarification),{clarification,...extra});};
const REQUIRED = 'Sign in to use scheduled tasks.';
const STALE = 'Account or device changed. Please refresh.';
const UNAVAILABLE = 'Scheduled tasks are not available yet.';
const isId = v => typeof v === 'string' && ID.test(v);
const bounded = (v, max) => typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const requestId = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,100}$/.test(v) ? v : null;
function operation(name, params = {}) {
  const { id, runId, instruction, timezone, confirmed, clientRequestId, previewId, previewDigest } = params || {};
  const item = isId(id) ? '/' + id : null;
  const schedule = bounded(instruction, 500) && bounded(timezone, 100);
  const exactPreview=isId(previewId)&&typeof previewDigest==='string'&&/^[a-f0-9]{64}$/.test(previewDigest);
  switch(name) {
    case 'capabilities': return ['GET','/capabilities',undefined,true];
    case 'preview': return schedule ? ['POST', '/preview', { instruction, timezone }, true] : null;
    case 'create': return exactPreview && confirmed === true && requestId(clientRequestId) ? ['POST', '', {previewId,previewDigest,confirmed:true,clientRequestId}] : null;
    case 'list': return ['GET', '?includeDeleted=1', undefined, true];
    case 'runs': return item && ['GET', item+'/runs', undefined, true];
    case 'pause': case 'resume': return item && ['POST', item+'/'+name, {}];
    case 'deleteTask': return item && confirmed===true ? ['POST',item+'/delete',{confirmed:true}]:null;
    case 'runNow': return item && requestId(clientRequestId) && ['POST', item+'/run-now', {clientRequestId}];
    case 'markRead': return item && isId(runId) && ['POST', item+'/runs/'+runId+'/read', {}];
    default:return null;
  }
}
// An authenticated installation is captured before any network request. No route,
// account ID, installation ID, lease token or arbitrary body comes from renderer.
// Keep immediate admission unchanged. Spread periodic healthy calls only;
// transient failure may shorten the next delay before the last verified expiry.
function heartbeatDelay({heartbeatMs=30000,random=Math.random,unavailable=false,failed=false,expiresAt,now=Date.now(),requestTimeoutMs=12000}={}){
 if(unavailable)return Math.max(heartbeatMs,300000);
 if(failed){
  const remaining=Number.isFinite(expiresAt)?expiresAt-now:0;
  return remaining>0?Math.max(Math.min(heartbeatMs,1000),Math.min(heartbeatMs,remaining-requestTimeoutMs-2000)):heartbeatMs;
 }
 const spread=Math.min(5000,Math.round(heartbeatMs*.15));
 let value=Number(random());if(!Number.isFinite(value))value=.5;
 return Math.max(1,heartbeatMs+Math.round((Math.min(1,Math.max(0,value))*2-1)*spread));
}
function createScheduledTasks({ getSession, isCurrent, getOwnerLease=()=>null, isOwnerCurrent=()=>false, isDeviceEnabled, getWindow,
  confirmReminder, notify = () => {}, onUpdated = () => {}, fetchImpl=globalThis.fetch,
  delay = ms => new Promise(resolve => setTimeout(resolve,ms)), now=Date.now, heartbeatMs=30000, random=Math.random, requestTimeoutMs=12000, createTimeoutMs=25000 }) {
  let active = false, timer = null, epoch = 0, reviewBusy = false;
  let deviceAbort = new AbortController();
  let seen=new Set(), unavailableGeneration=null, watchingGeneration=null,watchingLease=null,lastVerifiedExpiry=null;
  const prepared=new Map();
  function session() {
    const s=getSession(),lease=getOwnerLease();
    return s && lease && isOwnerCurrent(lease) && s.accessToken && s.installationId===lease.installationId && s.account===lease.accountId && s.baseUrl && normalizeGatewayUrl(s.baseUrl)===normalizeGatewayUrl(lease.issuer) ? {...s,lease} : null;
  }
  function current(s) {
    const live=session();
    return !!live && s.lease===live.lease && isOwnerCurrent(s.lease) && isCurrent(s.generation) && live.account===s.account && live.installationId===s.installationId && live.baseUrl===s.baseUrl;
  }
  const enabled = (s, watchEpoch) => current(s) && isDeviceEnabled() && (watchEpoch===undefined || watchEpoch===epoch);
  async function call(s, op, guard=()=>current(s), cancelSignal) {
    // Bound the entire operation, including retries, 401 refresh and response JSON.
    // A single request must not keep the renderer loading indefinitely.
    const deadline = new AbortController();
    const signal = cancelSignal ? AbortSignal.any([cancelSignal,deadline.signal]) : deadline.signal;
    let timer;
    const timeout = new Promise(resolve=> {
      timer=setTimeout(()=>{
        resolve(ERROR('Scheduled tasks timed out. Refresh to check status before retrying.'));
        deadline.abort();
      },op[0]==='POST'&&op[1]===''?createTimeoutMs:requestTimeoutMs);
    });
    try {
      return await Promise.race([callWithinDeadline(s,op,()=>guard()&&!signal.aborted,signal),timeout]);
    } finally {clearTimeout(timer);deadline.abort();}
  }
  async function callWithinDeadline(s, op, guard, cancelSignal) {
    if (!guard()) return ERROR(STALE);
    const [method,route,body,retrySafe] = op;
    let token=s.accessToken;
    let refreshed=false;
    const endpoint=normalizeGatewayUrl(s.baseUrl)+ROOT+route;
    for(let attempt=0;attempt<3;attempt++) {
      if(!guard()) return ERROR(STALE);
      let response;
      try {
        const headers={Authorization:'Bearer '+token,Accept:'application/json'};
        if(body!==undefined) headers['Content-Type']='application/json';
        if(body?.clientRequestId) headers['Idempotency-Key']=body.clientRequestId;
        response=await fetchImpl(endpoint,{method,headers,body:body===undefined?undefined:JSON.stringify(body),
          signal:cancelSignal,redirect:'error'});
      } catch {
        if(!guard())return ERROR(STALE);
        if(retrySafe && attempt<2) {await delay(250*(attempt+1));continue;}
        return ERROR('Could not reach scheduled tasks. Refresh to check status before retrying.');
      }
      if(!guard()) return ERROR(STALE);
      if(retrySafe && response.status===401 && !refreshed && typeof s.refresh==='function') {
        refreshed=true;
        const next=await s.refresh(token).catch(()=>null);
        if(!guard())return ERROR(STALE);
        if(next){token=typeof next==='string'?next:next.accessToken; if(token){try{await response.body?.cancel?.();}catch{}continue;}}
      }
      if([502,503,504].includes(response.status) && retrySafe && attempt<2){try{await response.body?.cancel?.();}catch{}await delay(250*(attempt+1));continue;}
      if((response.status===404 && (route==='' || route==='?includeDeleted=1' || route==='/preview' || route==='/capabilities' || route==='/device/heartbeat')) || response.status===501) {
        return ERROR(UNAVAILABLE,{unavailable:true});
      }
      let data;
      try {data=await response.json();} catch {return ERROR('Scheduled tasks returned an invalid response.');}
      if(!guard())return ERROR(STALE);
      if(!response.ok || data?.ok!==true) {
        if(response.status===400 && data?.code==='INVALID_SCHEDULE') {const clarification=decodeClarification(data);return clarification?ERROR(clarificationMessage(clarification),{clarification}):CLARIFY('unavailable');}
        if(response.status===409 && data?.code==='PRIVATE_CONNECTION_REQUIRED') return CLARIFY('unavailable',[],{error:'Connect one verified personal Gmail account before scheduling this check.'});
        if(response.status===409 && data?.code==='TASK_PREVIEW_CHANGED') return CLARIFY('expired',['date','time'],{previewChanged:true});
        if(response.status===409 && data?.code==='TASK_DELETED')return ERROR('This schedule was deleted and cannot run or resume.');
        if(response.status===409 && data?.code==='DEVICE_OFFLINE') return ERROR('The scheduled device is offline. Reconnect and refresh.');
        // Backend messages may contain technical internals; expose only known status.
        return ERROR(response.status===409?'This task changed or is already being reviewed. Refresh and try again.':response.status===401||response.status===403?'Scheduled tasks are not authorized for this account.':'Scheduled task request could not be completed.');
      }
      return data;
    }
    return ERROR('Scheduled tasks are temporarily unavailable.');
  }
  function currentRevision(s,revision){return !!s&&Number.isSafeInteger(revision)&&s.lease.epoch===revision&&current(s);}
  function verifyPreview(lease,preview){
    const s=session(),entry=prepared.get(preview?.id);
    return !!s&&s.lease===lease&&current(s)&&!!entry&&entry.lease===lease&&
     !!decodePreview(entry.preview,{instruction:entry.preview.instruction,now:now()})&&JSON.stringify(entry.preview)===JSON.stringify(preview);
  }
  async function preparePreview(params,{signal,guard=()=>true}={}){
    const s=session();if(!currentRevision(s,params?.ownerRevision))return ERROR(STALE);
    const op=operation('preview',params);if(!op)return CLARIFY('conflict');
    const valid=()=>{try{return !signal?.aborted&&currentRevision(s,params.ownerRevision)&&guard()===true;}catch{return false;}};
    if(!valid())return ERROR(STALE);
    const cancelSignal=signal?AbortSignal.any([signal,s.lease.signal]):s.lease.signal;
    const result=await call(s,op,valid,cancelSignal);
    if(!valid())return ERROR(STALE);
    if(!result?.ok)return result;
    const checkedAt=now(),next=result.preview?.nextRunAt;
    if(typeof next==='string'&&Number.isFinite(Date.parse(next))&&new Date(next).toISOString()===next&&Date.parse(next)<=checkedAt)return CLARIFY('expired',['date','time'],{previewChanged:true});
    const p=decodePreview(result.preview,{instruction:params.instruction,now:checkedAt});
    if(Object.keys(result).length!==2||!p||!valid())return CLARIFY('unavailable');
    for(const [id,e] of prepared)if(e.lease!==s.lease||Date.parse(e.preview.expiresAt)<=now())prepared.delete(id);
    if(prepared.size>=32)prepared.delete(prepared.keys().next().value);
    prepared.set(p.id,{lease:s.lease,preview:p,requestId:null});return {ok:true,preview:structuredClone(p)};
  }
  async function api(name, params={}){
    if(name==='preview')return preparePreview(params);
    const s=session();if(!currentRevision(s,params.ownerRevision))return ERROR(STALE);
    if(name==='verifyPreview'){
      const entry=prepared.get(params.previewId);
      if(!isId(params.previewId)||typeof params.previewDigest!=='string'||!entry||entry.preview.digest!==params.previewDigest||
         !verifyPreview(s.lease,entry.preview))return CLARIFY('expired',['date','time'],{previewChanged:true});
      return {ok:true,preview:structuredClone(entry.preview)};
    }
    const op=operation(name,params);if(!op)return ERROR('Invalid scheduled task request.');
    if(name==='create'){
      const entry=prepared.get(params.previewId);
      if(!entry||entry.preview.digest!==params.previewDigest||!verifyPreview(s.lease,entry.preview)||entry.requestId&&entry.requestId!==params.clientRequestId)return CLARIFY('expired',['date','time'],{previewChanged:true});
      entry.requestId=params.clientRequestId;
    }
    const result=await call(s,op,()=>currentRevision(s,params.ownerRevision),s.lease.signal);
    if(!currentRevision(s,params.ownerRevision))return ERROR(STALE);
    if(name==='capabilities'&&result?.ok){const catalog=decodeCatalog(result);return catalog?{ok:true,catalog}:CLARIFY('unavailable');}
    return result;
  }
  function trusted(e) {
    const win=getWindow();
    return !!win && !win.isDestroyed() && e?.sender===win.webContents && e?.senderFrame===win.webContents.mainFrame;
  }
  function visible(e) {
    const win=getWindow();
    return trusted(e)&&win.isVisible()&&win.isFocused()&&!win.isMinimized();
  }
  async function reviewDevice(e, params) {
    if(!visible(e))return ERROR('Open AiMagic Flow to review this reminder.');
    const s=session(), id=params?.id, runId=params?.runId;
    if(!currentRevision(s,params?.ownerRevision)||!isDeviceEnabled())return ERROR('Sign in and enable computer access to review device tasks.');
    if(!isId(id)||!isId(runId)||reviewBusy)return ERROR('Select a valid waiting reminder.');
    reviewBusy=true;
    const startEpoch=epoch, cancelSignal=deviceAbort.signal;
    const valid=()=>enabled(s,startEpoch)&&trusted(e);
    try {
      const claim=await call(s,['POST','/device/claim',{taskId:id,runId}],valid,cancelSignal);
      if(!claim.ok)return claim;
      const c=claim.claim;
      if(!valid())return ERROR(STALE);
      if(!c || c.task?.id!==id || c.run?.id!==runId || c.run?.taskId!==id ||
        c.task?.scope?.kind!=='device' || c.task?.scope?.app!=='device' || !['review_reminder','review_handoff'].includes(c.task?.scope?.operation) ||
        !bounded(c.task?.instruction,500) || !bounded(c.leaseToken,512) ||
        !Number.isFinite(Date.parse(c.expiresAt)) || Date.parse(c.expiresAt)<=now())
        return ERROR('This reminder is no longer available for review.');
      const handoff=c.task.scope.operation==='review_handoff';
      const draft=handoff?c.task.scope.resource:c.task.instruction;
      if(!bounded(draft,500))return ERROR('This desktop instruction could not be safely prepared for review.');
      // A slow claim response must not leave a human modal open beyond the
      // server's reviewed lease. Abort the actual modal and keep finish fenced.
      const remaining=Date.parse(c.expiresAt)-now();
      if(remaining<=0)return ERROR('The review expired. Refresh to check the reminder status.');
      const reviewSignal=AbortSignal.any([cancelSignal,AbortSignal.timeout(Math.max(1,Math.min(remaining,120000)))]);
      let acknowledged=false, displayed=false;
      try {
        if(!visible(e))return ERROR('Open the app to review the reminder.');
        const answer=await confirmReminder(getWindow(),draft,{handoff,cancelSignal:reviewSignal}); acknowledged=answer===true; displayed=answer===true||answer===false;
      } catch {}
      if(!valid() || reviewSignal.aborted || Date.parse(c.expiresAt)<=now())return ERROR('The review expired. Refresh to check the reminder status.');
      const status=acknowledged?(handoff?'handed_off':'succeeded'):displayed?'cancelled':'unknown';
      const result=await call(s,['POST','/device/finish',{taskId:id,runId,leaseToken:c.leaseToken,status,
        summary:acknowledged?(handoff?'Desktop instruction reviewed and released as a manual draft. No desktop action was executed.':'Reminder displayed and acknowledged on this device. No additional action was executed.'):displayed?'Reminder review dismissed. No action was executed.':'Could not confirm reminder was displayed. No action was executed.'}],valid,cancelSignal);
      if(!result.ok)return result;
      if(valid())onUpdated();
      return acknowledged?{ok:true,manualReview:true,instruction:draft,status}:displayed?{ok:false,cancelled:true,error:'Reminder dismissed.'}:ERROR('Reminder display could not be confirmed.');
    } finally {reviewBusy=false;}
  }
  function register(ipcMain) {
    for(const name of ['capabilities','preview','verifyPreview','create','list','runs','pause','resume','deleteTask','runNow','markRead']) {
      ipcMain.handle('tasks:'+({runNow:'run-now',markRead:'mark-read',deleteTask:'delete',verifyPreview:'verify-preview'}[name]||name),(e,p)=>trusted(e)?api(name,p):ERROR('Not allowed.'));
    }
    ipcMain.handle('tasks:review-device',reviewDevice);
  }
  async function heartbeat(s, watchEpoch) {
    const valid=()=>enabled(s,watchEpoch);
    const beat=await call(s,['POST','/device/heartbeat',{}],valid,deviceAbort.signal);
    if(!valid())return;
    if(beat.unavailable){unavailableGeneration=s.generation;return {unavailable:true};}
    if(!beat.ok)return {failed:true};
    unavailableGeneration=null;const expiry=Date.parse(beat.expiresAt);if(Number.isFinite(expiry)&&expiry>now()&&expiry-now()<=120000)lastVerifiedExpiry=expiry;
    // Heartbeat carries only task/run identifiers, never private instructions.
    // No automatic lease claims or controls. Bound in-memory notification dedupe.
    if(!Array.isArray(beat.pending))return {failed:false};
    let changed=false;
    for(const item of beat.pending.slice(0,500)) {
      if(!valid())return;
      if(!item||!isId(item.taskId)||!isId(item.runId)||seen.has(item.runId))continue;
      if(seen.size>=1000)seen.delete(seen.values().next().value);
      seen.add(item.runId);changed=true;
    }
    if(changed&&valid()){notify();onUpdated();}
    return {failed:false};
  }
  function stop(){active=false;prepared.clear();epoch++;deviceAbort.abort();deviceAbort=new AbortController();if(timer)clearTimeout(timer);timer=null;seen.clear();watchingGeneration=null;watchingLease=null;lastVerifiedExpiry=null;}
  function sync() {
    const s=session();
    if(!s||!isDeviceEnabled()){if(active||reviewBusy)stop();return;}
    if(active&&watchingGeneration===s.generation&&watchingLease===s.lease)return;
    if(active)stop();
    active=true;watchingGeneration=s.generation;watchingLease=s.lease;
    const watchEpoch=epoch;
    const tick=async()=>{
      if(!active||!enabled(s,watchEpoch))return;
      // Existing task uses captured generation but current rotated token.
      const fresh=session();
      let result;try { result=await heartbeat(fresh,watchEpoch); } catch {result={failed:true};}
      if(active&&enabled(s,watchEpoch)) {
        timer=setTimeout(tick,heartbeatDelay({heartbeatMs,random,unavailable:unavailableGeneration===s.generation,failed:result?.failed===true,expiresAt:lastVerifiedExpiry,now:now(),requestTimeoutMs}));timer.unref?.();
      }
    };
    void tick();
  }
  return {api,preparePreview,verifyPreview,register,reviewDevice,sync,stop,heartbeat};
}
module.exports={createScheduledTasks,operation,heartbeatDelay};
