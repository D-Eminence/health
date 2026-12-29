import { render, screen, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AllergyOverrides } from '../../../ehr-blue/clinical/consult/orders/AllergyOverrides'
import { emergencyAllergies } from '../../../ehr-blue/clinical/emergency/emergencyAllergies'
import { AllergyWarningPanel } from '../../../ehr-blue/clinical/parts/AllergyWarningPanel'
import { isSevereLine, warningFromCheck, warningFromRefusal } from '../../../ehr-blue/clinical/parts/allergyWarning'
import type { Chart } from '../../../ehr-blue/clinical/parts/chart'
import { formatWhen } from '../../../ehr-blue/clinical/parts/format'
import { AllergiesCard, AllergyLines, useAllergies } from '../../../ehr-blue/clinical/patients/AllergiesCard'
import {
  parseAllergyCheck, parseAllergyList, parsePrescriptionAllergyAcknowledgements, warningMessages,
} from '../../../staff/allergies'

/**
 * The allergies a patient's old Health ID kept (hid-system#480 at 7fa2f04f), answered to clinicians as the patient's own
 * until the patient first saves their health details here. Every screen says where they come from, shows them whole, and
 * never says that the patient reported or entered them. Everything is fictional.
 */

const api = vi.hoisted(() => ({ allergies: vi.fn(), reportedHealthProfile: vi.fn(), addAllergy: vi.fn(), markAllergyEnteredInError: vi.fn() }))
vi.mock('../../../staff/api', () => ({ staffApi: api }))

const OLD_DATE = '2024-03-02T09:00:00.000Z'
const WHEN = formatWhen(OLD_DATE)
const FROM_OLD = `From the patient’s old Health ID (last updated ${WHEN})`
/** What no screen may say of old words. */
const REPORTED = /reported by the patient|patient-reported|entered by the patient|own words|has not entered|Health ID portal/i
/** Longer than the 1,000 characters a patient can type here, with the allergy that matters at its end. */
const LONG = `${'Rash after a meal, cause not known. '.repeat(60)}\nPENICILLIN: throat swelling`

const chart = {
  facilityId: 'f0000000-0000-4000-8000-000000000001', facilityName: 'Demo Hospital', patientId: 'p0000000-0000-4000-8000-000000000001',
  purpose: 'direct-care', canWrite: true, writeNotice: null, can: () => true, verify: vi.fn(), passOn: vi.fn(), checked: vi.fn(),
  endAccess: vi.fn(), period: { patient: null }, patient: {}, facts: { name: 'Ada Example' },
} as unknown as Chart

const answer = (patientReported: object, recorded: unknown[] = []) => ({ recorded, patientReported })
const old = (allergies: string | null = 'Penicillin', updatedAt: string | null = OLD_DATE) => ({ allergies, updatedAt, fromOldHealthId: true })
const serve = (value: unknown) => api.allergies.mockImplementation(async () => parseAllergyList(value))

const words = (text: string) => (_: string, element: Element | null) => element?.tagName === 'P' && element.textContent === text

beforeEach(() => {
  vi.clearAllMocks()
  serve(answer(old()))
  api.reportedHealthProfile.mockResolvedValue(null)
})

describe('the text whole, however long', () => {
  it('the list, the emergency read, the check, a refusal and a stored reason never cut it', () => {
    expect(LONG.length).toBeGreaterThan(2000)
    expect(parseAllergyList(answer(old(LONG))).patientReported.allergies).toBe(LONG)
    expect(emergencyAllergies({ allergies: answer(old(LONG)) })!.patientReported.allergies).toBe(LONG)
    const term = `${'x'.repeat(6000)} penicillin`
    const message = `Patient-reported allergy: “${term}”. Kept from the patient's old Health ID, not checked by a clinician.`
    const [match] = parseAllergyCheck({ matches: [{ source: 'patient_reported', substance: term, matchKind: 'same_medicine', message }],
      acknowledgementRequired: true, warningToken: 'a'.repeat(64) }).matches
    expect(match!.message).toBe(message)
    expect(match!.substance).toBe(term)
    expect(warningMessages([{ field: 'allergyAcknowledgement', messages: [message] }])).toEqual([message])
    expect(parsePrescriptionAllergyAcknowledgements([row('1', { patientReportedTerms: [term] })])!.items[0]!.patientReportedTerms).toEqual([term])
  })

  it('the card and the lines show all of it, in its own lines, wrapped', async () => {
    serve(answer(old(LONG)))
    render(<AllergiesCard chart={chart} />)
    const text = await screen.findByText(words(LONG))
    expect(text.className).toContain('whitespace-pre-line')
    expect(text.className).toContain('[overflow-wrap:anywhere]')
  })
})

