// Rewritten for AiMagic Flow: adds the product "flow" operations (flow_cleanup, flow_ask, flow_command) to the
// dictation set from flow-dictation. The installation product is "flow", so the dictation_* ids would be denied.
import {normalizeProblem,validId,validBearer,validTicket,validReady,current,authorizedFetch,boundedJson,LIVE_PATH,LIVE_PROTOCOL} from '../../../gateway-wire-contract';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CleanupClient } from './cleanup';
import type { LiveConnect, LiveHandlers, LiveSessionLike } from './stt';

export type GatewayOperation =
  | 'dictation_cleanup'
  | 'dictation_ask'
  | 'dictation_command'
  | 'flow_cleanup'
  | 'flow_ask'
  | 'flow_command'
  | 'flow_speak';

export interface GatewayErrorOptions {
  status?: number;
  code?: string;
  requestId?: string;
  outcomeUnknown?: boolean;
  cause?: unknown;
  protocol?: ReturnType<typeof normalizeProblem>;
}

export class GatewayError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly requestId?: string;
  readonly outcomeUnknown: boolean;
  readonly protocol?: ReturnType<typeof normalizeProblem>;
  readonly quotaReason?: string|null;
  readonly liveLimitReason?: string|null;

  constructor(message: string, opts: GatewayErrorOptions = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'GatewayError';
    this.status = opts.status;
    this.code = opts.code;
    this.requestId = opts.requestId;
    this.protocol=opts.protocol;this.quotaReason=opts.protocol?.quotaReason;this.liveLimitReason=opts.protocol?.liveLimitReason;
    this.outcomeUnknown =
      opts.outcomeUnknown ?? (opts.status === 409 && opts.code === 'OUTCOME_UNKNOWN');
  }
}

export interface GatewayWebSocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: string | Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
}

export interface GatewayClientConfig {
  /** Base HTTP(S) URL of AiMagicBackend, e.g. "https://api.example.com". */
  baseUrl: string;
  /** Returns the v2 installation Bearer access token. */
  getAccessToken: () => string | Promise<string>;
  /** Installation ID bound to the v2 session (required for Live `hello`). */
  installationId?: string;
  /** Captured host owner/installation epoch, never serialized. */
  isCurrent?:()=>boolean;
  onUnauthorizedRefresh?:(stale:string)=>Promise<string|null>;
  /** Optional fetch implementation (defaults to globalThis.fetch). */
  fetch?: typeof fetch;
  /** Optional WebSocket factory (defaults to globalThis.WebSocket). */
  createWebSocket?: (url: string, protocols: string[]) => GatewayWebSocketLike;
  /** Optional Idempotency-Key generator (defaults to randomUUID). */
  newIdempotencyKey?: () => string;
}

export interface GatewayCleanupOptions {
  /** Gateway operation ID. Defaults to 'dictation_cleanup'. */
  operation?: GatewayOperation;
  /** Logical model alias. Defaults to 'text_fast'. */
  model?: string;
  /** Sampling temperature. Defaults to 0. */
  temperature?: number;
  /** Usage callback when the gateway reports token counts. */
  onUsage?: (u: { inputTokens: number; outputTokens: number }) => void;
}

export interface GatewayStatusResult {
  status: 'available' | 'unavailable';
  policyVersion?: string;
  product?: string;
  capabilities: { http: boolean; live: boolean };
}

export interface GatewayLiveOptions {
  /** Gateway live operation ID. Defaults to 'dictation_live'. */
  operation?: string;
  /** Logical model alias. Defaults to 'live_stt'. */
  model?: string;
  /** Allowlisted tool names. Defaults to []. */
  tools?: string[];
  /** Timeout waiting for WS open + `ready` frame. Defaults to 10000 ms. */
  connectTimeoutMs?: number;
  /** Optional token refresh hook called on `auth_expiring`. Defaults to `config.getAccessToken`. */
  onReauth?: () => Promise<string | null>;
}

type LiveMessage = Parameters<LiveHandlers['onmessage']>[0];
type LiveServerContent = NonNullable<LiveMessage['serverContent']>;

