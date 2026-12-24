'use strict';

// Curated, static workflow guidance only. Installation cannot grant a tool,
// change a system permission, authorize a read/write, or load executable code.
const crypto=require('node:crypto');
const NOTION_BASE='Resolve the exact destination with a focused named search; if no unique parent is specified or identifiable, ask for one parent/page. Discover exact actions and verified schemas rather than guessing IDs or properties. Read only the intended page/blocks. For writing, plan the requested sections, create one titled page after review, reuse its confirmed ID, and append in non-overlapping ordered batches (argument JSON below 8 KiB, at most 95 children per batch, text items at most 1,900 characters). Use native headings 1–3, structured paragraphs, lists, and labeled code blocks when helpful. Keep review requirements intact. Never recreate or repeat already confirmed content; stop at declined/failed/unknown writes and report confirmed and remaining sections. Verify the exact destination and receipt, including returned page ID/link when available.';
const STUDY=' For explicitly requested educational/study/interview notes, explain foundations before advanced concepts, use a practical example, define unfamiliar terms, and add useful comparisons, misconceptions, or revision questions. For coding problems, compare brute force, improved and optimized approaches only if meaningful; include complexity, a dry run, and the requested language. Match requested length and depth; do not turn ordinary meeting/task notes into a textbook or invent source facts.';
const {anthropicSkills}=require('./anthropic-skills');
const {wantsSvgSource,wantsMermaidSource}=require('./svg-source-intent');
const visualPresentationTrigger=/\b(?:pptx?|powerpoint|slide deck|presentation)\b/i;
const visualPresentationNote=(()=>{
 try{return require('node:fs').readFileSync(require('node:path').join(__dirname,'document-skills','aimagic','visual-presentation','SKILL.md'),'utf8').split('## Guidance')[1].trim();}
 catch{return 'Design a readable presentation for the requested audience with a coherent topic- and audience-appropriate theme that honors the user palette, concise content, meaningful editable shapes and grounded claims. Use only the validated local schema.';}
})();
const visualPresentationSkill=Object.freeze({id:'aimagic-visual-presentation',name:'Visual Presentation',description:'Plan an editable visual slide deck with a matching in-chat preview.',toolkit:'aimagic',category:'Documents',version:'1.0.0',permissions:Object.freeze(['Local curated design guidance only; no connected apps or added permissions.']),defaultInstalled:true,defaultEnabled:true,trigger:visualPresentationTrigger,note:visualPresentationNote});
const visualExplanationsSkill=Object.freeze({id:'aimagic-visual-explanations',name:'Visual Explanations',description:'Draw grounded, accessible SVG charts and explanatory diagrams directly in chat.',toolkit:'aimagic',category:'Design',version:'1.0.0',permissions:Object.freeze(['Local curated visual guidance only; no added tools or permissions.']),defaultInstalled:true,defaultEnabled:true,trigger:/\b(?:svg|diagrams?|daigrams?|charts?|graphs?|schematics?|infographics?|timelines?|visuali[sz](?:e|ation))\b/i,note:'Choose the SVG-first path: a chart block for verified numeric series, flow-svg for static explanatory visuals, Mermaid only for a complex layout or an explicit Mermaid request. Do not output duplicate raw source. Use a clear focal point, labels, ample margins and semantic theme colors. Include units, dates and attributable sources for factual data; separate estimates from observed values; never invent missing data. If a dataset is unavailable or unverifiable, say so and do not fabricate a graph.'});
const SKILLS=Object.freeze([
 Object.freeze({id:'notion-notes',name:'Notion Notes',description:'Find, organize and publish clear notes in the right Notion page.',toolkit:'notion',category:'Notes',version:'1.0.0',permissions:Object.freeze(['Connected Notion search/read','Reviewed Notion page and block changes']),defaultInstalled:true,note:NOTION_BASE}),
 Object.freeze({id:'gmail-workflow',name:'Gmail Workflow',description:'Find relevant emails and prepare replies grounded in the right thread.',toolkit:'gmail',category:'Communication',version:'1.0.0',permissions:Object.freeze(['Connected Gmail search/read','Reviewed draft and send actions']),defaultInstalled:true,note:'Search narrowly by sender, subject or date; verify the exact thread and latest message before summarizing or drafting. Distinguish received, sent, and draft messages. Use only confirmed recipients and user-approved attachments. No send/reply without existing manual review, and do not describe a draft as sent. Report the verified outcome or uncertainty.'}),
 Object.freeze({id:'sheets-workflow',name:'Google Sheets Workflow',description:'Locate the correct spreadsheet and range before analyzing or updating rows.',toolkit:'googlesheets',category:'Productivity',version:'1.0.0',permissions:Object.freeze(['Connected Google Sheets search/read','Reviewed spreadsheet changes']),defaultInstalled:true,note:'Search spreadsheets by name, confirm the exact spreadsheet and tab, then read only relevant cell ranges. Preserve formulas, formatting and unrelated cells. Ask if multiple destination ranges match; use bounded, reviewed targeted updates and verify the resulting range. Do not claim a write succeeded without its receipt.'}),
 visualPresentationSkill,
 visualExplanationsSkill,
 ...anthropicSkills,
]);
const known=new Map(SKILLS.map(s=>[s.id,s]));
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=o=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&[null,Object.prototype].includes(Object.getPrototypeOf(o));
function intentText(text){
 if(typeof text!=='string'||!text.trim())return '';
 // The current user message is the only input. Ignore common quoted/excerpt
 // regions so pasted examples or retrieved content cannot select a skill.
 return text.slice(0,48000).replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g,' ').replace(/^\s*>.*$/gm,' ').replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d|\x60[^\x60\n]*\x60/g,' ').trim();
}
function skillMention(s,text) {
 if(s.toolkit==='notion')return /\bnotion\b/i.test(text);
 if(s.toolkit==='gmail')return /\b(?:gmail|google mail)\b/i.test(text);
 if(s.toolkit==='googlesheets')return /\b(?:google\s+sheets?|googlesheets)\b/i.test(text);
 const slug=s.id.replace(/^anthropic-/,'').replace(/-/g,' ');
 const name=s.name.split(/[^a-zA-Z0-9 ]/)[0].trim().toLowerCase();
 const normalized=text.toLowerCase().replace(/-/g,' ');
 const explicit=[slug,name].filter(Boolean).some(n=>normalized.includes(n+' skill')||normalized.includes('skill '+n));
 return s.trigger.test(text)||explicit;
}
function excluded(s,text) {
 const negative=/(?:\b(?:do not|don't|dont|never|avoid|without|exclude|skip|not|no)\b(?!\s+(?:only|just|necessarily)\b))\s+([^.;!?\n,]{1,100})/gi;
 for(const match of text.matchAll(negative)){
   const clause=match[1].split(/\b(?:but|instead|rather than|then|and use|and make|and create)\b/i)[0];
   // A negative design constraint about a PowerPoint template, a PDF layout,
   // or an illustrative document is not a request to disable that skill.
   // For document skills accept an explicit skill reference or a direct bare
   // format object, rather than any matching noun anywhere in the clause.
   if(s.category==='Documents'&&!/\bskills?\b/i.test(clause)){
     const phrase=clause.trim();
     const using=/^us(?:e|ing)\s+/i.test(phrase);
     // Use/using a particular file, template, code or source is an input
     // constraint. In contrast, bare "do not use PDF" (or PDF format) is
     // an explicit format opt-out. Preserve determiners to distinguish them.
     const object=using?phrase.replace(/^us(?:e|ing)\s+/i,''):phrase.replace(/^(?:(?:apply|applying|load|loading|enable|create|make|generate|export|produce|write|save)\s+)?(?:(?:an?|the|any)\s+)?/i,'');
     const format=s.trigger?.exec(object);
     if(!format||format.index!==0)continue;
     const suffix=object.slice(format[0].length);
     if(using?(/\bfiles?\b/i.test(format[0])||!/^\s*(?:format\s*)?$/i.test(suffix)):!/^\s*(?:(?:files?|format|presentation|slide deck|document|workbook|spreadsheet)\s*)?$/i.test(suffix))continue;
   }
   if(skillMention(s,clause))return true;
 }
 return false;
}
function allSkillsExcluded(text){return /\b(?:without (?:using )?(?:any )?|(?:do not|don't|dont|never) (?:use|apply|load|search for) (?:any )?|skip (?:all )?|no )skills?\b/i.test(text);}
function matches(s,text){
 if(excluded(s,text)||allSkillsExcluded(text))return false;
 if(s.id===visualExplanationsSkill.id){
   if(!skillMention(s,text)||wantsSvgSource(text)||wantsMermaidSource(text))return false;
   // Do not select design guidance for a definition, quoted sample, coding
   // task, or a separate document deliverable with its own format guidance.
   if(/^\s*(?:what (?:is|are|does)|define|meaning of|how does|summari[sz]e|translate|the following|quoted)\b/i.test(text)||/\b(?:pptx?|powerpoint|slide deck|pdf|docx|xlsx|spreadsheet|word document|program|script|function|parser|library)\b/i.test(text))return false;
   return /\b(?:draw|create|make|design|build|prepare|produce|generate|show|display|illustrate|visuali[sz]e|explain|give|use|plot|render|convert)\b/i.test(text)||/^\s*(?:a\s+)?(?:svg|diagram|daigram|chart|graph|schematic|infographic|timeline)\b/i.test(text);
 }
 if(s.toolkit==='aimagic'){
   // Only an explicit presentation deliverable, not explanations of PPTX,
   // parser/program requests or unrelated topic mentions.
   return skillMention(s,text)&&!/^\s*(?:what|why|when|where|how|define|explain|tell me about)\b/i.test(text)&&
     (/\b(?:create|make|design|build|prepare|produce|generate|export|download|give|turn|convert|save)\b/i.test(text)||/\b(?:pptx?|powerpoint|slide deck|presentation)\s*[.!]*$/i.test(text))&&
     !/\b(?:program|script|function|parser|library|utility|app)\b[^.!?]{0,80}\b(?:read|parse|open|process|convert|generate|create|write)\b/i.test(text);
 }
 if(s.toolkit==='anthropic'){
   if(!skillMention(s,text))return false;
   // Pure definitions/comparisons are ordinary knowledge, not requests to run a workflow.
   const fact=/^\s*(?:please\s+)?(?:what (?:is|are|does|was|were)|who (?:is|was)|why (?:is|are|does)|define|meaning of|explain|tell me about|difference between|how does)\b/i.test(text);
   const deliver=/\b(?:create|make|design|build|write|draft|prepare|produce|generate|export|download|format|edit|improve|polish|test|implement|troubleshoot|fix|review|analy[sz]e|compare|recommend|use)\b/i.test(text);
   if(fact&&!deliver)return false;
   if(s.category==='Documents'&&/\b(?:write|create|build|implement|design)\b[^.!?]{0,80}\b(?:program|script|function|parser|library|app|utility)\b[^.!?]{0,80}\b(?:read|parse|open|process|convert|generate|create|write)\b/i.test(text))return false;
   return true;
 }
 if(s.toolkit==='notion')return /\bnotion\b/i.test(text)&&!/^\s*(?:what is|define|meaning of|explain)\s+(?:the\s+)?notion\s+of\b/i.test(text)&&/\b(?:notion\s+(?:notes?|pages?|workspace|database|blocks?|app)|(?:in|on|to|from|into|my|our)\s+(?:my\s+|our\s+)?notion\b|(?:find|search|read|check|open|create|write|add|append|update|edit|make|organize|publish|list|summari[sz]e)\b[^.!?\n]{0,90}\bnotion\b)/i.test(text);
 if(s.toolkit==='gmail')return /\b(?:gmail|google mail)\b/i.test(text)&&/\b(?:my|our|inbox|emails?|threads?|drafts?|repl(?:y|ies)|send|check|find|search|read|open|review|summari[sz]e)\b/i.test(text)&&!/^\s*(?:what is|define|explain)\s+(?:the\s+)?gmail\b/i.test(text);
 return /\b(?:google\s+sheets?|googlesheets)\b/i.test(text)&&/\b(?:my|our|spreadsheet|cells?|rows?|range|tab|check|find|search|read|open|update|edit|add|count|analy[sz]e)\b/i.test(text)&&!/^\s*(?:what is|define|explain)\s+(?:the\s+)?google\s+sheets?\b/i.test(text);
}
function educationalNotes(text){
 const work=/\b(?:meeting|working session|standup|client|project|incident|task|call|release|product|team|sprint|customer|interview feedback)\s+(?:notes?|recap|summary)\b|\bnotes?\s+(?:on|about|for|of|from)\s+(?:the\s+)?(?:meeting|working session|standup|client|project|incident|task|call|release|team|sprint|customer)\b/i;
 if(work.test(text))return false;
 return /\b(?:study|education(?:al)?|learning notes|interview prep(?:aration)?|exam prep(?:aration)?|tutorial|coding problem|algorithm|data structures?|revision|teach|explain(?:ed)?|detailed\s+(?:[\w+#.-]+\s+){0,4}notes?|notes?\s+(?:on|about|for)\s+(?:[A-Z][\w+#.-]*|java|python|javascript|science|math|machine learning|programming))\b/i.test(text);
}
function noteFor(s,text){return s.note+(s.id==='notion-notes'&&educationalNotes(text)?STUDY:'');}
function createSkills({getAccount,isSignedIn,store}){
 function account(){const id=isSignedIn()&&getAccount();return typeof id==='string'&&id?crypto.createHash('sha256').update('flow-skills-v1:'+id).digest('hex'):'';}
 function states(key){const saved=store.read(key);return plain(saved)?saved:{};}
 function state(s,saved){const v=own(saved,s.id)&&plain(saved[s.id])?saved[s.id]:null; const installed=v&&typeof v.installed==='boolean'?v.installed:s.defaultInstalled;return {installed,enabled:installed&&(v&&typeof v.enabled==='boolean'?v.enabled:(s.defaultEnabled??true))};}
 function view(saved){return SKILLS.map(({note,trigger,...s})=>({...s,...state(s,saved)}));}
 function list(){const key=account();if(!key)return {ok:false,error:'Sign in to manage skills.'};try{return {ok:true,skills:view(states(key))};}catch{return {ok:false,error:'Could not read skill preferences.'};}}
 function set(p){
  const key=account();if(!key)return {ok:false,error:'Sign in to manage skills.'};
  if(!plain(p)||!known.has(p.id)||!Object.keys(p).every(k=>['id','installed','enabled'].includes(k))||(!own(p,'installed')&&!own(p,'enabled'))||['installed','enabled'].some(k=>own(p,k)&&typeof p[k]!=='boolean'))return {ok:false,error:'Invalid skill preference.'};
  try{const saved=states(key),s=known.get(p.id),before=state(s,saved);
    const installed=own(p,'installed')?p.installed:before.installed;
    if(!installed&&p.enabled===true)return {ok:false,error:'Install the skill before enabling it.'};
    const enabled=installed&&(own(p,'enabled')?p.enabled:own(p,'installed')&&!before.installed?true:before.enabled);
    const next=Object.fromEntries(SKILLS.filter(s=>own(saved,s.id)).map(s=>[s.id,state(s,saved)]));next[p.id]={installed,enabled};
    store.write(key,next);return {ok:true,skills:view(next)};
  }catch{return {ok:false,error:'Could not save skill preferences.'};}
 }
 function select(text){const key=account();if(!key)return [];try{const t=intentText(text),saved=states(key);return SKILLS.filter(s=>state(s,saved).enabled&&matches(s,t)).map(s=>({id:s.id,name:s.name,toolkit:s.toolkit,note:noteFor(s,t)}));}catch{return [];}}
 function systemNoteDetails(text, mandatoryNotionNote='',appOnly=false){
   const active=select(text).filter(s=>!appOnly||!['anthropic','aimagic'].includes(s.toolkit));
   const entries=active.map(s=>({id:s.id,name:s.name,fragment:'Curated workflow ('+s.name+'), guidance only; existing scope and review always apply. '+s.note}));
   const fallback=mandatoryNotionNote&&!active.some(s=>s.id==='notion-notes')&&matches(SKILLS[0],intentText(text))?mandatoryNotionNote:'';
   return {text:[...entries.map(s=>s.fragment),fallback].filter(Boolean).join('\n\n'),entries};
 }
 function systemNote(...args){return systemNoteDetails(...args).text;}
 function guidanceDetails(text,format,{mode='chat'}={}){
   const key=account();if(!key)return {text:'',entries:[]};
   try{
     const saved=states(key),t=intentText(text),entries=[];
     let size=0;
     const guidanceSkills=[visualPresentationSkill,...(format||mode!=='chat'?[]:[visualExplanationsSkill]),...anthropicSkills];
     for(const s of guidanceSkills.filter(s=>state(s,saved).enabled&&
       (format&&s.category==='Documents'?(s.id==='anthropic-'+format||(format==='pptx'&&s.id===visualPresentationSkill.id))&&!excluded(s,t)&&!allSkillsExcluded(t):matches(s,t)))
       .sort((a,b)=>Number(b.id==='anthropic-'+format||b.id===visualPresentationSkill.id)-Number(a.id==='anthropic-'+format||a.id===visualPresentationSkill.id)).slice(0,5)){
       const fragment=s.name+' guidance: '+s.note;
       if(size+fragment.length+(entries.length?1:0)>3500)break;
       entries.push({id:s.id,name:s.name,fragment});size+=fragment.length+1;
     }
     return {text:entries.map(s=>s.fragment).join('\n'),entries};
   }catch{return {text:'',entries:[]};}
 }
 function guidance(...args){return guidanceDetails(...args).text;}
 function catalogNote(text){
   const t=intentText(text);
   if(!/\b(?:what|which|list|show|tell me|available|enabled|installed|disabled)\b[^.!?\n]{0,100}\bskills?\b|\bskills?\s+(?:are|do i have|available|enabled|installed|disabled)\b/i.test(t))return '';
   const result=list();if(!result.ok)return 'Skill settings unavailable. Do not guess what is enabled.';
   return result.skills.map(s=>s.name+' ('+(!s.installed?'not installed':s.enabled?'enabled':'disabled')+')').join('; ')+'. Skills provide guidance only; enable or disable them in Skills settings.';
 }
 function voiceHint(text,{toolkit,discoveredToolkit}={}){
   const active=select(text).filter(s=>s.toolkit!=='aimagic'&&(!toolkit||s.toolkit===toolkit));
   // A generic inbox request does not itself establish Gmail. Add this local
   // workflow only after the native adapter returned an exact Gmail schema.
   const t=intentText(text),gmail=known.get('gmail-workflow'),key=account();
   if(key&&discoveredToolkit==='gmail'&&(!toolkit||toolkit==='gmail')&&!active.some(s=>s.id===gmail.id)&&!allSkillsExcluded(t)&&!excluded(gmail,t)&&
      /\b(?:my|our|the)\s+(?:recent\s+)?(?:e-?mails?|inbox|mail|drafts?)\b/i.test(t)&&/\b(?:check|read|review|fetch|find|search|summari[sz]e|show|look|send|draft|reply)\b/i.test(t)&&
      !/\b(?:outlook|microsoft (?:mail|exchange)|yahoo mail|proton ?mail)\b/i.test(t)){
     try{if(state(gmail,states(key)).enabled)active.push({id:gmail.id,name:gmail.name,toolkit:gmail.toolkit,note:gmail.note});}catch{}
   }
   return active.length?active.map(s=>({id:s.id,guidance:s.note})):undefined;
 }
 return {list,set,select,systemNote,systemNoteDetails,voiceHint,guidance,guidanceDetails,catalogNote};
}
// Track only curated fragments that were selected by this request's registry
// and actually included in a model-bound instruction. Never inspect generated
// text, retrieved content or skill names alone as evidence of use.
function createSkillReceiptTracker(onApplied){
 const candidates=new Map(),emitted=new Set();
 function remember(details){
   for(const row of details?.entries||[])if(known.has(row.id)&&typeof row.fragment==='string'&&row.fragment)candidates.set(row.id+'\0'+row.fragment,row);
   return details?.text||'';
 }
 function observe(systemInstruction){
   if(typeof systemInstruction!=='string')return;
   for(const row of candidates.values())if(!emitted.has(row.id)&&systemInstruction.includes(row.fragment)){
     emitted.add(row.id);onApplied(row.id,known.get(row.id).name);
   }
 }
 return {remember,observe};
}
const skillActivityName=id=>known.get(id)?.name;
module.exports={createSkills,createSkillReceiptTracker,skillActivityName};
