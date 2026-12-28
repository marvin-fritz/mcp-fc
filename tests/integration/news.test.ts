import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';
import { loadConfig } from '../../src/config.js';
import { closeMongo, getDb } from '../../src/db/client.js';
import { testClient, text } from '../helpers/mcp.js';

let h: Awaited<ReturnType<typeof testClient>>;

beforeAll(async () => {
  h = await testClient();
});

afterAll(async () => {
  await h.close();
  await closeMongo();
});

describe('search_news', () => {
  it('returns latest news without query', async () => {
    const res: any = await h.client.callTool({ name: 'search_news', arguments: { limit: 5 } });
    const lines = text(res).split('\n').filter((l) => !l.startsWith('#'));
    expect(lines[0]).toBe('date|source|title|relevance|companies|link');
    expect(lines.length).toBe(6);
    const d1 = lines[1].split('|')[0];
    const d5 = lines[5].split('|')[0];
    expect(d1 >= d5).toBe(true);
  });

  it('full-text searches titles/descriptions', async () => {
    const res: any = await h.client.callTool({ name: 'search_news', arguments: { query: 'inflation', limit: 5 } });
    const lines = text(res).split('\n').filter((l) => !l.startsWith('#'));
    expect(lines.length).toBeGreaterThan(1);
  });

  it('includeDescription adds the column', async () => {
    const res: any = await h.client.callTool({ name: 'search_news', arguments: { limit: 2, includeDescription: true } });
    const header = text(res).split('\n').find((l) => l.startsWith('date|'))!;
    expect(header).toBe('date|source|title|relevance|companies|link|description');
  });

  it('nennt eine unbekannte Firma beim Namen, statt nichts zu finden', async () => {
    const res: any = await h.client.callTool({ name: 'search_news', arguments: { company: 'gibtesnichtxyz' } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("unknown company 'gibtesnichtxyz'");
  });
});

describe('search_news nach Firma, Thema und Relevanz', () => {
  const CAT = 'MCPFCTESTSUCHE';
  let db: Db;
  let isin: string;
  let name: string;

  beforeAll(async () => {
    db = await getDb(loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' }));
    const stock = await db.collection('stockIndex').findOne({ isin: 'US0378331005' });
    ({ isin, name } = stock as any);
    await db.collection('news').deleteMany({ category: CAT });
    const doc = (n: number, enrichment: object) => ({
      title: `Suchtest ${n}`,
      link: `https://test.mcp-fc.local/suche/${n}`,
      sourceName: 'MCP-FC-Test',
      category: CAT,
      pubDate: new Date(Date.UTC(2026, 0, 1, 12, n)),
      createdAt: new Date(),
      enrichment,
    });
    await db.collection('news').insertMany([
      doc(1, { relevance: 0.8, topicIds: ['retail'], isins: [isin], companies: [{ name: 'Apple', isin, role: 'hauptthema' }] }),
      doc(2, { relevance: 0.2, topicIds: ['retail'], isins: [isin], companies: [{ name: 'Apple', isin, role: 'erwaehnt' }] }),
      doc(3, { relevance: 0.9, topicIds: ['crime'] }),
    ]);
  });

  afterAll(async () => {
    await db.collection('news').deleteMany({ category: CAT });
  });

  const titles = async (args: object): Promise<string[]> => {
    const res: any = await h.client.callTool({ name: 'search_news', arguments: { category: CAT, ...args } });
    return [...text(res).matchAll(/Suchtest \d/g)].map((m) => m[0]);
  };

  it('schränkt mit jeder Angabe weiter ein', async () => {
    expect(await titles({})).toEqual(['Suchtest 3', 'Suchtest 2', 'Suchtest 1']);
    expect(await titles({ company: isin })).toEqual(['Suchtest 2', 'Suchtest 1']);
    expect(await titles({ company: 'AAPL', mainOnly: true })).toEqual(['Suchtest 1']);
    expect(await titles({ topic: 'Retail' })).toEqual(['Suchtest 2', 'Suchtest 1']);
    expect(await titles({ minRelevance: 0.5 })).toEqual(['Suchtest 3', 'Suchtest 1']);
  });

  it('sagt, welche Firma gemeint war, mit Uhrzeit der Meldung', async () => {
    const res: any = await h.client.callTool({ name: 'search_news', arguments: { category: CAT, company: isin, mainOnly: true } });
    expect(text(res).split('\n')[0]).toBe(`# company: ${name} (${isin})`);
    expect(text(res)).toContain('2026-01-01 12:01|MCP-FC-Test|Suchtest 1|0.8|Apple (US0378331005)*|');
  });
});