function liveMessage(serverContent: LiveServerContent): LiveMessage {
  return { serverContent } as LiveMessage;
}
const WS_OPEN = 1;
const WS_CONNECTING = 0;

/** Connect and first-byte timeout for one HTTP attempt. Bodies and streams have no overall cap. */
export const GATEWAY_FIRST_BYTE_TIMEOUT_MS = 20_000;
/** Waits before retry 1 and retry 2. A cold Render start can fail the first calls with 502/503/504. */
export const GATEWAY_RETRY_DELAYS_MS: readonly number[] = [400, 1500];
const RETRYABLE_STATUSES = new Set([502, 503, 504]);

/**
 * fetch with a first-byte timeout and up to two retries on network errors and 502/503/504.
 * The caller builds the headers once, so every retry carries the SAME Idempotency-Key.
 */
export async function fetchWithRetry(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  opts: { timeoutMs?: number; delaysMs?: readonly number[]; canDispatch?: () => boolean } = {},
): Promise<Response> {
  const timeoutMs = opts.timeoutMs ?? GATEWAY_FIRST_BYTE_TIMEOUT_MS;
  const delays = opts.delaysMs ?? GATEWAY_RETRY_DELAYS_MS;
  const outer = init.signal ?? undefined;
  for (let attempt = 0; ; attempt++) {
    if(opts.canDispatch?.()===false)throw Object.assign(new Error("Context no longer current"),{name:"AbortError"});
    const controller = new AbortController();
    let timedOut = false;
    // Keep cancellation linked through body reads after the first-byte timer is cleared.
    const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const res = await authorizedFetch(fetchFn,url,{...init,signal},opts.canDispatch);
      if (RETRYABLE_STATUSES.has(res.status) && attempt < delays.length) {
        try { await res.body?.cancel(); } catch { /* ignore */ }
      } else {
        return res;
      }
    } catch (err) {
      if (outer?.aborted) throw err;
      if (attempt >= delays.length) {
        if (timedOut) {
          throw new GatewayError('The AiMagic server did not respond in time.', {
            code: 'TIMEOUT',
            cause: err,
          });
        }
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }
    await sleep(delays[attempt]!, undefined, { signal: outer });
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new GatewayError('Invalid gateway base URL.', {
      status: 400,
      code: 'INVALID_REQUEST',
    });
  }
  if (parsed.username||parsed.password||parsed.search||parsed.hash)throw new GatewayError('Invalid gateway base URL.',{code:'INVALID_REQUEST'});
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new GatewayError('Gateway base URL must use http or https.', {
      status: 400,
      code: 'INVALID_REQUEST',
    });
  }
  if(parsed.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(parsed.hostname))throw new GatewayError('HTTPS gateway required outside loopback.',{code:'INVALID_REQUEST'});
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function toWebSocketUrl(httpBaseUrl: string, connectPath: string): string {
  const cleanPath = connectPath.split('?')[0]!.split('#')[0]!;
  const pathWithSlash = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
  const wsOrigin = httpBaseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return `${wsOrigin}${pathWithSlash}`;
}

