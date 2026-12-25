'use strict';

const crypto = require('node:crypto');
const {normalizeProblem,validId,validBearer,validTicket,validReady,current,authorizedFetch,boundedJson,normalizeCapabilitySnapshot,LIVE_PROTOCOL,LIVE_PATH}=require('./gateway-wire-contract');
const { setTimeout: sleep } = require('node:timers/promises');
const {interruptedVisual,prepareVisualRegeneration,runVisualRegeneration,validateRegeneratedVisual,UNRECOVERED}=require('./chat-visual-regeneration');
const {wantsSvgSource,wantsMermaidSource}=require('./svg-source-intent');

const FLOW_OPERATIONS = Object.freeze({
  CHAT: 'flow_chat',
  SOLVE: 'flow_solve',
  ASK: 'flow_ask',
  CLEANUP: 'flow_cleanup',
  COMMAND: 'flow_command',
  LIVE: 'flow_live',
  VOICE: 'flow_voice',
  CONTROL: 'flow_control',
});

const LIVE_SUBPROTOCOL = LIVE_PROTOCOL;
const FLOW_PRODUCT = 'flow';
const DEFAULT_TEXT_MODEL = 'text_fast';
const DEFAULT_LIVE_MODEL = 'live_stt';
const VOICE_LIVE_MODEL = 'live_voice';
// Live operations a client may open. flow_live is transcription. flow_voice is the two-way spoken assistant.
const LIVE_OPERATIONS = Object.freeze([FLOW_OPERATIONS.LIVE, FLOW_OPERATIONS.VOICE]);
const LIVE_NAME = /^[a-z][a-z0-9_-]{0,63}$/;
const LIVE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DEFAULT_CONNECT_PATH = LIVE_PATH;
const LIVE_STARTUP_WAIT_MS = 20_000;
const LIVE_STARTUP_MAX_RETRIES = 3;

// Connect and first-byte timeout for one HTTP attempt. Bodies and streams have no overall cap.
const FIRST_BYTE_TIMEOUT_MS = 20_000;
// Streaming chat has no client-side elapsed-time cutoff. The user can Stop,
// and the gateway still owns admission, transport and resource safety.
function isBareChatGreeting({ text, history, images, files }) {
  return !history?.length && !images?.length && !files?.length &&
    /^(?:hi|hello|hey|namaste|good morning|good afternoon|good evening)[!.\s]*$/i.test(String(text ?? '').trim());
}
// Waits before retry 1 and retry 2. A cold Render start can fail the first calls with 502, 503 or 504.
const RETRY_DELAYS_MS = Object.freeze([400, 1500]);
const RETRYABLE_STATUSES = new Set([502, 503, 504]);
const HEALTH_TIMEOUT_MS = 5000;
const UNAVAILABLE_MESSAGE = 'AiMagic is temporarily unavailable. Try again soon.';

// Backend caps (bytes). Short operations are cleanup, ask, command and solve.
const CHAT_LIMITS = Object.freeze({
  historyTurns: 40,
  historyBytes: 256 * 1024,
  systemInstruction: 16 * 1024,
  text: 48 * 1024,
});
const SHORT_LIMITS = Object.freeze({ systemInstruction: 8 * 1024, text: 16 * 1024 });

class GatewayError extends Error {
  constructor(message, { status = 0, code = 'GATEWAY_ERROR', requestId = null, state = null, partialText = '', quotaReason = null } = {}) {
    super(message);
    this.name = 'GatewayError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.state = state;
    if (quotaReason === 'concurrent') this.quotaReason = quotaReason;
    if (partialText) this.partialText = partialText;
  }
}

function normalizeGatewayUrl(gatewayUrl) {
  const raw = String(gatewayUrl || '').trim();
  if (!raw) throw new GatewayError('Gateway URL is required.', { code: 'INVALID_CONFIG' });
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new GatewayError('Invalid gateway URL.', { code: 'INVALID_CONFIG' });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new GatewayError('Gateway URL must use http or https.', { code: 'INVALID_CONFIG' });
  }
  if(parsed.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(parsed.hostname))throw new GatewayError('HTTPS gateway required outside loopback.',{code:'INVALID_CONFIG'});
  if (parsed.username || parsed.password) {
    throw new GatewayError('Gateway URL must not contain credentials.', { code: 'INVALID_CONFIG' });
  }
  if (parsed.search || parsed.hash) {
    throw new GatewayError('Gateway URL must not contain query parameters or fragments.', { code: 'INVALID_CONFIG' });
  }
  return parsed.href.replace(/\/+$/, '');
}

function toWsBaseUrl(gatewayUrl) {
  const base = normalizeGatewayUrl(gatewayUrl);
  return base.startsWith('https://')
    ? `wss://${base.slice('https://'.length)}`
    : `ws://${base.slice('http://'.length)}`;
}

function requireAccessToken(accessToken) {
  const token=typeof accessToken==='string'?accessToken.trim():'';
  if(!validBearer(token)){
    throw new GatewayError('Access token is required.', { status: 401, code: 'UNAUTHORIZED' });
  }
  return token;
}

function normalizePlatform(platform) {
  const raw = String(platform || process.platform || '').trim().toLowerCase();
  if (raw === 'win32' || raw === 'windows') return 'windows';
  if (raw === 'darwin' || raw === 'macos' || raw === 'mac') return 'macos';
  if (raw === 'linux') return 'linux';
  throw new GatewayError(`Unsupported platform: ${raw || 'unknown'}`, { code: 'INVALID_REQUEST' });
}

function extractRefreshedToken(refreshed) {
  if (typeof refreshed === 'string') return refreshed.trim();
  if (refreshed && typeof refreshed === 'object') {
    const candidate = refreshed.accessToken || refreshed.access_token || '';
    if (typeof candidate === 'string') return candidate.trim();
  }
  return '';
}

