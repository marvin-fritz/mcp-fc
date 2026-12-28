import { describe, expect, it } from 'vitest';
import { FILING_HEADERS, filingRow, filingsFilter } from '../../src/features/filings/search.js';

describe('filingsFilter', () => {
  it('lässt ohne Angaben alles zu', () => {
    expect(filingsFilter({}, null)).toEqual({});
  });

  it('verbindet Firma, Ereignis und Zeitraum', () => {
    expect(filingsFilter({ event: 'results', from: '2026-12-01', to: '2026-12-02' }, 'US0378331005')).toEqual({
      isins: 'US0378331005',
      events: 'results',
      filedAt: { $gte: new Date('2026-12-01T00:00:00Z'), $lte: new Date('2026-12-02T23:59:59.999Z') },
    });
  });
});

describe('filingRow', () => {
  const doc = {
    filedAt: new Date('2026-12-28T21:30:12Z'),
    companyName: 'APPLE INC',
    isins: ['US0378331005', 'US0378331006'],
    form: '8-K',
    events: ['results', 'disclosure'],
    title: 'Apple reports first quarter results',
    excerpt: 'CUPERTINO …',
    url: 'https://www.sec.gov/index.htm',
    documentUrl: 'https://www.sec.gov/pr.htm',
  };
  const cells = (d: object) => Object.fromEntries(FILING_HEADERS.map((h, i) => [h, filingRow(d)[i]]));

  it('nennt Uhrzeit, Firma, Ereignis, Überschrift, Anfang und das gelesene Dokument', () => {
    expect(cells(doc)).toEqual({
      filedUtc: '2026-12-28 21:30',
      company: 'APPLE INC',
      isin: 'US0378331005',
      events: 'results, disclosure',
      title: 'Apple reports first quarter results',
      excerpt: 'CUPERTINO …',
      link: 'https://www.sec.gov/pr.htm',
    });
  });

  it('kennzeichnet Berichtigungen und verweist ohne gelesenes Dokument auf die Meldung', () => {
    expect(cells({ ...doc, form: '8-K/A', title: null, excerpt: null, documentUrl: null })).toMatchObject({
      events: 'results, disclosure (amended)',
      title: '',
      excerpt: '',
      link: 'https://www.sec.gov/index.htm',
    });
  });
});
