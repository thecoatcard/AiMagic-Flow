'use strict';
(() => {
  const root=document.documentElement;
  const palettes=['coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  function theme(value) {
    root.classList.remove('theme-light','theme-dark'); delete root.dataset.palette;
    if(palettes.includes(value)) root.dataset.palette=value;
    if(value!=='system') root.classList.add(value==='light'||value==='coatcard-light'?'theme-light':'theme-dark');
  }
  theme(new URLSearchParams(location.search).get('theme'));
  window.addEventListener('DOMContentLoaded', () => {
    const api=window.quickAskPanel, $=id=>document.getElementById(id), cards=new Map();
    const status=$('qa-status'), content=$('qa-content'), actions=$('qa-result-actions'), answer=$('qa-answer'), question=$('qa-question');
    const draftMode=$('qa-draft-mode'),continueChat=$('qa-continue-chat');
    const panel=document.querySelector('.qa-panel'), inner=$('qa-content-inner'), header=panel.querySelector('.qa-header');
    let activeId=null, revision=0, speaking=false, speechRevision=0, layoutRevision=null, scheduled=false, lastRequested='', copiedTimer=null;
    // Width is determined by text rather than current viewport, so height-driven
    // resizing cannot change it back and forth. Height comes from the non-flexing
    // inner content; the outer content area is the bounded scroll viewport.
    const canvas=document.createElement('canvas'), context=canvas.getContext('2d');
    function lineWidth(el) {
      if (!el || el.hidden || !context) return 0;
      const css=getComputedStyle(el);
      context.font=css.font || (css.fontWeight+' '+css.fontSize+' '+css.fontFamily);
      return String(el.textContent||'').split(/\n/).reduce((max,line)=>Math.max(max,context.measureText(line.slice(0,8000)).width),0);
    }
    function measure() {
      scheduled=false;
      if (!Number.isSafeInteger(layoutRevision)) return;
      const reviewing=$('qa-cards').childElementCount>0;
      const desiredWidth=reviewing?420:Math.ceil(Math.max(280,Math.min(420,Math.max(lineWidth(status),lineWidth(question),lineWidth(answer))+36)));
      const css=getComputedStyle(panel), px=name=>parseFloat(css[name])||0;
      const gap=px('rowGap'), visible=[header,status,...(!draftMode.hidden?[draftMode]:[]),...(!continueChat.hidden?[continueChat]:[]),content,...(!actions.hidden?[actions]:[])];
      const chrome=px('paddingTop')+px('paddingBottom')+px('borderTopWidth')+px('borderBottomWidth')+gap*(visible.length-1);
      const intrinsic=header.getBoundingClientRect().height+status.getBoundingClientRect().height+(!draftMode.hidden?draftMode.getBoundingClientRect().height:0)+(!continueChat.hidden?continueChat.getBoundingClientRect().height:0)+inner.getBoundingClientRect().height+(!actions.hidden?actions.getBoundingClientRect().height:0);
      const desiredHeight=reviewing?380:Math.ceil(Math.min(380,Math.max(144,chrome+intrinsic+3)));
      const key=layoutRevision+':'+desiredWidth+':'+desiredHeight;
      if(key===lastRequested)return;
      lastRequested=key;
      void api.layout(layoutRevision,desiredWidth,desiredHeight).then(ok=>{if(!ok&&lastRequested===key)lastRequested='';}).catch(()=>{if(lastRequested===key)lastRequested='';});
    }
    function scheduleMeasure(){if(!scheduled){scheduled=true;requestAnimationFrame(measure);}}
    const observer=new ResizeObserver(scheduleMeasure);
    for(const el of [inner,header,status,actions,draftMode,continueChat])observer.observe(el);
    window.addEventListener('resize',scheduleMeasure);
    document.fonts?.ready.then(scheduleMeasure).catch(()=>{});
    function setIcon(button,name,label) {
      button.querySelectorAll('svg[data-icon]').forEach(svg=>{svg.toggleAttribute('hidden',svg.dataset.icon!==name);});
      button.setAttribute('aria-label',label);
      $(button.id+'-tip').textContent=label;
    }
    function setCopied(value) {
      clearTimeout(copiedTimer);
      setIcon($('qa-copy'),value?'copied':'copy',value?'Copied':'Copy answer');
      if(value)copiedTimer=setTimeout(()=>setCopied(false),1200);
    }
    function setSpeaking(value) {
      speaking=value;
      const button=$('qa-speak'); button.setAttribute('aria-pressed',String(value));
      setIcon(button,value?'stop':'speak',value?'Stop reading':'Read aloud');
    }
    for(const id of ['qa-copy','qa-speak']) {
      const button=$(id), tip=$(id+'-tip');let timer=null, hovering=false, focused=false;
      const refresh=()=>{clearTimeout(timer);if(hovering||focused){if(tip.hidden)timer=setTimeout(()=>{if(!button.closest('[hidden]'))tip.hidden=false;},1000);}else tip.hidden=true;};
      button.addEventListener('mouseenter',()=>{hovering=true;refresh();});
      button.addEventListener('mouseleave',()=>{hovering=false;refresh();});
      button.addEventListener('focus',()=>{focused=true;refresh();});
      button.addEventListener('blur',()=>{focused=false;refresh();});
    }
    function renderAnswer(raw) {
      const text=String(raw||'');
      const renderer=window.AiMagicMessageRenderer;
      if(!renderer){answer.textContent=text;answer.classList.add('is-plain');return;}
      const template=document.createElement('template');
      // The shared renderer escapes source HTML and sanitizes links. Parse its output
      // in an inert template so no external media can load, even briefly.
      template.innerHTML=renderer.render(text,{svgSource:window.FlowSvgSourceIntent?.wantsSvgSource(question.textContent)===true,mermaidSource:window.FlowSvgSourceIntent?.wantsMermaidSource(question.textContent)===true});
      for(const img of template.content.querySelectorAll('img')){
        const fallback=document.createElement('span');fallback.className='qa-image-fallback';
        fallback.textContent=img.alt || 'Image omitted';img.replaceWith(fallback);
      }
      for(const link of template.content.querySelectorAll('a')){
        const span=document.createElement('span');span.className='qa-link';span.title=link.getAttribute('href')||'';
        span.append(...link.childNodes);link.replaceWith(span);
      }
      for(const button of template.content.querySelectorAll('button'))button.remove();
      // Quick Ask has no download or executable-widget bridge. Display their exact
      // source as readable code rather than hydrating interactive content here.
      for(const rich of template.content.querySelectorAll('.aiMagic-rich')){
        if(['flow-svg','mermaid'].includes(rich.dataset.kind)){const label=document.createElement('span');label.className='qa-image-fallback';label.textContent='Diagram not shown in Quick Ask. Use main chat for the image.';rich.replaceWith(label);continue;}
        const pre=document.createElement('pre'),code=document.createElement('code');
        try{code.textContent=renderer.decodeCode(rich.dataset.src);}catch{code.textContent='Content unavailable';}
        pre.append(code);rich.replaceWith(pre);
      }
      for(const table of template.content.querySelectorAll('table')){
        const scroll=document.createElement('div');scroll.className='qa-table-scroll';table.replaceWith(scroll);scroll.append(table);
      }
      answer.classList.remove('is-plain');answer.replaceChildren(template.content);
    }
    function clearCards(){for(const card of cards.values())card.dismiss(true);cards.clear();$('qa-cards').replaceChildren();}
    function resultVisible(on){ actions.hidden=answer.hidden=question.hidden=!on; if(!on){speechRevision++;answer.textContent=question.textContent='';setCopied(false);setSpeaking(false);for(const tip of document.querySelectorAll('.qa-tooltip'))tip.hidden=true;}}
    function working(id,label){if(activeId!==id){clearCards();activeId=id||null;}resultVisible(false);status.textContent=String(label||'Working on Quick Ask').slice(0,240);$('qa-close').textContent='Stop';}
    function review(ev){
      if(!ev||ev.chatId!==activeId)return;
      if(ev.type==='request'){
        if(cards.has(ev.id))return;
        const bound=activeId;
        const card=FlowApprovalCard.create(document,ev,async(id,decision,trust)=>{
          if(bound!==activeId)return;
          const result=await api.decide(id,decision,trust,bound);
          if(!result?.ok&&cards.get(ev.id)===card){card.end('expired');card.dismiss(true);cards.delete(ev.id);}
        });
        cards.set(ev.id,card);$('qa-cards').append(card.el);content.scrollTop=content.scrollHeight;
      } else if(ev.type==='resolved'){
        const card=cards.get(ev.id);if(!card)return;
        card.end(ev.decision);card.dismiss(true);cards.delete(ev.id);
      } else if(ev.type==='completed'){
        for(const[id,card]of cards){if(card.callId!==String(ev.callId||'')||card.kind!==ev.kind||!card.isApproved())continue;card.complete(ev.status);cards.delete(id);}
      }
    }
    function receive(ev){
      if(!ev)return;
      if(Number.isSafeInteger(ev.layoutRevision))layoutRevision=ev.layoutRevision;
      if(ev.type==='speech-ended'){speechRevision++;setSpeaking(false);if(ev.error==='unavailable'){status.textContent='Natural voice unavailable. Try again.';scheduleMeasure();}return;}
      if(ev.type==='theme'){theme(ev.theme);scheduleMeasure();return;}
      if(ev.type==='snapshot'){
        draftMode.hidden=ev.kind!=='working'||ev.draftOffer!==true;draftMode.disabled=false;continueChat.hidden=ev.kind!=='draft';continueChat.disabled=false;
        theme(ev.theme);clearCards();activeId=null;
        if(ev.kind==='result'){
          speechRevision++;setCopied(false);setSpeaking(false);
          status.textContent='Done'; question.textContent=String(ev.question||''); renderAnswer(ev.answer);
          resultVisible(true); question.hidden=!ev.question;$('qa-close').textContent='Close';
        }else if(ev.kind==='draft'){
          resultVisible(false);question.textContent=String(ev.question||'');question.hidden=false;status.textContent=String(ev.status||'Draft ready');$('qa-close').textContent='Close';
        }else if(ev.kind==='error'){
          resultVisible(false);status.textContent=String(ev.status||'Ask could not finish');$('qa-close').textContent='Close';
        }else{working(ev.id,ev.status);for(const p of ev.pending||[])review({...p,type:'request'});}
      }else if(ev.type==='state'){draftMode.hidden=continueChat.hidden=true;working(ev.id,ev.status);}
      else if(ev.type==='approval'&&ev.id===activeId)review(ev.event);
      scheduleMeasure();
    }
    api.onEvent(ev=>{revision++;receive(ev);});
    const initial=revision;
    api.ready().then(ev=>{if(initial===revision)receive(ev);}).catch(()=>{});
    draftMode.addEventListener('click',async()=>{const revision=layoutRevision;draftMode.disabled=true;try{if(!await api.draftMode(revision)&&layoutRevision===revision)draftMode.disabled=false;}catch{if(layoutRevision===revision)draftMode.disabled=false;}});
    continueChat.addEventListener('click',()=>{continueChat.disabled=true;void api.continueInChat(layoutRevision).catch(()=>{});});
    $('qa-close').addEventListener('click',()=>void api.close());
    window.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();void api.close();}});
    $('qa-copy').addEventListener('click',async()=>{try{if(await api.copy(layoutRevision))setCopied(true);}catch{}});
    $('qa-speak').addEventListener('click',async()=>{
      const attempt=++speechRevision;
      if(speaking){setSpeaking(false);try{await api.stopSpeech();}catch{}return;}
      status.textContent='Done';
      setSpeaking(true);
      let accepted=false;try{accepted=await api.speak(layoutRevision)===true;}catch{}
      // A terminal event or another click can arrive before IPC resolves.
      if(attempt===speechRevision&&!accepted){setSpeaking(false);status.textContent='Natural voice unavailable. Try again.';scheduleMeasure();}
    });
  }, {once:true});
})();
