'use strict';

// Curated, static workflow guidance only. Installation cannot grant a tool,
// change a system permission, authorize a read/write, or load executable code.
const crypto=require('node:crypto');
const NOTION_BASE='Resolve the exact destination with a focused named search; if no unique parent is specified or identifiable, ask for one parent/page. Discover exact actions and verified schemas rather than guessing IDs or properties. Read only the intended page/blocks. For writing, plan the requested sections, create one titled page after review, reuse its confirmed ID, and append in non-overlapping ordered batches (argument JSON below 8 KiB, at most 95 children per batch, text items at most 1,900 characters). Use native headings 1–3, structured paragraphs, lists, and labeled code blocks when helpful. Keep review requirements intact. Never recreate or repeat already confirmed content; stop at declined/failed/unknown writes and report confirmed and remaining sections. Verify the exact destination and receipt, including returned page ID/link when available.';
const STUDY=' For explicitly requested educational/study/interview notes, explain foundations before advanced concepts, use a practical example, define unfamiliar terms, and add useful comparisons, misconceptions, or revision questions. For coding problems, compare brute force, improved and optimized approaches only if meaningful; include complexity, a dry run, and the requested language. Match requested length and depth; do not turn ordinary meeting/task notes into a textbook or invent source facts.';
const SKILLS=Object.freeze([
 Object.freeze({id:'notion-notes',name:'Notion Notes',description:'Find, organize and publish clear notes in the right Notion page.',toolkit:'notion',category:'Notes',version:'1.0.0',permissions:Object.freeze(['Connected Notion search/read','Reviewed Notion page and block changes']),defaultInstalled:true,note:NOTION_BASE}),
 Object.freeze({id:'gmail-workflow',name:'Gmail Workflow',description:'Find relevant emails and prepare replies grounded in the right thread.',toolkit:'gmail',category:'Communication',version:'1.0.0',permissions:Object.freeze(['Connected Gmail search/read','Reviewed draft and send actions']),defaultInstalled:false,note:'Search narrowly by sender, subject or date; verify the exact thread and latest message before summarizing or drafting. Distinguish received, sent, and draft messages. Use only confirmed recipients and user-approved attachments. No send/reply without existing manual review, and do not describe a draft as sent. Report the verified outcome or uncertainty.'}),
 Object.freeze({id:'sheets-workflow',name:'Google Sheets Workflow',description:'Locate the correct spreadsheet and range before analyzing or updating rows.',toolkit:'googlesheets',category:'Productivity',version:'1.0.0',permissions:Object.freeze(['Connected Google Sheets search/read','Reviewed spreadsheet changes']),defaultInstalled:false,note:'Search spreadsheets by name, confirm the exact spreadsheet and tab, then read only relevant cell ranges. Preserve formulas, formatting and unrelated cells. Ask if multiple destination ranges match; use bounded, reviewed targeted updates and verify the resulting range. Do not claim a write succeeded without its receipt.'}),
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
function matches(s,text){
 if(s.toolkit==='notion')return /\bnotion\b/i.test(text)&&!/^\s*(?:what is|define|meaning of|explain)\s+(?:the\s+)?notion\s+of\b/i.test(text)&&/\b(?:notion\s+(?:notes?|pages?|workspace|database|blocks?|app)|(?:in|on|to|from|into|my|our)\s+(?:my\s+|our\s+)?notion\b|(?:find|search|read|check|open|create|write|add|append|update|edit|make|organize|publish|list|summari[sz]e)\b[^.!?\n]{0,90}\bnotion\b)/i.test(text);
 if(s.toolkit==='gmail')return /\b(?:gmail|google mail)\b/i.test(text)&&/\b(?:my|our|inbox|mail|emails?|threads?|drafts?|repl(?:y|ies)|send|check|find|search|read|open|review)\b/i.test(text);
 return /\b(?:google\s+sheets?|googlesheets)\b/i.test(text)&&/\b(?:my|our|spreadsheet|sheets?|cells?|rows?|range|tab|check|find|search|read|open|update|edit|add)\b/i.test(text);
}
function noteFor(s,text){return s.note+(s.id==='notion-notes'&&/\b(?:study|study notes|education(?:al)?|learning notes|interview prep(?:aration)?|exam prep(?:aration)?|tutorial|coding problem|algorithm|data structures?)\b/i.test(text)?STUDY:'');}
function createSkills({getAccount,isSignedIn,store}){
 function account(){const id=isSignedIn()&&getAccount();return typeof id==='string'&&id?crypto.createHash('sha256').update('flow-skills-v1:'+id).digest('hex'):'';}
 function states(key){const saved=store.read(key);return plain(saved)?saved:{};}
 function state(s,saved){const v=own(saved,s.id)&&plain(saved[s.id])?saved[s.id]:null; const installed=v&&typeof v.installed==='boolean'?v.installed:s.defaultInstalled;return {installed,enabled:installed&&(v&&typeof v.enabled==='boolean'?v.enabled:true)};}
 function view(saved){return SKILLS.map(({note,...s})=>({...s,...state(s,saved)}));}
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
 function systemNote(text, mandatoryNotionNote=''){const active=select(text);const selected=active.map(s=>'Curated workflow ('+s.name+'), guidance only; existing scope and review always apply. '+s.note).join('\n\n');return [selected,mandatoryNotionNote&&!active.some(s=>s.id==='notion-notes')&&/\bnotion\b/i.test(text)?mandatoryNotionNote:''].filter(Boolean).join('\n\n');}
 function voiceHint(text,{toolkit}={}){const active=select(text).filter(s=>!toolkit||s.toolkit===toolkit);return active.length?active.map(s=>({id:s.id,guidance:s.note})):undefined;}
 return {list,set,select,systemNote,voiceHint};
}
module.exports={createSkills};
