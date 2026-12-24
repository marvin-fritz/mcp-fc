import type { Db, Document } from 'mongodb';
import { MAX_TIME_MS } from '../../db/client.js';
import { cols } from '../../db/collections.js';

export type Interval = 'day' | 'week' | 'month';

/** Prices of one trading day, or of a week or month named by its first day (YYYY-MM-DD). */
export interface Bar {
  day: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * Daily prices from Yahoo, written by Kraken: split-adjusted, without dividends. Yahoo grants no
 * right to pass them on, so they are for trusted callers only (see AuthContext.trusted).
 */
export interface PriceHistory {
  symbol: string;
  currency: string;
  /** Matched our own trades, so the symbol certainly belongs to the security. */
  checked: boolean;
  firstDay: string;
  lastDay: string;
  bars: Bar[];
}

const isoDay = (n: number): string => {
  const s = String(n);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`;
};

const dayNumber = (d: Date): number => Number(d.toISOString().slice(0, 10).replaceAll('-', ''));

/** History within [from, to], or null when there is none that may be shown. */
export async function loadHistory(db: Db, isin: string, from: Date, to: Date): Promise<PriceHistory | null> {
  const c = cols(db);
  const state = await c.priceHistoryState.findOne({ _id: isin as any }, { maxTimeMS: MAX_TIME_MS });
  if (!state?.usable || !state.lastDay) return null;

  const [first, last] = [dayNumber(from), dayNumber(to)];
  const years = await c.priceHistory
    .find(
      { isin, year: { $gte: from.getUTCFullYear(), $lte: to.getUTCFullYear() } },
      { sort: { year: 1 }, maxTimeMS: MAX_TIME_MS },
    )
    .toArray();
  const bars = years.flatMap((y: Document) =>
    (y.d as number[]).flatMap((d, i) =>
      d < first || d > last
        ? []
        : [{ day: isoDay(d), open: y.o[i], high: y.h[i], low: y.l[i], close: y.c[i], volume: y.v[i] }],
    ),
  );
  return {
    symbol: state.symbol,
    currency: state.currency,
    checked: state.check?.status === 'ok',
    firstDay: isoDay(state.firstDay),
    lastDay: isoDay(state.lastDay),
    bars,
  };
}

/** Converts every day with the last ECB rate on or before it; null when we have no rates for the currency. */
export async function toEur(db: Db, history: PriceHistory): Promise<PriceHistory | null> {
  if (history.currency === 'EUR') return history;
  const series = await cols(db).economicIndicators.findOne(
    { source: 'ecb', seriesId: `EXR.D.${history.currency}.EUR.SP00.A` },
    { projection: { observations: 1 }, maxTimeMS: MAX_TIME_MS },
  );
  // Units of the currency per euro
  const rates = ((series?.observations ?? []) as Array<{ date: string; value: number | null }>)
    .filter((o) => o.value)
    .map((o) => ({ day: o.date, rate: Number(o.value) }))
    .sort((a, b) => (a.day < b.day ? -1 : 1));
  if (rates.length === 0) return null;

  let i = -1;
  const bars: Bar[] = [];
  for (const b of history.bars) {
    while (i + 1 < rates.length && rates[i + 1].day <= b.day) i++;
    if (i < 0) continue; // before the first rate
    const { rate } = rates[i];
    bars.push({ ...b, open: b.open / rate, high: b.high / rate, low: b.low / rate, close: b.close / rate });
  }
  return { ...history, currency: 'EUR', bars };
}

function periodStart(day: string, interval: Interval): string {
  if (interval === 'day') return day;
  if (interval === 'month') return `${day.slice(0, 7)}-01`;
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday
  return d.toISOString().slice(0, 10);
}

/** Merges ascending days into candles. */
export function toCandles(bars: Bar[], interval: Interval): Bar[] {
  const candles: Bar[] = [];
  for (const b of bars) {
    const day = periodStart(b.day, interval);
    const current = candles.at(-1);
    if (current?.day !== day) {
      candles.push({ ...b, day });
      continue;
    }
    current.high = Math.max(current.high, b.high);
    current.low = Math.min(current.low, b.low);
    current.close = b.close;
    current.volume += b.volume;
  }
  return candles;
}
