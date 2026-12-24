import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthContext } from '../../src/auth/apiKey.js';
import { loadConfig } from '../../src/config.js';
import { closeMongo, connectMongo } from '../../src/db/client.js';
import { pricesFeature } from '../../src/features/prices/index.js';

// Own database: the tests need a price history and must not depend on how fresh the local copy is.
const APPLE = 'US0378331005';
const AIRBNB = 'US0090661010';
const WRONG = 'DE000A0EKK20';
const TEVA = 'US8816242098';
const FRAPORT = 'DE0005773303';
const REJECTED = 'SE0007100581';
const ENDED = 'US34385P1084';

const tool = pricesFeature.tools.find((t) => t.name === 'get_price_history')!;
const OWNER: AuthContext = { keyName: 'key', scopes: new Set(['read']), trusted: true };
const ACCOUNT: AuthContext = { keyName: 'a@b.de', scopes: new Set(['read']) };
let db: Db;

const run = (input: Record<string, unknown>, auth = OWNER): Promise<string> => tool.handler(input, { db, auth } as any);
const rows = (out: string): string[] => out.split('\n').slice(2);

const year = (isin: string, y: number, closes: Record<number, number>) => {
  const d = Object.keys(closes).map(Number);
  const c = Object.values(closes);
  return { _id: `${isin}:${y}` as any, isin, year: y, d, o: c, h: c.map((x) => x + 1), l: c.map((x) => x - 1), c, v: c.map(() => 100) };
};
const state = (isin: string, symbol: string, currency: string, firstDay: number, rest = {}) => ({
  _id: isin as any,
  source: 'yahoo',
  symbol,
  currency,
  status: 'ok',
  usable: true,
  check: { days: 60, ratio: 1, status: 'ok' },
  firstDay,
  lastDay: 20261223,
  ...rest,
});
const trade = (isin: string, time: Date, price: number, source = 'xetra') => ({
  isin,
  tradeTime: time,
  price,
  size: 10,
  currency: 'EUR',
  source,
});
const at = (iso: string) => new Date(`${iso}T10:00:00Z`);

