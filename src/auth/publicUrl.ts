import type { IncomingMessage } from 'node:http';
import type { Config } from '../config.js';

/**
 * Public address a request came in on. The Host header only selects from the configured addresses and
 * never reaches a response; unknown hosts get the main address. Deliberately not Express' req.hostname:
 * with `trust proxy` that prefers X-Forwarded-Host, which nginx passes on from the client unchecked.
 */
export function publicUrlFor(config: Config, req: IncomingMessage): string {
  const hostname = req.headers.host?.replace(/:\d+$/, '').toLowerCase();
  return config.publicUrlAliases.find((url) => new URL(url).hostname === hostname) ?? config.publicUrl;
}
