import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { closeMongo, connectMongo } from '../../src/db/client.js';
import { financialsFeature } from '../../src/features/financials/index.js';

// Own database: which company's filings are shown must not depend on the ticker. "ALV" is Allianz
// in Frankfurt and Autoliv in New York, and only Autoliv files with the SEC.
const ALLIANZ = 'DE0008404005';
const AUTOLIV = 'US0528001094';
const SAP = 'DE0007164600';

const tool = financialsFeature.tools.find((t) => t.name === 'get_financials')!;
let db: Db;

const run = (identifier: string): Promise<string> => tool.handler({ identifier }, { db } as any);

const filing = (cik: number, ticker: string, revenue: number) => ({
  cik,
  ticker,
  fiscalYear: 2025,
  fiscalPeriod: 'FY',
  periodEnd: '2025-12-31',
  filedAt: '2026-02-20',
  currency: 'USD',
  incomeStatement: { revenue },
});

beforeAll(async () => {
  db = (await connectMongo(loadConfig({ ...process.env, MCP_AUTH_DISABLED: 'true' }))).db('mcp-fc-test-financials');
  await db.dropDatabase();
  await db.collection('stockIndex').insertMany([
    { isin: ALLIANZ, ticker: 'ALV', name: 'ALLIANZ SE-REG', identifiers: { isin: ALLIANZ } },
    { isin: AUTOLIV, ticker: 'ALV', name: 'AUTOLIV INC', identifiers: { isin: AUTOLIV, cik: 1034670 } },
    { isin: SAP, ticker: 'SAP', name: 'SAP SE', identifiers: { isin: SAP } },
  ]);
  await db.collection('secFinancials').insertMany([
    filing(1034670, 'ALV', 10_815e6),
    filing(1000184, 'SAP', 36_800e6),
  ]);
});

afterAll(async () => {
  await db.dropDatabase();
  await closeMongo();
});

describe('get_financials picks the filer by CIK', () => {
  it('reports no filings instead of those of a US company with the same ticker', async () => {
    await expect(run(ALLIANZ)).rejects.toThrow(/^no SEC filings for ALLIANZ SE-REG \(DE0008404005\)/);
  });

  it('shows the filings of the US company under its own ISIN', async () => {
    const out = await run(AUTOLIV);
    expect(out).toContain('# AUTOLIV INC (ALV)');
    expect(out).toContain('\nrevenue|10815');
  });

  it('shows the filings of a home listing whose company does file with the SEC', async () => {
    const out = await run(SAP);
    expect(out).toContain('# SAP SE (SAP)');
    expect(out).toContain('\nrevenue|36800');
  });
});