function requireCurrent(config:GatewayClientConfig,signal?:AbortSignal){
  if(!current(config.isCurrent,signal))throw Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError',code:'REQUEST_CANCELLED'});
}
async function resolveAccessToken(config: GatewayClientConfig,signal?:AbortSignal): Promise<string> {
  requireCurrent(config,signal);
  const raw=await config.getAccessToken(),token=typeof raw==='string'?raw.trim():'';
  requireCurrent(config,signal);
  if(!validBearer(token)) {
    throw new GatewayError('Missing gateway access token.', {
      status: 401,
      code: 'UNAUTHORIZED',
    });
  }
  return token;
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await res.json();
    return typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

async function parseWireResponse(res:Response):Promise<Record<string,unknown>>{
 if(res.ok)return parseJsonSafe(res);
 const value=await boundedJson(res);return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
}
function httpErrorFromBody(status:number,body:Record<string,unknown>,headers?:Headers):GatewayError{
 const protocol=normalizeProblem(status,body,headers);
 return new GatewayError(protocol.message,{status,code:protocol.code,requestId:protocol.requestId??undefined,outcomeUnknown:protocol.outcomeUnknown,protocol});
}
async function executeAuthorized(config:GatewayClientConfig,token:string,send:(token:string)=>Promise<Response>,signal?:AbortSignal):Promise<{response:Response,token:string}>{
 requireCurrent(config,signal);const response=await send(token);requireCurrent(config,signal);
 if(response.status!==401||!config.onUnauthorizedRefresh)return {response,token};
 const info=normalizeProblem(response.status,await parseJsonSafe(response.clone()),response.headers);
 requireCurrent(config,signal);
 if(!info.preAdmissionAuth)return {response,token};
 const next=await config.onUnauthorizedRefresh(token);requireCurrent(config,signal);
 if(typeof next!=='string'||!validBearer(next.trim()))return {response,token};
 try{await response.body?.cancel();}catch{}
 requireCurrent(config,signal);const retried=await send(next.trim());requireCurrent(config,signal);
 return {response:retried,token:next.trim()};
}
function mapCloseCodeToStatus(closeCode: unknown): number | undefined {
  switch (closeCode) {
    case 1009:
      return 413;
    case 4400:
      return 400;
    case 4409:
      return 409;
    case 4401:
      return 401;
    case 4403:
    case 4410:
      return 403;
    case 4429:
      return 429;
    case 4503:
      return 503;
    default:
      return undefined;
  }
}

function extractUsage(
  usage: unknown,
): { inputTokens: number; outputTokens: number } | undefined {
  if (typeof usage !== 'object' || usage === null || Array.isArray(usage)) return undefined;
  const u = usage as Record<string, unknown>;
  const input =
    typeof u.input_tokens === 'number'
      ? u.input_tokens
      : typeof u.inputTokens === 'number'
        ? u.inputTokens
        : typeof u.prompt_tokens === 'number'
          ? u.prompt_tokens
          : undefined;
  const output =
    typeof u.output_tokens === 'number'
      ? u.output_tokens
      : typeof u.outputTokens === 'number'
        ? u.outputTokens
        : typeof u.completion_tokens === 'number'
          ? u.completion_tokens
          : undefined;
  if (input === undefined && output === undefined) return undefined;
  return { inputTokens: input ?? 0, outputTokens: output ?? 0 };
}

function defaultWebSocketFactory(url: string, protocols: string[]): GatewayWebSocketLike {
  const WS = globalThis.WebSocket as unknown as new (
    url: string,
    protocols?: string | string[],
  ) => GatewayWebSocketLike;
  if (typeof WS !== 'function') {
    throw new GatewayError('WebSocket is not available in this runtime.', {
      code: 'WEBSOCKET_UNAVAILABLE',
    });
  }
  return new WS(url, protocols);
}

/**
 * Creates a CleanupClient backed by AiMagicBackend's `POST /v1/ai/generate` gateway endpoint.
 */
export function createGatewayCleanupClient(
  config: GatewayClientConfig,
  options: GatewayCleanupOptions = {},
): CleanupClient {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const fetchFn = config.fetch ?? globalThis.fetch;
  const newKey = config.newIdempotencyKey ?? randomUUID;
  const operation: GatewayOperation = options.operation ?? 'dictation_cleanup';
  const model = options.model ?? 'text_fast';
  const temperature = options.temperature ?? 0;

  return {
    handlesRetries: true,
    async generate(
      system: string,
      user: string,
      signal?: AbortSignal,
      reqOptions?: { search?: boolean; canDispatch?: () => boolean },
    ): Promise<string> {
      const token = await resolveAccessToken(config,signal);
      const tools =
        (operation === 'dictation_ask' || operation === 'flow_ask') && reqOptions?.search ? ['google_search'] : [];
      const input: Record<string, unknown> = {
        text: user,
        temperature,
        ...(system ? { systemInstruction: system } : {}),
      };
      const key=newKey();const {response:res}=await executeAuthorized(config,token,activeToken=>fetchWithRetry(fetchFn, `${baseUrl}/v1/ai/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${activeToken}`,
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ operation, model, input, tools }),
        signal,
      }, {delaysMs:[],canDispatch:()=>current(config.isCurrent,signal)&&reqOptions?.canDispatch?.()!==false}),signal);
      const body=await parseWireResponse(res);requireCurrent(config,signal);
      if(reqOptions?.canDispatch?.()===false)throw Object.assign(new Error('Context no longer current'),{name:'AbortError'});
      if (!res.ok) throw httpErrorFromBody(res.status,body,res.headers);
      const usage = extractUsage(body.usage);
      if (usage) options.onUsage?.(usage);
      if (typeof body.text !== 'string') {
        throw new GatewayError(
          typeof body.state === 'string' ? `Request state: ${body.state}. No answer was returned.` : 'Gateway response is missing text.',
          { status: res.status, requestId: typeof body.request_id === 'string' ? body.request_id : undefined,
            code: body.state ? 'RESULT_NOT_REPLAYABLE' : 'INVALID_RESPONSE' },
        );
      }
      return body.text;
    },
  };
}

