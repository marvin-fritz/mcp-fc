import { describe, expect, it } from 'vitest';
import { authenticate, type AuthContext } from '../../src/auth/apiKey.js';
import type { McpOAuthProvider } from '../../src/auth/oauth/provider.js';
import { makeUnifiedAuthMiddleware } from '../../src/auth/unified.js';
import type { ApiKeyDef, Config, Scope } from '../../src/config.js';

const keys: ApiKeyDef[] = [
  { name: 'agent1', key: 'sk_abc123', scopes: new Set(['read']) },
  { name: 'agent2', key: 'sk_def456', scopes: new Set(['read', 'write']) },
];

describe('authenticate', () => {
  it('accepts a valid bearer key and returns its context', () => {
    const ctx = authenticate('Bearer sk_def456', keys);
    expect(ctx?.keyName).toBe('agent2');
    expect(ctx?.scopes.has('write')).toBe(true);
  });

  it('rejects missing header, wrong scheme, unknown key', () => {
    expect(authenticate(undefined, keys)).toBeNull();
    expect(authenticate('Basic sk_abc123', keys)).toBeNull();
    expect(authenticate('Bearer nope', keys)).toBeNull();
    expect(authenticate('Bearer sk_abc12', keys)).toBeNull();
  });
});

/** What a request with this bearer token is allowed to do; accounts sign in with the given scopes. */
async function contextFor(bearer: string, accountScopes: Scope[], authDisabled = false): Promise<AuthContext> {
  const provider = {
    verifyAccessToken: async () => ({ clientId: 'c1', scopes: accountScopes, extra: { email: 'a@b.de' } }),
  } as unknown as McpOAuthProvider;
  const config = { publicUrl: 'http://test.local', apiKeys: keys, authDisabled } as unknown as Config;
  const res: any = { locals: {} };
  await makeUnifiedAuthMiddleware(config, provider)({ headers: { authorization: `Bearer ${bearer}` } } as any, res, () => {});
  return res.locals.auth;
}

// Data we may only use ourselves (Yahoo history) is limited to trusted callers.
describe('trusted callers', () => {
  it('are our own API keys, also read-only ones', async () => {
    expect((await contextFor('sk_abc123', [])).trusted).toBe(true);
  });

  it('are admin accounts', async () => {
    expect((await contextFor('jwt', ['read', 'write'])).trusted).toBe(true);
  });

  it('are not other accounts: anyone can register one', async () => {
    const auth = await contextFor('jwt', ['read']);
    expect(auth.keyName).toBe('a@b.de');
    expect(auth.trusted).toBeUndefined();
  });

  it('are all callers of a development server without sign-in', async () => {
    expect((await contextFor('', [], true)).trusted).toBe(true);
  });
});
