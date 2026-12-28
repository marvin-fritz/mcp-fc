import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import express from 'express';
import type { Db } from 'mongodb';
import pino from 'pino';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { loadConfig, type Config } from './config.js';
import type { AuthContext } from './auth/apiKey.js';
import { publicUrlFor } from './auth/publicUrl.js';
import { makeUnifiedAuthMiddleware } from './auth/unified.js';
import { McpOAuthProvider } from './auth/oauth/provider.js';
import { AuthStore } from './auth/oauth/store.js';
import { currentScopes } from './auth/oauth/users.js';
import { makeLoginRouter } from './auth/oauth/loginRoute.js';
import { connectMongo, getDb } from './db/client.js';
import { createMcpServer, type Deps } from './mcp.js';
import { createTelemetry, startHeartbeat, telemetryLoggerOptions, TELEMETRY_SERVICE, type HttpStats } from './telemetry/index.js';

export function buildApp(config: Config, deps: Deps, authDb?: Db, http?: HttpStats): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  if (http) app.use(http.middleware());
  app.use(express.json({ limit: '1mb' }));

  let provider: McpOAuthProvider | null = null;
  const { jwtSecret } = config;
  if (jwtSecret && authDb) {
    const store = new AuthStore(authDb);
    const acceptedIssuers = [config.publicUrl, ...config.publicUrlAliases];
    const providerFor = (issuer: string) =>
      new McpOAuthProvider({
        store, jwtSecret, issuer, acceptedIssuers,
        currentScopes: (userId) => currentScopes(deps.db, userId),
      });
    provider = providerFor(config.publicUrl); // verifies the tokens of all addresses
    // One router per address: clients demand metadata of the address they connect to. The SDK's rate
    // limits therefore count per IP and address; the login limiter below counts across all of them.
    const routers = new Map(
      acceptedIssuers.map((url) => [
        url,
        mcpAuthRouter({
          provider: providerFor(url),
          issuerUrl: new URL(url),
          scopesSupported: ['read', 'write'],
          resourceName: 'financecentre MCP',
        }),
      ]),
    );
    app.use((req, res, next) => routers.get(publicUrlFor(config, req))!(req, res, next));
    app.use(makeLoginRouter({ store, usersDb: deps.db, log: deps.log }));
  }

  app.get('/healthz', async (_req, res) => {
    try {
      await deps.db.command({ ping: 1 });
      res.json({ ok: true, db: 'up' });
    } catch {
      res.status(503).json({ ok: false, db: 'down' });
    }
  });

  app.post('/mcp', makeUnifiedAuthMiddleware(config, provider), async (req, res) => {
    // Stateless: fresh server + transport per request, no session ids.
    const server = createMcpServer(deps, res.locals.auth as AuthContext);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      deps.log.error({ err: e }, 'mcp request failed');
      if (!res.headersSent) res.status(500).json({ error: 'internal error' });
    }
  });

  app.all('/mcp', (_req, res) => {
    res.status(405).json({ error: 'stateless server — POST only' });
  });

  return app;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const telemetry = config.telemetry ? createTelemetry() : null;
  const log = pino(telemetryLoggerOptions({ service: TELEMETRY_SERVICE, level: config.logLevel, counter: telemetry?.logCounter }));
  const client = await connectMongo(config, telemetry?.activity);
  const db = await getDb(config);
  let authDb: Db | undefined;
  if (config.jwtSecret) {
    authDb = client.db(config.mongoAuthDb);
    await new AuthStore(authDb).ensureIndexes();
    log.info({ issuer: config.publicUrl, aliases: config.publicUrlAliases }, 'oauth enabled');
  }
  const app = buildApp(config, { db, log, jobs: telemetry?.jobs }, authDb, telemetry?.http);
  app.listen(config.port, config.host, () => log.info(`mcp-fc listening on ${config.host}:${config.port}`));
  if (telemetry) {
    startHeartbeat(telemetry, { mongoUri: config.mongoUri, database: config.mongoDb, onWarn: (message) => log.warn(message) });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
