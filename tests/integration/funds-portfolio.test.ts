import type { Db, Document } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { closeMongo, connectMongo } from '../../src/db/client.js';
import { fundsFeature } from '../../src/features/funds/index.js';

const tool = fundsFeature.tools.find((t) => t.name === 'get_fund_holdings')!;
let db: Db;

const APPLE = { issuer: 'APPLE INC', cusip: '037833100', isin: 'US0378331005' };
const AMEX = { issuer: 'AMERICAN EXPRESS CO', cusip: '025816109', isin: 'US0258161092' };
const NVIDIA = { issuer: 'NVIDIA CORPORATION', cusip: '67066G104', isin: 'US67066G1040' };

const holding = (security: Document, valueM: number, shares: number, over: Document = {}): Document => ({
  ...security,
  classTitle: 'COM',
  valueUsd: valueM * 1e6,
  shares,
  shareType: 'SH',
  putCall: null,
  ...over,
});

/** Stores one fund with one filing and returns the lines the tool prints for it. */
async function portfolio(holdings: Document[], args: Document = {}): Promise<string[]> {
  await db.collection('f13Filings').deleteMany({});
  await db.collection('f13Filings').insertOne({ cik: 77, formType: '13F-HR', supersededBy: null, reportPeriod: '2026-09-30', holdings });
  return (await tool.handler({ fund: '77', ...args }, { db } as any)).split('\n');
}

/** `n` different stocks, the first one the largest. */
const stocks = (n: number, over: Document = {}) =>
  Array.from({ length: n }, (_, i) =>
    holding({ issuer: `STOCK ${i}`, cusip: `10000000${String.fromCharCode(65 + i)}`, isin: null }, 100 - i, 10, over),
  );

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-08T12:00:00Z') });
  db = (await connectMongo(loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' }))).db('mcp-fc-test-portfolio');
  await db.dropDatabase();
  await db.collection('funds').insertOne({ cik: 77, companyName: 'EXAMPLE CAPITAL LP' });
});

afterAll(async () => {
  vi.useRealTimers();
  await db.dropDatabase();
  await closeMongo();
});

describe('portfolio of a fund', () => {
  it('lists a security once, however many managers report it', async () => {
    // as filed: American Express is the largest single row, Apple the largest position
    const out = await portfolio([holding(AMEX, 200, 20), holding(APPLE, 180, 18), holding(APPLE, 120, 12)]);
    expect(out).toEqual([
      '# EXAMPLE CAPITAL LP (CIK 77) 13F 2026-09-30, total $500m, 2 positions',
      'issuer|isin|value(USDm)|shares|pct',
      'APPLE INC|US0378331005|300|30|60%',
      'AMERICAN EXPRESS CO|US0258161092|200|20|40%',
    ]);
  });

  it('lists options and bonds apart, with their own sums, and leaves them out of total and pct', async () => {
    const out = await portfolio([
      holding(APPLE, 300, 30),
      holding(AMEX, 100, 10),
      holding(NVIDIA, 700, 70, { putCall: 'Put' }),
      holding(NVIDIA, 200, 20, { putCall: 'Put' }),
      holding(APPLE, 250, 25, { putCall: 'Put' }),
      holding(APPLE, 50, 5, { putCall: 'Call' }),
      holding({ issuer: 'MICROSTRATEGY INC', cusip: '594972AE1', isin: 'US594972AE13' }, 20, 18000000, { shareType: 'PRN' }),
    ]);
    expect(out).toEqual([
      '# EXAMPLE CAPITAL LP (CIK 77) 13F 2026-09-30, total $400m, 2 positions',
      'issuer|isin|value(USDm)|shares|pct',
      'APPLE INC|US0378331005|300|30|75%',
      'AMERICAN EXPRESS CO|US0258161092|100|10|25%',
      '',
      '# not in total or pct: 2 x Put $1150m notional, 1 x Call $50m notional, 1 x bond $20m (shares = principal)',
      'issuer|isin|value(USDm)|shares',
      'NVIDIA CORPORATION (Put)|US67066G1040|900|90',
      'APPLE INC (Put)|US0378331005|250|25',
      'APPLE INC (Call)|US0378331005|50|5',
      'MICROSTRATEGY INC (bond)|US594972AE13|20|18000000',
    ]);
  });

  it('applies limit to the merged positions', async () => {
    const out = await portfolio([holding(AMEX, 200, 20), holding(APPLE, 180, 18), holding(APPLE, 120, 12)], { limit: 1 });
    expect(out[0]).toContain('total $500m, 2 positions');
    expect(out.filter((l) => !l.startsWith('#'))).toEqual(['issuer|isin|value(USDm)|shares|pct', 'APPLE INC|US0378331005|300|30|60%']);
  });

  it('gives options the rows that the positions leave free', async () => {
    const out = await portfolio([...stocks(2), ...stocks(20, { putCall: 'Call' })], { limit: 20 });
    expect(out.filter((l) => l.includes('(Call)'))).toHaveLength(18);
    expect(out).toContain('# not in total or pct: 20 x Call $1810m notional; largest 18 of 20');
  });

  it('shows the ten largest options even if the positions use up the limit', async () => {
    const out = await portfolio([...stocks(20), ...stocks(20, { putCall: 'Call' })], { limit: 15 });
    expect(out.filter((l) => l.startsWith('STOCK') && !l.includes('(Call)'))).toHaveLength(15);
    expect(out.filter((l) => l.includes('(Call)'))).toHaveLength(10);
    expect((await portfolio([...stocks(20), ...stocks(20, { putCall: 'Call' })], { limit: 3 })).filter((l) => l.includes('(Call)'))).toHaveLength(3);
  });

  it('shows a fund that holds options only', async () => {
    const out = await portfolio([holding(NVIDIA, 700, 70, { putCall: 'Put' })]);
    expect(out[0]).toBe('# EXAMPLE CAPITAL LP (CIK 77) 13F 2026-09-30, total $0m, 0 positions');
    expect(out).toContain('NVIDIA CORPORATION (Put)|US67066G1040|700|70');
  });

  it('does not take a filing with a mistyped period in the future for the latest one', async () => {
    await portfolio([holding(APPLE, 300, 30)]);
    await db.collection('f13Filings').insertOne({ cik: 77, formType: '13F-HR', supersededBy: null, reportPeriod: '2027-09-30', holdings: [holding(AMEX, 1, 1)] });
    expect(await tool.handler({ fund: '77' }, { db } as any)).toContain('13F 2026-09-30, total $300m, 1 positions');
    expect(await tool.handler({ fund: '77', period: '2027-09-30' }, { db } as any)).toContain('13F 2027-09-30, total $1m, 1 positions');
  });

  it('does not claim that a fund never filed when its only filing has such a period', async () => {
    await db.collection('f13Filings').deleteMany({});
    await db.collection('f13Filings').insertOne({ cik: 77, formType: '13F-HR', supersededBy: null, reportPeriod: '2027-09-30', holdings: [holding(AMEX, 1, 1)] });
    await expect(tool.handler({ fund: '77' }, { db } as any)).rejects.toThrow('no 13F filing for CIK 77 up to 2027-01-08');
  });
});
