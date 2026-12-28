import type { Document } from 'mongodb';
import { fmtDateTime } from '../../format/num.js';

/** Ereignisse, wie Kraken sie aus den Abschnitten des 8-K ableitet (companyfilings/feed.py). */
export const FILING_EVENTS = [
  'results',
  'agreement',
  'agreement_ended',
  'acquisition_or_sale',
  'control_change',
  'management',
  'restructuring',
  'impairment',
  'bankruptcy',
  'restatement',
  'cyber_incident',
  'delisting_notice',
  'new_debt',
  'debt_default',
  'share_issue',
  'auditor_change',
  'shareholder_vote',
  'disclosure',
  'other',
] as const;

export interface FilingsInput {
  event?: (typeof FILING_EVENTS)[number];
  from?: string;
  to?: string;
}

export function filingsFilter(input: FilingsInput, isin: string | null): Record<string, unknown> {
  return {
    ...(isin ? { isins: isin } : {}),
    ...(input.event ? { events: input.event } : {}),
    ...(input.from || input.to
      ? {
          filedAt: {
            ...(input.from ? { $gte: new Date(`${input.from}T00:00:00Z`) } : {}),
            ...(input.to ? { $lte: new Date(`${input.to}T23:59:59.999Z`) } : {}),
          },
        }
      : {}),
  };
}

export const FILING_HEADERS = ['filedUtc', 'company', 'isin', 'events', 'title', 'excerpt', 'link'];

export function filingRow(d: Document): string[] {
  const amended = String(d.form ?? '').endsWith('/A') ? ' (amended)' : '';
  return [
    fmtDateTime(d.filedAt),
    d.companyName ?? '',
    d.isins?.[0] ?? '',
    `${(d.events ?? []).join(', ')}${amended}`,
    d.title ?? '',
    d.excerpt ?? '',
    d.documentUrl ?? d.url ?? '',
  ];
}
