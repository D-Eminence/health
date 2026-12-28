import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { forgetLastReadChecks, HealthChecks } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, sendSensitiveNow, setOutreachChecksStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import {
  alreadySentText, keptOffText, keptRemovedText, maybeSentText, notSavedText, overKeptText, SENSITIVE_CLASH, SENSITIVE_KEPT, SENSITIVE_KEPT_CLASH, SENSITIVE_NEEDS_SIGNAL,
  SENSITIVE_SAVED, SENSITIVE_WAITING, sensitiveSavedOverText, shownNowText, testOffText, theirsStaysText,
} from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import {
  memorySensitiveStore, sensitiveChanged, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

/*
 * Saving sensitive results while other people save for the same person, the signal comes and goes, and the phone sends
 * what it keeps: what ends up in Health ID, what stays on the phone, and what the page says. Each test plays the steps
 * through the page against a stand-in that keeps results the way outreach-api does. Fictional data only.
 */

vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(['outreach.registration.read', 'outreach.registration.write', 'outreach.sensitive-test.read', 'outreach.sensitive-test.write'],
      { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Demo Hospital Outreach', roles: ['clinician'] })),
  }
})
const api = vi.hoisted(() => ({
  outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const CASE_ID = 'case-1'
const ACCOUNT = 'staff-demo-1'
const HIV = 'HIV rapid test'
const HBSAG = 'Hepatitis B rapid test (HBsAg)'
const SYPHILIS = 'Syphilis rapid test'
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })

type Row = { readonly test: string; readonly result: string; readonly testerName: string | null } & Record<string, unknown>
/** What becomes of one request: it never arrives, it is stored and its answer lost, it is refused, or it takes its time. */
type Fate = 'never' | 'lost' | HidApiError | { readonly arrives: Promise<unknown> } | { readonly answers: Promise<unknown> }

/** Health ID as outreach-api keeps these results: one version for the set, a test's row replaced whole, one key saved once. */
const health = {
  version: null as number | null, rows: [] as Row[], keys: new Map<string, unknown>(), offered: [] as string[], signal: true, known: true,
  saves: [] as Fate[], reads: [] as Fate[], sent: [] as string[][],
  set() { return { sensitiveTests: this.version === null ? null : { caseId: CASE_ID, version: this.version, tests: [...this.rows] }, offers: { sensitiveTests: [...this.offered] } } },
  put(tests: readonly Row[]) {
    this.rows = [...this.rows.filter(row => !tests.some(({ test }) => test === row.test)), ...tests.map(row => ({ ...row, updatedAt: '2026-12-17T09:40:00.000Z' }))]
    this.version = (this.version ?? 0) + 1
  },
  /** Someone else saves a result for the same person. */
  other(test: string, result: string, values: Record<string, unknown> = {}) { this.put([typedRow(test, result, { testerName: 'Other Tester', ...values })]) },
  row(test: string) { return this.rows.find(row => row.test === test) },
}
/** A result as this page sends one with nobody named. */
function typedRow(test: string, result: string, values: Record<string, unknown> = {}): Row {
  const followUp = result === 'reactive'
  return { test, result, consented: false, consentMethod: null, guardianName: null, hivPretestCounselled: test === 'hiv' ? false : null, repeatedAfterInvalid: false,
    resultGivenInPerson: followUp ? false : null, posttestCounselled: followUp ? false : null, referredTo: null, testerName: null, counsellorName: null,
    consentNoticeVersion: null, ...values }
}
async function meets(fate: Fate | undefined, arrive: () => unknown) {
  if (!health.signal || fate === 'never') throw NO_SIGNAL
  if (fate instanceof HidApiError) throw fate
  if (fate && typeof fate === 'object' && 'arrives' in fate) await fate.arrives
  const answer = arrive()
  if (fate === 'lost') throw NO_SIGNAL
  if (fate && typeof fate === 'object' && 'answers' in fate) await fate.answers
  return answer
}

let store: SensitiveStore
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(health, { version: null, rows: [], keys: new Map(), offered: ['hiv', 'hbsag', 'syphilis'], signal: true, known: true, saves: [], reads: [], sent: [] })
  forgetOutreachServed()
  forgetLastReadChecks()
  forgetOutreachTab()
  setOutreachChecksStore(memoryChecksStore())
  store = { ...memorySensitiveStore(), durable: true }
  setOutreachSensitiveStore(store)
  // Which tests are switched on is known with no signal too, but for a page opened after a reload (`known` false).
  api.outreachScreening.mockImplementation(async () => {
    if (!health.known) throw NO_SIGNAL
    return { screening: null, offers: { fields: [], sensitiveTests: [...health.offered] } }
  })
  api.outreachSensitiveTests.mockImplementation(() => meets(health.reads.shift(), () => health.set()))
  api.saveOutreachSensitiveTests.mockImplementation((_facility: string, _case: string, tests: Row[], { idempotencyKey, version }: { idempotencyKey: string; version: number | null }) =>
    meets(health.saves.shift(), () => {
      if (health.keys.has(idempotencyKey)) return health.keys.get(idempotencyKey)
      const off = tests.find(({ test }) => !health.offered.includes(test))
      if (off) throw new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: off.test } })
      if (version !== health.version) throw version === null ? new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' }) : new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })
      health.put(tests)
      health.sent.push(tests.map(({ test, result }) => `${test} ${result}`))
      health.keys.set(idempotencyKey, health.set())
      return health.set()
    }))
  sessionStorage.clear()
  localStorage.clear()
})
afterEach(() => { vi.restoreAllMocks(); setOutreachSensitiveStore(null) })

