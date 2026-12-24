import { describe, expect, it } from 'vitest';
import { mergeHoldings } from '../../src/features/funds/portfolio.js';

const row = (over: object = {}) => ({
  issuer: 'APPLE INC',
  classTitle: 'COM',
  cusip: '037833100',
  isin: 'US0378331005',
  valueUsd: 100,
  shares: 10,
  shareType: 'SH',
  putCall: null,
  ...over,
});

const summary = (holdings: object[]) => mergeHoldings(holdings).map((p) => [p.issuer, p.kind, p.valueUsd, p.shares]);

describe('mergeHoldings', () => {
  it('adds up the rows of one security and sorts by the sum', () => {
    const coke = row({ issuer: 'COCA COLA CO', cusip: '191216100', isin: 'US1912161007', valueUsd: 150, shares: 15 });
    expect(summary([row(), coke, row({ shares: 5 })])).toEqual([
      ['APPLE INC', 'share', 200, 15],
      ['COCA COLA CO', 'share', 150, 15],
    ]);
  });

  it('takes the ISIN from whichever row has one', () => {
    expect(mergeHoldings([row({ isin: null }), row()])[0].isin).toBe('US0378331005');
  });

  it('identifies a security by CUSIP in any case, else by ISIN, else by name and class', () => {
    const tesla = { issuer: 'TESLA INC', isin: null };
    const noCusip = { issuer: 'LINDE PLC', cusip: '', isin: 'IE000S9YS762' };
    const nameOnly = { issuer: 'Private Co', cusip: null, isin: null };
    expect(
      summary([
        row({ ...tesla, cusip: '88160R101', valueUsd: 500 }),
        row({ ...tesla, cusip: '88160r101 ', valueUsd: 500 }),
        row({ ...noCusip, valueUsd: 300 }),
        row({ ...noCusip, issuer: 'LINDE PLC SHS', valueUsd: 300 }),
        row({ ...nameOnly, valueUsd: 100 }),
        row({ ...nameOnly, issuer: 'PRIVATE CO', valueUsd: 100 }),
        row({ ...nameOnly, classTitle: 'PFD', valueUsd: 50 }),
      ]),
    ).toEqual([
      ['TESLA INC', 'share', 1000, 20],
      ['LINDE PLC', 'share', 600, 20],
      ['Private Co', 'share', 200, 20],
      ['Private Co', 'share', 50, 10],
    ]);
  });

  it('does not merge different securities that carry zeros instead of a CUSIP', () => {
    const zeros = { cusip: '000000000', isin: 'US0000000009' };
    expect(summary([row({ ...zeros, issuer: 'ALPHA' }), row({ ...zeros, issuer: 'BETA' })])).toHaveLength(2);
  });

  it('keeps puts, calls and bonds apart from the shares of the same security', () => {
    expect(
      summary([
        row({ valueUsd: 400 }),
        row({ putCall: 'Put', valueUsd: 300 }),
        row({ putCall: 'Put', valueUsd: 10 }),
        row({ putCall: 'Call', valueUsd: 200 }),
        row({ shareType: 'PRN', valueUsd: 100, shares: 90000 }),
      ]),
    ).toEqual([
      ['APPLE INC', 'share', 400, 10],
      ['APPLE INC', 'Put', 310, 20],
      ['APPLE INC', 'Call', 200, 10],
      ['APPLE INC', 'bond', 100, 90000],
    ]);
  });
});