beforeAll(async () => {
  db = (await connectMongo(loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' }))).db('mcp-fc-test-prices');
  await db.dropDatabase();
  await db.collection('stockIndex').insertMany([
    { isin: APPLE, ticker: 'AAPL', name: 'APPLE INC' },
    { isin: AIRBNB, ticker: 'ABNB', name: 'AIRBNB INC' },
    { isin: WRONG, ticker: 'WRG', name: 'WRONG SYMBOL AG' },
    { isin: TEVA, ticker: 'TEVA', name: 'TEVA' },
    { isin: FRAPORT, ticker: 'FRA', name: 'FRAPORT AG' },
    { isin: REJECTED, ticker: 'REJ', name: 'REJECTED AB' },
    { isin: ENDED, ticker: 'LAB', name: 'RENAMED INC' },
  ]);
  await db.collection('priceHistory').insertMany([
    year(APPLE, 1999, { 19990104: 125, 19990201: 250 }),
    year(APPLE, 2026, { 20261218: 125, 20261221: 160, 20261222: 320, 20261223: 480 }),
    year(AIRBNB, 2020, { 20201210: 125 }),
    year(WRONG, 2026, { 20261221: 999 }),
    year(TEVA, 2026, { 20261221: 50 }),
    year(ENDED, 2026, { 20261118: 125 }),
  ]);
  await db.collection('priceHistoryState').insertMany([
    state(APPLE, 'AAPL', 'USD', 19990104),
    state(AIRBNB, 'ABNB', 'USD', 20201210, { status: 'not_found' }),
    state(WRONG, 'WRG.HM', 'EUR', 20260102, { status: 'mismatch', usable: false }),
    state(TEVA, 'TEVA.TA', 'ILS', 20260102, { status: 'unchecked', check: { days: 0, ratio: null, status: 'unchecked' } }),
    state(ENDED, 'LAB', 'USD', 20260102, { status: 'not_found', lastDay: 20261118 }),
    // First load failed: only these three fields exist
    { _id: REJECTED as any, triedSymbol: 'REJ.ST', error: 'http_400' },
  ]);
  await db.collection('economicIndicators').insertOne({
    seriesId: 'EXR.D.USD.EUR.SP00.A',
    source: 'ecb',
    observations: [
      { date: '1999-01-04', value: 1.25 },
      { date: '2026-12-22', value: null },
      { date: '2026-12-21', value: 1.6 }, // the ECB does not promise an order
      { date: '2026-12-18', value: 1.25 },
    ],
  });
  await db.collection('stockPrices').insertMany([
    trade(APPLE, at('2026-12-21'), 77, 'lsx'),
    trade(WRONG, at('2026-12-21'), 33),
    trade(REJECTED, at('2026-12-21'), 44),
    trade(ENDED, at('2026-12-21'), 7),
    // Friday, Sunday, Monday
    trade(FRAPORT, at('2026-12-18'), 60),
    trade(FRAPORT, at('2026-12-20'), 61),
    trade(FRAPORT, at('2026-12-21'), 62),
    trade(FRAPORT, new Date(Date.now() - 2 * 86_400_000), 65, 'recent'),
  ]);
});

afterAll(async () => {
  await db.dropDatabase();
  await closeMongo();
});

describe('get_price_history from the Yahoo history', () => {
  it('serves decades of monthly prices in euros', async () => {
    const out = await run({ identifier: APPLE, from: '1999-01-01', to: '2026-12-24', interval: 'month' });
    expect(out.split('\n').slice(0, 2)).toEqual([
      `# ${APPLE} month OHLC, EUR — Yahoo AAPL, split-adjusted, without dividends, 1999-01-04 to 2026-12-23`,
      'date|open|high|low|close|volume',
    ]);
    expect(rows(out).map((r) => r.split('|')[0])).toEqual(['1999-01-01', '1999-02-01', '2026-12-01']);
  });

  it('converts each day with its own rate, or the last one before it', async () => {
    const out = await run({ identifier: APPLE, from: '2026-12-18', to: '2026-12-23' });
    // 125 USD at 1.25, then 160, 320 and 480 USD at 1.6
    expect(rows(out).map((r) => [r.split('|')[0], r.split('|')[4]])).toEqual([
      ['2026-12-18', '100'],
      ['2026-12-21', '100'],
      ['2026-12-22', '200'],
      ['2026-12-23', '300'],
    ]);
  });

  it('returns the home currency on request', async () => {
    const out = await run({ identifier: APPLE, from: '2026-12-23', to: '2026-12-23', currency: 'native' });
    expect(out).toContain('day OHLC, USD — Yahoo AAPL');
    expect(rows(out)).toEqual(['2026-12-23|480|481|479|480|100']);
  });

  it('starts at the first trading day of a young stock', async () => {
    const out = await run({ identifier: AIRBNB, from: '2010-01-01', to: '2026-12-24', interval: 'month' });
    expect(out).toContain('2020-12-10 to 2026-12-23');
    expect(rows(out)).toHaveLength(1);
    expect(rows(out)[0]).toMatch(/^2020-12-01\|100\|/);
  });

  it('says when the history ends long before the requested range, and how to go on', async () => {
    const out = await run({ identifier: ENDED, from: '2026-10-01', to: '2026-12-24' });
    expect(out.split('\n')[0]).toContain('to 2026-11-18, ENDS EARLY — for our own trades since then use from=2026-11-19');
    expect(rows(await run({ identifier: ENDED, from: '2026-11-19', to: '2026-12-24' }))).toEqual(['2026-12-21|7|7|7|7|10']);
  });

  it('does not call a history short for a few days without trading or a range in the past', async () => {
    for (const to of ['2026-11-10', '2026-11-25']) {
      expect(await run({ identifier: ENDED, from: '2026-10-01', to })).not.toContain('ENDS EARLY');
    }
  });

  it('keeps calling a delisted stock cross-checked when it was', async () => {
    expect(await run({ identifier: AIRBNB, from: '2020-12-01', to: '2020-12-31' })).not.toContain('not cross-checked');
  });

  it('says which days exist when none falls into the range', async () => {
    const out = await run({ identifier: AIRBNB, from: '2015-01-01', to: '2015-06-01', interval: 'week' });
    expect(out).toBe(`# 0 rows — Yahoo ABNB covers ${AIRBNB} from 2020-12-10 to 2026-12-23`);
  });

  it('says so when no exchange rate exists and when nothing was cross-checked', async () => {
    const out = await run({ identifier: TEVA, from: '2026-12-01', to: '2026-12-24' });
    expect(out.split('\n')[0]).toBe(
      `# ${TEVA} day OHLC, ILS (no EUR rate) — Yahoo TEVA.TA, split-adjusted, without dividends, 2026-01-02 to 2026-12-23, not cross-checked`,
    );
    expect(rows(out)).toEqual(['2026-12-21|50|51|49|50|100']);
  });
});

describe('get_price_history from our own trades', () => {
  const day = { from: '2026-12-21', to: '2026-12-21' };

  it('is used when the history belongs to another company', async () => {
    const out = await run({ identifier: WRONG, ...day });
    expect(out).toBe(`# ${WRONG} day OHLC, EUR\ndate|open|high|low|close|volume\n2026-12-21|33|33|33|33|10`);
  });

  it('is used when the first load failed', async () => {
    expect(rows(await run({ identifier: REJECTED, ...day }))).toEqual(['2026-12-21|44|44|44|44|10']);
  });

  it('is used when a source is requested', async () => {
    const out = await run({ identifier: APPLE, ...day, source: 'lsx' });
    expect(out).not.toContain('Yahoo');
    expect(rows(out)).toEqual(['2026-12-21|77|77|77|77|10']);
  });

  it('is all that ordinary accounts get', async () => {
    const out = await run({ identifier: APPLE, ...day }, ACCOUNT);
    expect(out).not.toContain('Yahoo');
    expect(rows(out)).toEqual(['2026-12-21|77|77|77|77|10']);
  });

  it('is used for days after the end of the history', async () => {
    await db.collection('stockPrices').insertOne(trade(APPLE, at('2026-12-24'), 88));
    expect(rows(await run({ identifier: APPLE, from: '2026-12-24', to: '2026-12-24' }))).toEqual(['2026-12-24|88|88|88|88|10']);
  });

  it('starts weeks on Monday like the history', async () => {
    const out = await run({ identifier: FRAPORT, from: '2026-12-14', to: '2026-12-21', interval: 'week', source: 'xetra' });
    expect(rows(out).map((r) => r.split('|')[0])).toEqual(['2026-12-14', '2026-12-21']);
  });

  it('covers the last 90 days by default', async () => {
    expect(rows(await run({ identifier: 'Fraport', source: 'recent' }))).toHaveLength(1);
  });

  it('says so when there are none', async () => {
    expect(await run({ identifier: FRAPORT, from: '2020-01-01', to: '2020-02-01' })).toBe(`# 0 rows — no trades for ${FRAPORT} in range`);
  });
});

it('rejects ranges that would exceed 400 candles', async () => {
  await expect(run({ identifier: APPLE, from: '2000-01-01', to: '2026-01-01' })).rejects.toThrow(/coarser interval or shorter range/);
});