async function fetchWithAuthRefresh({accessToken,onUnauthorizedRefresh,makeRequest,signal,isCurrent,readOnly=false}) {
  const check=()=>{if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError',code:'REQUEST_CANCELLED'});};
  check();
  const initialToken = requireAccessToken(accessToken);
  const firstResponse = await makeRequest(initialToken);check();
  if (firstResponse.status !== 401 || typeof onUnauthorizedRefresh !== 'function') {
    return { response: firstResponse, accessToken: initialToken };
  }
  if(!readOnly){let p;try{p=await boundedJson(firstResponse.clone());}catch{}if(!normalizeProblem(401,p,firstResponse.headers).preAdmissionAuth)return {response:firstResponse,accessToken:initialToken};}
  check();const refreshed = await onUnauthorizedRefresh(initialToken);check();
  const nextToken = extractRefreshedToken(refreshed);
  if (!validBearer(nextToken)) {
    return { response: firstResponse, accessToken: initialToken };
  }
  try { await firstResponse.body?.cancel?.(); } catch {}
  check();const retryResponse = await makeRequest(nextToken);check();
  return { response: retryResponse, accessToken: nextToken };
}

async function readJsonSafe(response) {
  if (typeof response.json === 'function') {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
  if (typeof response.text === 'function') {
    try {
      const raw = await response.text();
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  return null;
}

function createIdempotencyKey(explicit) {
  if (explicit !== undefined && explicit !== null) {
    if(typeof explicit!=='string'||!LIVE_ID.test(explicit.trim()))throw new GatewayError('Invalid request identifier.',{code:'INVALID_CONFIG'});
    return explicit.trim();
  }
  return crypto.randomUUID();
}

function buildAuthHeaders({ accessToken, idempotencyKey, accept, contentType }) {
  const headers = {
    Authorization: `Bearer ${requireAccessToken(accessToken)}`,
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (accept) headers.Accept = accept;
  if (contentType) headers['Content-Type'] = contentType;
  return headers;
}

// Cuts a string to at most maxBytes of UTF-8 without splitting a character.
function clipUtf8(value, maxBytes) {
  const str = String(value ?? '');
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  let end = Math.min(str.length, maxBytes);
  while (end > 0 && Buffer.byteLength(str.slice(0, end), 'utf8') > maxBytes) end -= 1;
  // Do not leave half of a surrogate pair at the cut.
  const last = str.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return str.slice(0, end);
}

const TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TOOL_JSON_MAX_BYTES = 16 * 1024;
const TOOL_JSON_MAX_DEPTH = 12;
const TOOL_MAX_CALLS = 16;
const TOOL_MAX_ID = 128;
const FUNCTION_DECLARATION_LIMIT = 16;
const TOOL_PROFILES = Object.freeze(['flow_apps', 'flow_control']);

function jsonBytes(value) {
  // Mirror the deployed gateway requestContract.js plain-JSON depth and width
  // limits. Checking serialized size alone admits small but deeply nested schemas.
  const seen = new Set();
  function plain(item, depth) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (typeof item !== 'object' || depth > TOOL_JSON_MAX_DEPTH || seen.has(item)) return false;
    seen.add(item);
    const valid = Array.isArray(item) ? item.every(entry => plain(entry, depth + 1))
      : (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)
        && Object.values(item).every(entry => plain(entry, depth + 1));
    seen.delete(item);
    return valid;
  }
  try { return plain(value, 0) ? Buffer.byteLength(JSON.stringify(value), 'utf8') : Infinity; }
  catch { return Infinity; }
}
function validToolIdentity(c) {
  return c && typeof c.id === 'string' && c.id.length > 0 && c.id.length <= TOOL_MAX_ID
    && typeof c.name === 'string' && TOOL_NAME.test(c.name);
}
function validToolCall(c) {
  return validToolIdentity(c) && c.args && typeof c.args === 'object' && !Array.isArray(c.args)
    && jsonBytes(c.args) <= TOOL_JSON_MAX_BYTES
    && (!Object.hasOwn(c,'thoughtSignature') || typeof c.thoughtSignature === 'string'
      && c.thoughtSignature.length > 0 && c.thoughtSignature.length <= 4096);
}
function invalidToolHistory() {
  return new GatewayError('The earlier tool steps cannot be safely sent. Check the current app state before continuing.', {code:'INVALID_CONFIG'});
}
function compactToolResult(value) {
  if (jsonBytes(value) <= TOOL_JSON_MAX_BYTES) return value;
  const result={truncated:true};
  // Preserve only fixed receipt metadata. A successful/unknown write must
  // never be transformed into an apparent pending action by losing status.
  for (const key of ['source','classification','handling','status','outcome','reason','message']) {
    const field=value?.[key];
    if (typeof field==='string') result[key]=clipUtf8(field, key==='message'?1024:128);
  }
  // A complete small but deeply nested external result can travel as escaped
  // JSON text. Larger output is only a clearly marked bounded preview.
  if(Object.keys(result).length>1){
    let json='';
    try { json=JSON.stringify(value)||''; } catch {}
    if(json){
      const baseBytes=Buffer.byteLength(JSON.stringify(result),'utf8');
      // String escaping can grow JSON up to 6x, reduce until the entire
      // wrapper fits the actual byte cap (not a character-count estimate).
      let preview=clipUtf8(json,TOOL_JSON_MAX_BYTES-baseBytes-128);
      while(preview&&jsonBytes({...result,preview,previewComplete:preview===json})>TOOL_JSON_MAX_BYTES)preview=clipUtf8(preview,Math.floor(Buffer.byteLength(preview,'utf8')*0.75));
      if(preview){result.preview=preview;result.previewComplete=preview===json;}
    }
  }
  return result;
}
function normalizeToolCalls(calls) {
  if (!Array.isArray(calls)) return [];
  if(calls.length>TOOL_MAX_CALLS)throw invalidToolHistory();
  return calls.filter(validToolCall).map(c=>({
    id:c.id,name:c.name,args:c.args,
    ...(c.thoughtSignature&&{thoughtSignature:c.thoughtSignature}),
  }));
}
function normalizeToolResults(results) {
  if (!Array.isArray(results)) return [];
  if(results.length>TOOL_MAX_CALLS)throw invalidToolHistory();
  return results.filter(validToolIdentity).map(r=>({
    id:r.id,name:r.name,result:compactToolResult(r.result??null),
  }));
}
function normalizeFunctionDeclarations(list) {
  if (!Array.isArray(list)||!list.length||list.length>FUNCTION_DECLARATION_LIMIT) return [];
  const names=new Set(),out=[];
  for(const d of list){
    if(!d||typeof d.name!=='string'||!TOOL_NAME.test(d.name)||names.has(d.name)
      ||!d.parameters||typeof d.parameters!=='object'||Array.isArray(d.parameters)
      ||jsonBytes(d.parameters)>8*1024)return [];
    names.add(d.name);
    out.push({name:d.name,description:clipUtf8(d.description||'',1024),parameters:d.parameters});
  }
  return out;
}


// Keeps the newest turns: at most 40 turns and 256 KiB. A single huge turn is clipped to fit.
function normalizeHistory(history) {
  if (!Array.isArray(history)) return [];
  const out = [];
  for (const item of history) {
    if (!item) continue;
    const calls = normalizeToolCalls(item.toolCalls);
    if(Array.isArray(item.toolCalls)&&item.toolCalls.length&&!calls.length)throw invalidToolHistory();
    const results = normalizeToolResults(item.toolResults);
    const role = item.role === 'model' ? 'model' : 'user';
    const hasTool = role === 'model' ? calls.length > 0 : results.length > 0;
    const text = typeof item.text === 'string' ? item.text : '';
    if (!text.trim() && !hasTool) continue;
    const turn = { role, text };
    if (role === 'model' && calls.length) turn.toolCalls = calls;
    if (role === 'user' && results.length) turn.toolResults = results;
    out.push(turn);
  }
  const recent = out.slice(-CHAT_LIMITS.historyTurns);
  const kept = [];
  let bytes = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const room = CHAT_LIMITS.historyBytes - bytes;
    if (room <= 0) break;
    const turn = recent[i];
    const size = Buffer.byteLength(turn.text, 'utf8')
      + (turn.toolCalls || turn.toolResults ? Buffer.byteLength(JSON.stringify(turn.toolCalls || turn.toolResults), 'utf8') : 0);
    if (size <= room) {
      kept.unshift(turn);
      bytes += size;
    } else {
      if (!kept.length) kept.unshift({ role: turn.role, text: clipUtf8(turn.text, Math.max(0, room)) });
      break;
    }
  }
  // Never start with tool results whose model call was cut off.
  while (kept.length && kept[0].toolResults) kept.shift();
  // A retained tool result must match the exact preceding model call.
  // Never silently detach a potentially side-effecting receipt from its ID.
  for (let i=0;i<kept.length;i++) {
    const turn=kept[i];
    if(turn.toolCalls){
      const results=kept[i+1]?.toolResults;
      if(!results||results.length!==turn.toolCalls.length)throw invalidToolHistory();
      const ids=new Set(turn.toolCalls.map(c=>c.id));
      if(ids.size!==turn.toolCalls.length||new Set(results.map(r=>r.id)).size!==results.length
        ||!turn.toolCalls.every(c=>results.some(r=>r.id===c.id&&r.name===c.name)))throw invalidToolHistory();
    }else if(turn.toolResults&&!kept[i-1]?.toolCalls)throw invalidToolHistory();
  }
  return kept;
}

function normalizeImages(images) {
  if (!Array.isArray(images)) return [];
  const out = [];
  for (const img of images) {
    if (!img || !img.data) continue;
    out.push({
      mimeType: String(img.mimeType || 'image/png'),
      data: String(img.data),
    });
  }
  return out;
}

async function readErrorResponse(response,{wire=false}={}) {
  let payload = null;
  let rawText = '';
  try {
    if(wire)payload=await boundedJson(response);else{rawText=await response.text();payload=rawText?JSON.parse(rawText):null;}
  } catch {
    payload = null;
  }
  // A non-JSON body (for example an HTML 502 page from the host) is never shown. Use fixed text.
  const protocol=normalizeProblem(response.status,payload,response.headers);
  const message = wire?protocol.message:payload?.error || payload?.message || (
    RETRYABLE_STATUSES.has(response.status) ? UNAVAILABLE_MESSAGE : `Gateway returned HTTP ${response.status}.`
  );
  const code = wire?protocol.code:payload?.code || (
    response.status === 401 ? 'UNAUTHORIZED'
      : response.status === 403 ? 'CAPABILITY_DENIED'
      : response.status === 429 ? 'QUOTA_EXCEEDED'
      : RETRYABLE_STATUSES.has(response.status) ? 'GATEWAY_UNAVAILABLE'
      : 'GATEWAY_ERROR'
  );
  const error = new GatewayError(message, {
    status: response.status,
    code,
    requestId:protocol.requestId,state:protocol.state,
    quotaReason:protocol.quotaReason,
  });
  error.protocol=protocol;
  // Live limit_reason never authorizes a chat retry.
  if(protocol.liveLimitReason==='recovering')error.staleSlot=true;else if(protocol.liveLimitReason)error.liveLimitReason=protocol.liveLimitReason;
  // Preserve opaque claimRef from Composio onboarding errors for support correlation.
  if (typeof payload?.claimRef === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(payload.claimRef)) {
    error.claimRef = payload.claimRef;
  }
  if(protocol.preAdmissionConcurrent)error.preAdmissionConcurrent=true;
  if(protocol.preAdmissionStarting)error.preAdmissionStarting=true;
  return error;
}

// fetch with a first-byte timeout and up to two retries on network errors and 502, 503, 504.
// The caller builds the headers once, so every retry carries the SAME Idempotency-Key.
async function fetchWithRetry(fetchImpl, url, init = {}, {
  timeoutMs = FIRST_BYTE_TIMEOUT_MS,
  delaysMs = RETRY_DELAYS_MS,
  totalTimeoutMs = Infinity,
  retryTimeout = true,
  retryJsonErrors = true,
  isCurrent,
} = {}) {
  const outer = init.signal;
  const deadline = performance.now() + totalTimeoutMs;
  const timeoutError = () => new GatewayError('The AiMagic server did not respond in time.', { code: 'TIMEOUT' });
  for (let attempt = 0; ; attempt += 1) {
    const remaining = Math.min(timeoutMs, deadline - performance.now());
    if (remaining <= 0) throw timeoutError();
    const controller = new AbortController();
    let timedOut = false;
    const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal;
    const timer = Number.isFinite(remaining) ? setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, remaining) : null;
    try {
      const response = await authorizedFetch(fetchImpl,url,{...init,signal},isCurrent);
      if (RETRYABLE_STATUSES.has(response.status) && attempt < delaysMs.length &&
          (retryJsonErrors || !response.headers?.get?.('content-type')?.includes('application/json'))) {
        try { await response.body?.cancel?.(); } catch {}
      } else {
        return response;
      }
    } catch (err) {
      if (!current(isCurrent,outer)) throw err;
      if (timedOut && !retryTimeout) throw timeoutError();
      if (attempt >= delaysMs.length) {
        if (timedOut) throw timeoutError();
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }
    if (deadline - performance.now() <= delaysMs[attempt]) throw timeoutError();
    await sleep(delaysMs[attempt], undefined, { signal: outer ?? undefined });
  }
}

// Wakes a sleeping host. Never throws, the result is only true or false.
async function warmUpGateway({ gatewayUrl, fetchImpl = globalThis.fetch, timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  try {
    const baseUrl = normalizeGatewayUrl(gatewayUrl);
    const response = await fetchImpl(`${baseUrl}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    try { await response.body?.cancel?.(); } catch {}
    return !!response.ok;
  } catch {
    return false;
  }
}

function parseSseBlock(block) {
  const lines = block.split(/\r?\n/);
  let event = 'message';
  let id = null;
  const dataLines = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
    else if (field === 'id') id = value;
  }

  if (!dataLines.length && event === 'message' && id === null) return null;
  const rawData = dataLines.join('\n');
  let data = null;
  if (rawData) {
    try {
      data = JSON.parse(rawData);
    } catch {
      data = { text: rawData };
    }
  }
  return { event, id, data };
}

const RECOVERY_UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RECOVERY_DIGEST=/^[a-f0-9]{64}$/;
function recoveryCanonical(value){
  if(value===null||['string','boolean','number'].includes(typeof value))return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(recoveryCanonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+recoveryCanonical(value[k])).join(',')+'}';
  throw new GatewayError('Invalid recovery request payload.',{code:'INVALID_CONFIG'});
}
const recoveryHash=value=>crypto.createHash('sha256').update(recoveryCanonical(value)).digest('hex');
function validRecoveryProof(p){return !!p&&typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).sort().join(',')==='byte_count,digest,event_count,kind,version'&&
  p.version===1&&p.kind==='text'&&RECOVERY_DIGEST.test(p.digest??'')&&Number.isSafeInteger(p.event_count)&&p.event_count>=2&&p.event_count<=4096&&
  Number.isSafeInteger(p.byte_count)&&p.byte_count>0&&p.byte_count<=1024*1024;}
function createRecoveryFrameVerifier(requestId){
  if(!RECOVERY_UUID.test(requestId??''))throw new GatewayError('Recovery response identity missing.',{code:'OUTCOME_UNKNOWN'});
  let last=0,byteCount=0,tool=false,finished=false;
  const seen=new Map(),hash=crypto.createHash('sha256');
  function accept(parsed){
    const {event,data,id}=parsed;
    if(!data||typeof data!=='object'||Array.isArray(data)||data.request_id!==requestId||!Number.isSafeInteger(data.event_id)||String(data.event_id)!==id||data.event_id<1||data.event_id>4096||
      !['started','delta','tool_call','completed','error'].includes(event))throw new GatewayError('Recovery stream identity or sequence invalid.',{code:'OUTCOME_UNKNOWN',requestId});
    const seq=data.event_id,digest=recoveryHash({event,data});
    if(seq<=last){if(seen.get(seq)===digest)return null;throw new GatewayError('Recovery stream duplicate conflict.',{code:'OUTCOME_UNKNOWN',requestId});}
    if(finished||seq!==last+1||seq===1&&event!=='started'||seq!==1&&event==='started')throw new GatewayError('Recovery stream sequence gap.',{code:'OUTCOME_UNKNOWN',requestId});
    if(event==='delta'){
      if(typeof data.text!=='string')throw new GatewayError('Recovery stream text invalid.',{code:'OUTCOME_UNKNOWN',requestId});
      byteCount+=Buffer.byteLength(data.text,'utf8');
      if(byteCount>1024*1024)throw new GatewayError('Recovery stream exceeds approved bounds.',{code:'OUTCOME_UNKNOWN',requestId});
      hash.update(JSON.stringify([requestId,seq,data.text])+'\n');
    }
    if(event==='tool_call')tool=true;
    let proof=null;
    if(event==='completed'||event==='error'){
      finished=true;
      if(event==='completed'&&data.state!=='SUCCEEDED')throw new GatewayError('Recovery terminal state invalid.',{code:'OUTCOME_UNKNOWN',requestId});
      if(data.output_proof!==undefined){
        if(event!=='completed'||tool||data.truncated===true||!validRecoveryProof(data.output_proof)||data.output_proof.event_count!==last||
          data.output_proof.byte_count!==byteCount||data.output_proof.digest!==hash.copy().digest('hex'))
          throw new GatewayError('Recovery terminal output digest does not match received frames.',{code:'OUTCOME_UNKNOWN',requestId});
        proof=data.output_proof;
      }
    }
    seen.set(seq,digest);last=seq;
    return {version:1,requestId,eventId:seq,event,digest,...(event==='delta'&&{text:data.text}),...(proof&&{outputProof:proof})};
  }
  return {accept};
}

async function* iterateBodyChunks(body,{shouldDrainTail,onTailDrained}={}) {
  if (!body) return;
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    let drained = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) { drained = true; break; }
        if (value) yield value;
        // Legacy UI can stop at completed. A receipt needs the actual server
        // terminal frame to be final, not followed by duplicate/foreign data.
        // Bounded tail observation never requests another gateway call.
        if(shouldDrainTail?.()){
          let timer;
          try{
            const tail=await Promise.race([reader.read(),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),250);})]);
            if(tail?.done===true){drained=true;onTailDrained?.();}
          }catch{}finally{clearTimeout(timer);}
          break;
        }
      }
    } finally {
      if (!drained) void reader.cancel().catch(() => {});
      try { reader.releaseLock(); } catch {}
    }
    return;
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    for await (const chunk of body) {
      if (chunk) yield chunk;
    }
  }
}

// The server answers a repeated Idempotency-Key with only the stored state. FAILED and CANCELLED mean the first
// attempt ended with no answer and nothing to replay (for example a timed-out attempt that the retry then hit).
// UNRESOLVED is the same: the first attempt left no answer, and sending it again under a new key is the only way out.

// The server refuses a repeated key whose first attempt has no known outcome with HTTP 409 OUTCOME_UNKNOWN.

function stateOnlyError(payload, status) {
  const pending = ['ADMITTED', 'RESERVED', 'DISPATCHING'].includes(payload?.state);
  const failed = payload?.state === 'FAILED';
  return new GatewayError(
    pending ? 'The AI request is still being processed.'
      : failed ? 'The AI request failed on the server. Please try again.'
        : 'The AI request has no replayable response.',
    { status, code: pending ? 'REQUEST_PENDING' : 'RESULT_NOT_REPLAYABLE',
      requestId:validId(payload?.request_id)?payload.request_id:null,state:normalizeProblem(status,payload).state },
  );
}

async function streamFlowChat({
  gatewayUrl,
  accessToken,
  text,
  systemInstruction,
  history,
  images,
  files,
  temperature,
  responseFormat,
  model = DEFAULT_TEXT_MODEL,
  tools = [],
  toolProfile,
  functionDeclarations,
  idempotencyKey,
  signal,
  onChunk,
  onEvent,
  onToolCall,
  onUnauthorizedRefresh,
  fetchImpl = globalThis.fetch,
  freshRetry = false,
  continuationRetry = false,
  onAdmissionWaiting,
  admissionWaitMs = 60000,
  admissionRetryDelayMs = 1000,
  recovery,
  noAmbiguousRetry=false,isCurrent,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const key = createIdempotencyKey(idempotencyKey);

  const input = {
    text: clipUtf8(text, CHAT_LIMITS.text),
  };
  if (typeof systemInstruction==='string' && systemInstruction.trim()) input.systemInstruction = clipUtf8(systemInstruction, CHAT_LIMITS.systemInstruction);
  const normalizedHistory = normalizeHistory(history);
  if(!input.text.trim())throw new GatewayError('Request text is required.',{code:'INVALID_CONFIG'});
  if(!toolProfile&&normalizedHistory.some(turn=>turn.toolCalls||turn.toolResults))throw invalidToolHistory();
  if (normalizedHistory.length) input.history = normalizedHistory;
  const normalizedImages = normalizeImages(images);
  if (normalizedImages.length) input.images = normalizedImages;
  const normalizedFiles = Array.isArray(files) ? files.map(file => ({ mimeType: file.mimeType, data: file.data })) : [];
  if (normalizedFiles.length) input.files = normalizedFiles;
  if (typeof temperature === 'number') input.temperature = temperature;
  // Structured document plans are opt-in; text chat and tool requests keep their existing shape.
  if (responseFormat !== undefined) {
    if (responseFormat !== 'json' || toolProfile || (Array.isArray(tools) && tools.length)) {
      throw new GatewayError('Invalid structured response format.', { code: 'INVALID_CONFIG' });
    }
    input.responseFormat = responseFormat;
  }
  // Opt-in structured tool calls. Absent fields leave the request exactly as before.
  const declarations = toolProfile ? normalizeFunctionDeclarations(functionDeclarations) : [];
  if (toolProfile) {
    if (!TOOL_PROFILES.includes(toolProfile) || !declarations.length) {
      throw new GatewayError('Invalid tool profile.', { code: 'INVALID_CONFIG' });
    }
    input.toolProfile = toolProfile;
    input.functionDeclarations = declarations;
  }

  const body = JSON.stringify({
    operation: FLOW_OPERATIONS.CHAT,
    model,
    input,
    tools: Array.isArray(tools) ? tools : [],
  });

  let preparedRecovery=null;
  function checkRecovery(){
    if(recovery&&(!recovery.isCurrent()||signal?.aborted))throw new GatewayError('Recovery workflow session changed.',{code:'REQUEST_CANCELLED'});
  }
  if(recovery!==undefined){
    if(recovery?.version!==1||!RECOVERY_UUID.test(idempotencyKey??'')||
      [recovery.isCurrent,recovery.onPrepared,recovery.onFrame].some(fn=>typeof fn!=='function'))throw new GatewayError('Recovery workflow contract unavailable.',{code:'INVALID_CONFIG'});
    checkRecovery();
    preparedRecovery={idempotencyKey:key,payloadDigest:recoveryHash({model,input,tools:Array.isArray(tools)?tools:[]})};
    if(await recovery.onPrepared({...preparedRecovery})!==true)throw new GatewayError('Recovery preparation was not durably saved.',{code:'OUTCOME_UNKNOWN'});
    checkRecovery();
    // Probe the bound protocol without sending prompt content or creating a
    // request. A missing receipt is not proof of non-dispatch; the caller
    // must already own a fresh or independently reconciled attempt.
    const prior=await fetchFlowRecoveryStatus({gatewayUrl,accessToken,...preparedRecovery,signal,fetchImpl,isCurrent:recovery.isCurrent});
    checkRecovery();
    if(prior)throw stateOnlyError(prior,200);
  }
  const request = () => fetchWithAuthRefresh({
    accessToken,signal,isCurrent,
    onUnauthorizedRefresh:recovery?undefined:onUnauthorizedRefresh,
    makeRequest: (token) => {checkRecovery();return fetchWithRetry(fetchImpl, `${baseUrl}/v1/ai/stream`, {
      method: 'POST',
      headers: {...buildAuthHeaders({
        accessToken: token,
        idempotencyKey: key,
        contentType: 'application/json',
        accept: 'text/event-stream',
      }),...(recovery&&{'X-Flow-Recovery':'1'})},
      body,
      signal,
      ...(recovery&&{redirect:'error'}),
    }, { timeoutMs: Infinity, totalTimeoutMs: Infinity, delaysMs:[],retryTimeout:false,retryJsonErrors:false,isCurrent });},
  });

  let response;
  // A bounded, cancellable admission wait is a single logical model call.
  // Reuse exactly the same body and key; never retry an ambiguous/allocated
  // failure, even if an earlier attempt was safely denied.
  let waitDeadline = null;
  let waits = 0;
  try {
    for (;;) {
      ({ response } = await request());
      if (response.ok) break;
      const error = await readErrorResponse(response,{wire:true});
      if (!onAdmissionWaiting || !error.preAdmissionConcurrent || signal?.aborted) throw error;
      waitDeadline ??= Date.now() + admissionWaitMs;
      const maxWaits = Math.max(5, Math.ceil(admissionWaitMs / Math.max(250, admissionRetryDelayMs)));
      if (waits >= maxWaits || Date.now() + admissionRetryDelayMs > waitDeadline) throw error;
      waits++;
      try { onAdmissionWaiting(true); } catch {}
      await sleep(admissionRetryDelayMs, undefined, { signal });
      if (Date.now() > waitDeadline) throw error;
    }
  } finally {
    if (waits) try { onAdmissionWaiting(false); } catch {}
  }

  if(recovery){checkRecovery();if(response.headers?.get?.('x-flow-recovery')!=='1')throw new GatewayError('Bound recovery protocol not confirmed.',{code:'OUTCOME_UNKNOWN'});}
  if (response.headers?.get?.('content-type')?.includes('application/json')) {
    const payload = await response.json();
    throw stateOnlyError(payload, response.status);
  }
  let completed = false;
  let truncated = false;
  let accumulated = '';
  let requestId = recovery?response.headers?.get?.('x-request-id'):null;
  const verifier=recovery?createRecoveryFrameVerifier(requestId):null;
  let recoveryProof=null;
  // Model text, latest request ID and default legacy display state are not
  // an applied-skill receipt. Only the exact current first server admission
  // with ordered, explicit frames and bounded clean EOF can attest it.
  const completionId=response.headers?.get?.('x-request-id');
  let completionValid=!recovery&&!freshRetry&&!continuationRetry&&typeof isCurrent==='function'&&
    typeof completionId==='string'&&RECOVERY_UUID.test(completionId)&&current(isCurrent,signal);
  let completionEvents=0,completionTerminal=false,completionDrained=false;
  const shouldDrainTail=()=>completed&&completionValid&&completionTerminal&&!buffer.trim()&&current(isCurrent,signal);
  let modelUsed = null;
  let usage = null;
  let state = null;
  const toolCalls = [];

  const handleParsed = async (parsed) => {
    if (!parsed) return;
    if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});
    if(verifier){
      checkRecovery();const frame=verifier.accept(parsed);if(!frame)return;
      if(await recovery.onFrame(frame)!==true)throw new GatewayError('Verified recovery frame could not be saved.',{code:'OUTCOME_UNKNOWN',requestId,partialText:accumulated});
      checkRecovery();if(frame.outputProof)recoveryProof=frame.outputProof;
    }
    const { event, data } = parsed;
    if(completionValid){
      const expected=completionEvents+1;
      if(!data||typeof data!=='object'||Array.isArray(data)||data.request_id!==completionId||
        data.event_id!==expected||parsed.id!==String(expected)||
        (expected===1?event!=='started':!['delta','tool_call','completed'].includes(event))||
        completionTerminal||expected>Number.MAX_SAFE_INTEGER){
        completionValid=false;
      }else{
        completionEvents=expected;
        if(event==='completed'){
          completionTerminal=data.state==='SUCCEEDED'&&data.truncated!==true;
          if(!completionTerminal)completionValid=false;
        }
      }
    }
    if(validId(data?.request_id))requestId=data.request_id;
    onEvent?.(event==='error'?{event,data:{...normalizeProblem(500,data)}}:parsed);

    if (event === 'started') {
      if (data?.state) state = data.state;
      return;
    }
    if (event === 'delta') {
      const piece = typeof data?.text === 'string' ? data.text : '';
      if (piece) {
        accumulated += piece;
        onChunk?.(piece, data);
      }
      return;
    }
    if (event === 'tool_call') {
      const sig=typeof data?.thought_signature==='string'?data.thought_signature:'';
      const call={id:data?.id,name:data?.name,args:data?.args,...(sig&&{thoughtSignature:sig})};
      if(!validToolCall(call)||toolCalls.length>=TOOL_MAX_CALLS||toolCalls.some(previous=>previous.id===call.id))
        throw new GatewayError('The model returned an invalid tool step. No new tool action was taken.',{code:'INVALID_TOOL_CALL'});
      toolCalls.push(call);
      onToolCall?.(call);
      return;
    }
    if (event === 'completed') {
      completed = true;
      truncated = data?.truncated === true;
      if (data?.model_used) modelUsed = data.model_used;
      if (data?.usage) usage = data.usage;
      if (data?.state) state = data.state;
      if (!accumulated && typeof data?.text === 'string' && data.text) {
        accumulated = data.text;
        onChunk?.(data.text, data);
      }
      return;
    }
    if (event === 'error') {
      const info=normalizeProblem(500,data);
      throw new GatewayError(info.message,{
        code:info.code,requestId:info.requestId||requestId,state:info.state,
        partialText: accumulated,
      });
    }
  };

  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for await (const rawChunk of iterateBodyChunks(response.body,{shouldDrainTail,onTailDrained:()=>{completionDrained=true;}})) {
      if (signal?.aborted) break;
      const chunkStr = typeof rawChunk === 'string'
        ? rawChunk
        : decoder.decode(rawChunk, { stream: true });
      buffer += chunkStr;

      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer)) !== null) {
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        await handleParsed(parseSseBlock(block));
        if (completed) break;
      }
      if(completed&&!shouldDrainTail())break;
    }

    if (!completed && !signal?.aborted) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        await handleParsed(parseSseBlock(buffer));
      }
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      return {
        text: accumulated,
        requestId,
        modelUsed,
        usage,
        state: 'CANCELLED',
        aborted: true,
        idempotencyKey: key,
      };
    }
    if (err instanceof GatewayError && err.code === 'PROVIDER_INTERRUPTED' &&
        !responseFormat && !continuationRetry && !idempotencyKey && accumulated.trim() && !toolCalls.length &&
        !normalizedImages.length && !normalizedFiles.length &&
        !normalizedHistory.some(turn => turn.toolCalls?.length || turn.toolResults?.length) &&
        Buffer.byteLength(accumulated, 'utf8') <= 128 * 1024 && !signal?.aborted) {
      // A newly admitted, text-only continuation is not a replay of the
      // failed stream. Never issue tools, pass attachments, or repeat writes.
      const failedVisual=interruptedVisual(accumulated);
      if(failedVisual){
        // The existing generic continuation asks for a fresh sentence. That
        // cannot be appended to an unfinished SVG or chart fence. Run the
        // existing bounded, tool-free single visual reconstruction instead,
        // then replace only that incomplete suffix in the final answer.
        if(wantsSvgSource(input.text)||wantsMermaidSource(input.text))throw err;
        const plan=prepareVisualRegeneration({kind:failedVisual.kind,source:failedVisual.source,request:input.text});
        if(!plan)throw err;
        // A provider may stop after valid XML/JSON but before the final fence.
        // Close that exact data locally, rather than making another request.
        const closed=failedVisual.kind!=='mermaid'&&validateRegeneratedVisual('```'+failedVisual.kind+'\n'+failedVisual.source.trim()+'\n```',plan);
        if(closed)return {text:[failedVisual.prefix,closed].filter(Boolean).join('\n\n'),usage:null,recovered:true,replacedVisual:true};
        try{
          const repaired=await runVisualRegeneration({plan,auth:{gatewayUrl,accessToken,onUnauthorizedRefresh},signal,
            stream:params=>streamFlowChat({...params,fetchImpl,onEvent,isCurrent,freshRetry:true,continuationRetry:true})});
          if(repaired.aborted||signal?.aborted)return {text:accumulated,aborted:true,state:'CANCELLED',requestId,idempotencyKey:key};
          if(!repaired.text||repaired.text===UNRECOVERED)throw err;
          return {...repaired,text:[failedVisual.prefix,repaired.text].filter(Boolean).join('\n\n'),usage:null,recovered:true,replacedVisual:true};
        }catch(repairError){if(repairError instanceof GatewayError)repairError.partialText=accumulated;throw repairError;}
      }
      let suffix = '', delivered = false;
      try {
        const resumed = await streamFlowChat({
          gatewayUrl, accessToken, model, temperature, systemInstruction,
          text: 'Continue the previous answer from where it stopped. Start a new sentence, do not repeat the existing answer, and complete the original question. Do not use tools.',
          history: [...normalizedHistory, {role:'user',text:input.text}, {role:'model',text:accumulated}],
          tools: [], signal, onEvent, onUnauthorizedRefresh, fetchImpl,
          freshRetry:true,continuationRetry:true,isCurrent,
          onChunk: (piece, data) => {
            if (!piece) return;
            if (!delivered) { delivered = true; suffix = '\n\n'; onChunk?.('\n\n'); }
            suffix += piece; onChunk?.(piece, data);
          },
        });
        if (!resumed.aborted && !suffix.trim()) throw new GatewayError('The continuation could not be completed.', {code:'PROVIDER_INTERRUPTED'});
        // Each admission has its own observed usage; don't invent a combined
        // tokens/sec measurement across the failed and successful streams.
        return { ...resumed, text: accumulated + suffix, usage: null, recovered: true };
      } catch (recoveryError) {
        if (recoveryError instanceof GatewayError) recoveryError.partialText = accumulated + suffix;
        throw recoveryError;
      }
    }
    if (err instanceof GatewayError) throw err;
    throw new GatewayError('The stream was interrupted before the final response.', {
      code: 'OUTCOME_UNKNOWN', requestId, partialText: accumulated,
    });
  }
  if (!completed && !signal?.aborted) {
    throw new GatewayError('The stream ended before the final response.', {
      code: 'OUTCOME_UNKNOWN', requestId, partialText: accumulated,
    });
  }

  return {
    text: accumulated,
    requestId,
    modelUsed,
    usage,
    state: signal?.aborted ? 'CANCELLED' : (state || 'SUCCEEDED'),
    aborted: !!signal?.aborted,
    ...(truncated && { truncated: true }),
    idempotencyKey: key,
    toolCalls,
    ...(recoveryProof&&{recoveryProof}),
    ...(completionValid&&completionTerminal&&completionDrained&&completionEvents>=2&&
      requestId===completionId&&state==='SUCCEEDED'&&current(isCurrent,signal)&&!truncated&&
      {verifiedCompletion:Object.freeze({version:1,requestId:completionId,state:'SUCCEEDED',eventCount:completionEvents,idempotencyKey:key})}),
  };
}

async function generateFlow({
  gatewayUrl,
  accessToken,
  operation,
  text,
  systemInstruction,
  images,
  temperature,
  model = DEFAULT_TEXT_MODEL,
  tools = [],
  idempotencyKey,
  signal,
  onUnauthorizedRefresh,
  fetchImpl = globalThis.fetch,
  freshRetry = false,
  retry = true,isCurrent,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const op = String(operation || '').trim();
  if (!op) {
    throw new GatewayError('Operation is required.', { code: 'INVALID_REQUEST' });
  }

  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const key = createIdempotencyKey(idempotencyKey);

  const limits = op === FLOW_OPERATIONS.CHAT ? CHAT_LIMITS : SHORT_LIMITS;
  const input = {
    text: clipUtf8(text, limits.text),
  };
  if (!input.text.trim()) {
    throw new GatewayError('Request text is required.', { code: 'INVALID_REQUEST' });
  }
  if (systemInstruction) input.systemInstruction = clipUtf8(systemInstruction, limits.systemInstruction);
  const normalizedImages = normalizeImages(images);
  if (normalizedImages.length) input.images = normalizedImages;
  if (typeof temperature === 'number') input.temperature = temperature;

  const body = JSON.stringify({
    operation: op,
    model,
    input,
    tools: Array.isArray(tools) ? tools : [],
  });

  const { response } = await fetchWithAuthRefresh({
    accessToken,signal,isCurrent,
    onUnauthorizedRefresh,
    makeRequest: (token) => fetchWithRetry(fetchImpl, `${baseUrl}/v1/ai/generate`, {
      method: 'POST',
      headers: buildAuthHeaders({
        accessToken: token,
        idempotencyKey: key,
        contentType: 'application/json',
        accept: 'application/json',
      }),
      body,
      signal,
    }, {delaysMs:[],retryTimeout:false,retryJsonErrors:false,isCurrent}),
  });

  if (!response.ok) {
    const error = await readErrorResponse(response,{wire:true});
    throw error;
  }

  const payload=await response.json();if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});
  if (payload?.state && typeof payload?.text !== 'string') {
    throw stateOnlyError(payload, response.status);
  }
  if (typeof payload?.text !== 'string') {
    throw new GatewayError('Gateway response is missing text.', { code: 'INVALID_RESPONSE' });
  }
  return {
    requestId: payload?.request_id || null,
    modelUsed: payload?.model_used || null,
    text: payload.text,
    usage: payload?.usage || null,
    idempotencyKey: key,
    raw: payload,
  };
}

// Control proposals (contract section 2). Returns the parsed JSON object only. The caller validates scope.
async function proposeControlAction({
  gatewayUrl, accessToken, systemInstruction, text, image, signal, onUnauthorizedRefresh, fetchImpl, idempotencyKey,
} = {}) {
  const res = await generateFlow({
    gatewayUrl,
    accessToken,
    operation: FLOW_OPERATIONS.CONTROL,
    systemInstruction,
    text,
    images: image ? [{ mimeType: 'image/png', data: image }] : [],
    temperature: 0,
    tools: [],
    signal,
    onUnauthorizedRefresh,
    idempotencyKey,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  let parsed;
  try {
    parsed = JSON.parse(String(res.text || '').trim());
  } catch {
    throw new GatewayError('Control proposal was not valid JSON.', { code: 'INVALID_RESPONSE', requestId: res.requestId });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GatewayError('Control proposal has the wrong shape.', { code: 'INVALID_RESPONSE', requestId: res.requestId });
  }
  return { proposal: parsed, requestId: res.requestId, usage: res.usage };
}

async function fetchFlowCapabilities({
  gatewayUrl, accessToken, signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS), onUnauthorizedRefresh, fetchImpl = globalThis.fetch,isCurrent,
}) {
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const { response } = await fetchWithAuthRefresh({
    accessToken,
    onUnauthorizedRefresh,
    makeRequest: (token) => authorizedFetch(fetchImpl,`${baseUrl}/v1/ai/models`, {
      method: 'GET',
      headers: buildAuthHeaders({ accessToken: token, accept: 'application/json' }),
      signal,
    },isCurrent),readOnly:true,signal,isCurrent,
  });
  if (!response.ok) throw await readErrorResponse(response,{wire:true});
  const payload=await boundedJson(response,128*1024);if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});
  const verified=normalizeCapabilitySnapshot(payload,FLOW_PRODUCT);
  if(!verified)throw new GatewayError('Gateway capabilities are unavailable or incompatible.',{code:'INVALID_RESPONSE'});
  return {policy_version:verified.policyVersion,product:verified.product,operations:verified.operations.map(({exclusiveTools,...op})=>({...op,...(exclusiveTools&&{exclusive_tools:exclusiveTools})}))};
}

async function fetchFlowRecoveryStatus({gatewayUrl,accessToken,idempotencyKey,payloadDigest,requestId=null,signal=AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS),fetchImpl=globalThis.fetch,isCurrent=()=>true}){
  if(!RECOVERY_UUID.test(idempotencyKey??'')||!RECOVERY_DIGEST.test(payloadDigest??'')||requestId!==null&&!RECOVERY_UUID.test(requestId))
    throw new GatewayError('Exact recovery identity required.',{code:'INVALID_REQUEST'});
  const check=()=>{if(signal?.aborted||!isCurrent())throw new GatewayError('Recovery workflow session changed.',{code:'REQUEST_CANCELLED'});};
  check();
  const response=await fetchImpl(normalizeGatewayUrl(gatewayUrl)+'/v2/ai/recovery/status',{method:'GET',headers:{
    ...buildAuthHeaders({accessToken,idempotencyKey,accept:'application/json'}),'X-Flow-Request-Digest':payloadDigest,...(requestId&&{'X-Flow-Request-Id':requestId})},signal,redirect:'error'});
  check();
  if(response.status===404){const payload=await response.json().catch(()=>null);check();if(payload?.code==='RECOVERY_UNAVAILABLE')return null;
    throw new GatewayError('Bound recovery protocol unavailable.',{status:404,code:'RECOVERY_UNAVAILABLE'});}
  if(!response.ok)throw await readErrorResponse(response);
  const value=await response.json();check();
  if(!value||value.version!==1||!RECOVERY_UUID.test(value.request_id??'')||requestId!==null&&value.request_id!==requestId||
     value.operation!=='flow_chat'||value.dispatch_status!==undefined&&!['not_dispatched','unconfirmed'].includes(value.dispatch_status)||value.dispatch_status==='not_dispatched'&&value.state!=='CANCELLED'||!['ADMITTED','RESERVED','DISPATCHING','SUCCEEDED','FAILED','CANCELLED','UNRESOLVED'].includes(value.state)||
     value.output_proof!==null&&(value.state!=='SUCCEEDED'||!validRecoveryProof(value.output_proof)))
    throw new GatewayError('Recovery receipt identity or proof invalid.',{code:'OUTCOME_UNKNOWN'});
  const usage=value.usage&&typeof value.usage==='object'&&!Array.isArray(value.usage)?Object.fromEntries(
    Object.entries(value.usage).filter(([k,v])=>['input_tokens','output_tokens','total_tokens','thinking_tokens','cached_input_tokens','prompt_tokens','completion_tokens','promptTokenCount','candidatesTokenCount','thoughtsTokenCount','totalTokenCount'].includes(k)&&Number.isSafeInteger(v)&&v>=0||
      k==='source'&&['observed','estimated'].includes(v))):null;
  return {version:1,request_id:value.request_id,operation:value.operation,state:value.state,
    usage:usage&&Object.keys(usage).length?usage:null,output_proof:value.output_proof,
    ...(value.dispatch_status&&{dispatch_status:value.dispatch_status})};
}

// This verifies local encrypted frame data against the authoritative server
// completion receipt. Metadata alone never supplies missing text. No provider
// call, transport retry, stored tool arguments, or suffix synthesis happens.
function recoverFlowText({requestId,status,frames}){
  const proof=status?.output_proof;
  if(!RECOVERY_UUID.test(requestId??'')||status?.request_id!==requestId||status?.state!=='SUCCEEDED'||status?.operation!=='flow_chat'||!validRecoveryProof(proof)||
    !Array.isArray(frames)||frames.length!==proof.event_count)return null;
  const hash=crypto.createHash('sha256');let bytes=0,text='';
  for(let i=0;i<frames.length;i++){
    const f=frames[i],seq=i+1;
    if(!f||f.requestId!==requestId||f.eventId!==seq||f.version!==1||f.event!==(seq===1?'started':'delta'))return null;
    if(seq===1){if(f.text!==undefined)return null;continue;}
    if(typeof f.text!=='string')return null;
    bytes+=Buffer.byteLength(f.text,'utf8');if(bytes>proof.byte_count||bytes>1024*1024)return null;
    hash.update(JSON.stringify([requestId,seq,f.text])+'\n');text+=f.text;
  }
  if(bytes!==proof.byte_count||hash.digest('hex')!==proof.digest)return null;
  return {text,requestId,recoveryProof:proof,usage:status.usage??null,state:'SUCCEEDED',recovered:true};
}

async function fetchFlowRequestStatus({
  gatewayUrl, accessToken, requestId, signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS), onUnauthorizedRefresh, fetchImpl = globalThis.fetch,isCurrent,
}) {
  const id = String(requestId || '').trim();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new GatewayError('A valid request id is required.', { code: 'INVALID_REQUEST' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const { response } = await fetchWithAuthRefresh({
    accessToken,signal,isCurrent,readOnly:true,
    onUnauthorizedRefresh,
    makeRequest: (token) => authorizedFetch(fetchImpl,`${baseUrl}/v1/ai/requests/${encodeURIComponent(id.toLowerCase())}`, {
      method: 'GET',
      headers: buildAuthHeaders({ accessToken: token, accept: 'application/json' }),
      signal,
    },isCurrent),
  });
  if (!response.ok) throw await readErrorResponse(response);
  const payload=await response.json();if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});return payload;
}

async function checkFlowGatewayStatus({
  gatewayUrl,
  accessToken,
  signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS),
  onUnauthorizedRefresh,
  fetchImpl = globalThis.fetch,isCurrent,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const { response } = await fetchWithAuthRefresh({
    accessToken,signal,isCurrent,readOnly:true,
    onUnauthorizedRefresh,
    makeRequest: (token) => authorizedFetch(fetchImpl,`${baseUrl}/v1/ai/status`, {
      method: 'GET',
      headers: buildAuthHeaders({
        accessToken: token,
        accept: 'application/json',
      }),
      signal,
    },isCurrent),
  });

  if (!response.ok) {
    throw await readErrorResponse(response);
  }

  const payload = await response.json();if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});
  return {
    status: payload?.status === 'available' ? 'available' : 'unavailable',
    capabilities: {
      http: !!payload?.capabilities?.http,
      live: !!payload?.capabilities?.live,
    },
    raw: payload,
  };
}

function addWsListener(ws, event, handler) {
  if (typeof ws.addEventListener === 'function') {
    ws.addEventListener(event, handler);
    return () => ws.removeEventListener(event, handler);
  }
  ws.on(event, handler);
  return () => ws.off?.(event, handler);
}

async function createFlowLiveSession({
  gatewayUrl,
  accessToken,
  installationId,
  operation = FLOW_OPERATIONS.LIVE,
  model,
  tools = [],
  idempotencyKey,
  signal,
  onTranscript,
  onVoiceActivity,
  onAttachmentResult,
  onText,
  onTurnComplete,
  onAudio,
  onToolCall,
  onToolCancel,
  onInterrupted,
  onAuthExpiring,
  onClosing,
  onWarning,
  onUsageCheckpoint,
  onStartupWaiting,
  onClose,
  onError,
  onUnauthorizedRefresh,
  readyTimeoutMs = 10000,isCurrent,
  fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  if (typeof WebSocketImpl !== 'function') {
    throw new GatewayError('WebSocket implementation is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const instId=typeof installationId==='string'?installationId.trim():'';
  if(!validId(instId)){
    throw new GatewayError('installationId is required for Live sessions.', { code: 'INVALID_REQUEST' });
  }

  if (!LIVE_OPERATIONS.includes(operation)) {
    throw new GatewayError(`Unsupported Live operation: ${String(operation)}`, { code: 'INVALID_REQUEST' });
  }
  const liveModel = model || (operation === FLOW_OPERATIONS.VOICE ? VOICE_LIVE_MODEL : DEFAULT_LIVE_MODEL);

  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const key = createIdempotencyKey(idempotencyKey);

  const sessionBody = JSON.stringify({
    operation,
    model: liveModel,
    tools: Array.isArray(tools) ? tools : [],
  });

  // A Live POST can reserve a session. A network timeout or untyped
  // 503 does not prove that allocation never happened. Retry only a
  // confirmed, typed pre-admission readiness rejection.
  let sessionResponse, activeAccessToken = accessToken, startupDeadline = null;
  let startupRetries = 0;
  for (;;) {
    signal?.throwIfAborted();
    const remaining = startupDeadline === null ? FIRST_BYTE_TIMEOUT_MS : startupDeadline - performance.now();
    if (remaining <= 0) throw new GatewayError('AiMagic is still starting. Try Live Voice again shortly.', { status:503, code:'SERVICE_STARTING' });
    let result;try{result=await fetchWithAuthRefresh({
      accessToken:activeAccessToken,signal,isCurrent,
      onUnauthorizedRefresh,
      makeRequest: (token) => {
        signal?.throwIfAborted();
        const budget = startupDeadline === null ? FIRST_BYTE_TIMEOUT_MS : startupDeadline - performance.now();
        if (budget <= 0) throw new GatewayError('AiMagic is still starting. Try Live Voice again shortly.', { status:503, code:'SERVICE_STARTING' });
        return fetchWithRetry(fetchImpl, baseUrl + '/v1/ai/live/sessions', {
        method: 'POST',
        headers: buildAuthHeaders({
          accessToken: token,
          idempotencyKey: key,
          contentType: 'application/json',
          accept: 'application/json',
        }),
        body: sessionBody,
        signal,
      }, { delaysMs:[], retryTimeout:false, retryJsonErrors:false, timeoutMs:Math.min(FIRST_BYTE_TIMEOUT_MS,budget),isCurrent });
      },
    });}catch(error){if(!current(isCurrent,signal)||error?.name==='AbortError')throw error;throw new GatewayError('Live reservation outcome is unknown. Check before trying again.',{status:409,code:'OUTCOME_UNKNOWN'});}
    sessionResponse = result.response;
    activeAccessToken = result.accessToken;
    if (sessionResponse.ok) break;
    const error = await readErrorResponse(sessionResponse,{wire:true});
    signal?.throwIfAborted();
    if(error.preAdmissionStarting!==true){if(error.status>=500){const unknown=new GatewayError('Live reservation outcome is unknown. Check before trying again.',{status:409,code:'OUTCOME_UNKNOWN',requestId:error.requestId});if(error.claimRef)unknown.claimRef=error.claimRef;throw unknown;}throw error;}
    startupDeadline ??= performance.now() + LIVE_STARTUP_WAIT_MS;
    const retryAfter = sessionResponse.headers?.get?.('retry-after');
    // The readiness middleware supplies a delta in seconds (currently 5).
    // Never shorten a valid server-requested delay to squeeze in another retry.
    const delta = typeof retryAfter === 'string' && /^[0-9]{1,6}$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) * 1000 : NaN;
    const date = typeof retryAfter === 'string' ? Date.parse(retryAfter) : NaN;
    const delay = Number.isFinite(delta) ? delta : Number.isFinite(date) ? Math.max(0,date-Date.now()) : 5000;
    if (startupRetries >= LIVE_STARTUP_MAX_RETRIES || performance.now() + delay >= startupDeadline) throw error;
    startupRetries++;
    try { onStartupWaiting?.({ retry:startupRetries, delayMs:delay }); } catch {}
    await sleep(delay, undefined, { signal });
  }

  const meta=await boundedJson(sessionResponse,32768);
  const sessionId = meta?.session_id;
  const ticket = meta?.ticket;
  const connectPath=DEFAULT_CONNECT_PATH,subprotocol=LIVE_SUBPROTOCOL;

  // The POST reserved capacity even if the WebSocket handshake never reaches ready.
  let release;
  const cancelReservation = () => release ??= (async () => {
    if(!validId(sessionId)||meta?.installation_id!==instId)return;
    try {
      const res = await fetchImpl(`${baseUrl}/v1/ai/live/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
        headers: buildAuthHeaders({ accessToken: activeAccessToken, accept: 'application/json' }),
        signal: AbortSignal.timeout(3000),redirect:'error',
      });
      await res.body?.cancel?.();
    } catch {}
  })();
  if(!current(isCurrent,signal)||!validTicket(meta,instId)){
    void cancelReservation();
    if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});
    throw new GatewayError('Gateway live ticket unavailable. Allocation is not confirmed safe to repeat.',{status:409,code:'OUTCOME_UNKNOWN'});
  }

  const wsUrl = `${toWsBaseUrl(baseUrl)}${connectPath}`;
  let ws;
  try {
    ws = new WebSocketImpl(wsUrl, [subprotocol, `ticket.${ticket}`]);
  } catch (err) {
    void cancelReservation();
    throw err;
  }
  ws.binaryType = 'arraybuffer';

  let ready = false;
  let closed = false;
  let closingFrame = null;

  const readyFrame = await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        signal?.removeEventListener('abort', onAbort);
        try { ws.close(1000, 'setup_failed'); } catch {}
        void cancelReservation();
        reject(err);
      } else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(new GatewayError('Timed out waiting for gateway live ready frame. Allocation outcome is unknown.',{status:409,code:'OUTCOME_UNKNOWN'}));
    }, readyTimeoutMs);

    const onAbort = () => {
      if (ready) {
        try { ws.close(1000, 'aborted'); } catch {}
        void cancelReservation();
        return;
      }
      const err = new Error('Live session aborted.');
      err.name = 'AbortError';
      finish(err);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    addWsListener(ws, 'open', () => {
      if (settled) return;
      if(!current(isCurrent,signal)){finish(Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'}));return;}
      try {
        ws.send(JSON.stringify({ type: 'hello', session_id: sessionId, installation_id: instId }));
      } catch (error) { finish(error); }
    });

    addWsListener(ws, 'message', (event) => {
      if(closed)return;
      if(!current(isCurrent,signal)){if(!ready)finish(Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'}));else{try{ws.close(1000);}catch{}void cancelReservation();}return;}
      const raw = event?.data !== undefined ? event.data : event;
      if (typeof raw !== 'string') {
        // Spoken reply audio (24 kHz PCM16) arrives as binary frames once the session is ready.
        if (ready && onAudio) {
          const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw)
            : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : null;
          if (bytes && bytes.byteLength > 0) onAudio(bytes);
        }
        return;
      }
      let frame;
      try {
        frame = JSON.parse(raw);
      } catch {
        return;
      }
      if (!frame || (settled && !ready)) return;

      if (!ready) {
        if (frame.type === 'ready') {
          if(!current(isCurrent,signal)||!validReady(frame,sessionId)){finish(new GatewayError('Gateway live ready mismatch.',{status:409,code:'OUTCOME_UNKNOWN'}));return;}
          ready = true;
          finish(null, frame);
          return;
        }
        if (frame.type === 'closing') {
          closingFrame = frame;
          finish(new GatewayError(normalizeProblem(500,frame).message, {
            code: normalizeProblem(500,frame).code,
            requestId: sessionId,
          }));
          return;
        }
        return;
      }

      if (frame.type === 'transcript') onTranscript?.(frame);
      else if(frame.type==='voice_activity'&&['start','end'].includes(frame.phase)&&Number.isSafeInteger(frame.offset_ms)&&frame.offset_ms>=0&&frame.offset_ms<=900000)onVoiceActivity?.(frame);
      else if (frame.type === 'attachment_result' && LIVE_ID.test(String(frame.id??'')) && ['sent','busy','limit'].includes(frame.status)) onAttachmentResult?.({id:frame.id,status:frame.status});
      else if (frame.type === 'text') onText?.(frame);
      else if (frame.type === 'turn_complete') onTurnComplete?.(frame);
      else if (frame.type === 'interrupted') onInterrupted?.(frame);
      else if (frame.type === 'tool_call') onToolCall?.(frame);
      else if (frame.type === 'tool_cancel') onToolCancel?.(frame);
      else if (frame.type === 'auth_expiring') onAuthExpiring?.(frame);
      else if (frame.type === 'closing') {
        closingFrame = frame;
        onClosing?.(frame);
      } else if (frame.type === 'warning') onWarning?.(frame);
      else if (frame.type === 'usage_checkpoint') onUsageCheckpoint?.(frame);
    });

    addWsListener(ws, 'error', (event) => {
      const err = event?.error instanceof Error
        ? event.error
        : new GatewayError(event?.message || 'Gateway live WebSocket error.', { code: 'LIVE_WS_ERROR', requestId: sessionId });
      if (!ready) finish(err);
      else onError?.(err);
    });

    addWsListener(ws, 'close', (event) => {
      signal?.removeEventListener('abort', onAbort);
      closed = true;
      const code = event?.code ?? 1006;
      const reason = event?.reason ?? '';
      if (!ready) {
        finish(new GatewayError(
          closingFrame?.message || reason || `Gateway live WebSocket closed (${code}).`,
          { code: closingFrame?.code || 'LIVE_CLOSED', requestId: sessionId }
        ));
      } else {
        onClose?.({ code, reason, closing: closingFrame });
      }
    });
  });

  const ensureOpen = () => {
    if (closed || !current(isCurrent,signal)||ws.readyState !== 1) {
      throw new GatewayError('Live session is not open.', { code: 'LIVE_NOT_OPEN', requestId: sessionId });
    }
  };

  return {
    sessionId,
    limits: readyFrame.limits || meta.limits || null,
    fileAttachment: Array.isArray(readyFrame.features)&&readyFrame.features.includes('file_attachment_v1'),
    sendAttachment(id,item) {
      ensureOpen();
      if(!this.fileAttachment||!LIVE_ID.test(id))throw new GatewayError('Live file attachments are unavailable.',{code:'INVALID_FRAME'});
      const valid=require('./live-voice-attachment').validate(item);
      const frame=JSON.stringify({type:'attachment',id,...valid});
      if(Buffer.byteLength(frame,'utf8')>(readyFrame.limits?.max_message_bytes||262144))throw new GatewayError('Attachment exceeds the Live message limit.',{code:'INVALID_FRAME'});
      ws.send(frame);
    },
    expiresAt: readyFrame.expires_at || null,
    authExpiresAt: readyFrame.auth_expires_at || null,
    sendAudio(pcmChunk) {
      ensureOpen();
      const bytes = pcmChunk instanceof Uint8Array
        ? pcmChunk
        : pcmChunk instanceof ArrayBuffer
          ? new Uint8Array(pcmChunk)
          : Buffer.isBuffer(pcmChunk)
            ? pcmChunk
            : null;
      if (!bytes || bytes.byteLength === 0) {
        throw new GatewayError('Audio chunk must be non-empty binary PCM data.', { code: 'INVALID_FRAME' });
      }
      if (bytes.byteLength % 2 !== 0) {
        throw new GatewayError('PCM 16-bit audio chunk must have even byte length.', { code: 'INVALID_FRAME' });
      }
      ws.send(bytes);
    },
    sendAudioEnd() {
      ensureOpen();
      ws.send(JSON.stringify({ type: 'audio_end' }));
    },
    // Answers one tool_call by id. An unknown id makes the gateway close the session, so send once per live call.
    sendToolResult(callId, name, response) {
      ensureOpen();
      if (!LIVE_ID.test(String(callId ?? '')) || !LIVE_NAME.test(String(name ?? '')) ||
          !response || typeof response !== 'object' || Array.isArray(response)) {
        throw new GatewayError('Invalid tool result.', { code: 'INVALID_FRAME' });
      }
      ws.send(JSON.stringify({ type: 'tool_result', call_id: callId, name, response }));
    },
    sendText(text) {
      ensureOpen();
      const value = String(text ?? '').trim();
      if (!value || value.length > 32_768) throw new GatewayError('Invalid text frame.', { code: 'INVALID_FRAME' });
      ws.send(JSON.stringify({ type: 'text', text: value }));
    },
    reauth(newAccessToken) {
      ensureOpen();
      ws.send(JSON.stringify({ type: 'reauth', access_token: requireAccessToken(newAccessToken) }));
    },
    ping(id) {
      ensureOpen();
      ws.send(JSON.stringify(id !== undefined ? { type: 'ping', id } : { type: 'ping' }));
    },
    close() {
      if (closed) return;
      if (ws.readyState === 1) {
        try { ws.send(JSON.stringify({ type: 'close' })); } catch {}
      }
      try { ws.close(1000, 'client_close'); } catch {}
    },
    async cancel() {
      this.close();
      await cancelReservation();
    },
  };
}

async function requestFlowOtp({
  gatewayUrl,
  email,
  signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS),
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes('@')) {
    throw new GatewayError('A valid email address is required.', { code: 'INVALID_REQUEST' });
  }

  const response = await fetchImpl(`${baseUrl}/auth/login`, {redirect:'error',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ email: normalizedEmail }),
    signal,
  });

  if (!response.ok) {
    throw await readErrorResponse(response);
  }

  const payload = await readJsonSafe(response);
  return {
    ok: true,
    email: normalizedEmail,
    gatewayUrl: baseUrl,
    raw: payload,
  };
}

