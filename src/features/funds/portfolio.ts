import type { Document } from 'mongodb';
import { fmtMillions, fmtNum } from '../../format/num.js';
import { table } from '../../format/table.js';

type Kind = 'share' | 'Put' | 'Call' | 'bond';

export interface Position {
  issuer: string;
  isin: string | null;
  kind: Kind;
  valueUsd: number;
  shares: number;
}

/** `shareType` PRN marks bonds: `shares` is then the principal amount. */
function kindOf(holding: Document): Kind {
  if (holding.putCall) return /^p/i.test(holding.putCall) ? 'Put' : 'Call';
  return holding.shareType === 'PRN' ? 'bond' : 'share';
}

const normalize = (v: unknown): string => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

/** CUSIP, else ISIN, else name and class. */
function securityOf(holding: Document): string {
  const cusip = normalize(holding.cusip);
  if (/[^0]/.test(cusip)) return cusip;
  // zeros stand for "no CUSIP", an ISIN derived from them says no more
  if (!cusip && holding.isin) return normalize(holding.isin);
  return `${normalize(holding.issuer)}|${normalize(holding.classTitle)}`;
}

/**
 * One position per security, largest first. A 13F repeats a security for every manager or
 * discretion split. Shares, puts, calls and bonds of the same security stay apart.
 */
export function mergeHoldings(holdings: Document[]): Position[] {
  const positions = new Map<string, Position>();
  for (const h of holdings) {
    const kind = kindOf(h);
    const key = `${kind}|${securityOf(h)}`;
    const p = positions.get(key) ?? { issuer: h.issuer, isin: null, kind, valueUsd: 0, shares: 0 };
    p.isin ||= h.isin || null;
    p.valueUsd += h.valueUsd ?? 0;
    p.shares += h.shares ?? 0;
    positions.set(key, p);
  }
  return [...positions.values()].sort((a, b) => b.valueUsd - a.valueUsd);
}

/** Options and bonds as a block of their own, with the sum of each kind. '' if there are none. */
export function otherPositions(others: Position[], limit: number): string {
  if (others.length === 0) return '';
  const sum = (kind: Kind, label: string): string[] => {
    const rows = others.filter((p) => p.kind === kind);
    if (rows.length === 0) return [];
    return [`${rows.length} x ${kind} $${fmtMillions(rows.reduce((s, p) => s + p.valueUsd, 0))}m ${label}`];
  };
  const sums = [...sum('Put', 'notional'), ...sum('Call', 'notional'), ...sum('bond', '(shares = principal)')];
  const cut = others.length > limit ? `; largest ${limit} of ${others.length}` : '';
  const body = table(
    ['issuer', 'isin', 'value(USDm)', 'shares'],
    others.slice(0, limit).map((p) => [`${p.issuer} (${p.kind})`, p.isin, fmtMillions(p.valueUsd), fmtNum(p.shares, 0)]),
  );
  return `\n\n# not in total or pct: ${sums.join(', ')}${cut}\n${body}`;
}
