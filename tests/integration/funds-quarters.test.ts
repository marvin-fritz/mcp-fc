import type { Db, Document } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { closeMongo, connectMongo } from '../../src/db/client.js';
import { fundsFeature } from '../../src/features/funds/index.js';
import { recentQuarters } from '../../src/features/funds/quarters.js';

// Own database with a few filings per quarter: which quarter the holders view shows depends on
// how many filings each quarter has, and on today's date.
const Q4 = '2026-12-31';
const Q3 = '2026-09-30';
const Q2 = '2026-06-30';
const Q1 = '2026-03-31';
const APPLE = { issuer: 'APPLE INC', cusip: '037833100', isin: 'US0378331005' };
const NEWCO = { issuer: 'NEWCO INC', cusip: '65158N102', isin: 'US65158N1028' };

const tool = fundsFeature.tools.find((t) => t.name === 'get_fund_holdings')!;
let db: Db;

const run = async (args: Document): Promise<string[]> => (await tool.handler(args, { db } as any)).split('\n');

/** `count` filings for one quarter, the first `holders` of them with a position in `stock`. */
function quarter(reportPeriod: string, count: number, holders = 0, stock: Document = APPLE): Document[] {
  return Array.from({ length: count }, (_, i) => ({
    cik: 1000 + i,
    companyName: `Fund ${i}`,
    formType: '13F-HR',
    supersededBy: null,
    reportPeriod,
    holdings: i < holders ? [{ ...stock, valueUsd: 1e6 * (count - i), shares: 10, shareType: 'SH', putCall: null }] : [],
  }));
}