async function verifyFlowOtpAndLogin({
  gatewayUrl,
  email,
  otp,
  referralCode,
  platform,
  version = '1.0.0',
  signal = AbortSignal.timeout(2 * FIRST_BYTE_TIMEOUT_MS),
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const normalizedOtp = String(otp || '').trim();
  if (!normalizedEmail || !normalizedEmail.includes('@')) {
    throw new GatewayError('A valid email address is required.', { code: 'INVALID_REQUEST' });
  }
  if (!normalizedOtp) {
    throw new GatewayError('OTP code is required.', { code: 'INVALID_REQUEST' });
  }
  const resolvedPlatform = normalizePlatform(platform);
  const resolvedVersion = String(version || '1.0.0').trim() || '1.0.0';

  const verifyResponse = await fetchImpl(`${baseUrl}/auth/verify`, {redirect:'error',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      email: normalizedEmail,
      otp: normalizedOtp,
      // Own session slot: signing in here never logs the user out of other AiMagic apps.
      client: 'flow',
      ...(String(referralCode || '').trim() ? { referralCode: String(referralCode).trim() } : {}),
    }),
    signal,
  });

  if (!verifyResponse.ok) {
    throw await readErrorResponse(verifyResponse);
  }

  const verifyPayload = await readJsonSafe(verifyResponse);
  const legacyToken = String(verifyPayload?.token || '').trim();
  if (!legacyToken) {
    throw new GatewayError('Verification response missing auth token.', { code: 'GATEWAY_ERROR' });
  }

  const sessionResponse = await fetchImpl(`${baseUrl}/auth/v2/installations/session`, {redirect:'error',
    method: 'POST',
    headers: buildAuthHeaders({
      accessToken: legacyToken,
      contentType: 'application/json',
      accept: 'application/json',
    }),
    body: JSON.stringify({
      product: FLOW_PRODUCT,
      platform: resolvedPlatform,
      version: resolvedVersion,
    }),
    signal,
  });

  if (!sessionResponse.ok) {
    throw await readErrorResponse(sessionResponse);
  }

  const sessionPayload = await readJsonSafe(sessionResponse);
  const installationId = String(sessionPayload?.installation_id || '').trim();
  const accessToken = String(sessionPayload?.access_token || '').trim();
  const refreshToken = String(sessionPayload?.refresh_token || '').trim();

  if (!installationId || !accessToken || !refreshToken) {
    throw new GatewayError('Installation session response missing required credentials.', {
      code: 'GATEWAY_ERROR',
    });
  }

  const user = sessionPayload?.user || verifyPayload?.user || { email: normalizedEmail };
  return {
    gatewayUrl: baseUrl,
    installationId,
    product: sessionPayload?.product || FLOW_PRODUCT,
    accessToken,
    accessExpiresIn: sessionPayload?.access_expires_in ?? null,
    refreshToken,
    refreshExpiresAt: sessionPayload?.refresh_expires_at ?? null,
    user: {
      email: user?.email || normalizedEmail,
      role: user?.role || null,
      plan: user?.plan || null,
      ...(sessionPayload?.product===FLOW_PRODUCT&&require('./flow-owner-session').normalizeAccountId(sessionPayload?.user?.accountId) && {accountId:sessionPayload.user.accountId}),
    },
    raw: sessionPayload,
  };
}

