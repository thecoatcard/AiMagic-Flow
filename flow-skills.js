'use strict';

// Curated, static workflow guidance only. Installation cannot grant a tool,
// change a system permission, authorize a read/write, or load executable code.
const {createHash}=require('node:crypto');
const {validateManifest,capabilityAvailable,knownRoles}=require('./flow-skill-manifest');
const {createCustomSkills,asSkill,ID:CUSTOM_ID}=require('./flow-custom-skills');
const NOTION_BASE='Resolve the exact destination with a focused named search; if no unique parent is specified or identifiable, ask for one parent/page. Discover exact actions and verified schemas rather than guessing IDs or properties. Read only the intended page/blocks. For writing, plan the requested sections, create one titled page after review, reuse its confirmed ID, and append in non-overlapping ordered batches (argument JSON below 8 KiB, at most 95 children per batch, text items at most 1,900 characters). Use native headings 1–3, structured paragraphs, lists, and labeled code blocks when helpful. Keep review requirements intact. Never recreate or repeat already confirmed content; stop at declined/failed/unknown writes and report confirmed and remaining sections. Verify the exact destination and receipt, including returned page ID/link when available.';
const STUDY=' For explicitly requested educational/study/interview notes, explain foundations before advanced concepts, use a practical example, define unfamiliar terms, and add useful comparisons, misconceptions, or revision questions. For coding problems, compare brute force, improved and optimized approaches only if meaningful; include complexity, a dry run, and the requested language. Match requested length and depth; do not turn ordinary meeting/task notes into a textbook or invent source facts.';
const {anthropicSkills}=require('./anthropic-skills');
const {generalSkills}=require('./flow-general-skills');
const {wantsSvgSource,wantsMermaidSource}=require('./svg-source-intent');
const {VISUAL_FORMAT_GUIDANCE}=require('./flow-visual-format-guide');
const visualPresentationTrigger=/\b(?:pptx?|powerpoint|slide deck|presentation)\b/i;
const visualPresentationNote=(()=>{
 try{return require('node:fs').readFileSync(require('node:path').join(__dirname,'document-skills','aimagic','visual-presentation','SKILL.md'),'utf8').split('## Guidance')[1].trim();}
 catch{return 'Design a readable presentation for the requested audience with a coherent topic- and audience-appropriate theme that honors the user palette, concise content, meaningful editable shapes and grounded claims. Use only the validated local schema.';}
})();
const visualPresentationSkill=Object.freeze({format:'pptx',id:'aimagic-visual-presentation',name:'Visual Presentation',description:'Plan an editable visual slide deck with a matching in-chat preview.',toolkit:'aimagic',category:'Documents',version:'1.1.0',permissions:Object.freeze(['Local curated design guidance only; no connected apps or added permissions.']),defaultInstalled:true,defaultEnabled:true,trigger:visualPresentationTrigger,note:visualPresentationNote});
const visualExplanationsSkill=Object.freeze({id:'aimagic-visual-explanations',name:'Visual Explanations',description:'Draw grounded, accessible SVG charts and explanatory diagrams directly in chat.',toolkit:'aimagic',category:'Design',version:'1.1.0',permissions:Object.freeze(['Local curated visual guidance only; no added tools or permissions.']),defaultInstalled:true,defaultEnabled:true,trigger:/\b(?:svg|diagrams?|daigrams?|charts?|graphs?|schematics?|infographics?|timelines?|visuali[sz](?:e|ation))\b/i,note:VISUAL_FORMAT_GUIDANCE});
// Native file types already supported by the runtime now have matched
// optional skills. These guidance records never introduce a format or action.
function localFileSkill(format,name,description,trigger,note){
 return Object.freeze({format,id:'aimagic-'+format+'-file',name,description,toolkit:'aimagic',category:'Documents',version:'1.0.0',
   permissions:Object.freeze(['Local curated file guidance only; no connected apps or added permissions.']),defaultInstalled:true,defaultEnabled:true,trigger,note});
}
const localFileSkills=Object.freeze([
 localFileSkill('csv','Delimited Data CSV','Create a clean interoperable tabular data export.',/\bcsv\b|\bcomma[ -]separated (?:file|values|data)\b/i,
  'Use one consistent table with unique meaningful headers and exact column counts. Preserve raw values, units, dates, leading zeros and missing-value meaning; choose explicit consistent types and rows, avoid invented records or totals. No formulas, formatting, embedded charts or additional sheets in CSV. Produce literal data and let the exporter escape fields and spreadsheet injection risks.'),
 localFileSkill('txt','Plain Text TXT','Create complete readable plain-text documents.',/\btxt\b|\bplain[ -]text (?:file|document|export)\b|\btext file\b/i,
  'Deliver the complete requested text. Match the intended reader and purpose with descriptive headings, manageable sections, plain lists and literal code where appropriate. Preserve Unicode, names, line breaks and logical order. No rich styling, embedded charts or hidden metadata; a text file should remain useful outside chat.'),
 localFileSkill('json','Structured Data JSON','Create validated machine-readable data exports.',/\bjson\b/i,
  'Define a stable data structure from the user request, with meaningful keys, explicit value types, consistent records and no duplicate fields. Preserve precision, use null only for genuinely unknown values, and retain source identifiers where authorized. Use valid JSON data only, no comments, executable code, secret metadata or remote references. Check completeness and schema consistency.')
]);
const evidenceSkill=Object.freeze({id:'aimagic-research-evidence',name:'Research and Evidence',description:'Ground research and multi-source deliverables in verified, attributable evidence.',toolkit:'aimagic',category:'Research',version:'1.0.0',permissions:Object.freeze(['Guidance only. Use existing authorized public or connected sources; no added access.']),defaultInstalled:true,defaultEnabled:true,
 trigger:/\b(?:research|fact[ -]?check|verify (?:each|claims?|dates?|figures?|facts?|sources?|information|the release date)|compare (?:the )?sources?|cite (?:reliable |official )?(?:sources?|links?|urls?)|latest (?:news|release|statistics|data))\b/i,
 note:'Define the research question, date and scope. Retrieve relevant attributable evidence via available authorized routes, compare sources or records by identifiers, separate independent verification from reported metadata and excerpts, and state disagreements, exclusions or gaps. Synthesize findings for the audience; preserve exact dates, units, source labels and URLs supplied by tools. Never invent missing evidence or transmit private records to public search.'});