const region = () => screen.getByRole('region', { name: 'Sensitive tests' })
const group = (label: string) => within(region()).getByRole('group', { name: label })
const box = (label: string) => within(group(label)).getByRole('combobox', { name: `${label} result` }) as HTMLSelectElement
const choose = (label: string, value: string) => fireEvent.change(box(label), { target: { value } })
const tick = (label: string, name: string) => fireEvent.click(within(group(label)).getByRole('checkbox', { name }))
const field = (name: RegExp) => within(region()).getByRole('textbox', { name }) as HTMLInputElement
const write = (name: RegExp, value: string) => fireEvent.change(field(name), { target: { value } })
const agreed = () => within(region()).getByRole('combobox', { name: /Who agreed/ }) as HTMLSelectElement
const press = (name: string) => act(async () => { fireEvent.click(within(region()).getByRole('button', { name })) })
const save = async () => {
  await press('Save results')
  await waitFor(() => expect(within(region()).getByRole('button', { name: 'Save results' })).toBeTruthy(), { timeout: 5000 })
}
const says = (text: string) => region().textContent!.includes(text)
const kept = async () => (await store.list()).flatMap(entry => entry.tests.map(({ test, result }) => `${test} ${result}`))
/** The phone's own sending, as it goes by itself once there is signal. */
const phoneSends = () => act(async () => {
  for (const entry of await store.list()) await sendSensitiveNow(entry.entryId)
  sensitiveChanged()
})
/** Opened on Health ID Outreach's own site, where results are kept on the phone; `onHospital`: where nothing is. */
async function open(shows: Record<string, string> = { [HIV]: '' }) {
  const page = renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite ageYears={30} sex="female" keepOffline keepSensitive accountId={ACCOUNT} />)
  await waitFor(() => { expect(region()).toBeTruthy(); for (const [label, value] of Object.entries(shows)) expect(box(label).value).toBe(value) })
  return page
}
async function openOnHospital(shows: Record<string, string> = { [HIV]: '' }) {
  renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite ageYears={30} sex="female" />)
  await waitFor(() => { expect(region()).toBeTruthy(); for (const [label, value] of Object.entries(shows)) expect(box(label).value).toBe(value) })
}
const keep = (values: Partial<PendingSensitiveTests>) => store.change(() => ({ put: [{
  entryId: 'entry-1', accountId: ACCOUNT, facilityId: GROUP_ID, target: { caseId: CASE_ID }, tests: [], idempotencyKey: 'key-1', baseVersion: 'unknown', base: null,
  attempted: false, savedAt: new Date().toISOString(), keptAt: new Date().toISOString(), state: 'waiting', ...values,
} as PendingSensitiveTests], result: undefined }))
const input = (test: string, result: string, values: Record<string, unknown> = {}) => typedRow(test, result, values) as unknown as PendingSensitiveTests['tests'][number]
function gate() {
  let open: () => void = () => undefined
  const wait = new Promise<void>(resolve => { open = resolve })
  return { wait, open: () => act(async () => { open(); await Promise.resolve() }) }
}

