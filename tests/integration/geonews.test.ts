import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import { loadConfig } from '../../src/config.js';
import { closeMongo, getDb } from '../../src/db/client.js';
import { testClient, text } from '../helpers/mcp.js';

const CAT = 'MCPFCTEST';
let h: Awaited<ReturnType<typeof testClient>>;
let hReadOnly: Awaited<ReturnType<typeof testClient>>;
let db: Db;
let newsIds: ObjectId[] = [];

beforeAll(async () => {
  const config = loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' });
  db = await getDb(config);
  await db.collection('news').deleteMany({ category: CAT });
  const now = new Date();
  const docs = [1, 2, 3].map((i) => ({
    title: `Test News ${i} | mit Pipe`,
    description: `Beschreibung ${i}`,
    link: `https://test.mcp-fc.local/${i}`,
    image: `https://test.mcp-fc.local/img${i}.jpg`,
    sourceName: 'MCP-FC-Test',
    source: 'https://test.mcp-fc.local/',
    category: CAT,
    pubDate: new Date(now.getTime() - i * 60_000),
    createdAt: now,
  }));
  const res = await db.collection('news').insertMany(docs);
  newsIds = Object.values(res.insertedIds);
  h = await testClient(['read', 'write']);
  hReadOnly = await testClient(['read']);
});

afterAll(async () => {
  await db.collection('news').deleteMany({ category: CAT });
  await h.close();
  await hReadOnly.close();
  await closeMongo();
});

describe('get_news_for_geocoding', () => {
  it('lists unlocated news with newsId column and sanitized cells', async () => {
    const res: any = await h.client.callTool({ name: 'get_news_for_geocoding', arguments: { category: CAT, mode: 'full' } });
    const lines = text(res).split('\n').filter((l) => !l.startsWith('#'));
    expect(lines[0]).toBe('newsId|date|category|source|title|description|geo');
    expect(lines.length).toBe(4);
    expect(lines[1].split('|')[0]).toMatch(/^[a-f0-9]{24}$/);
    expect(text(res)).toContain('Test News 1 ¦ mit Pipe');
  });

  it('bietet partial-enriched News weiter an, voll-enriched nicht', async () => {
    const now = new Date();
    const res = await db.collection('news').insertMany([
      { title: 'Partial News', description: 'x', link: 'https://test.mcp-fc.local/p1',
        sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
        pubDate: now, createdAt: now,
        enrichment: { enrichedBy: 'aladinTagger', enrichedAt: now, relevance: 0.4, topics: ['DAX'], partial: true } },
      { title: 'Full News', description: 'x', link: 'https://test.mcp-fc.local/f1',
        sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
        pubDate: now, createdAt: now,
        enrichment: { enrichedBy: 'test', enrichedAt: now, relevance: 0.4, geo: { locatable: false } } },
    ]);
    const out: any = await h.client.callTool({ name: 'get_news_for_geocoding', arguments: { category: CAT, mode: 'full' } });
    expect(text(out)).toContain('Partial News');
    expect(text(out)).not.toContain('Full News');
    await db.collection('news').deleteMany({ _id: { $in: Object.values(res.insertedIds) } });
  });

  describe('Reihenfolge', () => {
    const titles = (res: any) =>
      text(res)
        .split('\n')
        .filter((l: string) => !l.startsWith('#'))
        .slice(1)
        .map((l: string) => l.split('|')[4]);
    const partial = (title: string, minutesAgo: number, relevance?: number) => {
      const at = new Date(Date.now() - minutesAgo * 60_000);
      return {
        title, description: 'x', link: `https://test.mcp-fc.local/o-${title}`,
        sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: `${CAT}O`,
        pubDate: at, createdAt: at,
        ...(relevance == null
          ? {}
          : { enrichment: { enrichedBy: 'aladinTagger', enrichedAt: at, relevance, topics: ['DAX'], partial: true } }),
      };
    };
    let ids: ObjectId[] = [];

    beforeAll(async () => {
      const res = await db.collection('news').insertMany([
        partial('Routine neu', 1, 0.2),
        partial('Wichtig alt', 600, 0.9),
        partial('Mittel', 30, 0.5),
        partial('Wichtig neu', 5, 0.9),
        partial('Ohne Tagger', 2),
        partial('Uralt wichtig', 3 * 24 * 60, 0.95),
      ]);
      ids = Object.values(res.insertedIds);
    });

    afterAll(async () => {
      await db.collection('news').deleteMany({ _id: { $in: ids } });
    });

    it('bietet die wichtigsten Meldungen zuerst an, bei Gleichstand die neueste', async () => {
      const res: any = await h.client.callTool({ name: 'get_news_for_geocoding', arguments: { category: `${CAT}O`, mode: 'full' } });
      expect(titles(res)).toEqual(['Wichtig neu', 'Wichtig alt', 'Mittel', 'Routine neu', 'Ohne Tagger']);
    });

    it('order newest sortiert nur nach Datum und kennt kein Standardfenster', async () => {
      const res: any = await h.client.callTool({
        name: 'get_news_for_geocoding',
        arguments: { category: `${CAT}O`, order: 'newest', mode: 'full' },
      });
      expect(titles(res)).toEqual(['Routine neu', 'Ohne Tagger', 'Wichtig neu', 'Mittel', 'Wichtig alt', 'Uralt wichtig']);
    });

    it('mit from gilt das übergebene Fenster statt der 48 Stunden', async () => {
      const from = new Date(Date.now() - 4 * 24 * 3600_000).toISOString().slice(0, 10);
      const res: any = await h.client.callTool({
        name: 'get_news_for_geocoding',
        arguments: { category: `${CAT}O`, from, limit: 2, mode: 'full' },
      });
      expect(titles(res)).toEqual(['Uralt wichtig', 'Wichtig neu']);
      expect(text(res)).toContain('more available');
    });
  });
});