const SKILLS=Object.freeze([
 Object.freeze({id:'notion-notes',name:'Notion Notes',description:'Find, organize and publish clear notes in the right Notion page.',toolkit:'notion',category:'Notes',version:'1.1.0',permissions:Object.freeze(['Connected Notion search/read','Reviewed Notion page and block changes']),defaultInstalled:true,note:NOTION_BASE}),
 Object.freeze({id:'gmail-workflow',name:'Gmail Workflow',description:'Find relevant emails and prepare replies grounded in the right thread.',toolkit:'gmail',category:'Communication',version:'1.1.0',permissions:Object.freeze(['Connected Gmail search/read','Reviewed draft and send actions']),defaultInstalled:true,note:'Search within the stated sender, subject, date, count and mailbox constraints; verify message identity, intended thread and latest relevant contents. Separate receipts, substantive updates and drafts; extract precise sender, date, role, stated deadline and action. If comparing records match verified identifiers and attributes, not company names alone. Honor read-only and no-send constraints. No send/reply without required review; do not describe a draft as sent.'}),
 Object.freeze({id:'sheets-workflow',name:'Google Sheets Workflow',description:'Locate the correct spreadsheet and range before analyzing or updating rows.',toolkit:'googlesheets',category:'Productivity',version:'1.1.0',permissions:Object.freeze(['Connected Google Sheets search/read','Reviewed spreadsheet changes']),defaultInstalled:true,note:'Search by exact spreadsheet name, confirm spreadsheet ID and tab, and read only the relevant header and ranges. Interpret column types, units, dates and computed values; match records by verified keys and disclose duplicates, missing or ambiguous matches. Preserve formulas, formatting and unrelated cells. Honor read-only constraints; any permitted write is bounded, reviewed as required, and confirmed against the resulting range and receipt.'}),
 visualPresentationSkill,
 visualExplanationsSkill,
 ...localFileSkills,
 evidenceSkill,
 ...anthropicSkills,
 ...generalSkills,
]);
const known=new Map(SKILLS.map(s=>[s.id,s]));
const manifests=validateManifest(SKILLS,require('./flow-skill-manifest.json'));
const trustedDetails=new WeakMap();
function details(text,entries,unavailable=[],context){const result=Object.freeze({text,entries:Object.freeze(entries.map(e=>Object.freeze({...e,revision:manifests.get(e.id)?.revision??e.revision,digest:manifests.get(e.id)?.digest??e.digest}))),unavailable:Object.freeze(unavailable)});if(context)trustedDetails.set(result,Object.freeze(context));return result;}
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
 return !!s.trigger?.test(text)||explicitSkill(s,text);
}
function explicitSkill(s,text){
 const slug=s.id.replace(/^(?:anthropic|aimagic)-/,'').replace(/-/g,' ');
 const name=s.name.split(/[^a-zA-Z0-9 ]/)[0].trim().toLowerCase();
 const normalized=text.toLowerCase().replace(/-/g,' ');
 return [slug,name,s.format].filter(Boolean).some(n=>normalized.includes(n+' skill')||normalized.includes('skill '+n));
}
function inputOnlyDocument(s,text){
 if(s.category!=='Documents'||!s.trigger||explicitSkill(s,text))return false;
 const hits=[...text.matchAll(new RegExp(s.trigger.source,'gi'))];
 if(!hits.length)return false;
 return hits.every(m=>{
   const before=text.slice(Math.max(0,m.index-70),m.index).split(/[.;!?\n]/).at(-1);
   const after=text.slice(m.index+m[0].length,m.index+m[0].length+90);
   // Transform an existing source into another deliverable. The source cue
   // must have a specific destination format after it, not just a file word.
   const transform=/\b(?:convert|transform|turn|export|save)\b/i.test(before);
   if(transform&&/^\s*(?:file|document|workbook|spreadsheet|deck|data)?\s*(?:into|as|to|in)\s+(?:(?:a|an|the|editable|downloadable)\s+){0,4}(?:pdf|docx|word document|pptx?|powerpoint|slide deck|presentation|xlsx|excel|csv|txt|text file|json)\b/i.test(after))return true;
   // A named transform destination is an output even if the earlier clause
   // also describes the source or attachment.
   if(/\b(?:convert|transform|turn|export|save)\b[^.;!?\n]{0,60}\b(?:into|as|to|in)\s+(?:(?:a|an|the|editable|downloadable)\s+){0,4}$/i.test(before))return false;
   const cues=[...before.matchAll(/\b(from|based on|using|read|open|extract|summari[sz]e|review|analy[sz]e|inspect|attach(?:ed)?|source|input|create|make|prepare|produce|generate|export|save|download|edit|improve|revise|write|as|in|into)\b/gi)];
   const latest=cues.at(-1);
   if(latest&&/^(?:from|based on|using|read|open|extract|summari[sz]e|review|analy[sz]e|inspect|attach(?:ed)?|source|input)$/i.test(latest[0])&&before.length-latest.index<=40)return true;
   // "Use my Excel spreadsheet to create a PDF" describes an input.
   return /\buse\b[^.;!?\n]{0,24}$/i.test(before)&&/^\s*(?:as (?:an? |the )?(?:input|source)|to (?:create|make|prepare|produce|export|generate)|and then (?:create|make|prepare|produce|export))/i.test(after);
 });
}
const verifiedToolkit=(s,text,list)=>{
 // Host-provided verified tool schema context, never data or a guessed app.
 if(!Array.isArray(list)||!list.includes(s.toolkit))return false;
 return s.toolkit==='googlesheets'&&/\b(?:spreadsheet|tracker|sheet|tab)\b/i.test(text)&&/\b(?:compare|check|read|inspect|find|search|look|match|count|analy[sz]e|summari[sz]e|retrieve)\b/i.test(text);
};
function excluded(s,text) {
 const negative=/(?:\b(?:do not|don't|dont|never|avoid|without|exclude|skip|not|no)\b(?!\s+(?:only|just|necessarily)\b))\s+([^.;!?\n,]{1,100})/gi;
 for(const match of text.matchAll(negative)){
   const clause=match[1].split(/\b(?:but|instead|rather than|then|and use|and make|and create)\b/i)[0];
   // Negative writes are scope restrictions, not an opt-out of the app's
   // read workflow. Explicit no-use/read/skill requests still exclude it.
   if(['notion','gmail','googlesheets'].includes(s.toolkit)&&/^(?:send|reply|draft|write|update|edit|change|modify|delete|alter|append|create|publish|post|add)\b/i.test(clause.trim())&&!/\bskills?\b/i.test(clause))continue;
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
function matches(s,text,{verifiedToolkits=[]}={}){
 if(excluded(s,text)||allSkillsExcluded(text)||inputOnlyDocument(s,text))return false;
 if(verifiedToolkit(s,text,verifiedToolkits)&&/\b(?:do not|don't|dont|never|avoid|without)\s+(?:use|read|access|retrieve|search|open|look at|check)\b[^.;!?\n]{0,50}\b(?:spreadsheet|sheet|tracker)\b/i.test(text))return false;
 if(generalSkills.includes(s))return explicitSkill(s,text);
 if(s.id===evidenceSkill.id)return skillMention(s,text)&&!/^(?:what is|define|meaning of)\b/i.test(text);
 if(localFileSkills.includes(s))return (skillMention(s,text)||explicitSkill(s,text))&&(/\b(?:create|make|write|export|generate|save|download|prepare|produce|convert|give|deliver|build)\b/i.test(text)||/\b(?:csv|txt|json)\s+file\s*[.!]*$/i.test(text)||explicitSkill(s,text))&&!/\b(?:write|create|build|implement|design)\b[^.!?]{0,80}\b(?:program|script|function|parser|library|app|utility)\b[^.!?]{0,80}\b(?:read|parse|open|process|convert|generate|create|write)\b/i.test(text)&&!/^(?:what is|define|meaning of|explain how)\b/i.test(text);
 if(s.id===visualExplanationsSkill.id){
   if(!skillMention(s,text)||wantsSvgSource(text)||wantsMermaidSource(text))return false;
   // Do not select design guidance for a definition, quoted sample, coding
   // task, or a separate document deliverable with its own format guidance.
   // Allow input-only document references (e.g. explaining a PDF with a diagram).
   const docSkillIds=new Set(['anthropic-pdf','anthropic-docx','anthropic-pptx','anthropic-xlsx','aimagic-visual-presentation']);
   const docSkills=[...SKILLS.filter(d=>docSkillIds.has(d.id)),{id:'aimagic-spreadsheet-ref',name:'Spreadsheet',category:'Documents',trigger:/\bspreadsheet\b/i}];
   const hasOutputDoc=docSkills.some(d=>d.trigger?.test(text)&&!inputOnlyDocument(d,text));
   if(/^\s*(?:what (?:is|are|does)|define|meaning of|how does|summari[sz]e|translate|the following|quoted)\b/i.test(text)||hasOutputDoc||/\b(?:program|script|function|parser|library)\b/i.test(text))return false;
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
 if(s.toolkit==='gmail')return /\b(?:gmail|google mail)\b/i.test(text)&&/\b(?:my|our|inbox|emails?|threads?|drafts?|repl(?:y|ies)|send|check|find|search|read|open|review|summari[sz]e|compare|match|retrieve|look)\b/i.test(text)&&!/^\s*(?:what is|define|explain)\s+(?:the\s+)?gmail\b/i.test(text);
 return (verifiedToolkit(s,text,verifiedToolkits)||/\b(?:google\s+sheets?|googlesheets)\b/i.test(text)&&/\b(?:my|our|spreadsheet|cells?|rows?|range|tab|check|find|search|read|open|update|edit|add|count|analy[sz]e|compare|match|retrieve|look)\b/i.test(text))&&!/^\s*(?:what is|define|explain)\s+(?:the\s+)?google\s+sheets?\b/i.test(text);
}
 // Model selection is advisory; only exact known catalog IDs survive.
function selectedIds(value,knownIds=known){
 if(value===undefined)return null;
 if(!Array.isArray(value)||value.length>4||value.some(id=>typeof id!=='string'||!knownIds.has(id))||new Set(value).size!==value.length)return new Set();
 return new Set(value);
}
function selectedMatch(s,text,options){
 const ids=selectedIds(options.selectedSkillIds,options.knownIds);
 if(ids===null)return matches(s,text,options);
 if(allSkillsExcluded(text)||excluded(s,text)||inputOnlyDocument(s,text))return false;
 // The model cannot select a native output format merely mentioned in input.
 const nativeFormat=s.format||(s.toolkit==='anthropic'&&s.category==='Documents'?s.id.slice('anthropic-'.length):null);
 if(nativeFormat&&nativeFormat!==options.format)return explicitSkill(s,text);
 if(s.id===visualPresentationSkill.id&&options.format!=='pptx')return explicitSkill(s,text);
 if(s===visualExplanationsSkill&&(options.format||options.mode==='quick'||wantsSvgSource(text)||wantsMermaidSource(text)))return false;
 return explicitSkill(s,text)||ids.has(s.id);
}
function educationalNotes(text){
 const work=/\b(?:meeting|working session|standup|client|project|incident|task|call|release|product|team|sprint|customer|interview feedback)\s+(?:notes?|recap|summary)\b|\bnotes?\s+(?:on|about|for|of|from)\s+(?:the\s+)?(?:meeting|working session|standup|client|project|incident|task|call|release|team|sprint|customer)\b/i;
 if(work.test(text))return false;
 return /\b(?:study|education(?:al)?|learning notes|interview prep(?:aration)?|exam prep(?:aration)?|tutorial|coding problem|algorithm|data structures?|revision|teach|explain(?:ed)?|detailed\s+(?:[\w+#.-]+\s+){0,4}notes?|notes?\s+(?:on|about|for)\s+(?:[A-Z][\w+#.-]*|java|python|javascript|science|math|machine learning|programming))\b/i.test(text);
}
function noteFor(s,text){return s.note+(s.id==='notion-notes'&&educationalNotes(text)?STUDY:'');}
function createSkills({session,store,customStore=null,capabilities=()=>null}={}){
 if(!session||typeof session.capture!=='function'||typeof session.isCurrent!=='function'||!store||typeof store.read!=='function')throw Error('Verified owner skill store required.');
 const custom=customStore?createCustomSkills({session,store:customStore,knownNames:SKILLS.map(s=>s.name)}):null;
 const customSnapshot=lease=>custom?custom.load(lease):{skills:[],drafts:[]};
 const inventory=lease=>[...customSnapshot(lease).skills.map(asSkill),...SKILLS];
 const matchOptions=(items,options)=>({...options,knownIds:new Map(items.map(s=>[s.id,s]))});
 const detailsContext=(lease,mode,stage)=>({mode,stage,isCurrent:()=>session.isCurrent(lease),verifyCustom:row=>!!custom&&custom.verify(lease,row)});
 function account(){const lease=session.capture();return lease&&session.isCurrent(lease)===true?lease:null;}
 function states(lease){if(!session.isCurrent(lease))throw Error('Skill owner changed');const saved=store.read(lease);if(!session.isCurrent(lease))throw Error('Skill owner changed');return plain(saved)?saved:{};}
 function snapshot(lease,options={}){
  const mode=options.mode||'chat',stage=options.stage||'execution',raw=capabilities(lease,{...options,mode,stage});
  if(!plain(raw)||raw.version!==1||raw.ownerRevision!==lease.epoch||typeof raw.policyVersion!=='string'||!raw.policyVersion||raw.policyVersion.length>100||!Array.isArray(raw.roles)||raw.roles.some(r=>!knownRoles.includes(r))||!session.isCurrent(lease))return {roles:[],mode,stage};
  return {roles:[...new Set(raw.roles)],mode,stage};
 }
 function compatible(s,scope){return s.custom===true?['chat','voice','quick'].includes(scope.mode)&&['planning','execution','synthesis'].includes(scope.stage):capabilityAvailable(manifests.get(s.id),scope);}
 function state(s,saved){if(s.custom)return {installed:true,enabled:s.enabled===true};const v=own(saved,s.id)&&plain(saved[s.id])?saved[s.id]:null; const installed=v&&typeof v.installed==='boolean'?v.installed:s.defaultInstalled;return {installed,enabled:installed&&(v&&typeof v.enabled==='boolean'?v.enabled:(s.defaultEnabled??true))};}
 function view(saved,items=SKILLS){return items.map(({note,trigger,format,...s})=>({...s,...state(s,saved),compatible:s.custom===true||manifests.has(s.id),...(manifests.has(s.id)&&{manifestVersion:1,manifestRevision:manifests.get(s.id).revision,requiredRoles:manifests.get(s.id).anyRoles})}));}
 function list(ownerRevision){const key=account();if(!key||ownerRevision!==key.epoch)return {ok:false,error:'Sign in to manage skills.'};try{const v=customSnapshot(key);return {ok:true,skills:view(states(key),[...v.skills.map(asSkill),...SKILLS]),...(custom&&{drafts:v.drafts})};}catch{return {ok:false,error:'Could not read skill preferences.'};}}
 function set(p,ownerRevision){
  const key=account();if(!key||ownerRevision!==key.epoch)return {ok:false,error:'Sign in to manage skills.'};
  if(custom&&plain(p)&&CUSTOM_ID.test(p.id??'')){try{custom.set(key,p);return list(ownerRevision);}catch(error){return {ok:false,error:String(error.message).slice(0,250)};}}
  if(!plain(p)||!known.has(p.id)||!manifests.has(p.id)||!Object.keys(p).every(k=>['id','installed','enabled'].includes(k))||(!own(p,'installed')&&!own(p,'enabled'))||['installed','enabled'].some(k=>own(p,k)&&typeof p[k]!=='boolean'))return {ok:false,error:'Invalid skill preference.'};
  try{const saved=states(key),s=known.get(p.id),before=state(s,saved);
    const installed=own(p,'installed')?p.installed:before.installed;
    if(!installed&&p.enabled===true)return {ok:false,error:'Install the skill before enabling it.'};
    const enabled=installed&&(own(p,'enabled')?p.enabled:own(p,'installed')&&!before.installed?true:before.enabled);
    const next=Object.fromEntries(SKILLS.filter(s=>own(saved,s.id)).map(s=>[s.id,state(s,saved)]));next[p.id]={installed,enabled};
    if(!session.isCurrent(key))throw Error("Skill owner changed");store.write(key,next);if(!session.isCurrent(key))throw Error("Skill owner changed");return list(ownerRevision);
  }catch{return {ok:false,error:'Could not save skill preferences.'};}
 }
 function select(text,options={}){const key=account();if(!key)return [];try{const t=intentText(text),saved=states(key),scope=snapshot(key,options),items=inventory(key),matching=matchOptions(items,options);return items.filter(s=>state(s,saved).enabled&&compatible(s,scope)&&selectedMatch(s,t,matching)).map(s=>({id:s.id,name:s.name,toolkit:s.toolkit,note:noteFor(s,t),...(s.custom&&{revision:String(s.revision),digest:s.digest})}));}catch{return [];}}
 // Expose descriptors, not arbitrary prompts or capabilities, to a trusted host selector.
 function semanticCandidates(options={}){
  const key=account();if(!key)return [];
  try{const saved=states(key),scope=snapshot(key,options);const rows=inventory(key).filter(s=>state(s,saved).enabled&&compatible(s,scope)).map(s=>Object.freeze({id:s.id,name:s.name,description:s.description,category:s.category,...(s.format&&{format:s.format})}));return session.isCurrent(key)?rows.slice(0,64):[];}catch{return [];}
 }
 function systemNoteDetails(text, mandatoryNotionNote='',appOnly=false,options={}){
   const lease=account();if(!lease)return {text:'',entries:[],unavailable:[]};
   const active=select(text,options).filter(s=>!appOnly||!['anthropic','aimagic'].includes(s.toolkit));
   const synthesisNotes={
     'notion-notes':'Organize the supplied verified page evidence into a self-contained explanation or requested document. Preserve the stated page identity and scope, distinguish confirmed decisions and follow-ups from assumptions.',
     'gmail-workflow':'Use only the supplied verified bounded message evidence. Preserve sender, date, exact subject and stated deadlines; separate receipts, substantive updates and drafts. Match actual identifiers/attributes, never company names alone.',
     'sheets-workflow':'Use only the supplied verified spreadsheet identity, relevant header and range values. Preserve data types, dates, units and precision; match by verified keys, disclose duplicates, missing or ambiguous rows and check totals.'
   };
   const entries=active.map(s=>({id:s.id,name:s.name,...(s.digest&&{revision:s.revision,digest:s.digest}),fragment:'Curated workflow ('+s.name+'), guidance only; existing scope and review always apply. '+(options.stage==='synthesis'&&synthesisNotes[s.id]?synthesisNotes[s.id]+' Do not request more app reads or writes in this tool-free synthesis stage.':s.note)}));
   const fallback=options.stage!=='synthesis'&&mandatoryNotionNote&&!active.some(s=>s.id==='notion-notes')&&matches(SKILLS[0],intentText(text))?mandatoryNotionNote:'';
   return details([...entries.map(s=>s.fragment),fallback].filter(Boolean).join('\n\n'),entries,[],detailsContext(lease,options.mode||'chat',options.stage||'execution'));
 }
 function systemNote(...args){return systemNoteDetails(...args).text;}
 function guidanceDetails(text,format,{mode='chat',stage='execution',verifiedToolkits=[],selectedSkillIds}={}){
   const key=account();if(!key)return {text:'',entries:[]};
   try{
     const saved=states(key),t=intentText(text),entries=[],unavailable=[],scope=snapshot(key,{mode,stage,format,verifiedToolkits}),items=inventory(key),customItems=items.filter(s=>s.custom);
     let size=0;
     const required=s=>!!format&&(s.format===format||s.id==='anthropic-'+format);
     const matchingOptions=matchOptions(items,{mode,stage,format,verifiedToolkits,selectedSkillIds});
     // Keep the established 3.5 KiB curated budget. Explicit semantic custom
     // companions get a small bounded allowance alongside the required renderer.
     const customSelected=format&&Array.isArray(selectedSkillIds)&&customItems.some(s=>selectedSkillIds.includes(s.id)&&state(s,saved).enabled);
     const guidanceBudget=customSelected?4300:3500;
     const supportingIds=new Set([...customItems.map(s=>s.id),...generalSkills.map(s=>s.id),'anthropic-doc-coauthoring','anthropic-internal-comms','anthropic-discernment-nudge','anthropic-theme-factory','anthropic-brand-guidelines','anthropic-canvas-design',evidenceSkill.id]);
     const guidanceSkills=[visualPresentationSkill,...(format||mode==='quick'?[]:[visualExplanationsSkill]),...localFileSkills,evidenceSkill,...anthropicSkills,...generalSkills,...customItems];
     const candidates=guidanceSkills.filter(s=>{
       if(!state(s,saved).enabled||excluded(s,t)||allSkillsExcluded(t))return false;
       if(!compatible(s,scope)){if(required(s)||selectedMatch(s,t,matchingOptions))unavailable.push(s.id);return false;}
       if(!format)return selectedMatch(s,t,matchingOptions);
       if(required(s))return true;
       if((s.category==='Documents'&&!generalSkills.includes(s))||!supportingIds.has(s.id))return false;
       // Only explicitly matched supporting guidance for this output.
       if(['anthropic-brand-guidelines','anthropic-theme-factory','anthropic-canvas-design'].includes(s.id)&&!['pdf','docx','pptx','xlsx'].includes(format))return false;
       return selectedMatch(s,t,matchingOptions);
     }).sort((a,b)=>{
       const priority=s=>(required(s)?100:0)+(explicitSkill(s,t)?20:0)+(s.id===evidenceSkill.id?12:0)+(['anthropic-brand-guidelines','anthropic-theme-factory'].includes(s.id)?8:0)+(['anthropic-doc-coauthoring','anthropic-internal-comms'].includes(s.id)?5:0);
       return priority(b)-priority(a);
     });
     for(const s of candidates){
       // Main chat already carries the canonical format schema. The visual
       // method adds no duplicate schema or unsupported alternate renderer.
       const note=s===visualExplanationsSkill?'Follow the mandatory SVG-FIRST VISUAL ROUTING contract exactly. Choose a chart for actual numeric data, native bounded graph JSON for directed relationships, or safe XML for spatial/cyclic visuals or supported explicit colors. Design around one meaningful explanation with legible labels, sufficient margins, useful semantic colors and grounded data. Avoid duplicate source; provide a concise text explanation.':s.note;
       const fragment=s.name+' guidance: '+note;
       const bytes=Buffer.byteLength(fragment,'utf8')+(entries.length?1:0);
       if(size+bytes>guidanceBudget)continue;
       entries.push({id:s.id,name:s.name,fragment,...(s.custom&&{revision:String(s.revision),digest:s.digest})});size+=bytes;
       if(entries.length===5)break;
     }
     return details(entries.map(s=>s.fragment).join('\n'),entries,unavailable,detailsContext(key,mode,stage));
   }catch{return {text:'',entries:[]};}
 }
 function guidance(...args){return guidanceDetails(...args).text;}
 function catalogNote(text){
   const t=intentText(text);
   if(!/\b(?:what|which|list|show|tell me|available|enabled|installed|disabled)\b[^.!?\n]{0,100}\bskills?\b|\bskills?\s+(?:are|do i have|available|enabled|installed|disabled)\b/i.test(t))return '';
   const lease=account(),result=lease?list(lease.epoch):{ok:false};if(!result.ok)return 'Skill settings unavailable. Do not guess what is enabled.';
   return result.skills.map(s=>s.name+' ('+(!s.installed?'not installed':s.enabled?'enabled':'disabled')+')').join('; ')+'. Skills provide guidance only; enable or disable them in Skills settings.';
 }
 function voiceHint(text,{toolkit,discoveredToolkit,selectedSkillIds}={}){
   const active=select(text,{mode:'voice',verifiedToolkits:discoveredToolkit?[discoveredToolkit]:[],selectedSkillIds}).filter(s=>!toolkit||s.toolkit===toolkit);
   // A generic inbox request does not itself establish Gmail. Add this local
   // workflow only after the native adapter returned an exact Gmail schema.
   const t=intentText(text),gmail=known.get('gmail-workflow'),key=account();
   if(key&&discoveredToolkit==='gmail'&&(!toolkit||toolkit==='gmail')&&!active.some(s=>s.id===gmail.id)&&!allSkillsExcluded(t)&&!excluded(gmail,t)&&
      /\b(?:my|our|the)\s+(?:recent\s+)?(?:e-?mails?|inbox|mail|drafts?)\b/i.test(t)&&/\b(?:check|read|review|fetch|find|search|summari[sz]e|show|look|send|draft|reply)\b/i.test(t)&&
      !/\b(?:outlook|microsoft (?:mail|exchange)|yahoo mail|proton ?mail)\b/i.test(t)){
     try{if(state(gmail,states(key)).enabled&&compatible(gmail,snapshot(key,{mode:'voice',verifiedToolkits:[discoveredToolkit]})))active.push({id:gmail.id,name:gmail.name,toolkit:gmail.toolkit,note:gmail.note});}catch{}
   }
   return active.length?active.map(s=>({id:s.id,guidance:s.note})):undefined;
 }
 function draftCustom(lease,value){if(!custom||!session.isCurrent(lease))throw Error('Custom skills are unavailable.');return custom.draft(lease,value);}
 function changeCustom(action,p,ownerRevision){
   const lease=account();if(!custom||!lease||lease.epoch!==ownerRevision||!['save','edit','discard'].includes(action))return {ok:false,error:'Verified account changed or custom skills unavailable.'};
   try{custom[action](lease,p);return list(ownerRevision);}catch(error){return {ok:false,error:String(error.message).slice(0,250)};}
 }
 return {list,set,select,semanticCandidates,systemNote,systemNoteDetails,voiceHint,guidance,guidanceDetails,catalogNote,draftCustom,changeCustom};
}
// Receipt authority is host admission, never prompt selection or generated text.
// The details object is branded by the trusted registry and cannot be supplied
// by renderer/model code. Prepare only records included instruction fragments.
function createSkillReceiptTracker(onApplied=()=>{},{isCurrent=()=>true}={}){
 const candidates=new Map(),tickets=new WeakMap(),emitted=new Set(),records=[];
 const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
 function remember(value){
   const context=trustedDetails.get(value);if(!context||!context.isCurrent()||!isCurrent())return '';
   for(const row of value.entries)if(typeof row.fragment==='string'&&row.fragment&&(known.has(row.id)&&manifests.get(row.id)?.digest===row.digest||CUSTOM_ID.test(row.id)&&context.verifyCustom?.(row)===true))candidates.set(row.id+'\0'+row.fragment+'\0'+context.mode+'\0'+context.stage,{...row,context});
   return value.text||'';
 }
 function prepare(systemInstruction){
   if(typeof systemInstruction!=='string'||!isCurrent())return null;
   // User-presentation preference is not trusted skill provenance.
   const authoritative=systemInstruction.split('\n\nPRESENTATION PREFERENCE (')[0];
   const selected=[...candidates.values()].filter(row=>row.context.isCurrent()&&(!CUSTOM_ID.test(row.id)||row.context.verifyCustom?.(row)===true)&&authoritative.includes(row.fragment));
   if(!selected.length)return null;
   const ticket=Object.freeze({});tickets.set(ticket,selected);return ticket;
 }
 function validProof(proof,local=false){
   return plain(proof)&&uuid.test(typeof proof.runId==='string'?proof.runId:'')&&uuid.test(typeof proof.attemptId==='string'?proof.attemptId:'')&&
     uuid.test(typeof (local?proof.nativeReceiptId:proof.requestId)==='string'?(local?proof.nativeReceiptId:proof.requestId):'')&&
     ['chat','voice','quick'].includes(proof.mode)&&['planning','execution','synthesis'].includes(proof.stage)&&
     (local?proof.state==='completed':proof.state==='admitted'||proof.state==='completed')&&isCurrent();
 }
 function admit(rows,proof,local=false){
   if(!rows||!validProof(proof,local))return false;let accepted=false;
   for(const row of rows){
     const context=row.context,m=manifests.get(row.id)||(CUSTOM_ID.test(row.id)&&context?.verifyCustom?.(row)===true?{digest:row.digest,revision:row.revision}:null);if(!m||m.digest!==row.digest||!context?.isCurrent()||context.mode!==proof.mode||context.stage!==proof.stage)continue;
     const key=[proof.runId,proof.attemptId,row.id,m.digest].join('\0');
     if(emitted.has(key))continue;
     if(records.length>=256)return false;
     const receipt=Object.freeze({version:1,skillId:row.id,revision:m.revision,digest:m.digest,fragmentDigest:createHash('sha256').update(row.fragment).digest('hex'),runId:proof.runId,attemptId:proof.attemptId,mode:proof.mode,stage:proof.stage,state:proof.state,...(local?{nativeReceiptId:proof.nativeReceiptId}:{requestId:proof.requestId})});
     emitted.add(key);records.push(receipt);accepted=true;
     onApplied(row.id,known.get(row.id)?.name||row.name,receipt);
   }
   return accepted;
 }
 function observe(ticket,proof){
   if(!ticket||!tickets.has(ticket)||!validProof(proof))return false;
   const rows=tickets.get(ticket);tickets.delete(ticket);return admit(rows,proof);
 }
 function applyLocal(value,proof){const context=trustedDetails.get(value);return !!context&&context.isCurrent()&&admit(value.entries.map(row=>({...row,context})),proof,true);}
 return {remember,prepare,observe,applyLocal,receipts:()=>isCurrent()?records.slice():[]};
}

const skillActivityName=id=>known.get(id)?.name;
module.exports={createSkills,createSkillReceiptTracker,skillActivityName};





