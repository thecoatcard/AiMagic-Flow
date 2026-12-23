'use strict';

// Small dependency graph for deliverables already authorized by the current
// route. This module never invokes a planner, searches, or interprets model
// instructions. The only derived artifact currently supported is a visual
// PDF mirror of an actually created editable deck.
const {createHash}=require('node:crypto');
const NATIVE=new Set(['pptx','pdf','docx','xlsx','csv','txt','json']);
const LABELS={pptx:'PPTX',pdf:'PDF',docx:'DOCX',xlsx:'XLSX',csv:'CSV',txt:'text',json:'JSON',java:'Java source files',exercises:'separate practice exercises','cheat-sheet':'separate cheat sheet',verification:'verification report'};
const label=kind=>LABELS[kind]||'additional deliverable';
function normalize(deliverables,formats){
  const seen=new Set(),nodes=[];
  function add(kind,role,relationship){
    if(typeof kind!=='string'||seen.has(kind)||nodes.length>=12)return;
    seen.add(kind);
    nodes.push({kind,role,...(relationship&&{relationship})});
  }
  if(Array.isArray(deliverables)){
    for(const item of deliverables){
      if(!item||typeof item!=='object'||!Object.hasOwn(LABELS,item.kind))continue;
      const primary=item.role==='primary'&&NATIVE.has(item.kind);
      add(item.kind,primary?'primary':'dependent',item.relationship==='mirror'?'mirror':undefined);
    }
  }
  for(const kind of Array.isArray(formats)?formats:[])if(NATIVE.has(kind))add(kind,'primary');
  // PPTX is the primary when there is an expressly requested PDF version.
  // Leave genuinely independent PDF and PPTX tasks independent.
  if(nodes.some(n=>n.kind==='pptx'&&n.role==='primary')&&nodes.some(n=>n.kind==='pdf'&&n.relationship==='mirror')){
    const pdf=nodes.find(n=>n.kind==='pdf');
    pdf.role='dependent';
  }
  return nodes.sort((a,b)=>(a.role==='primary'?0:1)-(b.role==='primary'?0:1));
}
function createArtifactBundle({deliverables,formats,scope,prompt,store,signal,currentScope,onStage=(_label,task)=>task()}){
  const nodes=normalize(deliverables,formats);
  const enabled=Array.isArray(deliverables)&&deliverables.length>1&&nodes.length>1;
  const key=enabled&&typeof scope==='string'&&scope.length<=2000&&typeof prompt==='string'&&prompt.length<=240000
    ?createHash('sha256').update(JSON.stringify(['bundle-v1',scope,prompt,nodes])).digest('hex'):null;
  const current=()=>!signal?.aborted&&(!key||typeof currentScope!=='function'||currentScope()===scope);
  const cards=new Map(),states=new Map(),reusedCards=[];
  let checkpointFailed=false;
  const hasPresentation=nodes.some(n=>n.kind==='pptx'&&n.role==='primary');
  const supported=node=>node.role==='primary'||hasPresentation&&(node.kind==='pdf'&&node.relationship==='mirror'||node.kind==='verification');
  for(const n of nodes)states.set(n.kind,supported(n)?'pending':'unsupported');
  // Restored receipt IDs are trusted only after the owner-scoped store
  // rechecks the actual file card, expiry, format and parent dependency.
  if(key&&current())try{
    const saved=store.bundleRead(key);
    if(saved?.version===1&&saved.cards&&typeof saved.cards==='object'){
      for(const n of nodes){
        const id=saved.cards[n.kind];
        if(typeof id!=='string')continue;
        const card=store.card(id);
        if(!card||card.format!==(n.kind==='verification'?'txt':n.kind))continue;
        // Only restore a mirror with its matching source receipt. A report
        // is cheap and may need updating after a failed dependent resumes.
        if(n.kind==='verification')continue;
        if(n.role==='dependent'&&(!supported(n)||card.derivedFrom!==cards.get('pptx')?.id))continue;
        cards.set(n.kind,card);states.set(n.kind,'done');reusedCards.push(card);
      }
    }
  }catch{checkpointFailed=true;}
  function save(){
    if(!key||!current())return;
    try{store.bundleWrite(key,{version:1,cards:Object.fromEntries([...cards].map(([kind,card])=>[kind,card.id]))});}
    catch{checkpointFailed=true;}
  }
  function remember(card){
    if(!enabled||!current()||!card)return;
    const node=nodes.find(n=>n.role==='primary'&&n.kind===card.format);
    if(!node||store.card(card.id)?.format!==node.kind)return;
    cards.set(node.kind,card);states.set(node.kind,'done');save();
  }
  function receipts(){
    return nodes.map(n=>({kind:n.kind,role:n.role,state:states.get(n.kind),...(n.relationship&&{relationship:n.relationship}),...(cards.has(n.kind)&&{card:cards.get(n.kind)})}));
  }
  async function complete(){
    const added=[];
    if(!enabled)return added;
    for(const n of nodes.filter(n=>n.role==='dependent'&&n.kind==='pdf'&&supported(n))){
      if(!current())return added;
      if(states.get(n.kind)==='done')continue;
      const base=cards.get('pptx');
      if(!base){states.set(n.kind,'blocked');continue;}
      try{
        const card=await onStage('Create PDF from validated presentation',()=>store.derivePdf(base.id,{signal}),signal);
        if(!current())return added;
        if(!card||card.format!=='pdf'||card.derivedFrom!==base.id||store.card(card.id)?.format!=='pdf')throw Error('Missing derived artifact receipt.');
        cards.set(n.kind,card);states.set(n.kind,'done');added.push(card);save();
      }catch{states.set(n.kind,'failed');save();}
    }
    if(nodes.some(n=>n.kind==='verification'&&n.role==='dependent')&&current()){
      const base=cards.get('pptx');
      if(!base||nodes.some(n=>n.kind!=='verification'&&supported(n)&&states.get(n.kind)!=='done'))states.set('verification','blocked');
      else try{
        const lines=['Artifact verification report (local structural checks only)',''];
        for(const n of nodes.filter(n=>n.kind!=='verification')){
          const card=cards.get(n.kind);
          if(card){
            const saved=await store.read(card.id);
            if(!saved||saved.card.id!==card.id||saved.bytes.length!==card.bytes)throw Error('Stored artifact receipt mismatch.');
            lines.push(label(n.kind)+': '+card.name+'; '+card.bytes+' bytes; stored artifact available.');
            if(card.slideCount)lines.push('Validated editable slide plan: '+card.slideCount+' slides.');
            if(n.kind==='pdf'&&n.relationship==='mirror')lines.push('Derived from the exact validated presentation scene; speaker notes excluded.');
          }else lines.push(label(n.kind)+': '+states.get(n.kind)+'.');
        }
        if(!current())return added;
        lines.push('','Validation scope: the renderer checked the editable plan and file signature; the above files were read back from the local store. This report is not a factual audit, visual inspection, Java compilation, or code-execution result.');
        const raw=JSON.stringify({filename:'artifact-verification.txt',text:lines.join('\n')});
        const card=await onStage('Create structural verification report',()=>store.create(raw,'txt',{signal}),signal);
        if(!current())return added;
        if(!card||card.format!=='txt'||store.card(card.id)?.format!=='txt')throw Error('Missing verification receipt.');
        cards.set('verification',card);states.set('verification','done');added.push(card);save();
      }catch{states.set('verification','failed');save();}
    }
    // Retry only unfinished suites, never reuse a fully completed previous
    // request just because the same words are typed later.
    if(key&&current()&&nodes.every(n=>['done','unsupported'].includes(states.get(n.kind))))try{store.bundleRemove(key);}catch{checkpointFailed=true;}
    return added;
  }
  function summary(){
    if(!enabled)return '';
    const info=receipts();
    const unsupported=info.filter(n=>n.state==='unsupported').map(n=>label(n.kind));
    const missing=info.filter(n=>['pending','failed','blocked'].includes(n.state)).map(n=>label(n.kind));
    const mirrored=info.some(n=>n.kind==='pdf'&&n.relationship==='mirror'&&n.state==='done');
    const bits=[];
    if(mirrored)bits.push('The PDF is a slide-only visual mirror of the same editable PowerPoint; speaker notes are not included in the PDF.');
    if(reusedCards.length)bits.push('Reused previously completed files from this unfinished request.');
    if(unsupported.length)bits.push('Not generated separately: '+unsupported.join(', ')+'. These outputs are not supported by this bundle workflow.');
    if(missing.length)bits.push('Incomplete: '+missing.join(', ')+'. The completed files remain available; retry the same request'+(key&&!checkpointFailed?' to resume unfinished outputs.':'.'));
    if(checkpointFailed)bits.push('A resumable bundle checkpoint could not be stored or restored.');
    return bits.join(' ');
  }
  return {enabled,primaryFormats:nodes.filter(n=>n.role==='primary'&&!cards.has(n.kind)).map(n=>n.kind),
    reusedCards,remember,complete,summary,receipts};
}
module.exports={createArtifactBundle};