describe('submit_news_locations', () => {
  it('rejects for read-only key', async () => {
    const res: any = await hReadOnly.client.callTool({
      name: 'submit_news_locations',
      arguments: { items: [{ newsId: String(newsIds[0]), noLocation: true }] },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/scope 'write'/);
  });

  it('writes locations and noLocation markers with denormalized fields', async () => {
    const res: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        items: [
          { newsId: String(newsIds[0]), lat: 50.1109, lon: 8.6821, country: 'de', place: 'Frankfurt am Main', precision: 'city', confidence: 0.9, relevance: 0.72, summary: 'EZB-Entscheid.' },
          { newsId: String(newsIds[1]), lat: 40.7128, lon: -74.006, country: 'US', place: 'New York', precision: 'city', relevance: 0.95 },
          { newsId: String(newsIds[2]), noLocation: true },
        ],
      },
    });
    expect(text(res)).toContain('ok: 2 located, 1 noLocation (0 updated)');
    const doc: any = await db.collection('news').findOne({ _id: newsIds[0] });
    expect(doc.enrichment.geo.location).toEqual({ type: 'Point', coordinates: [8.6821, 50.1109] });
    expect(doc.enrichment.geo.country).toBe('DE');
    expect(doc.enrichment.geo.locatable).toBe(true);
    expect(doc.enrichment.enrichedBy).toBe('test');
    expect(doc.enrichment.summary).toBe('EZB-Entscheid.');
    expect(doc.enrichment.relevance).toBe(0.72);
    const marker: any = await db.collection('news').findOne({ _id: newsIds[2] });
    expect(marker.enrichment.geo).toEqual({ locatable: false });
    expect(marker.enrichment.relevance).toBeUndefined();
  });

  it('requires relevance for located items and rejects out-of-range values', async () => {
    const missing: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: { items: [{ newsId: String(newsIds[0]), lat: 1, lon: 1, country: 'FR', precision: 'city' }] },
    });
    expect(text(missing)).toContain('ok: 0 located, 0 noLocation (0 updated)');
    expect(text(missing)).toMatch(/ERROR item 0:.*relevance/);

    const outOfRange: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: { items: [{ newsId: String(newsIds[0]), lat: 1, lon: 1, country: 'FR', precision: 'city', relevance: 1.5 }] },
    });
    expect(outOfRange.isError).toBe(true);
  });

  it('fetch afterwards returns 0 rows for the test category', async () => {
    const res: any = await h.client.callTool({ name: 'get_news_for_geocoding', arguments: { category: CAT } });
    expect(text(res)).toContain('# 0 rows');
  });

  it('re-submit updates idempotently', async () => {
    const res: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: { items: [{ newsId: String(newsIds[0]), lat: 48.1351, lon: 11.582, country: 'DE', place: 'München', precision: 'city', relevance: 0.4 }] },
    });
    expect(text(res)).toContain('ok: 1 located, 0 noLocation (1 updated)');
    const doc: any = await db.collection('news').findOne({ _id: newsIds[0] });
    expect(doc.enrichment.geo.place).toBe('München');
    expect(doc.enrichment.relevance).toBe(0.4);
  });

  it('skips invalid items but writes valid ones', async () => {
    const unknownId = new ObjectId().toHexString();
    const res: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        items: [
          { newsId: unknownId, lat: 1, lon: 1, country: 'FR', precision: 'city', relevance: 0.5 },
          { newsId: String(newsIds[1]), lat: 51.5074, lon: -0.1278, country: 'GB', precision: 'city', relevance: 0.6 },
          { newsId: String(newsIds[2]), lat: 2, lon: 2 },
        ],
      },
    });
    const out = text(res);
    expect(out).toContain('ok: 1 located, 0 noLocation (1 updated)');
    expect(out).toContain(`ERROR item 0: newsId ${unknownId} not found`);
    expect(out).toContain('ERROR item 2:');
  });
});