async function refreshFlowSession({
  gatewayUrl,
  refreshToken,
  installationId,
  signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS),
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const token = String(refreshToken || '').trim();
  const instId = String(installationId || '').trim();
  if (!token || !instId) {
    throw new GatewayError('refreshToken and installationId are required to refresh session.', {
      status: 401,
      code: 'UNAUTHORIZED',
    });
  }

  const response = await fetchImpl(`${baseUrl}/auth/v2/installations/refresh`, {redirect:'error',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      refresh_token: token,
      installation_id: instId,
    }),
    signal,
  });

  if (!response.ok) {
    throw await readErrorResponse(response);
  }

  const payload = await readJsonSafe(response);
  const nextAccessToken = String(payload?.access_token || '').trim();
  const nextRefreshToken = String(payload?.refresh_token || '').trim();
  if (!nextAccessToken || !nextRefreshToken) {
    throw new GatewayError('Refresh response missing rotated tokens.', { code: 'GATEWAY_ERROR' });
  }

  return {
    gatewayUrl: baseUrl,
    installationId: String(payload?.installation_id || instId),
    accessToken: nextAccessToken,
    accessExpiresIn: payload?.access_expires_in ?? null,
    refreshToken: nextRefreshToken,
    refreshExpiresAt: payload?.refresh_expires_at ?? null,
    user: payload?.user ? {email:payload.user.email,role:payload.user.role,plan:payload.user.plan,...(payload?.product===FLOW_PRODUCT&&payload?.installation_id===instId&&require('./flow-owner-session').normalizeAccountId(payload.user.accountId)&&{accountId:payload.user.accountId})} : null,
    raw: payload,
  };
}

