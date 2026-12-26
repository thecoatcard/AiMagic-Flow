
(() => {
  'use strict';
  const $=id=>document.getElementById(id), page=$('page-skills');
  if(!page)return;
  const state={authenticated:false,identity:null,ownerRevision:null,epoch:0,seq:0,phase:'idle',items:[],drafts:[],selected:null,filter:'all',query:'',busy:false,error:''};
  const bridge=()=>window.api?.skills;
  const visible=()=>!page.hidden&&$('settings-main').contains(page);
  const current=e=>state.authenticated&&state.epoch===e;
  const available=()=>state.authenticated&&typeof bridge()?.list==='function'&&typeof bridge()?.set==='function';
  const apps={aimagic:{name:'AiMagic Flow',glyph:'F'},anthropic:{name:'Anthropic',glyph:'A'},notion:{name:'Notion',glyph:'N'},gmail:{name:'Gmail',glyph:'M'},googlesheets:{name:'Google Sheets',glyph:'▦'}};
  const appFor=item=>apps[item?.toolkit]||{name:'Connected app',glyph:'◇'};
  const text=(v,max=200)=>typeof v==='string'?v.slice(0,max):'';
  function message(value='',error=false){$('skills-status').textContent=value;$('skills-status').dataset.error=String(error);}
  function element(tag,cls,copy){const node=document.createElement(tag);if(cls)node.className=cls;if(copy!==undefined)node.textContent=copy;return node;}
  function button(label,fn){const b=element('button','btn',label);b.type='button';b.addEventListener('click',fn);return b;}
  function status(item){return !item.installed?'Not installed':item.enabled?'Installed · Enabled':'Installed · Disabled';}
  function stateTag(item){const tag=element('span','skill-state',status(item));tag.dataset.state=!item.installed?'available':item.enabled?'enabled':'disabled';return tag;}
  function validDefinition(d){
    if(!d||typeof d.name!=='string'||typeof d.description!=='string'||!Array.isArray(d.steps)||!Array.isArray(d.checks)||d.steps.length<2||d.steps.length>7||d.checks.length<1||d.checks.length>4||![...d.steps,...d.checks].every(x=>typeof x==='string'))return null;
    return {name:text(d.name,80),description:text(d.description,240),steps:d.steps.map(x=>text(x,350)),checks:d.checks.map(x=>text(x,220))};
  }
  function validDrafts(res){
    return Array.isArray(res?.drafts)?res.drafts.slice(0,4).flatMap(d=>{const definition=validDefinition(d?.definition);return definition&&/^custom-draft-[a-f0-9-]{36}$/.test(d.id??'')&&/^[a-f0-9]{64}$/.test(d.digest??'')?[{id:d.id,digest:d.digest,definition}]:[];}):[];
  }
  function validItems(res){
    if(!res?.ok||!Array.isArray(res.skills))return null;
    const seen=new Set(),items=[];
    for(const raw of res.skills.slice(0,100)){
      if(!raw||typeof raw.id!=='string'||!(/^[a-z0-9-]{1,100}$/).test(raw.id)||seen.has(raw.id)||typeof raw.name!=='string'||!raw.name.trim())continue;
      seen.add(raw.id);
      items.push({id:raw.id,name:text(raw.name,100),description:text(raw.description,500),toolkit:text(raw.toolkit,64),category:text(raw.category,64),version:text(raw.version,32),
        permissions:Array.isArray(raw.permissions)?raw.permissions.filter(x=>typeof x==='string').slice(0,24).map(x=>text(x,240)):[],
        installed:raw.installed===true,enabled:raw.installed===true&&raw.enabled===true,...(raw.custom===true&&/^custom-[a-f0-9-]{36}$/.test(raw.id)&&validDefinition(raw.definition)&&Number.isSafeInteger(raw.revision)&&/^[a-f0-9]{64}$/.test(raw.digest??'')&&{custom:true,definition:validDefinition(raw.definition),revision:raw.revision,digest:raw.digest})});
    }
    return items;
  }
  function resetControls(){
    const can=available();
    $('skills-refresh').disabled=!can||state.busy||state.phase==='loading';
    $('skills-refresh').textContent=state.phase==='loading'?'Loading…':'Refresh';
    $('skills-search').disabled=!can;
    $('skills-enabled').disabled=$('skills-anthropic').disabled=$('skills-all').disabled=$('skills-installed').disabled=!can;
    $('skills-enabled').setAttribute('aria-pressed',String(state.filter==='enabled'));
    $('skills-anthropic').setAttribute('aria-pressed',String(state.filter==='anthropic'));
    $('skills-all').setAttribute('aria-pressed',String(state.filter==='all'));
    $('skills-installed').setAttribute('aria-pressed',String(state.filter==='installed'));
    $('skills-action').disabled=!can||state.busy||state.phase==='loading';
  }
  function renderDetail({focus=false,scroll=false}={}){
    const item=state.items.find(x=>x.id===state.selected);
    const panel=$('skills-detail');
    panel.hidden=!item;
    $('skills-custom-editor').hidden=!item?.custom;
    if(!item?.custom){
      for(const id of ['skills-custom-name','skills-custom-description','skills-custom-steps','skills-custom-checks'])$(id).value='';
      $('skills-custom-save-edit').disabled=true;
    }
    if(!item){
      for(const id of ['skills-detail-icon','skills-detail-title','skills-detail-meta','skills-detail-description','skills-detail-state','skills-detail-version','skills-required-app','skills-permissions'])$(id).replaceChildren();
      $('skills-manage-apps').hidden=true;
      const action=$('skills-action');action.textContent='';action.disabled=true;
      return;
    }
    const app=appFor(item);
    $('skills-detail-icon').textContent=app.glyph;
    $('skills-detail-title').textContent=item.name;
    $('skills-detail-meta').textContent=[item.category,app.name].filter(Boolean).join(' · ');
    $('skills-detail-description').textContent=item.description||'Reviewed workflow guidance.';
    $('skills-detail-state').replaceChildren(stateTag(item));
    $('skills-detail-version').textContent=item.version?'Version '+item.version:'';
    const bundled=['anthropic','aimagic'].includes(item.toolkit);
    $('skills-required-app').textContent=bundled?'None':app.name;
    $('skills-manage-apps').hidden=bundled;
    $('skills-permissions').replaceChildren(...(item.permissions.length?item.permissions.map(p=>element('li','',p)):[element('li','','Uses existing app access.')]));
    if(item.custom){
      const d=item.definition;
      $('skills-custom-name').value=d.name;$('skills-custom-description').value=d.description;
      $('skills-custom-steps').value=d.steps.join('\n');$('skills-custom-checks').value=d.checks.join('\n');
      $('skills-custom-save-edit').disabled=state.busy||state.phase!=='loaded'||typeof bridge()?.editCustom!=='function';
    }
    const action=$('skills-action');
    action.textContent=state.busy?'Saving…':!item.installed?'Install':item.enabled?'Disable':'Enable';
    action.className=item.enabled?'btn':'btn primary';
    action.disabled=!available()||state.busy||state.phase==='loading';
    if(focus)$('skills-detail-title').focus({preventScroll:true});
    if(scroll)panel.scrollIntoView({block:'nearest'});
  }
  function renderList(){
    const target=$('skills-list');target.replaceChildren();
    const query=state.query.toLowerCase();
    const items=state.items.filter(item=>(state.filter!=='enabled'||item.enabled)&&(state.filter!=='anthropic'||item.toolkit==='anthropic')&&(state.filter!=='installed'||item.installed)&&(!query||[item.id,item.name,item.description,item.category,appFor(item).name].join(' ').toLowerCase().includes(query)));
    $('skills-count').textContent=items.length?items.length+' skill'+(items.length===1?'':'s'):'';
    $('skills-list-title').textContent=state.filter==='enabled'?'Enabled skills':state.filter==='installed'?'Installed skills':state.filter==='anthropic'?'Anthropic skills':'Explore skills';
    if(!items.length){
      const msg=!state.authenticated?'Sign in to browse and manage skills.':!available()?'Skills are unavailable in this version.':
        state.phase==='loading'||state.phase==='idle'?'Loading reviewed skills…':state.phase==='error'?'Could not load skills. Refresh to try again.':
        state.query?'No matching skills. Try another search.':state.filter==='installed'?'No installed skills yet. Browse All to get started.':'No reviewed skills are available.';
      target.append(element('div','skills-empty',msg));return;
    }
    for(const item of items){
      const card=element('article','skill-card');card.dataset.skillId=item.id;card.dataset.selected=String(state.selected===item.id);
      const top=element('div','skill-card-head');const app=appFor(item);
      const icon=element('span','skills-icon',app.glyph);icon.setAttribute('aria-hidden','true');
      const title=element('div','skill-card-title');
      title.append(element('h3','',item.name),element('p','skill-card-meta',[item.category,app.name].filter(Boolean).join(' · ')));
      top.append(icon,title);card.append(top,element('p','skill-card-description',item.description||'Reviewed workflow guidance.'));
      const footer=element('div','skill-card-footer'),preview=button('Preview',()=>select(item.id));
      preview.setAttribute('aria-label','Preview '+item.name);preview.setAttribute('aria-pressed',String(state.selected===item.id));
      footer.append(stateTag(item),preview);
      if(item.toolkit==='anthropic'||item.custom){
        const toggle=button(item.enabled?'Disable':'Enable',()=>void change(item.id));
        toggle.classList.add('skill-toggle');
        toggle.setAttribute('aria-label',toggle.textContent+' '+item.name);
        toggle.disabled=state.busy||state.phase!=='loaded';
        footer.append(toggle);
      }
      card.append(footer);target.append(card);
    }
  }
  function renderDrafts(){
    const section=$('skills-drafts'),target=$('skills-draft-list');target.replaceChildren();
    section.hidden=!state.authenticated||!state.drafts.length;
    for(const item of state.drafts){
      const d=item.definition,card=element('article','custom-skill-draft');card.dataset.draftId=item.id;
      card.append(element('h3','',d.name),element('p','',d.description),element('h4','','Method'));
      const steps=element('ol');steps.append(...d.steps.map(x=>element('li','',x)));card.append(steps,element('h4','','Quality checks'));
      const checks=element('ul');checks.append(...d.checks.map(x=>element('li','',x)));card.append(checks);
      const actions=element('div','custom-skill-actions');
      const save=button('Save disabled',()=>void customChange('saveCustom',{draftId:item.id,digest:item.digest,enabled:false},'Custom skill saved disabled.'));
      const enable=button('Save and enable',()=>void customChange('saveCustom',{draftId:item.id,digest:item.digest,enabled:true},'Custom skill saved and enabled.'));
      const discard=button('Discard draft',()=>void customChange('discardCustom',{draftId:item.id,digest:item.digest},'Draft discarded.'));
      enable.classList.add('primary');for(const b of [save,enable,discard])b.disabled=state.busy||state.phase!=='loaded'||typeof bridge()?.saveCustom!=='function';
      actions.append(save,enable,discard);card.append(actions);target.append(card);
    }
  }
  function paint(){resetControls();renderDrafts();renderList();renderDetail();}
  async function customChange(name,arg,success){
    if(!available()||state.busy||state.phase!=='loaded'||typeof bridge()?.[name]!=='function')return;
    const e=state.epoch,seq=++state.seq;state.busy=true;paint();
    const res=await call(name,arg);if(!current(e)||seq!==state.seq)return;
    state.busy=false;const items=validItems(res);
    if(items===null){message(error(res,'Could not update custom skill.'),true);paint();return;}
    state.items=items;state.drafts=validDrafts(res);message(success);paint();
  }
  function editCustom(){
    const item=state.items.find(x=>x.id===state.selected&&x.custom);if(!item)return;
    const split=id=>$(id).value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    const definition={name:$('skills-custom-name').value.trim(),description:$('skills-custom-description').value.trim(),steps:split('skills-custom-steps'),checks:split('skills-custom-checks')};
    void customChange('editCustom',{id:item.id,revision:item.revision,digest:item.digest,definition},'Custom skill changes saved.');
  }
  function select(id){
    if(!state.items.some(x=>x.id===id))return;
    state.selected=id;renderList();renderDetail({focus:true,scroll:true});
  }
  function closeDetail(){
    const selected=state.selected;state.selected=null;renderList();renderDetail();
    [...$('skills-list').querySelectorAll('.skill-card')].find(n=>n.dataset.skillId===selected)?.querySelector('button')?.focus();
  }
  function error(res,fallback){
    return text(res?.error,250)||fallback;
  }
  async function call(name,arg){
    if(!available())return {ok:false,error:'Skills are unavailable right now.'};
    let timer;
    try{
      return await Promise.race([name==='list'?bridge().list(state.ownerRevision):(['set','saveCustom','editCustom','discardCustom'].includes(name)&&typeof bridge()[name]==='function'?bridge()[name](arg,state.ownerRevision):Promise.resolve({ok:false,error:'Unsupported skill action.'})),new Promise(resolve=>{timer=setTimeout(()=>resolve({ok:false,error:'Skills did not respond. Refresh to check the latest state.'}),12000);})]);
    }catch{return {ok:false,error:'Could not reach Skills. Refresh to try again.'};}
    finally{clearTimeout(timer);}
  }
  async function load(){
    if(!available()||state.busy||state.phase==='loading')return;
    const e=state.epoch,seq=++state.seq;
    state.phase='loading';message();paint();
    const res=await call('list');
    if(!current(e)||seq!==state.seq)return;
    const items=validItems(res);
    if(items===null){state.phase='error';message(error(res,'Could not load Skills.'),true);paint();return;}
    state.items=items;state.drafts=validDrafts(res);state.phase='loaded';
    if(!items.some(x=>x.id===state.selected))state.selected=null;
    message();paint();
  }
  async function change(id=state.selected){
    const item=state.items.find(x=>x.id===id);
    if(!available()||!item||state.busy||state.phase!=='loaded')return;
    const e=state.epoch,seq=++state.seq;state.busy=true;paint();
    const arg=!item.installed?{id:item.id,installed:true,enabled:false}:{id:item.id,enabled:!item.enabled};
    const res=await call('set',arg);
    if(!current(e)||seq!==state.seq)return;
    state.busy=false;
    const items=validItems(res);
    if(items===null){message(error(res,'Could not update the skill. Refresh to verify its state.'),true);paint();return;}
    state.items=items;state.drafts=validDrafts(res);
    const updated=items.find(x=>x.id===item.id);
    if(!updated){state.selected=null;message('Skill no longer available.',true);}
    else message(!item.installed?updated.name+' installed. Enable it when you are ready.':updated.name+(updated.enabled?' enabled.':' disabled.'));
    paint();
  }
  function reset(session){
    const authenticated=session?.authenticated===true&&typeof session.user?.accountId==='string'&&Number.isSafeInteger(session.privateStorageRevision);
    const identity=authenticated?JSON.stringify([session.user.accountId,session.installationId||'',session.baseUrl||'',session.privateStorageRevision]):null;
    if(authenticated&&state.authenticated&&identity===state.identity)return;
    state.epoch++;state.seq++;state.authenticated=authenticated;state.identity=identity;state.ownerRevision=authenticated?session.privateStorageRevision:null;state.items=[];state.drafts=[];state.selected=null;state.filter='all';state.query='';state.phase='idle';state.busy=false;
    $('skills-search').value='';message();paint();
    if(visible()&&available())void load();
  }
  $('skills-search').addEventListener('input',()=>{state.query=$('skills-search').value.trim();renderList();});
  $('skills-all').addEventListener('click',()=>{state.filter='all';resetControls();renderList();});
  $('skills-enabled').addEventListener('click',()=>{state.filter='enabled';resetControls();renderList();});
  $('skills-anthropic').addEventListener('click',()=>{state.filter='anthropic';resetControls();renderList();});
  $('skills-installed').addEventListener('click',()=>{state.filter='installed';resetControls();renderList();});
  $('skills-refresh').addEventListener('click',()=>void load());
  $('skills-detail-close').addEventListener('click',closeDetail);
  $('skills-action').addEventListener('click',()=>void change());
  $('skills-custom-save-edit').addEventListener('click',editCustom);
  document.addEventListener('flow-page-change',({detail})=>{if(detail?.page==='skills'){paint();void load();}});
  window.addEventListener('focus',()=>{if(visible()&&state.phase!=='loaded')void load();});
  const epoch=state.epoch;
  window.api?.onSessionChanged?.(reset);
  window.api?.getSessionStatus?.().then(session=>{if(state.epoch===epoch)reset(session);}).catch(()=>{if(state.epoch===epoch)reset(null);});
  paint();
})();
