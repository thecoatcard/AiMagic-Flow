'use strict';
// Shared routing only. Backend remains the sole authority for scheduling scope.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.FlowScheduleIntent=api;
})(typeof globalThis==='object'?globalThis:this,()=>{
  const WEEKDAYS='monday|tuesday|wednesday|thursday|friday|saturday|sunday';
  const WHEN_RE=new RegExp('\\b(?:(?:every|each)\\s+(?:day|weekday|morning|evening|night|'+WEEKDAYS+')|daily|weekdays|weekly\\s+on\\s+(?:'+WEEKDAYS+')|on\\s+(?:'+WEEKDAYS+')|on\\s+\\d{4}-\\d\\d-\\d\\d|tomorrow)\\b','i');
  const CLOCK_ANY_RE=/\b(?:at\s+\d{1,2}(?::\d{2})?(?:\s*(?:am|pm)\b)?|\d{1,2}:\d{2}(?:\s*(?:am|pm)\b)?|\d{1,2}\s*(?:am|pm)\b)/i;
  const AMBIGUOUS_CLOCK_RE=/\bat\s+(?:0?[1-9]|1[0-2])\b(?!\s*(?:am|pm)\b|:\d{2})/i;
  const EXPLICIT_CLOCK_RE=/\b(?:(?:at\s+)?(?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]\d|2[0-3]):[0-5]\d)\b/i;
  const EXPLICIT_RE=/^(?:schedule\b|set (?:up )?(?:an? )?(?:(?:daily|weekly|recurring) )?(?:task|reminder|schedule|alert)\b|remind me\b|notify me\b|alert me\b)/i;
  const EXPLAIN_RE=/^(?:how\b|what (?:is|are|does|do)\b|why\b|explain\b|describe\b|translate\b|show (?:me )?an? example\b|example\b|write (?:me )?(?:a |an )?(?:schedule|plan|guide)\b|for example\b)/i;
  const ACTION='check|review|look for|find|show me|give me|summari[sz]e|remind me|schedule|scan|search|monitor|watch|track|read|run|send|forward|reply|delete|remove|change|modify|update|buy|purchase|book|pay|transfer|install|execute|do|open|refresh|fetch|collect|compare|notify|alert|create|generate|download|on my (?:pc|computer)';
  const REQUEST_RE=new RegExp('^(?:'+ACTION+')\\b','i');
  const ACTION_ANY=new RegExp('\\b(?:'+ACTION+')\\b','i');
  const EXTRA_WHEN_RE=new RegExp('\\b(?:(?:every|each)\\s+(?:(?:[0-9]+|other)\\s+)?(?:minutes?|hours?|days?|weeks?|months?|years?)|hourly|monthly|yearly|next (?:week|month|year|'+WEEKDAYS+'))\\b','i');
  const TEMPORAL_START_RE=new RegExp('^(?:every|each|daily|weekdays|weekly|hourly|monthly|yearly|tomorrow|today|next (?:week|month|year|'+WEEKDAYS+')|on (?:[0-9]{4}-[0-9]{2}-[0-9]{2}|'+WEEKDAYS+')|(?:at\\s+)?[0-9]{1,2}(?::[0-9]{2})?(?:\\s*(?:am|pm))?)\\b','i');
  const NEGATION_RE=/\b(?:never|do not|don['’]t|stop (?:scheduling|checking|monitoring)|cancel (?:the |my )?(?:scheduled|recurring))\b/i;
  const dePolite=text=>text.replace(/^(?:(?:please|could you|would you|can you|will you|I want you to|I need you to|I would like you to)\s+)+/i,'').trim();
  function normalizeScheduleGrammar(text){
    return String(text||'').replace(/\beach\s+(?=(?:day|weekday|morning|evening|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b)/gi,'every ').replace(/[.!]+$/,'').trim();
  }
  const outcome=(kind,reason)=>reason?{kind,reason}:{kind};
  function classifyScheduleIntent(prompt){
    if(typeof prompt!=='string'||!prompt.trim())return outcome('not_schedule');
    const raw=prompt.trim(),slash=/^\/task(?:\s|$)/i.test(raw);
    const text=dePolite(raw.replace(/^\/task(?:\s+|$)/i,''));
    const quoted=/^(?:["“'‘]|\x60)/.test(text);
    const neg=NEGATION_RE.exec(text),beforeNeg=neg?text.slice(0,neg.index).trim():'';
    const wholeNegation=!!neg&&(!beforeNeg||TEMPORAL_START_RE.test(beforeNeg)&&!ACTION_ANY.test(beforeNeg));
    // Whole negative/explanatory/quoted statements are not a scheduling
    // request. An explicit /task command stays in the scheduling surface
    // even when its instruction is unsupported; no ordinary fallback.
    if(quoted||EXPLAIN_RE.test(text)||wholeNegation)return slash?outcome('needs_clarification',wholeNegation?'negated':'unsupported'):outcome('not_schedule');
    const clock=CLOCK_ANY_RE.test(text),when=WHEN_RE.test(text)||EXTRA_WHEN_RE.test(text)||/\btoday\b/i.test(text)&&clock;
    const explicit=slash||EXPLICIT_RE.test(text);
    const temporal=TEMPORAL_START_RE.test(text),request=REQUEST_RE.test(text);
    // A report about recurring periods is not necessarily a recurring task.
    // No clock or explicit scheduler action: leave content-oriented period
    // phrases and first-person descriptions in normal chat.
    if(!explicit&&!clock&&/\b(?:showing|covering|including|listing|summari[sz]ing|about|for|of)\s+(?:every|each)\s+/i.test(text))return outcome('not_schedule');
    if(!explicit&&temporal&&!ACTION_ANY.test(text)&&/\b(?:I|we)\s+/i.test(text))return outcome('not_schedule');
    const contentClock=/\b(?:received|sent|posted|published|created|updated|dated|timestamped|from)\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/i.test(text);
    const clockOnly=clock&&!contentClock&&(temporal||request&&/\bat\s+\d{1,2}/i.test(text)&&!/^(?:create|generate|download)\b/i.test(text));
    if(!explicit&&!((when||clockOnly)&&(request||temporal)))return outcome('not_schedule');
    // Keep the complete instruction (including read restrictions and any
    // mixed write request) for the authoritative server to validate.
    if(/[\r\n\x00-\x1f]/.test(raw)||raw.length>500)return outcome('needs_clarification','conflict');
    if(AMBIGUOUS_CLOCK_RE.test(text)&&!EXPLICIT_CLOCK_RE.test(text))return outcome('needs_clarification','ambiguous_clock');
    if(!clock)return outcome('needs_clarification','missing_time');
    if(!when)return outcome('needs_clarification','missing_recurrence');
    return outcome('selected');
  }
  function validateScheduleHint(prompt){
    const result=classifyScheduleIntent(prompt),ambiguousClock=result.reason==='ambiguous_clock';
    return {matched:result.kind!=='not_schedule',ambiguousClock,reason:ambiguousClock?'Use an unambiguous time with AM/PM or 24-hour format (for example, 10 AM, 10 PM, or 22:00).':null};
  }
  function scheduleIntent(prompt){return classifyScheduleIntent(prompt).kind!=='not_schedule';}
  const scheduleText=prompt=>normalizeScheduleGrammar(String(prompt||'').trim().replace(/^\/task\s*/i,''));
  return {classifyScheduleIntent,scheduleIntent,scheduleText,validateScheduleHint};
});
