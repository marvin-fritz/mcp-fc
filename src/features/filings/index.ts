import { z } from 'zod';
import { MAX_TIME_MS } from '../../db/client.js';
import { cols } from '../../db/collections.js';
import { resolveSecurity } from '../../db/identifiers.js';
import { table } from '../../format/table.js';
import { ToolError, type FeatureModule } from '../types.js';
import { FILING_EVENTS, FILING_HEADERS, filingRow, filingsFilter } from './search.js';

export const filingsFeature: FeatureModule = {
  name: 'filings',
  tools: [
    {
      name: 'get_company_filings',
      title: 'Company filings (SEC 8-K)',
      description:
        'What US-listed companies themselves reported: SEC form 8-K, newest first, usually minutes after filing. ' +
        'title and excerpt come from the attached press release (excerpt = first paragraph, written by the company, not independent news); title is empty if there was none. ' +
        'Omit company for the latest filings of all companies we know. company = ISIN, ticker or name. ' +
        'event: results (quarterly figures), agreement, acquisition_or_sale (completed), management, delisting_notice, restatement etc.; other = anything the company considers important. ' +
        'Only US filers, collected since the end of December 2026: no European ad-hoc releases. Source: SEC EDGAR. Example: {"event":"results","from":"2027-01-20"}',
      inputSchema: {
        company: z.string().optional().describe('ISIN, ticker or name'),
        event: z.enum(FILING_EVENTS).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        limit: z.number().int().min(1).max(50).optional().describe('default 20'),
        offset: z.number().int().min(0).optional(),
      },
      requiredScope: 'read',
      annotations: { readOnlyHint: true },
      handler: async (input, { db }) => {
        const lim = Math.min(input.limit ?? 20, 50);
        const offset = input.offset ?? 0;
        const ref = input.company ? await resolveSecurity(db, input.company) : null;
        if (input.company && !ref) throw new ToolError(`unknown company '${input.company}' — use search_securities`);
        const docs = await cols(db)
          .companyFilings.find(filingsFilter(input, ref?.isin ?? null), {
            projection: { filedAt: 1, companyName: 1, isins: 1, form: 1, events: 1, title: 1, excerpt: 1, url: 1, documentUrl: 1 },
            sort: { filedAt: -1 },
            skip: offset,
            limit: lim + 1,
            maxTimeMS: MAX_TIME_MS,
          })
          .toArray();
        const rows = table(FILING_HEADERS, docs.slice(0, lim).map(filingRow), { offset, hasMore: docs.length > lim });
        return ref ? `# company: ${ref.name} (${ref.isin})\n${rows}` : rows;
      },
    },
  ],
};
