'use strict';
// Shared UI/voice recognition. It only opens the existing task preview; the
// backend still validates recurrence, permissions and exact capability.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.FlowScheduleIntent=api;
})(typeof globalThis==='object'?globalThis:this,()=>{
  const WEEKDAYS='monday|tuesday|wednesday|thursday|friday|saturday|sunday';
  // Mirror backend flowSchedule.js grammar, normalizing 'each' -> 'every' and
  // accepting 'on <weekday>' and trailing [.!]. Never hijack plain questions.
  const WHEN_RE=new RegExp(`\\b(?:(?:every|each)\\s+(?:day|weekday|morning|evening|night|${WEEKDAYS})|daily|weekdays|weekly\\s+on\\s+(?:${WEEKDAYS})|on\\s+(?:${WEEKDAYS})|on\\s+\\d{4}-\\d\\d-\\d\\d|tomorrow)\\b`,'i');
  const CLOCK_ANY_RE=/\b(?:at\s+\d{1,2}(?::\d{2})?(?:\s*(?:am|pm)\b)?|\d{1,2}:\d{2}(?:\s*(?:am|pm)\b)?|\d{1,2}\s*(?:am|pm)\b)/i;
  const AMBIGUOUS_CLOCK_RE=/\bat\s+(?:0?[1-9]|1[0-2])\b(?!\s*(?:am|pm)\b|:\d{2})/i;
  const EXPLICIT_CLOCK_RE=/\b(?:(?:at\s+)?(?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]\d|2[0-3]):[0-5]\d)\b/i;
  const LEADING_RE=new RegExp(`^(?:(?:please|could you|would you|can you)\\s+)?(?:today|tomorrow|on my (?:pc|computer)|(?:at\\s+)?\\d{1,2}(?::\\d{2}(?:\\s*(?:am|pm))?|\\s*(?:am|pm))|every|each|daily|weekly|at\\s+\\d{1,2}|on\\s+(?:\\d{4}|${WEEKDAYS})|remind me|check|review|look for|find|show me|give me|summari[sz]e|schedule)\\b`,'i');
  const ACTION_RE=/\b(?:on my (?:pc|computer)|check|review|look for|find|show me|give me|summari[sz]e|remind me|schedule)\b/i;
  const DISALLOWED_RE=/[?\n\r\x60]|(?:\b(?:never|don['’]t|do not|example|explain|how to)\b)/i;

  function cleanText(prompt){
    if(typeof prompt!=='string')return '';
    return prompt.trim().replace(/^\/task\s*/i,'').replace(/[.!]+$/,'').trim();
  }
  function normalizeScheduleGrammar(text){
    return String(text||'').replace(/\beach\s+(?=(?:day|weekday|morning|evening|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b)/gi,'every ').replace(/[.!]+$/,'').trim();
  }
  function validateScheduleHint(prompt){
    if(typeof prompt!=='string')return {matched:false,ambiguousClock:false,reason:null};
    const raw=prompt.trim();
    if(!raw)return {matched:false,ambiguousClock:false,reason:null};
    const isSlash=/^\/task(?:\s|$)/i.test(raw);
    const text=cleanText(raw).replace(/^(?:could|would|can) you (.+)\?$/i,'$1');
    if(!isSlash){
      const hasWhen=WHEN_RE.test(text)||(/\btoday\b/i.test(text)&&CLOCK_ANY_RE.test(text));
      const matched=LEADING_RE.test(text)&&hasWhen&&ACTION_RE.test(text)&&!DISALLOWED_RE.test(text);
      if(!matched)return {matched:false,ambiguousClock:false,reason:null};
    }
    if(AMBIGUOUS_CLOCK_RE.test(text)&&!EXPLICIT_CLOCK_RE.test(text)){
      return {matched:true,ambiguousClock:true,reason:'Use an unambiguous time with AM/PM or 24-hour format (for example, 10 AM, 10 PM, or 22:00).'};
    }
    return {matched:true,ambiguousClock:false,reason:null};
  }
  function scheduleIntent(prompt){
    return validateScheduleHint(prompt).matched;
  }
  const scheduleText=prompt=>normalizeScheduleGrammar(String(prompt||'').trim().replace(/^\/task\s*/i,''));
  return {scheduleIntent,scheduleText,validateScheduleHint};
});
