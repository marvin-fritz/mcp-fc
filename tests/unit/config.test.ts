import { describe, expect, it } from 'vitest';
import { loadConfig, parseApiKeys } from '../../src/config.js';

describe('parseApiKeys', () => {
  it('parses names, keys and scopes', () => {
    const keys = parseApiKeys('agent1:sk_abc=read+write, agent2:sk_def=read');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatchObject({ name: 'agent1', key: 'sk_abc' });
    expect(keys[0].scopes.has('write')).toBe(true);
    expect(keys[1].scopes.has('write')).toBe(false);
    expect(keys[1].scopes.has('read')).toBe(true);
  });

  it('rejects malformed entries and unknown scopes', () => {
    expect(() => parseApiKeys('no-separator')).toThrow(/invalid/i);
    expect(() => parseApiKeys('a:k=admin')).toThrow(/scope/i);
  });
});

describe('loadConfig', () => {
  it('applies defaults and parses env', () => {
    const c = loadConfig({ MCP_API_KEYS: 'a:k=read' });
    expect(c.port).toBe(8814);
    expect(c.host).toBe('127.0.0.1');
    expect(c.mongoUri).toBe('mongodb://127.0.0.1:27017');
    expect(c.mongoDb).toBe('financecentre');
    expect(c.authDisabled).toBe(false);
    expect(c.apiKeys).toHaveLength(1);
  });

  it('binds to localhost by default and honours MCP_HOST', () => {
    expect(loadConfig({ MCP_AUTH_DISABLED: 'true' }).host).toBe('127.0.0.1');
    expect(loadConfig({ MCP_AUTH_DISABLED: 'true', MCP_HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
  });

  it('requires keys unless auth is disabled', () => {
    expect(() => loadConfig({})).toThrow(/MCP_API_KEYS/);
    expect(loadConfig({ MCP_AUTH_DISABLED: 'true' }).authDisabled).toBe(true);
  });

  it('enables telemetry unless FC_TELEMETRY=off', () => {
    expect(loadConfig({ MCP_AUTH_DISABLED: 'true' }).telemetry).toBe(true);
    expect(loadConfig({ MCP_AUTH_DISABLED: 'true', FC_TELEMETRY: 'off' }).telemetry).toBe(false);
  });
});

describe('loadConfig oauth fields', () => {
  it('defaults publicUrl to localhost:port, jwtSecret to null, authDb to mcp-fc', () => {
    const c = loadConfig({ MCP_AUTH_DISABLED: 'true', MCP_PORT: '9000' });
    expect(c.publicUrl).toBe('http://localhost:9000');
    expect(c.jwtSecret).toBeNull();
    expect(c.mongoAuthDb).toBe('mcp-fc');
  });

  it('reads MCP_PUBLIC_URL, MCP_JWT_SECRET, MONGODB_AUTH_DB', () => {
    const c = loadConfig({
      MCP_AUTH_DISABLED: 'true',
      MCP_PUBLIC_URL: 'https://mcp.example.com',
      MCP_JWT_SECRET: 'sekrit',
      MONGODB_AUTH_DB: 'authdb',
    });
    expect(c.publicUrl).toBe('https://mcp.example.com');
    expect(c.jwtSecret).toBe('sekrit');
    expect(c.mongoAuthDb).toBe('authdb');
  });
});

describe('loadConfig public URL aliases', () => {
  const aliases = (raw: string | undefined, publicUrl = 'https://mcp.new.test') =>
    loadConfig({ MCP_AUTH_DISABLED: 'true', MCP_PUBLIC_URL: publicUrl, MCP_PUBLIC_URL_ALIASES: raw }).publicUrlAliases;

  it('defaults to none', () => {
    expect(aliases(undefined)).toEqual([]);
    expect(aliases('')).toEqual([]);
    expect(aliases(' , ')).toEqual([]);
  });

  it('strips trailing slashes, ignores empty entries, duplicates and the main address', () => {
    expect(aliases('https://mcp.old.test/, ,https://mcp.old.test,https://MCP.new.test/,https://mcp.third.test')).toEqual([
      'https://mcp.old.test',
      'https://mcp.third.test',
    ]);
  });

  it.each(['mcp.old.test', 'localhost:8814', 'ftp://mcp.old.test', 'https://', 'https://mcp.old.test/mcp', 'https://mcp.old.test?a=1', 'https://mcp.old.test#x'])(
    'refuses to start with %s',
    (entry) => {
      expect(() => aliases(`https://ok.test,${entry}`)).toThrow(/MCP_PUBLIC_URL_ALIASES.*expected https:\/\/host/);
    },
  );

  it('refuses two addresses on one host name: requests are told apart by host name', () => {
    expect(() => aliases('https://mcp.new.test:8443')).toThrow(/MCP_PUBLIC_URL_ALIASES.*same host name/);
    expect(() => aliases('https://mcp.old.test,http://mcp.old.test')).toThrow(/MCP_PUBLIC_URL_ALIASES.*same host name/);
  });

  it('names MCP_PUBLIC_URL when that one is invalid', () => {
    expect(() => loadConfig({ MCP_AUTH_DISABLED: 'true', MCP_PUBLIC_URL: 'mcp.new.test', MCP_PUBLIC_URL_ALIASES: 'https://mcp.old.test' })).toThrow(
      /invalid MCP_PUBLIC_URL \(expected https:\/\/host\): mcp\.new\.test/,
    );
  });

  it('leaves MCP_PUBLIC_URL unchecked without aliases, as before', () => {
    expect(loadConfig({ MCP_AUTH_DISABLED: 'true', MCP_PUBLIC_URL: 'not a url' }).publicUrl).toBe('not a url');
  });
});