export interface GatewaySpeakerOptions {
  /** Gateway operation ID. Defaults to 'dictation_speak'. */
  operation?: GatewayOperation;
  /** Logical model alias. Defaults to 'tts_default'. */
  model?: string;
}

/** Longest text one speak request may carry. The gateway rejects more. */
export const MAX_SPEAK_CHARS = 1200;

/**
 * Natural read-aloud voice through the gateway (`POST /v1/ai/speak`). Each call returns one WAV clip
 * for text up to MAX_SPEAK_CHARS. An unavailable backend is surfaced; no local voice is used.
 */
export function createGatewaySpeaker(config: GatewayClientConfig, options: GatewaySpeakerOptions = {}) {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const fetchFn = config.fetch ?? globalThis.fetch;
  const newKey = config.newIdempotencyKey ?? randomUUID;
  const operation: GatewayOperation = options.operation ?? 'dictation_speak';
  const model = options.model ?? 'tts_default';

  return {
    async synthesize(text: string, signal?: AbortSignal): Promise<Buffer> {
      const token = await resolveAccessToken(config,signal);
      const key=newKey();const {response:res}=await executeAuthorized(config,token,activeToken=>fetchWithRetry(fetchFn, `${baseUrl}/v1/ai/speak`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${activeToken}`,
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ operation, model, input: { text } }),
        signal,
      }, { timeoutMs:65_000,delaysMs:[],canDispatch:()=>current(config.isCurrent,signal)}),signal);
      const body=await parseWireResponse(res);requireCurrent(config,signal);
      if (!res.ok) throw httpErrorFromBody(res.status,body,res.headers);
      if (body.mime_type !== 'audio/wav' || typeof body.audio !== 'string' || body.audio.length === 0 || body.audio.length > 12 * 1024 * 1024) {
        throw new GatewayError('Gateway response is missing valid audio.', { status: res.status, code: 'INVALID_RESPONSE' });
      }
      const clip = Buffer.from(body.audio, 'base64');
      if (clip.length < 44 || clip.length > 8 * 1024 * 1024 ||
          clip.toString('ascii',0,4) !== 'RIFF' || clip.toString('ascii',8,12) !== 'WAVE' ||
          clip.readUInt32LE(4) + 8 !== clip.length) {
        throw new GatewayError('Gateway response is missing valid audio.', { status: res.status, code: 'INVALID_RESPONSE' });
      }
      return clip;
    },
  };
}

/**
 * Checks gateway availability and product capabilities via `GET /v1/ai/status`.
 */
export async function checkGatewayStatus(
  config: GatewayClientConfig,
  signal?: AbortSignal,
): Promise<GatewayStatusResult> {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const fetchFn = config.fetch ?? globalThis.fetch;
  const token = await resolveAccessToken(config,signal);
  const {response:res}=await executeAuthorized(config,token,activeToken=>authorizedFetch(fetchFn,`${baseUrl}/v1/ai/status`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${activeToken}`,
    },
    signal,
  },config.isCurrent),signal);
  const body=await parseWireResponse(res);requireCurrent(config,signal);
  if (!res.ok) throw httpErrorFromBody(res.status,body,res.headers);
  const caps =
    typeof body.capabilities === 'object' && body.capabilities !== null
      ? (body.capabilities as Record<string, unknown>)
      : {};
  return {
    status: body.status === 'available' ? 'available' : 'unavailable',
    ...(typeof body.policy_version === 'string' ? { policyVersion: body.policy_version } : {}),
    ...(typeof body.product === 'string' ? { product: body.product } : {}),
    capabilities: {
      http: Boolean(caps.http),
      live: Boolean(caps.live),
    },
  };
}

