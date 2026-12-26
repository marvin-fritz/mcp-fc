import type { RequestHandler } from 'express';
import type { Config, Scope } from '../config.js';
import { authenticate, type AuthContext } from './apiKey.js';
import type { McpOAuthProvider } from './oauth/provider.js';
import { publicUrlFor } from './publicUrl.js';

/** Bearer auth for /mcp: API key first, then OAuth JWT. 401s advertise the OAuth resource metadata. */
export function makeUnifiedAuthMiddleware(config: Config, provider: McpOAuthProvider | null): RequestHandler {
  return async (req, res, next) => {
    if (config.authDisabled) {
      res.locals.auth = { keyName: 'dev', scopes: new Set<Scope>(['read', 'write']), trusted: true } satisfies AuthContext;
      next();
      return;
    }
    const header = req.headers.authorization;
    const viaKey = authenticate(header, config.apiKeys);
    if (viaKey) {
      res.locals.auth = viaKey;
      next();
      return;
    }
    if (provider && header?.startsWith('Bearer ')) {
      try {
        const info = await provider.verifyAccessToken(header.slice('Bearer '.length).trim());
        const scopes = new Set(info.scopes as Scope[]);
        res.locals.auth = {
          keyName: String(info.extra?.email ?? info.clientId),
          scopes,
          ...(scopes.has('write') ? { trusted: true } : {}), // only admins get write
        } satisfies AuthContext;
        next();
        return;
      } catch {
        // invalid JWT — fall through to 401
      }
    }
    res.set('WWW-Authenticate', `Bearer resource_metadata="${publicUrlFor(config, req)}/.well-known/oauth-protected-resource"`);
    res.status(401).json({ error: 'unauthorized' });
  };
}
