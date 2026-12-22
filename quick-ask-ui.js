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
    let activeId=null, revision=0, speaking=false;
    function renderSteps(steps) {
      const list=$('qa-steps'), values=Array.isArray(steps)?steps.slice(-12):[];
      list.replaceChildren(...values.map(value=>{const el=document.createElement('li');el.textContent=String(value).slice(0,180);return el;}));
      $('qa-activity').hidden=!values.length;
      $('qa-activity-label').textContent='Activity · '+values.length+(values.length===1?' step':' steps');
      if(values.length<=1)$('qa-activity').open=false;
    }
    function clearCards(){for(const card of cards.values())card.dismiss(true);cards.clear();$('qa-cards').replaceChildren();}
    function resultVisible(on){ actions.hidden=answer.hidden=question.hidden=!on; if(!on){answer.textContent=question.textContent='';}}
    function working(id,label){if(activeId!==id){clearCards();activeId=id||null;}resultVisible(false);status.textContent=String(label||'Working on Quick Ask').slice(0,240);$('qa-close').textContent='Stop';}
    function review(ev){
      if(!ev||ev.chatId!==activeId)return;
      if(ev.type==='request'){
        if(cards.has(ev.id))return;
        const bound=activeId;
        const card=FlowApprovalCard.create(document,ev,async(id,decision,trust)=>{
          if(bound!==activeId)return;
          const result=await api.decide(id,decision,trust,bound);
          if(!result?.ok){card.end('expired');cards.delete(ev.id);}
        });
        cards.set(ev.id,card);$('qa-cards').append(card.el);content.scrollTop=content.scrollHeight;
      } else if(ev.type==='resolved'){
        const card=cards.get(ev.id);if(!card)return;
        card.end(ev.decision);if(ev.decision!=='approved')cards.delete(ev.id);
      } else if(ev.type==='completed'){
        for(const[id,card]of cards){if(card.callId!==String(ev.callId||'')||card.kind!==ev.kind||!card.isApproved())continue;card.complete(ev.status);cards.delete(id);}
      }
    }
    function receive(ev){
      if(!ev)return;
      if(ev.type==='theme'){theme(ev.theme);return;}
      if(ev.type==='snapshot'){
        theme(ev.theme);clearCards();activeId=null;renderSteps(ev.steps);
        if(ev.kind==='result'){
          status.textContent='Done'; question.textContent=String(ev.question||''); answer.textContent=String(ev.answer||'');
          resultVisible(true); question.hidden=!ev.question;$('qa-close').textContent='Close';
        }else if(ev.kind==='error'){
          resultVisible(false);status.textContent=String(ev.status||'Ask could not finish');$('qa-close').textContent='Close';
        }else{working(ev.id,ev.status);for(const p of ev.pending||[])review({...p,type:'request'});}
      }else if(ev.type==='state'){working(ev.id,ev.status);renderSteps(ev.steps);}
      else if(ev.type==='approval'&&ev.id===activeId)review(ev.event);
    }
    api.onEvent(ev=>{revision++;receive(ev);});
    const initial=revision;
    api.ready().then(ev=>{if(initial===revision)receive(ev);}).catch(()=>{});
    $('qa-close').addEventListener('click',()=>void api.close());
    window.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();void api.close();}});
    $('qa-copy').addEventListener('click',async()=>{if(await api.copy()){$('qa-copy').textContent='Copied';setTimeout(()=>{$('qa-copy').textContent='Copy';},1000);}});
    $('qa-speak').addEventListener('click',async()=>{if(speaking){await api.stopSpeech();speaking=false;}else speaking=await api.speak();$('qa-speak').textContent=speaking?'Stop reading':'Read aloud';});
  }, {once:true});
})();
