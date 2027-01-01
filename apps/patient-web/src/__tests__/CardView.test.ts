import { describe, expect, it, vi } from 'vitest'
import { cardRecordsOf, parseCardRecords, parseCardView, viewCloses, viewLasts, type CardRecords } from '../cardView'
import { json, patientApi } from './portalHarness'

/**
 * What a card link opens, and the patient's preview of it, are one and the same: the preview puts the backend's rules
 * (hid-system docs/INTERFACE_CONTRACT.md §59) to what the patient's own pages read, so each is read here from the two
 * answers the backend gives for one made-up patient, and compared.
 */
vi.mock('../backendContract', () => ({ usesNovuBackend: () => true }))

const visit = (id: string, status: string) => ({ id, facilityId: 'f-1', encounterType: 'outpatient', status, startedAt: '2026-10-20T09:00:00.000Z', endedAt: null })
const note = (id: string, status: string) => ({ id, encounterId: 'e-1', facilityId: 'f-1', noteType: 'progress', title: `Note ${id}`, status, revisionNo: 1, content: 'Fever resolving.', signedAt: '2026-10-20T10:00:00.000Z' })
const version = (id: string, versionNo: number, notes: string) => ({ id, versionNo, origin: 'patient-provided', createdAt: '2020-03-04T08:00:00.000Z', record: null, notes, structuredData: null, transcriptionText: null })
const older = (versions: unknown[], files: unknown[]) => ({ id: 'ir-1', origin: 'patient-provided', currentVersionId: 'v-2', title: 'Clinic letter', category: 'visit', infoType: null,
  createdAt: '2020-03-04T08:00:00.000Z', updatedAt: '2020-03-04T08:00:00.000Z', versions, files })
const file = { id: 'd-1', fileName: 'prescription.jpg', mediaType: 'image/jpeg', sizeBytes: 2048, status: 'available', scanStatus: 'clean', createdAt: '2026-09-01T08:00:00.000Z' }
const added = (documents: unknown[], id = 'pe-1') => ({ id, source: 'patient', kind: 'medicine', title: 'Metformin 500mg', facilityName: null, occurredOn: '2026-09-01', notes: null, createdAt: '2026-09-01T08:00:00.000Z', documents })
const OLD_PROFILE = { content: { blood_group: 'O positive', genotype: null, allergies: ['Penicillin', 'Latex'] }, updatedAt: null }

/** What the patient's own pages read, by the routes they read it from. */
async function ownRecords(answer: unknown) {
  const { api } = patientApi(() => json(answer))
  return api.records()
}
const mine = {
  encounters: [visit('e-1', 'completed'), visit('e-2', 'in_progress'), { ...visit('e-3', 'completed'), importedPaperRecords: true }],
  notes: [note('n-1', 'signed'), note('n-2', 'draft'), note('n-3', 'amended')],
  importedRecords: [older([version('v-1', 1, 'Seen for a cough'), version('v-2', 2, 'Well again')], [{ id: 'f-1', fileName: 'letter.pdf', mediaType: 'application/pdf', accessStatus: 'available' }])],
  importedHealthProfile: OLD_PROFILE, patientEntries: [added([file])], patientEntriesMore: true, limit: 50,
}
/** The same patient's answer to a card link (card-share/records). */
const theirs = {
  scope: 'card_and_records', encounters: [mine.encounters[0], mine.encounters[2]], encountersMore: false, notes: [mine.notes[0], mine.notes[2]], notesMore: false,
  importedRecords: [older([version('v-2', 2, 'Well again')], [{ id: 'f-1', fileName: 'letter.pdf', mediaType: 'application/pdf' }])], importedRecordsMore: false,
  importedHealthProfile: OLD_PROFILE, patientEntries: [added([])], patientEntriesMore: true, diagnoses: [], prescriptions: [], labRequests: [], vitals: [], documents: [], limit: 50,
}
const health: NonNullable<Parameters<typeof cardRecordsOf>[1]> = { rowVersion: 4, bloodGroup: 'O+', genotype: null, allergies: 'Penicillin;\nlatex', chronicConditions: 'Asthma', currentMedications: 'Inhaler', medicalNotes: null }
const theirHealth = { bloodGroup: 'O+', genotype: null, allergies: 'Penicillin;\nlatex', chronicConditions: 'Asthma', medications: 'Inhaler', notes: null }
const EMPTY = { bloodGroup: null, genotype: null, allergies: null, chronicConditions: null, currentMedications: null, medicalNotes: null }

