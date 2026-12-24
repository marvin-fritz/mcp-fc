import { createHash, timingSafeEqual } from 'node:crypto';
import type { ApiKeyDef, Scope } from '../config.js';

export interface AuthContext {
  keyName: string;
  scopes: Set<Scope>;
  /**
   * One of our own API keys or an admin account. Anyone can register an account, so data we may not
   * pass on is limited to these callers.
   */
  trusted?: boolean;
}

const sha256 = (s: string): Buffer => createHash('sha256').update(s).digest();

export function authenticate(header: string | undefined, keys: ApiKeyDef[]): AuthContext | null {
  if (!header?.startsWith('Bearer ')) return null;
  const presented = sha256(header.slice('Bearer '.length).trim());
  for (const k of keys) {
    if (timingSafeEqual(presented, sha256(k.key))) {
      return { keyName: k.name, scopes: k.scopes, trusted: true };
    }
  }
  return null;
}
