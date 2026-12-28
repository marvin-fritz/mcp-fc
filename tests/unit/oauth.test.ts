import bcrypt from 'bcryptjs';
import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { ACCESS_TOKEN_TTL_SECONDS, signAccessToken, verifyAccessToken } from '../../src/auth/oauth/tokens.js';
import { scopesForRole, verifyUserLogin } from '../../src/auth/oauth/users.js';
import { LoginRateLimiter } from '../../src/auth/oauth/rateLimit.js';
import { renderLoginPage } from '../../src/auth/oauth/loginPage.js';

const SECRET = 'unit-test-secret';
const ISSUER = 'http://test.local';

describe('access tokens', () => {
  it('sign/verify roundtrip preserves claims', async () => {
    const token = await signAccessToken(SECRET, ISSUER, { userId: 'u1', email: 'a@b.de', scopes: ['read'], clientId: 'c1' });
    const v = await verifyAccessToken(SECRET, ISSUER, token);
    expect(v).toMatchObject({ userId: 'u1', email: 'a@b.de', scopes: ['read'], clientId: 'c1' });
    expect(v!.expiresAt).toBeGreaterThan(Date.now() / 1000);
    expect(v!.expiresAt).toBeLessThanOrEqual(Date.now() / 1000 + ACCESS_TOKEN_TTL_SECONDS + 5);
  });

  it('rejects wrong secret and wrong issuer', async () => {
    const token = await signAccessToken(SECRET, ISSUER, { userId: 'u1', email: 'a@b.de', scopes: ['read'], clientId: 'c1' });
    expect(await verifyAccessToken('other', ISSUER, token)).toBeNull();
    expect(await verifyAccessToken(SECRET, 'http://evil.local', token)).toBeNull();
    expect(await verifyAccessToken(SECRET, ISSUER, 'garbage')).toBeNull();
  });

  it('accepts any of several issuers, no others', async () => {
    const claims = { userId: 'u1', email: 'a@b.de', scopes: ['read' as const], clientId: 'c1' };
    const issuers = [ISSUER, 'http://old.local'];
    expect(await verifyAccessToken(SECRET, issuers, await signAccessToken(SECRET, ISSUER, claims))).toMatchObject(claims);
    expect(await verifyAccessToken(SECRET, issuers, await signAccessToken(SECRET, 'http://old.local', claims))).toMatchObject(claims);
    expect(await verifyAccessToken(SECRET, issuers, await signAccessToken(SECRET, 'http://evil.local', claims))).toBeNull();
  });
});

describe('scopesForRole', () => {
  it('maps admin to read+write, member to read, everyone else to nothing', () => {
    expect(scopesForRole('admin')).toEqual(['read', 'write']);
    expect(scopesForRole('member')).toEqual(['read']);
    expect(scopesForRole('guest')).toEqual([]);
    expect(scopesForRole(undefined)).toEqual([]);
  });
});

describe('verifyUserLogin', () => {
  const password = 'test-value-1';
  const dbWith = (user: Record<string, unknown>): Db =>
    ({
      collection: () => ({
        findOne: async () => ({ _id: 'u1', email: 'a@b.de', password: bcrypt.hashSync(password, 4), ...user }),
      }),
    }) as unknown as Db;

  it('lets members in and rejects accounts that are not approved', async () => {
    expect(await verifyUserLogin(dbWith({ role: 'member' }), 'a@b.de', password)).toMatchObject({ ok: true, scopes: ['read'] });
    for (const role of ['guest', undefined]) {
      expect(await verifyUserLogin(dbWith({ role }), 'a@b.de', password)).toEqual({ ok: false, reason: 'pending' });
    }
  });

  it('tells nobody about a pending account without the right password', async () => {
    expect(await verifyUserLogin(dbWith({ role: 'guest' }), 'a@b.de', 'wrong')).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('LoginRateLimiter', () => {
  it('blocks after 5 failures within window and unblocks after window', () => {
    const rl = new LoginRateLimiter(5, 1000);
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) {
      expect(rl.isBlocked('k', t0 + i)).toBe(false);
      rl.recordFailure('k', t0 + i);
    }
    expect(rl.isBlocked('k', t0 + 10)).toBe(true);
    expect(rl.isBlocked('k', t0 + 2000)).toBe(false);
  });

  it('reset clears failures', () => {
    const rl = new LoginRateLimiter(1, 1000);
    rl.recordFailure('k', 0);
    expect(rl.isBlocked('k', 1)).toBe(true);
    rl.reset('k');
    expect(rl.isBlocked('k', 2)).toBe(false);
  });
});

describe('renderLoginPage', () => {
  it('contains form fields and escapes html in params', () => {
    const html = renderLoginPage({
      clientName: '<script>x</script>',
      clientId: 'c1',
      redirectUri: 'https://claude.ai/cb',
      codeChallenge: 'ch',
      state: 's"t',
      scopes: ['read'],
      error: 'Fehler & mehr',
      email: 'a@b.de',
    });
    expect(html).toContain('action="/oauth/login"');
    expect(html).toContain('name="password"');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('Fehler &amp; mehr');
    expect(html).toContain('value="a@b.de"');
  });

  it('asks for the odango.eu account', () => {
    const html = renderLoginPage({ clientName: 'Claude', clientId: 'c1', redirectUri: 'https://claude.ai/cb', codeChallenge: 'ch', scopes: [] });
    expect(html).toContain('odango.eu-Konto');
    expect(html).not.toMatch(/finanz-copilot/i);
  });
});
