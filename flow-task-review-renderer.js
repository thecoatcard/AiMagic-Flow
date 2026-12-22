'use strict';
(()=>{
 const root=document.documentElement,theme=new URLSearchParams(location.search).get('theme');
 const palettes=['coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
 if(palettes.includes(theme))root.dataset.palette=theme;
 if(theme!=='system')root.classList.add(theme==='light'||theme==='coatcard-light'?'theme-light':'theme-dark');
 window.addEventListener('DOMContentLoaded',()=>{
   const cancel=document.getElementById('cancel'),confirm=document.getElementById('confirm');
   const title=document.getElementById('review-title'),detail=document.getElementById('review-detail'),note=document.getElementById('review-note');
   let answered=false,loaded=false;
   window.flowTaskReview.onDetails(data=>{
     if(!data||typeof data.instruction!=='string'||!data.instruction||data.instruction.length>500)return;
     title.textContent=data.handoff?'Review desktop instruction?':'Scheduled reminder';
     detail.textContent=data.instruction;
     note.textContent=data.handoff?'Prepares an unsent draft. Nothing runs automatically.':'Acknowledge to mark this reminder reviewed.';
     confirm.textContent=data.handoff?'Prepare draft':'Acknowledge';
     confirm.disabled=false;loaded=true;
   });
   function finish(accepted){
     if(answered||(accepted&&!loaded))return;
     answered=true;cancel.disabled=confirm.disabled=true;window.flowTaskReview.answer(accepted);
   }
   cancel.addEventListener('click',()=>finish(false));confirm.addEventListener('click',()=>finish(true));
   document.getElementById('review-scrim').addEventListener('mousedown',e=>{if(e.target.id==='review-scrim')finish(false)});
   window.addEventListener('keydown',e=>{
     if(e.key==='Escape'){e.preventDefault();finish(false);}
     if(e.key==='Tab'){e.preventDefault();(document.activeElement===cancel&&!confirm.disabled?confirm:cancel).focus();}
   });
   cancel.focus();
 },{once:true});
})();