describe('submit_news_locations → enrichment-Block', () => {
  it('schreibt den vollen enrichment-Block inkl. topics an den news-Doc', async () => {
    await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        items: [{
          newsId: String(newsIds[0]),
          lat: 50.11, lon: 8.68, country: 'de', place: 'Frankfurt', precision: 'city',
          confidence: 0.9, relevance: 0.77, summary: 'EZB-Entscheid.',
          headline: 'EZB hebt Leitzins an', topics: ['ECB', 'Interest Rates'],
        }],
      },
    });
    const doc: any = await db.collection('news').findOne({ _id: newsIds[0] });
    expect(doc.enrichment.enrichedBy).toBe('test');
    expect(doc.enrichment.enrichedAt).toBeInstanceOf(Date);
    expect(doc.enrichment.relevance).toBe(0.77);
    expect(doc.enrichment.headline).toBe('EZB hebt Leitzins an');
    expect(doc.enrichment.topics).toEqual(['ECB', 'Interest Rates']);
    expect(doc.enrichment.geo).toEqual({
      locatable: true,
      location: { type: 'Point', coordinates: [8.68, 50.11] },
      country: 'DE',
      place: 'Frankfurt',
      precision: 'city',
      confidence: 0.9,
    });
    // Kein Top-Level-Duplikat mehr: enrichment ist der einzige Schreibweg.
    expect(doc.relevance).toBeUndefined();
  });

  it('noLocation-Items dürfen topics und relevance mitliefern', async () => {
    await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        items: [{
          newsId: String(newsIds[1]),
          noLocation: true,
          relevance: 0.55,
          topics: ['US Economy', 'US Job Market', 'DAX'],
          headline: 'US-Jobdaten verunsichern Anleger',
        }],
      },
    });
    const doc: any = await db.collection('news').findOne({ _id: newsIds[1] });
    expect(doc.enrichment.geo).toEqual({ locatable: false });
    expect(doc.enrichment.relevance).toBe(0.55);
    expect(doc.enrichment.topics).toEqual(['US Economy', 'US Job Market', 'DAX']);
    expect(doc.enrichment.headline).toBe('US-Jobdaten verunsichern Anleger');
  });

  it('akzeptiert bis zu 8 topics und lehnt 9 ab', async () => {
    const ok: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        items: [{
          newsId: String(newsIds[0]), noLocation: true,
          topics: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'],
        }],
      },
    });
    expect(text(ok)).toContain('ok: 0 located, 1 noLocation');
    const doc: any = await db.collection('news').findOne({ _id: newsIds[0] });
    expect(doc.enrichment.topics).toHaveLength(8);

    const tooMany: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        items: [{
          newsId: String(newsIds[0]), noLocation: true,
          topics: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9'],
        }],
      },
    });
    expect(tooMany.isError).toBe(true);
  });

  it('agentName setzt enrichedBy, Fallback bleibt der Auth-Key', async () => {
    const now = new Date();
    const { insertedId } = await db.collection('news').insertOne({
      title: 'Agent News', description: 'x', link: 'https://test.mcp-fc.local/agent',
      sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
      pubDate: now, createdAt: now,
    });
    await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        agentName: 'fcNewsAgent',
        items: [{ newsId: String(insertedId), noLocation: true, relevance: 0.3 }],
      },
    });
    const doc: any = await db.collection('news').findOne({ _id: insertedId });
    expect(doc.enrichment.enrichedBy).toBe('fcNewsAgent');
    // Fallback ohne agentName: Auth-Key (hier 'test') — durch früheren Test belegt,
    // siehe "schreibt den vollen enrichment-Block" (enrichedBy 'test').
  });

  it('übernimmt die isins des Fast-Lane-Taggers, wenn der Agent einen partial-Block vervollständigt', async () => {
    const now = new Date();
    const { insertedId } = await db.collection('news').insertOne({
      title: 'Siemens hebt Prognose an', description: 'x', link: 'https://test.mcp-fc.local/isins',
      sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
      pubDate: now, createdAt: now,
      enrichment: {
        enrichedBy: 'aladinTagger', enrichedAt: now, relevance: 0.5,
        topics: ['Siemens'], partial: true, isins: ['DE0007236101'],
      },
    });
    await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        agentName: 'fcNewsAgent',
        items: [{
          newsId: String(insertedId), lat: 48.14, lon: 11.58, country: 'DE', place: 'München',
          precision: 'city', relevance: 0.6, topics: ['Siemens', 'DAX'],
        }],
      },
    });
    const doc: any = await db.collection('news').findOne({ _id: insertedId });
    // Nur isins überleben — der Rest des partial-Blocks wird ersetzt.
    expect(doc.enrichment.isins).toEqual(['DE0007236101']);
    expect(doc.enrichment.partial).toBeUndefined();
    expect(doc.enrichment.topics).toEqual(['Siemens', 'DAX']);
    expect(doc.enrichment.enrichedBy).toBe('fcNewsAgent');
  });
});

