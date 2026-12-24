import type { AskResult, AskContext } from './ask';
import type { Note, Reminder, Repeat } from './memory';
const command=(q:string)=>q.trim().replace(/^(?:please\s+|(?:can|could|would|will) you\s+)+/i,'').trim();
const answer=(text:string):AskResult=>({kind:'answer',text});
/** Interpret bounded, explicit local memory commands from finalized user speech, never model output. */
export function explicitMemoryIntent(question:string,now:Date):AskResult|null{
 const q=command(question);if(!q||q.length>5000||/^(?:do not|don't|never|not|how|what|why|when|if)\b/i.test(q))return null;
 let m=/^(?:remember|save (?:a |this |the )?note|note)(?:\s+that)?\s+(.+)$/i.exec(q);
 if(m&&!/^(?:what|when|where|whether|if)\b/i.test(m[1]!)){
  const text=m[1]!.trim().replace(/[.!]$/,'');return text.length>500?answer('The note is too long. Keep it under 500 characters. Nothing was saved.'):text&&!text.endsWith('?')?{kind:'remember',text}:null;
 }
 m=/^(?:forget|delete (?:my|the|a) (?:saved )?note(?: about)?|remove (?:my|the|a) (?:saved )?note(?: about)?)\s+(.+)$/i.exec(q);
 if(m){const target=m[1]!.trim().replace(/[.!]$/,'');if(!target||target==='*'||target.endsWith('?'))return answer('Specify which saved note to forget. Nothing was changed.');return {kind:'forget',match:/^all (?:my )?(?:saved )?notes$/i.test(target)?'*':target};}
 m=/^(?:cancel|delete|remove)\s+(?:all (?:my )?reminders|(?:my |the |a )?reminder(?: about| to| for)?\s+(.+))$/i.exec(q);
 if(m){const target=m[1]?.trim().replace(/[.!]$/,'');if(!target)return {kind:'cancel',match:'*'};if(target==='*'||target.endsWith('?'))return answer('Specify which reminder to cancel. Nothing was changed.');return {kind:'cancel',match:target};}
 m=/^remind me (?:to\s+)?(.+)$/i.exec(q);if(!m)return null;
 const raw=m[1]!.trim().replace(/[.!]$/,'');let text='',due:Date|null=null,repeat:Repeat='none';
 const relative=/^(.+?)\s+in\s+(\d{1,4})\s+(minute|hour|day)s?$/i.exec(raw);
 if(relative){const amount=Number(relative[2]),unit=relative[3]!.toLowerCase();if(amount>0&&amount<=3650){text=relative[1]!;due=new Date(now.getTime()+amount*(unit==='minute'?60000:unit==='hour'?3600000:86400000));}}
 const fixed=/^(.+?)\s+(?:(today|tomorrow|every day|daily|every week|weekly|\d{4}-\d{2}-\d{2})\s+)?at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw);
 if(!due&&fixed){text=fixed[1]!;let h=Number(fixed[3]),mins=Number(fixed[4]||0);const marker=fixed[5]?.toLowerCase();if(marker){if(h<1||h>12)h=-1;else h=h%12+(marker==='pm'?12:0);}else if(fixed[4]===undefined)h=-1;
  if(h>=0&&h<=23&&mins<=59){const when=(fixed[2]||'').toLowerCase();const d=new Date(now);d.setSeconds(0,0);d.setHours(h,mins,0,0);if(when==='tomorrow')d.setDate(d.getDate()+1);else if(/^\d{4}-\d{2}-\d{2}$/.test(when)){const [y,mo,day]=when.split('-').map(Number);d.setFullYear(y!,mo!-1,day!);if(d.getFullYear()!==y||d.getMonth()!==mo!-1||d.getDate()!==day)return answer('Specify a valid reminder date. Nothing was saved.');}else if(!when||when==='daily'||when==='every day'||when==='weekly'||when==='every week'){if(d<=now)d.setDate(d.getDate()+(when==='weekly'||when==='every week'?7:1));if(when==='daily'||when==='every day')repeat='daily';if(when==='weekly'||when==='every week')repeat='weekly';}
   if(d.getHours()===h&&d.getMinutes()===mins)due=d;
  }
 }
 if(text.trim().length>500)return answer("The reminder is too long. Keep it under 500 characters. Nothing was saved.");
 if(!due||due<=now||!text.trim())return answer('Specify the reminder date and time, for example tomorrow at 5 PM or in 10 minutes. Nothing was saved.');
 return {kind:'remind',text:text.trim(),due,repeat};
}
const stop=new Set(['my','the','what','which','where','when','upcoming','future','next','is','are','was','do','did','please','tell','show','list','all','saved','note','notes','reminder','reminders','recall','remember','you','me','a','of','to','in','for','how','can','could','and']);
const terms=(s:string)=>new Set((s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)||[]).filter(w=>!stop.has(w)));
const matches=(wanted:Set<string>,text:string)=>{const available=terms(text);return [...wanted].filter(t=>available.has(t)).length;};
/** No unrelated private data is sent. Explicit local recall may allow a bounded one-turn retrieval. */
export function selectAskMemory(question:string,ctx:AskContext):{notes:Note[],reminders:Reminder[]}{
 const explicitNotes=/\b(?:my|saved)\s+notes?\b|\bwhat (?:have|did) (?:you|i) (?:remembered|save|saved|note|noted)\b/i.test(question);
 const explicitReminders=/\b(?:my|saved|upcoming)\s+reminders?\b|\bwhat (?:reminders?|should i remember)\b/i.test(question);
 const personalRecall=/\b(?:my|our)\b/i.test(question)&&/^(?:what|which|where|when|show|tell|recall|list|do i)\b/i.test(command(question));
  const permitted=ctx.useNotes===true&&personalRecall||ctx.allowExplicitMemory===true&&(explicitNotes||explicitReminders);
 if(!permitted||explicitMemoryIntent(question,ctx.now))return {notes:[],reminders:[]};
 const wanted=terms(question),candidates:Array<{kind:'note'|'reminder',value:Note|Reminder,n:number}>=[];
 if(ctx.useNotes||explicitNotes)for(const value of ctx.notes.slice(0,200)){const n=matches(wanted,value.text);if(n>=Math.min(2,wanted.size)&&wanted.size>0||explicitNotes&&!wanted.size)candidates.push({kind:'note',value,n});}
 if(ctx.useNotes||explicitReminders)for(const value of ctx.reminders.slice(0,100)){const n=matches(wanted,value.text);if(n>=Math.min(2,wanted.size)&&wanted.size>0||explicitReminders&&!wanted.size)candidates.push({kind:'reminder',value,n});}
 candidates.sort((a,b)=>b.n-a.n);let bytes=0;const notes:Note[]=[],reminders:Reminder[]=[];
 for(const row of candidates){if(notes.length+reminders.length>=8)break;const size=Buffer.byteLength(row.value.text,'utf8');if(bytes+size>4096)continue;bytes+=size;if(row.kind==='note')notes.push(row.value as Note);else reminders.push(row.value as Reminder);}
 return {notes,reminders};
}
/** The model may answer or route the original turn, but may never authorize a local memory mutation. */
export function authorizedAskReply(result:AskResult|null):AskResult|null{
 return result&&['remember','remind','forget','cancel'].includes(result.kind)?answer('No explicit memory change was requested. Nothing was changed.'):result;
}
