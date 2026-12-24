import type { Collection } from 'mongodb';
import { MAX_TIME_MS } from '../../db/client.js';
import { fmtPct } from '../../format/num.js';

/** How many quarters the holders view looks at. */
const QUARTERS = 4;

/** Share of the usual filings from which the newest quarter is shown by default. */
const ENOUGH = 0.8;

/** Share from which a quarter counts as complete; a few filers are always late. */
const COMPLETE = 0.97;

/** 13F periods are calendar quarter ends; any other date is a typo on the cover page. */
const QUARTER_END = /-(03-31|06-30|09-30|12-31)$/;

export interface Quarter {
  period: string;
  /** Filings so far, relative to the fullest of the quarters looked at. */
  share: number;
  /** The same for the agent, e.g. `312 of usually ~9800 filings so far, 3.2%`. */
  progress: string;
}

export const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * The newest quarters and how far each is filed, newest first. Periods in the future are typos and
 * left out; `asked` is added if it is newer than all others.
 *
 * Filings are counted per quarter, not per security: with a handful of holders the share would be
 * chance. The count must filter on `reportPeriod` alone, then the index answers it. Every other
 * condition reads the documents, ~9,000 per quarter with all holdings embedded. The index is
 * {reportPeriod, cik} (`report_period_cik_idx`); the service that analyses the 13F data creates it
 * at startup, `ensure-indexes` in this repo does not.
 */
export async function recentQuarters(filings: Collection, asked?: string): Promise<Quarter[]> {
  const opts = { maxTimeMS: MAX_TIME_MS };
  const periods: string[] = (await filings.distinct('reportPeriod', {}, opts))
    .filter((p) => QUARTER_END.test(p) && p <= today())
    .sort()
    .reverse()
    .slice(0, QUARTERS);
  if (asked && asked > periods[0]) periods.unshift(asked);
  const counts = await Promise.all(periods.map((p) => filings.countDocuments({ reportPeriod: p }, opts)));
  const usual = Math.max(...counts);
  return periods.map((period, i) => {
    const share = counts[i] / usual;
    return { period, share, progress: `${counts[i]} of usually ~${usual} filings so far, ${fmtPct(share)}` };
  });
}

const firstUsable = (quarters: Quarter[]): number => quarters.findIndex((q) => q.share >= ENOUGH);

/**
 * Periods in the order to look for holders: the newest one with enough filings, then older ones. A
 * quarter still being filed comes last: a newly listed stock has holders nowhere else.
 */
export function searchOrder(quarters: Quarter[]): string[] {
  const start = firstUsable(quarters);
  return [...quarters.slice(start), ...quarters.slice(0, start)].map((q) => q.period);
}

/**
 * The newest quarter while filings are missing. Older ones are complete, whatever their number: a
 * quarter's deadline is long past when the next one starts to be filed.
 */
export function openQuarter(quarters: Quarter[]): Quarter | undefined {
  return quarters[0]?.share < COMPLETE ? quarters[0] : undefined;
}

/** Line under the heading: what the quarter shown lacks, or why it is not the newest. '' if neither applies. */
export function quarterNote(quarters: Quarter[], shown: string, asked: boolean): string {
  const open = openQuarter(quarters);
  const start = firstUsable(quarters);
  if (shown === open?.period) {
    const none = !asked && start > 0 ? '; the quarters just before have none' : '';
    return `# ${shown} is only partly filed (${open.progress}), so holders are missing${none}`;
  }
  const newer = quarters.filter((q) => q.period > shown);
  if (asked || newer.length === 0) return '';
  const reasons = newer.map((q, i) => {
    if (i < start) return `${q.period} is still being filed (${q.progress})`;
    return q === open ? `${q.period} has no holders yet (${q.progress})` : `${q.period} has no holders`;
  });
  const hint = start > 0 ? `; pass period=${newer[0].period} to see it anyway` : '';
  return `# showing ${shown} because ${reasons.join(' and ')}${hint}`;
}
