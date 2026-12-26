import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Db, MongoClient } from 'mongodb';
import bcrypt from 'bcryptjs';
import { decodeJwt } from 'jose';
import pino from 'pino';
import { auth, discoverOAuthServerInfo, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { signAccessToken } from '../../src/auth/oauth/tokens.js';
import { loadConfig } from '../../src/config.js';
import { closeMongo, connectMongo, getDb } from '../../src/db/client.js';
import { buildApp } from '../../src/server.js';

// One server behind two public addresses, called the way nginx does it: from loopback, Host without port.
const MAIN = 'https://mcp.new.test';
const ALIAS = 'https://mcp.old.test';
const SECRET = 'alias-test-secret';
const EMAIL = 'alias.oauth@mcp-fc.local';
const PASSWORD = 's3cret-test-pw';
const REDIRECT = 'https://client.test/callback';
const AUTH_DB = 'mcp-fc-test-aliases';

let mongo: MongoClient;
let usersDb: Db;
/** Main address plus alias: the state after the move. */
let both: Server;
/** Only the old address: the state before the move. */
let oldOnly: Server;
/** Only the new address, no aliases configured. */
let mainOnly: Server;

async function start(publicUrl: string, aliases?: string): Promise<Server> {
  const config = loadConfig({
    ...process.env,
    MCP_AUTH_DISABLED: 'false',
    MCP_API_KEYS: 'e2e:testkey123=read',
    MCP_JWT_SECRET: SECRET,
    MCP_PUBLIC_URL: publicUrl,
    MCP_PUBLIC_URL_ALIASES: aliases,
  });
  const server = buildApp(config, { db: usersDb, log: pino({ level: 'silent' }) }, mongo.db(AUTH_DB)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

/** fetch() for public URLs: connects to the local server and sends the URL's host name as Host. */
const via =
  (server: Server) =>
  (url: string | URL, init: RequestInit = {}): Promise<Response> =>
    new Promise((resolve, reject) => {
      const { hostname, pathname, search } = new URL(url);
      const headers = { host: hostname, 'x-forwarded-proto': 'https', ...Object.fromEntries(new Headers(init.headers)) };
      const req = request(
        { host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: pathname + search, method: init.method ?? 'GET', headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers as Record<string, string> })));
        },
      );
      req.on('error', reject);
      req.end(init.body === undefined ? undefined : String(init.body));
    });

const json = async (server: Server, url: string, headers: Record<string, string> = {}): Promise<any> =>
  (await via(server)(url, { headers })).json();

const form = (fields: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});

