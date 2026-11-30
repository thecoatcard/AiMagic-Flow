// Wire details of the AiMagic gateway that the Flow engine talks to.
// Everything that depends on the backend contract lives here or in request-mapping.ts, so a contract change
// is a one-file edit. Sources: docs/gateway-plan/02-target-architecture.md (native installation proof),
// 15-approved-policy-table.md, 16-live-gateway-contract.md and AiMagicBackend/src/routes/gateway*.js.

export const PRODUCT = 'flow';
export const PROOF_PREFIX = 'aimagic-install-v1';

export const PATHS = {
  // Existing legacy OTP routes (AiMagicBackend/src/routes/auth.js).
  otpRequest: '/auth/login',
  otpVerify: '/auth/verify',
  // Native installation proof routes. ASSUMED: documented in 02-target-architecture.md, but the backend routes
  // do not exist yet. The challenge and complete paths are from the doc. The refresh and logout paths and the
  // refresh challenge fields (family_id) are a best guess. Re-check them when the backend routes land.
  challenge: '/auth/v2/installations/challenge',
  complete: '/auth/v2/installations/complete',
  refresh: '/auth/v2/installations/refresh',
  logout: '/auth/v2/installations/logout',
  // Gateway routes (exist in the backend).
  generate: '/v1/ai/generate',
  stream: '/v1/ai/stream',
  liveSessions: '/v1/ai/live/sessions',
} as const;

/** Operation labels from the approved policy table (product `flow`). */
export const OPERATIONS = {
  chat: 'flow_chat',
  solve: 'flow_solve',
  ask: 'flow_ask',
  cleanup: 'flow_cleanup',
  command: 'flow_command',
  live: 'live_transcribe',
} as const;
export type FlowOperation = (typeof OPERATIONS)[keyof typeof OPERATIONS];

/** Model aliases. Clients never send a provider model id. */
export const MODEL_ALIAS = { text: 'text_fast', live: 'live' } as const;

export const LIVE_SUBPROTOCOL = 'aimagic-live.v1';
export const LIVE_TICKET_PREFIX = 'ticket.';

export const b64url = (b: Buffer): string => b.toString('base64url');

/** Canonical bytes the installation key signs when registering. */
export function registerProof(p: {
  challengeId: string;
  challenge: string;
  product: string;
  platform: string;
  version: string;
}): Buffer {
  return Buffer.from(
    [PROOF_PREFIX, 'register', p.challengeId, p.challenge, p.product, p.platform, p.version].join('\0'),
    'utf8',
  );
}

/** Canonical bytes for a refresh. It carries the token family id, never the refresh token itself. */
export function refreshProof(p: {
  challengeId: string;
  challenge: string;
  installationId: string;
  familyId: string;
}): Buffer {
  return Buffer.from(
    [PROOF_PREFIX, 'refresh', p.challengeId, p.challenge, p.installationId, p.familyId].join('\0'),
    'utf8',
  );
}

export type GatewayErrorCode =
  | 'NOT_CONFIGURED'
  | 'SIGNED_OUT'
  | 'SESSION_REVOKED'
  | 'UNAUTHORIZED'
  | 'CAPABILITY_DENIED'
  | 'INVALID_REQUEST'
  | 'IDEMPOTENCY_CONFLICT'
  | 'QUOTA_EXCEEDED'
  | 'OUTCOME_UNKNOWN'
  | 'PROVIDER_FAILED'
  | 'REQUEST_CANCELLED'
  | 'GATEWAY_UNAVAILABLE'
  | 'INVALID_RESPONSE'
  | 'STREAM_INTERRUPTED'
  | 'NETWORK'
  | 'LIVE_CLOSED';

const USER_TEXT: Record<GatewayErrorCode, string> = {
  NOT_CONFIGURED: 'The AiMagic gateway address is not set.',
  SIGNED_OUT: 'Sign in to AiMagic in Settings.',
  SESSION_REVOKED: 'This device was signed out. Sign in again.',
  UNAUTHORIZED: 'Sign in to AiMagic in Settings.',
  CAPABILITY_DENIED: 'This action is not allowed for your account.',
  INVALID_REQUEST: 'The request was not accepted.',
  IDEMPOTENCY_CONFLICT: 'The request was not accepted. Try again.',
  QUOTA_EXCEEDED: 'API quota exceeded. Try again later.',
  OUTCOME_UNKNOWN: 'The result of that request is unknown. Check before you try again.',
  PROVIDER_FAILED: 'The AI service could not finish the request.',
  REQUEST_CANCELLED: 'The request was cancelled.',
  GATEWAY_UNAVAILABLE: 'The AiMagic service is not available right now.',
  INVALID_RESPONSE: 'The AiMagic service sent an unreadable answer.',
  STREAM_INTERRUPTED: 'The answer stopped before it finished.',
  NETWORK: 'No network connection.',
  LIVE_CLOSED: 'The voice connection closed.',
};

/** A gateway failure. `message` is already safe and readable for the user. It never holds provider text. */
export class GatewayError extends Error {
  name = 'GatewayError';
  constructor(
    public readonly code: GatewayErrorCode,
    public readonly status?: number,
    public readonly requestId?: string,
    detail?: string,
  ) {
    super(detail ?? USER_TEXT[code]);
  }
}

const KNOWN_CODES = new Set<string>(Object.keys(USER_TEXT));

/** Turns a non-2xx gateway answer into an error. `body` is the parsed JSON, or null when unreadable. */
export function errorFromResponse(status: number, body: any): GatewayError {
  const requestId = typeof body?.request_id === 'string' ? body.request_id : undefined;
  const code = typeof body?.code === 'string' && KNOWN_CODES.has(body.code) ? body.code : undefined;
  if (code) return new GatewayError(code as GatewayErrorCode, status, requestId);
  if (status === 401) return new GatewayError('UNAUTHORIZED', status, requestId);
  if (status === 403) return new GatewayError('CAPABILITY_DENIED', status, requestId);
  if (status === 429) return new GatewayError('QUOTA_EXCEEDED', status, requestId);
  if (status === 400 || status === 404 || status === 413) return new GatewayError('INVALID_REQUEST', status, requestId);
  if (status === 502) return new GatewayError('PROVIDER_FAILED', status, requestId);
  return new GatewayError('GATEWAY_UNAVAILABLE', status, requestId);
}

/** The text shown to the user for any error. */
export const describeFailure = (e: unknown, fallback: (e: unknown) => string): string =>
  e instanceof GatewayError ? e.message : fallback(e);