describe('someone else saves for the same person', () => {
  it('a save made on the page replaces their different result, and says so', async () => {
    await open()
    health.other('hiv', 'non_reactive')
    choose(HIV, 'reactive')
    await save()
    expect(health.row('hiv')!.result).toBe('reactive')
    expect(says(sensitiveSavedOverText([HIV]))).toBe(true)
  })

  it.each(['never', 'lost'] as const)('a save that met their result and then got no answer (%s) is never sent over it by the phone', async (fate) => {
    await open()
    health.other('hiv', 'non_reactive')
    choose(HIV, 'reactive')
    health.saves = [new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' }), fate]
    await save()
    expect(says(overKeptText([HIV]))).toBe(true)
    expect(await kept()).toEqual(['hiv reactive'])
    await phoneSends()
    // Never arrived: theirs stays, and this one is stopped, to be checked. Arrived: done.
    await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH)).toBe(fate === 'never'))
    expect(health.row('hiv')!.result).toBe(fate === 'never' ? 'non_reactive' : 'reactive')
    expect(await kept()).toEqual(fate === 'never' ? ['hiv reactive'] : [])
  })

  it('their result, read in the background while one is being typed, is replaced only with it said', async () => {
    await keep({ tests: [input('hbsag', 'non_reactive')], base: { hbsag: null } })
    health.signal = false
    await open({ [HBSAG]: 'non_reactive' })
    choose(HIV, 'reactive')
    health.signal = true
    health.other('hiv', 'non_reactive')
    await phoneSends()
    await waitFor(() => expect(within(region()).queryByText(/Last saved/)).toBeTruthy())
    expect(box(HIV).value).toBe('reactive')
    await save()
    expect(health.row('hiv')!.result).toBe('reactive')
    expect(says(sensitiveSavedOverText([HIV]))).toBe(true)
  })

  it.each([true, false])('saving another test never releases or sends a kept result theirs has beaten (signal: %s)', async (signal) => {
    health.other('hiv', 'non_reactive')
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null }, stopped: { hiv: 'clash' }, state: 'clash' })
    await open({ [HIV]: 'reactive' })
    health.signal = signal
    choose(SYPHILIS, 'non_reactive')
    await save()
    health.signal = true
    await phoneSends()
    expect(health.sent).toEqual([['syphilis non_reactive']])
    expect(health.row('hiv')!.testerName).toBe('Other Tester')
    expect(await kept()).toEqual(['hiv reactive'])
    expect(says(SENSITIVE_KEPT_CLASH)).toBe(true)
  })

  it('a kept result typed on nothing read is said to differ from theirs as soon as they are read, and isn’t sent with another', async () => {
    health.other('hiv', 'reactive')
    await keep({ tests: [input('hiv', 'non_reactive')] })
    health.reads = ['never']
    await open({ [HIV]: 'non_reactive' })
    expect(says(SENSITIVE_KEPT_CLASH)).toBe(true)
    choose(SYPHILIS, 'non_reactive')
    await save()
    expect(health.sent).toEqual([['syphilis non_reactive']])
    expect(health.row('hiv')!.result).toBe('reactive')
  })

  it('“Show their results” takes off only what someone else recorded otherwise: the rest an earlier version of the site stopped are sent', async () => {
    health.other('hiv', 'non_reactive')
    await keep({ tests: [input('hiv', 'reactive'), input('syphilis', 'reactive')], base: { hiv: null, syphilis: null }, baseVersion: null, state: 'clash' })
    health.saves = ['never']
    await open({ [HIV]: 'reactive', [SYPHILIS]: 'reactive' })
    const button = within(region()).getByRole('button', { name: 'Show their results' })
    button.focus()
    await press('Show their results')
    expect(box(HIV).value).toBe('non_reactive')
    expect(says(shownNowText([HIV]))).toBe(true)
    // The button has gone: the result it changed takes the focus.
    await waitFor(() => expect(document.activeElement).toBe(box(HIV)))
    await phoneSends()
    expect(health.row('syphilis')!.result).toBe('reactive')
    expect(health.row('hiv')!.result).toBe('non_reactive')
    expect(await kept()).toEqual([])
  })

  it('their result is never said to be this volunteer’s, already sent', async () => {
    await open()
    choose(HIV, 'reactive')
    health.saves = ['never']
    await save()
    health.other('hiv', 'non_reactive')
    choose(HIV, '')
    await save()
    expect(says(theirsStaysText([HIV]))).toBe(true)
    expect(says(alreadySentText([HIV]))).toBe(false)
    expect(box(HIV).value).toBe('non_reactive')
    expect(await kept()).toEqual([])
  })

  it('saves that keep losing to other people’s are kept to be sent, never called a clash with nobody', async () => {
    await open()
    choose(HIV, 'reactive')
    health.saves = Array.from({ length: 3 }, () => new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    await save()
    expect(says('Other people are saving results for this person right now.')).toBe(true)
    expect(within(region()).queryByRole('button', { name: 'Show their results' })).toBeNull()
    await phoneSends()
    expect(health.row('hiv')!.result).toBe('reactive')
  })
})

