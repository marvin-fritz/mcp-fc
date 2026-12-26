import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { closeMongo, getDb } from '../../src/db/client.js';
import { isProtected, LABEL } from '../../src/features/insider/privacy.js';
import { testClient, text } from '../helpers/mcp.js';

let h: Awaited<ReturnType<typeof testClient>>;

beforeAll(async () => {
  h = await testClient();
});

afterAll(async () => {
  await h.close();
  await closeMongo();
});

describe('get_insider_trades', () => {
  it('lists market-wide trades with company column, newest first', async () => {
    const res: any = await h.client.callTool({ name: 'get_insider_trades', arguments: { limit: 5 } });
    const lines = text(res).split('\n').filter((l) => !l.startsWith('#'));
    expect(lines[0]).toBe('date|company|insider|role|type|shares|price|total|ccy');
    expect(lines.length).toBe(6);
    const d1 = lines[1].split('|')[0];
    const d2 = lines[5].split('|')[0];
    expect(d1 >= d2).toBe(true);
  });

  it('filters by company (drops company column) and type', async () => {
    const res: any = await h.client.callTool({
      name: 'get_insider_trades',
      arguments: { identifier: 'AAPL', transactionType: 'SELL', limit: 5 },
    });
    const out = text(res);
    const lines = out.split('\n').filter((l) => !l.startsWith('#'));
    expect(lines[0]).toBe('date|insider|role|type|shares|price|total|ccy');
    for (const row of lines.slice(1)) expect(row.split('|')[3]).toBe('SELL');
  });

  it('never prints the name of a related person', async () => {
    const db = await getDb(loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' }));
    const docs = await db
      .collection('insiderTrades')
      .find({ source: { $in: ['bafin', 'cnmv_es', 'afm_nl', 'oam_ee'] }, supersededBy: null })
      .sort({ transactionDate: -1 })
      .toArray();
    const known = new Set(await db.collection('stockIndex').distinct('isin', { isin: { $in: docs.map((d) => d.isin) } }));
    const isins = [...new Set(docs.filter((d) => isProtected(d) && known.has(d.isin)).map((d) => d.isin as string))].slice(0, 8);
    expect(isins.length).toBeGreaterThan(0);
    for (const isin of isins) {
      const day = docs.find((d) => d.isin === isin && isProtected(d))!.transactionDate.toISOString().slice(0, 10);
      const res: any = await h.client.callTool({
        name: 'get_insider_trades',
        arguments: { identifier: isin, from: day, to: day, limit: 100 },
      });
      const out = text(res);
      const sameDay = docs.filter((d) => d.isin === isin && d.transactionDate.toISOString().startsWith(day));
      const open = new Set(sameDay.filter((d) => !isProtected(d)).map((d) => d.insiderName));
      // booleans only, so a failure never prints a real name
      const leaked = sameDay.some((d) => isProtected(d) && !open.has(d.insiderName) && out.includes(d.insiderName));
      expect(leaked, isin).toBe(false);
      expect(out.includes(`|${LABEL}|`), isin).toBe(true);
    }
  });

  it('caps limit at 100', async () => {
    const res: any = await h.client.callTool({ name: 'get_insider_trades', arguments: { limit: 1000 } });
    const rows = text(res).split('\n').filter((l) => !l.startsWith('#')).length - 1;
    expect(rows).toBeLessThanOrEqual(100);
  });
});
