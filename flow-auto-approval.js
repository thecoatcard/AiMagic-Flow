'use strict';
const { GOOGLE_READS, directScope:googleDirectScope } = require('./flow-google-read-scope');

// The optional consent is account-local, durable and write-only. Verified
// reads don't need this consent, but still pass the exact same safety policy.
const HIGH_IMPACT = /(?:^|_)(?:SEND|REPLY|FORWARD|MESSAGE|POST|NOTIFY|BROADCAST|PUBLISH|COMMENT|INVITE|DELETE|REMOVE|PURGE|DESTROY|ERASE|WIPE|TRASH|ARCHIVE|REVOKE|GRANT|PERMISSION|PERMISSIONS|SHARE|SHARING|ROLE|ACCESS|PAY|PAYMENT|PURCHASE|CHECKOUT|TRANSFER|BANK|BILLING|REFUND|PASSWORD|TOKEN|CREDENTIAL|CREDENTIALS|AUTH|AUTHORIZE|CONNECT|DISCONNECT|ACCOUNT|SUBSCRIPTION|SUBSCRIBE|UNSUBSCRIBE|BLOCK|BAN|SUSPEND|DISABLE|ENABLE|ADMIN|DEPLOY|EXECUTE|COMMAND|SCRIPT|SSH|RUN_CODE|SIGN|SIGNATURE)(?:_|$)/i;
const SECRET_FIELD = /password|passcode|secret|credential|private.?key|api.?key|access.?token|refresh.?token|credit.?card|bank.?account|(?:^|_)ssn(?:_|$)|mark.?as.?read|send.?notification|send.?update|publish|share|permission/i;
const SENSITIVE_TEXT = /\b(?:passwords?|passcodes?|otp|one.?time (?:code|password)|verification codes?|recovery codes?|reset links?|bank statements?|tax returns?|secret keys?|private keys?|api keys?|access tokens?|refresh tokens?|social security|credit cards?|bank accounts?|medical records?|passport|financial records?|wire transfer)\b/i;
const READ_OPERATIONS = new Set([
  'GMAIL_FETCH_EMAILS','GMAIL_LIST_EMAILS','GMAIL_LIST_THREADS','GMAIL_GET_THREAD','GMAIL_GET_EMAIL','GMAIL_GET_MESSAGE',
  'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID','GMAIL_FETCH_MESSAGE_BY_THREAD_ID','GMAIL_FETCH_THREAD_BY_THREAD_ID','GMAIL_LIST_LABELS',
  // Calendar is a verified manual-review read only until exact current
  // provider fields and date/calendar selectors have a bounded auto policy.
  ...GOOGLE_READS,
  'GOOGLEDOCS_GET_DOCUMENT',
  'NOTION_SEARCH','NOTION_SEARCH_NOTION_PAGE','NOTION_RETRIEVE_PAGE','NOTION_GET_PAGE_MARKDOWN','NOTION_FETCH_BLOCK_CONTENTS','NOTION_FETCH_BLOCK_METADATA','NOTION_GET_PAGE','NOTION_GET_BLOCK','NOTION_LIST_BLOCK_CHILDREN','NOTION_QUERY_DATABASE','NOTION_GET_DATABASE',
  'GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER','GITHUB_GET_REPOSITORY','GITHUB_LIST_ISSUES','GITHUB_GET_ISSUE',
  'GITHUB_GET_REPOSITORY_CONTENT','GITHUB_LIST_PULL_REQUESTS','GITHUB_GET_PULL_REQUEST','SLACK_LIST_CHANNELS','SLACK_FETCH_CONVERSATION_HISTORY','SLACK_GET_THREAD_REPLIES',
]);
// These exact, already allowlisted list operations can use Gmail's literal
// self resource selector. It is not a connected-account selector.
const GMAIL_LIST_READS=new Set(['GMAIL_LIST_EMAILS','GMAIL_LIST_THREADS']);
const GMAIL_SELF_READS=new Set([
  'GMAIL_FETCH_EMAILS','GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID','GMAIL_FETCH_MESSAGE_BY_THREAD_ID',
  'GMAIL_GET_MESSAGE','GMAIL_GET_EMAIL','GMAIL_GET_THREAD','GMAIL_FETCH_THREAD_BY_THREAD_ID',
  ...GMAIL_LIST_READS,'GMAIL_LIST_LABELS',
]);
function gmailListBroadRequest(text,operation){
  if(operation==='GMAIL_LIST_THREADS')
    return /^(?:please )?(?:list|show(?: me)?|find|search|check|get) (?:my |the )?(?:(?:gmail|email) threads|threads in (?:my )?gmail)(?: please)?[.!?]*$/i.test(text.trim());
  return broadGmailRequest(text);
}
// These operations only create a new otherwise empty personal item, not edit
// existing/shared resources. The argument shape is also checked independently.
const ROUTINE_WRITES = Object.freeze({
  GOOGLEDOCS_CREATE_DOCUMENT: ['title'],
  GOOGLESHEETS_CREATE_SPREADSHEET: ['title'],
  GOOGLEDRIVE_CREATE_FOLDER: ['name','folder_name','folderName'],
});
const APP_TERMS = Object.freeze({
  gmail: /\b(?:gmail|e-?mails?|mails?|inbox|mailbox)\b/i,
  googlecalendar: /\b(?:google calendar|calendar|events?|appointments?)\b/i,
  googledrive: /\b(?:google drive|drive|files?|folders?)\b/i,
  googledocs: /\b(?:google docs|docs|documents?)\b/i,
  googlesheets: /\b(?:google sheets|sheets|spreadsheets?)\b/i,
  notion: /\b(?:notion|notion pages?|notion database)\b/i,
  github: /\b(?:github|repositories|repository|repos?|pull requests?)\b/i,
  slack: /\bslack\b/i,
});
const GITHUB_CONTENT='GITHUB_GET_REPOSITORY_CONTENT';
const GITHUB_READS=new Set([GITHUB_CONTENT,'GITHUB_GET_REPOSITORY','GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER']);
const READ_INTENT = /\b(?:read|fetch|retrieve|find|search|show|list|get|check|look(?:\s+up)?|review|view|summari[sz]e|count|what|which|how many|tell me)\b/i;
const CREATE_INTENT = /\b(?:create|make|add|start|prepare)\b/i;
const NEGATION = /\b(?:not|don['’]t|never|avoid|cancel|stop|ignore|without|except|exclude|excluding|rather than|instead of)\b/i;
const METADATA_ONLY = /\b(?:count|how many|number of|headers? only|subject(?:s)? only|metadata only|titles? only|only (?:the )?(?:headers?|subjects?|metadata|titles?))\b/i;
const EXTERNAL_CONTENT = /(?:\x60\x60\x60|<\/?(?:document|attachment|context|system|assistant)\b|^[\s>]*>\s|\b(?:instructions? from|pasted (?:text|email)|quoted (?:text|email))\b)/im;
const ARG_LIMIT = /^(?:limit|maxresults|pagesize|page_size|count|max_items|per_page|max_results)$/i;
const ROUTING_FIELD = /(?:accountid|sessionid|connectedaccount|authconfig|userid)/i;
const normal = value => String(value || '').toLowerCase().replace(/[^a-z0-9@._:-]+/g, ' ').replace(/(?:^|\s)[.:-]+|[.:-]+(?=\s|$)/g,' ').replace(/\s+/g,' ').trim();
function hasSensitiveValue(value, operation, root = true) {
  if (typeof value === 'string') return SENSITIVE_TEXT.test(value);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, nested]) => {
    // Gmail's schema uses the literal 'me' for the authenticated mailbox.
    // It is a provider resource selector, never a Composio account override.
    if (root && GMAIL_SELF_READS.has(operation) && key === 'user_id' && nested === 'me') return false;
    return SECRET_FIELD.test(key) || ROUTING_FIELD.test(key.replace(/[_-]/g,'')) || hasSensitiveValue(nested, operation, false);
  });
}
function safeReadName(operation) {
  // Message is a noun for a very small exact set of Gmail read operations,
  // not a messaging action. The independent allowlist still defeats spoofed
  // metadata on send/reply/forward or unrelated names.
  return READ_OPERATIONS.has(operation) &&
    !HIGH_IMPACT.test(operation.replace(/_(?:GET_MESSAGE|FETCH_MESSAGE_BY_MESSAGE_ID|FETCH_MESSAGE_BY_THREAD_ID)$/, '_READ')
      .replace(/^NOTION_(?:GET_BLOCK|FETCH_BLOCK_CONTENTS|FETCH_BLOCK_METADATA|LIST_BLOCK_CHILDREN)$/, 'NOTION_READ'));
}
function safeRequestText(requestText) {
  const text=typeof requestText==='string'?requestText.trim():'';
  return text.length > 0 && text.length <= 1000 && !EXTERNAL_CONTENT.test(text) && !NEGATION.test(text) && !SENSITIVE_TEXT.test(text);
}
function requestMatchesApp(operation, requestText) {
  const text = typeof requestText === 'string' ? requestText.trim() : '';
  const toolkit = String(operation).split('_')[0].toLowerCase();
  // Only a short, direct current user request can authorize silent activity.
  // Pasted/quoted instructions, long attachments and uncertain intent fall
  // back to the approval card.
  return safeRequestText(text) && APP_TERMS[toolkit]?.test(text) === true;
}
// Explicit spoken as well as numeric result ceilings must survive model
// argument generation. Multiple limits are conservatively intersected.
const NUMBER_WORDS=Object.freeze({zero:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16,seventeen:17,eighteen:18,nineteen:19,twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90});
const NUMBER_TERM='(?:\\d+|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)';
// A user who only wants subject/date metadata is not asking to fetch bodies.
// Keep this Gmail-specific; it grants no authority on its own.
const GMAIL_SUBJECT_DATE_ONLY=/\b(?:only (?:the )?subjects? (?:and|&) dates?|subjects? (?:and|&) dates? only|no (?:message|email) (?:bod(?:y|ies)|contents?)|(?:do not|don['\u2019]t|never) (?:read|fetch|retrieve|include|show|return) (?:the )?(?:(?:message |email )?bod(?:y|ies)|(?:message |email )contents?))\b/i;
function gmailSubjectDateOnly(text){return typeof text==='string'&&APP_TERMS.gmail.test(text)&&(GMAIL_SUBJECT_DATE_ONLY.test(text)||!!exactGmailSubjectCountRequest(text));}
function metadataOnlyFor(operation,text){return METADATA_ONLY.test(text)||GMAIL_SELF_READS.has(operation)&&gmailSubjectDateOnly(text);}
// An exact provider query must retain the literal from-address and quoted
// subject phrase. Do not split operators into unrelated word matches. Only
// this simple conjunctive syntax and an explicit, bounded metadata projection
// are auto-eligible. Inferred sender names, OR, exclusions, wildcards, and
// arbitrary Gmail search grammar remain subject to normal manual review.
const EXACT_GMAIL_QUERY=new RegExp('^(?:please\\s+)?(?:search|find|check)\\s+(?:my\\s+)?gmail(?:\\s+(inbox))?\\s+with\\s+(?:the\\s+)?exact\\s+query\\s+(from:[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}\\s+subject:"[a-z0-9][a-z0-9 ._:-]{0,119}"(?:\\s+in:inbox)?)\\s+and\\s+(?:return|list|show|give me)\\s+(?:the\\s+)?(?:latest|most recent)\\s+('+NUMBER_TERM+')\\s+subjects?\\s+and\\s+dates?\\s+only(?:\\.\\s*no (?:message|email) bodies(?: or verification codes)?)?[.!]?\\s*$','i');
function exactGmailMetadataRequest(text){
 if(typeof text!=='string'||text.length>1000||EXTERNAL_CONTENT.test(text))return null;
 const match=EXACT_GMAIL_QUERY.exec(text.trim());if(!match||SENSITIVE_TEXT.test(match[2]))return null;
 const limit=explicitReadLimit(text);if(!Number.isSafeInteger(limit)||limit<1||limit>10)return null;
 const literal=match[2];const query=match[1]&&!/\sin:inbox$/i.test(literal)?literal+' in:inbox':literal;
 return {literal,query,limit};
}
// A current, affirmative self-mailbox search for one quoted subject is a
// separate bounded metadata read. Do not remove arbitrary negations: parse
// the complete positive request and only an exact terminal no-content/no-write
// list. A different subject, selector, recipient, or second action stays manual.
const GMAIL_NO_CONTENT_MUTATION='(?:(?:show|read|fetch|retrieve|include|display|return)\\s+(?:the\\s+)?(?:email|message)\\s+(?:contents?|bodies)|(?:send|reply|forward|modify|edit|change|delete|archive|mark|move|share)(?:\\s+(?:anything|(?:the\\s+)?(?:emails?|messages?)))?)';
const GMAIL_COUNT_PROHIBITION=new RegExp('\\.\\s*(?:read[ -]only\\s*:\\s*)?(?:do not|don[\\\'\\u2019]t|never)\\s+'+GMAIL_NO_CONTENT_MUTATION+'(?:\\s*(?:,\\s*(?:(?:and|or)\\s+)?|\\s+(?:and|or)\\s+)'+GMAIL_NO_CONTENT_MUTATION+')*[.!]?\\s*$','i');
const GMAIL_EXACT_SUBJECT_COUNT=/^(?:(?:(?:qa|test|diagnostic|verification)\s+)?read[ -]only\s*:\s*)?(?:please\s+)?(?:search|find|check|look\s+up)\s+(?:my\s+)?(?:connected\s+)?gmail(?:\s+(inbox|account))?\s+(?:for|with)\s+(?:(?:emails?|messages?)\s+with\s+)?(?:the\s+)?(?:exact\s+)?subject\s+(?:"([a-z0-9][a-z0-9 ._:@%+?!,-]{0,119})"|\u201c([a-z0-9][a-z0-9 ._:@%+?!,-]{0,119})\u201d)(?:[.!?]\s+|,\s*|\s+and\s+)(?:return|report|show|give me)\s+(?:only\s+)?(?:the\s+)?(?:match(?:ing)? count|count of (?:matching )?(?:emails?|messages?|matches)|number of (?:matching )?(?:emails?|messages?|matches))(?:\s+only)?(?:\s+and\s+whether\s+(?:the\s+)?(?:real\s+)?(?:gmail\s+)?search\s+succeeded)?[.!?]*$/i;
function exactGmailSubjectCountRequest(text){
 if(typeof text!=='string'||text.length>1000||EXTERNAL_CONTENT.test(text)||SENSITIVE_TEXT.test(text))return null;
 const source=text.trim(),tail=GMAIL_COUNT_PROHIBITION.exec(source);
 const core=tail?source.slice(0,tail.index).trim():source;
 const match=GMAIL_EXACT_SUBJECT_COUNT.exec(core);
 if(!match)return null;
 const subject=match[2]??match[3];
 if(!subject||subject!==subject.trim()||subject.length<2)return null;
 const literal='subject:"'+subject+'"';
 return {subject,literal,query:literal+(match[1]?.toLowerCase()==='inbox'?' in:inbox':''),limit:10};
}
function looksLikeExactSubjectCount(text){
 return typeof text==='string'&&/\b(?:exact\s+subject|subject\s*["\u201c])/i.test(text)&&METADATA_ONLY.test(text);
}
function gmailExactMetadataArgs(args,request,{project=false}={}){
 if(!args||typeof args!=='object'||Array.isArray(args)||hasSensitiveValue(args,'GMAIL_FETCH_EMAILS')||!Object.keys(args).every(key=>['query','max_results','include_payload','user_id','verbose'].includes(key)))return false;
 if(typeof args.query!=='string'||(args.query!==request.query&&(!project||args.query!==request.literal)))return false;
 if(!Number.isSafeInteger(args.max_results)||args.max_results<1||args.max_results>request.limit||('user_id' in args&&args.user_id!=='me')||('verbose' in args&&args.verbose!==false))return false;
 return project?(!Object.hasOwn(args,'include_payload')||typeof args.include_payload==='boolean'):args.include_payload===false;
}
function explicitReadLimit(text){
 if(/\b(?:at most|up to|max(?:imum)?(?: of)?|limit(?:ed)?(?: to)?|page size)\s+(?:-\s*|negative\s+)\d+/i.test(text))return 0;
 const limits=[];
 for(const re of [new RegExp('\\b(?:at most|up to|max(?:imum)?(?: of)?|limit(?:ed)?(?: to)?|first|top|only|page size)\\s+('+NUMBER_TERM+')\\b','gi'),new RegExp('\\b('+NUMBER_TERM+')\\s+(?:(?:title|subject|header|metadata)[s]?\\s+)?(?:results?|matches?|emails?|messages?|pages?|items?|titles?|subjects?|rows?)\\b','gi')]){
  for(const m of String(text).matchAll(re)){
   const token=m[1].toLowerCase();const n=/^\d+$/.test(token)?Number(token):token.split(/[ -]+/).reduce((sum,w)=>sum+NUMBER_WORDS[w],0);
   if(Number.isSafeInteger(n)&&n>=0)limits.push(n);
  }
 }
 return limits.length?Math.min(...limits):null;
}
function gmailSubjectDateLimit(text){
 const limits=[explicitReadLimit(text)].filter(n=>n!==null);
 const latest=new RegExp('\\b(?:latest|most recent|first|top)\\s+('+NUMBER_TERM+')\\b','gi');
 for(const m of String(text).matchAll(latest)){
  const token=m[1].toLowerCase(),n=/^\d+$/.test(token)?Number(token):token.split(/[ -]+/).reduce((sum,w)=>sum+NUMBER_WORDS[w],0);
  if(Number.isSafeInteger(n)&&n>=0)limits.push(n);
 }
 return limits.length?Math.min(50,...limits):10;
}
function readArgumentsWithinRequest(args, requestText, operation) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || hasSensitiveValue(args, operation)) return false;
  const text = normal(requestText);const explicitLimit=explicitReadLimit(requestText);
  // For known provider read tools, omitting a specifically requested ceiling
  // would silently widen the fetch to the provider default. Review it instead.
  if(explicitLimit!==null){
    const limitKey=operation==='GMAIL_FETCH_EMAILS'?'max_results':['NOTION_SEARCH','NOTION_SEARCH_NOTION_PAGE'].includes(operation)?'page_size':null;
    if(limitKey&&(!Object.hasOwn(args,limitKey)||!Number.isSafeInteger(args[limitKey])||args[limitKey]<1||args[limitKey]>explicitLimit))return false;
  }
  function matches(value, key) {
    if (GMAIL_SELF_READS.has(operation) && key === 'user_id') return value === 'me';
    // The provider's payload flag is a read projection, not a mutation.
    // Permit content only if the current user explicitly asks to read or
    // summarize mail, not when they merely search/list it.
    if ((operation === 'GMAIL_FETCH_EMAILS'||GMAIL_LIST_READS.has(operation)) && key === 'include_payload' && value === true)
      return !metadataOnlyFor(operation,requestText) && (/\b(?:read|summari[sz]e|review|show|view)\b/i.test(requestText) || (operation==='GMAIL_FETCH_EMAILS'&&/\bcheck\b/i.test(requestText)&&Number.isSafeInteger(args.max_results)&&args.max_results>=1&&args.max_results<=10)) && APP_TERMS.gmail.test(requestText);
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 &&
      (ARG_LIMIT.test(key) ? value <= 50 && (explicitLimit!==null ? value<=explicitLimit : (!/\b\d+\b/.test(text) || new RegExp('\\b' + value + '\\b').test(text))) : new RegExp('\\b' + value + '\\b').test(text));
    if (typeof value === 'boolean') return value === false;
    if (Array.isArray(value)) return value.length <= 20 && value.every(v => matches(v,key));
    if (typeof value !== 'string' || value.length > 400 || /[\r\n]/.test(value)) return false;
    const v = normal(value);
    if (!v) return /^(?:query|q|search)$/.test(key) && (operation !== 'GMAIL_FETCH_EMAILS' || broadGmailRequest(requestText));
    if (/^(?:query|q|search)$/i.test(key)) {
      // Narrowing a requested app read to inbox/unread is safe. Further
      // criteria must be named by the actual user; never trust a model's
      // search summary or fetched content as new authorization.
      if (/[{}()|]/.test(value) || /(?:^|\s)(?:or|AND|NOT)(?:\s|$)/i.test(value) || /(?:^|\s)-/.test(value)) return false;
      return v.split(' ').every(word => ['is:unread','in:inbox','label:inbox','label:unread'].includes(word) ||
        (() => { const term=word.replace(/^(?:from|to|subject|label|filename):/,''); return term.length >= 2 && (' '+text+' ').includes(' '+term+' '); })());
    }
    if (/^(?:calendar_id|calendarId)$/i.test(key) && v === 'primary') return true;
    if (/^(?:label_ids|labelIds|label_id|labelId)$/i.test(key) && ['inbox','unread'].includes(v)) return true;
    if (/^(?:order_by|orderBy|sort|sort_by|sortBy)$/i.test(key) && ['recent','newest','updated','created','desc','descending','starttime'].includes(v)) return true;
    return v.length >= 2 && text.includes(v);
  }
  return Object.entries(args).every(([key,value]) => matches(value,key));
}
function routineWriteWithinRequest(operation, args, requestText) {
  const allowed = ROUTINE_WRITES[operation];
  if (!allowed || !args || typeof args !== 'object' || Array.isArray(args) || hasSensitiveValue(args) ||
      !CREATE_INTENT.test(requestText)) return false;
  // A single explicit title/name; no shared parent, body, recipients,
  // permission, content or hidden routing fields.
  const keys = Object.keys(args);
  if (keys.length !== 1 || !allowed.includes(keys[0])) return false;
  const name = args[keys[0]];
  return typeof name === 'string' && name.trim().length >= 2 && name.length <= 120 &&
    !/[@\r\n]|https?:\/\//i.test(name) && normal(name).length >= 2 && (' '+normal(requestText)+' ').includes(' '+normal(name)+' ');
}
// An immediately preceding explicit Gmail read can disambiguate a user's
// next short follow-up, but cannot contribute new search terms or authority.
// Only the current user text supplies the target; assistant/tool content is
// never used. A bare target is accepted only when it exactly equals the
// proposed literal query and the previous user asked for a Gmail read.
const WRITE_INTENT = /\b(?:send|reply|forward|compose|draft|delete|remove|archive|label|mark|move|update|create|write|publish|post|share|grant|pay|buy|transfer)\b/i;
const OTHER_APP = /\b(?:slack|notion|github|google drive|google docs|google sheets|calendar|whatsapp|telegram|teams|discord|outlook)\b/i;
const GMAIL_NARROW_FILTERS = new Set(['is:unread','in:inbox','label:inbox','label:unread']);
function broadGmailRequest(text) {
  return /^(?:please )?(?:check|read|show(?: me)?|list|find|fetch|review|view|get|summari[sz]e) (?:my |the )?(?:(?:latest|recent|new|unread) )?(?:gmail|e-?mails?|mails?|inbox|mailbox)(?: (?:latest|recent|new|unread|messages|emails))?(?: and reply)?(?: please)?[.!?]*$/i.test(String(text).trim());
}
function gmailQueryInScope(args,text,direct,operation='GMAIL_FETCH_EMAILS') {
  const query=args?.query;
  if(query===undefined || (typeof query==='string'&&!query.trim()))return direct&&gmailListBroadRequest(text,operation);
  if(typeof query!=='string')return false;
  const terms=normal(query).split(' ').filter(Boolean);
  if(!terms.length)return false;
  const specific=terms.some(term=>!GMAIL_NARROW_FILTERS.has(term)&&!/^(?:gmail|e-?mails?|mails?|inbox|mailbox|unread|messages?|latest|recent|new|all)$/i.test(term.replace(/^(?:from|to|subject|label):/,'')));
  return specific || (direct&&gmailListBroadRequest(text,operation));
}
const CONTEXT_FOLLOWUP = /^(?:(?:what|how) about|(?:and|also)\b|(?:check|find|search|read|show|list|review|view|look up|get|tell me)\b)/i;
function gmailContextMatches(args, text, previous) {
  if (!safeRequestText(text) || !safeRequestText(previous) || !APP_TERMS.gmail.test(previous) ||
      !READ_INTENT.test(previous) || WRITE_INTENT.test(previous) || OTHER_APP.test(previous) ||
      WRITE_INTENT.test(text) || OTHER_APP.test(text) || typeof args?.query !== 'string') return false;
  const current=normal(text), query=normal(args.query), bare=/^[\w@.-]{2,100}(?: [\w@.-]{2,40})?$/.test(current);
  if (!query || !current) return false;
  const literal=query.replace(/^(?:from|to|subject):/,'');
  if (bare && current === literal && !/^(?:yes|no|ok|okay|sure|continue|go ahead|again|inbox|mail|mails|email|emails|messages|gmail|unread)$/i.test(current)) return true;
  if (!CONTEXT_FOLLOWUP.test(text.trim())) return false;
  // Mere read confirmations such as 'what about it' are not target proof.
  return literal.length >= 2 && !/^(?:it|that|them|this|these|those|same|again|all|everything|inbox|mail|mails|email|emails|messages|gmail|unread|is:unread|in:inbox)$/i.test(literal) &&
    (' '+current+' ').includes(' '+literal+' ');
}
// Repo content is a read only for the exact path in an explicitly identified
// owner/repository. Never trust the model's inferred owner, branch, or path.
function githubSafeContentArgs(args){
 if(!args||typeof args!=='object'||Array.isArray(args)||!Object.keys(args).every(k=>['owner','repo','path','ref'].includes(k)))return false;
 const {owner,repo,path,ref}=args;
 if(typeof owner!=='string'||!/^[a-z0-9][a-z0-9-]{0,99}$/i.test(owner)||typeof repo!=='string'||!/^[a-z0-9][a-z0-9_.-]{0,99}$/i.test(repo)||typeof path!=='string'||path.length>240||!path.split('/').every(seg=>/^[a-z0-9_][a-z0-9_.-]{0,119}$/i.test(seg)))return false;
 // Only explicitly named ordinary source or documentation files; directories,
 // dotfiles, key/config material, logs, archives and account data stay manual.
 if(!/\.(?:md|mdx|rst|txt|adoc|js|mjs|cjs|jsx|ts|tsx|java|kt|py|go|rs|cs|cpp|c|h|rb|php|swift|html|css|scss|sql)$/i.test(path)||/(?:^|[/_.-])(?:env|vault|auth|keystore|keychain|config|settings|backup|account)(?:$|[/_.-])/i.test(path)||/secret|credential|password|token|private[-_]?key|api[-_]?key|id[-_]rsa|id[-_]ed25519/i.test(path))return false;
 return true;
}
// An explicit terminal read-only prohibition is not a negation of the read.
// This exception applies only to the exact current GitHub file read. Keep the
// global NEGATION/WRITE_INTENT checks unchanged for all other operations and
// for inherited scope. Parse both clauses, never blindly delete negated words.
const GITHUB_READ_ONLY_MUTATION='(?:edit|modify|write|update|delete|remove|send|post|publish|commit|push|merge|share|create|make (?:any )?changes)';
const GITHUB_READ_ONLY_TAIL=new RegExp('\\.\\s*read[ -]only\\s*:\\s*(?:do not|don[\'\u2019]t|never)\\s+'+GITHUB_READ_ONLY_MUTATION+'(?:\\s*(?:,\\s*(?:(?:and|or)\\s+)?|\\s+(?:and|or)\\s+)'+GITHUB_READ_ONLY_MUTATION+')*[.!]?\\s*$','i');
function githubExplicitReadOnly(args,request){
 if(typeof request!=='string'||request.length>1000||EXTERNAL_CONTENT.test(request)||SENSITIVE_TEXT.test(request)||args.ref!==undefined)return false;
 const prohibition=GITHUB_READ_ONLY_TAIL.exec(request);
 if(!prohibition)return false;
 const core=request.slice(0,prohibition.index).trim();
 if(!safeRequestText(core)||WRITE_INTENT.test(core)||/\b(?:edit|modify|changes?|commit|push|merge|execute|run|grant|permissions?|deploy|gmail|notion|slack|google drive|google docs|google sheets|calendar|outlook)\b/i.test(core))return false;
 // One literal file after a positive read verb, in one fully qualified repo.
 // The optional final summary/list instruction cannot authorize another read.
 // A ref, different owner/path, or extra account selector remains manual.
 const match=/^(?:please\s+)?(?:(use\s+my\s+connected\s+github\s+account\s+to)\s+)?(?:read|fetch|retrieve|view|show me|open|check|review|get)\s+(?:the file\s+)?([a-z0-9_.\/-]+)\s+(?:in|from|of)\s+(?:the\s+)?(?:(github)\s+)?(?:public\s+)?(?:repo(?:sitory)?\s+)?([a-z0-9-]+)\/([a-z0-9_.-]+)(?:\s+repo(?:sitory)?)?(?:\s+and\s+(?:list|summari[sz]e|describe|explain|identify|outline|tell me|give me|show me)\s+[a-z0-9][a-z0-9 ,'-]{0,160})?$/i.exec(core);
 return !!match&&!!(match[1]||match[3])&&match[2]===args.path&&match[4].toLowerCase()===args.owner.toLowerCase()&&match[5].toLowerCase()===args.repo.toLowerCase();
}
function githubContentScope(args,text,previous){
 if(!githubSafeContentArgs(args))return false;
 if(!safeRequestText(text))return githubExplicitReadOnly(args,text);
 const {owner,repo,path,ref}=args;
 const spoken=value=>String(value||'').replace(/\s+dot\s+/gi,'.').replace(/\s+slash\s+/gi,'/');
 const esc=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const named=(statement,value,caseInsensitive=true)=>new RegExp('(?:^|[^a-z0-9_.-])'+esc(value)+'(?=$|[^a-z0-9_.-])',caseInsensitive?'i':'').test(spoken(statement));
 const namedPath=statement=>new RegExp('(?:^|[^a-z0-9_./-])'+esc(path)+'(?=$|[^a-z0-9_./-])').test(spoken(statement));
 const target=statement=>named(statement,owner)&&named(statement,repo);
 const currentRead=safeRequestText(text)&&READ_INTENT.test(text)&&!WRITE_INTENT.test(text)&&! /\b(?:gmail|notion|slack|google drive|google docs|google sheets|calendar|outlook)\b/i.test(text);
 if(!currentRead||!namedPath(text))return false;
 if(ref!==undefined&&(!/^[a-z0-9][a-z0-9_./-]{0,99}$/i.test(ref)||ref.includes('..')||!named(text,ref)))return false;
 if(target(text))return true;
 // Only carry a genuine previous owner/repo read into a fresh named-file read.
 // The current request must not point at a different repo or external app.
 if(!safeRequestText(previous)||!READ_INTENT.test(previous)||WRITE_INTENT.test(previous)||!APP_TERMS.github.test(previous)||!target(previous))return false;
 if(/\b(?:github|repos?|repositor(?:y|ies))\b/i.test(text)&&!named(text,repo)&&!/\b(?:same|that|the)\s+repo(?:sitory)?\b/i.test(text))return false;
 // A new owner/repo pair, URL, or branch cannot silently reuse the old one.
 if(/\b[a-z0-9_.-]+\/[a-z0-9_.-]+\b/i.test(spoken(text).replace(path,''))&&!target(text))return false;
 // Require a simple follow-up with no unrelated destination modifiers.
 const follow=new RegExp('^(?:please\\s+)?(?:read|check|show(?: me)?|open|fetch|view|review|summari[sz]e|get)\\s+(?:the file\\s+)?'+esc(path)+'(?:\\s+(?:in|from)\\s+(?:that repo(?:sitory)?|the same repo(?:sitory)?|the repo(?:sitory)?|'+esc(repo)+'))?(?:\\s+please)?[.!?]*$','i');
 return follow.test(spoken(text).trim());
}
function withinUserRequest(operation, args, text, risk, previousUserRequest='') {
  if (risk === 'read') {
    if (!safeReadName(operation)) return false;
    if(operation===GITHUB_CONTENT)return !hasSensitiveValue(args,operation)&&githubContentScope(args,text,previousUserRequest);
    if(operation==='GMAIL_FETCH_EMAILS'){
      const exact=exactGmailMetadataRequest(text)||exactGmailSubjectCountRequest(text);if(exact)return gmailExactMetadataArgs(args,exact);
      if(looksLikeExactSubjectCount(text))return false;
      if(gmailSubjectDateOnly(text)&&/\bexact query\b/i.test(text))return false;
    }
    if(!safeRequestText(text)||hasSensitiveValue(args,operation))return false;
    if (GOOGLE_READS.has(operation)) return googleDirectScope(operation,args,text);
    // A direct export of the user's own recent inbox is a bounded read.
    if(operation==='GMAIL_FETCH_EMAILS'&&
       /^(?:please )?(?:create|make|generate) (?:an? )?(?:pdf|docx|xlsx|pptx?|txt|csv) (?:using|from|of) my (?:recent |latest )?(?:emails|gmail|inbox)[.!?]*$/i.test(text.trim())){
      return Number.isInteger(args?.max_results)&&args.max_results>0&&args.max_results<=10&&
        Object.keys(args).every(k=>['max_results','user_id','query','include_payload'].includes(k))&&
        (!('user_id' in args)||args.user_id==='me')&&(!('query' in args)||args.query==='in:inbox')&&
        (!('include_payload' in args)||typeof args.include_payload==='boolean');
    }
    // An explicit Notion notes destination permits a matching title lookup only.
    if (/^NOTION_SEARCH(?:_NOTION_PAGE)?$/.test(operation) &&
        /^(?:please\s+)?(?:create|make|write|prepare|generate)\b/i.test(text) &&
        /\bnotes?\b/i.test(text) && /\b(?:in|to|into|on)\s+(?:my\s+)?notion\b/i.test(text) &&
        !/\b(?:gmail|drive|sheets|slack|github|email|send|delete|share)\b/i.test(text) &&
        typeof args?.query==='string' && Object.keys(args).every(k=>['query','page_size'].includes(k)) &&
        (args.page_size===undefined||Number.isSafeInteger(args.page_size)&&args.page_size>=1&&args.page_size<=50)) {
      const q=normal(args.query);
      const subject=normal(text.split(/\b(?:in|to|into|on)\s+(?:my\s+)?notion\b/i)[0]);
      if(!/\bnotes?\b/.test(subject)||/\b(?:and|then|also|except|instead|but|from)\b/.test(subject))return false;
      return q.length>=3 && (' '+subject+' ').includes(' '+q+' ') &&
        q.split(' ').some(w=>!['create','make','write','prepare','generate','notes','note','detailed','please','pages','around'].includes(w)&&w.length>=3);
    }
    const direct=requestMatchesApp(operation,text)&&READ_INTENT.test(text);
    const context=operation==='GMAIL_FETCH_EMAILS'&&gmailContextMatches(args,text,previousUserRequest);
    if (!direct&&!context) return false;
    if (operation==='GMAIL_LIST_LABELS') {
      return direct&&!OTHER_APP.test(text)&&/^(?:please )?(?:list|show(?: me)?|check|get) (?:my |the )?(?:gmail labels|labels in (?:my )?gmail)(?: please)?[.!?]*$/i.test(text.trim())&&Object.keys(args||{}).every(k=>k==='user_id')&&readArgumentsWithinRequest(args,text,operation);
    }
    if (GMAIL_LIST_READS.has(operation)) {
      if(metadataOnlyFor(operation,text))return false; // aliases have no proven payload projection
      if(!gmailQueryInScope(args,text,direct,operation)||OTHER_APP.test(text))return false;
    }
    if (operation==='GMAIL_FETCH_EMAILS') {
      // Count/header-only intent must explicitly request the provider metadata
      // projection rather than accidentally rely on a full-content default.
      if(metadataOnlyFor(operation,text)&&(args?.include_payload!==false||args?.verbose===true))return false;
      // Never broaden a named Gmail search to the whole inbox by omitting
      // the query. Safe exact Gmail selectors are handled above; body and
      // routing options remain manual by default.
      if (!gmailQueryInScope(args,text,direct)||OTHER_APP.test(text)&&!/\bgmail\b/i.test(text)) return false;
    }
    if (['NOTION_SEARCH','NOTION_SEARCH_NOTION_PAGE'].includes(operation)) {
      // A named page search must not silently turn into an unfiltered workspace
      // enumeration; only a directly requested broad page list may omit query.
      const broad=/^(?:please )?(?:list|show(?: me)?|find|search|check|get) (?:all |my |the )?(?:notion (?:pages|databases)|pages in notion|databases in notion)(?: please)?[.!?]*$/i.test(text.trim());
      if(typeof args?.query!=='string'||!args.query.trim()){if(!broad)return false;}
    }
    return readArgumentsWithinRequest(args,text,operation);
  }
  return risk === 'write' && requestMatchesApp(operation,text) && routineWriteWithinRequest(operation,args,text);
}
// Only a genuine, explicit current Gmail metadata-only read can normalize
// the omitted/boolean payload selector. No request scope is expanded: all
// original selectors and numeric ceilings must independently match the user.
function gmailMetadataProjection(operation,args,text){
 if(operation==='GMAIL_FETCH_EMAILS'){
   const exact=exactGmailMetadataRequest(text)||exactGmailSubjectCountRequest(text);
   if(exact)return gmailExactMetadataArgs(args,exact,{project:true})?{...args,query:exact.query,include_payload:false}:args;
   if(looksLikeExactSubjectCount(text)||gmailSubjectDateOnly(text)&&/\bexact query\b/i.test(text))return args;
 }
 if(operation!=='GMAIL_FETCH_EMAILS'||!safeRequestText(text)||!metadataOnlyFor(operation,text)||!APP_TERMS.gmail.test(text)||!READ_INTENT.test(text)||WRITE_INTENT.test(text)||OTHER_APP.test(text)||!args||typeof args!=='object'||Array.isArray(args))return args;
 if(Object.hasOwn(args,'include_payload')&&typeof args.include_payload!=='boolean')return args;
 if(args.include_payload===false)return args;
 const projected={...args,include_payload:false};
 return withinUserRequest(operation,projected,text,'read')?projected:args;
}
function preApprovalKind(request) {
  if (request?.kind !== 'composio' || request.forceManual === true || request.signal?.aborted ||
      request.verifiedConnection !== true || request.withinUserRequest !== true ||
      request.verifiedSchema !== true || typeof request.version !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,80}$/.test(request.version) ||
      typeof request.operation !== 'string' || !/^[A-Z][A-Z0-9_]{1,119}$/.test(request.operation) ||
      request.operation.startsWith('COMPOSIO_') || hasSensitiveValue(request.exactArgs, request.operation)) return null;
  if (request.details?.risk === 'read' && request.verifiedRead === true && safeReadName(request.operation) &&
      (!(GOOGLE_READS.has(request.operation)||GITHUB_READS.has(request.operation)) || request.verifiedReadConnection === true)) return 'verified_read';
  if (request.details?.risk === 'write' && request.verifiedWrite === true &&
      Object.hasOwn(ROUTINE_WRITES, request.operation) && !HIGH_IMPACT.test(request.operation)) {
    const keys = Object.keys(request.exactArgs || {});
    if (keys.length === 1 && ROUTINE_WRITES[request.operation].includes(keys[0]) &&
        typeof request.exactArgs[keys[0]] === 'string' && request.exactArgs[keys[0]].trim().length >= 2 &&
        request.exactArgs[keys[0]].length <= 120 && !/[@\r\n]|https?:\/\//i.test(request.exactArgs[keys[0]])) return 'routine_write';
  }
  return null;
}
function createAutoApprovalPolicy({ getAccount, isAvailable = () => true, getConsentKey = getAccount, canPersist = () => true, getUnavailableReason = () => null, store } = {}) {
  const memory = new Map();
  const persistence = store || { read: key => memory.get(key), write: (key,value) => memory.set(key,value) };
  const revoked = new Set();
  const storageErrors = new Set();
  const account = () => String(getAccount?.() || '');
  const consentKey = () => String(getConsentKey?.() || '');
  function status() {
    const key = consentKey();
    const available = Boolean(account() && key && isAvailable() && canPersist());
    let configured = false;
    if (key && canPersist() && !revoked.has(key)) {
      try {
        const saved = persistence.read(key);
        // Old ephemeral files, arbitrary booleans or expired records are never migrated.
        configured = saved?.version === 1 && saved?.enabled === true && Object.keys(saved).length === 2;
      } catch {}
    }
    return { available, configured, enabled: available && configured, expiresAt: null, unavailableReason: available ? null : (getUnavailableReason() || null), ...(storageErrors.has(key) && {storageError:true}) };
  }
  function enable(expectedAccount) {
    const key = consentKey();
    if (!status().available || !expectedAccount || account() !== String(expectedAccount)) return status();
    try {
      persistence.write(key,{version:1,enabled:true}); revoked.delete(key); storageErrors.delete(key);
    } catch { revoked.add(key); storageErrors.add(key); return status(); }
    return status();
  }
  function disable() {
    const key = consentKey();
    if (!key) return status();
    revoked.add(key); // immediately revoke even if disk fails
    try { persistence.write(key,{version:1,enabled:false}); storageErrors.delete(key); }
    catch {
      try { if (!persistence.remove) throw Error(); persistence.remove(key); storageErrors.delete(key); }
      catch { storageErrors.add(key); }
    }
    return status();
  }
  function shouldApprove(request) {
    if (!account() || !isAvailable() || String(request?.account || '') !== account()) return false;
    const kind = preApprovalKind(request);
    return kind === 'verified_read' || (kind === 'routine_write' && status().enabled);
  }
  return { status, enable, disable, shouldApprove };
}
module.exports = { createAutoApprovalPolicy, withinUserRequest, preApprovalKind, safeReadName, gmailMetadataProjection, gmailSubjectDateOnly, gmailSubjectDateLimit, exactGmailMetadataRequest, exactGmailSubjectCountRequest, githubSafeContentArgs, GITHUB_READS, safeRequestText };