describe('the patient’s preview and the page their link opens', () => {
  it.each<[string, Parameters<typeof cardRecordsOf>[1], unknown]>([
    ['with health information saved here', health, theirHealth],
    ['before they saved any, when what their old account held is shown', { ...EMPTY, rowVersion: 0 }, null],
  ])('show the same, %s', async (_which, saved, healthProfile) => {
    const shown: CardRecords = parseCardRecords({ ...theirs, healthProfile })
    expect(cardRecordsOf(await ownRecords(mine), saved, false)).toEqual(shown)
    expect(shown.encounters.map(item => item.id)).toEqual(['e-1', 'e-3'])
    expect(shown.notes.map(item => item.id)).toEqual(['n-1', 'n-3'])
    expect(shown.importedRecords[0]!.versions.map(item => item.notes)).toEqual(['Well again'])
    expect(shown.patientEntries.map(item => item.documents)).toEqual([[]])
    expect(shown.importedHealthProfile?.content.allergies).toBe('Penicillin, Latex')
    expect(shown.unread).toEqual([])
  })

  it('both say that records they added could not be shown where those aren’t served', async () => {
    const { patientEntries: _mine, patientEntriesMore: _more, ...without } = mine
    const shown = parseCardRecords({ ...theirs, healthProfile: theirHealth, patientEntries: null, patientEntriesMore: false })
    expect(shown.unread).toEqual(['patientEntries'])
    expect(cardRecordsOf(await ownRecords(without), health, false)).toEqual(shown)
  })

  it('both show the newest 50 of each, and say that there are more', async () => {
    const many = <T,>(make: (id: string) => T) => Array.from({ length: 51 }, (_, index) => make(`x-${index}`))
    const shown = cardRecordsOf(await ownRecords({ ...mine, encounters: many(id => visit(id, 'completed')), notes: many(id => note(id, 'signed')), patientEntries: many(id => added([], id)), patientEntriesMore: false }),
      health, false)
    expect([shown.encounters.length, shown.notes.length, shown.patientEntries.length]).toEqual([50, 50, 50])
    expect([shown.encountersMore, shown.notesMore, shown.patientEntriesMore, shown.importedRecordsMore]).toEqual([true, true, true, false])
  })
})

describe('when a card closes', () => {
  const view = (expiresAt: string, viewExpiresAt: string) => parseCardView({ viewId: 'v', scope: 'card', card: { fullName: 'Chiamaka Obi', healthId: 'HID-CHI4821', ninVerified: true },
    sharedByFirstName: 'Chiamaka', recipientHint: 'd•••@example.com', reference: 'K7P2-QX9M', expiresAt, viewExpiresAt })
  it.each([['30 minutes after it was opened', '2027-01-02T09:00:00.000Z', '2027-01-01T09:30:00.000Z', 30, '2027-01-01T09:30:00.000Z'],
    ['when its link ends, where that is sooner', '2027-01-01T09:10:00.000Z', '2027-01-01T09:30:00.000Z', 10, '2027-01-01T09:10:00.000Z'],
    ['at once, where its link has ended', '2027-01-01T08:00:00.000Z', '2027-01-01T09:30:00.000Z', 0, '2027-01-01T08:00:00.000Z']])(
    '%s, by the backend’s two times alone', (_when, expiresAt, viewExpiresAt, minutes, closes) => {
      expect(viewLasts(view(expiresAt, viewExpiresAt))).toBe(minutes * 60_000)
      expect(viewCloses(view(expiresAt, viewExpiresAt))).toBe(closes)
    })
})