describe('putting a result back', () => {
  it.each(['phone', 'hospital'])('never writes the old result over someone else’s newer one (%s)', async (site) => {
    health.other('hiv', 'non_reactive', { testerName: 'Demo Nurse' })
    await (site === 'phone' ? open : openOnHospital)({ [HIV]: 'non_reactive' })
    choose(HIV, 'invalid')
    health.saves = ['lost']
    await save()
    health.other('hiv', 'reactive')
    choose(HIV, 'non_reactive')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Other Tester' })
    expect(says(theirsStaysText([HIV]))).toBe(true)
    expect(box(HIV).value).toBe('reactive')
    expect(await kept()).toEqual([])
  })

  it.each(['phone', 'hospital'])('undoes a slip whose answer was lost, with the names it had (%s)', async (site) => {
    health.other('hiv', 'non_reactive', { testerName: 'Demo Nurse' })
    await (site === 'phone' ? open : openOnHospital)({ [HIV]: 'non_reactive' })
    choose(HIV, 'invalid')
    health.saves = ['lost']
    await save()
    expect(health.row('hiv')!.result).toBe('invalid')
    choose(HIV, 'non_reactive')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Demo Nurse' })
    expect(says(SENSITIVE_SAVED)).toBe(true)
  })

  it('a kept correction is sent with the next save, never dropped, so the slip doesn’t stay', async () => {
    health.other('hiv', 'non_reactive')
    await open({ [HIV]: 'non_reactive' })
    choose(HIV, 'invalid')
    health.saves = ['lost']
    await save()
    choose(HIV, 'non_reactive')
    health.saves = ['never']
    await save()
    choose(SYPHILIS, 'non_reactive')
    await save()
    expect(health.row('hiv')!.result).toBe('non_reactive')
    expect(health.row('syphilis')!.result).toBe('non_reactive')
    expect(await kept()).toEqual([])
  })

  it('a corrected result Health ID holds already leaves nothing wrong on the phone to be sent later', async () => {
    health.other('hiv', 'non_reactive')
    await open({ [HIV]: 'non_reactive' })
    health.signal = false
    choose(HIV, 'reactive')
    await save()
    health.signal = true
    health.other('hbsag', 'non_reactive')
    choose(HIV, 'non_reactive')
    choose(SYPHILIS, 'non_reactive')
    health.saves = [new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }), 'never']
    await save()
    await phoneSends()
    expect(health.row('hiv')!.result).toBe('non_reactive')
    expect(health.sent).toEqual([['syphilis non_reactive']])
    expect(await kept()).toEqual([])
  })

  it('taken back while the phone is sending it: said to be sent, as it was, never “Removed from this phone”', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null }, baseVersion: null })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    health.signal = true
    const slow = gate()
    health.saves = [{ arrives: slow.wait }]
    const sending = sendSensitiveNow('entry-1')
    await waitFor(() => expect(health.saves).toEqual([]))
    choose(HIV, '')
    await press('Save results')
    await slow.open()
    await act(async () => { await sending })
    await waitFor(() => expect(says(alreadySentText([HIV]))).toBe(true), { timeout: 5000 })
    expect(says('Removed from this phone')).toBe(false)
    expect(box(HIV).value).toBe('reactive')
    expect(await kept()).toEqual([])
  })

  it('set to “Not recorded” but not saved when the phone sends it: never shown as another result, and Save says it was sent', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null }, baseVersion: null })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    choose(HIV, '')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(within(region()).queryByText(/Last saved/)).toBeTruthy())
    expect(box(HIV).selectedOptions[0]!.textContent).toBe('Not recorded')
    await save()
    expect(says(alreadySentText([HIV]))).toBe(true)
    expect(box(HIV).value).toBe('reactive')
    expect(health.sent).toEqual([['hiv reactive']])
  })

  it('the same, when Health ID can’t be read after the phone sent it, on a page opened after a reload', async () => {
    health.known = false
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null }, baseVersion: null })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    choose(HIV, '')
    health.signal = true
    health.reads = ['never']
    await phoneSends()
    health.signal = false
    await save()
    expect(says(maybeSentText([HIV]))).toBe(true)
  })

  it('is said even where another result in the same save is refused', async () => {
    await open()
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    health.offered = ['hiv', 'hbsag']
    choose(HIV, '')
    choose(SYPHILIS, 'non_reactive')
    await save()
    expect(says(testOffText(SYPHILIS))).toBe(true)
    expect(says(alreadySentText([HIV]))).toBe(true)
    expect(box(HIV).value).toBe('reactive')
  })

  it('on the hospital EHR’s site nothing is said to have been on a phone', async () => {
    await openOnHospital()
    choose(HIV, 'reactive')
    health.saves = ['never']
    await save()
    expect(says(SENSITIVE_NEEDS_SIGNAL)).toBe(true)
    expect(box(HIV).value).toBe('reactive')
    choose(HIV, '')
    await save()
    expect(says(notSavedText([HIV]))).toBe(true)
    expect(says('Removed from this phone')).toBe(false)
    expect(await store.list()).toEqual([])
  })
})

