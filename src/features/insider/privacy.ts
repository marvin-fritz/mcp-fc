/**
 * Names of related persons in insider filings: used internally, never printed.
 *
 * Spouses, children and other "persons closely associated" with a manager have to file as well (MAR art. 19), and some
 * registers put their name into `insiderName`. This is a port of webapi `app/services/insider_privacy.py` (rule per
 * register) and of `is_entity`/`normalize_person_name` in `app/services/insider_rules.py`. Change both repos together:
 * the patterns are copied verbatim and the tests share their vectors.
 *
 * - BaFin: filing without a function (neither `isOfficer` nor `isDirector`). `ownershipType` marks only newer filings.
 * - CNMV, AFM and registers added later: `ownershipType` INDIRECT.
 * - Estonia: ownership is always DIRECT, the mark is in the role text ("closely associated").
 * - Never: SEC (INDIRECT is the form of ownership), Sweden (the name is the manager's), SIX (anonymous).
 *
 * In doubt a name counts as a person.
 */

/** Same wording as webapi, web and app. */
export const LABEL = 'Nahestehende Person';

const OPEN_SOURCES = new Set(['fi_se', 'sec', 'ser']);
const RELATED_ROLE = 'closely associated';

const WORD = '[\\p{L}\\p{N}_]';

/** Python pattern as JavaScript RegExp: `\b`, `\w` and `\W` know umlauts and accents, as they do in Python. */
function py(pattern: string, flags = ''): RegExp {
  const source = pattern
    .replaceAll('\\b', `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`)
    .replaceAll('\\w', WORD)
    .replaceAll('\\W', '[^\\p{L}\\p{N}_]');
  return new RegExp(source, `u${flags}`);
}

// insider_rules.py: is_entity
const LEGAL_SUFFIX_LONG = py(
  String.raw`\b(LLC|L\.L\.C\.?|LLP|L\.P\.|Inc\.?|INC\.?|Ltd\.?|LTD\.?|Limited|LIMITED|PLC|Plc|` +
    String.raw`Corp\.?|CORP\.?|Corporation|CORPORATION|GmbH|GMBH|SICAV|SCS|SARL|SRL|SpA|S\.p\.A\.|` +
    String.raw`S\.A\.|N\.V\.|B\.V\.|Co\.|CO\.)\s*$`,
);
const LEGAL_SUFFIX_SHORT = py(String.raw`\b(AG|SE|SA|AB|NV|BV|KG|LP|OY|AS|ASA)\s*$`);
const ENTITY_WORD = py(
  String.raw`\b(FUND|FUNDS|TRUST|CAPITAL|PARTNERS|HOLDING|HOLDINGS|MANAGEMENT|FOUNDATION|` +
    String.raw`STIFTUNG|GROUP|INVESTMENT|INVESTMENTS|PENSION|VENTURES|ASSET|ASSETS|EQUITY|` +
    String.raw`FAMILY OFFICE|VERM\W?\w*GENSVERWALTUNG\w*|BETEILIGUNG\w*)\b`,
);