describe('submit_news_locations → fremde volle Blöcke bekommen nur den Ort', () => {
  const haikuBlock = (now: Date) => ({
    enrichedBy: 'aladin-news-enricher', agentName: 'aladin-news-enricher', enrichedAt: now,
    relevance: 0.6, headline: 'Siemens hebt Prognose an', summaryPoints: ['a.', 'b.', 'c.'],
    companies: [{ name: 'Siemens', isin: 'DE0007236101', ticker: 'SIE', role: 'hauptthema' }],
    event: { title: 'Quartalszahlen von Siemens', date: '2026-12-10', kind: 'earnings' },
    topics: ['Siemens'], topicIds: ['siemens'], isins: ['DE0007236101'],
    model: 'claude-haiku-5-5', geo: { locatable: false },
  });

  it('setzt bei einem vollen Enricher-Block nur den Ort, alles andere bleibt', async () => {
    const now = new Date();
    const res = await db.collection('news').insertMany([
      { title: 'Haiku News', description: 'x', link: 'https://test.mcp-fc.local/haiku',
        sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
        pubDate: now, createdAt: now, enrichment: haikuBlock(now) },
      { title: 'Offene News', description: 'x', link: 'https://test.mcp-fc.local/open',
        sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
        pubDate: now, createdAt: now },
    ]);
    const [haikuId, openId] = Object.values(res.insertedIds);
    const out: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        agentName: 'fcNewsAgent',
        items: [
          { newsId: String(haikuId), lat: 48.14, lon: 11.58, country: 'de', place: 'München', precision: 'city',
            relevance: 0.9, headline: 'Überschrieben', topics: ['Siemens', 'DAX'] },
          { newsId: String(openId), noLocation: true, relevance: 0.2 },
        ],
      },
    });
    expect(text(out)).toContain('ok: 1 located, 1 noLocation (0 updated, 1 geo only)');
    const kept: any = await db.collection('news').findOne({ _id: haikuId });
    const { geo, geoBy, geoAt, geoEnricher, ...rest } = kept.enrichment;
    expect(rest).toEqual({ ...haikuBlock(kept.enrichment.enrichedAt), geo: undefined } as any);
    expect(geo).toEqual({
      locatable: true, location: { type: 'Point', coordinates: [11.58, 48.14] },
      country: 'DE', place: 'München', precision: 'city',
    });
    expect(geoBy).toBe('fcNewsAgent');
    expect(geoAt).toBeInstanceOf(Date);
    expect(geoEnricher).toEqual({ locatable: false });
    expect(kept.enrichment.headline).toBe('Siemens hebt Prognose an');
    expect(kept.enrichment.relevance).toBe(0.6);
    const written: any = await db.collection('news').findOne({ _id: openId });
    expect(written.enrichment.enrichedBy).toBe('fcNewsAgent');
  });

  it('der gleiche Absender darf seinen Block erneut schreiben', async () => {
    const now = new Date();
    const { insertedId } = await db.collection('news').insertOne({
      title: 'Eigene News', description: 'x', link: 'https://test.mcp-fc.local/own',
      sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
      pubDate: now, createdAt: now,
      enrichment: { enrichedBy: 'fcNewsAgent', enrichedAt: now, relevance: 0.3, geo: { locatable: false } },
    });
    const out: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: { agentName: 'fcNewsAgent', items: [{ newsId: String(insertedId), noLocation: true, relevance: 0.5 }] },
    });
    expect(text(out)).toContain('ok: 0 located, 1 noLocation (1 updated)');
    const doc: any = await db.collection('news').findOne({ _id: insertedId });
    expect(doc.enrichment.relevance).toBe(0.5);
  });

  it('Nur-Ort: noLocation ohne relevance, zweiter Ort behält den ersten des Enrichers', async () => {
    const now = new Date();
    const block = { ...haikuBlock(now), geo: { locatable: true, location: { type: 'Point', coordinates: [13.4, 52.5] }, country: 'DE', precision: 'country' } };
    const { insertedId } = await db.collection('news').insertOne({
      title: 'Geo News', description: 'x', link: 'https://test.mcp-fc.local/geo2',
      sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
      pubDate: now, createdAt: now, enrichment: block,
    });
    const first: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: { agentName: 'fcNewsAgent', items: [{ newsId: String(insertedId), noLocation: true }] },
    });
    expect(text(first)).toContain('ok: 0 located, 1 noLocation (0 updated, 1 geo only)');
    const second: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: {
        agentName: 'fcNewsAgent',
        items: [{ newsId: String(insertedId), lat: 50.11, lon: 8.68, country: 'DE', precision: 'city' }],
      },
    });
    expect(text(second)).toContain('ok: 1 located, 0 noLocation (0 updated, 1 geo only)');
    const doc: any = await db.collection('news').findOne({ _id: insertedId });
    expect(doc.enrichment.geo.location.coordinates).toEqual([8.68, 50.11]);
    expect(doc.enrichment.geoEnricher).toEqual(block.geo);
    expect(doc.enrichment.enrichedBy).toBe('aladin-news-enricher');
  });

  it('Nur-Ort: verorteter Eintrag braucht weiter lat, lon, country und precision', async () => {
    const now = new Date();
    const { insertedId } = await db.collection('news').insertOne({
      title: 'Geo Fehler', description: 'x', link: 'https://test.mcp-fc.local/geo3',
      sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
      pubDate: now, createdAt: now, enrichment: haikuBlock(now),
    });
    const out: any = await h.client.callTool({
      name: 'submit_news_locations',
      arguments: { agentName: 'fcNewsAgent', items: [{ newsId: String(insertedId), lat: 50.11, lon: 8.68 }] },
    });
    expect(text(out)).toMatch(/ERROR item 0: lat, lon, country and precision are required/);
    const doc: any = await db.collection('news').findOne({ _id: insertedId });
    expect(doc.enrichment.geoBy).toBeUndefined();
  });

  it('get_news_for_geocoding (geo) bietet nur ungeprüfte Enricher-Blöcke an, mit Ort des Enrichers', async () => {
    const cat = `${CAT}G`;
    const now = new Date();
    const base = { description: 'x', sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: cat, createdAt: now };
    const res = await db.collection('news').insertMany([
      { ...base, title: 'Enricher wichtig', link: 'https://test.mcp-fc.local/g1', pubDate: new Date(now.getTime() - 60_000),
        enrichment: { ...haikuBlock(now), relevance: 0.8,
          geo: { locatable: true, location: { type: 'Point', coordinates: [8.68, 50.11] }, country: 'DE', place: 'Frankfurt', precision: 'city' } } },
      { ...base, title: 'Enricher Routine', link: 'https://test.mcp-fc.local/g2', pubDate: now,
        enrichment: { ...haikuBlock(now), relevance: 0.2 } },
      { ...base, title: 'Schon geprüft', link: 'https://test.mcp-fc.local/g3', pubDate: now,
        enrichment: { ...haikuBlock(now), relevance: 0.9, geoBy: 'fcNewsAgent' } },
      { ...base, title: 'Nur Tagger', link: 'https://test.mcp-fc.local/g4', pubDate: now,
        enrichment: { enrichedBy: 'aladinTagger', enrichedAt: now, relevance: 0.9, topics: ['DAX'], partial: true } },
      { ...base, title: 'Ohne Block', link: 'https://test.mcp-fc.local/g5', pubDate: now },
      { ...base, title: 'Alt', link: 'https://test.mcp-fc.local/g6', pubDate: new Date(now.getTime() - 3 * 24 * 3600_000),
        enrichment: { ...haikuBlock(now), relevance: 0.95 } },
    ]);
    try {
      const out: any = await h.client.callTool({ name: 'get_news_for_geocoding', arguments: { category: cat } });
      const rows = text(out).split('\n').filter((l: string) => !l.startsWith('#')).slice(1).map((l: string) => l.split('|'));
      expect(rows.map((r: string[]) => r[4])).toEqual(['Enricher wichtig', 'Enricher Routine']);
      expect(rows[0][6]).toBe('DE Frankfurt (city)');
      expect(rows[1][6]).toBe('none');
    } finally {
      await db.collection('news').deleteMany({ _id: { $in: Object.values(res.insertedIds) } });
    }
  });

  it('schreibt nicht, wenn zwischen Lesen und Schreiben ein fremder Block entsteht', async () => {
    // Der Schutz steckt auch im Update-Filter: simuliert, indem der Block nach dem
    // Lesen ersetzt wird, ist hier nicht möglich — geprüft wird der Filter direkt.
    const { enrichmentWriteFilter } = await import('../../src/features/geonews/enrichment.js');
    const now = new Date();
    const { insertedId } = await db.collection('news').insertOne({
      title: 'Race News', description: 'x', link: 'https://test.mcp-fc.local/race',
      sourceName: 'MCP-FC-Test', source: 'https://test.mcp-fc.local/', category: CAT,
      pubDate: now, createdAt: now, enrichment: haikuBlock(now),
    });
    const r = await db.collection('news').updateOne(
      { _id: insertedId, ...enrichmentWriteFilter('fcNewsAgent') },
      { $set: { enrichment: { enrichedBy: 'fcNewsAgent' } } },
    );
    expect(r.matchedCount).toBe(0);
    const r2 = await db.collection('news').updateOne(
      { _id: insertedId, ...enrichmentWriteFilter('aladin-news-enricher') },
      { $set: { 'enrichment.relevance': 0.61 } },
    );
    expect(r2.matchedCount).toBe(1);
  });
});

