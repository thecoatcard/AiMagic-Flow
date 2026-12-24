// Rewritten from AiMagic-Flow/flow-dist/flow-engine.js (bundle lines 40828-40878, module flow/packages/core/src/cleanup.ts).
// Same behavior as the shipped module. The only change: the SDK calls moved behind GeminiTransport.
import { getTransport } from '../gemini-transport';

export interface CleanupClient {
  /** The transport already retries transient failures with the same idempotency key. */
  handlesRetries?: boolean;
  /** Returns the model's text for one cleanup request. Rejects on failure or abort. */
  generate(
    system: string,
    user: string,
    signal?: AbortSignal,
    /**
     * `search`: let the model look things up on the web (Google Search), for questions about current facts.
     * `requireComplete`: reject output that stopped early (token limit or any non-normal stop).
     */
    options?: { search?: boolean; requireComplete?: boolean; canDispatch?: () => boolean },
  ): Promise<string>;
}

export class CleanupOutputError extends Error {
  name = 'CleanupOutputError';
  constructor(public readonly reason: string) {
    super('Cleanup response rejected');
  }
}

export class GeminiCleanupClient implements CleanupClient {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly onUsage?: (u: { inputTokens: number; outputTokens: number }) => void,
  ) {
    getTransport().prepare(apiKey);
  }

  async generate(
    system: string,
    user: string,
    signal?: AbortSignal,
    options?: { search?: boolean; requireComplete?: boolean; canDispatch?: () => boolean },
  ): Promise<string> {
    const res = await getTransport().generate(this.apiKey, {
      model: this.model,
      system,
      user,
      signal,
      search: options?.search,
    });
    if (res.usage) this.onUsage?.(res.usage);
    if (options?.requireComplete && res.finish && res.finish !== 'stop') {
      throw new CleanupOutputError(res.finish === 'max-tokens' ? 'token-limit' : 'generation-stopped');
    }
    return res.text;
  }
}