// insider_privacy.py: is_company
// Forms written out count in compounds too ("Kapitalanlageaktiengesellschaft"). "ÜHING" needs its prefix, because
// German surnames end like that.
const LEGAL_FORM = py(
  String.raw`\b(?:GMBH|MBH|KGAA|OHG|GBR|SICAV|STICHTING|SOCIEDAD|SOCI[ÉE]T[ÉE])\b` +
    String.raw`|(?:STIFTUNG|GESELLSCHAFT|GENOSSENSCHAFT|VENNOOTSCHAP|SELSKAB(?:ET)?|SELSKAP(?:ET)?|AKTIEBOLAG(?:ET)?` +
    String.raw`|OSAKEYHTIÖ|AKTSIASELTS|(?:OSA|TÄIS|USALDUS)ÜHING|SIHTASUTUS)\b`,
  'i',
);
const SHORT_FORM = py(
  String.raw`\bKG\b|\bUG(?=\s*(?:\(|$))|\be\.?G\.?$|\bS[. ]\s?[àÀaA]\.?\s?[rR]\.?\s?[lL]\.?$` +
    String.raw`|\bS\.?\s?L\.?(?:\s?[UP]\.?)?$|\bS\.\s?A\.\s?U\.?$|\bS\.A\. de C\.V\.$` +
    String.raw`|\bA/S$|\bApS$`,
);
// Notes next to a private person's name: the company in the same field does not count then.
const PERSON_NOTE = py(
  String.raw`\bc/o\b|\bvertreten\b|\bEheleute\b|\bEhe(?:frau|mann|gatt)|\bbürgerlichen Rechts\b`,
  'i',
);
const ESTONIAN_FORM = py(String.raw`(?:^|\s)(?:OÜ|AS|MTÜ|TÜ|UÜ|SIA|UAB)(?:$|\s)`);
// No evidence of a company: family trusts carry the person's name, "de Sa" is a surname, Dutch names end in initials.
const NO_EVIDENCE = py(String.raw`\bTRUST\b|(?<=\bDE )SA$`, 'gi');
const DUTCH_INITIALS = py(String.raw`\bS\.[AL]\.$`);
const PARTICLES = new Set(['DEL', 'DEN', 'DER', 'LAS', 'LOS', 'TEN', 'TER', 'VAN', 'VON']);

/** Raw document; read are source, insiderName, insiderRole, isOfficer, isDirector and ownershipType. */
type InsiderDoc = Readonly<Record<string, unknown>>;

const oneLine = (value: string): string => value.split(/\s+/).filter(Boolean).join(' ');

/** NFKD, no combining marks, upper case, everything but [A-Z0-9] becomes one space. */
function normalizeName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function isEntity(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    LEGAL_SUFFIX_LONG.test(name) ||
    (LEGAL_SUFFIX_SHORT.test(name) && (name !== upper || name.split(' ').length >= 3)) ||
    ENTITY_WORD.test(upper)
  );
}

/** Company, foundation or partnership; by name only, `false` in doubt. */
export function isCompany(name: unknown, source: unknown): boolean {
  let raw = oneLine(String(name ?? ''));
  if (PERSON_NOTE.test(raw)) return false;
  if (source === 'afm_nl') raw = raw.replace(DUTCH_INITIALS, '');
  raw = oneLine(raw.replace(NO_EVIDENCE, ''));
  if (source === 'oam_ee' && ESTONIAN_FORM.test(raw)) return true;
  return LEGAL_FORM.test(raw) || SHORT_FORM.test(raw) || isEntity(raw);
}

/** Filing of a related natural person, whose name must not be printed. */
export function isProtected(trade: InsiderDoc): boolean {
  const { source, insiderName } = trade;
  if (OPEN_SOURCES.has(source as string) || !normalizeName(insiderName)) return false;
  const related =
    source === 'bafin'
      ? trade.isOfficer !== true && trade.isDirector !== true
      : trade.ownershipType === 'INDIRECT' || String(trade.insiderRole ?? '').toLowerCase().includes(RELATED_ROLE);
  return related && !isCompany(insiderName, source);
}

/** Name and role as they may be printed. The role goes too if it contains part of a protected name (Spain, Netherlands). */
export function publicInsider(trade: InsiderDoc): { name: string | null; role: string | null } {
  const name = (trade.insiderName ?? null) as string | null;
  const role = (trade.insiderRole ?? null) as string | null;
  if (!isProtected(trade)) return { name, role };
  const inRole = new Set(normalizeName(role).split(' '));
  const named = normalizeName(name)
    .split(' ')
    .some((part) => part.length >= 3 && !PARTICLES.has(part) && inRole.has(part));
  return { name: LABEL, role: named ? null : role };
}
