/** enrichment-Block für das news-Dokument — alle vom Agenten gesammelten Daten. */
import type { Document } from 'mongodb';

export interface EnrichmentInput {
  noLocation?: boolean;
  lat?: number;
  lon?: number;
  country?: string;
  place?: string;
  precision?: 'country' | 'region' | 'city';
  confidence?: number;
  relevance?: number;
  summary?: string;
  headline?: string;
  topics?: string[];
}

/**
 * Darf ein Absender den vorhandenen Block ersetzen? Ja, wenn keiner existiert,
 * er nur ein `partial`-Block des Fast-Lane-Taggers ist oder vom selben Absender
 * stammt. Volle Blöcke anderer Erzeuger (z. B. `aladin-news-enricher` mit
 * summaryPoints, companies, event, topicIds) bleiben unangetastet — sonst
 * löschte eine verspätete Routine-Einreichung die Haiku-Anreicherung.
 */
export function mayReplaceEnrichment(previous: Document | null | undefined, enrichedBy: string): boolean {
  if (previous == null) return true;
  if (previous.partial === true) return true;
  return previous.enrichedBy === enrichedBy;
}

/**
 * Dieselbe Regel als Mongo-Filter für das Update: schützt auch, wenn ein
 * anderer Erzeuger zwischen Lesen und Schreiben einen vollen Block setzt.
 */
export function enrichmentWriteFilter(enrichedBy: string): Document {
  return {
    $or: [
      { enrichment: { $exists: false } },
      { enrichment: null },
      { 'enrichment.partial': true },
      { 'enrichment.enrichedBy': enrichedBy },
    ],
  };
}

/**
 * `geo` ist bewusst nur ein Teilbereich des Blocks: relevance, headline,
 * summary und topics sind ortsunabhängig und werden auch bei
 * `locatable: false` erfasst (kein Ort heißt nicht themenlos oder unwichtig).
 * Der Block wird als Ganzes per `$set: { enrichment: … }` geschrieben —
 * Re-Submits desselben Absenders ersetzen ihn vollständig, das ist gewollt;
 * fremde volle Blöcke schützt `mayReplaceEnrichment`. Einzige Ausnahme sind
 * die `isins` aus `previous`: Die ermittelt nur der Aladin-Fast-Lane-Tagger
 * (Firmen → stockIndex), der Agent liefert sie nie mit. Ohne Übernahme gingen
 * sie verloren, sobald der Agent einen partial-Block vervollständigt.
 */
export function buildEnrichment(
  item: EnrichmentInput,
  enrichedBy: string,
  enrichedAt: Date,
  previous?: Document | null,
): Document {
  const geo: Document = item.noLocation
    ? { locatable: false }
    : {
        locatable: true,
        location: { type: 'Point', coordinates: [item.lon, item.lat] },
        country: item.country?.toUpperCase(),
        ...(item.place ? { place: item.place } : {}),
        precision: item.precision,
        ...(item.confidence != null ? { confidence: item.confidence } : {}),
      };
  return {
    enrichedBy,
    enrichedAt,
    ...(item.relevance != null ? { relevance: item.relevance } : {}),
    ...(item.headline ? { headline: item.headline } : {}),
    ...(item.summary ? { summary: item.summary } : {}),
    ...(item.topics && item.topics.length > 0 ? { topics: item.topics } : {}),
    ...(previous?.isins ? { isins: previous.isins } : {}),
    geo,
  };
}