const listTools = (server: Server, address: string, token: string, headers: Record<string, string> = {}): Promise<Response> =>
  via(server)(`${address}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });

const issuerOf = (tokens: OAuthTokens): string | undefined => decodeJwt(tokens.access_token).iss;

/** The SDK's own OAuth client, as claude.ai and Claude Code behave: discovery, resource check, registration, code, refresh. */
class TestClient implements OAuthClientProvider {
  info?: OAuthClientInformationMixed;
  current?: OAuthTokens;
  authorizationUrl?: URL;
  private verifier = '';
  redirectUrl = REDIRECT;
  clientMetadata = {
    redirect_uris: [REDIRECT],
    client_name: 'Alias Test',
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
  clientInformation = () => this.info;
  saveClientInformation = (info: OAuthClientInformationMixed) => void (this.info = info);
  tokens = () => this.current;
  saveTokens = (tokens: OAuthTokens) => void (this.current = tokens);
  redirectToAuthorization = (url: URL) => void (this.authorizationUrl = url);
  saveCodeVerifier = (verifier: string) => void (this.verifier = verifier);
  codeVerifier = () => this.verifier;

  constructor(
    private server: Server,
    readonly address: string,
  ) {}

  /** Signs in from scratch. Every request goes to the URL the server advertised. */
  async signIn(): Promise<OAuthTokens> {
    const options = { serverUrl: `${this.address}/mcp`, fetchFn: via(this.server) };
    expect(await auth(this, options)).toBe('REDIRECT');
    const page = await (await via(this.server)(this.authorizationUrl!)).text();
    const hidden = Object.fromEntries([...page.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const login = await via(this.server)(new URL('/oauth/login', this.authorizationUrl), form({ ...hidden, email: EMAIL, password: PASSWORD }));
    expect(login.status).toBe(302);
    const authorizationCode = new URL(login.headers.get('location')!).searchParams.get('code')!;
    expect(await auth(this, { ...options, authorizationCode })).toBe('AUTHORIZED');
    return this.current!;
  }

  async refresh(): Promise<OAuthTokens> {
    expect(await auth(this, { serverUrl: `${this.address}/mcp`, fetchFn: via(this.server) })).toBe('AUTHORIZED');
    return this.current!;
  }
}

beforeAll(async () => {
  const config = loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' });
  mongo = await connectMongo(config);
  usersDb = await getDb(config);
  await usersDb.collection('users').deleteMany({ email: EMAIL });
  await mongo.db(AUTH_DB).dropDatabase();
  await usersDb.collection('users').insertOne({
    email: EMAIL, name: 'Alias Test', password: await bcrypt.hash(PASSWORD, 4),
    isActive: true, isLocked: false, role: 'member', createdAt: new Date(), updatedAt: new Date(),
  });
  both = await start(MAIN, `${ALIAS}/`);
  oldOnly = await start(ALIAS);
  mainOnly = await start(MAIN);
});

afterAll(async () => {
  for (const s of [both, oldOnly, mainOnly]) s?.close();
  await usersDb?.collection('users').deleteMany({ email: EMAIL });
  await mongo?.db(AUTH_DB).dropDatabase();
  await closeMongo();
});

describe.each([
  ['main address', MAIN, ALIAS],
  ['alias', ALIAS, MAIN],
])('%s', (_name, address, other) => {
  it('describes itself in the OAuth metadata', async () => {
    const as = await json(both, `${address}/.well-known/oauth-authorization-server`);
    expect(as).toMatchObject({
      issuer: `${address}/`,
      authorization_endpoint: `${address}/authorize`,
      token_endpoint: `${address}/token`,
      registration_endpoint: `${address}/register`,
      revocation_endpoint: `${address}/revoke`,
    });
    const resource = await json(both, `${address}/.well-known/oauth-protected-resource`);
    expect(resource).toMatchObject({ resource: `${address}/`, authorization_servers: [`${address}/`] });
    expect(JSON.stringify([as, resource])).not.toContain(other);
  });

  it('points to its own metadata in the 401 on /mcp', async () => {
    const res = await listTools(both, address, 'nope');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${address}/.well-known/oauth-protected-resource"`);
  });

  it('is found by clients that start with the path variants of the metadata', async () => {
    const info = await discoverOAuthServerInfo(`${address}/mcp`, { fetchFn: via(both) });
    expect(info.resourceMetadata?.resource).toBe(`${address}/`);
    expect(info.authorizationServerUrl).toBe(`${address}/`);
    expect(info.authorizationServerMetadata?.token_endpoint).toBe(`${address}/token`);
  });

  it('signs in, refreshes and issues tokens that hold at both addresses', async () => {
    const client = new TestClient(both, address);
    const first = await client.signIn();
    expect(issuerOf(first)).toBe(address);
    const second = await client.refresh();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(issuerOf(second)).toBe(address);
    for (const token of [first.access_token, second.access_token]) {
      expect((await listTools(both, address, token)).status).toBe(200);
      expect((await listTools(both, other, token)).status).toBe(200);
    }
  });

  it('refreshes a sign-in from the other address and issues its own tokens', async () => {
    const client = new TestClient(both, other);
    const { refresh_token } = await client.signIn();
    const res = await via(both)(`${address}/token`, form({ grant_type: 'refresh_token', refresh_token: refresh_token!, client_id: client.info!.client_id }));
    expect(res.status).toBe(200);
    const tokens = (await res.json()) as OAuthTokens;
    expect(issuerOf(tokens)).toBe(address);
    expect((await listTools(both, other, tokens.access_token)).status).toBe(200);
  });
});

it('keeps connections from before the move: old access token holds, refresh at the old address needs no new sign-in', async () => {
  const before = new TestClient(oldOnly, ALIAS);
  const tokens = await before.signIn();
  expect((await listTools(both, ALIAS, tokens.access_token)).status).toBe(200);

  const after = new TestClient(both, ALIAS);
  after.info = before.info;
  after.current = tokens;
  const refreshed = await after.refresh();
  expect(after.authorizationUrl).toBeUndefined();
  expect(issuerOf(refreshed)).toBe(ALIAS);
  expect((await listTools(both, ALIAS, refreshed.access_token)).status).toBe(200);
});

