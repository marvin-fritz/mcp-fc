export type Scope = 'read' | 'write';

export interface ApiKeyDef {
  name: string;
  key: string;
  scopes: Set<Scope>;
}

export interface Config {
  port: number;
  /** Bind address. Default 127.0.0.1: nginx proxies mcp.odango.eu to 127.0.0.1:8814. */
  host: string;
  mongoUri: string;
  mongoDb: string;
  authDisabled: boolean;
  logLevel: string;
  apiKeys: ApiKeyDef[];
  /** Main public address and OAuth issuer, e.g. https://mcp.odango.eu */
  publicUrl: string;
  /** Further public addresses with an issuer of their own, e.g. https://mcp.finanz-copilot.de. Tokens hold at all of them. */
  publicUrlAliases: string[];
  /** Enables OAuth endpoints when set. */
  jwtSecret: string | null;
  /** MongoDB database for OAuth artifacts (clients/codes/refresh tokens). */
  mongoAuthDb: string;
  /** Heartbeat + command monitoring per fc-telemetry contract; off with FC_TELEMETRY=off. */
  telemetry: boolean;
}

const VALID_SCOPES: ReadonlySet<string> = new Set(['read', 'write']);

export function parseApiKeys(raw: string): ApiKeyDef[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const m = entry.match(/^([^:=\s]+):([^=\s]+)=(.+)$/);
      if (!m) throw new Error(`invalid MCP_API_KEYS entry (expected name:key=scope+scope): ${entry.slice(0, 24)}`);
      const scopes = m[3].split('+').map((s) => s.trim());
      for (const sc of scopes) {
        if (!VALID_SCOPES.has(sc)) throw new Error(`invalid scope '${sc}' in MCP_API_KEYS (allowed: read, write)`);
      }
      return { name: m[1], key: m[2], scopes: new Set(scopes as Scope[]) };
    });
}

/** Comma-separated origins. Requests are matched by host name, so each host name may appear only once. */
export function parsePublicUrlAliases(raw: string, publicUrl: string): string[] {
  const entries = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (entries.length === 0) return [];
  if (!URL.canParse(publicUrl)) throw new Error(`invalid MCP_PUBLIC_URL (expected https://host): ${publicUrl}`);
  const main = new URL(publicUrl);
  const byHostname = new Map([[main.hostname, main.origin]]);
  for (const entry of entries) {
    const url = URL.canParse(entry) ? new URL(entry) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.href !== `${url.origin}/`) {
      throw new Error(`invalid MCP_PUBLIC_URL_ALIASES entry (expected https://host): ${entry}`);
    }
    const known = byHostname.get(url.hostname);
    if (known && known !== url.origin) {
      throw new Error(`invalid MCP_PUBLIC_URL_ALIASES entry (same host name as ${known}): ${entry}`);
    }
    byHostname.set(url.hostname, url.origin);
  }
  return [...byHostname.values()].slice(1);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const authDisabled = env.MCP_AUTH_DISABLED === 'true';
  const apiKeys = parseApiKeys(env.MCP_API_KEYS ?? '');
  if (!authDisabled && apiKeys.length === 0) {
    throw new Error('MCP_API_KEYS is required unless MCP_AUTH_DISABLED=true');
  }
  const port = Number(env.MCP_PORT ?? 8814);
  const publicUrl = (env.MCP_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, '');
  return {
    port,
    host: env.MCP_HOST ?? '127.0.0.1',
    mongoUri: env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017',
    mongoDb: env.MONGODB_DB ?? 'financecentre',
    authDisabled,
    logLevel: env.LOG_LEVEL ?? 'info',
    apiKeys,
    publicUrl,
    publicUrlAliases: parsePublicUrlAliases(env.MCP_PUBLIC_URL_ALIASES ?? '', publicUrl),
    jwtSecret: env.MCP_JWT_SECRET || null,
    mongoAuthDb: env.MONGODB_AUTH_DB ?? 'mcp-fc',
    telemetry: env.FC_TELEMETRY !== 'off',
  };
}
