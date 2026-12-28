import { describe, expect, it } from 'vitest';
import { newsFilter, newsRow, NEWS_HEADERS, topicSlug } from '../../src/features/news/search.js';

const APPLE = 'US0378331005';

describe('newsFilter', () => {
  it('lässt ohne Angaben alles zu', () => {
    expect(newsFilter({}, null)).toEqual({});
  });

  it('sucht eine Firma über ihre ISIN, wahlweise nur als Hauptthema', () => {
    expect(newsFilter({}, APPLE)).toEqual({ 'enrichment.isins': APPLE });
    expect(newsFilter({ mainOnly: true }, APPLE)).toEqual({
      'enrichment.isins': APPLE,
      'enrichment.companies': { $elemMatch: { isin: APPLE, role: 'hauptthema' } },
    });
  });

  it('nimmt „nur Hauptthema“ ohne Firma nicht ernst, statt still alles auszublenden', () => {
    expect(newsFilter({ mainOnly: true }, null)).toEqual({});
  });

  it('findet ein Thema unabhängig von Schreibweise und Leerzeichen', () => {
    for (const topic of ['Artificial Intelligence', 'artificial-intelligence', ' artificial  intelligence ']) {
      expect(newsFilter({ topic }, null)).toEqual({ 'enrichment.topicIds': 'artificial-intelligence' });
    }
  });

  it('filtert nach Relevanz, auch ab 0', () => {
    expect(newsFilter({ minRelevance: 0.4 }, null)).toEqual({ 'enrichment.relevance': { $gte: 0.4 } });
    expect(newsFilter({ minRelevance: 0 }, null)).toEqual({ 'enrichment.relevance': { $gte: 0 } });
  });

  it('verbindet alle Angaben, damit jede weiter einschränkt', () => {
    expect(
      newsFilter({ query: 'iphone', from: '2026-12-01', to: '2026-12-02', source: 'n-tv (', category: 'companies', topic: 'Retail', minRelevance: 0.5 }, APPLE),
    ).toEqual({
      $text: { $search: 'iphone' },
      pubDate: { $gte: new Date('2026-12-01T00:00:00Z'), $lte: new Date('2026-12-02T23:59:59.999Z') },
      sourceName: { $regex: 'n-tv \\(', $options: 'i' },
      category: 'COMPANIES',
      'enrichment.isins': APPLE,
      'enrichment.topicIds': 'retail',
      'enrichment.relevance': { $gte: 0.5 },
    });
  });
});

describe('topicSlug', () => {
  it('bildet dieselben Kennungen wie Aladin', () => {
    expect(topicSlug('Aldi Süd')).toBe('aldi-sud');
    expect(topicSlug('Research & Development')).toBe('research-and-development');
  });
});

describe('newsRow', () => {
  it('nennt Uhrzeit, Relevanz und Firmen, Hauptthema zuerst', () => {
    const row = newsRow(
      {
        pubDate: new Date('2026-12-28T15:54:10Z'),
        sourceName: 'n-tv',
        title: 'Titel',
        link: 'https://example.com/a',
        enrichment: {
          relevance: 0.4,
          companies: [
            { name: 'OpenAI', isin: null, role: 'erwaehnt' },
            { name: 'Meta', isin: 'US30303M1027', role: 'hauptthema' },
          ],
        },
      },
      false,
    );
    expect(Object.fromEntries(NEWS_HEADERS.map((h, i) => [h, row[i]]))).toEqual({
      date: '2026-12-28 15:54',
      source: 'n-tv',
      title: 'Titel',
      relevance: '0.4',
      companies: 'Meta (US30303M1027)*, OpenAI',
      link: 'https://example.com/a',
    });
  });

  it('bleibt bei Nachrichten ohne Auswertung lesbar', () => {
    expect(newsRow({ pubDate: null, sourceName: 'X', title: 'T', link: 'L', description: 'D' }, true)).toEqual(['', 'X', 'T', '', '', 'L', 'D']);
  });
});
