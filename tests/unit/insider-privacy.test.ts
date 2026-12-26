import { describe, expect, it } from 'vitest';
import { isCompany, isProtected, LABEL, publicInsider } from '../../src/features/insider/privacy.js';

// Same vectors as webapi tests/test_insider_privacy.py. All names are invented.
const RELATIVE = 'Muster-Beispiel, Petra';
const FIRM = 'Beispielmann Vermögens UG (haftungsbeschränkt)';
const CLOSELY = 'Person closely associated with a person discharging managerial responsibilities';

const row = (fields: Record<string, unknown> = {}) => ({
  source: 'bafin', insiderName: RELATIVE, insiderRole: null, isOfficer: false, isDirector: false,
  ownershipType: 'INDIRECT', ...fields,
});

describe('isProtected', () => {
  it.each<[Record<string, unknown>, boolean]>([
    [{}, true],
    // older BaFin filings: wrongly DIRECT, but without a function
    [{ ownershipType: 'DIRECT' }, true],
    [{ ownershipType: 'DIRECT', isOfficer: null, isDirector: undefined }, true],
    [{ isOfficer: true }, false],
    [{ isDirector: true }, false],
    [{ insiderName: FIRM }, false],
    [{ source: 'cnmv_es', isDirector: true }, true],
    [{ source: 'cnmv_es', ownershipType: 'DIRECT' }, false],
    [{ source: 'cnmv_es', insiderRole: 'PERSONA VINCULADA' }, true],
    [{ source: 'cnmv_es', insiderName: 'INVERSIONES EJEMPLO S.L.' }, false],
    [{ source: 'afm_nl' }, true],
    [{ source: 'afm_nl', ownershipType: 'DIRECT' }, false],
    [{ source: 'oam_ee', ownershipType: 'DIRECT', insiderRole: CLOSELY }, true],
    [{ source: 'oam_ee', ownershipType: 'DIRECT', insiderRole: 'Member of the Board' }, false],
    // future registers, and rows without a source: INDIRECT means related person
    [{ source: 'nsm_gb' }, true],
    [{ source: undefined }, true],
    [{ source: 'fi_se' }, false],
    [{ source: 'sec' }, false],
    [{ source: 'ser' }, false],
    [{ insiderName: '' }, false],
    [{ insiderName: null }, false],
  ])('%j → %s', (fields, expected) => {
    expect(isProtected(row(fields))).toBe(expected);
  });
});

