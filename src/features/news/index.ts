import { z } from 'zod';
import { MAX_TIME_MS } from '../../db/client.js';
import { cols } from '../../db/collections.js';
import { resolveSecurity } from '../../db/identifiers.js';
import { table } from '../../format/table.js';
import { ToolError, type FeatureModule } from '../types.js';
import { NEWS_HEADERS, newsFilter, newsRow } from './search.js';

export const newsFeature: FeatureModule = {
  name: 'news',
  tools: [
    {
      name: 'search_news',
      title: 'Search news',
      description:
        'Financial news, newest first; date = publication time in UTC. query = full-text search over title+description (omit for latest). ' +
        'Filters (all combine): company (ISIN, ticker or name; the matched company is named in the first line), mainOnly (company is the main subject, not just mentioned), ' +
        'topic (English name, e.g. "Artificial Intelligence"), minRelevance (0-1; 0.4 drops roughly two thirds of all news, 0.6 leaves the important ones), ' +
        'from/to (YYYY-MM-DD), source (name substring, e.g. Handelsblatt), category (e.g. COMPANIES). ' +
        'Companies and topics are tagged automatically since December 2026 and only for listed companies we know: if company returns little, also try query with the name. ' +
        'companies column: * marks the main subject. Example: {"company":"US0378331005","minRelevance":0.4,"from":"2026-12-20"}',
      inputSchema: {
        query: z.string().optional(),
        company: z.string().optional().describe('ISIN, ticker or name'),
        mainOnly: z.boolean().optional().describe('only news mainly about company'),
        topic: z.string().optional().describe('English topic name'),
        minRelevance: z.number().min(0).max(1).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        source: z.string().optional(),
        category: z.string().optional(),
        includeDescription: z.boolean().optional().describe('adds description column (more tokens)'),
        limit: z.number().int().min(1).max(50).optional().describe('default 25'),
        offset: z.number().int().min(0).optional(),
      },
      requiredScope: 'read',
      annotations: { readOnlyHint: true },
      handler: async (input, { db }) => {
        const lim = Math.min(input.limit ?? 25, 50);
        const offset = input.offset ?? 0;
        const ref = input.company ? await resolveSecurity(db, input.company) : null;
        if (input.company && !ref) {
          throw new ToolError(`unknown company '${input.company}' — use search_securities, or query for a full-text search`);
        }
        const withDescription = input.includeDescription === true;
        const docs = await cols(db)
          .news.find(newsFilter(input, ref?.isin ?? null), {
            projection: {
              pubDate: 1,
              sourceName: 1,
              title: 1,
              link: 1,
              'enrichment.relevance': 1,
              'enrichment.companies': 1,
              ...(withDescription ? { description: 1 } : {}),
            },
            sort: { pubDate: -1 },
            skip: offset,
            limit: lim + 1,
            maxTimeMS: MAX_TIME_MS,
          })
          .toArray();
        const rows = table(
          withDescription ? [...NEWS_HEADERS, 'description'] : NEWS_HEADERS,
          docs.slice(0, lim).map((d) => newsRow(d, withDescription)),
          { offset, hasMore: docs.length > lim },
        );
        return ref ? `# company: ${ref.name} (${ref.isin})\n${rows}` : rows;
      },
    },
  ],
};