async function seed(...quarters: Document[][]): Promise<void> {
  await db.collection('f13Filings').deleteMany({});
  await db.collection('f13Filings').insertMany(quarters.flat());
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-08T12:00:00Z') });
  db = (await connectMongo(loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' }))).db('mcp-fc-test-funds');
  await db.dropDatabase();
  await db.collection('f13Filings').createIndex({ reportPeriod: 1, cik: 1 });
  await db.collection('stockIndex').insertMany([
    { isin: APPLE.isin, ticker: 'AAPL', name: 'Apple Inc.' },
    { isin: NEWCO.isin, ticker: 'NEWC', name: 'Newco Inc.' },
  ]);
});

afterAll(async () => {
  vi.useRealTimers();
  await db.dropDatabase();
  await closeMongo();
});

describe('holders of a stock without period', () => {
  it('stays on the previous quarter while the newest is still being filed, and says so', async () => {
    await seed(quarter(Q4, 2, 1), quarter(Q3, 20, 3), quarter(Q2, 20, 4), quarter(Q1, 20, 4));
    const [heading, note, columns, ...rows] = await run({ identifier: 'AAPL' });
    expect(heading).toBe('# holders of US0378331005, 13F 2026-09-30, one row per filer, share positions only');
    expect(note).toBe(
      '# showing 2026-09-30 because 2026-12-31 is still being filed (2 of usually ~20 filings so far, 10%); pass period=2026-12-31 to see it anyway',
    );
    expect(columns).toBe('fund|cik|value(USDm)|shares');
    expect(rows).toHaveLength(3);
  });

  it.each([
    [15, Q3],
    [16, Q4],
  ])('with %i of usually 20 filings for the newest quarter it shows %s', async (filings, shown) => {
    await seed(quarter(Q4, filings, 1), quarter(Q3, 18, 1), quarter(Q2, 20, 1), quarter(Q1, 19, 1));
    expect((await run({ identifier: 'AAPL' }))[0]).toContain(`13F ${shown},`);
  });

  it.each([
    [41, '82%'],
    [48, '96%'],
  ])('names the share while the newest quarter is shown with %i of usually 50 filings', async (filings, share) => {
    await seed(quarter(Q4, filings, 2), quarter(Q3, 50, 3));
    const [heading, note, columns] = await run({ identifier: 'AAPL' });
    expect(heading).toContain('13F 2026-12-31,');
    expect(note).toBe(`# 2026-12-31 is only partly filed (${filings} of usually ~50 filings so far, ${share}), so holders are missing`);
    expect(columns).toBe('fund|cik|value(USDm)|shares');
  });

  it('adds no caveat to a complete quarter, although a few filers are always late', async () => {
    await seed(quarter(Q4, 49, 2), quarter(Q3, 50, 3));
    const [heading, columns, ...rows] = await run({ identifier: 'AAPL' });
    expect(heading).toBe('# holders of US0378331005, 13F 2026-12-31, one row per filer, share positions only');
    expect(columns).toBe('fund|cik|value(USDm)|shares');
    expect(rows).toHaveLength(2);
  });

  it('never takes a mistyped period for the newest quarter', async () => {
    const typos = ['2027-12-31', '2027-03-31', '2027-01-07', '2026-12-30', '2026-11-30', '2026-10-31'];
    await seed(...typos.map((p) => quarter(p, 1, 1)), quarter(Q3, 20, 3));
    const [heading, columns] = await run({ identifier: 'AAPL' });
    expect(heading).toContain('13F 2026-09-30,');
    expect(columns).toBe('fund|cik|value(USDm)|shares');
  });

  it('goes back to the last quarter with holders and gives the reason', async () => {
    await seed(quarter(Q4, 2), quarter(Q3, 20), quarter(Q2, 20, 2));
    const [heading, note] = await run({ identifier: 'AAPL' });
    expect(heading).toContain('13F 2026-06-30,');
    expect(note).toBe(
      '# showing 2026-06-30 because 2026-12-31 is still being filed (2 of usually ~20 filings so far, 10%) and 2026-09-30 has no holders; pass period=2026-12-31 to see it anyway',
    );
  });

  it('does not call a stock sold when its holders may just not have filed yet', async () => {
    await seed(quarter(Q4, 17), quarter(Q3, 20, 2));
    const [heading, note] = await run({ identifier: 'AAPL' });
    expect(heading).toContain('13F 2026-09-30,');
    expect(note).toBe('# showing 2026-09-30 because 2026-12-31 has no holders yet (17 of usually ~20 filings so far, 85%)');
  });

  it('shows the unfinished quarter for a newly listed stock that has no earlier holders', async () => {
    await seed(quarter(Q4, 2, 1, NEWCO), quarter(Q3, 20, 3), quarter(Q2, 20, 3));
    const [heading, note, , ...rows] = await run({ identifier: 'NEWC' });
    expect(heading).toContain('13F 2026-12-31,');
    expect(note).toBe(
      '# 2026-12-31 is only partly filed (2 of usually ~20 filings so far, 10%), so holders are missing; the quarters just before have none',
    );
    expect(rows).toHaveLength(1);
  });

  it('reports an error when no quarter has holders', async () => {
    await seed(quarter(Q4, 2, 1), quarter(Q3, 20, 3));
    await expect(run({ identifier: 'NEWC' })).rejects.toThrow('no 13F holdings found for US65158N1028');
  });

  it('counts the filings from the index, without reading any', async () => {
    await seed(quarter(Q4, 17), quarter(Q3, 20));
    await db.command({ profile: 2 });
    await recentQuarters(db.collection('f13Filings'));
    await db.command({ profile: 0 });
    const queries = await db.collection('system.profile').find({ ns: `${db.databaseName}.f13Filings` }).toArray();
    expect(queries.map((q) => q.docsExamined)).toEqual([0, 0, 0]); // the periods, then one count for each
  });
});

describe('holders of a stock with period', () => {
  it('shows the requested quarter and its share of filings while it is incomplete', async () => {
    await seed(quarter(Q4, 2, 1), quarter(Q3, 20, 3));
    const [heading, note, , ...rows] = await run({ identifier: 'AAPL', period: Q4 });
    expect(heading).toContain('13F 2026-12-31,');
    expect(note).toBe('# 2026-12-31 is only partly filed (2 of usually ~20 filings so far, 10%), so holders are missing');
    expect(rows).toHaveLength(1);
  });

  it('adds no caveat to earlier quarters, even with fewer filings than later ones', async () => {
    await seed(quarter(Q4, 20, 1), quarter(Q3, 18, 1), quarter(Q2, 20, 1), quarter(Q1, 20, 1), quarter('2020-12-31', 5, 1));
    for (const period of [Q3, '2020-12-31']) {
      const [heading, columns] = await run({ identifier: 'AAPL', period });
      expect(heading).toContain(`13F ${period},`);
      expect(columns).toBe('fund|cik|value(USDm)|shares');
    }
  });

  it('marks a period that has not even ended yet as incomplete', async () => {
    await seed(quarter('2027-12-31', 1, 1), quarter(Q3, 20, 3));
    const [heading, note] = await run({ identifier: 'AAPL', period: '2027-12-31' });
    expect(heading).toContain('13F 2027-12-31,');
    expect(note).toContain('(1 of usually ~20 filings so far, 5%)');
  });

  it('says how far a quarter is filed when nobody holds the stock yet', async () => {
    await seed(quarter(Q4, 2), quarter(Q3, 20, 3));
    await expect(run({ identifier: 'AAPL', period: Q4 })).rejects.toThrow(
      'no 13F holdings found for US0378331005 at 2026-12-31 (2 of usually ~20 filings so far, 10%)',
    );
  });
});
