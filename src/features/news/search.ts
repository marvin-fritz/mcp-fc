import type { Document } from 'mongodb';
import { escapeRegex } from '../../db/identifiers.js';
import { fmtDateTime, fmtNum } from '../../format/num.js';

export interface NewsSearchInput {
  query?: string;
  from?: string;
  to?: string;
  source?: string;
  category?: string;
  mainOnly?: boolean;
  topic?: string;
  minRelevance?: number;
}

/** Rolle, die der Aladin-Enricher der Firma gibt, um die es in der Meldung geht. */
const MAIN_ROLE = 'hauptthema';

/** Themenkennung wie `slugify` in aladin/topics/normalize.py — sonst träfe der Filter nichts. */
export function topicSlug(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/&/g, ' and ')
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Mongo-Filter; alle Angaben gelten zugleich. `isin` ist die schon aufgelöste Firma. */
export function newsFilter(input: NewsSearchInput, isin: string | null): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (input.query) filter.$text = { $search: input.query };
  if (input.from || input.to) {
    filter.pubDate = {
      ...(input.from ? { $gte: new Date(`${input.from}T00:00:00Z`) } : {}),
      ...(input.to ? { $lte: new Date(`${input.to}T23:59:59.999Z`) } : {}),
    };
  }
  if (input.source) filter.sourceName = { $regex: escapeRegex(input.source), $options: 'i' };
  if (input.category) filter.category = input.category.toUpperCase();
  if (isin) {
    // Der einfache Vergleich steht dabei, weil nur er den Index (enrichment.isins, pubDate) nutzt.
    filter['enrichment.isins'] = isin;
    if (input.mainOnly) filter['enrichment.companies'] = { $elemMatch: { isin, role: MAIN_ROLE } };
  }
  if (input.topic) filter['enrichment.topicIds'] = topicSlug(input.topic);
  if (input.minRelevance != null) filter['enrichment.relevance'] = { $gte: input.minRelevance };
  return filter;
}

export const NEWS_HEADERS = ['date', 'source', 'title', 'relevance', 'companies', 'link'];

/** „Meta (US30303M1027)*, OpenAI“ — Hauptthema zuerst und mit Stern. */
function companiesCell(companies: unknown): string {
  if (!Array.isArray(companies)) return '';
  const main = (c: Document): boolean => c.role === MAIN_ROLE;
  return [...companies.filter(main), ...companies.filter((c) => !main(c))]
    .map((c) => `${c.name}${c.isin ? ` (${c.isin})` : ''}${main(c) ? '*' : ''}`)
    .join(', ');
}

export function newsRow(d: Document, includeDescription: boolean): string[] {
  const row = [
    fmtDateTime(d.pubDate),
    d.sourceName ?? '',
    d.title ?? '',
    fmtNum(d.enrichment?.relevance, 2),
    companiesCell(d.enrichment?.companies),
    d.link ?? '',
  ];
  if (includeDescription) row.push(d.description ?? '');
  return row;
}
