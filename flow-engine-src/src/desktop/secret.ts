// Rewritten for AiMagic Flow: adapted from flow-dictation apps/desktop/src/secret.ts. It declares its own
// GatewaySessionConfig and keeps the KeyVault, so it is no longer a verbatim copy of the sibling file.
import { safeStorage } from 'electron';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

export interface GatewaySessionConfig {
  baseUrl: string;
  installationId: string;
  accessToken: string;
  refreshToken?: string;
}

function normalizeGatewaySession(raw: unknown): GatewaySessionConfig | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.baseUrl !== 'string' ||
    typeof r.installationId !== 'string' ||
    typeof r.accessToken !== 'string'
  ) {
    return null;
  }
  const baseUrl = r.baseUrl.trim().replace(/\/+$/, '');
  const installationId = r.installationId.trim();
  const accessToken = r.accessToken.trim();
  if (!baseUrl || !installationId || !accessToken) return null;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const cleanUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  const refreshToken =
    typeof r.refreshToken === 'string' && r.refreshToken.trim()
      ? r.refreshToken.trim()
      : undefined;
  return {
    baseUrl: cleanUrl,
    installationId,
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
  };
}

/**
 * Gateway session credentials at rest, encrypted with the OS keychain via safeStorage.
 * Never falls back to plaintext storage or environment variables.
 */
export class GatewayVault {
  constructor(private readonly file: string) {}

  get available(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  get(): GatewaySessionConfig | null {
    if (!existsSync(this.file) || !this.available) return null;
    try {
      const json = safeStorage.decryptString(readFileSync(this.file));
      return normalizeGatewaySession(JSON.parse(json));
    } catch {
      return null;
    }
  }

  has(): boolean {
    return this.get() !== null;
  }

  set(session: GatewaySessionConfig): void {
    if (!this.available) throw new Error('Secure storage is not available on this system.');
    const clean = normalizeGatewaySession(session);
    if (!clean) throw new Error('Invalid gateway session configuration.');
    writeFileSync(this.file, safeStorage.encryptString(JSON.stringify(clean)));
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}

/**
 * API key at rest, encrypted with the OS keychain via safeStorage. It lives in its own file, never
 * in flow-config.json, so config export can't leak it. GEMINI_API_KEY in the environment is a
 * dev fallback only.
 */
export class KeyVault {
  constructor(private readonly file: string) {}

  get available(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  has(): boolean {
    return existsSync(this.file) || !!process.env.GEMINI_API_KEY;
  }

  get(): string {
    if (existsSync(this.file) && this.available) {
      try {
        return safeStorage.decryptString(readFileSync(this.file));
      } catch {
        // unreadable (e.g. different OS user): treat as unset
      }
    }
    return process.env.GEMINI_API_KEY ?? '';
  }

  set(key: string): void {
    if (!this.available) throw new Error('Secure storage is not available on this system.');
    writeFileSync(this.file, safeStorage.encryptString(key.trim()));
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}
