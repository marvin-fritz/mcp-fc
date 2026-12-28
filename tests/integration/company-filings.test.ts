import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { closeMongo, getDb } from '../../src/db/client.js';
import { testClient, text } from '../helpers/mcp.js';

const SOURCE = 'MCPFCTEST';
const ISIN = 'US0378331005';
let h: Awaited<ReturnType<typeof testClient>>;
let db: Db;

beforeAll(async () => {
  h = await testClient();
  db = await getDb(loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' }));
  await db.collection('companyFilings').deleteMany({ source: SOURCE });
  const doc = (n: number, events: string[], isins = [ISIN]) => ({
    source: SOURCE,
    uid: `${SOURCE}-${n}`,
    form: '8-K',
    companyName: 'APPLE INC',
    isins,
    events,
    title: `Meldungstest ${n}`,
    url: `https://www.sec.gov/${n}`,
    filedAt: new Date(Date.UTC(1999, 0, 1, 12, n)),
  });
  await db.collection('companyFilings').insertMany([doc(1, ['results']), doc(2, ['management']), doc(3, ['results'], ['US0000000000'])]);
});

afterAll(async () => {
  await db.collection('companyFilings').deleteMany({ source: SOURCE });
  await h.close();
  await closeMongo();
});

const call = async (args: object): Promise<any> =>
  h.client.callTool({ name: 'get_company_filings', arguments: { from: '1999-01-01', to: '1999-01-01', ...args } });
const titles = async (args: object): Promise<string[]> => [...text(await call(args)).matchAll(/Meldungstest \d/g)].map((m) => m[0]);

describe('get_company_filings', () => {
  it('filtert nach Firma und Ereignis, neueste zuerst', async () => {
    expect(await titles({})).toEqual(['Meldungstest 3', 'Meldungstest 2', 'Meldungstest 1']);
    expect(await titles({ company: 'AAPL' })).toEqual(['Meldungstest 2', 'Meldungstest 1']);
    expect(await titles({ company: ISIN, event: 'results' })).toEqual(['Meldungstest 1']);
  });

  it('weist unbekannte Firmen und Ereignisse zurück', async () => {
    expect(text(await call({ company: 'gibtesnichtxyz' }))).toContain("unknown company 'gibtesnichtxyz'");
    expect((await call({ event: 'quatsch' })).isError).toBe(true);
  });
});