describe('where they come from', () => {
  it('the list and the emergency read say it only where the EHR does', () => {
    expect(parseAllergyList(answer(old())).patientReported).toEqual({ allergies: 'Penicillin', updatedAt: OLD_DATE, fromOldHealthId: true })
    expect(emergencyAllergies({ allergies: answer(old()) })!.patientReported).toEqual({ allergies: 'Penicillin', updatedAt: OLD_DATE, fromOldHealthId: true })
    // An EHR before hid-system#480 sends no such field.
    expect(parseAllergyList(answer({ allergies: 'Nuts', updatedAt: null })).patientReported).toStrictEqual({ allergies: 'Nuts', updatedAt: null })
    expect(emergencyAllergies({ allergies: answer({ allergies: 'Nuts', updatedAt: null }) })!.patientReported).toStrictEqual({ allergies: 'Nuts', updatedAt: null })
  })

  it('the card names the old Health ID, with that record’s date, and not the patient', async () => {
    render(<AllergiesCard chart={chart} />)
    const part = (await screen.findByRole('heading', { level: 3, name: 'From the patient’s old Health ID' })).closest('section')!
    expect(within(part).getByText('Old Health ID')).toBeTruthy()
    expect(within(part).getByText(`Kept from the old Health ID, not checked by a clinician. Old record last updated ${WHEN}.`)).toBeTruthy()
    expect(within(part).getByText('Penicillin')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(REPORTED)
  })

  it('the card without a date for the old record says none', async () => {
    serve(answer(old('Penicillin', null)))
    render(<AllergiesCard chart={chart} />)
    expect(await screen.findByText('Kept from the old Health ID, not checked by a clinician.')).toBeTruthy()
  })

  function Lines() {
    return <AllergyLines allergies={useAllergies(chart).state} />
  }

  it('the lines on triage, a new consultation and a new prescription say it before the text', async () => {
    serve(answer(old(LONG)))
    render(<Lines />)
    expect(await screen.findByText(words(`${FROM_OLD}, not checked by a clinician: ${LONG}`))).toBeTruthy()
    expect(document.body.textContent).not.toMatch(REPORTED)
  })

  it.each([
    ['from an EHR that says where the words come from', { fromOldHealthId: false }],
    ['from an EHR before hid-system#480', {}],
  ])('what the patient saved here reads as before, %s', async (_label, field) => {
    serve(answer({ allergies: 'Nuts', updatedAt: null, ...field }))
    render(<><AllergiesCard chart={chart} /><Lines /></>)
    expect(await screen.findByRole('heading', { level: 3, name: 'Reported by the patient' })).toBeTruthy()
    expect(screen.getByText('Entered by the patient in their Health ID portal, not clinically verified.')).toBeTruthy()
    expect(await screen.findByText('Allergies reported by the patient: Nuts (entered by the patient in their Health ID portal, not clinically verified).')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/old Health ID/i)
  })

  it('with no text (an old “none” too), says the patient has entered none and to ask, on the card and in the lines, also beside recorded allergies', async () => {
    const recorded = { id: 'a0000000-0000-4000-8000-000000000001', substance: 'Latex', reaction: null, severity: 'mild', status: 'active',
      rowVersion: 1, createdAt: null, enteredInErrorReason: null, recordedHere: true }
    serve(answer({ allergies: null, updatedAt: null, fromOldHealthId: false }, [recorded]))
    render(<><AllergiesCard chart={chart} /><Lines /></>)
    await screen.findByRole('heading', { level: 2, name: 'Allergies' })
    expect(await screen.findAllByText('The patient has not entered any allergies in their Health ID portal. Confirm allergies with the patient.')).toHaveLength(2)
  })
})

describe('the warning at prescribing', () => {
  const EHR_LINE = 'Patient-reported allergy: “Penicillin”. This medicine is one of the penicillins, the same group. '
    + 'Kept from the patient\'s old Health ID, not checked by a clinician.'
  const check = parseAllergyCheck({ matches: [{ source: 'patient_reported', substance: 'Penicillin', matchKind: 'same_class', message: EHR_LINE }],
    acknowledgementRequired: true, warningToken: 'a'.repeat(64) })
  const medicine = { display: 'Amoxicillin 500 mg' }
  const state = (reportedAt: string | null, fromOldHealthId = true) =>
    ({ status: 'shown', recordedOffered: true, recorded: [], patientReported: 'Penicillin', reportedAt, fromOldHealthId }) as const
  const panel = (props: object) => {
    const view = render(<AllergyWarningPanel idPrefix="rx" warning={warningFromCheck(check, medicine)!} ticked={false} reason="" errors={{}}
      onTickedChange={() => undefined} onReasonChange={() => undefined} {...props} />)
    const line = screen.getByRole('listitem').textContent
    view.unmount()
    return line
  }
  const said = (source: string) => `${source}: “Penicillin”. This medicine is one of the penicillins, the same group. Not checked by a clinician.`

  it('names the old Health ID with its date, from the check and from the 409’s own sentences', () => {
    expect(panel({ allergies: state(OLD_DATE) })).toBe(said(FROM_OLD))
    const refused = warningFromRefusal({ messages: [EHR_LINE], warningToken: 'b'.repeat(64), changedSinceShown: false }, medicine, null)
    expect(panel({ warning: refused, allergies: state(OLD_DATE) })).toBe(said(FROM_OLD))
  })

  it('says it without a date while none is known, and never with the date of what the patient has saved since', () => {
    expect(panel({})).toBe(said('From the patient’s old Health ID'))
    expect(panel({ allergies: { status: 'loading' } })).toBe(said('From the patient’s old Health ID'))
    expect(panel({ allergies: state('2026-12-01T09:00:00.000Z', false) })).toBe(said('From the patient’s old Health ID'))
  })

  it('leaves every other line as the EHR wrote it, also one whose words name an old Health ID', () => {
    const portal = 'Patient-reported allergy: “Penicillin, from my old Health ID”. This medicine is one of the penicillins, the same group. '
      + 'Entered by the patient in their Health ID portal, not checked by a clinician.'
    const refused = warningFromRefusal({ messages: [portal], warningToken: 'b'.repeat(64), changedSinceShown: false }, medicine, null)
    expect(panel({ warning: refused, allergies: state(OLD_DATE) })).toBe(portal)
  })
})

describe('words that hold line breaks and quotes', () => {
  it.each(['penicillin\ranaphylaxis', 'penicillin\u2028anaphylaxis', 'penicillin\nanaphylaxis', '“penicillin”. anaphylaxis'])(
    'keep the severe title from the refusal alone: %j', term => {
      const message = `Patient-reported allergy: “${term}”. Amoxicillin is a penicillin. Kept from the patient's old Health ID, not checked by a clinician.`
      expect(isSevereLine({ key: '1', message, match: null })).toBe(true)
      expect(isSevereLine({ key: '1', message: message.replace('anaphylaxis', 'rash'), match: null })).toBe(false)
    })
})

describe('an answer that can’t be read', () => {
  it.each([[undefined], [null], ['none'], [{ allergies: ['Penicillin'] }], [{ allergies: { text: 'Penicillin' } }]])(
    'is never read as “entered none”: %j', patientReported => {
      expect(() => parseAllergyList({ recorded: [], patientReported })).toThrow('could not be read')
    })
})

describe('the Allergies card when they can’t be read', () => {
  it.each([
    ['refused (403)', () => api.allergies.mockRejectedValue(new HidApiError(403, 'Consent required', { code: 'CONSENT_REQUIRED' })), false],
    ['not served by either read (404)', () => {
      api.allergies.mockRejectedValue(new HidApiError(404, 'Cannot GET', { code: 'NOT_FOUND' }))
      api.reportedHealthProfile.mockRejectedValue(new HidApiError(404, 'Cannot GET', { code: 'NOT_FOUND' }))
    }, false],
    ['an outage (503)', () => api.allergies.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'UNAVAILABLE' })), true],
    ['an answer that can’t be read', () => serve({ recorded: 'none' }), true],
    ['no connection', () => api.allergies.mockRejectedValue(new TypeError('Failed to fetch')), true],
  ])('%s: the card stays, says so and to ask the patient', async (_label, arrange, retry) => {
    arrange()
    render(<AllergiesCard chart={chart} />)
    const card = (await screen.findByRole('heading', { level: 2, name: 'Allergies' })).closest('section')!
    expect(card.textContent).toBe(`AllergiesAllergies can’t be shown. Ask the patient about their allergies.${retry ? ' Try again' : ''}`)
  })
})