async function logoutFlowSession({
  gatewayUrl,
  refreshToken,
  installationId,
  signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS),
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const token = String(refreshToken || '').trim();
  const instId = String(installationId || '').trim();
  if (!token || !instId) {
    throw new GatewayError('refreshToken and installationId are required to logout.', {
      code: 'INVALID_REQUEST',
    });
  }

  const response = await fetchImpl(`${baseUrl}/auth/v2/installations/logout`, {redirect:'error',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      refresh_token: token,
      installation_id: instId,
    }),
    signal,
  });

  if (!response.ok) {
    throw await readErrorResponse(response);
  }

  const payload = await readJsonSafe(response);
  return { ok: true, raw: payload };
}

async function fetchFlowUsage({
  gatewayUrl,
  accessToken,
  from,
  to,
  signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS),
  onUnauthorizedRefresh,
  fetchImpl = globalThis.fetch,isCurrent,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const params = new URLSearchParams();
  if (from) params.set('from', String(from));
  if (to) params.set('to', String(to));
  const query = params.toString();
  const url = `${baseUrl}/v1/ai/usage${query ? `?${query}` : ''}`;

  const { response } = await fetchWithAuthRefresh({
    accessToken,signal,isCurrent,readOnly:true,
    onUnauthorizedRefresh,
    makeRequest: (token) => authorizedFetch(fetchImpl,url, {
      method: 'GET',
      headers: buildAuthHeaders({
        accessToken: token,
        accept: 'application/json',
      }),
      signal,
    },isCurrent),
  });

  if (!response.ok) {
    throw await readErrorResponse(response);
  }

  const payload = await readJsonSafe(response);if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  const hasBucket = [payload?.observed, payload?.estimated, payload?.missing].some((bucket) => count(bucket?.event_count));
  if (!hasBucket && !count(payload?.request_count)) {
    throw new GatewayError("Gateway usage summary was invalid.", { code: "INVALID_RESPONSE" });
  }
  return payload;
}

