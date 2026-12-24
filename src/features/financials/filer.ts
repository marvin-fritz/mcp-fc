import type { SecurityRef } from '../../db/identifiers.js';

/**
 * Home listings outside the US whose company files with the SEC itself (checked against
 * data.sec.gov on 2026-12-24). stockIndex carries no CIK for them: there the CIK also decides which
 * ISIN a Form 4 belongs to, and that is the US listing. webapi keeps the same list
 * (app/services/sec_filer.py).
 */
const HOME_LISTING_CIK: Readonly<Record<string, number>> = {
  CH0029850754: 1574232, // Addex Therapeutics
  CH0256379097: 1745114, // Molecular Partners
  DE0007164600: 1000184, // SAP
  ES0178430E18: 814052, // Telefónica
  FR0012333284: 1956827, // Abivax
  FR0013233012: 1756594, // Inventiva
  NL0000009538: 313216, // Philips
  NL0010273215: 937966, // ASML
  NL0010832176: 1697862, // argenx
};

/**
 * CIK whose SEC filings belong to this security, or null. Never derived from the ticker: outside
 * the US the same letters usually name another company (ALV is Allianz and Autoliv).
 */
export function secFilerCik(ref: SecurityRef): number | null {
  return ref.cik ?? HOME_LISTING_CIK[ref.isin] ?? null;
}