function row(id: string, overrides: object = {}) {
  return { id, stage: 'create', reason: 'Has taken amoxicillin since 2024 with no reaction', createdBy: 'account-1', createdByMembershipId: 'member-1',
    createdAt: '2026-12-20T09:00:00.000Z', matchedRecordedAllergyIds: [], patientReportedMatched: true, patientReportedTerms: ['penicillin'], ...overrides }
}

describe('a reason stored in several rows', () => {
  async function overrides(rows: unknown[]) {
    render(<AllergyOverrides chart={chart} overrides={parsePrescriptionAllergyAcknowledgements(rows)!} membershipId="member-1" />)
    const panel = await screen.findByRole('region', { name: /overridden/ })
    return { panel, items: () => within(panel).getAllByRole('listitem').map(item => [...item.querySelectorAll('p')].map(line => line.textContent)) }
  }

  it('is one line, though their times differ by a little, with everything it covered', async () => {
    const recorded = ['a1', 'a2'].map((id, n) => ({ id, substance: ['Penicillin', 'Latex'][n], reaction: null, severity: 'mild', status: 'active',
      rowVersion: 1, createdAt: null, enteredInErrorReason: null, recordedHere: true }))
    serve(answer(old(), recorded))
    const { panel, items } = await overrides([
      row('1', { matchedRecordedAllergyIds: ['a1'], patientReportedTerms: ['penicillin', 'amoxil'] }),
      row('2', { createdAt: '2026-12-20T09:00:00.004Z', matchedRecordedAllergyIds: ['a2'], patientReportedTerms: ['augmentin'] }),
      row('3', { createdAt: '2026-12-20T09:00:01.200Z', patientReportedMatched: false, patientReportedTerms: [] }),
    ])
    await within(panel).findByText(/Penicillin \(mild\)/)
    expect(within(panel).getByRole('heading', { name: 'Allergy warning overridden' })).toBeTruthy()
    expect(items()).toEqual([[
      `By you on ${formatWhen('2026-12-20T09:00:00.000Z')}, when it was prescribed.`,
      'Reason given: “Has taken amoxicillin since 2024 with no reaction”.',
      'Recorded allergies it covered: Penicillin (mild); Latex (mild).',
      `${FROM_OLD}, it covered: “penicillin”, “amoxil”, “augmentin”.`,
    ]])
  })

  it('stays apart from another time, reason, step or member, and where the time can’t be read', async () => {
    const { panel, items } = await overrides([
      row('1'), row('2', { createdAt: '2026-12-20T09:00:09.000Z' }), row('3', { reason: 'Reaction was stomach upset only' }),
      row('4', { stage: 'activate' }), row('5', { createdByMembershipId: 'member-2' }), row('6', { createdAt: null }), row('7', { createdAt: null }),
    ])
    expect(items()).toHaveLength(7)
    expect(within(panel).getByRole('heading', { name: 'Allergy warnings overridden' })).toBeTruthy()
  })

  it.each([
    ['the old Health ID’s words', () => serve(answer(old())), `${FROM_OLD}, it covered: “penicillin”.`],
    // What the patient saved since: the reason may have covered the old words.
    ['what the patient has saved', () => serve(answer({ allergies: 'Nuts', updatedAt: null, fromOldHealthId: false })), 'Allergies it covered from the patient’s Health ID: “penicillin”.'],
    ['a list that can’t be read', () => api.allergies.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'UNAVAILABLE' })), 'Allergies it covered from the patient’s Health ID: “penicillin”.'],
    ['a list from an EHR before hid-system#480', () => serve(answer({ allergies: 'Penicillin', updatedAt: null })), 'The patient’s own words it covered, from their Health ID portal: “penicillin”.'],
  ])('says where its terms come from: %s', async (_label, arrange, expected) => {
    arrange()
    const { panel } = await overrides([row('1')])
    expect(await within(panel).findByText(expected)).toBeTruthy()
    expect(within(panel).queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})
