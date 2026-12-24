'use strict';
// The Live stream and the independent speech synthesizer are separate
// provider requests. Never forward connected-app/file records, secrets,
// or unconfirmed text into speech synthesis; chat remains the full answer.
const READY='Your response is ready in chat.';
function sensitive(text){
  if(typeof text!=='string'||!text.trim()||text.length>2000)return true;
  return /(?:https?:\/\/|www\.|@|[\x00-\x1f]|\b\d{4,}\b|[A-Za-z\d]{16,}|(?:\b(?:password|passcode|pin|cvv|security.code|recovery.code|social.security|otp|one.time|api[ -]?key|access[ -]?token|secret|credential|bearer|authorization|private|confidential|email|inbox|account|document|file|attachment|message|phone|address|bank|payment|credit.card|gmail|notion|github|slack|outlook|spreadsheet|calendar|repository|repositories|my|our)\b))/i.test(text);
}
function workflowSpeechText(text,{ordinary=false,prompt=''}={}){
  if(!ordinary||sensitive(prompt)||sensitive(text))return READY;
  const summary=text.replace(/[\x60*#_]+/g,'').trim();
  if(summary.length<=170)return summary||READY;
  const first=summary.match(/^[^.!?\n]{1,125}[.!?](?:\s|$)/)?.[0]?.trim();
  return first?first+' Full response in chat.':READY;
}
module.exports={workflowSpeechText,READY,safeOrdinaryText:text=>!sensitive(text)};
