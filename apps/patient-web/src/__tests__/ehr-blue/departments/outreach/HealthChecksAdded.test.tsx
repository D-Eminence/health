import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import {
  BREATHING_HINT, forgetLastReadChecks, HealthChecks, PendingHealthChecksPage, REFER_TODAY, SEE_CLINICIAN, sensitiveKeptOnThisSite, SPO2_HINT,
} from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { forgetOutreachServed, noteScreeningOffers, outreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryChecksStore, sendSensitiveNow, setOutreachChecksStore, type HealthChecksStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { noteRegistrationSent } from '../../../../ehr-blue/departments/outreach/sentRegistrations'
import {
  RAPID_TEST, SENSITIVE_CLASH, SENSITIVE_OFF_HERE, SENSITIVE_HINTS, SENSITIVE_KEPT, SENSITIVE_KEPT_AFTER_REGISTRATION, SENSITIVE_KEPT_PAGE, SENSITIVE_KEPT_UNAVAILABLE,
  SENSITIVE_NEEDS_SIGNAL, SENSITIVE_NOTHING, SENSITIVE_SAVED, SENSITIVE_SENT, SENSITIVE_TEST_OFF, SENSITIVE_UNCHANGED, SENSITIVE_WAITING, SENSITIVE_WHO_SEES,
  SENSITIVE_WHO_SEES_KEPT, sensitiveHints, SENSITIVE_COUNSELLOR_NEEDED, SENSITIVE_MINOR_CONSENT,
  SENSITIVE_MINOR_REFER, SENSITIVE_INVALID, SENSITIVE_NOT_OPENED, sensitiveSavedOverText, pregnancyTestOffered, testOffText, keptOffText, notSavedYetText,
  alreadySentText, keptClashText, keptRemovedText, maybeSentText,
} from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import { memorySensitiveStore, sensitiveChanged, sensitiveInputOf, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { SAFEGUARDING_TEXT, SENSITIVE_TEST_NOTICE_VERSION, sensitiveTestNotice } from '../../../../outreachTerms'
import { listenForReports } from '../../../reports'

/*
 * The health checks outreach-api 0170 added, on the Health checks form only where Outreach offers them (an older
 * Outreach is never sent their keys), and the sensitive tests of 0171: their own section, only for the tests switched on
 * and a membership that may read them, online only, never kept on this device. Fictional data only.
 */

const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const CASE_ID = 'case-1'
const READ = 'outreach.sensitive-test.read'
const WRITE = 'outreach.sensitive-test.write'
const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(session.permissions,
      { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Demo Hospital Outreach', roles: ['clinician'] })),
  }
})

const api = vi.hoisted(() => ({
  outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const NULLS = {
  bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
  glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
  seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
}
const ADDED_NULLS = { respiratoryRate: null, spo2Percent: null, haemoglobinGDl: null, haemoglobinMeterLimit: null, pcvPercent: null, urineProtein: null,
  urineGlucose: null, cholesterolValue: null, cholesterolUnit: null, cholesterolMeterLimit: null, glucoseMeterLimit: null }
const FIELDS = Object.keys(ADDED_NULLS)
const saved = (version: number, values: Record<string, unknown>) => ({ ...NULLS, ...values, caseId: CASE_ID, version,
  recordedAt: '2026-12-17T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-17T09:30:00.000Z' })
/** One sensitive test as Outreach holds it (0171), agreed by the person themselves unless given otherwise. */
const row = (test: string, values: Record<string, unknown>) => ({
  test, result: 'non_reactive', consented: true, consentMethod: 'self', guardianName: null, hivPretestCounselled: test === 'hiv' ? true : null,
  repeatedAfterInvalid: false, resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: 'Demo Tester',
  counsellorName: ['hiv', 'syphilis', 'hbsag', 'anti_hcv'].includes(test) ? 'Demo Counsellor' : null,
  testerTrained: ['hiv', 'syphilis', 'hbsag', 'anti_hcv'].includes(test) ? true : null,
  consentNoticeVersion: SENSITIVE_TEST_NOTICE_VERSION, recordedAt: '2026-12-17T09:40:00.000Z', updatedAt: '2026-12-17T09:40:00.000Z', ...values,
})
/** Outreach's answer (GET and PUT): the set, null before any is saved. */
const savedSensitive = (version: number | null, tests: ReturnType<typeof row>[]) => ({ sensitiveTests: version === null ? null : { caseId: CASE_ID, version, tests } })

beforeEach(() => {
  vi.clearAllMocks()
  forgetOutreachServed()
  forgetLastReadChecks()
  forgetOutreachTab()
  setOutreachChecksStore(memoryChecksStore())
  setOutreachSensitiveStore(memorySensitiveStore())
  session.permissions = ['outreach.registration.read', 'outreach.registration.write']
  api.outreachScreening.mockResolvedValue({ screening: null })
  api.outreachSensitiveTests.mockResolvedValue(savedSensitive(null, []))
  sessionStorage.clear()
  localStorage.clear()
})
afterEach(() => { vi.restoreAllMocks(); setOutreachSensitiveStore(null) })

async function press(button: HTMLElement) {
  await act(async () => { fireEvent.click(button) })
}
const checks = () => screen.getByRole('region', { name: 'Health checks' })
const box = (name: RegExp | string) => within(checks()).getByRole('textbox', { name }) as HTMLInputElement
const type = (name: RegExp | string, value: string) => fireEvent.change(box(name), { target: { value } })
const choose = (name: RegExp | string, value: string) => fireEvent.change(within(checks()).getByRole('combobox', { name }), { target: { value } })
const saveChecks = () => within(checks()).getByRole('button', { name: 'Save health checks' })
function renderChecks(extra: Partial<Parameters<typeof HealthChecks>[0]> = {}) {
  return renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite ageYears={30} sex="female" {...extra} />)
}

describe('the health checks added since 0118', () => {
  it('are not on the form, and their keys never sent, while Outreach offers none (today’s Outreach)', async () => {
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, { pulseBpm: 72 }) })
    renderChecks()
    await waitFor(() => expect(saveChecks()).toBeTruthy())
    for (const name of [/Breathing rate/, /Oxygen level/, /Haemoglobin/, /PCV/, /Cholesterol reading/]) expect(within(checks()).queryByRole('textbox', { name })).toBeNull()
    expect(within(checks()).queryByRole('combobox', { name: /Urine protein/ })).toBeNull()
    expect(within(checks()).queryByRole('group', { name: 'Urine test (dipstick)' })).toBeNull()
    type(/^Pulse/, '72')
    await press(saveChecks())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    const body = api.saveOutreachScreening.mock.calls[0]![2]
    expect(body).toEqual({ ...NULLS, pulseBpm: 72 })
    expect(Object.keys(body)).toEqual(Object.keys(NULLS))
    // Nothing is said about the sensitive tests either.
    expect(screen.queryByRole('region', { name: 'Sensitive tests' })).toBeNull()
    expect(api.outreachSensitiveTests).not.toHaveBeenCalled()
  })

  it('are on the form where offered, in their groups, and sent with the rest', async () => {
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: FIELDS, sensitiveTests: [] } })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, { ...ADDED_NULLS, respiratoryRate: 18 }) })
    renderChecks()
    await waitFor(() => expect(box(/Breathing rate/)).toBeTruthy())
    expect(within(checks()).getByText(BREATHING_HINT)).toBeTruthy()
    expect(within(checks()).getByText(SPO2_HINT)).toBeTruthy()
    for (const group of ['Cholesterol', 'Haemoglobin or PCV', 'Urine test (dipstick)']) expect(within(checks()).getByRole('group', { name: group })).toBeTruthy()
    for (const name of [/Blood sugar meter showed LO or HI/, /Cholesterol meter showed LO or HI/, /Haemoglobin meter showed LO or HI/]) {
      expect(within(checks()).getByRole('combobox', { name })).toBeTruthy()
    }
    expect(box(/Breathing rate/).inputMode).toBe('numeric')
    expect(box(/Haemoglobin/).inputMode).toBe('decimal')
    type(/Breathing rate/, '18')
    type(/Oxygen level/, '97')
    type(/Haemoglobin/, '12.5')
    type(/PCV/, '38')
    type(/Cholesterol reading/, '5.2')
    choose(/Cholesterol unit/, 'mmol/L')
    choose(/Urine protein/, 'trace')
    choose(/Urine glucose/, 'negative')
    expect(within(checks()).queryByText(SEE_CLINICIAN)).toBeNull()
    await press(saveChecks())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toEqual({ ...NULLS, ...ADDED_NULLS, respiratoryRate: 18, spo2Percent: 97, haemoglobinGDl: 12.5,
      pcvPercent: 38, urineProtein: 'trace', urineGlucose: 'negative', cholesterolValue: 5.2, cholesterolUnit: 'mmol/L' })
    // What Outreach offers is remembered for the session, for "No signal" mode's facts: never the sensitive tests.
    expect(outreachServed().screeningFields).toEqual(FIELDS)
  })

  it('draws only the fields offered, and takes a field a saved screening carries as offered', async () => {
    api.outreachScreening.mockResolvedValue({ screening: saved(2, { respiratoryRate: 22 }), offers: { fields: ['spo2Percent', 'somethingNew'] } })
    renderChecks()
    await waitFor(() => expect(box(/Breathing rate/).value).toBe('22'))
    expect(box(/Oxygen level/)).toBeTruthy()
    expect(within(checks()).queryByRole('textbox', { name: /PCV/ })).toBeNull()
  })

  it('prompts by the person’s age and sex, at two levels: 30 breaths a minute is usual at 3, a referral today for an adult', async () => {
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: FIELDS } })
    const { unmount } = renderChecks({ ageYears: 3 })
    await waitFor(() => expect(box(/Breathing rate/)).toBeTruthy())
    type(/Breathing rate/, '30')
    expect(within(checks()).queryByText(SEE_CLINICIAN)).toBeNull()
    type(/Breathing rate/, '40')
    expect(within(checks()).getByText(SEE_CLINICIAN)).toBeTruthy()
    expect(within(checks()).getByText(FINDING_TEXT.breathing)).toBeTruthy()
    expect(within(checks()).queryByText(REFER_TODAY)).toBeNull()
    unmount()
    renderChecks({ ageYears: 30, sex: 'female' })
    await waitFor(() => expect(box(/Breathing rate/)).toBeTruthy())
    type(/Breathing rate/, '30')
    expect(within(checks()).getByText(REFER_TODAY)).toBeTruthy()
    expect(within(checks()).getByText(FINDING_TEXT.breathingRefer)).toBeTruthy()
    type(/Breathing rate/, '22')
    expect(within(checks()).queryByText(REFER_TODAY)).toBeNull()
    expect(within(checks()).getByText(SEE_CLINICIAN)).toBeTruthy()
    type(/Breathing rate/, '16')
    choose(/Urine protein/, 'plus1')
    expect(within(checks()).getByText(FINDING_TEXT.urineProtein)).toBeTruthy()
    // With blood pressure 140/90 or more, in a woman who could be pregnant: refer today (possible pre-eclampsia).
    type(/top number/, '150')
    type(/bottom number/, '95')
    expect(within(checks()).getByText(REFER_TODAY)).toBeTruthy()
    expect(within(checks()).getByText(FINDING_TEXT.preEclampsia)).toBeTruthy()
  })

  it('refuses one out of range by name, and Save anyway leaves it out', async () => {
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { ...ADDED_NULLS, pulseBpm: 70, spo2Percent: 96 }), offers: { fields: FIELDS } })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(2, { ...ADDED_NULLS, pulseBpm: 74, spo2Percent: 96 }) })
    renderChecks()
    await waitFor(() => expect(box(/Oxygen level/).value).toBe('96'))
    type(/^Pulse/, '74')
    type(/Oxygen level/, '45')
    await press(saveChecks())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ pulseBpm: 74, spo2Percent: 96 })
    expect(await within(checks()).findByText(/Health checks saved, except oxygen level/)).toBeTruthy()
    expect(within(checks()).getByText('Enter an oxygen level from 50 to 100 %, in whole numbers.')).toBeTruthy()
  })

  it('says not to write sensitive results in Main complaint, Outcome or advice, or Referred to, and has no genotype choice', async () => {
    renderChecks()
    await waitFor(() => expect(saveChecks()).toBeTruthy())
    expect(within(checks()).getByText('In their words. Up to 200 characters. Don’t write test results like HIV, hepatitis or genotype here.')).toBeTruthy()
    expect(within(checks()).getByText('Up to 500 characters. Don’t write test results like HIV, hepatitis or genotype here.')).toBeTruthy()
    choose(/^Referred$/, 'yes')
    expect(within(checks()).getByText('The hospital, clinic or service. Don’t write test results like HIV, hepatitis or genotype here.')).toBeTruthy()
    expect(within(checks()).queryByRole('combobox', { name: /Genotype/ })).toBeNull()
  })

  it('with no signal, at a registration still on this device, shows the fields Outreach offered when last read', async () => {
    noteScreeningOffers(['respiratoryRate'])
    const store: HealthChecksStore = memoryChecksStore()
    setOutreachChecksStore(store)
    renderDept(<PendingHealthChecksPage facilityId={GROUP_ID} accountId="staff-demo-1" knownFields={['spo2Percent']}
      registration={{ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', name: 'Ada Bello', ageYears: 40 }} onBack={() => undefined} />)
    // "No signal" mode's facts win over the session's memory.
    await waitFor(() => expect(box(/Oxygen level/)).toBeTruthy())
    expect(within(checks()).queryByRole('textbox', { name: /Breathing rate/ })).toBeNull()
    type(/Oxygen level/, '98')
    await press(saveChecks())
    await waitFor(async () => expect(await store.list()).toHaveLength(1))
    const [entry] = await store.list()
    expect(entry!.input).toEqual({ ...NULLS, spo2Percent: 98 })
  })
})

describe('Sensitive tests', () => {
  const region = () => screen.getByRole('region', { name: 'Sensitive tests' })
  const pick = (name: RegExp | string, value: string) => fireEvent.change(within(region()).getByRole('combobox', { name }), { target: { value } })
  const write = (name: RegExp | string, value: string) => fireEvent.change(within(region()).getByRole('textbox', { name }), { target: { value } })
  const test = (label: string) => within(region()).getByRole('group', { name: label })
  /** A test's result: named by its test, so a screen reader moving between controls hears which (review nit). */
  const resultBox = (label: string) => within(test(label)).getByRole('combobox', { name: `${label} result` }) as HTMLSelectElement
  const result = (label: string, value: string) => fireEvent.change(resultBox(label), { target: { value } })
  const tickIn = (label: string, name: RegExp | string) => act(() => { fireEvent.click(within(test(label)).getByRole('checkbox', { name })) })
  const saveResults = () => within(region()).getByRole('button', { name: 'Save results' })
  const sentTests = (call = 0) => (api.saveOutreachSensitiveTests.mock.calls[call]![2] as { test: string }[]).map(({ test }) => test)
  const offering = (tests: string[]) => api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [], sensitiveTests: tests } })
  /** Who tested and counselled (an answer for an HIV, syphilis, hepatitis B or C result; no "trained" tick since 17 Dec 2026). */
  const counsel = async () => {
    write(/Tested and counselled by/, ' Demo   Counsellor ')
  }

  it('is not on the page with every test switched off, or without outreach.sensitive-test.read', async () => {
    session.permissions = ['outreach.registration.read', 'outreach.registration.write', READ, WRITE]
    offering([])
    const first = renderChecks()
    await waitFor(() => expect(saveChecks()).toBeTruthy())
    expect(screen.queryByRole('region', { name: 'Sensitive tests' })).toBeNull()
    first.unmount()
    session.permissions = ['outreach.registration.read', 'outreach.registration.write']
    offering(['hiv', 'hbsag'])
    renderChecks()
    await waitFor(() => expect(saveChecks()).toBeTruthy())
    expect(screen.queryByRole('region', { name: 'Sensitive tests' })).toBeNull()
    expect(api.outreachSensitiveTests).not.toHaveBeenCalled()
  })

  it('draws only the tests switched on, a pregnancy test at 10 to 55 unless registered as male, and never says “positive” for a rapid test', async () => {
    session.permissions = [READ, WRITE]
    offering(['hbsag', 'syphilis', 'pregnancy', 'genotype', 'mystery'])
    const first = renderChecks({ sex: 'male' })
    await waitFor(() => expect(test('Hepatitis B rapid test (HBsAg)')).toBeTruthy())
    expect(test('Syphilis rapid test')).toBeTruthy()
    expect(test('Genotype')).toBeTruthy()
    expect(within(region()).queryByRole('group', { name: /HIV/ })).toBeNull()
    expect(within(region()).queryByRole('group', { name: /pregnancy/i })).toBeNull()
    expect(within(region()).getByText(SENSITIVE_WHO_SEES, { exact: false })).toBeTruthy()
    expect(RAPID_TEST.map(choice => choice.label).join(' ')).not.toMatch(/positive/i)
    const options = within(resultBox('Syphilis rapid test')).getAllByRole('option').map(option => option.textContent)
    expect(options).toEqual(['Not recorded', 'Non-reactive', 'Reactive', 'Invalid (no control line)', 'Not done'])
    const genotypes = within(resultBox('Genotype')).getAllByRole('option').map(option => option.textContent)
    expect(genotypes).toEqual(['Not recorded', 'AA', 'AS', 'AC', 'SS', 'SC', 'CC', 'Invalid', 'Not done'])
    first.unmount()
    // A sex not known (the registration's default, never changed later) is offered one too (owner, 17 Dec 2026).
    const second = renderChecks({ sex: 'unknown' })
    await waitFor(() => expect(test('Urine pregnancy test')).toBeTruthy())
    second.unmount()
    renderChecks({ sex: 'female' })
    await waitFor(() => expect(test('Urine pregnancy test')).toBeTruthy())
    // At ages 10 to 55 only (the clinical lead's final check of #399); an age not known is offered one.
    expect(pregnancyTestOffered({ sex: 'female', ageYears: 10 })).toBe(true)
    expect(pregnancyTestOffered({ sex: 'female', ageYears: 55 })).toBe(true)
    expect(pregnancyTestOffered({ sex: 'female', ageYears: 9 })).toBe(false)
    expect(pregnancyTestOffered({ sex: 'female', ageYears: 56 })).toBe(false)
    expect(pregnancyTestOffered({ sex: 'female' })).toBe(true)
    expect(pregnancyTestOffered({ ageYears: 30 })).toBe(true)
    expect(pregnancyTestOffered({ sex: 'male', ageYears: 30 })).toBe(false)
  })

  it('asks for nothing before saving (owner, 17 Dec 2026): a result alone saves, with every prompt and its advice still shown', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv', 'hbsag', 'anti_hcv', 'anti_hav_igm', 'syphilis', 'pregnancy', 'genotype'])
    api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('hiv', { result: 'reactive' })]))
    renderChecks()
    await waitFor(() => expect(test('HIV rapid test')).toBeTruthy())
    // The notice, to read to them first, names the tests offered.
    expect(within(region()).getByText(/We can test you today for HIV, hepatitis B, hepatitis C, hepatitis A, syphilis, pregnancy and your genotype \(sickle cell\)\./)).toBeTruthy()
    await press(saveResults())
    expect(within(region()).getByText(SENSITIVE_NOTHING)).toBeTruthy()
    result('HIV rapid test', 'reactive')
    expect(within(test('HIV rapid test')).getByText(SENSITIVE_HINTS.hivReactive)).toBeTruthy()
    result('Hepatitis A rapid test (IgM)', 'reactive')
    expect(within(test('Hepatitis A rapid test (IgM)')).getByText('See a clinician today (recent hepatitis A infection).')).toBeTruthy()
    expect(within(test('Hepatitis A rapid test (IgM)')).queryByText(SENSITIVE_HINTS.confirm)).toBeNull()
    result('Genotype', 'SS')
    expect(within(test('Genotype')).getByText('Refer to a sickle cell clinic.')).toBeTruthy()
    expect(within(test('Genotype')).getByText(SENSITIVE_HINTS.genotypeScreening)).toBeTruthy()
    result('Hepatitis B rapid test (HBsAg)', 'not_done')
    // The prompts are all shown: pre-test counselling, and a reactive result's follow-up.
    for (const name of ['Pre-test counselling given', 'Result given to them in person', 'Post-test counselling given']) {
      expect(within(test('HIV rapid test')).getByRole('checkbox', { name })).toBeTruthy()
    }
    expect(within(test('HIV rapid test')).getByRole('textbox', { name: /Referred to/ })).toBeTruthy()
    // No agreement a test (the registration's covers them: owner, 17 Dec 2026), and no "trained" tick.
    expect(within(region()).queryByRole('checkbox', { name: /agreed/i })).toBeNull()
    expect(within(region()).queryByRole('checkbox', { name: /trained/i })).toBeNull()
    expect(within(region()).getByRole('textbox', { name: /Tested and counselled by/ })).toBeTruthy()
    // No label says "optional".
    expect(region().textContent).not.toMatch(/optional/i)
    await press(saveResults())
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    const [facility, caseId, body, how] = api.saveOutreachSensitiveTests.mock.calls[0]!
    expect([facility, caseId]).toEqual([GROUP_ID, CASE_ID])
    const none = { consented: false, consentMethod: null, guardianName: null, consentNoticeVersion: null, testerName: null, repeatedAfterInvalid: false,
      counsellorName: null }
    expect(body).toEqual([
      { ...none, test: 'hiv', result: 'reactive', hivPretestCounselled: false, resultGivenInPerson: false, posttestCounselled: false, referredTo: null },
      { ...none, test: 'hbsag', result: 'not_done', hivPretestCounselled: null, resultGivenInPerson: null, posttestCounselled: null, referredTo: null },
      { ...none, test: 'anti_hav_igm', result: 'reactive', hivPretestCounselled: null, resultGivenInPerson: false, posttestCounselled: false, referredTo: null },
      { ...none, test: 'genotype', result: 'SS', hivPretestCounselled: null, resultGivenInPerson: null, posttestCounselled: null, referredTo: null },
    ])
    // The "trained" tick is never sent.
    for (const entry of body) expect(entry).not.toHaveProperty('testerTrained')
    expect(how.version).toBeNull()
    expect(how.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(await within(region()).findByText(SENSITIVE_SAVED)).toBeTruthy()
    // A screening save never carries them.
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it('sends what is answered: who agreed (with the notice’s version), the tester, who tested and counselled, the ticks and where referred', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv', 'genotype'])
    api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('hiv', { result: 'reactive' })]))
    renderChecks()
    await waitFor(() => expect(test('HIV rapid test')).toBeTruthy())
    result('HIV rapid test', 'reactive')
    result('Genotype', 'AS')
    await tickIn('HIV rapid test', 'Pre-test counselling given')
    await tickIn('HIV rapid test', 'Result given to them in person')
    await tickIn('HIV rapid test', 'Post-test counselling given')
    fireEvent.change(within(test('HIV rapid test')).getByRole('textbox', { name: /Referred to/ }), { target: { value: 'Demo ART clinic' } })
    write(/Tested by/, '  Demo   Tester ')
    await counsel()
    pick(/Who agreed/, 'self')
    await press(saveResults())
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    const agreed = { consented: true, consentMethod: 'self', guardianName: null, consentNoticeVersion: SENSITIVE_TEST_NOTICE_VERSION, testerName: 'Demo Tester',
      repeatedAfterInvalid: false }
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([
      { ...agreed, test: 'hiv', result: 'reactive', hivPretestCounselled: true, resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo ART clinic',
        counsellorName: 'Demo Counsellor' },
      // Tests other than HIV, syphilis and hepatitis B and C: no one named as tested and counselled.
      { ...agreed, test: 'genotype', result: 'AS', hivPretestCounselled: null, resultGivenInPerson: null, posttestCounselled: null, referredTo: null, counsellorName: null },
    ])
    expect(SENSITIVE_TEST_NOTICE_VERSION).toBe('outreach-sensitive-notice-2026-12-17c')
  })

  it('under the age of consent (18), offers only a parent or legal guardian, and says a pregnancy or STI result follows the safeguarding policy', async () => {
    session.permissions = [READ, WRITE]
    offering(['pregnancy', 'syphilis'])
    api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('pregnancy', { result: 'positive' })]))
    renderChecks({ ageYears: 16, sex: 'female' })
    await waitFor(() => expect(test('Urine pregnancy test')).toBeTruthy())
    result('Urine pregnancy test', 'positive')
    expect(within(test('Urine pregnancy test')).getByText(SENSITIVE_HINTS.pregnancyPositive)).toBeTruthy()
    expect(within(test('Urine pregnancy test')).getByText(SAFEGUARDING_TEXT)).toBeTruthy()
    result('Syphilis rapid test', 'reactive')
    // Pregnant in this record (the clinical lead's final check of #399): her line leads, with no confirmation line.
    const syphilisHints = within(test('Syphilis rapid test')).getAllByRole('listitem').map(item => item.textContent)
    expect(syphilisHints.slice(0, 2)).toEqual([SENSITIVE_HINTS.syphilisPregnant, SENSITIVE_HINTS.syphilisReactive])
    expect(syphilisHints).not.toContain(SENSITIVE_HINTS.confirm)
    result('Syphilis rapid test', 'not_done')
    // A parent or legal guardian only, no "mature minor" exception; with none there, an adolescent-friendly service.
    expect(within(region()).getByText(`${SENSITIVE_MINOR_CONSENT} ${SENSITIVE_MINOR_REFER}`)).toBeTruthy()
    // Ends with the clinical lead's own sentence (sign-off, 17 Dec 2026), word for word.
    expect(SENSITIVE_MINOR_REFER).toBe('If no parent or legal guardian is here, don’t test them. Refer to an adolescent-friendly testing service.')
    expect(SENSITIVE_MINOR_CONSENT).toBe('They are under 18: their parent or legal guardian agrees for them. A caregiver who isn’t their legal guardian can’t agree.')
    const who = within(region()).getByRole('combobox', { name: /Who agreed/ })
    expect(within(who).getAllByRole('option').map(option => option.textContent)).toEqual(['Not recorded', 'Their parent or legal guardian agreed'])
    expect(within(region()).queryByText(/mature minor/i)).toBeNull()
    // Nothing more is needed to save: the guardian's name is an answer too.
    pick(/Who agreed/, 'guardian')
    await press(saveResults())
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([
      expect.objectContaining({ test: 'syphilis', result: 'not_done', consented: false, consentMethod: null, guardianName: null }),
      expect.objectContaining({ test: 'pregnancy', result: 'positive', consented: true, consentMethod: 'guardian', guardianName: null }),
    ])
    expect(await within(region()).findByText(SENSITIVE_SAVED)).toBeTruthy()
    result('Urine pregnancy test', 'negative')
    pick(/Who agreed/, 'guardian')
    write(/Parent or legal guardian’s name/, 'Demo Guardian')
    await press(saveResults())
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachSensitiveTests.mock.calls[1]![2]).toEqual([
      expect.objectContaining({ test: 'pregnancy', result: 'negative', consentMethod: 'guardian', guardianName: 'Demo Guardian' }),
    ])
  })

  it('says what each result means, in the clinical lead’s words', () => {
    expect(sensitiveHints('hiv', 'invalid', false)).toEqual([SENSITIVE_HINTS.invalid])
    expect(sensitiveHints('hiv', 'invalid', true)).toEqual(['Invalid twice: refer for a lab test.'])
    expect(sensitiveHints('hiv', 'non_reactive', false)).toEqual([SENSITIVE_HINTS.hivNonReactive])
    expect(sensitiveHints('hbsag', 'non_reactive', false)).toEqual(['Advise hepatitis B vaccination.'])
    expect(sensitiveHints('hbsag', 'reactive', false)).toEqual([SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.hbsagReactive])
    expect(sensitiveHints('anti_hcv', 'reactive', false)).toEqual([SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.hcvReactive])
    expect(sensitiveHints('anti_hav_igm', 'reactive', false)).toEqual(['See a clinician today (recent hepatitis A infection).'])
    expect(sensitiveHints('syphilis', 'reactive', false, { sex: 'male' })).toEqual([SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.syphilisReactive])
    expect(sensitiveHints('syphilis', 'reactive', false, { sex: 'female' })).toEqual([SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.syphilisMaybePregnant, SENSITIVE_HINTS.syphilisReactive])
    // The clinical lead's final check of #399: pregnant, her line leads and the confirmation line goes; a woman with a
    // negative pregnancy result has a pregnancy result, so no "if she is pregnant" line.
    expect(sensitiveHints('syphilis', 'reactive', false, { sex: 'female', pregnant: true, pregnancyResult: true }))
      .toEqual([SENSITIVE_HINTS.syphilisPregnant, SENSITIVE_HINTS.syphilisReactive])
    expect(sensitiveHints('syphilis', 'reactive', false, { pregnant: true, pregnancyResult: true })).toEqual([SENSITIVE_HINTS.syphilisPregnant, SENSITIVE_HINTS.syphilisReactive])
    expect(sensitiveHints('syphilis', 'reactive', false, { sex: 'female', pregnancyResult: true })).toEqual([SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.syphilisReactive])
    expect(SENSITIVE_HINTS.syphilisPregnant).toBe('She is pregnant: treat today or refer to antenatal care today. Don’t wait for a confirmation test.')
    expect(SENSITIVE_HINTS.syphilisMaybePregnant).toBe('If she is pregnant or says she is: treat today or refer to antenatal care today. Don’t wait for a confirmation test.')
    // HIV reactive under 2 years: early infant diagnosis, never more rapid tests; elsewhere "a trained HTS provider confirms it".
    for (const ageYears of [0, 1]) expect(sensitiveHints('hiv', 'reactive', false, { ageYears })).toEqual([SENSITIVE_HINTS.hivInfant, SAFEGUARDING_TEXT])
    expect(SENSITIVE_HINTS.hivInfant).toBe('Under 2 years, a reactive rapid test can be the mother’s antibodies: don’t confirm it with more rapid tests. Refer today for early infant diagnosis (an HIV PCR test).')
    expect(sensitiveHints('hiv', 'reactive', false, { ageYears: 2 })).toEqual([SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.hivReactive, SAFEGUARDING_TEXT])
    expect(sensitiveHints('hiv', 'reactive', false)).toEqual([SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.hivReactive])
    expect(SENSITIVE_HINTS.hivReactive).toMatch(/A trained HTS provider confirms it/)
    // Genotype (the clinical lead's sign-off): advice by result, always that it is a screening result, and at age 0 the infant note.
    const screening = SENSITIVE_HINTS.genotypeScreening
    expect(screening).toBe('An outreach genotype is a screening result. SS and SC are confirmed at the clinic. AS and AC need a lab test (electrophoresis or HPLC) before anyone relies on them, for example for a partner’s choice.')
    expect(sensitiveHints('genotype', 'AS', false)).toEqual(['Carrier: give genetic counselling advice.', screening])
    expect(sensitiveHints('genotype', 'AC', false)).toEqual(['Carrier: give genetic counselling advice.', screening])
    expect(sensitiveHints('genotype', 'SS', false)).toEqual(['Refer to a sickle cell clinic.', screening])
    expect(sensitiveHints('genotype', 'SC', false)).toEqual(['Refer to a sickle cell clinic.', screening])
    expect(sensitiveHints('genotype', 'CC', false)).toEqual([
      'See a clinician: haemoglobin C disease (not sickle cell, but it can cause anaemia). Give genetic counselling advice too.', screening])
    expect(sensitiveHints('genotype', 'AA', false)).toEqual([screening])
    expect(sensitiveHints('genotype', 'AA', false, { ageYears: 0 })).toEqual([screening, 'Under 6 months a result can mislead: repeat after 6 months or confirm at the clinic.'])
    expect(sensitiveHints('genotype', 'SS', false, { ageYears: 1 })).not.toContain(SENSITIVE_HINTS.genotypeInfant)
    expect(sensitiveHints('genotype', 'not_done', false, { ageYears: 0 })).toEqual([])
    expect(sensitiveHints('genotype', 'invalid', false)).toEqual([SENSITIVE_HINTS.invalid])
    expect(Object.values(SENSITIVE_HINTS).join(' ')).not.toMatch(/to confirm/)
    expect(sensitiveHints('hiv', 'reactive', false, { ageYears: 17 })).toContain(SAFEGUARDING_TEXT)
    expect(sensitiveHints('anti_hav_igm', 'reactive', false, { ageYears: 17 })).not.toContain(SAFEGUARDING_TEXT)
    expect(SENSITIVE_HINTS.pregnancyPositive).toMatch(/pain or bleeding.*same day/)
  })

  it('saves again on the version read, sending a saved result unchanged and leaving out a test switched off since', async () => {
    session.permissions = [READ, WRITE]
    offering(['hbsag'])
    const hiv = row('hiv', { result: 'non_reactive' })
    const hbsag = row('hbsag', { result: 'not_done', consented: false, consentMethod: null, consentNoticeVersion: null, testerName: 'Other Tester' })
    api.outreachSensitiveTests.mockResolvedValue(savedSensitive(3, [hiv, hbsag]))
    api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(4, [hiv, row('hbsag', {})]))
    renderChecks()
    await waitFor(() => expect(resultBox('Hepatitis B rapid test (HBsAg)').value).toBe('not_done'))
    // A result Health ID holds can't be removed, only changed; the HIV result (switched off here since) is listed, read only.
    expect(within(resultBox('Hepatitis B rapid test (HBsAg)')).queryByRole('option', { name: 'Not recorded' })).toBeNull()
    expect(within(region()).getByText(/Recorded earlier/)).toBeTruthy()
    await press(saveResults())
    expect(within(region()).getByText(SENSITIVE_UNCHANGED)).toBeTruthy()
    result('Hepatitis B rapid test (HBsAg)', 'non_reactive')
    write(/Tested by/, 'Demo Tester')
    await counsel()
    pick(/Who agreed/, 'self')
    await press(saveResults())
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    const [, , body, how] = api.saveOutreachSensitiveTests.mock.calls[0]!
    expect(body).toEqual([expect.objectContaining({ test: 'hbsag', result: 'non_reactive', testerName: 'Demo Tester', consentMethod: 'self',
      counsellorName: 'Demo Counsellor' })])
    expect(how.version).toBe(3)
  })

  it('is read only without outreach.sensitive-test.write', async () => {
    session.permissions = [READ]
    offering(['hiv'])
    api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('hiv', { result: 'non_reactive' })]))
    renderChecks()
    await waitFor(() => expect(within(region()).getByText(/HIV rapid test:/)).toBeTruthy())
    expect(within(region()).getByText(/Non-reactive\. Tested by Demo Tester\. Tested and counselled by Demo Counsellor\./)).toBeTruthy()
    expect(within(region()).queryByRole('button', { name: 'Save results' })).toBeNull()
    expect(within(region()).queryByRole('combobox')).toBeNull()
  })

  /** A reactive result saved with its follow-up unfinished, as an Outreach with "Follow-up needed" answers it (hid-system#447). */
  const unfinished = (test: string, values: Record<string, unknown> = {}) => row(test, { result: 'reactive', followUpNeeded: true,
    followUpMissing: ['resultGivenInPerson', 'posttestCounselled', 'referredTo'], ...values })

  it('marks a saved result “Follow-up not recorded” with what is missing, where Outreach says so, and never blocks the save', async () => {
    session.permissions = [READ, WRITE]
    offering(['syphilis', 'hbsag'])
    api.outreachSensitiveTests.mockResolvedValue(savedSensitive(2, [unfinished('syphilis', { followUpMissing: ['posttestCounselled', 'referredTo'], resultGivenInPerson: true }),
      row('hbsag', { followUpNeeded: false, followUpMissing: [] })]))
    renderChecks()
    await waitFor(() => expect(resultBox('Syphilis rapid test').value).toBe('reactive'))
    expect(within(test('Syphilis rapid test')).getByText('Follow-up not recorded')).toBeTruthy()
    expect(within(test('Syphilis rapid test')).getByText('Still to record: post-test counselling, where they were referred.')).toBeTruthy()
    expect(within(test('Hepatitis B rapid test (HBsAg)')).queryByText('Follow-up not recorded')).toBeNull()
    // Another result still saves with the follow-up left as it is.
    api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(3, [unfinished('syphilis'), row('hbsag', { result: 'invalid', followUpNeeded: false, followUpMissing: [] })]))
    result('Hepatitis B rapid test (HBsAg)', 'invalid')
    await press(saveResults())
    expect(within(region()).getByText(SENSITIVE_SAVED)).toBeTruthy()
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2].map((entry: { test: string }) => entry.test)).toEqual(['hbsag'])
  })

  it('says nothing of a follow-up with an Outreach that doesn’t (before hid-system#447)', async () => {
    session.permissions = [READ, WRITE]
    offering(['syphilis'])
    api.outreachSensitiveTests.mockResolvedValue(savedSensitive(2, [row('syphilis', { result: 'reactive' })]))
    renderChecks()
    await waitFor(() => expect(resultBox('Syphilis rapid test').value).toBe('reactive'))
    expect(within(region()).queryByText('Follow-up not recorded')).toBeNull()
  })

  it('recording a follow-up later keeps who tested, who tested and counselled and who agreed as saved (Outreach replaces the whole result)', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv'])
    const before = unfinished('hiv', { consentMethod: 'guardian', guardianName: 'Demo Guardian', testerTrained: false })
    api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [before]))
    api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(2, [before]))
    renderChecks()
    await waitFor(() => expect(resultBox('HIV rapid test').value).toBe('reactive'))
    await tickIn('HIV rapid test', 'Post-test counselling given')
    await press(saveResults())
    const body = api.saveOutreachSensitiveTests.mock.calls[0]![2]
    expect(body).toEqual([expect.objectContaining({ test: 'hiv', posttestCounselled: true, testerName: 'Demo Tester', counsellorName: 'Demo Counsellor',
      consented: true, consentMethod: 'guardian', guardianName: 'Demo Guardian', consentNoticeVersion: SENSITIVE_TEST_NOTICE_VERSION, hivPretestCounselled: true })])
    // Never what Outreach only answers: it refuses a save that carries it.
    for (const key of ['followUpNeeded', 'followUpMissing', 'recordedAt', 'updatedAt', 'version']) expect(body[0]).not.toHaveProperty(key)
  })

  it('a new result is this save’s own: the earlier tester, counsellor and agreement don’t go with it', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv'])
    api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [unfinished('hiv')]))
    api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(2, [row('hiv', {})]))
    renderChecks()
    await waitFor(() => expect(resultBox('HIV rapid test').value).toBe('reactive'))
    result('HIV rapid test', 'non_reactive')
    await press(saveResults())
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([expect.objectContaining({ test: 'hiv', result: 'non_reactive', testerName: null,
      counsellorName: null, consented: false, consentMethod: null, consentNoticeVersion: null })])
  })

  it('still takes the follow-up of a positive pregnancy test recorded at an age the test is no longer offered at', async () => {
    session.permissions = [READ, WRITE]
    offering(['pregnancy', 'hiv'])
    api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [unfinished('pregnancy', { result: 'positive' })]))
    renderChecks({ ageYears: 56 })
    await waitFor(() => expect(within(test('Urine pregnancy test')).getByRole('checkbox', { name: 'Post-test counselling given' })).toBeTruthy())
  })

  it('leaves out a test switched off while the page was open, so the others still save', async () => {
    session.permissions = [READ, WRITE]
    offering(['syphilis', 'hbsag'])
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'syphilis' } }))
      .mockResolvedValueOnce(savedSensitive(1, [row('hbsag', {})]))
    renderChecks()
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    result('Syphilis rapid test', 'reactive')
    result('Hepatitis B rapid test (HBsAg)', 'non_reactive')
    await press(saveResults())
    // It was never saved, so nobody is said to be on a list; what was typed stays to be copied.
    expect(within(region()).getByText(testOffText('Syphilis rapid test'))).toBeTruthy()
    expect(resultBox('Syphilis rapid test').value).toBe('reactive')
    // The others were saved with the same press.
    expect(sentTests(1)).toEqual(['hbsag'])
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2)
    expect(within(region()).getByText(SENSITIVE_SAVED)).toBeTruthy()
    // It says it isn't saved for as long as it is on screen, whatever else is typed and saved.
    api.saveOutreachSensitiveTests.mockResolvedValueOnce(savedSensitive(2, [row('hbsag', { result: 'reactive' })]))
    result('Hepatitis B rapid test (HBsAg)', 'reactive')
    await press(saveResults())
    expect(sentTests(2)).toEqual(['hbsag'])
    expect(within(test('Syphilis rapid test')).getByText(SENSITIVE_OFF_HERE)).toBeTruthy()
  })

  describe('with results kept on this phone (Health ID Outreach’s own site)', () => {
    const syphilis = 'Syphilis rapid test'
    const hiv = 'HIV rapid test'
    let store: SensitiveStore
    const entry = (code: string, values: Record<string, unknown> = {}) => sensitiveInputOf(row(code, values) as never)
    const keep = (values: Partial<PendingSensitiveTests>) => store.change(() => ({ put: [{
      entryId: 'entry-1', accountId: 'staff-demo-1', facilityId: GROUP_ID, target: { caseId: CASE_ID }, tests: [], idempotencyKey: 'key-1', baseVersion: 1, base: null,
      attempted: false, savedAt: new Date().toISOString(), keptAt: new Date().toISOString(), state: 'clash', ...values,
    } as PendingSensitiveTests], result: undefined }))
    beforeEach(() => {
      session.permissions = [READ, WRITE]
      store = { ...memorySensitiveStore(), durable: true }
      setOutreachSensitiveStore(store)
    })

    it('keeps each test’s own tester, counsellor and agreement: one test’s are never put on another', async () => {
      offering(['hiv', 'syphilis'])
      await keep({ tests: [entry('hiv', { testerName: 'Tester A', counsellorName: 'Counsellor A' }),
        entry('syphilis', { testerName: 'Tester B', counsellorName: 'Counsellor B', consented: false, consentMethod: null, consentNoticeVersion: null })],
      state: 'refused', refusal: SENSITIVE_INVALID, stopped: { hiv: { refusal: SENSITIVE_INVALID }, syphilis: { refusal: SENSITIVE_INVALID } } })
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(null, []))
      api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('hiv', {}), row('syphilis', {})]))
      renderChecks({ keepOffline: true, keepSensitive: true, accountId: 'staff-demo-1' })
      await waitFor(() => expect(resultBox(hiv).value).toBe('non_reactive'))
      // They differ, so neither is shown as the answer for both.
      expect((within(region()).getByRole('textbox', { name: /^Tested by/ }) as HTMLInputElement).value).toBe('')
      await press(saveResults())
      expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([
        expect.objectContaining({ test: 'hiv', testerName: 'Tester A', counsellorName: 'Counsellor A', consented: true, consentMethod: 'self' }),
        expect.objectContaining({ test: 'syphilis', testerName: 'Tester B', counsellorName: 'Counsellor B', consented: false, consentMethod: null, consentNoticeVersion: null }),
      ])
      expect(await store.list()).toEqual([])
      expect(within(region()).getByText(SENSITIVE_SAVED)).toBeTruthy()
      expect(within(region()).queryByText(SENSITIVE_SENT)).toBeNull()
    })

    it.each(['Save results', 'Show their results'])('never takes a result not drawn here (its test switched off) off the phone with “%s”, and says what it is', async (button) => {
      offering(['syphilis'])
      await keep({ tests: [entry('hiv', { result: 'reactive' }), entry('syphilis', { result: 'reactive' })],
        stopped: { hiv: { refusal: SENSITIVE_TEST_OFF }, syphilis: 'clash' } })
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(2, [row('syphilis', { result: 'invalid' })]))
      api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(3, [row('syphilis', { result: 'non_reactive' })]))
      renderChecks({ keepOffline: true, keepSensitive: true, accountId: 'staff-demo-1' })
      await waitFor(() => expect(resultBox(syphilis).value).toBe('reactive'))
      expect(within(region()).getByText(keptOffText('hiv', 'reactive'))).toBeTruthy()
      if (button === 'Save results') result(syphilis, 'non_reactive')
      await press(within(region()).getByRole('button', { name: button }))
      expect(await store.list()).toMatchObject([{ tests: [{ test: 'hiv', result: 'reactive' }], state: 'refused' }])
      expect(within(region()).getByText(keptOffText('hiv', 'reactive'))).toBeTruthy()
      // Nothing drawn here waits to be checked any more.
      expect(within(region()).queryByRole('button', { name: 'Show their results' })).toBeNull()
      expect(within(region()).queryByText(SENSITIVE_SENT)).toBeNull()
    })

    const hbsag = 'Hepatitis B rapid test (HBsAg)'
    const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
    const phone = (extra: Partial<Parameters<typeof HealthChecks>[0]> = {}) => renderChecks({ keepOffline: true, keepSensitive: true, accountId: 'staff-demo-1', ...extra })
    /** A save that takes its time: answered when the test says so. */
    const slowly = () => {
      let settle: { answer: (value: unknown) => void; refuse: (error: unknown) => void } | undefined
      api.saveOutreachSensitiveTests.mockImplementationOnce(() => new Promise((answer, refuse) => { settle = { answer, refuse } }))
      return () => settle!
    }

    it('takes a kept result put back to “Not recorded” off the phone, so it is never sent', async () => {
      offering(['syphilis', 'hbsag'])
      api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
      await keep({ tests: [entry('syphilis', { result: 'reactive' })], state: 'waiting', base: { syphilis: null }, baseVersion: null })
      // Opened with no signal: still waiting.
      api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
      vi.stubGlobal('navigator', { ...navigator, onLine: false })
      try {
        phone()
        await waitFor(() => expect(resultBox(syphilis).value).toBe('reactive'))
        const tried = api.saveOutreachSensitiveTests.mock.calls.length
        await store.change(all => ({ put: all.map(({ previous: _previous, ...one }) => ({ ...one, attempted: false })), result: undefined }))
        result(syphilis, '')
        await press(saveResults())
        expect(await store.list()).toEqual([])
        expect(within(region()).getByText(keptRemovedText([syphilis]))).toBeTruthy()
        expect(resultBox(syphilis).value).toBe('')
        expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(tried)
        // And with another result saved at the same time: only that one is kept.
        result(hbsag, 'non_reactive')
        await press(saveResults())
        expect((await store.list()).map(one => one.tests.map(({ test }) => test))).toEqual([['hbsag']])
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('puts a result right at Health ID when the one put back may have been sent already', async () => {
      offering(['syphilis'])
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('syphilis', { result: 'non_reactive' })]))
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL)
      phone()
      await waitFor(() => expect(resultBox(syphilis).value).toBe('non_reactive'))
      result(syphilis, 'invalid')
      await press(saveResults())
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      // It did land. Put back as it was, it is sent as it was, never left as the slip.
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(2, [row('syphilis', { ...(await store.list())[0]!.tests[0], testerTrained: null })]))
      api.saveOutreachSensitiveTests.mockResolvedValueOnce(savedSensitive(3, [row('syphilis', { result: 'non_reactive' })]))
      result(syphilis, 'non_reactive')
      await press(saveResults())
      expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(3)
      expect(api.saveOutreachSensitiveTests.mock.calls[2]![2]).toEqual([expect.objectContaining({ test: 'syphilis', result: 'non_reactive' })])
      expect(await store.list()).toEqual([])
      // Their own earlier save is not someone else's.
      expect(within(region()).getByText(SENSITIVE_SAVED)).toBeTruthy()
    })

    it.each([
      ['Health ID holds it', () => savedSensitive(1, [row('syphilis', { result: 'reactive' })]), alreadySentText([syphilis]), 'reactive'],
      ['Health ID never got it', () => savedSensitive(null, []), keptRemovedText([syphilis]), ''],
      ['nothing can be read', null, maybeSentText([syphilis]), ''],
    ])('says what became of a first result put back to “Not recorded” after its answer was lost: %s', async (_name, answer, words, shows) => {
      offering(['syphilis'])
      api.outreachSensitiveTests.mockResolvedValueOnce(savedSensitive(null, []))
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL)
      phone()
      await waitFor(() => expect(resultBox(syphilis).value).toBe(''))
      result(syphilis, 'reactive')
      await press(saveResults())
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      if (answer) api.outreachSensitiveTests.mockResolvedValue(answer())
      else api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
      result(syphilis, '')
      await press(saveResults())
      expect(within(region()).getByText(words)).toBeTruthy()
      expect(resultBox(syphilis).value).toBe(shows)
      expect(await store.list()).toEqual([])
      expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    })

    it('who tested and agreed, typed for a new result, never goes on another one still kept here', async () => {
      offering(['hiv', 'syphilis'])
      await keep({ tests: [entry('hiv', { result: 'reactive', testerName: 'Tester A', counsellorName: 'Counsellor A' })], stopped: { hiv: 'clash' } })
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('hiv', { result: 'invalid' })]))
      api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(2, [row('hiv', {}), row('syphilis', {})]))
      phone()
      await waitFor(() => expect(resultBox(hiv).value).toBe('reactive'))
      result(syphilis, 'non_reactive')
      write(/^Tested by/, 'Tester B')
      write(/Tested and counselled by/, 'Counsellor B')
      pick(/Who agreed/, 'guardian')
      write(/legal guardian’s name/, 'Demo Parent')
      await press(saveResults())
      // The one someone else's beat, not touched here, isn't sent with it, and keeps its own names.
      expect(api.saveOutreachSensitiveTests.mock.calls.map(call => call[2])).toEqual([[
        expect.objectContaining({ test: 'syphilis', testerName: 'Tester B', counsellorName: 'Counsellor B', consentMethod: 'guardian', guardianName: 'Demo Parent' }),
      ]])
      expect(await store.list()).toMatchObject([{ state: 'clash', tests: [{ test: 'hiv', testerName: 'Tester A', counsellorName: 'Counsellor A', consentMethod: 'self' }] }])
      expect(within(region()).getByRole('button', { name: 'Show their results' })).toBeTruthy()
    })

    it('keeps what is being typed when the phone sends an earlier result meanwhile', async () => {
      offering(['syphilis', 'hbsag'])
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(null, []))
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL)
      phone()
      await waitFor(() => expect(resultBox(syphilis).value).toBe(''))
      result(syphilis, 'non_reactive')
      write(/^Tested by/, 'Tester A')
      await press(saveResults())
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      // The next test is being typed as the signal comes back and the first goes.
      result(hbsag, 'reactive')
      write(/^Tested by/, 'Tester B')
      api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('syphilis', { testerName: 'Tester A' })]))
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('syphilis', { testerName: 'Tester A' })]))
      await act(async () => { await sendSensitiveNow((await store.list())[0]!.entryId); sensitiveChanged() })
      // The one being typed is named: it wasn't among them.
      await waitFor(() => expect(within(region()).getByText(`${SENSITIVE_SENT} ${notSavedYetText([hbsag])}`)).toBeTruthy())
      expect(within(region()).queryByText(SENSITIVE_KEPT)).toBeNull()
      expect(resultBox(syphilis).value).toBe('non_reactive')
      expect(resultBox(hbsag).value).toBe('reactive')
      expect((within(region()).getByRole('textbox', { name: /^Tested by/ }) as HTMLInputElement).value).toBe('Tester B')
      await press(saveResults())
      expect(sentTests(api.saveOutreachSensitiveTests.mock.calls.length - 1)).toEqual(['hbsag'])
    })

    it('keeps what is being typed for a registration still on the phone when it is sent meanwhile, and saves it to the case it made', async () => {
      session.permissions = []
      renderDept(<PendingHealthChecksPage facilityId={GROUP_ID} accountId="staff-demo-1" knownSensitiveTests={['syphilis', 'hbsag']} keepSensitive
        registration={{ localCommandId: 'cmd-9', temporaryPatientId: 'tmp-9', name: 'Ada Bello', ageYears: 40, sex: 'female' }} onBack={() => undefined} />)
      await waitFor(() => expect(resultBox(syphilis).value).toBe(''))
      result(syphilis, 'non_reactive')
      await press(saveResults())
      expect(within(region()).getByText(SENSITIVE_KEPT_AFTER_REGISTRATION)).toBeTruthy()
      result(hbsag, 'reactive')
      // The registration goes, and its results after it.
      api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('syphilis', {})]))
      api.outreachSensitiveTests.mockResolvedValue({ ...savedSensitive(1, [row('syphilis', {})]), offers: { sensitiveTests: ['syphilis', 'hbsag'] } })
      await act(async () => {
        noteRegistrationSent('cmd-9', CASE_ID)
        await store.change(all => ({ put: all.map(one => ({ ...one, target: { caseId: CASE_ID } })), result: undefined }))
        sensitiveChanged()
      })
      // The one being typed is named: it wasn't among them.
      await waitFor(() => expect(within(region()).getByText(`${SENSITIVE_SENT} ${notSavedYetText([hbsag])}`)).toBeTruthy())
      expect(resultBox(syphilis).value).toBe('non_reactive')
      expect(resultBox(hbsag).value).toBe('reactive')
      await press(saveResults())
      const last = api.saveOutreachSensitiveTests.mock.calls.length - 1
      expect(api.saveOutreachSensitiveTests.mock.calls[last]!.slice(0, 2)).toEqual([GROUP_ID, CASE_ID])
      expect(sentTests(last)).toEqual(['hbsag'])
    })

    it('“Show their results” takes only the results someone else’s beat off the phone, and keeps what is typed for another test', async () => {
      offering(['hiv', 'syphilis', 'hbsag'])
      await keep({ tests: [entry('hiv', { result: 'reactive' }), entry('syphilis', { result: 'non_reactive' })], state: 'waiting', stopped: { hiv: 'clash' },
        base: { hiv: null, syphilis: null }, baseVersion: 'unknown' })
      api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(2, [row('hiv', { result: 'invalid' })]))
      phone()
      await waitFor(() => expect(resultBox(hiv).value).toBe('reactive'))
      expect(within(region()).getByText(keptClashText([hiv]))).toBeTruthy()
      result(hbsag, 'non_reactive')
      await press(within(region()).getByRole('button', { name: 'Show their results' }))
      expect(resultBox(hiv).value).toBe('invalid')
      expect(resultBox(syphilis).value).toBe('non_reactive')
      expect(resultBox(hbsag).value).toBe('non_reactive')
      expect(await store.list()).toMatchObject([{ state: 'waiting', tests: [{ test: 'syphilis' }] }])
      expect(within(region()).queryByRole('button', { name: 'Show their results' })).toBeNull()
      expect(within(region()).getByText(SENSITIVE_WAITING)).toBeTruthy()
    })

    it('no longer says a result will be sent once Health ID has refused it', async () => {
      offering(['syphilis'])
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(null, []))
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL)
      phone()
      await waitFor(() => expect(resultBox(syphilis).value).toBe(''))
      result(syphilis, 'non_reactive')
      await press(saveResults())
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(422, 'x', { code: 'VALIDATION_FAILED' }))
      await act(async () => { await sendSensitiveNow((await store.list())[0]!.entryId); sensitiveChanged() })
      await waitFor(() => expect(within(region()).getByText(SENSITIVE_INVALID)).toBeTruthy())
      expect(within(region()).queryByText(SENSITIVE_KEPT)).toBeNull()
      expect(within(region()).queryByText(SENSITIVE_WAITING)).toBeNull()
    })

    it('looks again at what is kept once its own save ends: what the phone did meanwhile is said', async () => {
      offering(['syphilis', 'hbsag'])
      await keep({ tests: [entry('syphilis', {})], state: 'waiting', base: { syphilis: null }, baseVersion: null })
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL)
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(null, []))
      phone()
      await waitFor(() => expect(within(region()).getByText(SENSITIVE_WAITING)).toBeTruthy())
      const pending = slowly()
      result(hbsag, 'non_reactive')
      await press(saveResults())
      // Refused by Health ID while the page's own save was on its way, which then fails.
      await act(async () => {
        await store.change(all => ({ put: all.map(one => ({ ...one, state: 'refused' as const, refusal: SENSITIVE_INVALID })), result: undefined }))
        sensitiveChanged()
      })
      await act(async () => { pending().refuse(new HidApiError(500, 'x', { code: 'INTERNAL_ERROR' })) })
      await waitFor(() => expect(within(region()).queryByText(SENSITIVE_WAITING)).toBeNull())
    })

    it('says a kept result wasn’t sent even with every test switched off here since', async () => {
      offering([])
      await keep({ tests: [entry('hiv', { result: 'reactive' })], state: 'refused', refusal: SENSITIVE_TEST_OFF, stopped: { hiv: { refusal: SENSITIVE_TEST_OFF } } })
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(null, []))
      phone()
      expect(await screen.findByText(keptOffText('hiv', 'reactive'))).toBeTruthy()
    })

    it('still says a follow-up isn’t recorded for a test switched off here, when only the others were kept', async () => {
      offering(['syphilis', 'hbsag'])
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [unfinished('syphilis')]))
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'syphilis' } }))
        .mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
      renderChecks({ keepOffline: true, keepSensitive: true, accountId: 'staff-demo-1' })
      await waitFor(() => expect(resultBox(syphilis).value).toBe('reactive'))
      await tickIn(syphilis, 'Post-test counselling given')
      result('Hepatitis B rapid test (HBsAg)', 'non_reactive')
      await press(saveResults())
      await press(saveResults())
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      expect(await store.list()).toMatchObject([{ tests: [{ test: 'hbsag' }] }])
      expect(within(test(syphilis)).getByText('Still to record: result given to them in person, post-test counselling, where they were referred.')).toBeTruthy()
      // What was typed for it is still there to copy.
      expect((within(test(syphilis)).getByRole('checkbox', { name: 'Post-test counselling given' }) as HTMLInputElement).checked).toBe(true)
    })
  })

  it('needs signal: says to record the result on paper, and keeps nothing on this device or in error reports', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv', 'syphilis'])
    const reports = listenForReports()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const openDb = globalThis.indexedDB ? vi.spyOn(globalThis.indexedDB, 'open') : null
    const store = memoryChecksStore()
    setOutreachChecksStore(store)
    const sensitive = memorySensitiveStore()
    setOutreachSensitiveStore(sensitive)
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    // The hospital EHR's site (shared desktops): online only.
    renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male', keepSensitive: false })
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    result('Syphilis rapid test', 'non_reactive')
    write(/Tested by/, 'Demo Tester')
    await counsel()
    pick(/Who agreed/, 'self')
    await press(saveResults())
    expect(await within(region()).findByText(SENSITIVE_NEEDS_SIGNAL)).toBeTruthy()
    expect(SENSITIVE_NEEDS_SIGNAL).toBe('Needs signal. Record this result on paper for now.')
    // Sent again with the same key once there is signal: saved once.
    api.saveOutreachSensitiveTests.mockResolvedValueOnce(savedSensitive(1, [row('syphilis', {})]))
    await press(saveResults())
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachSensitiveTests.mock.calls[1]![3].idempotencyKey).toBe(api.saveOutreachSensitiveTests.mock.calls[0]![3].idempotencyKey)
    const stored = setItem.mock.calls.map(call => call.join(' ')).join('\n')
    expect(stored).not.toMatch(/reactive|syphilis|Demo Tester|sensitive/i)
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/reactive|Demo Tester/)
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/reactive|Demo Tester/)
    expect(await store.list()).toEqual([])
    expect(await sensitive.list()).toEqual([])
    expect(openDb?.mock.calls ?? []).toEqual([])
    expect(reports.sent()).not.toMatch(/reactive|Demo Tester/)
    reports.stop()
  })

  // The clinical lead's words (final check of health#399, fix 6), written out here so a change to them fails.
  const WHO_CAN_SEE = 'Only your outreach team and the nurses and clinicians caring for them can see these results.'
  const KEPT_ON_PHONE = 'With no signal, they are kept on the tester’s phone until they are sent, at most 14 days.'
  it('reads the notice in the clinical lead’s words, the phone sentence only where results can be kept on the phone', () => {
    const paragraphs = (keptOnPhone: boolean) => [
      'We can test you today for HIV, syphilis and hepatitis B. Each test is your choice: we ask you about each one. You can say no to any of them, and saying no does not change any other care you get today.',
      'A rapid test is not a diagnosis. If a result needs another test or care, we tell you in person, and we tell you where to go.',
      'If you are under 18, your parent or legal guardian agrees for you.',
      ['Your results are kept on Health ID Outreach, apart from your other health checks.', WHO_CAN_SEE, ...(keptOnPhone ? [KEPT_ON_PHONE] : []),
        'They are not printed on your slip, sent to you by text or email, or put in any list the team exports.'].join(' '),
    ]
    expect(sensitiveTestNotice(['hiv', 'syphilis', 'hbsag'], false)).toEqual(paragraphs(false))
    expect(sensitiveTestNotice(['hiv', 'syphilis', 'hbsag'])).toEqual(paragraphs(false))
    expect(sensitiveTestNotice(['hiv', 'syphilis', 'hbsag'], true)).toEqual(paragraphs(true))
    expect(SENSITIVE_WHO_SEES).toBe(`${WHO_CAN_SEE} They are not kept on this device, printed on the slip or exported.`)
    expect(SENSITIVE_WHO_SEES_KEPT).toBe(`${WHO_CAN_SEE} ${KEPT_ON_PHONE} They are not printed on the slip or exported.`)
  })

  it('says results are kept on the tester’s phone on Health ID Outreach’s own site, and never on the hospital EHR', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv', 'syphilis'])
    setOutreachChecksStore(memoryChecksStore())
    setOutreachSensitiveStore({ ...memorySensitiveStore(), durable: true })
    const phone = renderChecks({ keepOffline: true, accountId: 'staff-demo-1', keepSensitive: true })
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    expect(region().textContent).toContain(KEPT_ON_PHONE)
    expect(region().textContent).toContain(WHO_CAN_SEE)
    phone.unmount()
    renderChecks({ accountId: 'staff-demo-1' })
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    expect(region().textContent).toContain(WHO_CAN_SEE)
    expect(region().textContent).not.toContain('kept on the tester')
  })

  describe('on Health ID Outreach’s own site (the phones)', () => {
    const fill = async () => {
      result('Syphilis rapid test', 'reactive')
      for (const name of ['Result given to them in person', 'Post-test counselling given']) await tickIn('Syphilis rapid test', name)
      fireEvent.change(within(test('Syphilis rapid test')).getByRole('textbox', { name: /Referred to/ }), { target: { value: 'Demo clinic' } })
      write(/Tested by/, 'Demo Tester')
      await counsel()
      pick(/Who agreed/, 'self')
    }
    const leaks = () => [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].join('\n')
    /** Kept as IndexedDB keeps them: outliving a reload. */
    const durableStore = (): SensitiveStore => ({ ...memorySensitiveStore(), durable: true })

    it('keeps a save with no signal on the phone, in its own store, and sends it when signal returns', async () => {
      session.permissions = [READ, WRITE]
      offering(['hiv', 'syphilis'])
      const reports = listenForReports()
      const checksStore = memoryChecksStore()
      setOutreachChecksStore(checksStore)
      const sensitive: SensitiveStore = durableStore()
      setOutreachSensitiveStore(sensitive)
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
      const first = renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male', keepSensitive: true })
      await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
      expect(within(region()).getByText(SENSITIVE_WHO_SEES_KEPT, { exact: false })).toBeTruthy()
      await fill()
      await press(saveResults())
      expect(await within(region()).findByText(SENSITIVE_KEPT)).toBeTruthy()
      const [kept, ...more] = await sensitive.list()
      expect(more).toEqual([])
      expect(kept).toMatchObject({ accountId: 'staff-demo-1', facilityId: GROUP_ID, target: { caseId: CASE_ID }, state: 'waiting', baseVersion: null })
      // Kept with who tested and counselled, as typed.
      expect(kept!.tests).toEqual([expect.objectContaining({ test: 'syphilis', result: 'reactive', referredTo: 'Demo clinic', counsellorName: 'Demo Counsellor' })])
      // Never mixed into the health checks, web storage or error reports.
      expect(await checksStore.list()).toEqual([])
      expect(leaks()).not.toMatch(/reactive|syphilis|Demo Tester|Demo Counsellor|Demo clinic/i)
      expect(reports.sent()).not.toMatch(/reactive|syphilis|Demo Tester|Demo Counsellor|Demo clinic/i)
      first.unmount()

      // Opened again with signal: sent with the same key (saved once), then read.
      api.saveOutreachSensitiveTests.mockReset()
      api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('syphilis', { result: 'reactive' })]))
      api.outreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('syphilis', { result: 'reactive', resultGivenInPerson: true,
        posttestCounselled: true, referredTo: 'Demo clinic' })]))
      renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male', keepSensitive: true })
      expect(await within(await screen.findByRole('region', { name: 'Sensitive tests' })).findByText(SENSITIVE_SENT)).toBeTruthy()
      expect(api.saveOutreachSensitiveTests.mock.calls[0]![3].idempotencyKey).toBe(kept!.idempotencyKey)
      expect(await sensitive.list()).toEqual([])
      reports.stop()
    })

    it('opened with no signal, draws the tests offered earlier this session and keeps the save; the same account sees it waiting', async () => {
      session.permissions = [READ, WRITE]
      offering(['syphilis'])
      const sensitive = durableStore()
      setOutreachSensitiveStore(sensitive)
      const first = renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male', keepSensitive: true })
      await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
      first.unmount()
      api.outreachScreening.mockRejectedValue(new TypeError('Failed to fetch'))
      api.outreachSensitiveTests.mockRejectedValue(new TypeError('Failed to fetch'))
      const second = renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male', keepSensitive: true })
      await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
      await fill()
      await press(saveResults())
      expect(await within(region()).findByText(SENSITIVE_KEPT)).toBeTruthy()
      // Typed on nothing read: read before it is sent.
      expect((await sensitive.list())[0]).toMatchObject({ baseVersion: 'unknown', base: null })
      expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
      second.unmount()
      renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male', keepSensitive: true })
      await waitFor(() => expect(resultBox('Syphilis rapid test').value).toBe('reactive'))
      expect(within(region()).getByText(SENSITIVE_WAITING)).toBeTruthy()
      // Who tested and counselled comes back from what is kept: not typed again (review nit).
      expect((within(region()).getByRole('textbox', { name: /Tested and counselled by/ }) as HTMLInputElement).value).toBe('Demo Counsellor')
      expect((within(region()).getByRole('textbox', { name: /Tested by/ }) as HTMLInputElement).value).toBe('Demo Tester')
    })

    it('takes results for a registration still on the phone, kept until it is sent', async () => {
      session.permissions = []
      const sensitive = durableStore()
      setOutreachSensitiveStore(sensitive)
      renderDept(<PendingHealthChecksPage facilityId={GROUP_ID} accountId="staff-demo-1" knownSensitiveTests={['syphilis', 'pregnancy']} keepSensitive
        registration={{ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', name: 'Ada Bello', ageYears: 40, sex: 'female' }} onBack={() => undefined} />)
      expect(await screen.findByRole('region', { name: 'Sensitive tests' })).toBeTruthy()
      await waitFor(() => expect(test('Urine pregnancy test')).toBeTruthy())
      await fill()
      await press(saveResults())
      expect(await within(region()).findByText(SENSITIVE_KEPT_AFTER_REGISTRATION)).toBeTruthy()
      expect(SENSITIVE_KEPT_AFTER_REGISTRATION).toBe('Saved on this phone. They are sent after this person’s registration, when there is signal.')
      expect((await sensitive.list())[0]).toMatchObject({ target: { localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2' }, baseVersion: null })
      expect(api.outreachSensitiveTests).not.toHaveBeenCalled()
      expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    })

    it('says why a save was kept, and that it is kept only on this page where the browser can’t keep it (review nit)', async () => {
      session.permissions = [READ, WRITE]
      offering(['syphilis'])
      const sensitive = durableStore()
      setOutreachSensitiveStore(sensitive)
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
      const first = renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male', keepSensitive: true })
      await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
      await fill()
      await press(saveResults())
      // Signal was fine: Health ID couldn't take it just now.
      expect(await within(region()).findByText(SENSITIVE_KEPT_UNAVAILABLE)).toBeTruthy()
      expect(within(region()).queryByText(SENSITIVE_KEPT)).toBeNull()
      first.unmount()
      // A browser that can't keep them after a reload: never promised they outlive the page.
      setOutreachSensitiveStore(memorySensitiveStore())
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
      renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male', keepSensitive: true })
      await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
      await fill()
      await press(saveResults())
      expect(await within(region()).findByText(SENSITIVE_KEPT_PAGE)).toBeTruthy()
      expect(SENSITIVE_KEPT_PAGE).toMatch(/this page only/)
      expect(SENSITIVE_KEPT_PAGE).toMatch(/paper/)
      expect(within(region()).queryByText(SENSITIVE_KEPT)).toBeNull()
    })
  })

  it('opened with no signal, says to record the result on paper', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv'])
    api.outreachSensitiveTests.mockRejectedValue(new TypeError('Failed to fetch'))
    renderChecks()
    expect(await within(await screen.findByRole('region', { name: 'Sensitive tests' })).findByText(SENSITIVE_NEEDS_SIGNAL)).toBeTruthy()
  })

  it('says a role can’t open the results when reading them is refused: nothing was being recorded', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv'])
    api.outreachSensitiveTests.mockRejectedValue(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    renderChecks()
    expect(await within(await screen.findByRole('region', { name: 'Sensitive tests' })).findByText(SENSITIVE_NOT_OPENED)).toBeTruthy()
  })

  it('says plainly when a test was switched off while the page was open', async () => {
    session.permissions = [READ, WRITE]
    offering(['syphilis'])
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'off: syphilis reactive', { code: 'OUTREACH_SENSITIVE_TEST_OFF' }))
    renderChecks()
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    result('Syphilis rapid test', 'non_reactive')
    write(/Tested by/, 'Demo Tester')
    await counsel()
    pick(/Who agreed/, 'self')
    await press(saveResults())
    expect(await within(region()).findByText(SENSITIVE_TEST_OFF)).toBeTruthy()
    expect(within(region()).queryByText(/off: syphilis/)).toBeNull()
  })

  it.each([[412, 'VERSION_CONFLICT'], [409, 'OUTREACH_SENSITIVE_TESTS_EXIST'], [428, 'IF_MATCH_REQUIRED']])(
    'after %s %s, reads theirs and sends only this volunteer’s tests on top, with a new key, and says someone else saved too (owner, 17 Dec 2026)',
    async (status, code) => {
      session.permissions = [READ, WRITE]
      offering(['hiv', 'syphilis', 'genotype'])
      const read = [row('genotype', { result: 'AA' })]
      api.outreachSensitiveTests.mockResolvedValueOnce(savedSensitive(1, read))
      renderChecks()
      await waitFor(() => expect(resultBox('Genotype').value).toBe('AA'))
      result('Syphilis rapid test', 'non_reactive')
      result('HIV rapid test', 'non_reactive')
      write(/Tested by/, 'Demo Tester')
      // Meanwhile another station saved an HIV result (another one) and a genotype this volunteer didn't touch.
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(status, 'x', { code }))
      api.outreachSensitiveTests.mockResolvedValueOnce(savedSensitive(3, [row('genotype', { result: 'AS' }), row('hiv', { result: 'invalid' })]))
      api.saveOutreachSensitiveTests.mockResolvedValueOnce(savedSensitive(4, [row('genotype', { result: 'AS' }), row('hiv', {}), row('syphilis', {})]))
      await press(saveResults())
      await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2))
      const [first, second] = api.saveOutreachSensitiveTests.mock.calls
      expect(first![3].version).toBe(1)
      expect(second![2].map((entry: { test: string }) => entry.test)).toEqual(['hiv', 'syphilis'])
      expect(second![3].version).toBe(3)
      expect(second![3].idempotencyKey).not.toBe(first![3].idempotencyKey)
      // Both changed HIV: this volunteer's result was kept, and the page says so; their genotype stays.
      expect(await within(region()).findByText(sensitiveSavedOverText(['HIV rapid test']))).toBeTruthy()
      expect(sensitiveSavedOverText(['HIV rapid test'])).toBe('Someone else saved results for this person too. Yours are saved with theirs. You both recorded HIV rapid test: yours replaced theirs.')
      expect(resultBox('Genotype').value).toBe('AS')
      expect(within(region()).queryByText(SENSITIVE_CLASH)).toBeNull()
    })

  it('after clashing again and again, keeps the typing and the way to see theirs', async () => {
    session.permissions = [READ, WRITE]
    offering(['syphilis'])
    renderChecks()
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    result('Syphilis rapid test', 'non_reactive')
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    api.outreachSensitiveTests.mockResolvedValue(savedSensitive(2, [row('syphilis', { result: 'invalid' })]))
    await press(saveResults())
    expect(await within(region()).findByText(SENSITIVE_CLASH)).toBeTruthy()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(3)
    expect(resultBox('Syphilis rapid test').value).toBe('non_reactive')
    await press(within(region()).getByRole('button', { name: 'Show their results' }))
    await waitFor(() => expect(resultBox('Syphilis rapid test').value).toBe('invalid'))
  })

  it('is not on a registration still waiting on the hospital EHR’s site', async () => {
    session.permissions = [READ, WRITE]
    noteScreeningOffers([])
    renderDept(<PendingHealthChecksPage facilityId={GROUP_ID} accountId="staff-demo-1"
      registration={{ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', name: 'Ada Bello', ageYears: 40 }} onBack={() => undefined} />)
    await waitFor(() => expect(saveChecks()).toBeTruthy())
    expect(screen.queryByRole('region', { name: 'Sensitive tests' })).toBeNull()
    expect(api.outreachScreening).not.toHaveBeenCalled()
  })

  it('keeps results on the device only on Health ID Outreach’s own site, never the hospital EHR’s or any other (review)', () => {
    expect(sensitiveKeptOnThisSite('outreach.healthidentitydirectory.com')).toBe(true)
    expect(sensitiveKeptOnThisSite('outreach.staging.healthidentitydirectory.com')).toBe(true)
    for (const host of ['ehr.healthidentitydirectory.com', 'ehr.staging.healthidentitydirectory.com', 'lab.healthidentitydirectory.com',
      'healthidentitydirectory.com', 'localhost', '127.0.0.1', '']) expect(sensitiveKeptOnThisSite(host)).toBe(false)
    // This test page's own host is not Outreach's site: the tests below take its default.
    expect(sensitiveKeptOnThisSite()).toBe(false)
  })

  it('by default on a site that isn’t Outreach’s, has no section on a registration still waiting, even with tests known (review)', async () => {
    session.permissions = [READ, WRITE]
    noteScreeningOffers([])
    renderDept(<PendingHealthChecksPage facilityId={GROUP_ID} accountId="staff-demo-1" knownSensitiveTests={['syphilis', 'pregnancy']}
      registration={{ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', name: 'Ada Bello', ageYears: 40, sex: 'female' }} onBack={() => undefined} />)
    await waitFor(() => expect(saveChecks()).toBeTruthy())
    expect(screen.queryByRole('region', { name: 'Sensitive tests' })).toBeNull()
  })

  it('by default on a site that isn’t Outreach’s, a save with no signal opens no IndexedDB and keeps nothing (review)', async () => {
    session.permissions = [READ, WRITE]
    offering(['syphilis'])
    const sensitive = memorySensitiveStore()
    setOutreachSensitiveStore(sensitive)
    const openDb = globalThis.indexedDB ? vi.spyOn(globalThis.indexedDB, 'open') : null
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderChecks({ keepOffline: true, accountId: 'staff-demo-1', sex: 'male' })
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    expect(within(region()).getByText(SENSITIVE_WHO_SEES, { exact: false })).toBeTruthy()
    result('Syphilis rapid test', 'non_reactive')
    write(/Tested by/, 'Demo Tester')
    await counsel()
    pick(/Who agreed/, 'self')
    await press(saveResults())
    expect(await within(region()).findByText(SENSITIVE_NEEDS_SIGNAL)).toBeTruthy()
    expect(await sensitive.list()).toEqual([])
    expect(openDb?.mock.calls ?? []).toEqual([])
  })

  it('is gone when its own read offers no tests, though the screening read offered some (review nit)', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv', 'syphilis'])
    api.outreachSensitiveTests.mockResolvedValue({ ...savedSensitive(null, []), offers: { sensitiveTests: [] } })
    renderChecks()
    await waitFor(() => expect(api.outreachSensitiveTests).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Sensitive tests' })).toBeNull())
    expect(screen.queryByRole('button', { name: 'Save results' })).toBeNull()
  })

  it('saves an HIV, syphilis or hepatitis B or C result with no one named and no tick: trained-tester status is not enforced (owner, 17 Dec 2026)', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv', 'syphilis', 'anti_hcv', 'genotype'])
    api.saveOutreachSensitiveTests.mockResolvedValueOnce(savedSensitive(1, [row('anti_hcv', { counsellorName: null })]))
    renderChecks({ sex: 'male' })
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    // "Tested and counselled by" is still asked wherever such a test is drawn, as an answer; there is no "trained" tick.
    expect(within(region()).getByRole('textbox', { name: /Tested and counselled by/ })).toBeTruthy()
    expect(within(region()).queryByRole('checkbox', { name: /trained/i })).toBeNull()
    expect(region().textContent).not.toMatch(/trained to test/i)
    result('Hepatitis C rapid test (anti-HCV)', 'non_reactive')
    result('HIV rapid test', 'non_reactive')
    await press(saveResults())
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([
      expect.objectContaining({ test: 'hiv', result: 'non_reactive', testerName: null, counsellorName: null, hivPretestCounselled: false }),
      expect.objectContaining({ test: 'anti_hcv', result: 'non_reactive', testerName: null, counsellorName: null }),
    ])
    expect(await within(region()).findByText(SENSITIVE_SAVED)).toBeTruthy()
  })

  it('keeps who tested and counselled to 100 characters (review nit)', async () => {
    session.permissions = [READ, WRITE]
    offering(['syphilis'])
    api.saveOutreachSensitiveTests.mockResolvedValue(savedSensitive(1, [row('syphilis', {})]))
    renderChecks({ sex: 'male' })
    await waitFor(() => expect(test('Syphilis rapid test')).toBeTruthy())
    result('Syphilis rapid test', 'non_reactive')
    write(/Tested by/, 'Demo Tester')
    await counsel()
    pick(/Who agreed/, 'self')
    // Set past the input's maxLength (as a paste or an older browser can): still refused before it is sent.
    write(/Tested and counselled by/, 'C'.repeat(101))
    await press(saveResults())
    await waitFor(() => expect(document.activeElement).toBe(within(region()).getByRole('textbox', { name: /Tested and counselled by/ })))
    expect(within(region()).getByText('Keep the name to 100 characters.')).toBeTruthy()
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    write(/Tested and counselled by/, 'C'.repeat(100))
    await press(saveResults())
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([expect.objectContaining({ test: 'syphilis', counsellorName: 'C'.repeat(100) })])
  })

  it('only OUTREACH_SENSITIVE_TEST_INCOMPLETE lands on a field: another refusal naming one is said in fixed words (review nit)', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv'])
    renderChecks({ sex: 'male' })
    await waitFor(() => expect(test('HIV rapid test')).toBeTruthy())
    result('HIV rapid test', 'non_reactive')
    await tickIn('HIV rapid test', 'Pre-test counselling given')
    write(/Tested by/, 'Demo Tester')
    await counsel()
    pick(/Who agreed/, 'self')
    const refusals = [
      new HidApiError(422, 'x', { code: 'OUTREACH_SENSITIVE_TEST_RESULT_INVALID', details: { test: 'hiv', field: 'testerName' } }),
      new HidApiError(422, 'x', { code: 'VALIDATION_FAILED', details: { test: 'hiv', field: 'counsellorName' } }),
      new HidApiError(422, 'x', { code: 'OUTREACH_SENSITIVE_TEST_RESULT_INVALID', details: { test: 'hiv', field: 'result' } }),
    ]
    for (const [index, refusal] of refusals.entries()) {
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(refusal)
      await press(saveResults())
      await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(index + 1))
      expect(await within(region()).findByText(SENSITIVE_INVALID)).toBeTruthy()
      expect(within(region()).queryByText(SENSITIVE_COUNSELLOR_NEEDED)).toBeNull()
      expect(document.activeElement).not.toBe(within(region()).getByRole('textbox', { name: /Tested and counselled by/ }))
    }
  })

  it('a refusal from an older Outreach naming who tested and counselled is said on that field, which takes focus (422 OUTREACH_SENSITIVE_TEST_INCOMPLETE)', async () => {
    session.permissions = [READ, WRITE]
    offering(['hiv'])
    renderChecks({ sex: 'male' })
    await waitFor(() => expect(test('HIV rapid test')).toBeTruthy())
    result('HIV rapid test', 'non_reactive')
    await tickIn('HIV rapid test', 'Pre-test counselling given')
    write(/Tested by/, 'Demo Tester')
    await counsel()
    pick(/Who agreed/, 'self')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(422, 'Name Demo Counsellor', {
      code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE', details: { test: 'hiv', field: 'counsellorName' } }))
    await press(saveResults())
    await waitFor(() => expect(document.activeElement).toBe(within(region()).getByRole('textbox', { name: /Tested and counselled by/ })))
    expect(within(region()).getByText(SENSITIVE_COUNSELLOR_NEEDED)).toBeTruthy()
    expect(within(region()).queryByText(/Name Demo Counsellor/)).toBeNull()
    // The "trained" tick is not drawn: a refusal naming it is said in fixed words under the form.
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(422, 'x', {
      code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE', details: { test: 'hiv', field: 'testerTrained' } }))
    await press(saveResults())
    expect(await within(region()).findByText(SENSITIVE_INVALID)).toBeTruthy()
    // A test's own field, named with its test.
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(422, 'x', {
      code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE', details: { test: 'hiv', field: 'hivPretestCounselled' } }))
    await press(saveResults())
    await waitFor(() => expect(document.activeElement).toBe(within(test('HIV rapid test')).getByRole('checkbox', { name: 'Pre-test counselling given' })))
    // Naming nothing it draws: fixed words under the form.
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(422, 'x', { code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE' }))
    await press(saveResults())
    expect(await within(region()).findByText(SENSITIVE_INVALID)).toBeTruthy()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(4)
  })
})