it('rejects tokens of a foreign issuer at both addresses', async () => {
  const token = await signAccessToken(SECRET, 'https://evil.test', { userId: 'u', email: EMAIL, scopes: ['read'], clientId: 'c' });
  for (const address of [MAIN, ALIAS]) expect((await listTools(both, address, token)).status).toBe(401);
});

describe('host of the request', () => {
  const advertised = async (headers: Record<string, string>) => ({
    issuer: (await json(both, `${MAIN}/.well-known/oauth-authorization-server`, headers)).issuer,
    resource: (await json(both, `${MAIN}/.well-known/oauth-protected-resource`, headers)).resource,
    challenge: (await listTools(both, MAIN, 'nope', headers)).headers.get('www-authenticate'),
  });
  const of = (address: string) => ({
    issuer: `${address}/`,
    resource: `${address}/`,
    challenge: `Bearer resource_metadata="${address}/.well-known/oauth-protected-resource"`,
  });

  it.each(['evil.test', 'mcp.old.test.evil.test', '127.0.0.1:8814', 'mcp.old.test"', '__proto__'])('unknown host %s gets the main address', async (host) => {
    expect(await advertised({ host })).toEqual(of(MAIN));
  });

  it('ignores port and case', async () => {
    expect(await advertised({ host: 'MCP.old.test:443' })).toEqual(of(ALIAS));
  });

  // nginx passes this header on from the client and Express would prefer it over Host (trust proxy).
  it('ignores X-Forwarded-Host', async () => {
    expect(await advertised({ 'x-forwarded-host': 'mcp.old.test' })).toEqual(of(MAIN));
    expect(await advertised({ host: 'mcp.old.test', 'x-forwarded-host': 'mcp.new.test' })).toEqual(of(ALIAS));
    expect(await advertised({ host: 'mcp.old.test', 'x-forwarded-host': 'evil.test' })).toEqual(of(ALIAS));
  });
});

describe('rate limits', () => {
  it('unknown hosts share the counter of the main address', async () => {
    const remaining = async (host: string) =>
      Number((await via(both)(`${MAIN}/token`, { method: 'POST', headers: { host } })).headers.get('ratelimit-remaining'));
    const start = await remaining('mcp.new.test');
    expect(await remaining('a.evil.test')).toBe(start - 1);
    expect(await remaining('b.evil.test')).toBe(start - 2);
  });

  it('failed logins count across both addresses', async () => {
    const client = new TestClient(both, MAIN);
    await auth(client, { serverUrl: `${MAIN}/mcp`, fetchFn: via(both) });
    const attempt = (address: string) =>
      via(both)(`${address}/oauth/login`, form({ client_id: client.info!.client_id, redirect_uri: REDIRECT, code_challenge: 'x', email: 'nobody.alias@mcp-fc.local', password: 'wrong' }));
    for (let i = 0; i < 5; i++) expect((await attempt(i % 2 ? ALIAS : MAIN)).status).toBe(200);
    expect((await attempt(MAIN)).status).toBe(429);
    expect((await attempt(ALIAS)).status).toBe(429);
  });
});

describe('without aliases', () => {
  it('answers every host with the main address, as before', async () => {
    for (const address of [MAIN, ALIAS]) {
      expect((await json(mainOnly, `${address}/.well-known/oauth-authorization-server`)).issuer).toBe(`${MAIN}/`);
      expect((await json(mainOnly, `${address}/.well-known/oauth-protected-resource`)).resource).toBe(`${MAIN}/`);
      expect((await listTools(mainOnly, address, 'nope')).headers.get('www-authenticate')).toBe(
        `Bearer resource_metadata="${MAIN}/.well-known/oauth-protected-resource"`,
      );
    }
  });

  it('accepts only its own issuer', async () => {
    const claims = { userId: 'u', email: EMAIL, scopes: ['read' as const], clientId: 'c' };
    expect((await listTools(mainOnly, MAIN, await signAccessToken(SECRET, MAIN, claims))).status).toBe(200);
    expect((await listTools(mainOnly, MAIN, await signAccessToken(SECRET, ALIAS, claims))).status).toBe(401);
  });
});
