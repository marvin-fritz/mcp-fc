import bcrypt from 'bcryptjs';
import { ObjectId, type Db, type Document } from 'mongodb';
import type { Scope } from '../../config.js';
import { MAX_TIME_MS } from '../../db/client.js';
import { escapeRegex } from '../../db/identifiers.js';

export type LoginResult =
  | { ok: true; userId: string; email: string; scopes: Scope[] }
  | { ok: false; reason: 'invalid' | 'locked' | 'pending' };

/** Same rule as the webapi: only member and admin are approved; guest, missing or unknown roles get nothing. */
export function scopesForRole(role: unknown): Scope[] {
  if (role === 'admin') return ['read', 'write'];
  return role === 'member' ? ['read'] : [];
}

const isBlocked = (user: Document): boolean => user.isActive === false || user.isLocked === true;

/** Scopes the account has right now; empty if it is deleted, locked, deactivated or not approved. */
export async function currentScopes(db: Db, userId: string): Promise<Scope[]> {
  if (!ObjectId.isValid(userId)) return [];
  const user = await db.collection('users').findOne(
    { _id: new ObjectId(userId) },
    { projection: { role: 1, isActive: 1, isLocked: 1 }, maxTimeMS: MAX_TIME_MS },
  );
  return !user || isBlocked(user) ? [] : scopesForRole(user.role);
}

/** Read-only login check against financecentre.users (bcrypt $2b$ hashes). */
export async function verifyUserLogin(db: Db, email: string, password: string): Promise<LoginResult> {
  const user = await db.collection('users').findOne(
    { email: { $regex: `^${escapeRegex(email.trim())}$`, $options: 'i' } },
    { projection: { password: 1, email: 1, role: 1, isActive: 1, isLocked: 1 }, maxTimeMS: MAX_TIME_MS },
  );
  if (!user || typeof user.password !== 'string') return { ok: false, reason: 'invalid' };
  const match = await bcrypt.compare(password, user.password);
  if (!match) return { ok: false, reason: 'invalid' };
  if (isBlocked(user)) return { ok: false, reason: 'locked' };
  const scopes = scopesForRole(user.role);
  if (scopes.length === 0) return { ok: false, reason: 'pending' };
  return { ok: true, userId: String(user._id), email: String(user.email), scopes };
}
