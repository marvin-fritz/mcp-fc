import { z } from 'zod';
import { MAX_TIME_MS } from '../../db/client.js';
import { cols } from '../../db/collections.js';
import { resolveSecurity } from '../../db/identifiers.js';
import { fmtDate, fmtNum } from '../../format/num.js';
import { table } from '../../format/table.js';
import { ToolError, type FeatureModule } from '../types.js';
import { loadHistory, toCandles, toEur, type Bar } from './history.js';

const MAX_CANDLES = 400;
const DAYS_PER_UNIT = { day: 1, week: 7, month: 30 } as const;
// Longer than any run of holidays: the symbol was renamed or delisted, or loading has stopped
const STALE_AFTER_MS = 7 * 86_400_000;

/** Tells the caller that prices are missing at the end of the range, and where to find ours. */
function endsEarly(lastDay: string, to: Date): string {
  const end = Date.parse(lastDay);
  if (Math.min(to.getTime(), Date.now()) - end <= STALE_AFTER_MS + 86_400_000) return '';
  return `, ENDS EARLY — for our own trades since then use from=${new Date(end + 86_400_000).toISOString().slice(0, 10)}`;
}

const candleTable = (candles: Bar[]): string =>
  table(
    ['date', 'open', 'high', 'low', 'close', 'volume'],
    candles.map((c) => [c.day, fmtNum(c.open), fmtNum(c.high), fmtNum(c.low), fmtNum(c.close), fmtNum(c.volume, 0)]),
  );

export const pricesFeature: FeatureModule = {
  name: 'prices',
  tools: [
    {
      name: 'get_price_history',
      title: 'Price history (OHLC)',
      description:
        'OHLC candles, back to 1999 where available. interval: day|week|month (default day). Default range: last 90 days. Max 400 candles — use coarser intervals for long ranges. Prices in EUR; currency=native gives the home listing currency. The first line names the origin: "Yahoo" = daily home-exchange prices, split-adjusted, WITHOUT dividends (long-term returns come out too low), up to the last completed day unless the line says ENDS EARLY; otherwise our own European trades, since 2026-02, not split-adjusted. For the current price use get_security_snapshot. Dates YYYY-MM-DD. Example: {"identifier":"AAPL","from":"2005-01-01","interval":"month"}',
      inputSchema: {
        identifier: z.string().min(1).describe('ISIN, ticker or name'),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        interval: z.enum(['day', 'week', 'month']).optional(),
        source: z.string().optional().describe('only our own trades from one exchange feed, e.g. xetra, lsx'),
        currency: z.enum(['EUR', 'native']).optional().describe('default EUR; native = currency of the home listing'),
      },
      requiredScope: 'read',
      annotations: { readOnlyHint: true },
      handler: async (input, { db, auth }) => {
        const ref = await resolveSecurity(db, input.identifier);
        if (!ref) throw new ToolError(`unknown identifier '${input.identifier}' — use search_securities`);
        const interval = (input.interval ?? 'day') as keyof typeof DAYS_PER_UNIT;
        const to = input.to ? new Date(`${input.to}T23:59:59.999Z`) : new Date();
        const from = input.from ? new Date(`${input.from}T00:00:00Z`) : new Date(to.getTime() - 90 * 86_400_000);
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
          throw new ToolError('invalid from/to range — use YYYY-MM-DD with from < to');
        }
        const estimated = Math.ceil((to.getTime() - from.getTime()) / 86_400_000 / DAYS_PER_UNIT[interval]);
        if (estimated > MAX_CANDLES) {
          throw new ToolError(`~${estimated} candles exceeds ${MAX_CANDLES} — use a coarser interval or shorter range`);
        }
        const history = auth.trusted && !input.source ? await loadHistory(db, ref.isin, from, to) : null;
        if (history && from.toISOString().slice(0, 10) <= history.lastDay) {
          const inEur = input.currency === 'native' ? null : await toEur(db, history);
          const { symbol, currency, checked, firstDay, lastDay, bars } = inEur ?? history;
          if (bars.length === 0) return `# 0 rows — Yahoo ${symbol} covers ${ref.isin} from ${firstDay} to ${lastDay}`;
          const ccy = inEur || input.currency === 'native' ? currency : `${currency} (no EUR rate)`;
          const notes = `split-adjusted, without dividends, ${firstDay} to ${lastDay}${checked ? '' : ', not cross-checked'}${endsEarly(lastDay, to)}`;
          return `# ${ref.isin} ${interval} OHLC, ${ccy} — Yahoo ${symbol}, ${notes}\n${candleTable(toCandles(bars, interval))}`;
        }
        const match: Record<string, unknown> = { isin: ref.isin, tradeTime: { $gte: from, $lte: to } };
        if (input.source) match.source = input.source;
        const candles = await cols(db)
          .stockPrices.aggregate(
            [
              { $match: match },
              { $sort: { tradeTime: 1 } },
              {
                $group: {
                  _id: { $dateTrunc: { date: '$tradeTime', unit: interval, startOfWeek: 'monday' } },
                  open: { $first: '$price' },
                  high: { $max: '$price' },
                  low: { $min: '$price' },
                  close: { $last: '$price' },
                  volume: { $sum: { $ifNull: ['$size', 0] } },
                  ccy: { $first: '$currency' },
                },
              },
              { $sort: { _id: 1 } },
            ],
            { maxTimeMS: MAX_TIME_MS, allowDiskUse: false },
          )
          .toArray();
        if (candles.length === 0) return `# 0 rows — no trades for ${ref.isin} in range`;
        const body = candleTable(candles.map((c) => ({ ...c, day: fmtDate(c._id) }) as unknown as Bar));
        return `# ${ref.isin} ${interval} OHLC, ${candles[0].ccy}\n${body}`;
      },
    },
  ],
};