/**
 * Creates a LiveConnect backed by AiMagicBackend's `aimagic-live.v1` gateway protocol:
 * 1. `POST /v1/ai/live/sessions` -> `{ session_id, ticket, connect_path, subprotocol }`
 * 2. WebSocket to `<wsBaseUrl><connect_path>` with subprotocols `[subprotocol, "ticket.<ticket>"]`
 * 3. `hello` -> `ready` -> binary PCM 16-bit mono 16kHz frames -> `audio_end` -> `transcript` / `turn_complete` -> `close`
 */
export function createGatewayLiveConnect(
  config: GatewayClientConfig,
  options: GatewayLiveOptions = {},
): LiveConnect {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const fetchFn = config.fetch ?? globalThis.fetch;
  const createWs = config.createWebSocket ?? defaultWebSocketFactory;
  const newKey = config.newIdempotencyKey ?? randomUUID;
  const operation = options.operation ?? 'dictation_live';
  const model = options.model ?? 'live_stt';
  const tools = options.tools ?? [];
  const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;

  return async (handlers: LiveHandlers, signal?: AbortSignal): Promise<LiveSessionLike> => {
    const installationId=typeof config.installationId==='string'?config.installationId.trim():'';
    if(!validId(installationId)) {
      throw new GatewayError('Missing installationId for gateway live session.', {
        status: 400,
        code: 'INVALID_REQUEST',
      });
    }
    const token = await resolveAccessToken(config,signal);
    signal?.throwIfAborted();
    const key=newKey(),deadline=Date.now()+20000;
    let sessionRes:Response, sessionBody:Record<string,unknown>, activeToken=token;
    for(let waits=0;;waits++){
      let result;try{result=await executeAuthorized(config,activeToken,t=>fetchWithRetry(fetchFn,`${baseUrl}/v1/ai/live/sessions`,{
       method:'POST',signal,headers:{'Content-Type':'application/json',Authorization:`Bearer ${t}`,'Idempotency-Key':key},body:JSON.stringify({operation,model,tools})
      },{delaysMs:[],canDispatch:()=>current(config.isCurrent,signal)}),signal);}catch(error){if(!current(config.isCurrent,signal)||(error as any)?.name==='AbortError')throw error;throw new GatewayError('Live reservation outcome is unknown. Check before trying again.',{status:409,code:'OUTCOME_UNKNOWN'});}
      sessionRes=result.response;activeToken=result.token;sessionBody=await boundedJson(sessionRes,32768) as Record<string,unknown>??{};
      if(sessionRes.ok)break;
      requireCurrent(config,signal);
      const info=normalizeProblem(sessionRes.status,sessionBody,sessionRes.headers),retryAfter=sessionRes.headers.get('retry-after');
      const pause=retryAfter&&/^\d{1,6}$/.test(retryAfter)?Number(retryAfter)*1000:5000;
      if(!info.preAdmissionStarting&&sessionRes.status>=500)throw new GatewayError('Live reservation outcome is unknown. Check before trying again.',{status:409,code:'OUTCOME_UNKNOWN'});
      if(!info.preAdmissionStarting||waits>=3||Date.now()+pause>=deadline)throw httpErrorFromBody(sessionRes.status,sessionBody,sessionRes.headers);
      await sleep(pause,undefined,{signal});
    }
    const sessionId=typeof sessionBody.session_id==='string'?sessionBody.session_id:'';
    const ticket=typeof sessionBody.ticket==='string'?sessionBody.ticket:'';
    const connectPath=LIVE_PATH,subprotocol=LIVE_PROTOCOL;

    let releaseRequested = false;
    const release = () => {
      if(releaseRequested||!validId(sessionId)||sessionBody.installation_id!==installationId)return;
      releaseRequested = true;
      void fetchFn(`${baseUrl}/v1/ai/live/sessions/${encodeURIComponent(sessionId)}`, {
        method:'DELETE',headers:{Authorization:`Bearer ${activeToken}`},signal:AbortSignal.timeout(3000),redirect:'error',
      }).catch(() => undefined);
    };
    if (signal?.aborted) {
      release();
      signal.throwIfAborted();
    }
    // An idempotent POST replay has a session_id but the ticket can only be shown once.
    if(!validTicket(sessionBody,installationId)||!current(config.isCurrent,signal)){
      release();
      throw new GatewayError('Gateway live ticket unavailable.', {
        status:409,code:'OUTCOME_UNKNOWN',
      });
    }
    let ws: GatewayWebSocketLike;
    try {
      ws = createWs(toWebSocketUrl(baseUrl, connectPath), [subprotocol, `ticket.${ticket}`]);
      ws.binaryType = 'arraybuffer';
    } catch (error) {
      release();
      throw error;
    }

    let closedByClient = false;
    let finishing = false;
    let settleRelease: (() => void) | undefined;
    const sendPcm = (bytes: Uint8Array) => {
      if (closedByClient || !current(config.isCurrent,signal)||ws.readyState !== WS_OPEN) throw new GatewayError('Speech connection closed.', { code: 'SOCKET_CLOSED' });
      ws.send(bytes);
    };

    // Set when the gateway says in `ready` that it can clean the final transcript itself.
    let cleanupSupported = false;
    const adapter: LiveSessionLike = {
      get supportsCleanup() {
        return cleanupSupported;
      },
      sendPcm,
      // A normal client close lets the server finalize usage and return the credential to the pool.
      // In single-credential installations the HTTP fallback needs that same credential.
      finishInput() {
        if (closedByClient || finishing || ws.readyState !== WS_OPEN) return;
        finishing = true;
        return new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            release();
            settleRelease?.();
          }, 200);
          settleRelease = () => {
            clearTimeout(timer);
            settleRelease = undefined;
            closedByClient = true;
            try { if (ws.readyState === WS_OPEN) ws.close(1000); } catch {}
            resolve();
          };
          try { ws.send(JSON.stringify({ type: 'close' })); } catch { release(); settleRelease(); }
        });
      },
      sendRealtimeInput(p) {
        if(!current(config.isCurrent,signal)||closedByClient||ws.readyState!==WS_OPEN)throw new GatewayError('Speech connection closed.', { code: 'SOCKET_CLOSED' });
        if (p.audio?.data) {
          const pcm = Buffer.from(p.audio.data, 'base64');
          sendPcm(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
        }
        if (p.audioStreamEnd) {
          const system = cleanupSupported ? p.cleanup?.system : undefined;
          ws.send(JSON.stringify({ type: 'audio_end', ...(system ? { cleanup: { system } } : {}) }));
        }
      },
      close() {
        if (closedByClient) return;
        closedByClient = true;
        settleRelease?.();
        release();
        try {
          if (ws.readyState === WS_OPEN) {
            ws.send(JSON.stringify({ type: 'close' }));
            ws.close(1000);
          } else if (ws.readyState === WS_CONNECTING) {
            ws.close(1000);
          }
        } catch {
          // Socket may already be closing or closed.
        }
      },
    };

    return new Promise<LiveSessionLike>((resolve, reject) => {
      let settled = false;
      const abort = () => finishReject(signal?.reason ?? new Error('Transcription cancelled'));
      const timer = setTimeout(() => {
        if (settled) return;
        finishReject(
          new GatewayError('Timed out waiting for gateway live session ready.', {
            status:409,code:'OUTCOME_UNKNOWN',
          }),
        );
      }, connectTimeoutMs);

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve(adapter);
      };

      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        adapter.close();
        reject(err);
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });

      ws.onopen = () => {
        try {
          requireCurrent(config,signal);
          ws.send(
            JSON.stringify({
              type: 'hello',
              session_id: sessionId,
              installation_id: installationId,
            }),
          );
        } catch (err) {
          finishReject(err);
        }
      };

      ws.onmessage = (ev) => {
        if (closedByClient) return;
        if(!current(config.isCurrent,signal)){if(!settled)finishReject(Object.assign(new Error('Gateway request no longer current.'),{name:'AbortError'}));else adapter.close();return;}
        if (typeof ev.data !== 'string') return; // binary model audio frames are ignored for STT
        let frame: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(ev.data);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
          frame = parsed as Record<string, unknown>;
        } catch {
          return;
        }

        if(!settled&&frame.type!=='ready'&&frame.type!=='closing')return;
        switch (frame.type) {
          case 'released':
            settleRelease?.();
            return;
          case 'ready':
            if (!validReady(frame,sessionId)) {
              return finishReject(new GatewayError('Speech session mismatch.',{status:409,code:'OUTCOME_UNKNOWN'}));
            }
            cleanupSupported = Array.isArray(frame.features) && frame.features.includes('cleanup');
            finishResolve();
            return;
          case 'cleanup_started':
            handlers.onmessage({ serverContent: { cleanupStarted: true } } as unknown as LiveMessage);
            return;
          case 'cleaned': {
            if (typeof frame.source !== 'string') return;
            const usage = extractUsage(frame.usage);
            handlers.onmessage({
              serverContent: {
                cleaned: { source: frame.source, text: typeof frame.text === 'string' ? frame.text : null, ...(usage ? { usage } : {}) },
              },
            } as unknown as LiveMessage);
            return;
          }
          case 'transcript': {
            if (frame.role !== 'input' || typeof frame.text !== 'string') return;
            if (frame.final === true) {
              handlers.onmessage(liveMessage({ inputTranscription: { text: frame.text, finished: frame.finished === true } }));
            } else {
              handlers.onmessage(
                liveMessage({ interimInputTranscription: { text: frame.text } }),
              );
            }
            return;
          }
          case 'text': {
            if (typeof frame.text === 'string') {
              handlers.onmessage(
                liveMessage({ modelTurn: { parts: [{ text: frame.text }] } }),
              );
            }
            return;
          }
          case 'turn_complete':
            handlers.onmessage(liveMessage({ turnComplete: true }));
            return;
          case 'auth_expiring': {
            const refresh=options.onReauth??(()=>Promise.resolve(config.getAccessToken()));
            void Promise.resolve().then(()=>current(config.isCurrent,signal)&&!closedByClient?refresh():null)
              .then((fresh) => {
                if(typeof fresh==='string'&&validBearer(fresh.trim())&&!closedByClient&&current(config.isCurrent,signal)&&ws.readyState===WS_OPEN) {
                  ws.send(JSON.stringify({ type: 'reauth', access_token: fresh.trim() }));
                }
              })
              .catch(() => undefined);
            return;
          }
          case 'closing': {
            const info=normalizeProblem(mapCloseCodeToStatus(frame.close_code)??500,frame);
            const code=info.code,message=info.message;
            const err = new GatewayError(message, {
              code,
              status: mapCloseCodeToStatus(frame.close_code),
              requestId: sessionId,
            });
            if (!settled) finishReject(err);
            else handlers.onerror(err);
            return;
          }
          default:
            return;
        }
      };

      ws.onerror = (ev) => {
        if (closedByClient || finishing) return;
        if (!settled) {
          finishReject(
            ev instanceof Error
              ? ev
              : new GatewayError('Gateway live WebSocket error.', {
                  code: 'WEBSOCKET_ERROR',
                  cause: ev,
                }),
          );
        } else {
          handlers.onerror(ev);
        }
      };

      ws.onclose = (ev) => {
        if (finishing) {
          if (settleRelease && ev?.code !== 1000) release();
          settleRelease?.();
          return;
        }
        if (closedByClient) return;
        if (!settled) {
          finishReject(
            new GatewayError(
              `Gateway live socket closed before ready (${ev?.code ?? 'unknown'}).`,
              {
                code: 'SOCKET_CLOSED',
                status: mapCloseCodeToStatus(ev?.code),
              },
            ),
          );
        } else {
          if (ev?.code && ev.code !== 1000) {
            handlers.onerror(new GatewayError('Speech connection interrupted.', {
              code: 'SOCKET_CLOSED', status: mapCloseCodeToStatus(ev.code), requestId: sessionId,
            }));
          }
          handlers.onclose(ev);
        }
      };
    });
  };
}