describe('who tested, who counselled and who agreed', () => {
  const named = { testerName: 'Demo Nurse', counsellorName: 'Demo Nurse', consented: true, consentMethod: 'self', consentNoticeVersion: '1' }

  it('typed for a result the phone sends meanwhile, never go on another person’s saved result with a follow-up', async () => {
    health.other('hiv', 'reactive', named)
    await open({ [HIV]: 'reactive' })
    choose(SYPHILIS, 'non_reactive')
    write(/^Tested by/, 'Tester B')
    write(/Tested and counselled by/, 'Counsellor B')
    health.saves = ['never']
    await save()
    tick(HIV, 'Post-test counselling given')
    await phoneSends()
    await waitFor(async () => expect(await kept()).toEqual([]))
    await save()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: true, ...named })
    expect(health.row('syphilis')).toMatchObject({ testerName: 'Tester B', counsellorName: 'Counsellor B' })
  })

  it.each([true, false])('the next volunteer’s names never go on a result the phone just sent (read again: %s)', async (readable) => {
    await open()
    choose(HIV, 'reactive')
    write(/^Tested by/, 'Tester A')
    write(/Tested and counselled by/, 'Counsellor A')
    health.saves = ['never']
    await save()
    choose(SYPHILIS, 'non_reactive')
    write(/^Tested by/, 'Tester B')
    write(/Tested and counselled by/, 'Counsellor B')
    if (!readable) health.reads = ['never']
    await phoneSends()
    await save()
    expect(health.row('hiv')).toMatchObject({ testerName: 'Tester A', counsellorName: 'Counsellor A' })
    expect(health.row('syphilis')).toMatchObject({ testerName: 'Tester B', counsellorName: 'Counsellor B' })
  })

  it('typed with a follow-up on one kept result, never go on another kept one', async () => {
    await keep({ tests: [input('hiv', 'reactive', { testerName: 'Tester A' }), input('syphilis', 'reactive', { testerName: 'Tester B' })] })
    health.signal = false
    await open({ [HIV]: 'reactive', [SYPHILIS]: 'reactive' })
    expect(field(/^Tested by/).value).toBe('')
    tick(HIV, 'Post-test counselling given')
    write(/^Tested by/, 'Tester C')
    await save()
    health.signal = true
    await phoneSends()
    expect(health.row('hiv')).toMatchObject({ testerName: 'Tester C', posttestCounselled: true })
    expect(health.row('syphilis')).toMatchObject({ testerName: 'Tester B', posttestCounselled: false })
  })

  it('a name corrected alone goes only on the kept results that showed it', async () => {
    await keep({ tests: [input('hbsag', 'non_reactive', { testerName: 'Testr B' })] })
    health.signal = false
    await open({ [HBSAG]: 'non_reactive' })
    expect(field(/^Tested by/).value).toBe('Testr B')
    write(/^Tested by/, 'Tester B')
    await save()
    expect((await store.list())[0]!.tests[0]!.testerName).toBe('Tester B')
    expect(says(SENSITIVE_KEPT)).toBe(true)
  })

  it('typed for a test switched off here, never go on another’s follow-up', async () => {
    health.other('hiv', 'reactive', named)
    await open({ [HIV]: 'reactive' })
    choose(SYPHILIS, 'reactive')
    write(/^Tested by/, 'Tester B')
    fireEvent.change(agreed(), { target: { value: 'guardian' } })
    write(/legal guardian’s name/, 'Demo Parent')
    health.offered = ['hiv', 'hbsag']
    await save()
    expect(says(testOffText(SYPHILIS))).toBe(true)
    tick(HIV, 'Post-test counselling given')
    await save()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: true, guardianName: null, ...named })
  })

  it('an agreement chosen and then put back never wipes the one saved', async () => {
    health.other('hiv', 'reactive', named)
    await open({ [HIV]: 'reactive' })
    tick(HIV, 'Post-test counselling given')
    fireEvent.change(agreed(), { target: { value: 'guardian' } })
    write(/legal guardian’s name/, 'Demo Parent')
    fireEvent.change(agreed(), { target: { value: '' } })
    await save()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: true, ...named })
  })

  it('the name on screen after another result was put back is saved with a follow-up', async () => {
    health.other('hiv', 'reactive', named)
    await keep({ tests: [input('syphilis', 'non_reactive')], base: { syphilis: null } })
    health.saves = ['never']
    await open({ [HIV]: 'reactive', [SYPHILIS]: 'non_reactive' })
    choose(SYPHILIS, '')
    write(/^Tested by/, 'Tester C')
    await save()
    tick(HIV, 'Post-test counselling given')
    expect(field(/^Tested by/).value).toBe('Tester C')
    await save()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: true, testerName: 'Tester C' })
  })

  it('the guardian’s name stays on screen while it is typed, when the phone sends the result it is for', async () => {
    await keep({ tests: [input('hiv', 'non_reactive', { consented: true, consentMethod: 'guardian', consentNoticeVersion: '1' })] })
    health.signal = false
    await open({ [HIV]: 'non_reactive' })
    expect(agreed().value).toBe('guardian')
    write(/legal guardian’s name/, 'Demo Par')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(within(region()).queryByText(/Last saved/)).toBeTruthy())
    expect(agreed().value).toBe('guardian')
    expect(field(/legal guardian’s name/).value).toBe('Demo Par')
  })
})

