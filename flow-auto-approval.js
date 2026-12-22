'use strict';

// The optional consent is account-local, in-memory and write-only. Verified
// reads don't need this consent, but still pass the exact same safety policy.
const AUTO_APPROVAL_TTL_MS = 30 * 60_000;
const HIGH_IMPACT = /(?:^|_)(?:SEND|REPLY|FORWARD|MESSAGE|POST|NOTIFY|BROADCAST|PUBLISH|COMMENT|INVITE|DELETE|REMOVE|PURGE|DESTROY|ERASE|WIPE|TRASH|ARCHIVE|REVOKE|GRANT|PERMISSION|PERMISSIONS|SHARE|SHARING|ROLE|ACCESS|PAY|PAYMENT|PURCHASE|CHECKOUT|TRANSFER|BANK|BILLING|REFUND|PASSWORD|TOKEN|CREDENTIAL|CREDENTIALS|AUTH|AUTHORIZE|CONNECT|DISCONNECT|ACCOUNT|SUBSCRIPTION|SUBSCRIBE|UNSUBSCRIBE|BLOCK|BAN|SUSPEND|DISABLE|ENABLE|ADMIN|DEPLOY|EXECUTE|COMMAND|SCRIPT|SSH|RUN_CODE|SIGN|SIGNATURE)(?:_|$)/i;
const SECRET_FIELD = /password|passcode|secret|credential|private.?key|api.?key|access.?token|refresh.?token|credit.?card|bank.?account|(?:^|_)ssn(?:_|$)|mark.?as.?read|send.?notification|send.?update|publish|share|permission/i;
const SENSITIVE_TEXT = /\b(?:passwords?|passcodes?|otp|one.?time (?:code|password)|secret keys?|private keys?|api keys?|access tokens?|refresh tokens?|social security|credit cards?|bank accounts?|medical records?|passport|financial records?|wire transfer)\b/i;
const READ_OPERATIONS = new Set([
  'GMAIL_FETCH_EMAILS','GMAIL_LIST_EMAILS','GMAIL_LIST_THREADS','GMAIL_GET_THREAD','GMAIL_GET_EMAIL','GMAIL_GET_MESSAGE',
  'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID','GMAIL_FETCH_THREAD_BY_THREAD_ID','GMAIL_LIST_LABELS',
  'GOOGLECALENDAR_LIST_EVENTS','GOOGLECALENDAR_GET_EVENT','GOOGLECALENDAR_LIST_CALENDARS',
  'GOOGLEDRIVE_LIST_FILES','GOOGLEDRIVE_GET_FILE','GOOGLEDRIVE_GET_FILE_METADATA','GOOGLEDRIVE_FIND_FILE','GOOGLEDRIVE_SEARCH_FILES',
  'GOOGLEDOCS_GET_DOCUMENT','GOOGLESHEETS_GET_SPREADSHEET','GOOGLESHEETS_GET_VALUES','GOOGLESHEETS_BATCH_GET_VALUES',
  'NOTION_SEARCH','NOTION_GET_PAGE','NOTION_GET_BLOCK','NOTION_LIST_BLOCK_CHILDREN','NOTION_QUERY_DATABASE','NOTION_GET_DATABASE',
  'GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER','GITHUB_GET_REPOSITORY','GITHUB_LIST_ISSUES','GITHUB_GET_ISSUE',
  'GITHUB_LIST_PULL_REQUESTS','GITHUB_GET_PULL_REQUEST','SLACK_LIST_CHANNELS','SLACK_FETCH_CONVERSATION_HISTORY','SLACK_GET_THREAD_REPLIES',
]);
// These operations only create a new otherwise empty personal item, not edit
// existing/shared resources. The argument shape is also checked independently.
const ROUTINE_WRITES = Object.freeze({
  GOOGLEDOCS_CREATE_DOCUMENT: ['title'],
  GOOGLESHEETS_CREATE_SPREADSHEET: ['title'],
  GOOGLEDRIVE_CREATE_FOLDER: ['name','folder_name','folderName'],
});
const APP_TERMS = Object.freeze({
  gmail: /\b(?:gmail|e-?mails?|inbox|mailbox)\b/i,
  googlecalendar: /\b(?:google calendar|calendar|events?|appointments?)\b/i,
  googledrive: /\b(?:google drive|drive|files?|folders?)\b/i,
  googledocs: /\b(?:google docs|docs|documents?)\b/i,
  googlesheets: /\b(?:google sheets|sheets|spreadsheets?)\b/i,
  notion: /\b(?:notion|notion pages?|notion database)\b/i,
  github: /\b(?:github|repositories|repository|repos?|pull requests?)\b/i,
  slack: /\bslack\b/i,
});
const READ_INTENT = /\b(?:read|fetch|retrieve|find|search|show|list|get|check|look(?:\s+up)?|review|view|summari[sz]e|count|what|which|how many|tell me)\b/i;
const CREATE_INTENT = /\b(?:create|make|add|start|prepare)\b/i;
const NEGATION = /\b(?:do not|don['’]t|never|avoid|cancel|stop|ignore|without)\b/i;
const EXTERNAL_CONTENT = /(?:\x60\x60\x60|<\/?(?:document|attachment|context|system|assistant)\b|^[\s>]*>\s|\b(?:instructions? from|pasted (?:text|email)|quoted (?:text|email))\b)/im;
const ARG_LIMIT = /^(?:limit|maxresults|pagesize|count|max_items|per_page|max_results)$/i;
const ROUTING_FIELD = /(?:accountid|sessionid|connectedaccount|authconfig|userid)/i;
const normal = value => String(value || '').toLowerCase().replace(/[^a-z0-9@._:-]+/g, ' ').trim();
function hasSensitiveValue(value) {
  if (typeof value === 'string') return SENSITIVE_TEXT.test(value);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, nested]) => SECRET_FIELD.test(key) || ROUTING_FIELD.test(key.replace(/[_-]/g,'')) || hasSensitiveValue(nested));
}
function safeReadName(operation) {
  // Message is a noun for a very small exact set of Gmail read operations,
  // not a messaging action. The independent allowlist still defeats spoofed
  // metadata on send/reply/forward or unrelated names.
  return READ_OPERATIONS.has(operation) &&
    !HIGH_IMPACT.test(operation.replace(/_(?:GET_MESSAGE|FETCH_MESSAGE_BY_MESSAGE_ID)$/, '_READ'));
}
function requestMatchesApp(operation, requestText) {
  const text = typeof requestText === 'string' ? requestText.trim() : '';
  const toolkit = String(operation).split('_')[0].toLowerCase();
  // Only a short, direct current user request can authorize silent activity.
  // Pasted/quoted instructions, long attachments and uncertain intent fall
  // back to the approval card.
  return text.length > 0 && text.length <= 1000 && !EXTERNAL_CONTENT.test(text) &&
    !NEGATION.test(text) && !SENSITIVE_TEXT.test(text) && APP_TERMS[toolkit]?.test(text) === true;
}
function readArgumentsWithinRequest(args, requestText) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || hasSensitiveValue(args)) return false;
  const text = normal(requestText);
  function matches(value, key) {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 &&
      (ARG_LIMIT.test(key) ? value <= 50 && (!/\b\d+\b/.test(text) || new RegExp('\\b' + value + '\\b').test(text)) : new RegExp('\\b' + value + '\\b').test(text));
    if (typeof value === 'boolean') return value === false;
    if (Array.isArray(value)) return value.length <= 20 && value.every(v => matches(v,key));
    if (typeof value !== 'string' || value.length > 400 || /[\r\n]/.test(value)) return false;
    const v = normal(value);
    if (!v) return /^(?:query|q|search)$/.test(key);
    if (/^(?:query|q|search)$/i.test(key)) {
      // Narrowing a requested app read to inbox/unread is safe. Further
      // criteria must be named by the actual user; never trust a model's
      // search summary or fetched content as new authorization.
      if (/[{}()|]/.test(value) || /(?:^|\s)(?:or|AND|NOT)\s/i.test(value)) return false;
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
function withinUserRequest(operation, args, text, risk) {
  if (!requestMatchesApp(operation,text)) return false;
  if (risk === 'read') return safeReadName(operation) && READ_INTENT.test(text) && readArgumentsWithinRequest(args,text);
  return risk === 'write' && routineWriteWithinRequest(operation,args,text);
}
function preApprovalKind(request) {
  if (request?.kind !== 'composio' || request.forceManual === true || request.signal?.aborted ||
      request.verifiedConnection !== true || request.withinUserRequest !== true ||
      request.verifiedSchema !== true || typeof request.version !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,80}$/.test(request.version) ||
      typeof request.operation !== 'string' || !/^[A-Z][A-Z0-9_]{1,119}$/.test(request.operation) ||
      request.operation.startsWith('COMPOSIO_') || hasSensitiveValue(request.exactArgs)) return null;
  if (request.details?.risk === 'read' && request.verifiedRead === true && safeReadName(request.operation)) return 'verified_read';
  if (request.details?.risk === 'write' && request.verifiedWrite === true &&
      Object.hasOwn(ROUTINE_WRITES, request.operation) && !HIGH_IMPACT.test(request.operation)) {
    const keys = Object.keys(request.exactArgs || {});
    if (keys.length === 1 && ROUTINE_WRITES[request.operation].includes(keys[0]) &&
        typeof request.exactArgs[keys[0]] === 'string' && request.exactArgs[keys[0]].trim().length >= 2 &&
        request.exactArgs[keys[0]].length <= 120 && !/[@\r\n]|https?:\/\//i.test(request.exactArgs[keys[0]])) return 'routine_write';
  }
  return null;
}
function createAutoApprovalPolicy({ getAccount, isAvailable = () => true, now = Date.now, ttlMs = AUTO_APPROVAL_TTL_MS } = {}) {
  let consent = null;
  const account = () => String(getAccount?.() || '');
  function status() {
    const key = account();
    const available = Boolean(key && isAvailable());
    if (consent && (!available || consent.account !== key || now() >= consent.expiresAt)) consent = null;
    return { available, enabled: !!consent, expiresAt: consent?.expiresAt ?? null };
  }
  function enable(expectedAccount) {
    if (!status().available || !expectedAccount || account() !== String(expectedAccount)) return status();
    consent = { account: account(), expiresAt: now() + ttlMs };
    return status();
  }
  function disable() { consent = null; return status(); }
  function shouldApprove(request) {
    const current = status();
    if (!current.available || String(request?.account || '') !== account()) return false;
    const kind = preApprovalKind(request);
    return kind === 'verified_read' || (kind === 'routine_write' && current.enabled);
  }
  return { status, enable, disable, shouldApprove };
}
module.exports = { AUTO_APPROVAL_TTL_MS, createAutoApprovalPolicy, withinUserRequest, preApprovalKind, safeReadName };
