// The only place in the engine that touches the Gemini SDK.
//
// Every model call (cleanup, command, ask, style, key test, Live STT) goes through a GeminiTransport.
// The default transport is DisabledGeminiTransport (fail closed). The shipped engine reaches models only through
// the AiMagic gateway, so DirectGeminiTransport is kept for tests and an explicit setTransport() call.
import { FinishReason, GoogleGenAI, Modality, ThinkingLevel } from '@google/genai';

export interface GenerateRequest {
  model: string;
  system: string;
  user: string;
  signal?: AbortSignal;
  /** Let the model use Google Search (questions about current facts). */
  search?: boolean;
}

/** `other` is any stop reason except a normal stop or an unspecified one. Absent means the SDK gave none. */
export type FinishKind = 'stop' | 'max-tokens' | 'other';

export interface GenerateResult {
  text: string;
  usage?: { inputTokens: number; outputTokens: number };
  finish?: FinishKind;
}

export interface LiveRequest {
  model: string;
  vocabulary: string[];
}

/** The slice of a Live socket the engine uses. */
export interface LiveSocket {
  sendRealtimeInput(p: { audio?: { data: string; mimeType: string }; audioStreamEnd?: boolean }): void;
  close(): void;
}

export interface LiveCallbacks {
  onmessage: (m: any) => void;
  onerror: (e: unknown) => void;
  onclose: (e?: unknown) => void;
}

export interface GeminiTransport {
  /** Short name for logs and tests, for example "direct". */
  readonly kind: string;
  /**
   * Eager setup for a key. Called when a client object is created so that a bad key setup fails at the same
   * point as before (the old code built the SDK client in the constructor).
   */
  prepare(apiKey: string): void;
  generate(apiKey: string, req: GenerateRequest): Promise<GenerateResult>;
  liveConnect(apiKey: string, req: LiveRequest, cb: LiveCallbacks): Promise<LiveSocket>;
  /** Drop any cached client, for example after the key is cleared. */
  reset(): void;
}

export function finishKind(reason: unknown): FinishKind | undefined {
  if (!reason || reason === FinishReason.FINISH_REASON_UNSPECIFIED) return undefined;
  if (reason === FinishReason.STOP) return 'stop';
  if (reason === FinishReason.MAX_TOKENS) return 'max-tokens';
  return 'other';
}

/** The subset of GoogleGenAI that DirectGeminiTransport calls. Lets tests inject a fake. */
export interface SdkClientLike {
  models: { generateContent(params: any): Promise<any> };
  live: { connect(params: any): Promise<LiveSocket> };
}

// The SDK defaults to API v1, but Live (and these models) are served on v1beta: v1 gives a 404.
const defaultCreate = (apiKey: string): SdkClientLike =>
  new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } }) as unknown as SdkClientLike;

export class DirectGeminiTransport implements GeminiTransport {
  readonly kind = 'direct';
  private client: SdkClientLike | undefined;
  private clientKey: string | undefined;

  constructor(private readonly create: (apiKey: string) => SdkClientLike = defaultCreate) {}

  private ai(apiKey: string): SdkClientLike {
    if (!this.client || this.clientKey !== apiKey) {
      this.client = this.create(apiKey);
      this.clientKey = apiKey;
    }
    return this.client;
  }

  prepare(apiKey: string): void {
    this.ai(apiKey);
  }

  async generate(apiKey: string, req: GenerateRequest): Promise<GenerateResult> {
    const res = await this.ai(apiKey).models.generateContent({
      model: req.model,
      contents: req.user,
      config: {
        systemInstruction: req.system,
        temperature: 0,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        abortSignal: req.signal,
        ...(req.search ? { tools: [{ googleSearch: {} }] } : {}),
      },
    });
    const m = res.usageMetadata;
    return {
      text: res.text ?? '',
      usage: m
        ? {
            inputTokens: m.promptTokenCount ?? 0,
            outputTokens: (m.candidatesTokenCount ?? 0) + (m.thoughtsTokenCount ?? 0),
          }
        : undefined,
      finish: finishKind(res.candidates?.[0]?.finishReason),
    };
  }

  liveConnect(apiKey: string, req: LiveRequest, cb: LiveCallbacks): Promise<LiveSocket> {
    return this.ai(apiKey).live.connect({
      model: req.model,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: req.vocabulary.length ? { customVocabulary: req.vocabulary } : {},
      },
      callbacks: { onmessage: cb.onmessage, onerror: cb.onerror, onclose: (e: unknown) => cb.onclose(e) },
    });
  }

  reset(): void {
    this.client = this.clientKey = undefined;
  }
}

/**
 * Default transport. Direct Google access with a local key is retired: every model call goes through the AiMagic
 * gateway (src/core/gateway.ts). The engine entry no longer calls this transport, and if anything still does, it
 * fails closed instead of reaching Google. DirectGeminiTransport stays only for tests and for a deliberate
 * setTransport() call.
 */
export class DisabledGeminiTransport implements GeminiTransport {
  readonly kind = 'disabled';
  private fail(): never {
    throw new Error('Direct Gemini access is disabled. Sign in to AiMagic to use the gateway.');
  }
  prepare(): void {
    this.fail();
  }
  generate(): Promise<GenerateResult> {
    return Promise.reject(new Error('Direct Gemini access is disabled. Sign in to AiMagic to use the gateway.'));
  }
  liveConnect(): Promise<LiveSocket> {
    return Promise.reject(new Error('Direct Gemini access is disabled. Sign in to AiMagic to use the gateway.'));
  }
  reset(): void {}
}

let current: GeminiTransport = new DisabledGeminiTransport();

export const getTransport = (): GeminiTransport => current;
export const setTransport = (t: GeminiTransport): void => {
  current = t;
};