async function fetchFlowUsageEvents({
  gatewayUrl,
  accessToken,
  limit = 20,
  signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS),
  onUnauthorizedRefresh,
  fetchImpl = globalThis.fetch,isCurrent,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  const baseUrl = normalizeGatewayUrl(gatewayUrl);
  const parsedLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(100, Math.round(Number(limit)))) : 20;
  const url = `${baseUrl}/v1/ai/usage/events?limit=${parsedLimit}`;

  const { response } = await fetchWithAuthRefresh({
    accessToken,signal,isCurrent,readOnly:true,
    onUnauthorizedRefresh,
    makeRequest: (token) => authorizedFetch(fetchImpl,url, {
      method: 'GET',
      headers: buildAuthHeaders({
        accessToken: token,
        accept: 'application/json',
      }),
      signal,
    },isCurrent),
  });

  if (!response.ok) {
    throw await readErrorResponse(response);
  }

  const payload = await readJsonSafe(response);if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});
  if (!Array.isArray(payload?.events) || payload.events.some((event) => !event || typeof event !== "object" || Array.isArray(event))) {
    throw new GatewayError("Gateway usage history was invalid.", { code: "INVALID_RESPONSE" });
  }
  return payload;
}

// One authenticated call to a plain account route (announcements, referrals, tickets). `body` is a JSON object
// or a FormData. Returns the parsed JSON, or {} when the response has none.
async function requestFlowApi({
  gatewayUrl,
  accessToken,
  path,
  method = 'GET',
  body,
  signal = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS),
  onUnauthorizedRefresh,
  fetchImpl = globalThis.fetch,isCurrent,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new GatewayError('Fetch is unavailable.', { code: 'INVALID_CONFIG' });
  }
  if (typeof path!=='string'||!path.startsWith('/')||path.startsWith('//')||/[\\#\x00-\x20]/.test(path)) {
    throw new GatewayError('Invalid request path.', { code: 'INVALID_CONFIG' });
  }
  const url = `${normalizeGatewayUrl(gatewayUrl)}${path}`;
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const { response } = await fetchWithAuthRefresh({
    accessToken,signal,isCurrent,readOnly:method==='GET'||method==='HEAD',
    onUnauthorizedRefresh:(method==='GET'||method==='HEAD')?onUnauthorizedRefresh:undefined,
    makeRequest: (token) => authorizedFetch(fetchImpl,url, {
      method,
      headers: buildAuthHeaders({
        accessToken: token,
        accept: 'application/json',
        contentType: body && !isForm ? 'application/json' : undefined,
      }),
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal,
    },isCurrent),
  });
  if (!response.ok) {
    throw await readErrorResponse(response);
  }
  const payload=await readJsonSafe(response);if(!current(isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'});return payload||{};
}

// Resolve immutable local-storage ownership only from an authenticated v2
// response bound to the exact current Flow installation. No email/token
// payload fallbacks. Missing identity leaves private stores locked.
async function fetchFlowIdentity({gatewayUrl,accessToken,installationId,signal=AbortSignal.timeout(8000),fetchImpl=globalThis.fetch}){
  const payload=await requestFlowApi({gatewayUrl,accessToken,path:'/auth/v2/identity',signal,fetchImpl});
  const accountId=require('./flow-owner-session').normalizeAccountId(payload?.user?.accountId);
  if(!accountId||payload?.product!==FLOW_PRODUCT||payload?.installation_id!==installationId)
    throw new GatewayError('Verified local account identity is unavailable.',{code:'IDENTITY_UNVERIFIED'});
  return {accountId,installationId};
}

// Flattens the /v1/ai/usage payload into the numbers the app shows. Counters are summed across observed and
// estimated usage; events with no usage data are reported separately as `missingRequests`.
function summarizeFlowUsage(payload) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const observed = payload?.observed || {};
  const estimated = payload?.estimated || {};
  const counter = (name) => num(observed.counters?.[name]) + num(estimated.counters?.[name]);
  const inputTokens = counter('input_tokens');
  const outputTokens = counter('output_tokens');
  const totalTokens = counter('total_tokens') || inputTokens + outputTokens;
  const missingRequests = num(payload?.missing?.event_count);
  return {
    from: payload?.from || null,
    to: payload?.to || null,
    requests: Number.isSafeInteger(payload?.request_count) && payload.request_count >= 0 ? payload.request_count : null,
    attempts: Number.isSafeInteger(payload?.attempt_count) && payload.attempt_count >= 0
      ? payload.attempt_count : num(observed.event_count) + num(estimated.event_count) + missingRequests,
    observedAttempts: num(observed.event_count),
    estimatedAttempts: num(estimated.event_count),
    missingAttempts: missingRequests,
    inputTokens,
    outputTokens,
    totalTokens,
  };
}

module.exports = {
  FLOW_OPERATIONS,
  FLOW_PRODUCT,
  LIVE_SUBPROTOCOL,
  GatewayError,
  normalizeGatewayUrl,
  toWsBaseUrl,
  CHAT_LIMITS,
  SHORT_LIMITS,
  clipUtf8,
  normalizeHistory,
  fetchWithRetry,
  warmUpGateway,
  streamFlowChat,
  isBareChatGreeting,
  generateFlow,
  proposeControlAction,
  checkFlowGatewayStatus,
  fetchFlowCapabilities,normalizeCapabilitySnapshot,
  fetchFlowRequestStatus,
  fetchFlowRecoveryStatus,
  recoverFlowText,
  createFlowLiveSession,
  requestFlowOtp,
  verifyFlowOtpAndLogin,
  refreshFlowSession,
  logoutFlowSession,
  fetchFlowUsage,
  fetchFlowIdentity,
  fetchFlowUsageEvents,
  requestFlowApi,
  summarizeFlowUsage,
};
