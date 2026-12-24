'use strict';
// Shared UI/voice recognition. It only opens the existing task preview; the
// backend still validates recurrence, permissions and exact capability.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.FlowScheduleIntent=api;
})(typeof globalThis==='object'?globalThis:this,()=>{
  function scheduleIntent(prompt){
    if(typeof prompt!=='string')return false;
    const text=prompt.trim();
    return /^\/task(?:\s|$)/i.test(text)||(
      /^(?:please\s+)?(?:today|tomorrow|on my (?:pc|computer)|(?:at\s+)?\d{1,2}(?::\d{2}(?:\s*(?:am|pm))?|\s*(?:am|pm))|every|daily|weekly|each|at\s+\d{1,2}|on\s+(?:\d{4}|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|remind me|check|review|look for|find|show me|give me|summari[sz]e|schedule)\b/i.test(text)
      && (/\b(?:every|each|daily|weekly|tomorrow|on\s+\d{4}-\d\d-\d\d)\b/i.test(text)
        || (/\btoday\b/i.test(text)&&/\b(?:at\s+\d{1,2}|\d{1,2}(?::\d{2}|\s*(?:am|pm)))\b/i.test(text)))
      && /\b(?:on my (?:pc|computer)|check|review|look for|find|show me|give me|summari[sz]e|remind me|schedule)\b/i.test(text)
      && !/[?\n\r\x60]|(?:\b(?:never|don't|do not|example|explain|how to)\b)/i.test(text));
  }
  const scheduleText=prompt=>String(prompt||'').trim().replace(/^\/task\s*/i,'');
  return {scheduleIntent,scheduleText};
});