describe('isCompany', () => {
  it.each([
    ['Beispiel Beteiligungs GmbH', 'bafin'],
    ['Beispiel GmbH & Co. KG', 'bafin'],
    ['Beispiel GmbH & Co. KGaA', 'bafin'],
    ['BEISPIEL GMBH IM NAMEN DER GESELLSCHAFTER', 'bafin'],
    ['Beispiel Gesellschaft mbH', 'bafin'],
    [FIRM, 'bafin'],
    ['Beispiel Immobilien GbR', 'bafin'],
    ['Beispiel Bau eG', 'bafin'],
    ['Beispiel Familienstiftung', 'bafin'],
    ['Beispiel Vermögensverwaltungsgesellschaft', 'bafin'],
    ['Beispiel Invest S.à r.l.', 'bafin'],
    ['Beispiel Invest S.à.r.l.', 'bafin'],
    ['Beispiel Trust Company Ltd', 'bafin'],
    ['INVERSIONES EJEMPLO S.L.', 'cnmv_es'],
    ['INVERSIONES EJEMPLO, S.L', 'cnmv_es'],
    ['INVERSIONES EJEMPLO SL', 'cnmv_es'],
    ['INVERSIONES EJEMPLO S.L.U.', 'cnmv_es'],
    ['INVERSIONES EJEMPLO S.A.U.', 'cnmv_es'],
    ['EJEMPLO SICAV S.A.', 'cnmv_es'],
    ['EJEMPLO S.A. y S.L.', 'cnmv_es'],
    ['Voorbeeld Beheer B.V.', 'afm_nl'],
    ['Stichting Voorbeeld', 'afm_nl'],
    ['Näide Invest OÜ', 'oam_ee'],
    ['NÄIDE AS', 'oam_ee'],
    // legal forms written out, also in front and as part of a compound
    ['Beispiel Aktiengesellschaft', 'bafin'],
    ['Beispielmann Kapitalanlageaktiengesellschaft - Fonds Muster 106', 'bafin'],
    ['Beispiel Kommanditgesellschaft', 'bafin'],
    ['Beispiel Baugenossenschaft', 'bafin'],
    ['Aktieselskabet af 1.1.2001', 'bafin'],
    ['EKSEMPEL ANPARTSSELSKAB', 'bafin'],
    ['Eksempel A/S', 'bafin'],
    ['Eksempel ApS', 'bafin'],
    ['Eksempel Aksjeselskap', 'bafin'],
    ['Exempel Aktiebolag', 'bafin'],
    ['Esimerkki Osakeyhtiö', 'bafin'],
    ['Exemple Société Anonyme', 'bafin'],
    ['EJEMPLO SOCIEDAD LIMITADA', 'cnmv_es'],
    ['Voorbeeld Naamloze Vennootschap', 'afm_nl'],
    ['AKTSIASELTS NÄIDE', 'oam_ee'],
    ['osaühing Näide', 'oam_ee'],
    ['Osaühing NÄIDE JA POEG', 'oam_ee'],
    ['Näide Sihtasutus', 'oam_ee'],
  ])('company: %s (%s)', (name, source) => expect(isCompany(name, source)).toBe(true));

  it.each([
    [RELATIVE, 'bafin'],
    ['Dr. Petra Muster', 'bafin'],
    ['Slavko Ugrin', 'bafin'],
    ['Petra Sarl', 'bafin'],
    ['PETRA SAU', 'cnmv_es'],
    ['Petra de Sa', 'cnmv_es'],
    ['PETRA MUSTER DE SA', 'cnmv_es'],
    ['The Petra Muster Family Trust 01/01/2001', 'bafin'],
    ['Petra Muster e.K.', 'bafin'],
    ['Voorbeeld P.', 'afm_nl'],
    ['Voorbeeld S.A.', 'afm_nl'],
    ['EJEMPLO GARCIA LUCIA', 'cnmv_es'],
    // close to a written-out legal form, but none
    ['Muster, Petra (Gesellschafterin)', 'bafin'],
    ['Kühing, Petra', 'bafin'],
    ['PETRA APS', 'bafin'],
    ['Petra Aps', 'oam_ee'],
    ['Petra Selts', 'oam_ee'],
    ['PETRA SOCIEDADES', 'cnmv_es'],
    // a person with a company in the note, and partnerships that consist of personal names
    ['Petra Muster c/o Beispiel Aktiengesellschaft', 'bafin'],
    ['Petra Muster (Ehefrau, Beispiel GmbH)', 'bafin'],
    ['Petra Muster, vertreten durch Beispiel Gesellschaft mbH', 'bafin'],
    ['Eheleute Muster Grundstücksgesellschaft', 'bafin'],
    ['Gesellschaft bürgerlichen Rechts Petra und Paul Muster', 'bafin'],
    // JavaScript's own \b sees a boundary after an umlaut: "JÜKG" is no KG, "BÄUG" no UG
    ['PETRA JÜKG', 'bafin'],
    ['PETRA BÄUG', 'bafin'],
    ['Petra Müßag', 'bafin'],
  ])('person or doubtful: %s (%s)', (name, source) => expect(isCompany(name, source)).toBe(false));
});

describe('publicInsider', () => {
  it('replaces the name and keeps the role', () => {
    expect(publicInsider(row({ source: 'cnmv_es', insiderRole: 'Presidente' }))).toEqual({ name: LABEL, role: 'Presidente' });
    expect(LABEL).toBe('Nahestehende Person');
  });

  it('drops a role text that contains part of the name', () => {
    expect(publicInsider(row({ insiderRole: 'Ehefrau: Petra Muster-Beispiel' }))).toEqual({ name: LABEL, role: null });
    // particles such as "del" are no name
    expect(publicInsider(row({ insiderName: 'Petra del Muster', insiderRole: 'Vicepresidente del Consejo' })).role).toBe(
      'Vicepresidente del Consejo',
    );
    expect(publicInsider(row({ insiderName: 'Jörg Müßig', insiderRole: 'Bruder von MUESSIG, JORG' })).role).toBeNull();
  });

  it('leaves managers and companies unchanged', () => {
    const manager = { insiderName: 'Beispielmann, Jörg', insiderRole: 'Vorstand', isOfficer: true };
    expect(publicInsider(row(manager))).toEqual({ name: 'Beispielmann, Jörg', role: 'Vorstand' });
    expect(publicInsider(row({ insiderName: FIRM, insiderRole: 'x' }))).toEqual({ name: FIRM, role: 'x' });
  });
});
