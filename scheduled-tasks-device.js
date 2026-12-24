'use strict';
const { normalizeGatewayUrl } = require('./gateway-client');
const ROOT = '/v1/flow/tasks';
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const ERROR = (error, extra = {}) => ({ ok: false, error, ...extra });
const REQUIRED = 'Sign in to use scheduled tasks.';
const STALE = 'Account or device changed. Please refresh.';
const UNAVAILABLE = 'Scheduled tasks are not available yet.';
const isId = v => typeof v === 'string' && ID.test(v);
const bounded = (v, max) => typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const requestId = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,100}$/.test(v) ? v : null;
function operation(name, params = {}) {
  const { id, runId, instruction, timezone, confirmed, clientRequestId, expectedNextRunAt } = params || {};
  const item = isId(id) ? '/' + id : null;
  const schedule = bounded(instruction, 500) && bounded(timezone, 100);
  const previewTime = expectedNextRunAt===undefined||(typeof expectedNextRunAt==='string'&&Number.isFinite(Date.parse(expectedNextRunAt))&&new Date(expectedNextRunAt).toISOString()===expectedNextRunAt);
  switch(name) {
    case 'preview': return schedule ? ['POST', '/preview', { instruction, timezone }, true] : null;
    case 'create': return schedule && previewTime && confirmed === true && requestId(clientRequestId) ? ['POST', '', { instruction, timezone, confirmed:true, clientRequestId, ...(expectedNextRunAt!==undefined&&{expectedNextRunAt}) }] : null;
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
function createScheduledTasks({ getSession, isCurrent, isDeviceEnabled, getWindow,
  confirmReminder, notify = () => {}, onUpdated = () => {}, fetchImpl=globalThis.fetch,
  delay = ms => new Promise(resolve => setTimeout(resolve,ms)), now=Date.now, heartbeatMs=30000, requestTimeoutMs=12000, createTimeoutMs=25000 }) {
  let active = false, timer = null, epoch = 0, reviewBusy = false;
  let deviceAbort = new AbortController();
  let seen=new Set(), unavailableGeneration=null, watchingGeneration=null;
  function session() {
    const s=getSession();
    return s && s.accessToken && s.installationId && s.account && s.baseUrl ? s : null;
  }
  function current(s) {
    const live=session();
    return !!live && isCurrent(s.generation) && live.account===s.account && live.installationId===s.installationId && live.baseUrl===s.baseUrl;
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
      if(response.status===401 && !refreshed && typeof s.refresh==='function') {
        refreshed=true;
        const next=await s.refresh(token).catch(()=>null);
        if(!guard())return ERROR(STALE);
        if(next){token=typeof next==='string'?next:next.accessToken; if(token){try{await response.body?.cancel?.();}catch{}continue;}}
      }
      if([502,503,504].includes(response.status) && retrySafe && attempt<2){try{await response.body?.cancel?.();}catch{}await delay(250*(attempt+1));continue;}
      if((response.status===404 && (route==='' || route==='?includeDeleted=1' || route==='/preview' || route==='/device/heartbeat')) || response.status===501) {
        return ERROR(UNAVAILABLE,{unavailable:true});
      }
      let data;
      try {data=await response.json();} catch {return ERROR('Scheduled tasks returned an invalid response.');}
      if(!guard())return ERROR(STALE);
      if(!response.ok || data?.ok!==true) {
        if(response.status===400 && data?.code==='INVALID_SCHEDULE' && bounded(data.error,300)) return ERROR(data.error);
        if(response.status===409 && data?.code==='PRIVATE_CONNECTION_REQUIRED') return ERROR('Connect one verified personal Gmail account before scheduling this check.');
        if(response.status===409 && data?.code==='TASK_PREVIEW_CHANGED') return ERROR('The next run time changed. Preview the schedule again before confirming.',{previewChanged:true});
        if(response.status===409 && data?.code==='TASK_DELETED')return ERROR('This schedule was deleted and cannot run or resume.');
        if(response.status===409 && data?.code==='DEVICE_OFFLINE') return ERROR('The scheduled device is offline. Reconnect and refresh.');
        // Backend messages may contain technical internals; expose only known status.
        return ERROR(response.status===409?'This task changed or is already being reviewed. Refresh and try again.':response.status===401||response.status===403?'Scheduled tasks are not authorized for this account.':'Scheduled task request could not be completed.');
      }
      return data;
    }
    return ERROR('Scheduled tasks are temporarily unavailable.');
  }
  async function api(name, params) {
    const s=session();
    if(!s)return ERROR(REQUIRED);
    const op=operation(name,params);
    if(!op)return ERROR('Invalid scheduled task request.');
    return call(s,op);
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
    if(!s || !isDeviceEnabled())return ERROR('Sign in and enable computer access to review device tasks.');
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
    for(const name of ['preview','create','list','runs','pause','resume','deleteTask','runNow','markRead']) {
      ipcMain.handle('tasks:'+({runNow:'run-now',markRead:'mark-read',deleteTask:'delete'}[name]||name),(e,p)=>trusted(e)?api(name,p):ERROR('Not allowed.'));
    }
    ipcMain.handle('tasks:review-device',reviewDevice);
  }
  async function heartbeat(s, watchEpoch) {
    const valid=()=>enabled(s,watchEpoch);
    const beat=await call(s,['POST','/device/heartbeat',{}],valid,deviceAbort.signal);
    if(!valid())return;
    if(beat.unavailable){unavailableGeneration=s.generation;return;}
    if(!beat.ok)return;
    unavailableGeneration=null;
    // Heartbeat carries only task/run identifiers, never private instructions.
    // No automatic lease claims or controls. Bound in-memory notification dedupe.
    if(!Array.isArray(beat.pending))return;
    let changed=false;
    for(const item of beat.pending.slice(0,500)) {
      if(!valid())return;
      if(!item||!isId(item.taskId)||!isId(item.runId)||seen.has(item.runId))continue;
      if(seen.size>=1000)seen.delete(seen.values().next().value);
      seen.add(item.runId);changed=true;
    }
    if(changed&&valid()){notify();onUpdated();}
  }
  function stop(){active=false;epoch++;deviceAbort.abort();deviceAbort=new AbortController();if(timer)clearTimeout(timer);timer=null;seen.clear();watchingGeneration=null;}
  function sync() {
    const s=session();
    if(!s||!isDeviceEnabled()){if(active||reviewBusy)stop();return;}
    if(active&&watchingGeneration===s.generation)return;
    if(active)stop();
    active=true;watchingGeneration=s.generation;
    const watchEpoch=epoch;
    const tick=async()=>{
      if(!active||!enabled(s,watchEpoch))return;
      // Existing task uses captured generation but current rotated token.
      const fresh=session();
      try { await heartbeat(fresh,watchEpoch); } catch {}
      if(active&&enabled(s,watchEpoch)) {
        timer=setTimeout(tick,unavailableGeneration===s.generation?Math.max(heartbeatMs,300000):heartbeatMs);timer.unref?.();
      }
    };
    void tick();
  }
  return {api,register,reviewDevice,sync,stop,heartbeat};
}
module.exports={createScheduledTasks,operation};
