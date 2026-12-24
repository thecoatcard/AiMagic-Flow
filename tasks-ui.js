
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const page = $('page-tasks');
  if (!page) return;
  const bridge = () => window.api?.tasks;
  const input = $('tasks-instruction');
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const zone = localZone === 'Asia/Calcutta' ? 'Asia/Kolkata' : localZone;
  const EXAMPLE = 'Check my job application emails every day at 8 PM';
  $('tasks-zone').textContent = zone + ' (local time)';
  const state = { epoch:0, authenticated:false, identity:null, listPhase:'idle', listError:'', listManual:false, seq:0, runSeq:0, list:[], deleted:[], archiveOpen:false, supportsDelete:false, selected:null, runs:[], busy:new Set(), preview:null, previewSeq:0, createRequest:null, runRequests:new Map(), draft:null };
  const visible = () => !page.hidden && $('settings-main').contains(page);
  const active = e => e === state.epoch && state.authenticated;
  const node = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = String(text);
    return e;
  };
  const button = (label, fn, disabled = false) => {
    const b = node('button','btn',label); b.type='button'; b.disabled=disabled; b.addEventListener('click',fn); return b;
  };
  const message = (text='', error=false) => {
    $('tasks-status').textContent = text;
    $('tasks-status').dataset.error = String(error);
  };
  const requestId = () => crypto.randomUUID();
  const errorText = (r, fallback) => {
    const value = typeof r?.error === 'string' ? r.error : r?.error?.message;
    return typeof value === 'string' && value.trim() ? value.slice(0,280) : fallback;
  };
  async function call(method, arg) {
    if (!state.authenticated) return {ok:false,error:'Sign in to use scheduled tasks.'};
    if (typeof bridge()?.[method] !== 'function') return {ok:false,error:'Scheduled tasks are not available in this version.'};
    // A renderer safety net if main or the connection never settles.
    // Device review intentionally waits for a human.
    let timer;
    try {
      const pending = bridge()[method](arg);
      if (method === 'reviewDevice') return await pending;
      return await Promise.race([pending,new Promise(resolve=> {
        timer=setTimeout(()=>resolve({ok:false,error:'Scheduled tasks did not respond. Refresh to check status before trying again.'}),method==='create'?35000:20000);
      })]);
    } catch { return {ok:false,error:'Could not reach scheduled tasks. Check your connection and try again.'}; }
    finally { clearTimeout(timer); }
  }
  const when = (date, timezone=zone) => {
    if (!date || !Number.isFinite(Date.parse(date))) return 'Not scheduled';
    try { return new Intl.DateTimeFormat(undefined,{dateStyle:'medium', timeStyle:'short', timeZone:timezone}).format(new Date(date))+' · '+timezone; }
    catch { return new Date(date).toLocaleString()+' · local time'; }
  };
  const schedule = (s) => {
    if (!s) return 'Unavailable';
    const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    if (s.kind==='daily') return 'Every day at '+s.time;
    if (s.kind==='weekly') return 'Every '+(weekdays[s.dayOfWeek]||'week')+' at '+s.time;
    if (s.kind==='once') return 'Once on '+s.localDate+' at '+s.time;
    return 'Unsupported schedule';
  };
  const scope = s => s?.kind==='device' ? (s.operation==='review_handoff'?'Device handoff · review required':'Device reminder · review required') :
    s?.kind==='cloud_read' ? ({gmail:'Gmail',calendar:'Calendar',drive:'Drive',web:'Public news'}[s.app]||'Connected app')+' · read only' : 'Unavailable';
  const details = entries => {
    const dl=node('dl','tasks-dl');
    for (const [k,v] of entries) { dl.append(node('dt','',k),node('dd','',v||'Not available')); }
    return dl;
  };
  const states = {active:'Active',paused:'Paused',completed:'Completed',deleted:'Deleted',pending:'Pending',queued:'Queued',running:'Running',waiting_device:'Waiting for device',succeeded:'Succeeded',failed:'Failed',cancelled:'Cancelled',unknown:'Outcome unknown',handed_off:'Handed off · not executed'};
  const badge = (status) => {const b=node('span','tasks-badge',states[status]||'Unknown');b.dataset.state=status;return b;};

  function syncControls() {
    const available = state.authenticated && typeof bridge()?.preview==='function';
    input.disabled=!available||state.busy.has('create');
    $('tasks-example').disabled=input.disabled;
    $('tasks-preview-button').disabled=!available||!input.value.trim()||state.busy.has('preview')||state.busy.has('create');
    $('tasks-confirm').disabled=!available||!state.preview||state.preview.instruction!==input.value.trim()||state.busy.has('create');
    $('tasks-cancel').disabled=state.busy.has('create');
    $('tasks-refresh').disabled=!state.authenticated||state.listManual;
    $('tasks-refresh').textContent=state.listManual?'Refreshing…':'Refresh';
  }
  function closePreview() {
    state.preview=null; state.previewSeq++; state.createRequest=null; state.busy.delete('preview');
    $('tasks-preview').hidden=true; $('tasks-preview-detail').replaceChildren();
    syncControls();
  }
  function paintBadge() {
    const unread=state.list.reduce((n,t)=>n+Math.max(0,Number(t.unreadCount)||0),0);
    $('tasks-nav-unread').hidden=!unread;
    $('tasks-nav').setAttribute('aria-label',unread?'Tasks, '+unread+' unread results':'Tasks');
    $('tasks-nav').title=unread?unread+' unread task results':'Scheduled tasks';
  }
  function renderList() {
    const list=$('tasks-list'); list.replaceChildren();
    $('tasks-count').textContent=state.list.length?state.list.length+' scheduled':'';
    if (!state.list.length) {
      const text=state.listPhase==='loading'||state.listPhase==='idle'?'Loading scheduled tasks…':
        state.listPhase==='error'?state.listError+' Refresh to try again.':
        'No scheduled tasks yet. Create your first check above.';
      list.append(node('div','tasks-empty',text));
    }
    const renderCard=(task,target)=>{
      if (!task?.id) return;
      const card=node('article','tasks-card');
      const header=node('div','tasks-card-heading');
      header.append(node('h3','',task.title||'Scheduled task'),badge(task.status));
      card.append(header,details([
        ['Schedule',schedule(task.schedule)],['Next run',task.status==='paused'?'Paused':task.status==='deleted'?'Not scheduled':when(task.nextRunAt,task.timezone)],['Access',scope(task.scope)],...(task.deviceBound?[['Device','Creating Flow installation']]:[])
      ]));
      if (task.unreadCount>0) card.append(node('p','tasks-unread-label',task.unreadCount+' unread result'+(task.unreadCount===1?'':'s')));
      const actions=node('div','tasks-actions');
      const mutating=state.busy.has('task:'+task.id);
      if (task.status==='active'||task.status==='paused') actions.append(button(task.status==='active'?'Pause':'Resume',()=>mutate(task,task.status==='active'?'pause':'resume'),mutating));
      if (task.status==='active') actions.append(button('Run now',()=>mutate(task,'runNow'),mutating));
      actions.append(button('View history',()=>openHistory(task),false));
      if(state.supportsDelete&&task.status!=='deleted'){
        const remove=button('Delete',()=>deleteTask(task),mutating);remove.classList.add('tasks-delete');actions.append(remove);
      }
      card.append(actions);target.append(card);
    };
    for(const task of state.list)renderCard(task,list);
    if(state.deleted.length){
      const archive=node('details','tasks-deleted');archive.open=state.archiveOpen;
      const summary=node('summary','tasks-deleted-summary',`Deleted schedules (${state.deleted.length})`);
      const items=node('div','tasks-deleted-list');archive.append(summary,items);
      for(const task of state.deleted)renderCard(task,items);
      archive.addEventListener('toggle',()=>{if(archive.isConnected)state.archiveOpen=archive.open;});list.append(archive);
    }
  }
  async function loadList({quiet=false,force=false,manual=false}={}) {
    if (!state.authenticated||state.busy.has('list')&&!force) return;
    const e=state.epoch, seq=++state.seq, previousPhase=state.listPhase;
    state.busy.add('list');state.listManual=manual;state.listPhase='loading';state.listError='';syncControls();
    if (visible()&&!state.list.length) renderList();
    const result=await call('list');
    if (!active(e)||seq!==state.seq) return;
    state.busy.delete('list');state.listManual=false;syncControls();
    if (!result?.ok||!Array.isArray(result.items)) {
      state.listPhase='error';state.listError=errorText(result,'Could not load scheduled tasks.');
      if (!quiet||visible()) message(state.listError,true);
      if (visible()) renderList();
      return;
    }
    const deleted=Array.isArray(result.deletedItems)?result.deletedItems:[];
    const supported=Array.isArray(result.deletedItems);
    const changed=JSON.stringify(state.list)!==JSON.stringify(result.items)||JSON.stringify(state.deleted)!==JSON.stringify(deleted)||state.supportsDelete!==supported;
    state.list=result.items;state.deleted=deleted;state.supportsDelete=supported;state.listPhase='loaded';paintBadge();
    // Loading -> empty is still a real visual state change, even if [] equals [].
    if (visible()&&(changed||!quiet||previousPhase!=='loaded'||!state.list.length)) renderList();
    if (!quiet || previousPhase==='error') message();
  }
  function renderHistory() {
    $('tasks-history').hidden=!state.selected;
    if (!state.selected) return;
    $('tasks-history-name').textContent=state.selected.title||'Scheduled task';
    const target=$('tasks-runs'); target.replaceChildren();
    if (!state.runs.length) {
      target.append(node('div','tasks-empty',state.busy.has('history')?'Loading run history…':'No runs yet.'));
      return;
    }
    for (const run of state.runs) {
      if (!run?.id) continue;
      const card=node('article','tasks-run');
      const header=node('div','tasks-card-heading');
      header.append(node('h3','',when(run.scheduledAt,state.selected.timezone)),badge(run.status));card.append(header);
      if(run.unread) card.append(node('span','tasks-unread-label','Unread result'));
      if(run.summary) card.append(node('p','',run.summary));
      if(run.error) card.append(node('p','tasks-note',typeof run.error==='string'?run.error:'Run failed. Review the task.'));
      if(run.finishedAt) card.append(node('p','tasks-note','Finished '+when(run.finishedAt,state.selected.timezone)));
      const actions=node('div','tasks-actions');
      const key='run:'+run.id;
      if(run.unread) actions.append(button('Mark read',()=>markRead(run),state.busy.has(key)));
      if(run.status==='waiting_device'&&typeof bridge()?.reviewDevice==='function') actions.append(button('Review on this device',()=>reviewDevice(run),state.busy.has(key)));
      if(actions.childNodes.length)card.append(actions);
      if(state.draft?.runId===run.id) {
        const draftInstruction=state.draft.instruction;
        card.append(node('p','tasks-note','Your reminder is ready for manual review. No action has been submitted.'));
        card.append(node('p','',draftInstruction));
        const copy=button('Copy reminder',()=>{
          Promise.resolve(window.api?.copyText?.(draftInstruction))
            .then(ok=>message(ok===false?'Could not copy reminder.':'Reminder copied.',ok===false))
            .catch(()=>message('Could not copy reminder.',true));
        });
        const open=button('Open draft in chat',()=>{
          const chat=$('aiMagic-chat-input');
          if (!chat) {message('Chat input is unavailable. Copy this reminder instead.',true);return;}
          if (chat.value.trim()) {message('You already have a chat draft. Copy this reminder instead.',true);return;}
          window.navigateFlowPage?.('chat',true);chat.value=draftInstruction;chat.dispatchEvent(new Event('input'));chat.focus();
        });
        const d=node('div','tasks-actions');d.append(copy,open);card.append(d);
      }
      target.append(card);
    }
  }
  async function openHistory(task, {scroll=true}={}) {
    const e=state.epoch, seq=++state.runSeq;
    if (state.selected?.id!==task.id) {state.runs=[];state.draft=null;}
    state.selected=task;state.busy.add('history');renderHistory();
    if (scroll) { $('tasks-history').scrollIntoView({block:'nearest'}); }
    const r=await call('runs',{id:task.id});
    if(!active(e)||seq!==state.runSeq||state.selected?.id!==task.id)return;
    state.busy.delete('history');
    if (!r?.ok||!Array.isArray(r.items)) { message(errorText(r,'Could not load run history.'),true);$('tasks-runs').replaceChildren(node('p','tasks-empty','Run history could not be loaded. Open history again to retry.'));return; }
    state.runs=r.items;renderHistory();
  }
  async function deleteTask(task){
    const e=state.epoch,key='task:'+task.id;
    if(!state.supportsDelete||state.busy.has(key)||!state.list.some(t=>t.id===task.id))return;
    state.busy.add(key);renderList();
    let confirmed=false;
    try{confirmed=await window.confirmFlowAction('Delete this schedule?','Future runs stop. An already-started run may finish. Run history stays available.','Delete');}catch{}
    if(!active(e))return;
    if(!confirmed||!state.list.some(t=>t.id===task.id)){state.busy.delete(key);renderList();return;}
    message('Deleting schedule.');
    const r=await call('deleteTask',{id:task.id,confirmed:true});
    if(!active(e))return;
    state.busy.delete(key);
    if(!r?.ok||r.item?.status!=='deleted'||r.item?.id!==task.id){message(errorText(r,'Could not confirm schedule deletion. Refresh before retrying.'),true);renderList();return;}
    state.runRequests.delete(task.id);state.list=state.list.filter(t=>t.id!==task.id);state.deleted=[r.item,...state.deleted.filter(t=>t.id!==task.id)];
    if(state.selected?.id===task.id){state.selected=r.item;void openHistory(r.item,{scroll:false});}
    paintBadge();renderList();message('Schedule deleted. Run history is under Deleted schedules.');
    await loadList({quiet:true,force:true});
  }
  async function mutate(task,method) {
    const e=state.epoch,key='task:'+task.id;if(state.busy.has(key))return;
    state.busy.add(key);renderList();message(method==='runNow'?'Requesting a run…':'Updating task…');
    const arg={id:task.id};
    if(method==='runNow') { if(!state.runRequests.has(task.id))state.runRequests.set(task.id,requestId());arg.clientRequestId=state.runRequests.get(task.id); }
    const r=await call(method,arg);
    if(!active(e))return;
    state.busy.delete(key);
    if(!r?.ok) {message(errorText(r,'Could not update the task. Try again.'),true);renderList();return;}
    state.runRequests.delete(task.id);
    if(r.item)state.list=state.list.map(t=>t.id===task.id?r.item:t);
    renderList();message(method==='runNow'?'Run requested. Check run history for its outcome.':method==='pause'?'Task paused.':'Task resumed.');
    await loadList({quiet:true,force:true});
    if(state.selected?.id===task.id)void openHistory(state.list.find(t=>t.id===task.id)||task,{scroll:false});
  }
  async function markRead(run) {
    const e=state.epoch,id=state.selected?.id,key='run:'+run.id;if(!id||state.busy.has(key))return;
    state.busy.add(key);renderHistory();
    const r=await call('markRead',{id,runId:run.id});
    if(!active(e))return;
    state.busy.delete(key);
    if(!r?.ok){message(errorText(r,'Could not mark result read.'),true);renderHistory();return;}
    if(state.selected?.id===id){state.runs=state.runs.map(x=>x.id===run.id?{...x,unread:false}:x);renderHistory();}
    state.list=state.list.map(t=>t.id===id?{...t,unreadCount:Math.max(0,(Number(t.unreadCount)||0)-1)}:t);paintBadge();renderList();void loadList({quiet:true,force:true});
  }
  async function reviewDevice(run) {
    const e=state.epoch,id=state.selected?.id,key='run:'+run.id;if(!id||state.busy.has(key))return;
    state.busy.add(key);renderHistory();const r=await call('reviewDevice',{id,runId:run.id});
    if(!active(e))return;state.busy.delete(key);
    if(!r?.ok){message(errorText(r,'This device cannot review the reminder right now.'),true);renderHistory();return;}
    if(state.selected?.id===id && r.manualReview===true && r.status==='handed_off' && typeof r.instruction==='string') {
      state.draft={runId:run.id,instruction:r.instruction};renderHistory();
    }
    if(state.selected?.id===id)void openHistory(state.selected,{scroll:false});
  }
  function showPreview(data, instruction) {
    state.preview={instruction,data};
    $('tasks-preview-detail').replaceChildren(details([
      ['Task',data.title||'Scheduled task'],['Instruction',data.instruction||instruction],['Schedule',schedule(data.schedule)],['Next run',when(data.nextRunAt,data.timezone)],['Access',scope(data.scope)],['Operation',data.scope?.operation],['Resource',data.scope?.resource||'As described above']
    ]));
    if(Array.isArray(data.warnings)&&data.warnings.length) {
      const ul=node('ul','tasks-warning');for(const warning of data.warnings)ul.append(node('li','',warning));$('tasks-preview-detail').append(ul);
    }
    $('tasks-preview').hidden=false;syncControls();$('tasks-preview-title').tabIndex=-1;$('tasks-preview-title').focus({preventScroll:true});$('tasks-preview').scrollIntoView({block:'nearest'});
  }
  async function preview() {
    const instruction=input.value.trim(); if(!instruction||state.busy.has('preview')||state.busy.has('create'))return;
    closePreview();const seq=++state.previewSeq,e=state.epoch;state.busy.add('preview');syncControls();message('Preparing schedule preview…');
    const r=await call('preview',{instruction,timezone:zone});
    if(!active(e)||seq!==state.previewSeq||instruction!==input.value.trim())return;
    state.busy.delete('preview');syncControls();
    if(!r?.ok||!r.preview){message(errorText(r,'Could not preview this schedule. Specify the time, frequency and permitted check.'),true);return;}
    if(!r.preview.schedule||!r.preview.scope||!r.preview.nextRunAt) {message('This schedule cannot be confirmed. Please revise your instruction.',true);return;}
    message();showPreview(r.preview,instruction);
  }
  async function confirmCreate() {
    const preview=state.preview;
    if(!preview||preview.instruction!==input.value.trim()||state.busy.has('create'))return;
    const e=state.epoch;
    state.createRequest ||= requestId();state.busy.add('create');syncControls();message('Creating the confirmed task…');
    const r=await call('create',{instruction:preview.instruction,timezone:zone,confirmed:true,clientRequestId:state.createRequest,expectedNextRunAt:preview.data.nextRunAt});
    if(!active(e))return;
    state.busy.delete('create');
    if(!r?.ok){if(r?.previewChanged)closePreview();message(errorText(r,'Task creation could not be confirmed. Retry to check the same request.'),true);syncControls();return;}
    if(r.item){state.list=[r.item,...state.list.filter(t=>t.id!==r.item.id)];paintBadge();renderList();}
    closePreview();input.value='';syncControls();message('Task created. You can manage it or view its history at any time.');await loadList({quiet:true,force:true});
  }
  function reset(session) {
    const authenticated=session?.authenticated===true;
    const identity=authenticated?JSON.stringify([session.user?.id||session.user?._id||session.email||'',session.installationId||'',session.baseUrl||'']):null;
    // A background token refresh reports the same identity. Keep the user's draft.
    if(authenticated && state.authenticated && state.identity===identity)return;
    state.epoch++;state.authenticated=authenticated;state.identity=identity;state.seq++;state.runSeq++;state.previewSeq++;
    state.listPhase='idle';state.listError='';state.listManual=false;
    state.list=[];state.deleted=[];state.archiveOpen=false;state.supportsDelete=false;state.runs=[];state.selected=null;state.draft=null;state.busy.clear();state.runRequests.clear();
    input.value='';closePreview();$('tasks-runs').replaceChildren();$('tasks-history-name').textContent='';$('tasks-history').hidden=true;paintBadge();renderList();syncControls();
    if(!state.authenticated) {message('Sign in to use scheduled tasks.');$('tasks-list').replaceChildren(node('div','tasks-empty','Sign in to see your tasks.'));}
    else if(!bridge()) {message('Scheduled tasks are not available in this version.',true);$('tasks-list').replaceChildren(node('div','tasks-empty','Tasks are currently unavailable.'));}
    else {message();void loadList({quiet:!visible()});}
  }
  input.addEventListener('input',()=>{closePreview();message();syncControls();});
  $('tasks-form').addEventListener('submit',e=>{e.preventDefault();void preview();});
  $('tasks-confirm').addEventListener('click',()=>void confirmCreate());
  $('tasks-cancel').addEventListener('click',()=>{closePreview();message('Schedule not created.');input.focus();});
  $('tasks-example').addEventListener('click',()=>{input.value=EXAMPLE;input.dispatchEvent(new Event('input'));input.focus();});
  $('tasks-refresh').addEventListener('click',()=>{void loadList({force:true,manual:true});if(state.selected)void openHistory(state.selected,{scroll:false});});
  $('tasks-history-close').addEventListener('click',()=>{state.runSeq++;state.busy.delete('history');state.selected=null;state.runs=[];state.draft=null;$('tasks-history').hidden=true;$('tasks-runs').replaceChildren();$('tasks-history-name').textContent='';});
  document.addEventListener('flow-page-change',e=>{if(e.detail?.page==='tasks'){syncControls();renderList();void loadList();}});
  window.addEventListener('focus',()=>{if(state.authenticated)void loadList({quiet:true});});
  setInterval(()=>{if(state.authenticated&&!document.hidden){void loadList({quiet:true});if(visible()&&state.selected&&!state.busy.has('history'))void openHistory(state.selected,{scroll:false});}},60000);
  const startEpoch=state.epoch;
  window.api?.onSessionChanged?.(session=>reset(session));
  window.api?.getSessionStatus?.().then(session=>{if(state.epoch===startEpoch)reset(session);}).catch(()=>{if(state.epoch===startEpoch)reset(null);});
  bridge()?.onUpdated?.(()=>{void loadList({quiet:true});if(visible()&&state.selected&&!state.busy.has('history'))void openHistory(state.selected,{scroll:false});});
  window.FlowTasks=Object.freeze({openDraft(instruction=''){
    if(!state.authenticated||typeof bridge()?.preview!=='function'||state.busy.has('create')){window.navigateFlowPage?.('tasks',true);message('Scheduled tasks are not available right now. Your chat draft was kept.',true);return false;}
    window.navigateFlowPage?.('tasks',true);
    if(instruction.length>500){message('Scheduled task instructions must be 500 characters or fewer. Your original chat draft was kept.',true);return false;}
    input.value=instruction;input.dispatchEvent(new Event('input'));input.focus();if(input.value.trim())void preview();return true;
  }});
})();
