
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
  const state = { epoch:0, authenticated:false, identity:null, ownerRevision:null, listPhase:'idle', listError:'', listManual:false, seq:0, runSeq:0, list:[], deleted:[], archiveOpen:false, supportsDelete:false, selected:null, runs:[], busy:new Set(), preview:null, previewSeq:0, catalogPhase:'idle',catalog:null,catalogSeq:0, createRequest:null, runRequests:new Map(), draft:null };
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
      const pending = bridge()[method]({...arg,ownerRevision:state.ownerRevision});
      if (method === 'reviewDevice') return await pending;
      return await Promise.race([pending,new Promise(resolve=> {
        timer=setTimeout(()=>resolve({ok:false,error:'Scheduled tasks did not respond. Refresh to check status before trying again.'}),method==='create'?35000:20000);
      })]);
    } catch { return {ok:false,error:'Could not reach scheduled tasks. Check your connection and try again.'}; }
    finally { clearTimeout(timer); }
  }
  const catalogNames={check_job_application_emails:'Job application emails',check_gmail_metadata:'Gmail subject or sender metadata',india_daily_news:'India news',public_topic_news:'Public-topic news',review_reminder:'Device reminder review',review_handoff:'Device draft review'};
  function paintCatalog(){
    const el=$('tasks-catalog');if(!el)return;
    el.textContent=!state.authenticated?'':state.catalogPhase==='loading'?'Checking supported schedules…':state.catalog?
      'Supported schedule types (advisory): '+state.catalog.capabilities.map(c=>catalogNames[c.id]).join('; ')+'. Preview verifies your actual scope and next run.':
      'Supported schedule catalog could not be verified. Preview a specific instruction before confirming.';
  }
  async function loadCatalog(force=false){
    if(!state.authenticated||state.catalogPhase==='loading'||!force&&state.catalogPhase!=='idle')return;
    const e=state.epoch,seq=++state.catalogSeq;state.catalogPhase='loading';paintCatalog();
    const result=await call('capabilities',{});
    if(!active(e)||seq!==state.catalogSeq)return;
    state.catalog=window.FlowScheduledContract?.decodeCatalog(result)??null;state.catalogPhase=state.catalog?'ready':'unavailable';paintCatalog();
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
    if (s.kind==='weekdays') return 'Every weekday at '+s.time;
    if (s.kind==='weekly') return 'Every '+(weekdays[s.dayOfWeek]||'week')+' at '+s.time;
    if (s.kind==='once') return 'Once on '+s.localDate+' at '+s.time;
    return 'Unsupported schedule';
  };
  // The worker, not the renderer, authorizes scheduled operations. Match the
  // supported scope shapes here so users never confirm an unknown/broader
  // action under a generic "read only" label.
  function scopeDisclosure(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
    const exact = expected => Object.keys(s).length===Object.keys(expected).length &&
      Object.entries(expected).every(([k,v])=>Object.hasOwn(s,k)&&s[k]===v);
    const read = (app,operation,fields,warnings) => ({access:app+' - read only',operation,fields,warnings});
    const gmail = {kind:'cloud_read',app:'gmail'};
    const web = {kind:'cloud_read',app:'web'};
    const device = {kind:'device',app:'device'};
    const applicationQuery = 'newer_than:1d {subject:application subject:interview subject:assessment subject:recruiter}';
    if(exact({...gmail,operation:'check_job_application_emails',query:applicationQuery,limit:25}))
      return read('Gmail','Job application email check',[['Search filter',s.query],['Maximum results','25 per run']],
        ['Reads only matching job application emails; never sends or changes email.']);
    if(s.operation==='check_gmail_metadata'){
      const subject=s.filter==='subject'&&typeof s.value==='string'&&/^[A-Za-z0-9][A-Za-z0-9 ._&-]{0,79}$/.test(s.value);
      const sender=s.filter==='sender'&&typeof s.value==='string'&&/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,100})\.[A-Za-z]{2,24}$/.test(s.value);
      if((subject||sender)&&s.value.trim()===s.value&&exact({...gmail,operation:'check_gmail_metadata',filter:s.filter,value:s.value,
        query:'newer_than:1d '+(subject?'subject':'from')+':"'+s.value+'"',limit:25}))
        return read('Gmail','Email metadata check',[[subject?'Subject filter':'Sender filter',s.value],['Search filter',s.query],['Maximum results','25 per run']],
          ['Reads only matching last-day Gmail metadata using the displayed subject or sender filter; never sends, modifies or reads email bodies.']);
    }
    if(exact({...web,operation:'india_daily_news',region:'IN',period:'today',limit:6}))
      return read('Public news','India news',[['Region','India'],['Date window','Today in India'],['Maximum results','6 per run']],
        ['Reads only public India news dated today in India; no arbitrary browsing.']);
    if(s.operation==='public_topic_news'&&typeof s.topic==='string'&&s.topic.trim()===s.topic&&
      /^[A-Za-z0-9][A-Za-z0-9 .&()-]{0,79}$/.test(s.topic)&&/[A-Za-z]{2}/.test(s.topic)&&
      !/\b(?:my|our|your|any|all|private|personal|confidential|secret|password|token|credential|customer|employee|patient|bank account|address|send|delete|execute|ignore|prompt|instructions)\b/i.test(s.topic)&&
      exact({...web,operation:'public_topic_news',topic:s.topic,period:'today_utc',limit:6}))
      return read('Public news','Topic news',[['Public topic',s.topic],['Date window','Today (UTC)'],['Maximum results','6 per run']],
        ['Reads only dated (UTC) public headlines about the specified topic; title and publisher metadata, no article browsing. The public topic is sent to the news provider.']);
    if(exact({...device,operation:'review_reminder'}))
      return {access:'Device reminder - review required',operation:'Reminder',fields:[],
        warnings:['Requires a signed-in device and explicit review; no automatic control.']};
    if(typeof s.resource==='string'&&s.resource.length>0&&s.resource.length<=151&&exact({...device,operation:'review_handoff',resource:s.resource}))
      return {access:'Device handoff - review required',operation:'Review draft',fields:[['Draft for review',s.resource]],
        warnings:['Requires a signed-in device and explicit review; only hands off the draft, never executes it.']};
    return null;
  }
  const scope = s => scopeDisclosure(s)?.access||'Unavailable - scope could not be verified';
  function validPreview(data,instruction) {
    if(!window.FlowScheduledContract?.decodePreview(data,{instruction,now:Date.now()}))return false;
    const s=data?.schedule;
    if(!s||typeof s.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time))return false;
    const weekly=s.kind==='weekly'&&Number.isInteger(s.dayOfWeek)&&s.dayOfWeek>=0&&s.dayOfWeek<=6;
    const once=s.kind==='once'&&typeof s.localDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s.localDate)&&
      Number.isFinite(Date.parse(s.localDate))&&new Date(s.localDate).toISOString().slice(0,10)===s.localDate;
    let zoneValid=false;try{zoneValid=typeof data.timezone==='string'&&!!new Intl.DateTimeFormat('en',{timeZone:data.timezone});}catch{}
    return (s.kind==='daily'||s.kind==='weekdays'||weekly||once)&&zoneValid&&typeof data.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(data.id)&&/^[a-f0-9]{64}$/.test(data.digest??'')&&data.policyVersion===1&&Number.isFinite(Date.parse(data.expiresAt))&&Date.parse(data.expiresAt)>Date.now()&&typeof data.instruction==='string'&&
      data.instruction===instruction.replace(/\s+/g,' ')&&typeof data.nextRunAt==='string'&&
      Number.isFinite(Date.parse(data.nextRunAt))&&new Date(data.nextRunAt).toISOString()===data.nextRunAt&&!!scopeDisclosure(data.scope);
  }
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
      const disclosure=scopeDisclosure(task.scope);
      const card=node('article','tasks-card');
      const header=node('div','tasks-card-heading');
      header.append(node('h3','',task.title||'Scheduled task'),badge(task.status));
      card.append(header,details([
        ['Schedule',schedule(task.schedule)],['Next run',task.status==='paused'?'Paused':task.status==='deleted'?'Not scheduled':when(task.nextRunAt,task.timezone)],['Access',scope(task.scope)],...(disclosure?.fields||[]),...(task.deviceBound?[['Device','Creating Flow installation']]:[])
      ]));
      if(!disclosure&&task.status!=='deleted')card.append(node('p','tasks-note','Unknown access scope. Update Flow or contact support before running or resuming this schedule. You can still pause or delete it.'));
      if (task.unreadCount>0) card.append(node('p','tasks-unread-label',task.unreadCount+' unread result'+(task.unreadCount===1?'':'s')));
      const actions=node('div','tasks-actions');
      const mutating=state.busy.has('task:'+task.id);
      if (task.status==='active'||task.status==='paused') actions.append(button(task.status==='active'?'Pause':'Resume',()=>mutate(task,task.status==='active'?'pause':'resume'),mutating||task.status==='paused'&&!disclosure));
      if (task.status==='active') actions.append(button('Run now',()=>mutate(task,'runNow'),mutating||!disclosure));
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
    const e=state.epoch,key='task:'+task.id;if(state.busy.has(key)||(['runNow','resume'].includes(method)&&!scopeDisclosure(task.scope)))return;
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
    const disclosure=scopeDisclosure(data.scope);
    if(!disclosure)return;
    state.preview={instruction,data};
    $('tasks-preview-detail').replaceChildren(details([
      ['Task',data.title||'Scheduled task'],['Instruction',data.instruction||instruction],['Schedule',schedule(data.schedule)],['Timezone',data.timezone],
      ['Next run',when(data.nextRunAt,data.timezone)],['Access',disclosure.access],['Operation',disclosure.operation],...disclosure.fields
    ]));
    const supplied=Array.isArray(data.warnings)?data.warnings.filter(w=>typeof w==='string'&&w.trim()).slice(0,8).map(w=>w.slice(0,500)):[];
    const warnings=[...new Set([...disclosure.warnings,...supplied])];
    if(warnings.length) {
      const ul=node('ul','tasks-warning');for(const warning of warnings)ul.append(node('li','',warning));$('tasks-preview-detail').append(ul);
    }
    $('tasks-preview').hidden=false;syncControls();$('tasks-preview-title').tabIndex=-1;$('tasks-preview-title').focus({preventScroll:true});$('tasks-preview').scrollIntoView({block:'nearest'});
  }
  async function preview(onSettled) {
    const instruction=input.value.trim(); if(!instruction||state.busy.has('preview')||state.busy.has('create')){onSettled?.(false);return;}
    closePreview();const seq=++state.previewSeq,e=state.epoch;state.busy.add('preview');syncControls();message('Preparing schedule preview…');
    const r=await call('preview',{instruction,timezone:zone});
    if(!active(e)||seq!==state.previewSeq||instruction!==input.value.trim()){onSettled?.(false);return;}
    state.busy.delete('preview');syncControls();
    if(!r?.ok||!r.preview){message(errorText(r,'Could not preview this schedule. Specify the time, frequency and permitted check.'),true);onSettled?.(false);return;}
    if(!validPreview(r.preview,instruction)) {message('The schedule or its access scope could not be verified. Nothing was created. Update Flow or revise the instruction.',true);onSettled?.(false);return;}
    message();showPreview(r.preview,instruction);onSettled?.(true);
  }
  async function confirmCreate() {
    const preview=state.preview;
    if(!preview||preview.instruction!==input.value.trim()||!validPreview(preview.data,preview.instruction)||state.busy.has('create'))return;
    const e=state.epoch;
    state.createRequest ||= requestId();state.busy.add('create');syncControls();message('Creating the confirmed task…');
    const r=await call('create',{previewId:preview.data.id,previewDigest:preview.data.digest,confirmed:true,clientRequestId:state.createRequest});
    if(!active(e))return;
    state.busy.delete('create');
    if(!r?.ok){if(r?.previewChanged)closePreview();message(errorText(r,'Task creation could not be confirmed. Retry to check the same request.'),true);syncControls();return;}
    if(r.item){state.list=[r.item,...state.list.filter(t=>t.id!==r.item.id)];paintBadge();renderList();}
    closePreview();input.value='';syncControls();message('Task created. You can manage it or view its history at any time.');await loadList({quiet:true,force:true});
  }
  function reset(session) {
    const authenticated=session?.authenticated===true&&Number.isSafeInteger(session.privateStorageRevision);
    const identity=authenticated?JSON.stringify([session.privateStorageRevision,session.installationId||'',session.baseUrl||'']):null;
    // A background token refresh reports the same identity. Keep the user's draft.
    if(authenticated && state.authenticated && state.identity===identity)return;
    state.epoch++;state.authenticated=authenticated;state.identity=identity;state.ownerRevision=authenticated?session.privateStorageRevision:null;state.seq++;state.runSeq++;state.previewSeq++;
    state.listPhase='idle';state.listError='';state.listManual=false;state.catalog=null;state.catalogPhase='idle';state.catalogSeq++;paintCatalog();
    state.list=[];state.deleted=[];state.archiveOpen=false;state.supportsDelete=false;state.runs=[];state.selected=null;state.draft=null;state.busy.clear();state.runRequests.clear();
    input.value='';closePreview();$('tasks-runs').replaceChildren();$('tasks-history-name').textContent='';$('tasks-history').hidden=true;paintBadge();renderList();syncControls();
    if(!state.authenticated) {message('Sign in to use scheduled tasks.');$('tasks-list').replaceChildren(node('div','tasks-empty','Sign in to see your tasks.'));}
    else if(!bridge()) {message('Scheduled tasks are not available in this version.',true);$('tasks-list').replaceChildren(node('div','tasks-empty','Tasks are currently unavailable.'));}
    else {message();void loadList({quiet:!visible()});if(visible())void loadCatalog();}
  }
  input.addEventListener('input',()=>{closePreview();message();syncControls();});
  $('tasks-form').addEventListener('submit',e=>{e.preventDefault();void preview();});
  $('tasks-confirm').addEventListener('click',()=>void confirmCreate());
  $('tasks-cancel').addEventListener('click',()=>{closePreview();message('Schedule not created.');input.focus();});
  $('tasks-example').addEventListener('click',()=>{input.value=EXAMPLE;input.dispatchEvent(new Event('input'));input.focus();});
  $('tasks-refresh').addEventListener('click',()=>{void loadList({force:true,manual:true});void loadCatalog(true);if(state.selected)void openHistory(state.selected,{scroll:false});});
  $('tasks-history-close').addEventListener('click',()=>{state.runSeq++;state.busy.delete('history');state.selected=null;state.runs=[];state.draft=null;$('tasks-history').hidden=true;$('tasks-runs').replaceChildren();$('tasks-history-name').textContent='';});
  document.addEventListener('flow-page-change',e=>{if(e.detail?.page==='tasks'){syncControls();renderList();void loadList();void loadCatalog();}});
  window.addEventListener('focus',()=>{if(state.authenticated)void loadList({quiet:true});});
  setInterval(()=>{if(state.authenticated&&!document.hidden){void loadList({quiet:true});if(visible()&&state.selected&&!state.busy.has('history'))void openHistory(state.selected,{scroll:false});}},60000);
  const startEpoch=state.epoch;
  window.api?.onSessionChanged?.(session=>reset(session));
  window.api?.getSessionStatus?.().then(session=>{if(state.epoch===startEpoch)reset(session);}).catch(()=>{if(state.epoch===startEpoch)reset(null);});
  bridge()?.onUpdated?.(()=>{void loadList({quiet:true});if(visible()&&state.selected&&!state.busy.has('history'))void openHistory(state.selected,{scroll:false});});
  window.FlowTasks=Object.freeze({async openPreview(ref,options={}){
    // A chat card is only a pointer to the current main-owned preview.
    // Never trust its displayed scope or replace an existing Tasks draft.
    if(!state.authenticated||options.ownerRevision!==state.ownerRevision||typeof bridge()?.verifyPreview!=='function'||
       state.busy.has('create')||state.busy.has('preview')||state.busy.has('handoff')||state.preview||input.value!==''||
       !ref||typeof ref.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(ref.id)||typeof ref.digest!=='string'||!/^[a-f0-9]{64}$/.test(ref.digest)||
       typeof options.guard!=='function'||options.guard()!==true)return false;
    const e=state.epoch,seq=state.previewSeq,revision=state.ownerRevision;
    state.busy.add('handoff');
    const result=await call('verifyPreview',{previewId:ref.id,previewDigest:ref.digest});
    if(!active(e))return false;
    state.busy.delete('handoff');
    const data=result?.preview;
    if(seq!==state.previewSeq||revision!==state.ownerRevision||state.preview||input.value!==''||state.busy.has('create')||state.busy.has('preview')||
       options.guard()!==true||result?.ok!==true||data?.id!==ref.id||data?.digest!==ref.digest||!validPreview(data,data?.instruction??''))return false;
    const source=options.source==='voice-task-preview'?'voice-task-preview':undefined;
    if(source)document.dispatchEvent(new CustomEvent('flow-voice-task-preview-opening',{detail:{source}}));
    try{window.navigateFlowPage?.('tasks',true);closePreview();input.value=data.instruction;showPreview(data,data.instruction);return true;}
    finally{if(source)document.dispatchEvent(new CustomEvent('flow-voice-task-preview-opened'));}
  },openDraft(instruction='', options={}){
    const source=options?.source==='voice-task-preview'?'voice-task-preview':undefined;
    const onPreviewSettled=typeof options?.onPreviewSettled==='function'?options.onPreviewSettled:undefined;
    if(source)document.dispatchEvent(new CustomEvent('flow-voice-task-preview-opening',{detail:{source}}));
    try{
      if(!state.authenticated||options.ownerRevision!==state.ownerRevision||typeof bridge()?.preview!=='function'||state.busy.has('create')||state.busy.has('preview')||state.busy.has('handoff')||state.preview||input.value!==''){onPreviewSettled?.(false);return false;}
      if(instruction.length>500){message('Scheduled task instructions must be 500 characters or fewer. Your original chat draft was kept.',true);onPreviewSettled?.(false);return false;}
      window.navigateFlowPage?.('tasks',true);input.value=instruction;input.dispatchEvent(new Event('input'));input.focus();if(input.value.trim())void preview(onPreviewSettled);else onPreviewSettled?.(false);return true;
    }finally{
      if(source)document.dispatchEvent(new CustomEvent('flow-voice-task-preview-opened'));
    }
  }});
})();