describe('what the page says while the phone sends', () => {
  it('this volunteer’s earlier saves, whose answers were lost, are never called someone else’s', async () => {
    await open()
    choose(HIV, 'invalid')
    health.saves = ['lost']
    await save()
    choose(HIV, 'non_reactive')
    health.saves = ['never']
    await save()
    choose(HIV, 'reactive')
    await save()
    expect(health.row('hiv')!.result).toBe('reactive')
    expect(says(SENSITIVE_SAVED)).toBe(true)
    expect(says('Someone else')).toBe(false)
  })

  it.each([true, false])('a slow read from before a save never blanks what was saved since (saved in Health ID: %s)', async (signal) => {
    await keep({ tests: [input('hbsag', 'non_reactive')], base: { hbsag: null }, baseVersion: null })
    // Opened with signal, the save goes to Health ID at once; without, it is kept.
    if (signal) health.saves = ['never']
    else health.signal = false
    await open({ [HBSAG]: 'non_reactive' })
    health.signal = true
    const slow = gate()
    // The page's own read once the phone has sent it takes its time.
    health.reads = [{ answers: slow.wait }]
    await act(async () => { await sendSensitiveNow('entry-1'); sensitiveChanged() })
    await waitFor(() => expect(health.reads).toEqual([]))
    choose(HIV, 'reactive')
    await save()
    await slow.open()
    expect(box(HIV).value).toBe('reactive')
    expect(await kept()).toEqual(signal ? [] : ['hiv reactive'])
    if (signal) { expect(health.row('hiv')!.result).toBe('reactive'); return }
    // Not sent yet, so it can still be taken back.
    choose(HIV, '')
    await save()
    expect(await kept()).toEqual([])
    expect(says(keptRemovedText([HIV]))).toBe(true)
  })

  it('no longer says results will be sent once one of them has been stopped', async () => {
    await open()
    health.signal = false
    choose(HIV, 'non_reactive')
    choose(SYPHILIS, 'reactive')
    await save()
    expect(says(SENSITIVE_KEPT)).toBe(true)
    health.signal = true
    health.other('syphilis', 'non_reactive')
    health.saves = [new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' }), 'never']
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_KEPT)).toBe(false))
    expect(says(SENSITIVE_WAITING)).toBe(true)
    expect(says('Someone else recorded another result before yours was sent: Syphilis rapid test.')).toBe(true)
  })

  it('never says a test is switched off here when that isn’t known: opened with no signal after a reload', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null }, stopped: { hiv: 'clash' }, state: 'clash' })
    health.signal = false
    health.known = false
    await open({ [HIV]: 'reactive' })
    expect(says(keptOffText('hiv', 'reactive'))).toBe(false)
    expect(says(SENSITIVE_KEPT_CLASH)).toBe(true)
  })

  it('on the hospital EHR’s site, a save that met someone else’s result and got no answer says so when it is saved again', async () => {
    await openOnHospital()
    health.other('hiv', 'non_reactive')
    choose(HIV, 'reactive')
    health.saves = [new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' }), 'lost']
    await save()
    expect(says(SENSITIVE_NEEDS_SIGNAL)).toBe(true)
    await save()
    expect(health.row('hiv')!.result).toBe('reactive')
    expect(says(sensitiveSavedOverText([HIV]))).toBe(true)
    expect(says(SENSITIVE_CLASH)).toBe(false)
    expect(await store.list()).toEqual([])
  })
})
