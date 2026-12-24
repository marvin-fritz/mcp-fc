import { describe, expect, it } from 'vitest';
import { toCandles, type Bar } from '../../src/features/prices/history.js';

const bar = (day: string, close: number, rest: Partial<Bar> = {}): Bar => ({
  day,
  open: close,
  high: close,
  low: close,
  close,
  volume: 100,
  ...rest,
});

describe('toCandles', () => {
  it('starts weeks on Monday', () => {
    // Friday 2026-12-18, Sunday 2026-12-20, Monday 2026-12-21
    const candles = toCandles([bar('2026-12-18', 10), bar('2026-12-20', 11), bar('2026-12-21', 12)], 'week');
    expect(candles.map((c) => [c.day, c.close])).toEqual([
      ['2026-12-14', 11],
      ['2026-12-21', 12],
    ]);
  });

  it('starts months on the first, also across years', () => {
    const candles = toCandles([bar('2025-12-30', 10), bar('2026-01-02', 11), bar('2026-01-30', 12)], 'month');
    expect(candles.map((c) => [c.day, c.close])).toEqual([
      ['2025-12-01', 10],
      ['2026-01-01', 12],
    ]);
  });

  it('uses first open, last close, extremes and summed volume', () => {
    const candles = toCandles(
      [
        { day: '2026-12-21', open: 10, high: 12, low: 9, close: 11, volume: 5 },
        { day: '2026-12-22', open: 11, high: 15, low: 10, close: 14, volume: 7 },
        { day: '2026-12-23', open: 14, high: 14, low: 8, close: 13, volume: 1 },
      ],
      'week',
    );
    expect(candles).toEqual([{ day: '2026-12-21', open: 10, high: 15, low: 8, close: 13, volume: 13 }]);
  });

  it('leaves days untouched', () => {
    const bars = [bar('2026-12-22', 10), bar('2026-12-23', 11)];
    expect(toCandles(bars, 'day')).toEqual(bars);
  });
});
