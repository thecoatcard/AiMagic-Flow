// Key handling that the entry exposes to main.js and to the settings window (getKey, setKey, testKey, clearKey).
// It is kept in one small module so a gateway transport can replace it in one place. `getKey` hands the raw
// provider key to the main process; that contract is a known migration target.
import { friendlyMessage } from './core/errors';
import { GeminiCleanupClient } from './core/cleanup';
import { getTransport } from './gemini-transport';

export interface VaultLike {
  has(): boolean;
  get(): string;
  set(key: string): void;
  clear(): void;
}

export interface KeyApiDeps {
  vault: VaultLike;
  /** Model used for the key test (the cleanup model). */
  testModel: () => string;
  onKeyChanged?: (hasKey: boolean) => void;
  /** Sends one tiny request. Rejects when the key does not work. Defaults to the transport-backed cleanup client. */
  ping?: (apiKey: string, model: string) => Promise<unknown>;
  /** Drops cached SDK clients. Defaults to the transport reset. */
  resetClient?: () => void;
  describeError?: (e: unknown) => string;
}

export interface KeyTestResult {
  ok: boolean;
  message: string;
}

const defaultPing = (apiKey: string, model: string) =>
  new GeminiCleanupClient(apiKey, model).generate('Reply with the single word OK.', 'ping');

export function createKeyApi(deps: KeyApiDeps) {
  const { vault, onKeyChanged } = deps;
  const ping = deps.ping ?? defaultPing;
  const resetClient = deps.resetClient ?? (() => getTransport().reset());
  const describeError = deps.describeError ?? friendlyMessage;

  async function testKeyValue(key?: string): Promise<KeyTestResult> {
    const apiKey = key !== undefined ? key.trim() : vault.get();
    if (!apiKey) return { ok: false, message: 'No API key saved.' };
    try {
      await ping(apiKey, deps.testModel());
      return { ok: true, message: 'Key works.' };
    } catch (e) {
      return { ok: false, message: describeError(e) };
    }
  }

  return {
    hasKey: () => vault.has(),
    getKey: () => vault.get(),
    testKey: () => testKeyValue(),
    testKeyValue,
    /** Used by main.js: validates the key with a real request before saving it. */
    async setKey(key: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
      if (typeof key !== 'string' || key.trim().length < 10) {
        return { ok: false, error: 'That does not look like a valid Gemini API key.' };
      }
      const check = await testKeyValue(key);
      if (!check.ok) return { ok: false, error: check.message };
      vault.set(key);
      onKeyChanged?.(true);
      return { ok: true };
    },
    clearKey(): void {
      vault.clear();
      resetClient();
      onKeyChanged?.(false);
    },
    /** Settings window "save": no live test, same as the shipped `key:set` handler. */
    saveKeyUnchecked(key: unknown): { ok: true } | { ok: false; error: string } {
      if (typeof key !== 'string' || key.trim().length < 10)
        return { ok: false, error: 'That does not look like an API key.' };
      try {
        vault.set(key);
        onKeyChanged?.(vault.has());
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Could not save the key.' };
      }
    },
    /** Settings window "remove": the shipped `key:clear` handler did not reset the client cache. */
    clearKeyUnchecked(): void {
      vault.clear();
      onKeyChanged?.(vault.has());
    },
  };
}
