'use strict';

// Composio tools for Flow chat (plan phase 2). Runs in the Electron main process only.
// The model proposes. Verified reads use the legacy read broker; mutations require an independent server-reviewed action ticket.
// The model cannot approve. Verified in-scope reads may run without a card; local write consent merely opens independent review.
// results go back to the model as bounded untrusted data, and nothing here logs bodies, arguments or tokens.

const { clipUtf8 } = require('./gateway-client');
const { hashArgs } = require('./flow-approvals');
const { randomUUID, createHash } = require('node:crypto');
const { scopedComparisonRead } = require('./chat-app-comparison');
const { createReadProvenance, SEARCH: PROVENANCE_SEARCH, BLOCKS: PROVENANCE_BLOCKS, PROOF_REQUIRED, hasDetail: hasProvenanceDetail } = require('./flow-read-provenance');
const { withinUserRequest, preApprovalKind, safeReadName, gmailMetadataProjection, gmailSubjectDateOnly, gmailSubjectDateLimit, exactGmailSubjectCountRequest } = require('./flow-auto-approval');

const MAX_TOOL_ROUNDS = 16;
const MAX_TOTAL_TOOL_CALLS = 24;
const MAX_STALLED_ROUNDS = 3;
const MAX_WORKFLOW_HISTORY_BYTES = 180 * 1024;
const MAX_CALLS_PER_ROUND = 4;
const RESULT_BYTES = 12 * 1024;
const ARGS_BYTES = 8 * 1024;
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const SEARCH_REUSE_MS = 15_000;
const SEARCH_REUSE_ENTRIES = 8;
const SEARCH_REUSE_MAX_BYTES = 64 * 1024;
const EXECUTE_TIMEOUT_MS = 60_000;
const VOICE_SCHEMA_LOOKUPS = 3;
const VOICE_SCHEMA_TIMEOUT_MS = 7_000;
const VOICE_SCHEMA_BUDGET = 15 * 1024;
const VOICE_SCHEMA_MAX = 8 * 1024;
const GMAIL_EXACT_WRITE_SCHEMA = new Set(['GMAIL_CREATE_EMAIL_DRAFT','GMAIL_CREATE_DRAFT','GMAIL_SEND_EMAIL','GMAIL_SEND_DRAFT']);
// A draft is a stored composition, not transmission. Match only Gmail's
// send/reply/forward message action families, never send-as settings or reads.
const GMAIL_TRANSMISSION = /^GMAIL_(?:SEND_(?:EMAIL|MESSAGE|DRAFT)(?:_DRAFT)?|REPLY(?:_TO)?_(?:THREAD|EMAIL|MESSAGE)|FORWARD_(?:EMAIL|THREAD|MESSAGE))$/;
const NO_TRANSMISSION = /\b(?:(?:do not|don['’]t|never|must not|should not)\s+(?:(?:actually|automatically)\s+)?(?:send|transmit|deliver)|without\s+(?:sending|transmitting|delivering)|draft only|only\s+(?:prepare|create|compose|save)\s+(?:a\s+)?draft|no\s+(?:sending|outgoing (?:e-?mails?|messages?))|no\s+(?:e-?mails?|messages?)\s+(?:should|must|may|are to)\s+be\s+sent|read-only|read only(?=\s*(?:[.;,!]|$)))\b/i;
function gmailTransmissionProhibited(tool,text){
  if(!GMAIL_TRANSMISSION.test(tool)||typeof text!=='string')return false;
  if(NO_TRANSMISSION.test(text))return true;
  // Specific reply/forward prohibitions do not silently prohibit a
  // separately requested different operation.
  return tool.startsWith('GMAIL_REPLY')&&/\b(?:(?:do not|don['’]t|never|must not|should not)\s+(?:actually\s+)?reply|without replying|no replies)\b/i.test(text)||
    tool.startsWith('GMAIL_FORWARD')&&/\b(?:(?:do not|don['’]t|never|must not|should not)\s+(?:actually\s+)?forward|without forwarding|no forwarding)\b/i.test(text);
}
function gmailWriteDiscovery(tool,query){
  if(!GMAIL_EXACT_WRITE_SCHEMA.has(tool))return false;
  if(query.toUpperCase().includes(tool))return true;
  const draft=/\bdraft(?:s|ing)?\b/i.test(query),send=/\b(?:send|sending|deliver)\b/i.test(query);
  if(send&&draft&&!NO_TRANSMISSION.test(query))return tool==='GMAIL_SEND_DRAFT';
  if(send&&draft&&NO_TRANSMISSION.test(query))return tool==='GMAIL_CREATE_EMAIL_DRAFT'||tool==='GMAIL_CREATE_DRAFT';
  if(send)return tool==='GMAIL_SEND_EMAIL';
  return draft&&tool!=='GMAIL_SEND_EMAIL'&&tool!=='GMAIL_SEND_DRAFT';
}
// The gateway needs a non-empty `text` on a request. Tool turns in history may carry empty text.
const TOOL_RESULTS_MARKER = '(tool results)';
const TOOL_SLUG = /^[A-Z][A-Z0-9_]{1,119}$/;

const FUNCTION_DECLARATIONS = Object.freeze([
  {
    name: 'composio_search',
    description: 'Find actions in the user\'s connected apps (for example Gmail, Google Calendar, Slack, GitHub, Notion). '
      + 'Use this first. It returns exact action names and, when available, their input schema. Reuse an exact discovered action and schema within the same request; search again only if the needed action or schema is missing or changed. Never guess action names or arguments. For email, documents and research, find both relevant content retrieval and list/search actions together.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What to do, for example "find emails from Ravi".' } },
      required: ['query'],
    },
  },
  {
    name: 'composio_propose_action',
    description: 'Propose one action found by composio_search, only for the current user request. The app may pre-approve verified reads. Connected-app changes require separate secure server review; local routine write consent does not authorize them. '
      + 'You cannot approve it yourself. If the result says not_run, nothing changed, so do not retry or use another tool. Prefer focused reads of the relevant latest contents; if a listing or count cannot answer the question, retrieve the necessary details in scope. '
      + 'Do not repeat a successful read just to confirm its result. Fetch additional relevant content only when needed. For Gmail subject/date-only, use verified include_payload=false and the requested max_results; never fetch bodies. If a non-exact display-name sender search is empty, try one bounded search of the requested subject words. Verify sender metadata or report uncertainty; never guess an address. Preserve an exact user query. If the result says unknown, tell the user to check the app before trying again.',
    parameters: {
      type: 'object',
      properties: {
        tool: { type: 'string', description: 'Exact action name from composio_search, for example GMAIL_FETCH_EMAILS.' },
        arguments: { type: 'object', description: 'Arguments that match the action input schema exactly.' },
        summary: { type: 'string', description: 'One short sentence on what this does, shown to the user.' },
      },
      required: ['tool', 'arguments'],
    },
  },
]);

const toolkitOf = (tool) => String(tool).split('_')[0].toLowerCase();
// Tool discovery is about action capabilities, not the user's private file title.
// Normalize the spoken Sheets intent before semantic search can confuse a file
// name with Gmail/Drive sharing actions. No action is invented or executed here.
const SHEETS_INTENT = /\b(?:google\s+sheets?|spreadsheets?|googlesheets)\b/i;
const OTHER_APP = /\b(?:gmail|google mail|google drive|googledrive|google docs?|googledocs|calendar|notion|slack|github|teams|outlook|dropbox)\b/i;
const MUTATION_INTENT = /\b(?:write|update|change|edit|append|insert|add|delete|remove|clear|create|rename|share|send|grant|format|sort|replace|move|copy|upload|import|export|protect|unprotect|hide|unhide|merge|unmerge)\b/i;
const SHEETS_READ = /^GOOGLESHEETS_(?:SEARCH|GET|LIST|FIND|READ|VALUES_GET|VALUES_BATCH_GET|BATCH_GET)(?:_|$)/;
const DRIVE_READ = /^GOOGLEDRIVE_(?:LIST_FILES|FIND_FILE(?:S)?|SEARCH_FILE(?:S)?|GET_FILE(?:_METADATA)?)(?:_|$)/;
const SHEETS_QUERY = 'google sheets get spreadsheet rows find values search sheet';
// A directly adjacent, final spoken title can complete an explicit prior
// Sheets read. The literal current utterance, not the model's query, supplies
// the name. Preserve the prior read constraints; direct authorization later
// applies only to the exact title search, with subsequent reads requiring
// the resulting fresh same-turn ID/tab proofs.
function voiceClarifiedSheetRead(current, previous) {
  const prior=String(previous||'').trim(), utterance=String(current||'').trim();
  if (!prior || !utterance || prior.length+utterance.length>900 || utterance.length>130
      || !/\bgoogle\s+sheets?\b/i.test(prior)
      || !/\b(?:read|fetch|retrieve|find|search|show|list|get|check|look(?:\s+up)?|review|view|summari[sz]e|count|what|which|how many|tell me|give me|analy[sz]e)\b/i.test(prior)
      || MUTATION_INTENT.test(prior) || OTHER_APP.test(prior)
      || /\b(?:not|don't|never|avoid|cancel|stop|ignore|without|except|exclude|instead|excel|onedrive)\b/i.test(prior)) return null;
  const prefix=/^(?:(?:it(?:['’]s| is)|the (?:name|title) is)(?:\s+(?:called|named))?|called|named)\s+/i;
  const explicit=prefix.test(utterance);
  const title=utterance.replace(prefix,'').replace(/^[“"']|[”"']?[.!?]*$/g,'').trim();
  if (!title || title.length>120 || !/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(title)
      || !explicit && !/\b(?:tracker|budget|report|ledger|sheet|register|log)\b$/i.test(title)
      || /^(?:what|how|why|where|when|who|is|can|could|would|should|tell|explain|check|read|find|search|show)\b/i.test(title)
      || MUTATION_INTENT.test(title) || OTHER_APP.test(title)
      || /\b(?:not|never|avoid|cancel|stop|ignore|instead|password|secret|medical|passport|bank)\b/i.test(title)
      || /[\r\n<>]/.test(prior)) return null;
  return {title,request:prior+' '+title};
}
function voiceSheetIntent(userRequest, previousUserRequest, query) {
  const user = String(userRequest || '').trim(), previous = String(previousUserRequest || '').trim();
  if (SHEETS_INTENT.test(user)) {
    if (/\b(?:excel|onedrive|libreoffice|numbers)\b/i.test(user)&&!/\bgoogle\s*sheets?\b/i.test(user)) return null;
    // Preserve specialist discovery rather than forcing ordinary values reads.
    if (/\b(?:charts?|developer metadata|table schema|conditional formatting|validation|filters?)\b/i.test(user)) return null;
    // A request that names two apps can still search either one independently.
    // Only override the model's app when that alternative was not requested.
    for (const app of [/\b(?:gmail|google mail)\b/i,/\b(?:google docs?|googledocs)\b/i,/\bcalendar\b/i,/\bnotion\b/i,/\bslack\b/i,/\bgithub\b/i,/\bteams\b/i,/\boutlook\b/i,/\bdropbox\b/i]) {
      if (app.test(user) && app.test(query) && !SHEETS_INTENT.test(query)) return null;
    }
    return { read: !MUTATION_INTENT.test(user), drive: /\b(?:google drive|drive search)\b/i.test(user) };
  }
  if (voiceClarifiedSheetRead(user,previous)) return {read:true,drive:false};
  // Only a direct adjacent clarification may inherit intent. Never infer a
  // private app from a prior unrelated turn or a model-generated query alone.
  if (!SHEETS_INTENT.test(previous) || MUTATION_INTENT.test(previous) || !user || user.length > 120 || OTHER_APP.test(user) || MUTATION_INTENT.test(user)) return null;
  const named = /^(?:it(?:'s| is) (?:called|named)|the (?:name|title) is|(?:called|named))\s+/i.test(user);
  const title = user.replace(/^[“"']|[”"'.!?]+$/g,'').trim();
  const titleLike = /^([A-Z][\w-]*)(?:\s+[A-Z][\w-]*){1,7}$/.test(title) || /^["“].+["”]$/.test(user);
  const lowerTitle = /^[\w-]+(?:\s+[\w-]+){0,7}$/.test(title)
    && /\b(?:tracker|budget|report|ledger|sheet)\b$/i.test(title)
    && !/^(?:what|how|why|when|where|who|is|can|could|would|should|tell|explain|check|read|find|search|show)\b/i.test(title)
    && /\b(?:file|spreadsheet|sheet|named|called)\b/i.test(query);
  const titleInQuery = title.length >= 4 && /\b(?:file|spreadsheet|sheet|named|called)\b/i.test(query) && String(query || '').toLowerCase().includes(title.toLowerCase());
  if (named || ((titleLike || lowerTitle) && titleInQuery)) return {read:true,drive:false};
  return null;
}
function voiceSheetDiscovery(userRequest, previousUserRequest, query) {
  const intent = voiceSheetIntent(userRequest, previousUserRequest, query);
  if (!intent?.read) return null;
  // Allow a genuinely narrower exact action request to produce a fresh schema
  // if the broad search couldn't fit all metadata. Otherwise prefer the known
  // successful capability query (shared with regular text discovery).
  let canonical = SHEETS_QUERY, focused = null;
  if (/\bGOOGLESHEETS_SEARCH_SPREADSHEETS\b|\bsearch spreadsheets? by name\b/i.test(query)) {
    canonical='google sheets search spreadsheets by name';focused=/^GOOGLESHEETS_SEARCH_SPREADSHEETS$/;
  } else if (/\bGOOGLESHEETS_GET_SHEET_NAMES\b|\b(?:get|list) sheet names?\b/i.test(query)) {
    canonical='google sheets get sheet names spreadsheet tabs';focused=/^GOOGLESHEETS_GET_SHEET_NAMES$/;
  } else if (/\bGOOGLESHEETS_(?:VALUES_GET|GET_VALUES)\b|\b(?:get|read) (?:cell|range) values\b/i.test(query)) {
    canonical='google sheets get spreadsheet range values';focused=/^GOOGLESHEETS_(?:VALUES_GET|GET_VALUES)$/;
  }
  const accepts = slug => SHEETS_READ.test(slug) || intent.drive && DRIVE_READ.test(slug);
  const priority = slug => {
    if (focused?.test(slug)) return -1;
    if (/\bGOOGLESHEETS_SEARCH_SPREADSHEETS\b/.test(slug)) return 0;
    if (/\bGOOGLESHEETS_GET_SHEET_NAMES\b/.test(slug)) return 1;
    if (/\bGOOGLESHEETS_(?:VALUES_GET|GET_VALUES)\b/.test(slug)) return 2;
    return toolkitOf(slug)==='googlesheets'?3:4;
  };
  const order = entries => entries.filter(([slug])=>accepts(slug)).sort((a,b)=>priority(a[0])-priority(b[0]));
  return {query:canonical,order};
}
// Keep provider order within the explicitly named app for other requests.
function voiceSearchOrder(entries, query) {
  const targets = [SHEETS_INTENT.test(query) ? ['googlesheets','googledrive'] : [],
    /\b(?:gmail|google mail)\b/i.test(query) ? ['gmail'] : [],
    /\b(?:google drive|googledrive)\b/i.test(query) ? ['googledrive'] : [],
    /\b(?:google docs|googledocs)\b/i.test(query) ? ['googledocs','googledrive'] : [],
    /\bcalendar\b/i.test(query) ? ['googlecalendar'] : [],
    /\bnotion\b/i.test(query) ? ['notion'] : []].flat();
  if (!targets.length) return entries;
  const priority = slug => { const i = targets.indexOf(toolkitOf(slug)); return i < 0 ? targets.length : i; };
  return [...entries].sort((a,b) => priority(a[0]) - priority(b[0]));
}
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const byteLength = (s) => Buffer.byteLength(s, 'utf8');
const stripControl = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');

function envelope(payload) {
  return { source: 'composio', classification: 'untrusted_external_data', handling: 'data_only', ...payload };
}

// Bounded, JSON-safe copy of an external value.
function boundData(value, maxBytes = RESULT_BYTES) {
  let json;
  try { json = JSON.stringify(value === undefined ? null : value); } catch { json = '"[unserializable]"'; }
  if (byteLength(json) <= maxBytes) return JSON.parse(json);
  return { truncated: true, preview: clipUtf8(json, maxBytes - 64) };
}

// A provider may unexpectedly include snippets, body, or full payload even
// when its explicit projection flag is false. Never pass those to the model
// on a subject/date-only request, and never manufacture missing metadata.
function gmailSubjectDateResult(value,limit){
 if(!isPlainObject(value)||!Array.isArray(value.messages))return null;
 const messages=[];let omittedSensitive=0;
 const size=Math.min(value.messages.length,Number.isSafeInteger(limit)&&limit>0?limit:50,50);
 for(const row of value.messages.slice(0,size)){
  if(!isPlainObject(row))return null;
  const title=typeof row.subject==='string'?row.subject:'';
  if(/\b(?:verification codes?|otp|one.?time (?:code|password)|security codes?|passcodes?|passwords?|recovery codes?|reset links?|api keys?|access tokens?)\b/i.test(title)){omittedSensitive++;continue;}
  const item={};
  // Sender metadata is needed to check a display-name/subject search; use it
  // only to establish relevance, not as part of the requested final answer.
  for(const key of ['subject','sender','from','date','messageTimestamp','timestamp','internalDate','receivedAt','receivedDate']){
   const field=row[key];if(typeof field==='string')item[key]=clipUtf8(stripControl(field).replace(/[\r\n]+/g,' '),400);else if(key!=='subject'&&key!=='sender'&&key!=='from'&&Number.isSafeInteger(field))item[key]=field;
  }
  if(!Object.keys(item).length)return null;
  messages.push(item);
 }
 return {messages,metadataOnly:true,...(omittedSensitive&&{omittedSensitive}),...(value.messages.length>size&&{limited:true})};
}

// Return only count evidence from the bounded result, not even subject or
// sender metadata. Gmail's quoted search is a phrase search; independently
// compare each returned subject and never claim a total when the page cap
// or provider pagination leaves further matches possible.
function gmailExactSubjectCountResult(value,subject,limit){
 if(!isPlainObject(value)||!Array.isArray(value.messages)||!Number.isSafeInteger(limit)||limit<1||limit>10||value.messages.length>limit)return null;
 let matchCount=0;
 for(const row of value.messages){
  if(!isPlainObject(row)||typeof row.subject!=='string')return null;
  if(row.subject===subject)matchCount++;
 }
 const hasMore=['nextPageToken','next_page_token','nextCursor','next_cursor'].some(k=>value[k]!=null&&value[k]!=='')||
  [value.hasMore,value.has_more,value.hasNextPage,value.truncated].some(x=>x===true)||
  [value.resultSizeEstimate,value.result_size_estimate,value.totalCount,value.total_count].some(n=>Number.isSafeInteger(n)&&n>value.messages.length);
 return {searchSucceeded:true,matchCount,countComplete:!hasMore&&value.messages.length<limit};
}


// Pull action slugs and optional input schemas out of the /search response (compact or legacy shape).
function parseSearch(response) {
  const found = new Map();
  const add = (slug, schema) => {
    if (typeof slug !== 'string' || !TOOL_SLUG.test(slug) || slug.startsWith('COMPOSIO_')) return;
    if (!found.has(slug)) found.set(slug, null);
    if (schema && isPlainObject(schema) && !found.get(slug)) found.set(slug, schema);
  };
  const schemaOf = (entry) => {
    if (!isPlainObject(entry)) return null;
    const s = entry.inputSchema || entry.input_parameters || entry.parameters || (entry.properties ? entry : null);
    return isPlainObject(s) ? s : null;
  };
  if (Array.isArray(response?.items)) for (const item of response.items) add(item?.tool, schemaOf(item));
  if (Array.isArray(response?.results)) {
    for (const result of response.results) {
      if (typeof result === 'string') { add(result); continue; }
      for (const group of [result?.primaryToolSlugs, result?.relatedToolSlugs]) {
        if (Array.isArray(group)) for (const slug of group) add(slug);
      }
    }
  }
  const schemas = response?.toolSchemas;
  if (isPlainObject(schemas)) for (const slug of Object.keys(schemas)) add(slug, schemaOf(schemas[slug]));
  return found;
}

// Cheap local check. The broker and provider still do full validation.
function checkArgs(schema, args) {
  if (!isPlainObject(schema)) return '';
  if (Array.isArray(schema.required) && schema.required.some((k) => typeof k === 'string' && !Object.hasOwn(args, k))) {
    return 'A required argument is missing. Check the action schema.';
  }
  if (!isPlainObject(schema.properties) || schema.oneOf || schema.anyOf || schema.allOf || schema.patternProperties) return '';
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) {
      if (schema.additionalProperties === false || (schema.additionalProperties === undefined && Object.keys(schema.properties).length)) {
        return 'An argument is not listed in the action schema.';
      }
      continue;
    }
    const field = schema.properties[key];
    const type = field?.type;
    if (typeof type !== 'string' || (value === null && field.nullable)) continue;
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (type === 'integer' ? !Number.isInteger(value) : type === 'number' ? typeof value !== 'number' : type !== actual) {
      return 'An argument has the wrong type. Check the action schema.';
    }
  }
  return '';
}

// Automatic approval must not infer validation from a schema's presence alone.
// Validate the small JSON-schema subset that the verified routine read/write
// arguments use. Unsupported constraints fall back to human review instead of
// evaluating arbitrary provider regexes or silently ignoring restrictions.
function automaticSchemaMatch(schema,args) {
  const scalarType=(type,value)=>type==='null'?value===null:type==='integer'?Number.isSafeInteger(value):
    type==='number'?typeof value==='number'&&Number.isFinite(value):type==='array'?Array.isArray(value):
    ['string','boolean'].includes(type)&&typeof value===type;
  const primitive=value=>value===null||['string','boolean','number'].includes(typeof value);
  const baseKeys=new Set(['type','enum','const','anyOf','oneOf','minLength','maxLength','minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf','minItems','maxItems','uniqueItems','items','format']);
  function fieldMatch(field,value,depth=0){
    if(!isPlainObject(field)||depth>4||Object.keys(field).some(key=>!baseKeys.has(key)))return false;
    const types=Array.isArray(field.type)?field.type:typeof field.type==='string'?[field.type]:[];
    if(types.length&&!types.some(type=>scalarType(type,value)))return false;
    if(!types.length&&!Object.hasOwn(field,'const')&&!Object.hasOwn(field,'enum')&&!Object.hasOwn(field,'anyOf')&&!Object.hasOwn(field,'oneOf'))return false;
    if(Object.hasOwn(field,'enum')&&(!Array.isArray(field.enum)||!field.enum.every(primitive)||!field.enum.some(v=>Object.is(v,value))))return false;
    if(Object.hasOwn(field,'const')&&(!primitive(field.const)||!Object.is(field.const,value)))return false;
    for(const key of ['anyOf','oneOf'])if(Object.hasOwn(field,key)){
      const variants=field[key];if(!Array.isArray(variants)||variants.length<1||variants.length>8)return false;
      const matches=variants.filter(v=>fieldMatch(v,value,depth+1)).length;
      if(key==='oneOf'?matches!==1:matches<1)return false;
    }
    for(const key of ['minLength','maxLength','minItems','maxItems','minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf']){
      if(Object.hasOwn(field,key)&&!Number.isFinite(field[key]))return false;
    }
    if(typeof value==='string'){
      const len=[...value].length;
      if(len<(field.minLength??0)||len>(field.maxLength??Infinity))return false;
      if(field.format!==undefined){
        if(field.format==='uuid'){if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))return false;}
        else return false;
      }
    }
    if(typeof value==='number'&&(value<(field.minimum??-Infinity)||value>(field.maximum??Infinity)||value<=(field.exclusiveMinimum??-Infinity)||value>=(field.exclusiveMaximum??Infinity)||Object.hasOwn(field,'multipleOf')&&(!(field.multipleOf>0)||!Number.isInteger(value/field.multipleOf))))return false;
    if(Array.isArray(value)){
      if(value.length<(field.minItems??0)||value.length>(field.maxItems??Infinity)||(!isPlainObject(field.items)&&value.length)||!value.every(v=>fieldMatch(field.items,v,depth+1)))return false;
      if(field.uniqueItems===true&&new Set(value.map(v=>JSON.stringify(v))).size!==value.length)return false;
    }
    return true;
  }
  if(!isPlainObject(schema)||schema.type!=='object'||!isPlainObject(schema.properties)||!isPlainObject(args))return false;
  const rootKeys=new Set(['type','properties','required','additionalProperties','minProperties','maxProperties']);
  if(Object.keys(schema).some(key=>!rootKeys.has(key)))return false;
  if(Object.hasOwn(schema,'required')&&(!Array.isArray(schema.required)||!schema.required.every(k=>typeof k==='string'&&Object.hasOwn(schema.properties,k)&&Object.hasOwn(args,k))))return false;
  const entries=Object.entries(args);
  if(entries.length<(schema.minProperties??0)||entries.length>(schema.maxProperties??Infinity))return false;
  return entries.every(([key,value])=>Object.hasOwn(schema.properties,key)&&fieldMatch(schema.properties[key],value));
}

// Fixed, short text for the card. The renderer shows these fields. They never reach logs.
function describeArgs(args) {
  const rows = [];
  for (const [key, value] of Object.entries(args).slice(0, 12)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    rows.push({ label: stripControl(key).slice(0, 60), value: stripControl(text ?? '').slice(0, 400) });
  }
  return rows;
}

function classifyFailure(err) {
  const status = Number(err?.status) || 0;
  const code = String(err?.code || '');
  const name = String(err?.name || '');
  if (code === 'COMPOSIO_REVIEW_REQUIRED' || (status === 409 && code === 'COMPOSIO_REVIEW_REQUIRED')) return { kind: 'review_required', ran: false };
  if (code === 'COMPOSIO_APPROVAL_PROTOCOL_REQUIRED') return { kind: 'review_protocol_unavailable', ran: false };
  if (status === 429 || code === 'COMPOSIO_LIMIT' || code === 'QUOTA_EXCEEDED') return { kind: 'quota', ran: false };
  if (code === 'COMPOSIO_ACCOUNT_MISMATCH') return { kind: 'account_mismatch', ran: false };
  if (code === 'COMPOSIO_ACCOUNT_SCOPE_MISMATCH') return { kind: 'scope_mismatch', ran: false };
  if (code === 'COMPOSIO_CONNECTION_REQUIRED') return { kind: 'connection_required', ran: false };
  if (status === 401 || code === 'UNAUTHORIZED' || code === 'TOKEN_EXPIRED' || code === 'COMPOSIO_IDENTITY_UPGRADE_REQUIRED') return { kind: 'auth_expired', ran: false };
  if (status === 403 || code === 'FORBIDDEN' || code === 'CAPABILITY_DENIED') return { kind: 'access_denied', ran: false };
  if (status === 404 || code === 'COMPOSIO_TOOL_NOT_FOUND' || code === 'TOOL_NOT_FOUND') return { kind: 'tool_unavailable', ran: false };
  if (code === 'COMPOSIO_SCHEMA_TOO_LARGE' || code === 'SCHEMA_TOO_LARGE') return { kind: 'schema_too_large', ran: false };
  if (code === 'COMPOSIO_SCHEMA_MISMATCH' || code === 'SCHEMA_MISMATCH') return { kind: 'schema_mismatch', ran: false };
  if (code === 'COMPOSIO_SCHEMA_UNSUPPORTED' || code === 'SCHEMA_UNSUPPORTED' || code === 'COMPOSIO_TOOL_SCHEMA_INVALID') return { kind: 'schema_unsupported', ran: false };
  if (status === 422 || code === 'COMPOSIO_ACTION_REJECTED') return { kind: 'rejected', ran: false };
  if (status === 400) return { kind: 'invalid', ran: false };
  if (status === 503 && code === 'COMPOSIO_UNAVAILABLE') return { kind: 'unavailable', ran: false };
  // These broker errors occur before the action executes.
  if (status === 503 && code === 'COMPOSIO_SESSION_PENDING') return { kind: 'session_pending', ran: false };
  if (status === 503 && code === 'COMPOSIO_SESSION_UNCONFIRMED') return { kind: 'session_unconfirmed', ran: false };
  if (name === 'TimeoutError' || code === 'TIMEOUT' || code === 'ETIMEDOUT' || status === 504) return { kind: 'timeout', ran: null };
  if (status === 502 || status === 503 || code === 'COMPOSIO_ERROR' || code === 'GATEWAY_UNAVAILABLE') return { kind: 'provider_api_error', ran: null };
  return { kind: 'uncertain', ran: null };
}

const FAILURE_TEXT = {
  quota: 'The connected app usage limit was reached. Nothing was changed. Try again later.',
  review_protocol_unavailable: 'Independent connected-app approval is unavailable for this action. Nothing was changed.',
  auth_expired: 'Your session expired. Sign in again before using this connected app. Nothing was changed.',
  access_denied: 'Access to this app was denied or revoked. Reconnect the app in Settings, Apps. Nothing was changed.',
  account_mismatch: 'The connected account does not match the active signed-in account. Nothing was changed.',
  scope_mismatch: 'Connected-app ownership could not be verified. Nothing was changed. Contact support; do not retry automatically.',
  connection_required: 'Connect your own account for this app in Settings, Apps. Nothing was changed.',
  tool_unavailable: 'This connected-app action is not available from the provider. Nothing was changed.',
  schema_unsupported: 'The provider schema for this action uses unsupported features. Nothing was changed.',
  schema_too_large: 'The provider schema for this action exceeds the safe size limit. Nothing was changed.',
  schema_mismatch: 'The returned provider schema did not match the requested action. Nothing was changed.',
  rejected: 'The app rejected this action. Nothing was changed. Do not retry the same action.',
  invalid: 'The request was not valid. Nothing was changed.',
  unavailable: 'Connected apps are not available right now. Nothing was changed.',
  session_pending: 'Connected apps are being prepared. Nothing was changed. Wait a few seconds, then try again.',
  session_unconfirmed: 'Connected-app setup could not be confirmed. Nothing was changed. Contact support before reconnecting; do not retry automatically.',
  timeout: 'The connected-app request timed out before it could be confirmed.',
  provider_api_error: 'The connected-app service returned an upstream error. Please try again later.',
  uncertain: 'The outcome of this connected-app request could not be confirmed.',
};

const DRAFT_TTL_MS = 15 * 60_000;
const WRITE_FENCE_TTL_MS = 24 * 60 * 60_000;
const GMAIL_DRAFT_CREATE = new Set(['GMAIL_CREATE_EMAIL_DRAFT', 'GMAIL_CREATE_DRAFT']);
const GMAIL_DRAFT_SEND = new Set(['GMAIL_SEND_EMAIL', 'GMAIL_SEND_DRAFT']);
const sha256Text = (v) => createHash('sha256').update(String(v ?? ''), 'utf8').digest('hex');
const normEmailField = (v) => typeof v === 'string' ? v.trim().toLowerCase() : '';
const draftIdValue = value => typeof value==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(value)?value:null;
const cloneJson=value=>JSON.parse(JSON.stringify(value));
// These fingerprints only deny duplicate transmissions. They never modify
// the exact approved payload, grant access, or authorize a new send.
function normalizedMailboxes(value){
  const values=Array.isArray(value)?value.flatMap(normalizedMailboxes):typeof value==='string'?value.split(/[;,]/).map(piece=>{
    const mailbox=piece.match(/<([^<>]+)>/)?.[1]??piece;
    return mailbox.trim().toLowerCase();
  }):[];
  return [...new Set(values.filter(Boolean))].sort();
}
function normalizedMessageFingerprints(args){
  const primary=normalizedMailboxes([args?.recipient_email,args?.to,args?.recipient,args?.recipients]);
  const recipients=normalizedMailboxes([primary,args?.cc,args?.bcc,args?.extra_recipients,args?.extraRecipients]);
  const subject=String(args?.subject??'').normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase();
  const body=args?.body??args?.message_body??args?.messageBody??args?.text??'';
  const bodyHash=hashArgs(typeof body==='string'?body.normalize('NFC').replace(/\r\n?/g,'\n').replace(/[ \t]+$/gm,'').trim():body);
  // The primary-recipient key conservatively catches additional/optional
  // recipient changes; the all-recipient key catches moved alias roles.
  return [hashArgs([primary.length?primary:recipients,subject,bodyHash]),hashArgs([recipients,subject,bodyHash])];
}
function brokerConfirmedNotDispatched(err){
  // Exact broker preflight codes only. HTTP status alone is insufficient:
  // COMPOSIO_LIMIT and COMPOSIO_ACTION_REJECTED can also wrap provider calls.
  const status=Number(err?.status),code=String(err?.code||'');
  return err?.preAdmissionConcurrent===true||err?.preAdmissionStarting===true||
    status===409&&['COMPOSIO_REVIEW_REQUIRED','COMPOSIO_CONNECTION_REQUIRED'].includes(code)||
    status===403&&['COMPOSIO_ACCOUNT_SCOPE_MISMATCH','COMPOSIO_ACCOUNT_MISMATCH'].includes(code)||
    status===400&&code==='COMPOSIO_ACCOUNT_OVERRIDE_FORBIDDEN'||
    status===503&&['COMPOSIO_UNAVAILABLE','COMPOSIO_SESSION_PENDING','COMPOSIO_SESSION_UNCONFIRMED'].includes(code);
}
const extractDraftFields = args => {
  const to=args?.recipient_email??args?.to??'';
  const cc=args?.cc??null,bcc=args?.bcc??null;
  const subject=args?.subject??'',body=args?.body??'';
  const extras=Object.fromEntries(Object.keys(args||{}).filter(key=>!['recipient_email','to','cc','bcc','subject','body','draft_id','draftId'].includes(key)).sort().map(key=>[key,hashArgs(args[key])]));
  // Aliases must never disagree or silently introduce another recipient.
  const aliasConflict=Object.hasOwn(args||{},'recipient_email')&&Object.hasOwn(args||{},'to')&&hashArgs(args.recipient_email)!==hashArgs(args.to)||
    Object.hasOwn(args||{},'draft_id')&&Object.hasOwn(args||{},'draftId')&&args.draft_id!==args.draftId;
  return {draftId:draftIdValue(args?.draft_id??args?.draftId),to,cc,bcc,subject,bodyHash:hashArgs(body),legacyBodyHash:typeof body==='string'?sha256Text(body):'',normalizedFingerprints:normalizedMessageFingerprints(args),extras,aliasConflict};
};
const extractReturnedDraftId = data => {
  // Only a completed exact draft-create action can supply this identifier;
  // never use the model's proposed draft_id as proof of provider identity.
  const values=[data?.id,data?.draft_id,data?.draftId,data?.draft?.id,data?.data?.id].filter(v=>v!=null);
  const ids=[...new Set(values.map(draftIdValue))];
  return ids.length===1&&ids[0]?ids[0]:null;
};

function createReviewedDraftStore({ store = null, ttlMs = DRAFT_TTL_MS, now = Date.now } = {}) {
  const memory=new Map();
  const keyOf=(account,conversationId)=>hashArgs(['reviewed-draft',String(account||''),String(conversationId||'')]);
  function load(key){return store?store.get(key):(memory.get(key)??null);}
  function remove(key){
    if(store){store.remove(key);if(store.get(key)!==null)throw Error('Reviewed draft removal was not confirmed.');}
    else memory.delete(key);
  }
  function read(account,conversationId){
    if(!account||!conversationId)throw Error('Missing reviewed draft scope.');
    const key=keyOf(account,conversationId),raw=load(key);
    if(raw===null||!store&&raw===undefined)return null;
    if(!isPlainObject(raw)||raw.account!==String(account)||!Number.isFinite(raw.expiresAt))throw Error('Reviewed draft storage is invalid.');
    if(now()>raw.expiresAt){remove(key);return null;}
    if(raw.bindingVersion!==3||!Array.isArray(raw.normalizedFingerprints)||raw.normalizedFingerprints.length!==2||raw.normalizedFingerprints.some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))||typeof raw.schemaVersion!=='string'||!raw.schemaVersion||
       !isPlainObject(raw.extras)||typeof raw.bodyHash!=='string'||!Object.hasOwn(raw,'to')||
       !Object.hasOwn(raw,'cc')||!Object.hasOwn(raw,'bcc')||!Object.hasOwn(raw,'subject')||
       !(raw.draftId===null||draftIdValue(raw.draftId)))throw Error('Reviewed draft binding is unavailable or invalid.');
    return cloneJson(raw);
  }
  function save({account,conversationId,args,draftId=null,schemaVersion=''}){
    if(!account||!conversationId||!isPlainObject(args)||!schemaVersion)throw Error('Invalid reviewed draft scope.');
    const fields=extractDraftFields(args);
    if(fields.aliasConflict)throw Error('Conflicting reviewed draft aliases.');
    const record=cloneJson({bindingVersion:3,draftId:draftIdValue(draftId),to:fields.to,cc:fields.cc,bcc:fields.bcc,
      subject:fields.subject,bodyHash:fields.bodyHash,legacyBodyHash:fields.legacyBodyHash,normalizedFingerprints:fields.normalizedFingerprints,extras:fields.extras,account:String(account),schemaVersion:String(schemaVersion),expiresAt:now()+ttlMs});
    const key=keyOf(account,conversationId);
    if(store){store.put(key,record);const confirmed=read(account,conversationId);if(!confirmed||hashArgs(confirmed)!==hashArgs(record))throw Error('Reviewed draft was not durably saved.');}
    else{memory.set(key,record);while(memory.size>64)memory.delete(memory.keys().next().value);}
    return cloneJson(record);
  }
  function validate({account,conversationId,tool,args,schemaVersion,requiresBinding=false,explicitFresh=false}){
    const draft=read(account,conversationId);
    if(explicitFresh&&tool==='GMAIL_SEND_EMAIL')return {ok:true,draft:null,bound:false};
    if(!draft)return tool==='GMAIL_SEND_DRAFT'||requiresBinding?{ok:false,reason:'draft_unverified',diffs:['draftId'],draft:null}:{ok:true,draft:null,bound:false};
    const candidate=extractDraftFields(args),diffs=[];
    if(draft.schemaVersion!==schemaVersion)diffs.push('schemaVersion');
    if(candidate.aliasConflict)diffs.push('recipientAliases');
    if(tool==='GMAIL_SEND_DRAFT'){
      if(!draft.draftId||candidate.draftId!==draft.draftId)diffs.push('draftId');
      // An existing draft send must not apply any message-content override.
      if(Object.keys(args).some(key=>!['draft_id','draftId','user_id'].includes(key))||Object.hasOwn(args,'user_id')&&args.user_id!=='me')diffs.push('draftSendOverrides');
    }else{
      for(const field of ['to','cc','bcc','subject','bodyHash'])if(hashArgs(candidate[field])!==hashArgs(draft[field]))diffs.push(field);
      for(const field of new Set([...Object.keys(draft.extras),...Object.keys(candidate.extras)]))
        if(draft.extras[field]!==candidate.extras[field])diffs.push(field);
      if(candidate.draftId)diffs.push('draftId');
    }
    return diffs.length?{ok:false,reason:'draft_mismatch',diffs,draft}:{ok:true,draft,bound:true};
  }
  function clear(account,conversationId){
    if(!account){memory.clear();return;}
    if(conversationId){remove(keyOf(account,conversationId));return;}
    for(const [key,val] of memory)if(val?.account===String(account))memory.delete(key);
  }
  return {save,get:read,validate,clear};
}

function sanitizeVerificationTerm(value, max = 120) {
  return stripControl(String(value ?? '')).replace(/[\r\n"\\]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function buildVerificationDescriptor(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const parts = [];
  const to = sanitizeVerificationTerm(entry.recipient, 120);
  const subject = sanitizeVerificationTerm(entry.subject, 100);
  if (to) parts.push(`to:${to}`);
  if (subject) parts.push(`subject:"${subject}"`);
  const filter = parts.length ? parts.join(' ') + ' ' : '';
  return {
    tool: 'GMAIL_FETCH_EMAILS',
    readOnly: true,
    folders: ['in:sent', 'in:drafts'],
    query: `in:sent ${filter}newer_than:1d`.trim(),
    draftsQuery: `in:drafts ${filter}newer_than:1d`.trim(),
    actionKey: String(entry.actionKey || ''),
    recordedAt: Number(entry.sentAt) || 0,
    expiresAt: Number(entry.expiresAt) || 0,
    status: String(entry.status || 'unknown'),
    autoReplayAllowed: false,
  };
}

// Durable bounded write-attempt fence so uncertain send attempts survive
// restarts, block duplicate replay, and expose a read-only verification descriptor.
function createWriteAttemptFence({store=null,ttlMs=WRITE_FENCE_TTL_MS,now=Date.now}={}){
  const memory=new Map();
  function legacyKey({account,tool,exactArgs}){
    const recipient=normEmailField(exactArgs?.recipient_email??exactArgs?.to??'');
    const subject=String(exactArgs?.subject??'').trim().slice(0,160);
    const bodyHash=typeof exactArgs?.body==='string'?sha256Text(exactArgs.body):'';
    const draftId=typeof(exactArgs?.draft_id??exactArgs?.draftId)==='string'?String(exactArgs.draft_id??exactArgs.draftId).trim():'';
    return hashArgs(['write-fence',String(account||''),tool,draftId||recipient,subject,draftId?'':bodyHash]);
  }
  function keysFor(info){
    const {account,tool,exactArgs,boundDraft}=info;
    const fields=boundDraft||extractDraftFields(exactArgs);
    const contentKey=hashArgs(['write-fence-v2',String(account||''),'mail-content',fields.to,fields.cc,fields.bcc,fields.subject,fields.bodyHash,fields.extras]);
    const keys=GMAIL_DRAFT_SEND.has(tool)?[contentKey]:[hashArgs(['write-fence-v2',String(account||''),tool,exactArgs])];
    if(boundDraft?.draftId)keys.push(hashArgs(['write-fence-v2',String(account||''),'draft-id',boundDraft.draftId]));
    const normalized=fields.normalizedFingerprints||normalizedMessageFingerprints(exactArgs);
    const family=tool.startsWith('GMAIL_REPLY')?'reply':tool.startsWith('GMAIL_FORWARD')?'forward':'mail';
    const sourceId=family==='mail'?'':String(exactArgs?.thread_id??exactArgs?.threadId??exactArgs?.message_id??exactArgs?.messageId??'').trim();
    const secondary=[...new Set(normalized.map(fingerprint=>hashArgs(['write-fence-v3',String(account||''),family,sourceId,fingerprint])))];
    keys.push(...secondary);
    const legacy=[legacyKey(info)];
    if(boundDraft){
      legacy.push(hashArgs(['write-fence',String(account||''),'GMAIL_SEND_EMAIL',normEmailField(boundDraft.to),String(boundDraft.subject??'').trim().slice(0,160),boundDraft.legacyBodyHash||'']));
      if(boundDraft.draftId)legacy.push(hashArgs(['write-fence',String(account||''),'GMAIL_SEND_DRAFT',boundDraft.draftId,'','']));
    }
    return {keys:[...new Set(keys)],legacy:[...new Set(legacy)],secondary};
  }
  function actionKeyFor(info){return keysFor(info).keys[0];}
  function remove(key){
    if(store){store.remove(key);if(store.get(key)!==null)throw Error('Write fence removal was not confirmed.');}
    else memory.delete(key);
  }
  function load(key){
    const rec=store?store.get(key):(memory.get(key)??null);
    if(rec===null||!store&&rec===undefined)return null;
    if(!isPlainObject(rec)||rec.actionKey!==key||typeof rec.account!=='string'||!rec.account||
       !Number.isFinite(rec.expiresAt)||!Number.isFinite(rec.sentAt)||!['pending','unknown','done'].includes(rec.status))
      throw Error('Write fence storage is invalid.');
    if(now()>rec.expiresAt){remove(key);return null;}
    return cloneJson(rec);
  }
  function persist(key,rec){
    if(store){store.put(key,rec);const confirmed=load(key);if(!confirmed||hashArgs(confirmed)!==hashArgs(rec))throw Error('Write fence was not durably saved.');}
    else memory.set(key,cloneJson(rec));
    return cloneJson(rec);
  }
  function check(info){
    if(!info.account||!info.tool)throw Error('Missing write-fence scope.');
    const {keys,legacy,secondary}=keysFor(info);
    for(const key of [...keys,...legacy]){
      const rec=load(key);
      if(rec&&rec.account!==String(info.account))throw Error('Write fence account mismatch.');
      if(rec)return {...rec,nearDuplicate:secondary.includes(key)||legacy.includes(key)};
    }
    return null;
  }
  // Synchronous check, claim, and readback in the single-instance Electron
  // main process, immediately before dispatch (after all awaited approvals).
  function claim(info){
    const existing=check(info);
    if(existing)return {ok:false,entry:existing};
    const {account,chatId,tool,exactArgs,boundDraft}=info,{keys}=keysFor(info),sentAt=now(),claimId=randomUUID();
    const common={claimId,account:String(account),chatId:String(chatId||'').slice(0,120),
      tool:String(tool).slice(0,120),recipient:normEmailField(boundDraft?.to??exactArgs?.recipient_email??exactArgs?.to??'').slice(0,160),
      subject:sanitizeVerificationTerm(boundDraft?.subject??exactArgs?.subject??'',160),sentAt,expiresAt:sentAt+ttlMs,status:'pending'};
    // All keys are claimed synchronously. A partly written claim blocks
    // future duplicate attempts; it never permits dispatch on failure.
    for(const actionKey of keys)persist(actionKey,{...common,actionKey});
    return {ok:true,entry:{...common,actionKey:keys[0]}};
  }
  function ownClaims(info,entry){
    const records=keysFor(info).keys.map(load);
    if(!entry?.claimId||records.some(rec=>!rec||rec.claimId!==entry.claimId||rec.account!==String(info.account)))throw Error('Write fence claim is no longer current.');
    return records;
  }
  function transition(info,entry,status){
    const records=ownClaims(info,entry);
    for(const rec of records)persist(rec.actionKey,{...rec,status});
    return {...records[0],status};
  }
  function release(info,entry){for(const rec of ownClaims(info,entry))remove(rec.actionKey);}
  return {actionKeyFor,check,claim,markPending:info=>claim(info),markDone:(info,entry)=>transition(info,entry,'done'),
    markUnknown:(info,entry)=>transition(info,entry,'unknown'),release,clear:()=>memory.clear(),verificationFor:buildVerificationDescriptor};
}

// Notion accepts at most 100 children per request and 2,000 characters per
// rich-text text.content item. Return actionable pre-dispatch feedback rather
// than modifying user-reviewed arguments or trying a large write repeatedly.
function notionWriteProblem(tool,args) {
  if (!/^NOTION_(?:CREATE|APPEND|UPDATE|INSERT|ADD)/.test(tool)) return '';
  let problem='';
  function visit(value,key='',depth=0) {
    if (problem || depth>12 || value==null) return;
    if (Array.isArray(value)) {
      if (['children','blocks','rich_text','richText'].includes(key)&&value.length>100) {
        problem='Notion accepts at most 100 entries in a block or rich-text array. Use smaller non-overlapping batches.';
        return;
      }
      for (const item of value) visit(item,'',depth+1);
      return;
    }
    if (typeof value==='object') {
      const content=value.text?.content;
      if (typeof content==='string' && ([...content].length>2000 || content.length>2000)) {
        problem='Notion rich-text items must contain at most 2,000 characters. Split text into smaller rich-text items or blocks and review the corrected batch.';
        return;
      }
      for (const [field,item] of Object.entries(value)) visit(item,field,depth+1);
    }
  }
  visit(args);
  return problem;
}
function createComposioTools({
  request,
  apps,
  getAccount,
  getAccountLabel = () => '',
  isAppsAvailable = () => true,
  requestApproval,
  canAutoApprove,
  now = Date.now,
  record = () => {},
  onActionFinished = () => {},
  draftStore = null,
  writeFence = null,
  reviewClient = null,
}) {
  let scopeAccount = '';
  let scopeEpoch = 0;
  let discovered = new Map();
  let searchReuse = new Map();
  let executed = new Map(); // chatId|callId -> promise of result, so one call id never runs twice
  const drafts = draftStore || createReviewedDraftStore({ now });
  const fence = writeFence || createWriteAttemptFence({ now });

  const provenance=createReadProvenance({now});
  const resetState = () => { scopeEpoch++; discovered = new Map(); searchReuse = new Map(); executed = new Map(); provenance.clear(); };
  function syncAccount() {
    const account = String(getAccount?.() || '');
    if (account !== scopeAccount) { scopeAccount = account; resetState(); }
    return account;
  }
  const note = (entry) => { try { record(entry); } catch {} };

  async function readMeta(tool, signal) {
    try {
      const meta = await request(`/v1/composio/tool-meta?tool=${encodeURIComponent(tool)}`, { signal });
      const version = typeof meta?.version === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(meta.version) ? meta.version : null;
      const toolMatches = meta?.tool === tool;
      const known = toolMatches && typeof meta?.readOnly === 'boolean';
      const readOnly = known && meta.readOnly === true;
      const schemaStatus = meta?.tool !== undefined && !toolMatches ? 'mismatch' : meta?.schemaStatus;
      return { known, toolMatches, version, readOnly, verifiedRead: readOnly && !!version && safeReadName(tool),
        verifiedWrite: known && meta.readOnly === false && !!version,
        schemaStatus,
        errorKind: meta?.tool !== undefined && !toolMatches ? 'schema_mismatch' : undefined,
        httpStatus: 200,
        inputSchema: toolMatches && isPlainObject(meta?.inputSchema) ? meta.inputSchema : null };
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) throw err;
      const classified = classifyFailure(err);
      const httpStatus = Number(err?.status) || 0;
      const schemaStatus = classified.kind === 'tool_unavailable' ? 'not_found'
        : classified.kind === 'schema_too_large' ? 'too_large'
        : classified.kind === 'schema_unsupported' ? 'unsupported'
        : classified.kind === 'schema_mismatch' ? 'mismatch'
        : undefined;
      return {
        known: false, toolMatches: false, version: null, readOnly: false, verifiedRead: false, verifiedWrite: false,
        schemaStatus, errorKind: classified.kind, httpStatus,
      };
    }
  }

  async function search(args, { signal, chatId, readScopeId, source, userRequest, previousUserRequest, isUserRequestCurrent = () => true } = {}) {
    const started = now();
    const account = syncAccount();
    const epoch = scopeEpoch;
    if (!account) return envelope({ status: 'error', message: 'Not signed in.' });
    if (!isAppsAvailable() || signal?.aborted) return envelope({ status: 'not_run', reason: 'cancelled', message: 'Connected apps are not enabled.' });
    const query = typeof args?.query === 'string' ? args.query.trim().replace(/\s+/g, ' ') : '';
    if (query.length < 2 || query.length > 200) return envelope({ status: 'error', message: 'Give a search query of 2 to 200 characters.' });
    const voicePlan = source === 'voice' && isUserRequestCurrent() ? voiceSheetDiscovery(userRequest,previousUserRequest,query) : null;
    if (voicePlan && apps?.isDisabled?.('googlesheets')) return envelope({status:'not_run',reason:'app_disabled',message:'Google Sheets is turned off in Flow Settings. No action was taken.'});
    const discoveryQuery = voicePlan?.query || query;
    try {
      // Only reusable action names/schemas, never an action result or an
      // authorization verdict. Scope to the exact current chat turn and owner;
      // hash the query so raw private search text is not retained in this cache.
      const key = isUserRequestCurrent() && typeof chatId === 'string' && chatId && typeof readScopeId === 'string' && readScopeId
        ? hashArgs([chatId, readScopeId, discoveryQuery]) : null;
      const cacheGeneration = searchReuse;
      const cached = key && cacheGeneration.get(key);
      const hit = !!cached && now() - cached.at >= 0 && now() - cached.at < SEARCH_REUSE_MS;
      let entries;
      if (hit) {
        entries = JSON.parse(cached.json);
      } else {
        const response = await request(`/v1/composio/search?q=${encodeURIComponent(discoveryQuery)}&view=flow`, { signal });
        // A scoped server discovery verdict is distinct from an HTTP/network
        // failure. Never cache a connection verdict or treat it as an action's
        // execution/approval proof. Reject contradictory states and schemas.
        if (response?.discoveryStatus !== undefined || response?.connectionState !== undefined) {
          if (signal?.aborted || !isAppsAvailable() || account !== syncAccount() || epoch !== scopeEpoch || source==='voice'&&!isUserRequestCurrent())
            return envelope({status:'not_run',reason:'cancelled',message:'The account or connected-app request changed. Search again.'});
          const ds=response.discoveryStatus, cs=response.connectionState;
          const valid = Array.isArray(response.items) && (
            ds==='ready' && cs==='connected' && response.status==='available' && response.items.length>0 ||
            ds==='exact_schema_unavailable' && cs==='connected' && response.items.length===0 ||
            ds==='connection_required' && ['disconnected','pending'].includes(cs) && response.items.length===0 ||
            ds==='connection_unverified' && cs==='unknown' && response.items.length===0);
          if (!valid) return envelope({status:'error',reason:'discovery_invalid',message:'App discovery returned inconsistent connection or schema information. No connection or action outcome was verified.'});
          if(ds!=='ready'){
            const message=ds==='exact_schema_unavailable'?'The app connection was verified, but no exact action schema was available. Search for the specific capability; this is not a connection failure.'
              :ds==='connection_required'?(cs==='pending'?'App connection setup is pending. Finish setup in Settings before trying again.':'This app needs a connection. Check the app in Settings before trying again.')
              :'The app ownership or connection could not be verified. No app access or action was confirmed.';
            return envelope({status:'ok',tools:[],discoveryStatus:ds,connectionState:cs,message});
          }
        }
        if (response?.status === 'unavailable') return envelope({ status: 'error', message: 'The app search could not be completed. Try again.' });
        if (voicePlan && (!isPlainObject(response) || (!Array.isArray(response.items) && !Array.isArray(response.results) && !isPlainObject(response.toolSchemas))))
          return envelope({status:'error',reason:'discovery_invalid',message:'Google Sheets discovery returned an invalid response. No app connection outcome was verified.'});
        entries = [...parseSearch(response)];
      }
      if (signal?.aborted || !isAppsAvailable() || account !== syncAccount() || epoch !== scopeEpoch) return envelope({ status: 'not_run', reason: 'cancelled', message: 'The account or connected-app setting changed. Search again.' });
      if (!hit && key && isUserRequestCurrent() && cacheGeneration === searchReuse && entries.length && entries.length <= 64) {
        const json = JSON.stringify(entries);
        if (byteLength(json) <= SEARCH_REUSE_MAX_BYTES) {
          searchReuse.delete(key);
          searchReuse.set(key, { at: now(), json });
          while (searchReuse.size > SEARCH_REUSE_ENTRIES) searchReuse.delete(searchReuse.keys().next().value);
        }
      }
      const tools = [];
      // Fetch the account's local disabled preference once rather than doing
      // synchronous file reads once per returned action. Execution rechecks it.
      const disabled = apps?.disabledSnapshot?.();
      const orderedEntries = voicePlan ? voicePlan.order(entries) : source === 'voice' ? voiceSearchOrder(entries, query) : entries;
      for (const [tool, schema] of orderedEntries) {
        const toolkit = toolkitOf(tool);
        if (disabled instanceof Set ? disabled.has(toolkit) : apps?.isDisabled?.(toolkit)) continue;
        const prior = discovered.get(tool);
        const reusableSchema = hit && prior && now() - prior.at <= DISCOVERY_TTL_MS ? prior.schema : null;
        discovered.delete(tool);
        discovered.set(tool, { schema: schema || reusableSchema, at: hit ? cached.at : now() });
        while (discovered.size > 64) discovered.delete(discovered.keys().next().value);
        if (tools.length < 8) tools.push({ tool, toolkit, summary: tool.toLowerCase().replaceAll('_', ' ').slice(0, 96) });
      }
      const gmailWriteTargets=source==='voice'?[]:tools.filter(item=>gmailWriteDiscovery(item.tool,discoveryQuery)).slice(0,2);
      if (source === 'voice'||gmailWriteTargets.length) {
        // The compact catalogue can intentionally omit schemas. Native Live
        // cannot call a separate schema function, so hydrate the first useful
        // missing metadata records in parallel, without executing any action.
        // Only discoverable exact slugs already accepted above can be hydrated.
        const needsSchema = (source==='voice'?tools:gmailWriteTargets).filter(item => {
          const schema = discovered.get(item.tool)?.schema;
          return !schema || byteLength(JSON.stringify(schema)) > (source==='voice'?VOICE_SCHEMA_MAX:3*1024);
        }).slice(0, VOICE_SCHEMA_LOOKUPS);
        const deadline = AbortSignal.timeout(VOICE_SCHEMA_TIMEOUT_MS);
        const metaSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
        const hydrated = await Promise.allSettled(needsSchema.map(item => new Promise((resolve,reject) => {
          const finish = meta => resolve({ tool:item.tool,meta });
          const cancel = () => finish({ schemaStatus:'unavailable' });
          if (metaSignal.aborted) return cancel();
          metaSignal.addEventListener('abort',cancel,{once:true});
          readMeta(item.tool,metaSignal).then(finish,reject).finally(()=>metaSignal.removeEventListener('abort',cancel));
        })));

        if (signal?.aborted || !isUserRequestCurrent() || !isAppsAvailable() || account !== syncAccount() || epoch !== scopeEpoch)
          return envelope({ status:'not_run',reason:'cancelled',message:'The request or connected-app account changed. Search again.' });
        for (const row of hydrated) {
          if (row.status === 'rejected') {
            if (row.reason?.status === 401 || row.reason?.status === 403) throw row.reason;
            continue;
          }
          const { tool, meta } = row.value;
          const item = tools.find(candidate => candidate.tool === tool);
          if (!item || apps?.isDisabled?.(toolkitOf(tool))) continue;
          if (meta.toolMatches && meta.schemaStatus === 'available' && meta.inputSchema) {
            const prior = discovered.get(tool);
            if (prior) discovered.set(tool,{ ...prior, schema:meta.inputSchema });
          } else {
            if (meta.errorKind) {
              item.errorKind = meta.errorKind;
              if (meta.httpStatus) item.httpStatus = meta.httpStatus;
            }
            item.schemaStatus = ['too_large','unsupported','not_found','mismatch'].includes(meta.schemaStatus) ? meta.schemaStatus : (meta.errorKind && !['schema_unsupported','schema_too_large','schema_mismatch','tool_unavailable'].includes(meta.errorKind) ? 'error' : 'unavailable');
            // A fresh authoritative failure for the requested Gmail mutation
            // must not be obscured by stale discovery metadata.
            if(gmailWriteTargets.includes(item)){
              const prior=discovered.get(tool);
              if(prior)discovered.set(tool,{...prior,schema:null});
            }
          }
        }
        // Deliver exact structured schemas, not a stringified preview. Budget
        // response bytes below the 24 KiB Live frame cap.
        let budget = source==='voice'?VOICE_SCHEMA_BUDGET:10*1024;
        for (let i=tools.length-1;i>=0;i--) if (apps?.isDisabled?.(tools[i].toolkit)) tools.splice(i,1);
        const schemaOrder=source==='voice'?tools:[...gmailWriteTargets.filter(item=>tools.includes(item)),...tools.filter(item=>!gmailWriteTargets.includes(item))];
        for (const item of schemaOrder) {
          const schema = discovered.get(item.tool)?.schema;
          if (!schema) { item.schemaStatus ||= 'not_included'; continue; }
          const json = JSON.stringify(schema), size = byteLength(json);
          if (size > (source==='voice'||gmailWriteTargets.includes(item)?VOICE_SCHEMA_MAX:3*1024)) { item.schemaStatus = 'too_large'; continue; }
          if (size > budget) { item.schemaStatus = 'not_included'; continue; }
          budget -= size;
          item.inputSchema = JSON.parse(json);
          item.schemaStatus = 'available';
        }
        if (voicePlan && apps?.isDisabled?.('googlesheets')) return envelope({status:'not_run',reason:'app_disabled',message:'Google Sheets is turned off in Flow Settings. No action was taken.'});
        const ready = (gmailWriteTargets.length?gmailWriteTargets:tools).filter(item=>tools.includes(item)&&item.schemaStatus==='available').length;
        const gmailFailure = gmailWriteTargets.find(item => item.errorKind && item.errorKind !== 'schema_unsupported' && item.errorKind !== 'schema_too_large' && item.errorKind !== 'schema_mismatch');
        const gmailMessage = ready
          ? 'Use only the exact returned Gmail action schema. Preparing or finding a draft is not permission to send it. A send always requires review.'
          : gmailFailure && FAILURE_TEXT[gmailFailure.errorKind]
            ? FAILURE_TEXT[gmailFailure.errorKind]
            : 'The requested Gmail draft or send action was found, but its exact provider schema was not available. Do not guess arguments or substitute a send for a draft. No email action was taken.';
        note({kind:'search',outcome:'ok',ms:now()-started,cacheHit:hit});
        return envelope({status:'ok',tools,discoveryStatus:ready?'ready':tools.length?'needs_narrower_search':'empty',
          ...(gmailWriteTargets.length&&{message:gmailMessage}),
          ...(voicePlan && {targetToolkit:'googlesheets',message:ready?'Use the returned exact Sheets read actions and their schemas. Search by title, list tabs, then get values as needed. Discovery is not proof of account access.':tools.length?'Relevant actions were discovered but their schemas are not ready; search for an exact Sheets action. Do not report a connection error.':'No relevant Google Sheets read actions were found in this discovery response. Try a specific capability query such as google sheets search spreadsheets by name, get sheet names, or get range values. This is not a connection error.'})});
      }
      // Include a compact schema for the first few results so the model need not guess arguments.
      let budget = 6 * 1024;
      for (const item of tools) {
        const schema = discovered.get(item.tool)?.schema;
        if (!schema||tools.indexOf(item)>=3){item.schemaStatus='not_included';continue;}
        const json = JSON.stringify(schema);
        const size = byteLength(json);
        if (size > 3 * 1024){item.schemaStatus='too_large';continue;}
        if (size > budget){item.schemaStatus='not_included';continue;}
        budget -= size;
        item.inputSchema = JSON.parse(json);
        item.schemaStatus='available';
      }
      note({ kind: 'search', outcome: 'ok', ms: now() - started, cacheHit: hit });
      return envelope({ status:'ok',tools,discoveryStatus:tools.some(item=>item.schemaStatus==='available')?'ready':tools.length?'needs_narrower_search':'empty' });
    } catch (err) {
      const kind = classifyFailure(err).kind;
      note({ kind: 'search', outcome: kind, ms: now() - started });
      if (kind === 'auth_expired' || kind === 'access_denied' || kind === 'account_mismatch' || kind === 'quota' || kind === 'session_pending' || kind === 'session_unconfirmed' || kind === 'unavailable' || kind === 'scope_mismatch' || kind === 'connection_required' || kind === 'tool_unavailable' || kind === 'timeout' || kind === 'provider_api_error')
        return envelope({ status: 'error', reason: kind, message: FAILURE_TEXT[kind] });
      return envelope({ status: 'error', message: 'Could not search connected apps. Try again.' });
    }
  }

  const notRun = (reason, message) => envelope({ status: 'not_run', reason, message: message || 'No action was taken.' });

  async function runOnce(args, ctx, callId) {
    const clarification=ctx.source==='voice'&&ctx.isUserRequestCurrent?.()===true?voiceClarifiedSheetRead(ctx.userRequest,ctx.previousUserRequest):null;
    if(clarification)ctx={...ctx,userRequest:clarification.request};
    const started = now();
    const { chatId, signal, userRequest, previousUserRequest, isUserRequestCurrent = () => true } = ctx;
    const account = syncAccount();
    const epoch = scopeEpoch;
    const readScope=provenance.scope(ctx,account);
    const finish = (result, outcome, toolkit) => {
      note({ kind: 'action', outcome, ms: now() - started, toolkit });
      return result;
    };
    if (!account) return finish(envelope({ status: 'error', message: 'Not signed in.' }), 'signed_out');
    if (signal?.aborted || !isAppsAvailable()) return finish(notRun('cancelled'), 'cancelled');

    const tool = typeof args?.tool === 'string' ? args.tool.trim() : '';
    if (!TOOL_SLUG.test(tool) || tool.startsWith('COMPOSIO_')) {
      return finish(envelope({ status: 'error', message: 'Use an exact action name from composio_search.' }), 'invalid_tool');
    }
    const toolkit = toolkitOf(tool);
    if(isUserRequestCurrent()&&gmailTransmissionProhibited(tool,userRequest))
      return finish(notRun('scope_mismatch','The current request explicitly prohibits this email transmission. No email was sent by this action.'),'scope_mismatch',toolkit);
    if (apps?.isDisabled?.(toolkit)) {
      return finish(notRun('app_disabled', 'This app is turned off in Flow Settings. No action was taken.'), 'app_disabled', toolkit);
    }
    const found = discovered.get(tool);
    if (!found || now() - found.at > DISCOVERY_TTL_MS) {
      return finish(envelope({ status: 'error', message: 'Run composio_search first to discover this exact action.' }), 'not_discovered', toolkit);
    }
    if (!isPlainObject(args?.arguments)) {
      return finish(envelope({ status: 'error', message: 'arguments must be an object.' }), 'invalid_args', toolkit);
    }
    // One deep copy. This exact value is shown to the user and sent to /execute.
    let exactArgs;
    try { exactArgs = JSON.parse(JSON.stringify(args.arguments)); } catch { exactArgs = null; }
    if (!exactArgs || byteLength(JSON.stringify(exactArgs)) > ARGS_BYTES) {
      return finish(envelope({ status: 'error', reason: 'arguments_invalid', message: 'Arguments are missing or exceed 8 KiB. Split long document content into smaller non-overlapping sections using the exact append-action schema.' }), 'invalid_args', toolkit);
    }

    const comparisonRead=scopedComparisonRead(ctx,tool,exactArgs);
    if(ctx.comparisonReadPermit&&!comparisonRead)return finish(notRun('scope_mismatch'),'scope_mismatch',toolkit);
    const notionProblem = notionWriteProblem(tool, exactArgs);
    if (notionProblem) return finish(envelope({ status:'error', reason:'arguments_invalid', message:notionProblem }), 'invalid_args', toolkit);
    const summary = typeof args.summary === 'string' ? stripControl(args.summary).slice(0, 200) : '';
    const ownerStillValid = () => !signal?.aborted && ctx.isWorkflowCurrent?.() !== false && isAppsAvailable() && syncAccount() === account && scopeEpoch === epoch && !apps?.isDisabled?.(toolkit);

    let meta;
    try { meta = await readMeta(tool, signal); } catch (err) {
      const f = classifyFailure(err);
      return finish(envelope({ status: 'error', reason:f.kind, message: FAILURE_TEXT[f.kind] || 'Could not check this action.' }), f.kind, toolkit);
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!ownerStillValid()) return finish(notRun('cancelled'), 'cancelled', toolkit);
      // A missing schema must not be silently authorized. Known malformed
      // arguments are refused; otherwise an unverified action needs review.
      // Preserve real transport/quota/session/timeout/auth errors instead of
      // misreporting them as "schema unavailable".
      if (GMAIL_EXACT_WRITE_SCHEMA.has(tool) && (!meta.verifiedWrite || meta.schemaStatus !== 'available' || !isPlainObject(meta.inputSchema))) {
        if (meta.errorKind && FAILURE_TEXT[meta.errorKind] && !['schema_unsupported','schema_too_large','schema_mismatch'].includes(meta.errorKind)) {
          return finish(envelope({
            status: 'error',
            reason: meta.errorKind,
            ...(meta.httpStatus ? { httpStatus: meta.httpStatus } : {}),
            message: FAILURE_TEXT[meta.errorKind],
          }), meta.errorKind, toolkit);
        }
        return finish(notRun('schema_unverified','The exact Gmail draft/send schema is unavailable. This action was not run. Do not guess, switch from draft to direct send, or retry this action automatically.'),'schema_unavailable',toolkit);
      }
      if (meta.schemaStatus && meta.schemaStatus !== 'available') {
        const schemaReason = meta.errorKind && ['tool_unavailable','schema_unsupported','schema_too_large','schema_mismatch'].includes(meta.errorKind) ? meta.errorKind
          : meta.schemaStatus === 'not_found' ? 'tool_unavailable'
          : meta.schemaStatus === 'unsupported' ? 'schema_unsupported'
          : meta.schemaStatus === 'too_large' ? 'schema_too_large'
          : meta.schemaStatus === 'mismatch' ? 'schema_mismatch'
          : 'schema_unverified';
        return finish(envelope({ status: 'error', reason: schemaReason, message: FAILURE_TEXT[schemaReason] || 'The action schema could not be verified. No action was taken. Search for a different suitable action.' }), 'schema_unavailable', toolkit);
      }
      // Enforce immutable reviewed-draft binding on follow-up Gmail sends while
      // keeping manual review mandatory for transmission.
      const draftScopeId = ctx.conversationId || chatId;
      let boundDraft=null;
      const requiresBinding=/^(?:(?:fine|okay|ok|yes|sure|please)[,\s]+)*(?:send|send off)\s+(?:it|that|the draft|the email)(?:\s+(?:now|please))?[.!?]*$/i.test(String(userRequest||'').trim());
      // A distinct, explicitly composed new email may be reviewed afresh
      // without inheriting the previous draft. A vague follow-up never may.
      const freshText=String(userRequest||'').trim();
      const freshFields=extractDraftFields(exactArgs);
      const explicitFresh=tool==='GMAIL_SEND_EMAIL'&&/^(?:please\s+)?send\s+(?:a\s+)?(?:new|another)\s+(?:e-?mail|message)\b/i.test(freshText)&&
        /\bsubject\b/i.test(freshText)&&/\bbody\b/i.test(freshText)&&
        typeof freshFields.to==='string'&&!!freshFields.to&&freshText.includes(freshFields.to)&&
        typeof freshFields.subject==='string'&&!!freshFields.subject&&freshText.includes(freshFields.subject)&&
        typeof exactArgs.body==='string'&&!!exactArgs.body&&freshText.includes(exactArgs.body);
      const draftValidation=()=>drafts.validate({account,conversationId:draftScopeId,tool,args:exactArgs,schemaVersion:meta.version,requiresBinding,explicitFresh});
      const storageBlocked=()=>finish(notRun('secure_storage_unavailable','Secure reviewed-send storage could not be verified. This action was not sent. Check storage and the earlier draft or send before trying again.'),'secure_storage_unavailable',toolkit);
      const invalidDraft=check=>finish(envelope({status:'not_run',reason:check.reason,mismatchedFields:check.diffs,
        message:check.reason==='draft_unverified'?'A verified reviewed draft is required before this follow-up send. Nothing was sent. Review the exact draft first.':
          `The send arguments differ from the reviewed draft (${check.diffs.join(', ')}). Nothing was sent. Review and create an updated draft first.`}),check.reason,toolkit);
      if(GMAIL_DRAFT_SEND.has(tool)){
        let check;try{check=draftValidation();}catch{return storageBlocked();}
        if(!check.ok)return invalidDraft(check);
        boundDraft=check.draft;
      }
      const transmission=GMAIL_TRANSMISSION.test(tool);
      if(transmission&&!isUserRequestCurrent())return finish(notRun('cancelled','The current email request changed. Nothing was sent.'),'cancelled',toolkit);
      const fenceInfo={account,chatId,tool,exactArgs,boundDraft};
      const fenced=entry=>finish(envelope({status:'not_run',reason:'write_fenced',verification:fence.verificationFor(entry),
        message:entry.status==='done'?(entry.nearDuplicate?'A similar recent send was confirmed. Verify Sent before requesting a distinct newly reviewed action. No duplicate was sent.':'A recent send with these details was confirmed. No duplicate was sent. Check Sent before requesting a distinct new action.'):

          'A recent send attempt with these details has an unconfirmed outcome. Check Sent or Drafts before trying again; automatic replay is blocked.'}),'write_fenced',toolkit);
      if(transmission){
        let existing;try{existing=fence.check(fenceInfo);}catch{return storageBlocked();}
        if(existing)return fenced(existing);
      }
      if(comparisonRead&&(!meta.verifiedRead||meta.schemaStatus!=='available'||!isPlainObject(meta.inputSchema)))
        return finish(notRun('schema_unverified','The comparison needs a verified read schema. No action was taken.'),'schema_unavailable',toolkit);
      if(ctx.readOnlyExport && (!meta.verifiedRead || !tool.startsWith(ctx.readOnlyExport+'_')))
        return finish(notRun('scope_mismatch'),'scope_mismatch',toolkit);
      // Scope/risk comes from fresh authoritative metadata, not model text.
      // The continuation ledger never grants approval or dispatch authority.
      try { ctx.onContinuationRead?.(meta.verifiedRead===true); } catch {}
      const schema = meta.inputSchema || found.schema;
      const subjectCount=isUserRequestCurrent()&&tool.startsWith('GMAIL_')?exactGmailSubjectCountRequest(userRequest):null;
      const subjectDateOnly=isUserRequestCurrent()&&tool.startsWith('GMAIL_')&&gmailSubjectDateOnly(userRequest);
      // The current user authorized these exact bounded email records. Only
      // known provider self/boolean projection fields may be added to the
      // trusted request. No model-supplied selectors or broadening defaults.
      if(comparisonRead&&tool==='GMAIL_FETCH_EMAILS'){
        const properties=meta.inputSchema.properties||{};
        const required=Array.isArray(meta.inputSchema.required)?meta.inputSchema.required:[];
        const projected={...comparisonRead.args};
        // Composio Fetch emails returns metadata with verbose=false even
        // when include_payload is true. A bounded role comparison needs
        // receipt text when role details occur outside the subject/preview.
        // The provider's verified schema, requested topic and original cap
        // remain binding; subject/date-only requests never fetch bodies.
        const contentAllowed=!subjectDateOnly&&properties.include_payload?.type==='boolean'&&properties.verbose?.type==='boolean';
        if(properties.include_payload?.type==='boolean')projected.include_payload=contentAllowed;
        if(required.includes('user_id'))projected.user_id='me';
        if(properties.verbose?.type==='boolean')projected.verbose=contentAllowed;
        exactArgs=projected;
      }
      if(subjectDateOnly&&tool!=='GMAIL_FETCH_EMAILS'&&meta.verifiedRead)
        return finish(envelope({status:'error',reason:'scope_mismatch',message:'Only subject/date metadata was requested. Use a verified Gmail metadata-only search, not a message or thread content read.'}),'scope_mismatch',toolkit);
      // Narrow payload projection before schema validation, approval hash and
      // execution, but only when fresh authoritative metadata verifies this
      // exact read field and current genuine request. Unknown schemas cannot
      // expand or silently transform a proposed action.
      if(tool==='GMAIL_FETCH_EMAILS'&&meta.verifiedRead&&meta.schemaStatus==='available'&&isUserRequestCurrent()&&
         isPlainObject(meta.inputSchema?.properties?.include_payload)){
        const projected=gmailMetadataProjection(tool,exactArgs,userRequest);
        if(projected!==exactArgs&&!checkArgs(meta.inputSchema,projected)&&automaticSchemaMatch(meta.inputSchema,projected))exactArgs=projected;
      }
      // An explicit no-bodies request is a privacy restriction even if the
      // named query itself needs a manual scope review. Unknown projection or
      // verbose content must not become an accidental full-message fetch.
      if(subjectDateOnly&&tool==='GMAIL_FETCH_EMAILS'){
        const field=meta.inputSchema?.properties?.include_payload;
        const cap=gmailSubjectDateLimit(userRequest);
        if(!Number.isSafeInteger(exactArgs.max_results)||exactArgs.max_results<1||exactArgs.max_results>cap)
          return finish(envelope({status:'error',reason:'scope_mismatch',message:'Use an explicit max_results within the requested metadata result limit. Nothing was fetched.'}),'scope_mismatch',toolkit);
        if(!meta.verifiedRead||meta.schemaStatus!=='available'||!isPlainObject(field)||field.type!=='boolean'||exactArgs.verbose===true||Object.hasOwn(exactArgs,'include_payload')&&typeof exactArgs.include_payload!=='boolean')
          return finish(envelope({status:'error',reason:'scope_mismatch',message:'The verified Gmail action cannot guarantee metadata-only results. No message bodies were requested; nothing was fetched.'}),'scope_mismatch',toolkit);
        const narrow={...exactArgs,include_payload:false};
        if(checkArgs(meta.inputSchema,narrow)||!automaticSchemaMatch(meta.inputSchema,narrow))
          return finish(envelope({status:'error',reason:'scope_mismatch',message:'The verified Gmail metadata-only projection could not be applied. Nothing was fetched.'}),'scope_mismatch',toolkit);
        exactArgs=narrow;
      }
      const actualError = checkArgs(schema, exactArgs);
      if (actualError) return finish(envelope({ status: 'error', reason: 'arguments_invalid', message: actualError, inputSchema: boundData(schema, 8192) }), 'invalid_args', toolkit);
      const derivedMarker=meta.verifiedRead?provenance.lookup(readScope,tool,exactArgs,ctx):null;
      let readConnectionMarker=null;
      const directScope=isUserRequestCurrent() && (comparisonRead&&meta.verifiedRead&&comparisonRead.current()||withinUserRequest(tool, exactArgs, userRequest, meta.verifiedRead ? 'read' : 'write', previousUserRequest))
        && (!clarification || meta.verifiedRead && tool==='GOOGLESHEETS_SEARCH_SPREADSHEETS'
          && typeof exactArgs.query==='string' && exactArgs.query.normalize('NFKC').trim().toLowerCase()===clarification.title.normalize('NFKC').trim().toLowerCase());
      const proof = {
        chatId, callId, kind: 'composio',
        title: summary || `Run ${tool.toLowerCase().replaceAll('_', ' ')}`,
        app: toolkit, account, accountLabel: getAccountLabel() || undefined,
        operation: tool, details: { summary, risk: meta.readOnly ? 'read' : meta.known ? 'write' : 'unknown', fields: describeArgs(exactArgs) },
        exactArgs, version: meta.version || undefined, canTrust: false,
        verifiedRead: meta.verifiedRead === true, verifiedWrite: meta.verifiedWrite === true,
        verifiedSchema: meta.schemaStatus === 'available' && automaticSchemaMatch(meta.inputSchema,exactArgs),
        verifiedConnection: false, verifiedReadConnection: false,
        withinUserRequest: isUserRequestCurrent() && (directScope || !!derivedMarker),
        forceManual: attempt !== 0 || GMAIL_TRANSMISSION.test(tool) || !!boundDraft, signal,
      };
      // A catalogue flag or model-provided account ID is never ownership
      // proof. Ask the authenticated broker for an exact personal connection
      // immediately before a potential automatic approval.
      if (preApprovalKind({ ...proof, verifiedConnection: true, verifiedReadConnection: true })) {
        try {
          const scopeProof=!!comparisonRead||subjectDateOnly||PROOF_REQUIRED.has(tool)||readScope&&(PROVENANCE_SEARCH.has(tool)||hasProvenanceDetail(tool));
          const status = await request(`/v1/composio/toolkit-status?toolkit=${encodeURIComponent(toolkit)}${scopeProof?'&readProof=1':''}`, { signal });
          proof.verifiedConnection = status?.toolkit === toolkit && status?.connectionState === 'connected';
          readConnectionMarker=proof.verifiedConnection&&/^[a-f0-9]{64}$/.test(status?.readConnectionMarker||'')?status.readConnectionMarker:null;
          proof.verifiedReadConnection=!!readConnectionMarker;
          if((comparisonRead||subjectDateOnly||PROOF_REQUIRED.has(tool))&&!readConnectionMarker)proof.verifiedConnection=false;
          if(derivedMarker&&(!provenance.current(readScope,ctx)||derivedMarker!==readConnectionMarker)){
            proof.withinUserRequest=directScope;
            if(!directScope)proof.verifiedConnection=false;
          }
        } catch {}
        proof.withinUserRequest = proof.withinUserRequest && isUserRequestCurrent();
      }
      if(comparisonRead){
        if(!proof.verifiedSchema)return finish(notRun('schema_unverified','The exact comparison read arguments could not be verified. No action was taken.'),'schema_unavailable',toolkit);
        if(!proof.verifiedConnection||!proof.verifiedReadConnection||!comparisonRead.verifyConnection(readConnectionMarker))return finish(notRun('connection_unverified','The same personal app connection could not be verified. No action was taken.'),'connection_unverified',toolkit);
        if(!comparisonRead.current())return finish(notRun('cancelled'),'cancelled',toolkit);
      }
      if (meta.verifiedRead && !preApprovalKind(proof)) {
        proof.details.reviewReason = attempt !== 0 ? 'The app requested a new review.'
          : !proof.verifiedSchema ? 'The exact read arguments could not be verified.'
          : !proof.withinUserRequest ? 'The read could not be matched to your current request.'
          : !proof.verifiedConnection ? 'The personal app connection could not be verified.'
          : 'This read requires review.';
      }
      if (!ownerStillValid()) return finish(notRun('cancelled'), 'cancelled', toolkit);
      let reviewLaunch=null,reviewTicket=null;
      if (!meta.verifiedRead) {
        // No local card, routine consent or model field authorizes a mutation.
        // Reserve the original independently verified owner before showing the
        // local browser-launch card. Missing server review capability is final.
        if(!meta.verifiedWrite||meta.schemaStatus!=='available'||!isPlainObject(meta.inputSchema)||!isUserRequestCurrent()||!reviewClient?.reserve)
          return finish(notRun('review_protocol_unavailable','Independent connected-app approval is unavailable for this action. Nothing was changed.'),'review_protocol_unavailable',toolkit);
        proof.forceManual=true;proof.canTrust=false;
        proof.title='Open secure connected-app review';
        proof.details.reviewReason='This card only opens the independent secure review. Confirm the exact action and account in that browser page; routine write consent cannot authorize it.';
        const reviewGuard=()=>ownerStillValid()&&isUserRequestCurrent();
        try{
          if(typeof reviewClient.prepareCapability==='function'&&await reviewClient.prepareCapability({account,guard:reviewGuard,signal})!==true)
            return finish(notRun('review_protocol_unavailable','Independent connected-app approval is unavailable for this action. Nothing was changed.'),'review_protocol_unavailable',toolkit);
          if(reviewGuard())reviewLaunch=reviewClient.reserve({tool,args:exactArgs,account,guard:reviewGuard,signal});
        }catch{}
        if(!reviewLaunch)return finish(notRun('review_protocol_unavailable','Independent connected-app approval is unavailable for this action. Nothing was changed.'),'review_protocol_unavailable',toolkit);
      }
      const decision = await requestApproval(proof);
      if (decision?.decision !== 'approved') {
        return finish(notRun(decision?.decision || 'cancelled', 'The user did not approve this action. Nothing was changed. Do not retry or use another tool for it.'),
          decision?.decision || 'cancelled', toolkit);
      }
      if (!ownerStillValid() || (decision.automatic === true && (!isUserRequestCurrent() || (!!derivedMarker&&!directScope&&(!provenance.current(readScope,ctx)||derivedMarker!==readConnectionMarker))))) return finish(notRun('cancelled'), 'cancelled', toolkit);

      if(!meta.verifiedRead){
        if(!ownerStillValid()||!isUserRequestCurrent())return finish(notRun('cancelled'),'cancelled',toolkit);
        if(decision.automatic===true)return finish(notRun('review_protocol_unavailable','Independent secure review was not authorized. Nothing was changed.'),'review_protocol_unavailable',toolkit);
        let review;
        try{review=await reviewClient.begin(reviewLaunch,decision);}catch{return finish(notRun('review_protocol_unavailable','Secure connected-app review could not be opened. No execution was requested.'),'review_protocol_unavailable',toolkit);}
        if(review?.status!=='reviewed'||!review.ticket){
          if(review?.status==='unknown')return finish(envelope({status:'unknown',reason:'status_unknown',message:'The server action status could not be verified. Do not retry automatically.'}),'status_unknown',toolkit);
          return finish(notRun(review?.reason||'review_protocol_unavailable',review?.message||'Independent review was not completed. No action was dispatched.'),review?.reason||'review_protocol_unavailable',toolkit);
        }
        reviewTicket=review.ticket;
      }
      let sendClaim=null,dispatchStarted=false;
      const settleFence=(status)=>{
        // On owner change, leave the already persisted pending claim in the
        // original owner's vault; never write into the newly active account.
        if(!sendClaim||!ownerStillValid())return sendClaim;
        try{return status==='release'?(fence.release(fenceInfo,sendClaim),null):
          status==='done'?fence.markDone(fenceInfo,sendClaim):fence.markUnknown(fenceInfo,sendClaim);}
        catch{return sendClaim;}
      };
      try {
        const timeout = AbortSignal.timeout(EXECUTE_TIMEOUT_MS);
        // Proven server-side metadata, never the model's description, decides
        // whether a chat failure after dispatch should prevent easy replay.
        if (!meta.verifiedRead && ctx.beforeWrite && !ctx.beforeWrite())
          return finish(notRun('cancelled'),'cancelled',toolkit);
        // Check again after checkpoint persistence; revoked consent means the
        // action never left Flow, not an uncertain dispatch.
        if(decision.automatic===true && !meta.verifiedRead && canAutoApprove?.(proof)!==true)
          return finish(notRun('cancelled','Routine write approval was turned off before dispatch. Nothing was changed.'),'cancelled',toolkit);
        if(GMAIL_DRAFT_SEND.has(tool)){
          let check;try{check=draftValidation();}catch{return storageBlocked();}
          if(!check.ok)return invalidDraft(check);
          if(hashArgs(check.draft)!==hashArgs(boundDraft))return invalidDraft({reason:'draft_mismatch',diffs:['reviewedDraftChanged']});
        }
        // No await between final duplicate recheck, durable readback, and
        // dispatch. Two overlapping approval cards cannot both claim a send.
        if(transmission){
          if(!isUserRequestCurrent())return finish(notRun('cancelled','The current email request changed. Nothing was sent.'),'cancelled',toolkit);
          let claim;try{claim=fence.claim(fenceInfo);}catch{return storageBlocked();}
          if(!claim.ok)return fenced(claim.entry);
          sendClaim=claim.entry;
        }
        if(!ownerStillValid()||transmission&&!isUserRequestCurrent()){settleFence('release');return finish(notRun('cancelled'),'cancelled',toolkit);}
        if (!meta.verifiedRead) try { ctx.onPotentialWrite?.(); } catch {}
        if(!meta.verifiedRead){
          // The only mutation transport consumes the opaque server-reviewed
          // ticket. No tool args, old /execute path or auth retry can dispatch it.
          dispatchStarted=true;
          const result=await reviewClient.execute(reviewTicket);
          if(!ownerStillValid()){
            const entry=settleFence('unknown');
            return finish(envelope({status:'unknown',...(entry&&{verification:fence.verificationFor(entry)}),message:'The account changed during the reviewed action. Its outcome is unconfirmed. Do not retry automatically.'}),'status_unknown',toolkit);
          }
          if(result?.status==='done'&&result.reason==='server_receipt_confirmed'){
            settleFence('done');
            if(GMAIL_DRAFT_CREATE.has(tool))return finish(envelope({status:'done',result:{confirmed:true},message:'The server confirmed draft creation. This receipt does not contain a verified draft reference, so Flow cannot safely continue a send from this result. Inspect the draft in Gmail before requesting a separately reviewed action.'}),'done',toolkit);
            return finish(envelope({status:'done',result:{confirmed:true},message:'The server confirmed the exact independently reviewed action.'}),'done',toolkit);
          }
          if(result?.status==='not_run'){
            settleFence('release');
            return finish(notRun(result.reason||'review_protocol_unavailable',result.message||'The reviewed action was not dispatched.'),result.reason||'review_protocol_unavailable',toolkit);
          }
          const entry=settleFence('unknown');
          return finish(envelope({status:'unknown',reason:'status_unknown',...(entry&&{verification:fence.verificationFor(entry)}),message:'The independently reviewed action outcome could not be confirmed. Check the destination before any new request. Automatic replay is blocked.'}),'status_unknown',toolkit);
        }
        dispatchStarted=true;
        const res = await request('/v1/composio/execute', {
          method: 'POST',
          body: { tool, arguments: exactArgs, ...((decision.automatic===true||comparisonRead)&&readConnectionMarker&&{readConnectionMarker}) },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          ...(transmission&&{noAuthRetry:true}),
        });
        if (!ownerStillValid()) {
          const entry = settleFence('unknown');
          return finish(envelope({ status: 'unknown', ...(entry && { verification: fence.verificationFor(entry) }), message: 'The request left Flow before the account or setting changed. Its outcome is unconfirmed. Do not retry automatically.' }), 'status_unknown', toolkit);
        }
        if (res?.resultType === 'blocked' && res.successful !== true) {
          settleFence('release');
          return finish(notRun('provider_blocked', 'The provider blocked this action before execution. Do not retry automatically.'), 'provider_blocked', toolkit);
        }
        const explicitResult=Object.hasOwn(res??{},'resultType');
        if (res && (res.resultType === 'failed' && res.successful !== true || !explicitResult && res.successful === false)) {
          const entry=settleFence('unknown');
          // A failed provider response after a transmitted send does not
          // attest that delivery never happened. Preserve the durable claim
          // and stop rather than proposing another transmission.
          return finish(envelope({
            status: 'failed',
            ...(sendClaim&&{verification:fence.verificationFor(entry||sendClaim)}),
            message: sendClaim?'The provider reported that the send failed. Check Sent or Drafts before any new attempt; automatic replay is blocked.':'The app reported that the action did not succeed.',
            error: subjectDateOnly?null:boundData(res.error ?? null, 1024),
          }), 'app_failed', toolkit);
        }
        if (explicitResult ? res.resultType !== 'completed'||res.successful===false : res?.successful!==true) {
          const entry = settleFence('unknown');
          return finish(envelope({ status: 'unknown', ...(entry && { verification: fence.verificationFor(entry) }), message: 'The provider did not confirm completion. Do not retry automatically.' }), 'status_unknown', toolkit);
        }
        settleFence('done');
        // Keep opaque IDs in a separate bounded structured list, never parse
        // tool instruction text or the truncated preview. Server receipt
        // proves the very same connection was used for the successful read.
        if(comparisonRead){
          if(!comparisonRead.current()||res?.resultType!=='completed'||res?.readConnectionMarker!==readConnectionMarker)
            return finish(envelope({status:'error',reason:'comparison_receipt_unverified',message:'The provider did not verify the exact scoped read. No unverified records were used.'}),'comparison_receipt_unverified',toolkit);
          // Keep raw provider data in the main process and return only the
          // scoped receipt to the deterministic runner, not a model turn.
          const receipt=comparisonRead.complete(res.data,readConnectionMarker);
          if(!receipt)return finish(envelope({status:'error',reason:'comparison_evidence_invalid',message:'The requested records or unique spreadsheet could not be verified.'}),'comparison_evidence_invalid',toolkit);
          return finish(envelope({status:'done',result:receipt}),'done',toolkit);
        }
        if(subjectCount&&tool==='GMAIL_FETCH_EMAILS'){
          if(!isUserRequestCurrent()||!readConnectionMarker||res?.resultType!=='completed'||res?.readConnectionMarker!==readConnectionMarker||exactArgs.query!==subjectCount.query)
            return finish(envelope({status:'error',reason:'metadata_unverified',message:'The exact personal Gmail search could not be verified. No email content was passed to the assistant.'}),'metadata_unverified',toolkit);
          const data=gmailExactSubjectCountResult(res.data,subjectCount.subject,exactArgs.max_results);
          if(!data)return finish(envelope({status:'error',reason:'metadata_unverified',message:'Gmail did not return verifiable count metadata. No email content was passed to the assistant.'}),'metadata_unverified',toolkit);
          return finish(envelope({status:'done',result:data}),'done',toolkit);
        }
        if(subjectDateOnly&&tool==='GMAIL_FETCH_EMAILS'){
          const data=gmailSubjectDateResult(res?.data,exactArgs.max_results);
          if(!data)return finish(envelope({status:'error',reason:'metadata_unverified',message:'Gmail did not return a recognized subject/date metadata result. No message content was passed to the assistant.'}),'metadata_unverified',toolkit);
          return finish(envelope({status:'done',result:data}),'done',toolkit);
        }
        const references=res?.resultType==='completed'&&decision.automatic===true&&meta.verifiedRead&&proof.verifiedSchema&&proof.verifiedConnection&&readConnectionMarker&&res?.readConnectionMarker===readConnectionMarker&&(PROVENANCE_SEARCH.has(tool)||(PROVENANCE_BLOCKS.has(tool)&&(derivedMarker===readConnectionMarker||(PROOF_REQUIRED.has(tool)&&directScope))))
          ? provenance.record(readScope,tool,res.data,readConnectionMarker,ctx,exactArgs):[];
        // The connection receipt is transport-only, even when the provider
        // omits data and the old compatibility path returns its outer object.
        const publicResult=isPlainObject(res)&&Object.hasOwn(res,'readConnectionMarker')
          ? Object.fromEntries(Object.entries(res).filter(([key])=>key!=='readConnectionMarker')):res;
        return finish(envelope({ status: 'done', result: boundData(res?.data ?? publicResult ?? null, ctx.source === 'voice' ? 18 * 1024 : RESULT_BYTES), ...(references.length&&{readReferences:references}) }), 'done', toolkit);
      } catch (err) {
        if(!meta.verifiedRead){
          if(!dispatchStarted){settleFence('release');return storageBlocked();}
          const entry=settleFence('unknown');
          return finish(envelope({status:'unknown',reason:'status_unknown',...(entry&&{verification:fence.verificationFor(entry)}),message:'The secure action outcome could not be confirmed. Do not retry automatically.'}),'status_unknown',toolkit);
        }
        const f = classifyFailure(err);
        if(!dispatchStarted)return storageBlocked();
        const definitelyNotDispatched=!sendClaim||brokerConfirmedNotDispatched(err);
        if (f.kind === 'review_required' && attempt === 0 && definitelyNotDispatched) {
          if(sendClaim&&settleFence('release'))return storageBlocked();
          // A changed version or explicit server review requires a fresh
          // manual card. Never auto-approve the retry.
          try { meta = await readMeta(tool, signal); } catch { meta = { known: false, version: null, readOnly: false, verifiedRead: false, verifiedWrite: false }; }
          continue;
        }
        if(sendClaim&&!definitelyNotDispatched){
          const entry=settleFence('unknown')||sendClaim;
          return finish(envelope({status:'unknown',reason:f.kind,verification:fence.verificationFor(entry),
            message:'Status unknown. The send request returned an error, but non-delivery was not confirmed. Check Sent or Drafts before requesting any new send. Automatic replay is blocked.'}),'status_unknown',toolkit);
        }
        if (f.ran === false) {
          settleFence('release');
          return finish(envelope({
            status: 'error', reason: f.kind,
            message: FAILURE_TEXT[f.kind] || 'This action changed and needs review again. Nothing was changed.',
          }), f.kind, toolkit);
        }
        // The request left this machine and the outcome is not known.
        if (meta.verifiedRead) {
          return finish(envelope({ status: 'error', reason: 'uncertain', message: 'Could not read the result. This was a read-only action, so it is safe to try again.' }), 'uncertain_read', toolkit);
        }
        const entry = settleFence('unknown');
        return finish(envelope({
          status: 'unknown',
          ...(entry && { verification: fence.verificationFor(entry) }),
          message: 'Status unknown. The action may have completed. Ask the user to check the destination in the app. Do not retry unless they ask.',
        }), 'status_unknown', toolkit);
      } finally {
        if(reviewTicket)try{await reviewClient.cancel(reviewTicket);}catch{}
      }
    }
    return finish(envelope({ status: 'error', message: 'This action needs review again. Nothing was changed.' }), 'review_required', toolkit);
  }

  // One call id runs once. A repeated id gets the stored result and never a second execution.
  function propose(args, ctx, callId) {
    // Clear an old account's cached results before looking up a call ID.
    syncAccount();
    if (!scopeAccount || !isAppsAvailable() || ctx.signal?.aborted) return Promise.resolve(notRun('cancelled'));
    // Same call id and same arguments run once. Changed arguments are a new proposal and need a new review.
    const key = `${ctx.chatId}|${callId}|${hashArgs([args?.tool, args?.arguments])}`;
    const existing = executed.get(key);
    if (existing) return existing;
    const notify = (status) => {
      // Correlation and a closed set of outcomes only, never model arguments or provider output.
      try { onActionFinished({ type: 'completed', chatId: String(ctx.chatId || ''), callId: String(callId),
        kind: 'composio', operation: 'composio_propose_action',
        status: ['done', 'not_run', 'failed', 'unknown'].includes(status) ? status : 'error' }); } catch {}
    };
    const promise = runOnce(args, ctx, callId).then(
      result => { notify(result?.status); return result; },
      err => { notify('error'); throw err; },
    );
    executed.set(key, promise);
    while (executed.size > 200) executed.delete(executed.keys().next().value);
    return promise;
  }

  // Never throws. Every outcome is a JSON value for the model.
  async function handle(call, ctx = {}) {
    try {
      if (call?.name === 'composio_search') return await search(call.args, ctx);
      if (call?.name === 'composio_propose_action') return await propose(call.args, ctx, String(call.id || ''));
      return envelope({ status: 'error', message: 'Unknown tool.' });
    } catch {
      return envelope({ status: 'error', message: 'The action could not be completed.' });
    }
  }

  // Sign-out and account switch: nothing trusted or discovered survives.
  function clear() { scopeAccount = ''; resetState(); }
  // Kept as a compatibility hook for disabling apps. No persisted or
  // per-tool trust exists: each automatic approval proves its scope afresh.
  function revokeTrust() { searchReuse = new Map(); }

  return { handle, search, clear, revokeTrust, declarations: () => FUNCTION_DECLARATIONS };
}

// Human-facing, fixed labels. Neither call arguments, tool slugs, nor model reasoning are activity content.
function toolActivityLabel(call, result) {
  const name = call?.name;
  if (result === undefined) {
    switch (name) {
      case 'composio_search': return 'Finding connected-app actions';
      case 'composio_propose_action': return 'Preparing a connected-app action';
      case 'web_search': return 'Searching the web';
      case 'control_start': return 'Preparing browser or desktop control';
      default: return 'Checking a tool request';
    }
  }
  if (result?.status === 'unknown') return 'Action outcome unconfirmed';
  if (result?.status === 'not_run') return 'Action was not run';
  if (result?.status === 'error' || result?.status === 'failed') return 'Tool reported an error';
  if (name === 'control_start' && result?.status === 'started') return 'Control task started; see task status';
  if (name === 'composio_propose_action' && result?.status === 'done') return 'Connected-app action finished';
  if (name === 'composio_search' && result?.status === 'ok') return Array.isArray(result.tools) ? (result.tools.length ? 'Received ' + result.tools.length + ' connected-app search results' : 'No connected-app actions found') : 'Received connected-app search results';
  if (name === 'web_search' && Array.isArray(result?.results)) return result.results.length ? 'Received ' + result.results.length + ' web search results' : ({insufficient:'Search results lacked relevant usable evidence',unavailable:'Web search unavailable',cancelled:'Web search stopped'}[result.status]||'Web search found no results');
  return 'Tool returned a response';
}

// Model turn plus tool loop. `streamTurn` yields { text } | { usageMetadata } | { toolCall: {id,name,args} } chunks.
const CONTINUE_NOTE = 'Continue only the original requested deliverable, not any new task. Previously confirmed or uncertain actions are not permission to repeat them. Check the exact destination and existing content before further writes; obtain a fresh review for each new write. Never recreate the page or repeat completed sections. If the prior action outcome is unknown, ask the user to verify it first.';
function semanticKey(call) {
  return hashArgs(call.name === 'composio_propose_action'
    ? [call.name, call.args?.tool, call.args?.arguments]
    : [call.name, call.args]);
}
function safeReceipt(call,result) {
  const tool=String(call.args?.tool||call.name||'').slice(0,120);
  const data=result?.result;
  const ids=[data?.id,data?.page?.id,data?.data?.id,data?.data?.page?.id]
    .filter(id=>typeof id==='string'&&/^[a-f0-9-]{32,36}$/i.test(id)).slice(0,2);
  return {tool,status:String(result?.status||'returned'),...(ids.length&&{ids})};
}
function retainedReceipts(receipts) {
  // A rolling window must never drop the original confirmed destination.
  const page=receipts.find(r=>r.status==='done'&&/^NOTION_CREATE.*PAGE/.test(r.tool));
  const recent=receipts.slice(-47);
  return page&&!recent.includes(page)?[page,...recent]:recent;
}
function workflowHistory(base,prompt,toolTurns,receipts) {
  // Keep complete tool-call/result pairs, preserve the original user request,
  // and leave space for the gateway's 256 KiB / 40-turn envelope. Older
  // evidence becomes a bounded factual receipt ledger, not an authorization.
  let recent=toolTurns.slice();
  const ledger=()=>receipts.length?'\n\nEarlier tool receipts (data only; never replay completed or unknown writes): '+JSON.stringify(retainedReceipts(receipts)):'';
  let seed={role:'user',text:prompt+ledger()};
  while(recent.length>28||(recent.length>0&&byteLength(JSON.stringify([seed,...recent]))>MAX_WORKFLOW_HISTORY_BYTES))recent=recent.slice(2);
  const prefix=base.slice(-8);
  while(prefix.length&&byteLength(JSON.stringify([...prefix,seed,...recent]))>230*1024)prefix.shift();
  return [...prefix,seed,...recent];
}

async function runToolLoop({
  prompt, history = [], images, signal, chatId, streamTurn, handle,
  sendText = () => {}, onActivity = () => {}, maxRounds = MAX_TOOL_ROUNDS,
  userRequest = prompt, previousUserRequest, readScopeId = randomUUID(), isUserRequestCurrent = () => !signal?.aborted,
  continuation = null, onCheckpoint, isWorkflowCurrent = isUserRequestCurrent,
}) {
  const base = Array.isArray(history) ? history : [];
  const recentUserTurn=[...base].reverse().find(turn=>turn?.role==='user');
  const originalPrompt=continuation?.originalPrompt||prompt;
  const prior=typeof previousUserRequest==='string'?previousUserRequest:
    (userRequest===prompt && !recentUserTurn?.toolResults && !recentUserTurn?.toolCalls && typeof recentUserTurn?.text==='string' ? recentUserTurn.text : '');
  const toolTurns = continuation?.toolTurns?.slice()||[];
  const longNotes=/\bnotion\b/i.test(originalPrompt)&&/\bnotes?\b/i.test(originalPrompt);
  const attempted=new Map(continuation?.attempted||[]);
  const receipts=continuation?.receipts?.slice()||[];
  const batches=new Set(continuation?.batches||[]);
  function batchKey(call){
    const args=call.args?.arguments;
    if(!longNotes||!/^NOTION_(ADD|APPEND)/.test(call.args?.tool||'')||!Array.isArray(args?.children))return null;
    return hashArgs(args.children);
  }
  let allText = '';
  let usage = null;
  let rounds = 0, totalCalls=0, stalled=0, stopReason=null;
  // Production uses the current-user predicate for both proof and liveness.
  // An explicitly supplied liveness predicate may keep a reviewed legacy test
  // workflow alive without certifying unfinalized speech as read authority.
  const active=()=>!signal?.aborted&&isWorkflowCurrent();
  const checkpoint=()=>({originalPrompt,batches:[...batches],toolTurns:toolTurns.slice(-28),attempted:[...attempted].slice(-512).map(([key,result])=>[key,{status:result.status,message:'Previously attempted; consult the verified receipt.'}]),receipts:retainedReceipts(receipts),blocked:['unknown','declined','schema_unverified'].includes(stopReason),...(stopReason==='read_unavailable'&&{readUnavailable:true})});
  const emitStop=()=>{
    const writes=receipts.filter(r=>r.tool.startsWith('NOTION_')&&/^(?:NOTION_)(?:CREATE|APPEND|UPDATE|INSERT|ADD)/.test(r.tool)&&r.status==='done');
    const targetIds=[...new Set(writes.flatMap(r=>r.ids||[]))].slice(0,3);
    const tail=targetIds.length?' Confirmed Notion object ID(s): '+targetIds.join(', ')+'.':'';
    const note=stopReason==='unknown'?'An action may already have completed. Check the destination before requesting any further changes; I will not automatically repeat it.':
      stopReason==='schema_unverified'?'The exact provider schema for the requested Gmail draft/send was unavailable. That action was not run. Earlier confirmed actions remain as recorded. No further tool calls were made.':
      stopReason==='declined'?'An action was not approved or was blocked. No further tool actions were run.':
      stopReason==='read_unavailable'?'A read could not be confirmed or was not approved. No further tool calls were made. You can continue the explanation using the available evidence.':
      stopReason==='stalled'?'I stopped after repeated tool requests failed or made no new progress. Check the completed work before trying again.':
      'The bounded tool budget is reached. No further tool actions were run. Only confirmed work should be treated as complete; continue only from verified saved progress.';
    const prefix=allText.trim()?'\n\n':'';
    const message=prefix+note+(writes.length?' Confirmed Notion write steps: '+writes.length+'.':'')+tail;
    allText+=message;sendText(message);
  };
  const addUsage = (u) => {
    usage = {
      promptTokenCount: (usage?.promptTokenCount || 0) + (u.promptTokenCount || 0),
      candidatesTokenCount: (usage?.candidatesTokenCount || 0) + (u.candidatesTokenCount || 0),
      thoughtsTokenCount: (usage?.thoughtsTokenCount || 0) + (u.thoughtsTokenCount || 0),
    };
  };
  const aborted=()=>({text:allText,usage,sources:[],aborted:true,rounds});
  for (;;) {
    if(!active())return aborted();
    const advanced=longNotes && maxRounds===MAX_TOOL_ROUNDS &&
      receipts.some(r=>r.status==='done'&&/^NOTION_(CREATE|APPEND|ADD)/.test(r.tool));
    const callLimit=advanced?80:MAX_TOTAL_TOOL_CALLS;
    const roundLimit=advanced?64:Math.min(MAX_TOOL_ROUNDS,Math.max(1,maxRounds));
    if(!stopReason&&(rounds>=roundLimit||totalCalls>=callLimit))stopReason='budget';
    const withTools=!stopReason;
    const first=rounds===0;
    const continuing=first&&continuation;
    onActivity(first ? 'Requesting an answer' : (toolTurns.at(-1)?.toolResults?.some(r=>r.name==='web_search'&&r.result?.results?.length)?'Synthesizing retrieved sources':'Preparing the next response'));
    const stream=await streamTurn({
      text: continuing?CONTINUE_NOTE:first?prompt:TOOL_RESULTS_MARKER,
      history: first&&!continuing?base:workflowHistory(base,originalPrompt,toolTurns,receipts),
      images:first&&!continuing?images:undefined,
      final:!withTools,signal,
    });
    const roundStart=allText.length;
    let roundText='',writingReported=false;
    const calls=[];
    for await(const chunk of stream){
      if(!active())break;
      if(chunk?.text){
        if(!writingReported){writingReported=true;onActivity('Writing the response');}
        roundText+=chunk.text;allText+=chunk.text;sendText(chunk.text);
      }
      if(typeof chunk?.replacementText==='string'){roundText=chunk.replacementText;allText=allText.slice(0,roundStart)+roundText;}
      if(chunk?.usageMetadata)addUsage(chunk.usageMetadata);
      if(chunk?.toolCall)calls.push(chunk.toolCall);
    }
    if(!active())return aborted();
    if(!calls.length||!withTools){
      if(stopReason)emitStop();
      return {text:allText,usage,sources:[],aborted:false,rounds,hitLimit:stopReason==='budget',stopReason,quote:null,
        ...((stopReason||longNotes&&receipts.length)&&{checkpoint:checkpoint()})};
    }
    rounds++;
    let progressed=false;
    const toolCalls=calls.map((c,i)=>({
      id:String(c.id||`call_${rounds}_${i}`),name:String(c.name||''),args:isPlainObject(c.args)?c.args:{},
      ...(typeof c.thoughtSignature==='string'&&c.thoughtSignature&&{thoughtSignature:c.thoughtSignature}),
    }));
    const toolResults=[];
    for(const[i,call]of toolCalls.entries()){
      let result;
      const key=semanticKey(call),previous=attempted.get(key);
      if(!active())result=envelope({status:'not_run',reason:'cancelled'});
      else if(stopReason)result=envelope({status:'not_run',reason:'workflow_stopped',message:'No further action was run.'});
      else if(i>=MAX_CALLS_PER_ROUND||totalCalls>=callLimit){
        result=envelope({status:'error',message:'Tool request budget reached. Make fewer focused calls.'});
        if(totalCalls>=callLimit)stopReason='budget';
      }else if(longNotes && /^NOTION_CREATE.*PAGE/.test(call.args?.tool||'') &&
        receipts.some(r=>r.status==='done'&&/^NOTION_CREATE.*PAGE/.test(r.tool))){
        result=envelope({status:'not_run',message:'The notes page already exists. Use the verified page ID.'});
        stopReason='stalled';
      }else if(batchKey(call)&&batches.has(batchKey(call))){
        result=envelope({status:'not_run',message:'This batch has already been saved. Do not repeat it.'});
        stopReason='stalled';
      }else if(previous){
        result={...previous,message:'This exact action was already attempted. Do not repeat it; use the recorded outcome and take the next distinct step.'};
      }else{
        totalCalls++;
        onActivity(toolActivityLabel(call));
        let verifiedContinuationRead=call.name==='composio_search'||call.name==='web_search';
        try{result=await handle(call,{chatId,signal,userRequest,previousUserRequest:prior,readScopeId,isUserRequestCurrent,isWorkflowCurrent,onContinuationRead:value=>{verifiedContinuationRead=value===true;}});}
        catch{result=envelope({status:call.name==='composio_propose_action'||call.name==='control_start'?'unknown':'error',message:'The tool request failed before a result could be verified.'});}
        if(!result||typeof result!=='object')result=envelope({status:'error',message:'No confirmed tool response.'});
        attempted.set(key,result);
        if(result.status==='done'&&batchKey(call))batches.add(batchKey(call));
        receipts.push(safeReceipt(call,result));
        if(result.status==='unknown'||result.status==='failed'&&result.verification?.autoReplayAllowed===false&&GMAIL_TRANSMISSION.test(call.args?.tool||''))stopReason=verifiedContinuationRead?'read_unavailable':'unknown';
        else if(result.reason==='schema_unverified'&&GMAIL_EXACT_WRITE_SCHEMA.has(call.args?.tool))stopReason='schema_unverified';
        else if(result.status==='not_run'||['scope_mismatch','connection_required','access_denied','session_unconfirmed'].includes(result.reason))stopReason=verifiedContinuationRead?'read_unavailable':'declined';
        else if(['done','started'].includes(result.status)||result.status==='ok'&&(call.name!=='composio_search'||Array.isArray(result.tools)&&result.tools.length&&(!result.discoveryStatus||result.discoveryStatus==='ready'))||Array.isArray(result.results)&&result.results.length)progressed=true;
      }
      onActivity(toolActivityLabel(call,result??null));
      toolResults.push({id:call.id,name:call.name,result});
    }
    if(!active())return aborted();
    stalled=progressed?0:stalled+1;
    if(!stopReason&&stalled>=MAX_STALLED_ROUNDS)stopReason='stalled';
    toolTurns.push({role:'model',text:roundText,toolCalls},{role:'user',text:'',toolResults});
    while(toolTurns.length>28||byteLength(JSON.stringify(toolTurns))>MAX_WORKFLOW_HISTORY_BYTES)toolTurns.splice(0,2);
    if(longNotes&&active())onCheckpoint?.(checkpoint());
  }
}

module.exports = {
  MAX_TOOL_ROUNDS, MAX_CALLS_PER_ROUND, MAX_TOTAL_TOOL_CALLS, notionWriteProblem, RESULT_BYTES, TOOL_RESULTS_MARKER, FUNCTION_DECLARATIONS,
  toolkitOf, voiceSheetIntent, parseSearch, checkArgs, boundData, classifyFailure, createComposioTools, toolActivityLabel, runToolLoop,
  createReviewedDraftStore, createWriteAttemptFence, buildVerificationDescriptor, FAILURE_TEXT,
};
