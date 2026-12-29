import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { fakeIndexedDb } from '../../../fakeIndexedDb'
import { renderDept } from '../harness'
import { forgetLastReadChecks, HealthChecks, leaveHealthChecks } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, purgeExpiredOutreachQueue, QUEUE_MAX_AGE_MS, sendSensitiveNow, sendWaitingOutreachEntriesFor, setOutreachChecksStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import {
  alsoNotSavedText, alreadySentText, keptOffText, keptRemovedText, maybeSentText, notSavedText, overKeptText, SENSITIVE_CLASH, SENSITIVE_KEPT, SENSITIVE_KEPT_CLASH, SENSITIVE_KEPT_CLASH_UNREAD, SENSITIVE_KEPT_CLASH_OWN, SENSITIVE_NEEDS_SIGNAL,
  earlierSentText, namesPassedText, newerHereText, notReplacedText, notTakenOffText, SENSITIVE_EARLIER_UNKNOWN, SENSITIVE_KEPT_PAGE, SENSITIVE_UNREADABLE, SENSITIVE_EXPIRED, SENSITIVE_FAILED, SENSITIVE_GROUP_PAUSED, SENSITIVE_KEPT_PAUSED, SENSITIVE_KEPT_SESSION, SENSITIVE_NAMES_ALONE,
  notSavedYetText, SENSITIVE_COUNSELLOR_LABEL, SENSITIVE_NAMES_NOT_USED, SENSITIVE_NOT_SHOWN, SENSITIVE_OFF_HERE, SENSITIVE_SENT,
  SENSITIVE_SAVED, SENSITIVE_THEIRS_NEEDS_SIGNAL, SENSITIVE_THEIRS_NOT_SHOWN, SENSITIVE_WAITING, sensitiveSavedOverText, shownNowText, testOffText, theirsStaysText,
} from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import {
  memorySensitiveStore, outreachSensitiveStore, sensitiveChanged, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { SENSITIVE_TEST_OFF } from '../../../../ehr-blue/departments/outreach/screening'
import { forgetOutreachTab, unsavedTestResults } from '../../../../ehr-blue/departments/outreach/tabMemory'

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
const MEMBERSHIP = 'membership-demo-1'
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
  /** Who first recorded a result stays with it (`by`), and each row counts its own saves. */
  put(tests: readonly Row[], by = MEMBERSHIP) {
    const at = '2026-12-17T09:40:00.000Z'
    this.rows = [...this.rows.filter(row => !tests.some(({ test }) => test === row.test)), ...tests.map(row => {
      const before = this.row(row.test)
      return { ...row, version: Number(before?.version ?? 0) + 1, recordedAt: before?.recordedAt ?? at, recordedByMembershipId: before?.recordedByMembershipId ?? by, updatedAt: at }
    })]
    this.version = (this.version ?? 0) + 1
  },
  /** Someone else saves a result for the same person. */
  other(test: string, result: string, values: Record<string, unknown> = {}) { this.put([typedRow(test, result, { testerName: 'Other Tester', ...values })], 'membership-demo-2') },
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
  attempted: false, savedAt: new Date().toISOString(), keptAt: values.savedAt ?? new Date().toISOString(), state: 'waiting', ...values,
} as PendingSensitiveTests], result: undefined }))
const input = (test: string, result: string, values: Record<string, unknown> = {}) => typedRow(test, result, values) as unknown as PendingSensitiveTests['tests'][number]
function gate() {
  let open: () => void = () => undefined
  const wait = new Promise<void>(resolve => { open = resolve })
  return { wait, open: () => act(async () => { open(); await Promise.resolve() }) }
}

describe('a wrong result whose save got no answer, set back to what it was', () => {
  it.each([
    ['the hospital site', 'non_reactive'], ['the hospital site', ''], ['a phone whose storage is full', 'non_reactive'], ['a phone whose storage is full', ''],
  ])('leaving asks until Save has put it right (%s, back to “%s”)', async (site, before) => {
    if (before) health.other('hiv', before)
    if (site === 'a phone whose storage is full') vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
    await (site === 'the hospital site' ? openOnHospital : open)({ [HIV]: before })
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    // It was taken, though nobody here knows.
    expect(health.row('hiv')!.result).toBe('reactive')
    choose(HIV, before)
    expect(unsavedTestResults()).toBe(true)
    if (!before) return
    await save()
    expect(health.row('hiv')!.result).toBe(before)
    expect(unsavedTestResults()).toBe(false)
  })

  const alone = async (site: string) => {
    if (site === 'a phone whose storage is full') vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
    await (site === 'the hospital site' ? openOnHospital : open)({ [HIV]: 'non_reactive' })
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    choose(HIV, 'non_reactive')
  }
  const SITES = ['the hospital site', 'a phone whose storage is full']

  it.each(SITES)('chosen once more, after setting it back got no answer either, leaving asks (%s)', async site => {
    health.other('hiv', 'non_reactive')
    await alone(site)
    health.saves = ['lost']
    await save()
    expect(health.row('hiv')!.result).toBe('non_reactive')
    choose(HIV, 'reactive')
    expect(unsavedTestResults()).toBe(true)
    await save()
    expect([health.row('hiv')!.result, unsavedTestResults()]).toEqual(['reactive', false])
  })

  it.each(SITES.flatMap(site => [[site, 'alone'], [site, 'with another test']]))('Health ID refusing to put it back is said, and it stays typed (%s, %s)', async (site, beside) => {
    health.other('hiv', 'non_reactive')
    await alone(site!)
    if (beside !== 'alone') choose(SYPHILIS, 'non_reactive')
    health.offered = ['hbsag', 'syphilis']
    await save()
    expect(health.row('hiv')!.result).toBe('reactive')
    if (beside !== 'alone') expect(health.row('syphilis')!.result).toBe('non_reactive')
    expect(says(testOffText(HIV))).toBe(true)
    expect([box(HIV).value, unsavedTestResults()]).toEqual(['non_reactive', true])
  })

  it('refused beside a result that was saved, who tested and who agreed went with that one alone', async () => {
    health.other('hiv', 'non_reactive')
    await open({ [HIV]: 'non_reactive' })
    choose(HBSAG, 'non_reactive')
    health.saves = ['never']
    await save()
    await phoneSends()
    expect(health.row('hbsag')!.result).toBe('non_reactive')
    vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    choose(HIV, 'non_reactive')
    choose(SYPHILIS, 'non_reactive')
    write(TESTED, 'Ada Demo')
    agree('self')
    health.offered = ['hbsag', 'syphilis']
    await save()
    expect(health.row('syphilis')).toMatchObject({ result: 'non_reactive', testerName: 'Ada Demo', consentMethod: 'self' })
    expect([field(TESTED).value, agreed().value]).toEqual(['', ''])
    await save()
    expect(health.row('hbsag')).toMatchObject({ result: 'non_reactive', testerName: null, consented: false, consentMethod: null })
    expect(says(testOffText(HIV))).toBe(true)
    expect([box(HIV).value, unsavedTestResults()]).toEqual(['non_reactive', true])
  })

  it.each(SITES)('refused beside a result that was saved, it goes with the next Save (%s)', async site => {
    const PREGNANCY = 'Urine pregnancy test'
    health.offered = ['pregnancy', 'syphilis']
    health.other('pregnancy', 'negative')
    if (site === 'a phone whose storage is full') vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
    await (site === 'the hospital site' ? openOnHospital : open)({ [PREGNANCY]: 'negative' })
    choose(PREGNANCY, 'positive')
    health.saves = ['lost']
    await save()
    choose(PREGNANCY, 'negative')
    choose(SYPHILIS, 'non_reactive')
    // Registered as male just then.
    health.saves = [new HidApiError(422, 'x', { code: 'OUTREACH_PREGNANCY_TEST_NOT_APPLICABLE' })]
    await save()
    expect([health.row('pregnancy')!.result, health.row('syphilis')!.result]).toEqual(['positive', 'non_reactive'])
    expect([box(PREGNANCY).value, unsavedTestResults()]).toEqual(['negative', true])
    await save()
    expect([health.row('pregnancy')!.result, unsavedTestResults()]).toEqual(['negative', false])
    expect(says(SENSITIVE_SAVED)).toBe(true)
  })

  it.each([['right already', 'never', 'non_reactive'], ['someone else’s by then', 'lost', 'invalid']] as const)('never said to be refused where only the test beside it was: %s', async (_when, fate, shown) => {
    health.other('hiv', 'non_reactive')
    await openOnHospital({ [HIV]: 'non_reactive' })
    choose(HIV, 'reactive')
    health.saves = [fate]
    await save()
    if (fate === 'lost') health.other('hiv', 'invalid')
    choose(HIV, 'non_reactive')
    choose(SYPHILIS, 'non_reactive')
    health.offered = ['hiv', 'hbsag']
    await save()
    expect(says(testOffText(SYPHILIS))).toBe(true)
    expect(says(SENSITIVE_TEST_OFF)).toBe(false)
    expect([box(HIV).value, health.row('hiv')!.result]).toEqual([shown, shown])
  })

  it('back to “Not recorded”, a tick made since is still saved with the result on record', async () => {
    await open()
    choose(SYPHILIS, 'non_reactive')
    health.saves = ['never']
    await save()
    const full = vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    choose(HIV, '')
    tick(HIV, 'Pre-test counselling given')
    full.mockRestore()
    await phoneSends()
    await waitFor(() => expect(box(HIV).value).toBe('reactive'))
    expect(unsavedTestResults()).toBe(true)
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', hivPretestCounselled: true })
  })

  it('back to “Not recorded”, what the phone reads later never puts the wrong one back in its box unsaid', async () => {
    await open()
    choose(SYPHILIS, 'non_reactive')
    health.saves = ['never']
    await save()
    const full = vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    choose(HIV, '')
    full.mockRestore()
    await phoneSends()
    await waitFor(() => expect(health.row('syphilis')!.result).toBe('non_reactive'))
    expect(health.row('hiv')!.result).toBe('reactive')
    expect([box(HIV).value, unsavedTestResults()]).toEqual(['', true])
    await save()
    expect(says(alreadySentText([HIV]))).toBe(true)
    expect(box(HIV).value).toBe('reactive')
  })
})

it('a result chosen again, after setting it back got no answer, is never taken for one only added to', async () => {
  health.other('hiv', 'non_reactive')
  await open({ [HIV]: 'non_reactive' })
  choose(HIV, 'reactive')
  health.saves = ['never']
  await save()
  choose(HIV, 'non_reactive')
  await phoneSends()
  expect(health.row('hiv')!.result).toBe('reactive')
  const full = vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
  health.saves = ['lost']
  await save()
  expect(health.row('hiv')!.result).toBe('non_reactive')
  choose(HIV, 'reactive')
  full.mockRestore()
  tick(HIV, 'Post-test counselling given')
  health.signal = false
  await save()
  expect(await kept()).toEqual(['hiv reactive'])
  health.other('hiv', 'invalid')
  health.signal = true
  await phoneSends()
  // Theirs stays on record; this volunteer's is still on the phone, and shown to them to check.
  expect(health.row('hiv')!.result).toBe('invalid')
  expect(await kept()).toEqual(['hiv reactive'])
  expect(box(HIV).value).toBe('reactive')
})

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

  it('saved again after its answer was lost, it goes over what they changed it to since, and says so', async () => {
    await openOnHospital()
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive' })
    health.other('hiv', 'invalid')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive' })
    expect(says(sensitiveSavedOverText([HIV]))).toBe(true)
  })

  it('on the phone, with nothing typed since, Save shows that they changed it, never “Results saved.”', async () => {
    await open()
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    health.other('hiv', 'invalid')
    await save()
    expect(says(SENSITIVE_KEPT_CLASH)).toBe(true)
    expect(says(SENSITIVE_SAVED)).toBe(false)
    expect(health.row('hiv')).toMatchObject({ result: 'invalid' })
    expect(await kept()).toEqual(['hiv reactive'])
  })

  it('this phone’s storage failing on the way is never said to be Health ID’s refusal: the result waits, and goes later', async () => {
    await open()
    choose(HIV, 'reactive')
    const change = store.change.bind(store)
    let writes = 0
    // Kept with the first write; the next, on the way to Health ID, fails once.
    const broken = vi.spyOn(store, 'change').mockImplementation(update => { writes += 1; return writes === 2 ? Promise.reject(new Error('storage')) : change(update) })
    await save()
    expect(writes).toBeGreaterThan(1)
    expect(says(SENSITIVE_WAITING)).toBe(true)
    expect(says('couldn’t accept')).toBe(false)
    expect(await kept()).toEqual(['hiv reactive'])
    // The same while the phone sends it by itself.
    writes = 1
    await phoneSends()
    expect((await store.list())[0]).toMatchObject({ state: 'waiting' })
    broken.mockRestore()
    await phoneSends()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive' })
    expect(await kept()).toEqual([])
  })

  it.each([['the phone’s save arrives', 'arrives'], ['its answer comes', 'answers']] as const)('Save pressed while the phone is sending: the result stays on screen and is said to be sent (before %s)', async (_when, at) => {
    await open()
    choose(HIV, 'invalid')
    health.saves = [new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' })]
    await save()
    expect(await kept()).toEqual(['hiv invalid'])
    const slow = gate()
    health.saves = [(at === 'arrives' ? { arrives: slow.wait } : { answers: slow.wait }) as Fate]
    let sending: Promise<unknown> = Promise.resolve()
    await act(async () => { sending = sendSensitiveNow((await store.list())[0]!.entryId); await Promise.resolve() })
    fireEvent.click(within(region()).getByRole('button', { name: 'Save results' }))
    await slow.open()
    await act(async () => { await sending })
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    await waitFor(() => expect(within(region()).getByRole('button', { name: 'Save results' }).getAttribute('aria-busy')).toBeNull())
    expect(box(HIV).value).toBe('invalid')
    expect(health.row('hiv')).toMatchObject({ result: 'invalid' })
    expect(await kept()).toEqual([])
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2)
  })

  it('“Show their results” with no signal never says to use paper: the result is still kept here', async () => {
    await open()
    health.signal = false
    choose(HIV, 'reactive')
    await save()
    health.signal = true
    health.other('hiv', 'non_reactive')
    await phoneSends()
    expect(says(SENSITIVE_KEPT_CLASH)).toBe(true)
    health.signal = false
    await press('Show their results')
    expect(says(SENSITIVE_THEIRS_NEEDS_SIGNAL)).toBe(true)
    expect(says('on paper for now')).toBe(false)
    expect(await kept()).toEqual(['hiv reactive'])
    health.signal = true
    health.reads = [new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' })]
    await press('Show their results')
    expect(says(SENSITIVE_THEIRS_NOT_SHOWN)).toBe(true)
    expect(box(HIV).value).toBe('reactive')
  })

  it('never says it replaced theirs when theirs became the same result before it went', async () => {
    await open()
    health.other('hiv', 'non_reactive')
    choose(HIV, 'reactive')
    const slow = gate()
    // Refused as they saved first; read; and while it is sent again they correct theirs to the same result.
    health.saves = [undefined as unknown as Fate, { arrives: slow.wait }]
    await press('Save results')
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2))
    health.other('hiv', 'reactive', { posttestCounselled: true })
    await slow.open()
    await waitFor(() => expect(says(sensitiveSavedOverText([]))).toBe(true))
    expect(says('yours replaced theirs')).toBe(false)
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', posttestCounselled: true })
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

  /** HIV Non-reactive, typed with no signal and sent by the phone, then corrected by someone else, with nothing read here since. */
  const correctedSince = async () => {
    await open()
    choose(HIV, 'non_reactive')
    health.saves = ['never']
    await save()
    await phoneSends()
    await waitFor(() => expect(box(HIV).value).toBe('non_reactive'))
    expect(health.row('hiv')!.result).toBe('non_reactive')
    health.other('hiv', 'reactive', { referredTo: 'Demo Clinic', posttestCounselled: true })
  }

  it('a name typed alone never puts an old result back over someone else’s newer one: said, and it stays in its box', async () => {
    await correctedSince()
    write(/^Tested by/, 'Ada')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Other Tester', referredTo: 'Demo Clinic', posttestCounselled: true })
    expect(says(namesPassedText([HIV]))).toBe(true)
    expect([says(SENSITIVE_SAVED), says('yours replaced theirs')]).toEqual([false, false])
    expect(box(HIV).value).toBe('reactive')
    expect(field(/^Tested by/).value).toBe('Ada')
    expect(await store.list()).toEqual([])
    // The box still belongs to the volunteer: with a result of their own, it goes.
    choose(SYPHILIS, 'non_reactive')
    await save()
    expect(health.row('syphilis')).toMatchObject({ testerName: 'Ada' })
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Other Tester' })
  })

  it('a name typed alone never replaces another result kept since from another page of this phone', async () => {
    await open()
    choose(HIV, 'non_reactive')
    health.signal = false
    await save()
    // Another page of this phone corrects it; this one hasn't heard.
    const [entry] = await store.list()
    await keep({ ...entry!, tests: [input('hiv', 'reactive')], idempotencyKey: 'key-2' })
    write(/^Tested by/, 'Ada')
    await save()
    expect((await store.list()).flatMap(one => one.tests.map(row => [row.result, row.testerName]))).toEqual([['reactive', null]])
    expect(says(newerHereText([HIV]))).toBe(true)
    expect([box(HIV).value, field(/^Tested by/).value]).toEqual(['reactive', 'Ada'])
    health.signal = true
    await phoneSends()
    expect(health.row('hiv')!.result).toBe('reactive')
  })

  it('sent by the phone, with no signal just after: never said to be sent, and said once what Health ID holds is read', async () => {
    await correctedSince()
    write(/^Tested by/, 'Ada')
    health.signal = false
    await save()
    health.signal = true
    // The phone's own read arrives; the page's, just after it, doesn't.
    health.reads = [undefined as unknown as Fate, 'never']
    await phoneSends()
    await waitFor(() => expect(api.outreachSensitiveTests.mock.calls.length).toBeGreaterThan(3))
    expect(await store.list()).toEqual([])
    expect(says(SENSITIVE_SENT)).toBe(false)
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(says(namesPassedText([HIV]))).toBe(true))
    expect(says(SENSITIVE_SENT)).toBe(false)
    expect([box(HIV).value, field(/^Tested by/).value]).toEqual(['reactive', 'Ada'])
  })

  it.each(['is stopped', 'gets no answer at first'])('kept beside another result that %s: that the name wasn’t added is still said', async how => {
    await correctedSince()
    write(/^Tested by/, 'Ada')
    health.signal = false
    await save()
    choose(SYPHILIS, 'reactive')
    await save()
    expect(await kept()).toEqual(['hiv non_reactive', 'syphilis reactive'])
    health.signal = true
    if (how === 'is stopped') health.other('syphilis', 'non_reactive')
    else health.saves = ['never']
    await phoneSends()
    await phoneSends()
    await waitFor(() => expect(says(namesPassedText([HIV]))).toBe(true))
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Other Tester' })
    expect(health.row('syphilis')!.result).toBe(how === 'is stopped' ? 'non_reactive' : 'reactive')
  })

  it('Save pressed again with only that name kept: never said to be saved, and the name is back in its box', async () => {
    await correctedSince()
    write(/^Tested by/, 'Ada')
    health.saves = ['never']
    health.reads = ['never']
    await save()
    expect(await kept()).toEqual(['hiv non_reactive'])
    await save()
    expect(says(namesPassedText([HIV]))).toBe(true)
    expect([says('Yours are saved with theirs'), says(SENSITIVE_SAVED), says(SENSITIVE_SENT)]).toEqual([false, false, false])
    expect([box(HIV).value, field(/^Tested by/).value]).toEqual(['reactive', 'Ada'])
    expect(await store.list()).toEqual([])
  })

  it.each(['a tick', 'a tick and a name'])('%s alone never puts an old result back over someone else’s newer one', async what => {
    health.other('hiv', 'reactive')
    await open({ [HIV]: 'reactive' })
    health.other('hiv', 'non_reactive')
    tick(HIV, 'Post-test counselling given')
    if (what !== 'a tick') write(/^Tested by/, 'Ada')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Other Tester' })
    expect(says(namesPassedText([HIV]))).toBe(true)
    expect([says(SENSITIVE_SAVED), says('yours replaced theirs'), says(SENSITIVE_KEPT_CLASH)]).toEqual([false, false, false])
    // Theirs is on screen, nothing is left on the phone, and a name is back in its box.
    expect([box(HIV).value, field(/^Tested by/).value, unsavedTestResults()]).toEqual(what === 'a tick' ? ['non_reactive', '', false] : ['non_reactive', 'Ada', true])
    expect(await store.list()).toEqual([])
    await phoneSends()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Other Tester' })
    // A result chosen is the volunteer's own, and goes.
    choose(HIV, 'invalid')
    await save()
    expect(health.row('hiv')!.result).toBe('invalid')
  })

  it.each([
    ['a tick', 'someone else’s'], ['a referral', 'someone else’s'], ['a tick and a name', 'someone else’s'],
    ['a tick', 'this volunteer’s own'], ['a referral', 'this volunteer’s own'], ['a tick and a name', 'this volunteer’s own'],
  ])('%s typed with no signal, on %s result that was changed since: theirs stays, nothing is left on the phone, and it is said', async (what, whose) => {
    if (whose === 'someone else’s') {
      health.other('hiv', 'reactive')
      await open({ [HIV]: 'reactive' })
    } else {
      await open()
      choose(HIV, 'reactive')
      await save()
    }
    health.signal = false
    if (what === 'a referral') write(/^Referred to/, 'Demo Clinic')
    else tick(HIV, 'Post-test counselling given')
    if (what === 'a tick and a name') write(/^Tested by/, 'Ada')
    await save()
    expect(await kept()).toEqual(['hiv reactive'])
    const theirs = { result: 'non_reactive', testerName: 'Bisi', counsellorName: 'Bola', posttestCounselled: null, referredTo: null }
    health.other('hiv', 'non_reactive', { testerName: 'Bisi', counsellorName: 'Bola' })
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(namesPassedText([HIV]))).toBe(true))
    expect(health.row('hiv')).toMatchObject(theirs)
    expect(await store.list()).toEqual([])
    expect(box(HIV).value).toBe('non_reactive')
    expect([says(SENSITIVE_SENT), says('You recorded another result'), says(SENSITIVE_KEPT_CLASH)]).toEqual([false, false, false])
    expect([field(/^Tested by/).value, unsavedTestResults()]).toEqual(what === 'a tick and a name' ? ['Ada', true] : ['', false])
    await save()
    expect(health.row('hiv')).toMatchObject(theirs)
  })

  describe('a result this volunteer recorded is never taken for one only added to', () => {
    const OLD = () => new Date(Date.now() - QUEUE_MAX_AGE_MS - 1000).toISOString()
    const passed = () => [says(namesPassedText([HIV])), says('What you added')]

    it.each([['stopped by someone else’s result', true], ['opened with no signal', false]])('its copy was taken off this phone after 14 days, with a tick typed on it since (%s)', async (_how, signal) => {
      if (signal) health.other('hiv', 'non_reactive')
      await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null }, savedAt: OLD(), ...(signal ? { stopped: { hiv: 'clash' } } : {}) })
      health.signal = signal
      await open({ [HIV]: 'reactive' })
      tick(HIV, 'Post-test counselling given')
      await act(async () => { await purgeExpiredOutreachQueue() })
      if ((await store.list()).length) await act(async () => { await store.change(all => ({ remove: all.map(({ entryId }) => entryId), result: undefined })); sensitiveChanged() })
      await waitFor(() => expect(box(HIV).value).toBe('reactive'))
      await save()
      if (!signal) {
        expect(await kept()).toEqual(['hiv reactive'])
        health.other('hiv', 'non_reactive')
        health.signal = true
        await phoneSends()
        await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH_UNREAD)).toBe(true))
      }
      // No result was chosen in this save: theirs stays, and this volunteer's own is kept here, to be checked.
      expect([health.row('hiv')!.result, ...await kept()]).toEqual(['non_reactive', 'hiv reactive'])
      expect(says(signal ? SENSITIVE_KEPT_CLASH : SENSITIVE_KEPT_CLASH_UNREAD)).toBe(true)
      expect(passed()).toEqual([false, false])
    })

    it('chosen on another page of this phone, which showed nothing, where a tick on the same result was kept already', async () => {
      health.known = true
      health.signal = false
      await open()
      // Meanwhile the first page kept a tick on the nurse's result.
      health.other('hiv', 'non_reactive', { testerName: null })
      const nurse = input('hiv', 'non_reactive')
      await keep({ tests: [{ ...nurse, hivPretestCounselled: true }], base: { hiv: nurse }, nameOnly: ['hiv'] })
      choose(HIV, 'non_reactive')
      tick(HIV, 'Pre-test counselling given')
      await save()
      expect((await store.list())[0]!.nameOnly ?? []).toEqual([])
      health.other('hiv', 'reactive')
      health.signal = true
      await phoneSends()
      await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH_UNREAD)).toBe(true))
      expect(await kept()).toEqual(['hiv non_reactive'])
      expect(health.row('hiv')!.result).toBe('reactive')
      expect(passed()).toEqual([false, false])
    })

    it('put right, with a tick, after a wrong one was sent with no answer while this phone’s storage failed', async () => {
      health.other('hiv', 'non_reactive')
      await open({ [HIV]: 'non_reactive' })
      const broken = vi.spyOn(store, 'change').mockRejectedValue(new Error('storage'))
      choose(HIV, 'reactive')
      health.saves = ['lost']
      await save()
      expect(health.row('hiv')!.result).toBe('reactive')
      broken.mockRestore()
      choose(HIV, 'non_reactive')
      tick(HIV, 'Pre-test counselling given')
      health.other('hiv', 'invalid')
      await save()
      expect([health.row('hiv')!.result, ...await kept()]).toEqual(['invalid', 'hiv non_reactive'])
      expect(says(SENSITIVE_KEPT_CLASH)).toBe(true)
      expect(passed()).toEqual([false, false])
    })
  })

  it('a tick put on and taken off again, on a result the phone has sent, leaves nothing to save', async () => {
    health.other('hiv', 'reactive', { posttestCounselled: true })
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null } })
    await open({ [HIV]: 'reactive' })
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    expect(await kept()).toEqual([])
    expect(unsavedTestResults()).toBe(false)
    tick(HIV, 'Result given to them in person')
    expect(unsavedTestResults()).toBe(true)
    tick(HIV, 'Result given to them in person')
    expect(unsavedTestResults()).toBe(false)
  })

  describe('a tick on a colleague’s result, where this volunteer had recorded one before, still gives way to their next one', () => {
    /** Each leaves the colleague's result on screen, nothing on the phone and nothing typed. */
    const before: Record<string, () => Promise<string>> = {
      'theirs was taken with “Show their results”': async () => {
        await open()
        choose(HIV, 'reactive')
        health.saves = ['never']
        await save()
        health.other('hiv', 'non_reactive')
        await phoneSends()
        await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH)).toBe(true))
        await press('Show their results')
        await waitFor(() => expect(box(HIV).value).toBe('non_reactive'))
        return 'Pre-test counselling given'
      },
      'the phone had sent the first, and theirs was read with another test’s save': async () => {
        await open()
        choose(HIV, 'non_reactive')
        health.saves = ['never']
        await save()
        await phoneSends()
        expect(health.row('hiv')!.result).toBe('non_reactive')
        health.other('hiv', 'reactive')
        choose(SYPHILIS, 'non_reactive')
        await save()
        await waitFor(() => expect(box(HIV).value).toBe('reactive'))
        return 'Post-test counselling given'
      },
      'a slip and its correction, neither answered, went with another test’s save after the page was opened again': async () => {
        const page = await open()
        choose(HIV, 'reactive')
        health.saves = ['never']
        await save()
        choose(HIV, 'non_reactive')
        health.saves = ['never']
        await save()
        page.unmount()
        health.saves = ['never']
        await open({ [HIV]: 'non_reactive' })
        choose(SYPHILIS, 'non_reactive')
        await save()
        expect(health.row('hiv')!.result).toBe('non_reactive')
        return 'Pre-test counselling given'
      },
    }
    it.each(Object.entries(before))('%s', async (_how, arrange) => {
      const name = await arrange()
      expect(await store.list()).toEqual([])
      expect(unsavedTestResults()).toBe(false)
      // Put on and taken off again: nothing to save.
      tick(HIV, name)
      expect(unsavedTestResults()).toBe(true)
      tick(HIV, name)
      expect(unsavedTestResults()).toBe(false)
      health.signal = false
      tick(HIV, name)
      await save()
      if (name === 'Post-test counselling given') { tick(HIV, 'Result given to them in person'); await save() }
      expect((await store.list())[0]!.nameOnly).toEqual(['hiv'])
      health.other('hiv', 'invalid')
      health.signal = true
      await phoneSends()
      await waitFor(() => expect(says(namesPassedText([HIV]))).toBe(true))
      expect(health.row('hiv')).toMatchObject({ result: 'invalid', testerName: 'Other Tester' })
      expect(await store.list()).toEqual([])
      expect(box(HIV).value).toBe('invalid')
      expect([says('You recorded another result'), says('enter yours again')]).toEqual([false, false])
    })
  })

  describe('only a result chosen in this save takes the place of someone else’s: one kept here before, and added to, is stopped to be checked', () => {
    const add = (what: string) => {
      if (what !== 'a referral') tick(HIV, 'Post-test counselling given')
      if (what !== 'a tick') write(/^Referred to/, 'Demo Clinic')
      if (what === 'a tick, a referral and a name') write(/^Tested by/, 'Ada')
    }
    const WHAT = ['a tick', 'a referral', 'a tick, a referral and a name']
    const theirsStays = async () => {
      expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Other Tester' })
      expect(says(sensitiveSavedOverText([HIV]))).toBe(false)
      await phoneSends()
      expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Other Tester' })
    }

    it.each(WHAT.flatMap(what => [[what, 'on the page still open'], [what, 'opened again with signal'], [what, 'opened again with no signal']]))('%s, %s', async (what, how) => {
      const page = await open()
      health.saves = ['never']
      choose(HIV, 'reactive')
      await save()
      health.other('hiv', 'non_reactive')
      if (how !== 'on the page still open') {
        page.unmount()
        health.signal = how === 'opened again with signal'
        await open({ [HIV]: 'reactive' })
        health.signal = true
      }
      add(what!)
      await save()
      await theirsStays()
      // Theirs is not said to be replaced, and mine is not lost: it is here, with what was added, until it is checked.
      expect((await store.list()).flatMap(entry => entry.tests)).toMatchObject([{ test: 'hiv', result: 'reactive', ...(what === 'a referral' ? {} : { posttestCounselled: true }), ...(what === 'a tick' ? {} : { referredTo: 'Demo Clinic' }) }])
      expect(says(how === 'opened again with no signal' ? SENSITIVE_KEPT_CLASH_UNREAD : SENSITIVE_KEPT_CLASH)).toBe(true)
      // Entered again once theirs was seen: chosen, so it goes.
      await press('Show their results')
      await waitFor(() => expect(box(HIV).value).toBe('non_reactive'))
      choose(HIV, 'reactive')
      await save()
      expect(health.row('hiv')!.result).toBe('reactive')
      expect(await store.list()).toEqual([])
    })

    it('a result chosen beside it goes, and only the one added to is stopped', async () => {
      await open()
      health.saves = ['never']
      choose(HIV, 'reactive')
      await save()
      health.other('hiv', 'non_reactive')
      health.other('syphilis', 'non_reactive')
      tick(HIV, 'Post-test counselling given')
      choose(SYPHILIS, 'reactive')
      await save()
      await theirsStays()
      expect(health.row('syphilis')!.result).toBe('reactive')
      expect(says(sensitiveSavedOverText([SYPHILIS]))).toBe(true)
      expect(await kept()).toEqual(['hiv reactive'])
    })

    // Never saved anywhere, and still typed on the page: Save is this volunteer's choice of it, and says whose it replaced.
    it.each(['the hospital site', 'a phone whose storage is full'])('one never saved, still typed on the page, is chosen in this save (%s)', async site => {
      if (site === 'a phone whose storage is full') vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
      await (site === 'the hospital site' ? openOnHospital : open)()
      health.saves = ['never']
      choose(HIV, 'reactive')
      await save()
      expect(unsavedTestResults()).toBe(true)
      health.other('hiv', 'non_reactive')
      tick(HIV, 'Post-test counselling given')
      await save()
      expect(health.row('hiv')).toMatchObject({ result: 'reactive', posttestCounselled: true })
      expect(says(sensitiveSavedOverText([HIV]))).toBe(true)
    })

    it.each(WHAT)('with nobody else’s there, it goes as it was typed (%s)', async what => {
      await open()
      health.saves = ['never']
      choose(HIV, 'reactive')
      await save()
      add(what)
      await save()
      expect(health.row('hiv')).toMatchObject({ result: 'reactive', ...(what === 'a referral' ? {} : { posttestCounselled: true }), ...(what === 'a tick' ? {} : { referredTo: 'Demo Clinic' }) })
      expect(await store.list()).toEqual([])
      expect(unsavedTestResults()).toBe(false)
    })
  })

  it('the phone stopped a correction for a colleague’s result not read here yet: never said to be this volunteer’s own', async () => {
    await open()
    choose(HIV, 'reactive')
    await save()
    health.signal = false
    choose(HIV, 'non_reactive')
    await save()
    health.other('hiv', 'invalid')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH_UNREAD)).toBe(true))
    expect(says('You recorded another result')).toBe(false)
    expect([health.row('hiv')!.result, ...await kept()]).toEqual(['invalid', 'hiv non_reactive'])
    await press('Show their results')
    await waitFor(() => expect(box(HIV).value).toBe('invalid'))
  })

  it('a tick on a result still to be sent from this phone is part of that result, and stays with it', async () => {
    await open()
    health.signal = false
    choose(HIV, 'reactive')
    await save()
    tick(HIV, 'Post-test counselling given')
    await save()
    health.other('hiv', 'non_reactive')
    health.signal = true
    await phoneSends()
    // A result this volunteer recorded: kept, stopped, to be checked.
    await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH)).toBe(true))
    expect(await kept()).toEqual(['hiv reactive'])
    expect(health.row('hiv')!.result).toBe('non_reactive')
  })

  it('the same on the hospital EHR’s site, where nothing is kept: theirs is shown, and it is said', async () => {
    health.other('hiv', 'reactive')
    await openOnHospital({ [HIV]: 'reactive' })
    health.other('hiv', 'non_reactive')
    tick(HIV, 'Post-test counselling given')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Other Tester' })
    expect(says(namesPassedText([HIV]))).toBe(true)
    expect([says(SENSITIVE_SAVED), says('yours replaced theirs')]).toEqual([false, false])
    expect(box(HIV).value).toBe('non_reactive')
    // A result chosen now is the volunteer's own, and goes.
    choose(HIV, 'reactive')
    await save()
    expect(health.row('hiv')!.result).toBe('reactive')
  })

  /** On the phone with its storage full, or on the hospital EHR's site: this page alone holds what it sends. */
  const openAlone = async (site: string, shows: Record<string, string>) => {
    if (site !== 'a full phone') return openOnHospital(shows)
    await open(shows)
    vi.spyOn(store, 'change').mockRejectedValue(new DOMException('x', 'QuotaExceededError'))
    return undefined
  }
  it.each([
    ['the hospital site', 'never'], ['the hospital site', 'lost'], ['the hospital site', new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' })], ['a full phone', 'never'], ['a full phone', 'lost'],
  ] as const)('a slip with no answer, put right with a tick beside it, is never what is saved (%s, %s)', async (site, fate) => {
    health.other('hiv', 'reactive')
    await openAlone(site, { [HIV]: 'reactive' })
    choose(HIV, 'non_reactive')
    choose(SYPHILIS, 'non_reactive')
    health.saves = [fate]
    await save()
    choose(HIV, 'reactive')
    tick(HIV, 'Post-test counselling given')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', posttestCounselled: true })
    expect(health.row('syphilis')).toMatchObject({ result: 'non_reactive' })
    expect([says(newerHereText([HIV])), says(namesPassedText([HIV]))]).toEqual([false, false])
    expect(box(HIV).value).toBe('reactive')
  })

  it.each(['the phone', 'the hospital site'])('a place added while an answer was lost never takes away one that was there (%s)', async site => {
    health.other('hiv', 'reactive', { referredTo: 'Clinic A' })
    await (site === 'the phone' ? open : openOnHospital)({ [HIV]: 'reactive' })
    write(/^Referred to/, 'Clinic A; Clinic B')
    health.saves = ['lost']
    await save()
    health.put([typedRow('hiv', 'reactive', { referredTo: 'Clinic A; Clinic B; Clinic X' })], 'membership-demo-2')
    write(/^Referred to/, 'Clinic A; Clinic B; Clinic D')
    await save()
    expect(String(health.row('hiv')!.referredTo).split('; ').sort()).toEqual(['Clinic A', 'Clinic B', 'Clinic D', 'Clinic X'])
  })

  it.each([['the phone', 'Clinic A', null], ['the phone', 'Clinic A; Clinic Y', 'Clinic Y'], ['the hospital site', 'Clinic A', null], ['the hospital site', 'Clinic A; Clinic Y', 'Clinic Y']])(
    'a place taken off after a lost answer goes, where someone else had cleared the one beside it (%s, put right to “%s”)', async (site, typed, left) => {
      health.other('hiv', 'reactive', { referredTo: 'Clinic A' })
      await (site === 'the phone' ? open : openOnHospital)({ [HIV]: 'reactive' })
      health.other('hiv', 'reactive', { referredTo: null })
      write(/^Referred to/, 'Clinic A; Clinic X')
      health.saves = [undefined as unknown as Fate, 'lost']
      await save()
      expect(health.row('hiv')!.referredTo).toBe('Clinic X')
      write(/^Referred to/, typed)
      await save()
      expect(health.row('hiv')!.referredTo).toBe(left)
      expect(field(/^Referred to/).value).toBe(left ?? '')
    })

  it('a referral someone else has cleared stays cleared with a tick alone, and only a place typed now is added', async () => {
    health.other('hiv', 'reactive', { referredTo: 'Clinic A' })
    health.other('syphilis', 'reactive', { referredTo: 'Clinic A' })
    await open({ [HIV]: 'reactive', [SYPHILIS]: 'reactive' })
    health.other('hiv', 'reactive', { referredTo: null })
    health.other('syphilis', 'reactive', { referredTo: null })
    tick(HIV, 'Post-test counselling given')
    tick(SYPHILIS, 'Post-test counselling given')
    fireEvent.change(within(group(SYPHILIS)).getByRole('textbox', { name: /^Referred to/ }), { target: { value: 'Clinic A; Clinic B' } })
    await save()
    expect(health.row('hiv')).toMatchObject({ referredTo: null, posttestCounselled: true })
    expect(health.row('syphilis')).toMatchObject({ referredTo: 'Clinic B', posttestCounselled: true })
  })

  /** This volunteer's own HIV result, then "Ada" typed alone and sent by the phone, with this page's read just after it lost. */
  const nameSentUnread = async (result: string) => {
    await open()
    choose(HIV, result)
    health.saves = ['never']
    await save()
    await phoneSends()
    await waitFor(() => expect(box(HIV).value).toBe(result))
    write(/^Tested by/, 'Ada')
    health.signal = false
    await save()
    health.signal = true
    // The phone sends it straight away or reads first; the page's own read just after it never arrives.
    const answer = api.outreachSensitiveTests.getMockImplementation()!
    api.outreachSensitiveTests.mockImplementation(async (...asked: unknown[]) => { if (health.row('hiv')!.testerName === 'Ada') throw NO_SIGNAL; return answer(...asked) })
    await phoneSends()
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 50) }) })
    api.outreachSensitiveTests.mockImplementation(answer)
    expect(health.row('hiv')).toMatchObject({ result, testerName: 'Ada' })
  }
  it.each(['a tick', 'a counsellor', 'another result'])('a name the phone has just sent stays with %s saved before it is read again', async what => {
    await nameSentUnread('reactive')
    if (what === 'a tick') tick(HIV, 'Post-test counselling given')
    else if (what === 'a counsellor') fireEvent.change(within(region()).getByRole('textbox', { name: new RegExp(`^${SENSITIVE_COUNSELLOR_LABEL}`) }), { target: { value: 'Bola' } })
    else choose(HIV, 'invalid')
    await save()
    expect(health.row('hiv')).toMatchObject({ testerName: 'Ada', ...(what === 'a tick' ? { posttestCounselled: true } : what === 'a counsellor' ? { counsellorName: 'Bola' } : { result: 'invalid' }) })
  })

  it('a result this volunteer changed since is never said to be someone else’s once the signal is back', async () => {
    await nameSentUnread('non_reactive')
    choose(HIV, 'reactive')
    await save()
    expect(says(SENSITIVE_SAVED)).toBe(true)
    const reads = api.outreachSensitiveTests.mock.calls.length
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await phoneSends()
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 50) }) })
    expect(api.outreachSensitiveTests.mock.calls.length).toBeGreaterThanOrEqual(reads)
    expect(says(namesPassedText([HIV]))).toBe(false)
    expect([field(/^Tested by/).value, unsavedTestResults()]).toEqual(['', false])
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Ada' })
  })

  it('a result chosen over someone else’s goes over it, though a name of this phone’s hasn’t been read since it was sent', async () => {
    await nameSentUnread('reactive')
    health.other('hiv', 'non_reactive')
    choose(SYPHILIS, 'non_reactive')
    await save()
    await waitFor(() => expect(box(HIV).value).toBe('non_reactive'))
    choose(HIV, 'reactive')
    await save()
    // Theirs was on screen, and this was chosen over it.
    expect(health.row('hiv')!.result).toBe('reactive')
    expect([says(SENSITIVE_SAVED), says(theirsStaysText([HIV]))]).toEqual([true, false])
  })

  it('a result this volunteer changed with no signal is never said to be someone else’s once the phone has sent it', async () => {
    await nameSentUnread('non_reactive')
    health.signal = false
    choose(HIV, 'reactive')
    await save()
    expect(await kept()).toEqual(['hiv reactive'])
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Ada' }))
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 50) }) })
    expect(says(namesPassedText([HIV]))).toBe(false)
    expect([field(/^Tested by/).value, unsavedTestResults()]).toEqual(['', false])
  })

  /** A guardian's agreement typed alone for a result someone else has changed since: not added, and back in its boxes. */
  const agreementPutBack = async () => {
    await correctedSince()
    fireEvent.change(agreed(), { target: { value: 'guardian' } })
    write(/legal guardian’s name/, 'Mama Ngozi')
    await save()
    expect(says(namesPassedText([HIV]))).toBe(true)
    expect([agreed().value, field(/legal guardian’s name/).value]).toEqual(['guardian', 'Mama Ngozi'])
  }
  it.each([['typed here', false], ['put back by the page', true]])('who agreed taken back to “Not recorded” leaves nothing that leaving asks about (%s)', async (_from, back) => {
    if (back) await agreementPutBack()
    else {
      await open()
      fireEvent.change(agreed(), { target: { value: 'guardian' } })
      write(/legal guardian’s name/, 'Mama Ngozi')
    }
    expect(unsavedTestResults()).toBe(true)
    fireEvent.change(agreed(), { target: { value: '' } })
    expect([field(/^Tested by/).value, agreed().value, unsavedTestResults()]).toEqual(['', '', false])
  })
  it('what the page put back in its boxes stays there while someone else’s results are shown, and goes with the next new result', async () => {
    await correctedSince()
    // Hepatitis B, kept with no signal, is stopped by someone else's.
    health.signal = false
    choose(HBSAG, 'reactive')
    await save()
    health.other('hbsag', 'non_reactive')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH)).toBe(true))
    health.other('hiv', 'invalid')
    write(/^Tested by/, 'Ada')
    fireEvent.change(agreed(), { target: { value: 'guardian' } })
    write(/legal guardian’s name/, 'Mama Ngozi')
    await save()
    const boxes = () => [field(/^Tested by/).value, agreed().value, field(/legal guardian’s name/).value, unsavedTestResults()]
    expect(boxes()).toEqual(['Ada', 'guardian', 'Mama Ngozi', true])
    await press('Show their results')
    await waitFor(() => expect(says(shownNowText([HBSAG]))).toBe(true))
    expect(box(HBSAG).value).toBe('non_reactive')
    expect(boxes()).toEqual(['Ada', 'guardian', 'Mama Ngozi', true])
    choose(HBSAG, 'reactive')
    await save()
    expect(health.row('hbsag')).toMatchObject({ result: 'reactive', testerName: 'Ada', consentMethod: 'guardian', guardianName: 'Mama Ngozi' })
    expect([field(/^Tested by/).value, agreed().value, unsavedTestResults()]).toEqual(['', '', false])
  })
  it('who agreed, put back and then changed to themselves: once it is saved, nothing is left that leaving asks about', async () => {
    await agreementPutBack()
    fireEvent.change(agreed(), { target: { value: 'self' } })
    choose(HBSAG, 'non_reactive')
    await save()
    expect(health.row('hbsag')).toMatchObject({ consentMethod: 'self', guardianName: null })
    expect([agreed().value, unsavedTestResults()]).toEqual(['', false])
  })
  it('a guardian’s agreement put back stays whole while something is ticked on another result, and goes with the next one', async () => {
    health.other('syphilis', 'reactive', { consentMethod: 'guardian', guardianName: 'Papa Emeka', testerName: 'Ada' })
    await agreementPutBack()
    tick(SYPHILIS, 'Post-test counselling given')
    await save()
    expect(health.row('syphilis')).toMatchObject({ posttestCounselled: true, guardianName: 'Papa Emeka' })
    expect([agreed().value, field(/legal guardian’s name/).value, unsavedTestResults()]).toEqual(['guardian', 'Mama Ngozi', true])
    choose(HBSAG, 'non_reactive')
    await save()
    expect(health.row('hbsag')).toMatchObject({ consentMethod: 'guardian', guardianName: 'Mama Ngozi' })
    expect(unsavedTestResults()).toBe(false)
  })

  it('a name kept before that couldn’t be added is the one put back, not the one a new result was saved with', async () => {
    await correctedSince()
    write(/^Tested by/, 'Ada')
    health.signal = false
    await save()
    health.signal = true
    write(/^Tested by/, 'Bola')
    choose(HBSAG, 'non_reactive')
    await save()
    expect(health.row('hbsag')).toMatchObject({ testerName: 'Bola' })
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Other Tester' })
    expect(field(/^Tested by/).value).toBe('Ada')
  })

  it('a name put back stays for the next result, though the one ticked has the same name already', async () => {
    health.other('syphilis', 'reactive', { testerName: 'Ada' })
    await correctedSince()
    write(/^Tested by/, 'Ada')
    await save()
    expect(field(/^Tested by/).value).toBe('Ada')
    tick(SYPHILIS, 'Post-test counselling given')
    await save()
    expect([field(/^Tested by/).value, unsavedTestResults()]).toEqual(['Ada', true])
    choose(HBSAG, 'non_reactive')
    await save()
    expect(health.row('hbsag')).toMatchObject({ testerName: 'Ada' })
    expect(unsavedTestResults()).toBe(false)
  })

  it.each(['by the page', 'by the phone'])('a name put back in its box (sent %s) never goes on someone else’s other result with a tick, and stays for the next one', async how => {
    health.other('syphilis', 'reactive', { testerName: null })
    await open({ [HIV]: '', [SYPHILIS]: 'reactive' })
    choose(HIV, 'non_reactive')
    health.saves = ['never']
    await save()
    await phoneSends()
    await waitFor(() => expect(health.row('hiv')).toMatchObject({ result: 'non_reactive' }))
    await waitFor(() => expect(box(HIV).value).toBe('non_reactive'))
    health.other('hiv', 'reactive')
    write(/^Tested by/, 'Ada')
    if (how === 'by the phone') health.signal = false
    await save()
    health.signal = true
    if (how === 'by the phone') await phoneSends()
    await waitFor(() => expect(says(namesPassedText([HIV]))).toBe(true))
    expect(field(/^Tested by/).value).toBe('Ada')
    tick(SYPHILIS, 'Post-test counselling given')
    await save()
    expect(health.row('syphilis')).toMatchObject({ testerName: null, posttestCounselled: true })
    expect(field(/^Tested by/).value).toBe('Ada')
    choose(HBSAG, 'non_reactive')
    await save()
    expect(health.row('hbsag')).toMatchObject({ testerName: 'Ada' })
    expect(health.row('hiv')).toMatchObject({ testerName: 'Other Tester' })
  })

  it('the phone’s own round tells the page that a name wasn’t added, though nothing else was sent', async () => {
    await correctedSince()
    write(/^Tested by/, 'Ada')
    health.signal = false
    await save()
    expect(says('will be sent when there is signal')).toBe(true)
    health.signal = true
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    await waitFor(() => expect(says(namesPassedText([HIV]))).toBe(true))
    expect(says('will be sent when there is signal')).toBe(false)
    expect([await store.list(), field(/^Tested by/).value]).toEqual([[], 'Ada'])
  })

  it('a clinic put right twice, with both answers lost, leaves only the last one', async () => {
    await open()
    choose(HIV, 'reactive')
    for (const place of ['Clinic A', 'Clinic A; Clinic B']) {
      write(/^Referred to/, place)
      health.saves = ['lost']
      await save()
    }
    expect(health.row('hiv')!.referredTo).toBe('Clinic A; Clinic B')
    health.put([typedRow('hiv', 'reactive', { referredTo: 'Clinic A; Clinic B', posttestCounselled: true })])
    write(/^Referred to/, 'Clinic C')
    await save()
    expect(health.row('hiv')).toMatchObject({ referredTo: 'Clinic C', posttestCounselled: true })
  })

  it('the same with no signal: when the phone sends it later, nothing of it goes, and nothing stays that looks like a result', async () => {
    await correctedSince()
    write(/^Tested by/, 'Ada')
    health.signal = false
    await save()
    expect(await kept()).toEqual(['hiv non_reactive'])
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(namesPassedText([HIV]))).toBe(true))
    expect(says(SENSITIVE_SENT)).toBe(false)
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Other Tester', referredTo: 'Demo Clinic' })
    expect(await store.list()).toEqual([])
    expect(box(HIV).value).toBe('reactive')
  })

  it('a name typed alone is saved where the result there is still the same', async () => {
    await correctedSince()
    health.put([typedRow('hiv', 'non_reactive')], 'membership-demo-2')
    write(/^Tested by/, 'Ada')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Ada' })
    expect(says('wasn’t added')).toBe(false)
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
    expect(says(SENSITIVE_KEPT_CLASH_UNREAD)).toBe(true)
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

const TESTED = /^Tested by/
const COUNSELLED = /Tested and counselled by/
const GUARDIAN = /legal guardian’s name/
const agree = (value: string) => fireEvent.change(agreed(), { target: { value } })
const OFF = (test: string) => new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test } })
const PAUSED = new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' })
const row = async (test: string) => (await store.list()).flatMap(entry => entry.tests).find(one => one.test === test)

describe('names and agreements, each on the result they were typed for', () => {
  const nurse = { testerName: 'Demo Nurse', counsellorName: 'Demo Nurse', consented: true, consentMethod: 'self', consentNoticeVersion: '1' }

  it('a kept follow-up never fills the fields with the saved result’s people, nor puts them on the next test', async () => {
    health.other('hiv', 'reactive', nurse)
    await open({ [HIV]: 'reactive' })
    tick(HIV, 'Post-test counselling given')
    health.saves = ['never']
    await save()
    expect([field(TESTED).value, field(COUNSELLED).value, agreed().value]).toEqual(['', '', ''])
    choose(SYPHILIS, 'non_reactive')
    await save()
    expect(health.row('syphilis')).toMatchObject({ result: 'non_reactive', testerName: null, counsellorName: null, consented: false })
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: true, ...nurse })
  })

  it('nor do the names someone else gave a result this phone stopped', async () => {
    await keep({ tests: [input('hiv', 'non_reactive')], base: { hiv: null } })
    health.other('hiv', 'reactive', { ...nurse, consentMethod: 'guardian', guardianName: 'Demo Parent' })
    await open({ [HIV]: 'non_reactive' })
    await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH)).toBe(true))
    expect([field(TESTED).value, field(COUNSELLED).value, agreed().value]).toEqual(['', '', ''])
    choose(SYPHILIS, 'non_reactive')
    await save()
    expect(health.row('syphilis')).toMatchObject({ testerName: null, consented: false, guardianName: null })
    expect(await row('hiv')).toMatchObject({ result: 'non_reactive', testerName: null })
  })

  it.each([
    ['a follow-up on one', () => { tick(HIV, 'Post-test counselling given') }, 'reactive'],
    ['one put back', () => { choose(HIV, '') }, undefined],
  ] as const)('a corrected name reaches every kept result that showed it, saved with %s', async (_what, also, hiv) => {
    await keep({ tests: [input('hiv', 'reactive', { testerName: 'Testr B' }), input('syphilis', 'non_reactive', { testerName: 'Testr B' })], base: { hiv: null, syphilis: null } })
    health.reads = ['never', 'never']
    health.signal = false
    await open({ [HIV]: 'reactive', [SYPHILIS]: 'non_reactive' })
    write(TESTED, 'Tester B')
    also()
    await save()
    health.signal = true
    await phoneSends()
    expect(health.row('syphilis')).toMatchObject({ testerName: 'Tester B' })
    expect(health.row('hiv')?.result).toBe(hiv)
    if (hiv) expect(health.row('hiv')).toMatchObject({ testerName: 'Tester B', posttestCounselled: true })
  })

  it('a name corrected for a kept result never goes on a saved one with a follow-up ticked', async () => {
    health.other('hiv', 'reactive', nurse)
    await keep({ tests: [input('syphilis', 'non_reactive', { testerName: 'Testr B', consented: true, consentMethod: 'guardian', guardianName: 'Demo Parnt', consentNoticeVersion: '1' })], base: { syphilis: null } })
    health.saves = ['never']
    await open({ [HIV]: 'reactive', [SYPHILIS]: 'non_reactive' })
    write(TESTED, 'Tester B')
    write(GUARDIAN, 'Demo Parent')
    tick(HIV, 'Post-test counselling given')
    await save()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: true, guardianName: null, ...nurse })
    expect(health.row('syphilis')).toMatchObject({ testerName: 'Tester B', consentMethod: 'guardian', guardianName: 'Demo Parent' })
  })

  it('a guardian’s name never turns a result the person agreed to themselves into one a guardian agreed', async () => {
    await keep({ tests: [input('hbsag', 'non_reactive'), input('hiv', 'non_reactive', { consented: true, consentMethod: 'self', consentNoticeVersion: '1' })], base: { hbsag: null, hiv: null } })
    health.signal = false
    await open({ [HIV]: 'non_reactive', [HBSAG]: 'non_reactive' })
    agree('guardian')
    write(GUARDIAN, 'Demo Parent')
    await save()
    expect(await row('hiv')).toMatchObject({ consentMethod: 'self', guardianName: null })
  })

  it('names typed for a switched-off test never go on another kept result at the next save', async () => {
    await open()
    choose(HIV, 'reactive')
    write(TESTED, 'Tester A')
    agree('self')
    health.saves = ['never']
    await save()
    choose(SYPHILIS, 'reactive')
    write(TESTED, 'Tester B')
    agree('guardian')
    write(GUARDIAN, 'Demo Parent')
    health.saves = [OFF('syphilis'), 'never']
    await save()
    expect(says(testOffText(SYPHILIS))).toBe(true)
    await save()
    expect(health.row('hiv')).toMatchObject({ testerName: 'Tester A', consentMethod: 'self', guardianName: null })
  })

  it('a name corrected as the phone sends the result is still saved on it', async () => {
    await keep({ tests: [input('hiv', 'non_reactive', { testerName: 'Testr B' })], base: { hiv: null } })
    health.signal = false
    await open({ [HIV]: 'non_reactive' })
    write(TESTED, 'Tester B')
    health.signal = true
    await phoneSends()
    await waitFor(async () => expect(await kept()).toEqual([]))
    expect(health.row('hiv')).toMatchObject({ testerName: 'Testr B' })
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Tester B' })
    expect(says(SENSITIVE_SAVED)).toBe(true)
  })

  it.each([['the phone site', open], ['the hospital EHR’s site', openOnHospital]] as const)('an agreement taken back after an answer was lost is taken back in Health ID (%s)', async (_where, start) => {
    await start()
    choose(HIV, 'non_reactive')
    write(TESTED, 'Wrong Name')
    agree('self')
    health.saves = ['lost']
    await save()
    expect(health.row('hiv')).toMatchObject({ testerName: 'Wrong Name', consentMethod: 'self' })
    write(TESTED, '')
    agree('')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: null, consented: false, consentMethod: null })
  })

  it('a follow-up never puts an old tester or agreement back over ones corrected since', async () => {
    health.other('hiv', 'reactive', nurse)
    await open({ [HIV]: 'reactive' })
    tick(HIV, 'Post-test counselling given')
    health.saves = ['never']
    await save()
    health.other('hiv', 'reactive', { testerName: 'Right Tester', counsellorName: 'Demo Nurse', consented: true, consentMethod: 'guardian', guardianName: 'Demo Parent', consentNoticeVersion: '1' })
    await phoneSends()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: true, testerName: 'Right Tester', consentMethod: 'guardian', guardianName: 'Demo Parent' })
    expect(await kept()).toEqual([])
  })

  it('names typed here stay on the result when the signal drops after someone else’s was met', async () => {
    await openOnHospital()
    choose(HIV, 'reactive')
    write(TESTED, 'Tester B')
    agree('self')
    health.other('hiv', 'reactive', { consented: true, consentMethod: 'guardian', guardianName: 'Demo Parent', consentNoticeVersion: '1' })
    health.saves = [new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }), 'never']
    await save()
    expect(says(SENSITIVE_NEEDS_SIGNAL)).toBe(true)
    await save()
    expect(health.row('hiv')).toMatchObject({ testerName: 'Tester B', consentMethod: 'self', guardianName: null })
  })

  it('correcting one of two kept results keeps its own tester and agreement', async () => {
    await keep({ tests: [input('hiv', 'reactive', { testerName: 'Tester A', consented: true, consentMethod: 'self', consentNoticeVersion: '1' }), input('syphilis', 'non_reactive', { testerName: 'Tester B' })],
      base: { hiv: null, syphilis: null } })
    health.signal = false
    await open({ [HIV]: 'reactive', [SYPHILIS]: 'non_reactive' })
    expect(field(TESTED).value).toBe('')
    choose(HIV, 'non_reactive')
    await save()
    expect(await row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Tester A', consentMethod: 'self' })
    expect(await row('syphilis')).toMatchObject({ testerName: 'Tester B' })
  })

  it('names that went on no result are said to have gone on none', async () => {
    health.other('hiv', 'reactive', nurse)
    await open({ [HIV]: 'reactive' })
    write(TESTED, 'Tester C')
    await save()
    expect(says(SENSITIVE_NAMES_ALONE)).toBe(true)
    expect(health.sent).toEqual([])
    expect(health.row('hiv')).toMatchObject(nurse)
  })

  it('the same beside a save that did send something', async () => {
    await keep({ tests: [input('hiv', 'non_reactive', { testerName: 'Tester A' }), input('syphilis', 'non_reactive', { testerName: 'Tester B' })], base: { hiv: null, syphilis: null } })
    health.saves = ['never']
    await open({ [HIV]: 'non_reactive', [SYPHILIS]: 'non_reactive' })
    write(TESTED, 'Tester C')
    await save()
    expect(says(SENSITIVE_NAMES_NOT_USED)).toBe(true)
    expect([health.row('hiv')?.testerName, health.row('syphilis')?.testerName]).toEqual(['Tester A', 'Tester B'])
  })

  it('two volunteers on one phone with no signal: each test keeps its own tester', async () => {
    health.signal = false
    const page = await open({ [HIV]: '' })
    choose(HIV, 'reactive')
    write(TESTED, 'Tester A')
    agree('self')
    await save()
    page.unmount()
    await open({ [HIV]: 'reactive' })
    choose(SYPHILIS, 'non_reactive')
    write(TESTED, 'Tester B')
    await save()
    expect(await row('hiv')).toMatchObject({ testerName: 'Tester A', consentMethod: 'self' })
    expect(await row('syphilis')).toMatchObject({ testerName: 'Tester B' })
    health.signal = true
    await phoneSends()
    expect([health.row('hiv')?.testerName, health.row('syphilis')?.testerName]).toEqual(['Tester A', 'Tester B'])
  })
})

describe('two people follow up one result', () => {
  const reactive = { testerName: 'Demo Nurse' }
  it.each([['saved from the page', false], ['sent by the phone later', true]] as const)('both keep what they ticked and typed (%s)', async (_how, later) => {
    health.other('hiv', 'reactive', reactive)
    await open({ [HIV]: 'reactive' })
    tick(HIV, 'Post-test counselling given')
    fireEvent.change(within(group(HIV)).getByRole('textbox', { name: /Referred to/ }), { target: { value: 'Demo Clinic A' } })
    health.other('hiv', 'reactive', { ...reactive, resultGivenInPerson: true, referredTo: 'Demo Clinic B' })
    if (later) health.saves = ['never']
    await save()
    if (later) await phoneSends()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo Clinic B; Demo Clinic A' })
    expect(await kept()).toEqual([])
    expect(says('yours replaced theirs')).toBe(false)
  })

  it('a tick taken off here is taken off, whatever else they added', async () => {
    health.other('hiv', 'reactive', { ...reactive, posttestCounselled: true })
    await open({ [HIV]: 'reactive' })
    tick(HIV, 'Post-test counselling given')
    health.other('hiv', 'reactive', { ...reactive, posttestCounselled: true, resultGivenInPerson: true })
    await save()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: false, resultGivenInPerson: true })
  })
})

describe('a result is never lost, nor sent when it was corrected', () => {
  it('on the hospital EHR’s site, one taken back before it was ever sent isn’t sent with the next save', async () => {
    await openOnHospital()
    choose(HIV, 'reactive')
    health.saves = ['never']
    await save()
    choose(HIV, '')
    choose(SYPHILIS, 'non_reactive')
    await save()
    expect(health.sent).toEqual([['syphilis non_reactive']])
    expect(health.row('hiv')).toBeUndefined()
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toMatch(/reactive|syphilis/)
    expect(localStorage.length).toBe(0)
  })

  it('nor over what a nurse recorded, put back here', async () => {
    health.other('hiv', 'non_reactive')
    await openOnHospital({ [HIV]: 'non_reactive' })
    choose(HIV, 'reactive')
    health.saves = ['never']
    await save()
    choose(HIV, 'non_reactive')
    choose(SYPHILIS, 'non_reactive')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Other Tester' })
  })

  it('every test switched off is named, and so is one that met no signal', async () => {
    await openOnHospital()
    choose(HIV, 'reactive')
    choose(SYPHILIS, 'reactive')
    choose(HBSAG, 'reactive')
    health.saves = [OFF('hiv'), OFF('syphilis')]
    await save()
    expect(says(testOffText(HIV, SYPHILIS))).toBe(true)
    expect(health.sent).toEqual([['hbsag reactive']])
  })

  it('one switched off and the other with no signal: both are said not to be saved', async () => {
    await openOnHospital()
    choose(HIV, 'reactive')
    choose(SYPHILIS, 'reactive')
    health.saves = [OFF('hiv'), 'never']
    await save()
    expect(says(testOffText(HIV))).toBe(true)
    expect(says(alsoNotSavedText([SYPHILIS], false))).toBe(true)
  })

  it('a kept result corrected while its test is off: the old one is never sent, and the corrected one goes once it is on again', async () => {
    const page = await open()
    choose(HIV, 'reactive')
    health.saves = ['never']
    await save()
    health.offered = ['hbsag', 'syphilis']
    choose(HIV, 'non_reactive')
    await save()
    expect(says(testOffText(HIV))).toBe(true)
    await phoneSends()
    expect(health.sent).toEqual([])
    expect(await kept()).toEqual(['hiv non_reactive'])
    health.offered = ['hiv', 'hbsag', 'syphilis']
    page.unmount()
    await open({ [HIV]: 'non_reactive' })
    await waitFor(() => expect(health.sent).toEqual([['hiv non_reactive']]))
  })

  it('stopped because its test was switched off, and it is on again: sent when the person is opened', async () => {
    await keep({ tests: [input('syphilis', 'reactive')], base: { syphilis: null } })
    health.offered = ['hiv', 'hbsag']
    await phoneSends()
    expect(await kept()).toEqual(['syphilis reactive'])
    health.offered = ['hiv', 'hbsag', 'syphilis']
    await open({ [SYPHILIS]: 'reactive' })
    await waitFor(async () => expect(await kept()).toEqual([]))
    expect(health.sent).toEqual([['syphilis reactive']])
    expect(says('switched off')).toBe(false)
  })

  it('kept by an earlier version of the site, all refused as one test was off: the others go when the person is opened', async () => {
    await keep({ tests: [input('hiv', 'reactive'), input('syphilis', 'non_reactive')], base: { hiv: null, syphilis: null }, state: 'refused', refusal: SENSITIVE_TEST_OFF })
    health.offered = ['hiv', 'hbsag']
    await open({ [HIV]: 'reactive' })
    await waitFor(async () => expect(await kept()).toEqual(['syphilis non_reactive']))
    expect(health.sent).toEqual([['hiv reactive']])
    expect(says(keptOffText('syphilis', 'non_reactive'))).toBe(true)
  })

  it('the session ends during a save: the result stays on this phone, and goes after signing in again', async () => {
    await open()
    choose(HIV, 'reactive')
    health.saves = [new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' })]
    await save()
    expect(await kept()).toEqual(['hiv reactive'])
    expect(says(SENSITIVE_KEPT_SESSION)).toBe(true)
    await phoneSends()
    expect(health.sent).toEqual([['hiv reactive']])
  })

  it('it is written on this phone before it is sent, so closing the app during a save loses nothing', async () => {
    const answers = gate()
    const page = await open()
    choose(HIV, 'reactive')
    health.saves = [{ arrives: answers.wait }]
    await press('Save results')
    await waitFor(async () => expect(await kept()).toEqual(['hiv reactive']))
    page.unmount()
    expect(await kept()).toEqual(['hiv reactive'])
    expect((await store.list())[0]!.accountId).toBe(ACCOUNT)
    await answers.open()
  })

  it('the group is paused: the result waits here, says so, and goes once it is open again', async () => {
    await open()
    choose(HIV, 'reactive')
    health.saves = [PAUSED, PAUSED]
    await save()
    expect(says(SENSITIVE_KEPT_PAUSED)).toBe(true)
    await phoneSends()
    expect(await kept()).toEqual(['hiv reactive'])
    expect(says('couldn’t accept')).toBe(false)
    await phoneSends()
    expect(health.sent).toEqual([['hiv reactive']])
  })

  it.each([403, 404, 409, 410])('an answer that names no reason (%s) never takes a result, or its correction, off the phone: it goes later', async (status) => {
    await open()
    choose(HIV, 'non_reactive')
    health.saves = [new HidApiError(status, 'x')]
    await save()
    expect(await kept()).toEqual(['hiv non_reactive'])
    choose(HIV, 'reactive')
    health.saves = [new HidApiError(status, 'x')]
    await save()
    expect(says('couldn’t accept')).toBe(false)
    expect(await kept()).toEqual(['hiv reactive'])
    await phoneSends()
    expect(health.row('hiv')!.result).toBe('reactive')
    expect(await kept()).toEqual([])
  })

  it('the same on the hospital EHR’s site, where nothing is kept: said to go on paper', async () => {
    await openOnHospital()
    choose(HIV, 'reactive')
    health.saves = [PAUSED]
    await save()
    expect(says(SENSITIVE_GROUP_PAUSED)).toBe(true)
    expect(box(HIV).value).toBe('reactive')
  })

  it('an answer nobody expects is said, with nothing typed too', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null } })
    health.saves = ['never', new HidApiError(418, 'x', { code: 'SOMETHING_ELSE' })]
    await open({ [HIV]: 'reactive' })
    await save()
    expect(says(SENSITIVE_FAILED) || says('couldn’t accept')).toBe(true)
    expect(await kept()).toEqual(['hiv reactive'])
  })

  it('storage that can’t be written: one put back is said to be on the phone still', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null } })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    const change = store.change
    store.change = () => Promise.reject(new Error('full'))
    choose(HIV, '')
    await save()
    store.change = change
    expect(says(notTakenOffText([HIV]))).toBe(true)
  })
})

describe('what is typed and not saved yet', () => {
  it('stays on screen, locked, when a read says its test is off, and Save names it', async () => {
    health.other('hbsag', 'non_reactive')
    await keep({ tests: [input('hbsag', 'reactive')], base: { hbsag: null } })
    health.signal = false
    await open({ [HBSAG]: 'reactive' })
    choose(HIV, 'reactive')
    health.offered = ['hbsag', 'syphilis']
    health.signal = true
    await phoneSends()
    await press('Show their results')
    await waitFor(() => expect(says(SENSITIVE_OFF_HERE)).toBe(true))
    expect(box(HIV).value).toBe('reactive')
    expect(box(HIV).disabled).toBe(true)
    await save()
    expect(says(testOffText(HIV))).toBe(true)
  })

  it('leaving, closing the page and signing out all ask first, until it is saved', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const page = await open()
    expect(leaveHealthChecks()).toBe(true)
    choose(HIV, 'reactive')
    expect(leaveHealthChecks()).toBe(false)
    expect(ask).toHaveBeenCalledWith('You have results that aren’t saved. Leave anyway?')
    expect(unsavedTestResults()).toBe(true)
    const closing = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(closing)
    expect(closing.defaultPrevented).toBe(true)
    await save()
    expect(leaveHealthChecks()).toBe(true)
    expect(unsavedTestResults()).toBe(false)
    write(TESTED, 'Tester A')
    expect(leaveHealthChecks()).toBe(false)
    page.unmount()
    expect(leaveHealthChecks()).toBe(true)
  })

  it('the hospital EHR’s site asks too', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await openOnHospital()
    choose(HIV, 'reactive')
    expect(leaveHealthChecks()).toBe(false)
  })
})

describe('a person opened with no signal', () => {
  it('earlier results are said not to be shown, never “Not recorded”', async () => {
    health.other('hiv', 'reactive')
    health.signal = false
    await open({ [HIV]: '' })
    expect(says(SENSITIVE_EARLIER_UNKNOWN)).toBe(true)
    expect(within(region()).queryByText('Not recorded')).toBeNull()
    expect(box(HIV).selectedOptions[0]!.textContent).toBe(SENSITIVE_NOT_SHOWN)
  })

  it('with signal, a test with no result is “Not recorded”', async () => {
    await open({ [HIV]: '' })
    expect(says(SENSITIVE_EARLIER_UNKNOWN)).toBe(false)
    expect(box(HIV).selectedOptions[0]!.textContent).toBe('Not recorded')
  })
})

describe('what this volunteer takes off once its answer was lost', () => {
  const ALONE = { resultGivenInPerson: true, referredTo: 'Demo Clinic A' }
  it.each([
    ['nobody else', null, { referredTo: null }],
    ['the nurse’s own clinic stays', { ...ALONE, referredTo: 'Demo Clinic A; Demo Clinic N', testerName: 'Demo Nurse' }, { referredTo: 'Demo Clinic N', testerName: 'Demo Nurse' }],
    ['joined the other way round', { ...ALONE, referredTo: 'Demo Clinic N; Demo Clinic A', testerName: 'Demo Nurse' }, { referredTo: 'Demo Clinic N', testerName: 'Demo Nurse' }],
  ])('a tick and a clinic stay off, though someone recorded the same result since: %s', async (_who, nurse, left) => {
    await open()
    choose(HIV, 'reactive')
    tick(HIV, 'Result given to them in person')
    write(/Referred to/, 'Demo Clinic A')
    health.saves = ['lost']
    await save()
    if (nurse) health.other('hiv', 'reactive', nurse)
    tick(HIV, 'Result given to them in person')
    write(/Referred to/, '')
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', resultGivenInPerson: false, ...left })
  })
})

describe('what the phone did while the person was open', () => {
  it('a test typed and not saved yet is named beside what was sent', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null } })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    choose(SYPHILIS, 'non_reactive')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(`${SENSITIVE_SENT} ${notSavedYetText([SYPHILIS])}`)).toBe(true))
    expect(box(SYPHILIS).value).toBe('non_reactive')
    await save()
    expect(says(notSavedYetText([SYPHILIS]))).toBe(false)
    expect(health.row('syphilis')!.result).toBe('non_reactive')
  })

  it('a result put back that someone else changed since: theirs stays, never said to be sent', async () => {
    health.other('hiv', 'non_reactive')
    await open({ [HIV]: 'non_reactive' })
    choose(HIV, 'reactive')
    health.saves = ['lost']
    await save()
    choose(HIV, 'non_reactive')
    health.reads = ['never']
    health.saves = ['never']
    await save()
    health.other('hiv', 'invalid')
    await phoneSends()
    await waitFor(() => expect(says(theirsStaysText([HIV]))).toBe(true))
    expect(says(SENSITIVE_SENT)).toBe(false)
    expect(health.row('hiv')).toMatchObject({ result: 'invalid', testerName: 'Other Tester' })
  })

  it('past their 14 days they are said to be removed, never sent', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null }, savedAt: new Date(Date.now() - QUEUE_MAX_AGE_MS - 1000).toISOString() })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    await act(async () => { await purgeExpiredOutreachQueue() })
    await waitFor(() => expect(says(SENSITIVE_EXPIRED)).toBe(true))
    expect(says(SENSITIVE_SENT)).toBe(false)
    expect(await kept()).toEqual([])
  })

  it('one past its 14 days that was sent is said to be sent', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null }, savedAt: new Date(Date.now() - QUEUE_MAX_AGE_MS - 1000).toISOString() })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    expect(says(SENSITIVE_EXPIRED)).toBe(false)
    expect(health.sent).toEqual([['hiv reactive']])
  })
})

/** This phone's storage fails (writes, and with `reads` reads too) until it is put right. */
function storageFails({ reads = false, writes = true } = {}) {
  const spies = [...(writes ? [vi.spyOn(store, 'change').mockRejectedValue(new Error('storage'))] : []), ...(reads ? [vi.spyOn(store, 'list').mockRejectedValue(new Error('storage'))] : [])]
  return () => { for (const spy of spies) spy.mockRestore() }
}
const NURSE = { testerName: 'Demo Nurse', consented: true, consentMethod: 'guardian', guardianName: 'Demo Parent' }

describe('the phone sends a result while it is being corrected', () => {
  /** A slip over what the nurse recorded, kept with no signal. */
  async function slipKept(change: () => void = () => undefined, result = 'non_reactive', values: Record<string, unknown> = NURSE) {
    health.other('hiv', result, values)
    await open({ [HIV]: result })
    health.signal = false
    choose(HIV, 'reactive')
    change()
    await save()
    expect(await kept()).toEqual(['hiv reactive'])
  }

  it.each([true, false])('corrected before Save, the correction goes over the slip, never stopped as someone else’s (signal at Save: %s)', async (signal) => {
    await slipKept()
    choose(HIV, 'invalid')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    expect(health.row('hiv')!.result).toBe('reactive')
    expect(box(HIV).value).toBe('invalid')
    health.signal = signal
    await save()
    health.signal = true
    await phoneSends()
    expect(health.row('hiv')!.result).toBe('invalid')
    expect(await kept()).toEqual([])
    expect(says('Someone else')).toBe(false)
    expect(says('yours replaced theirs')).toBe(false)
  })

  it.each([true, false])('put back before Save, it is as the nurse recorded it, with who tested and agreed (signal at Save: %s)', async (signal) => {
    await slipKept()
    choose(HIV, 'non_reactive')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    health.signal = signal
    await save()
    health.signal = true
    await phoneSends()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', ...NURSE })
    expect(says('Someone else')).toBe(false)
  })

  it('put back and saved while the slip is on its way, it is as the nurse recorded it', async () => {
    await slipKept()
    choose(HIV, 'non_reactive')
    health.signal = true
    const way = gate()
    health.saves = [{ answers: way.wait }]
    let sending: Promise<unknown> = Promise.resolve()
    await act(async () => { sending = sendSensitiveNow((await store.list())[0]!.entryId) })
    await act(async () => { fireEvent.click(within(region()).getByRole('button', { name: 'Save results' })) })
    await way.open()
    await act(async () => { await sending })
    await waitFor(() => expect(within(region()).getByRole('button', { name: 'Save results' })).toBeTruthy(), { timeout: 5000 })
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', ...NURSE })
    expect(says('Someone else')).toBe(false)
    expect(await kept()).toEqual([])
  })

  it('a follow-up corrected as it goes: what was taken off stays off, and the wrong clinic goes', async () => {
    await slipKept(() => { tick(HIV, 'Result given to them in person'); write(/Referred to/, 'Demo Clinic A') }, 'reactive', { testerName: 'Demo Nurse' })
    tick(HIV, 'Result given to them in person')
    write(/Referred to/, 'Demo Clinic B')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', resultGivenInPerson: false, referredTo: 'Demo Clinic B', testerName: 'Demo Nurse' })
  })

  it('results by two testers: the corrected one keeps its own', async () => {
    await keep({ tests: [input('hiv', 'reactive', { testerName: 'Tester A' }), input('syphilis', 'non_reactive', { testerName: 'Tester B' })], base: { hiv: null, syphilis: null } })
    health.signal = false
    await open({ [HIV]: 'reactive', [SYPHILIS]: 'non_reactive' })
    choose(HIV, 'non_reactive')
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Tester A' })
    expect(health.row('syphilis')).toMatchObject({ testerName: 'Tester B' })
  })

  it('a name entered alone never takes the place of the nurse’s on a result the phone sent', async () => {
    health.signal = false
    await open()
    choose(HIV, 'reactive')
    await save()
    health.other('hiv', 'reactive', NURSE)
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    write(/Tested by/, 'Tester B')
    fireEvent.change(agreed(), { target: { value: 'self' } })
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', ...NURSE })
    expect(says(SENSITIVE_NAMES_ALONE)).toBe(true)
  })
})

describe('a test this same volunteer recorded earlier', () => {
  it('repeated with no signal, the new result goes, and nobody else is said to have saved', async () => {
    health.put([typedRow('hiv', 'invalid', { testerName: 'Tester A' })])
    health.signal = false
    await open()
    choose(HIV, 'reactive')
    await save()
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    expect(health.row('hiv')).toMatchObject({ result: 'reactive' })
    expect(says('Someone else')).toBe(false)
  })

  it.each([
    ['someone else changed it since', () => health.other('hiv', 'invalid', { testerName: 'Other Tester', repeatedAfterInvalid: true }), SENSITIVE_KEPT_CLASH],
    ['it was recorded after this one was typed', () => { health.rows = health.rows.map(row => ({ ...row, recordedAt: new Date(Date.now() + 60_000).toISOString() })) }, SENSITIVE_KEPT_CLASH_OWN],
    ['it was a definite result, which wasn’t on screen', () => { health.rows = health.rows.map(row => ({ ...row, result: 'non_reactive' })) }, SENSITIVE_KEPT_CLASH_OWN],
  ])('is checked first where %s', async (_when, change, words) => {
    health.put([typedRow('hiv', 'invalid')])
    change()
    const before = health.row('hiv')!.result
    health.signal = false
    await open()
    choose(HIV, 'reactive')
    await save()
    health.signal = true
    await phoneSends()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(says(words)).toBe(true))
    expect(health.row('hiv')!.result).toBe(before)
    expect(await kept()).toEqual(['hiv reactive'])
  })
})

describe('when this phone’s storage fails', () => {
  it('for a moment, the save is tried again there', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null } })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    health.signal = true
    choose(HIV, 'non_reactive')
    vi.spyOn(store, 'change').mockRejectedValueOnce(new Error('storage'))
    await save()
    await phoneSends()
    expect(health.row('hiv')!.result).toBe('non_reactive')
    expect(await kept()).toEqual([])
    expect(says('Someone else')).toBe(false)
  })

  it('and a kept result can’t be changed, the page says the earlier one may still be sent, and what was typed stays', async () => {
    await keep({ tests: [input('hiv', 'reactive')], base: { hiv: null } })
    health.signal = false
    await open({ [HIV]: 'reactive' })
    const works = storageFails()
    choose(HIV, 'non_reactive')
    await save()
    expect(says(notReplacedText([HIV]))).toBe(true)
    expect(says(SENSITIVE_WAITING)).toBe(false)
    works()
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(earlierSentText([HIV]))).toBe(true))
    expect(box(HIV).value).toBe('non_reactive')
    await save()
    expect(health.row('hiv')!.result).toBe('non_reactive')
    expect(says(earlierSentText([HIV]))).toBe(false)
    expect(says('Someone else')).toBe(false)
  })

  it('and the change went to Health ID all the same, the result on screen is the one saved, and saving again clears the old one', async () => {
    await open()
    choose(HIV, 'reactive')
    health.saves = ['never']
    await save()
    const works = storageFails()
    choose(HIV, 'non_reactive')
    await save()
    expect(health.row('hiv')!.result).toBe('non_reactive')
    expect(says(SENSITIVE_SAVED)).toBe(true)
    expect(says(notReplacedText([HIV]))).toBe(true)
    expect(box(HIV).value).toBe('non_reactive')
    expect(says('Someone else')).toBe(false)
    works()
    await save()
    expect(await kept()).toEqual([])
    expect(health.row('hiv')!.result).toBe('non_reactive')
  })

  it('and what is kept can’t be read, nothing is said to be sent or gone', async () => {
    health.signal = false
    await open()
    choose(HIV, 'reactive')
    await save()
    const works = storageFails({ reads: true })
    await act(async () => { sensitiveChanged(); await Promise.resolve() })
    await waitFor(() => expect(says(SENSITIVE_UNREADABLE)).toBe(true))
    expect(says(SENSITIVE_SENT)).toBe(false)
    expect(box(HIV).value).toBe('reactive')
    health.signal = true
    await save()
    expect(box(HIV).value).toBe('reactive')
    expect(says(SENSITIVE_SENT)).toBe(false)
    works()
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    expect(says(SENSITIVE_UNREADABLE)).toBe(false)
    expect(health.row('hiv')!.result).toBe('reactive')
  })

  it('just after a save with no signal, the result stays on screen', async () => {
    health.signal = false
    await open()
    const list = store.list.bind(store)
    let written = false
    const change = store.change.bind(store)
    vi.spyOn(store, 'change').mockImplementation(update => { written = true; return change(update) })
    vi.spyOn(store, 'list').mockImplementation(() => (written ? Promise.reject(new Error('storage')) : list()))
    choose(HIV, 'reactive')
    await save()
    expect(box(HIV).value).toBe('reactive')
    expect(says(SENSITIVE_KEPT)).toBe(true)
  })

  it('and results are on this page only, it goes on saying so, and leaving asks first', async () => {
    setOutreachSensitiveStore(memorySensitiveStore())
    health.signal = false
    const page = await open()
    choose(HIV, 'reactive')
    await save()
    expect(says(SENSITIVE_KEPT_PAGE)).toBe(true)
    choose(SYPHILIS, 'non_reactive')
    expect(says(SENSITIVE_KEPT_PAGE)).toBe(true)
    expect(says(SENSITIVE_WAITING)).toBe(false)
    page.unmount()
    await open({ [HIV]: 'reactive' })
    await waitFor(() => expect(says(SENSITIVE_KEPT_PAGE)).toBe(true))
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(leaveHealthChecks()).toBe(false)
  })
})

describe('opened with no signal, then it comes back', () => {
  it('earlier results are read, with what was typed as it is, and Save sends at once', async () => {
    health.other('hiv', 'reactive')
    health.other('syphilis', 'non_reactive')
    health.signal = false
    await open()
    choose(HIV, 'non_reactive')
    health.signal = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(box(SYPHILIS).value).toBe('non_reactive'))
    expect(says(SENSITIVE_EARLIER_UNKNOWN)).toBe(false)
    expect(box(HIV).value).toBe('non_reactive')
    await save()
    expect(health.row('hiv')!.result).toBe('non_reactive')
    expect(says(sensitiveSavedOverText([HIV]))).toBe(true)
  })

  it('Health ID not available when it was opened is asked again at Save', async () => {
    health.reads = [new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' })]
    await open()
    choose(HIV, 'non_reactive')
    await save()
    expect(health.sent).toEqual([['hiv non_reactive']])
    expect(says(SENSITIVE_SAVED)).toBe(true)
  })
})

describe('typed over a result the phone has just sent, before Health ID is read again', () => {
  const NURSE = { testerName: 'Demo Nurse', consented: true, consentMethod: 'guardian', guardianName: 'Demo Parent' }
  /** The nurse's Non-reactive was on screen; this volunteer's slip over it was kept with no signal, then sent by the phone. */
  async function slipSent(read: Fate) {
    health.other('hiv', 'non_reactive', NURSE)
    await open({ [HIV]: 'non_reactive' })
    health.signal = false
    choose(HIV, 'reactive')
    await save()
    health.signal = true
    health.reads = [read]
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    expect(health.row('hiv')!.result).toBe('reactive')
  }
  const saveAndSend = async (signal: boolean) => {
    health.signal = signal
    await save()
    health.signal = true
    await phoneSends()
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 50) }) })
  }
  it.each([['the read failed', true, true], ['the read failed', true, false], ['the read came after', false, true], ['the read came after', false, false]] as const)(
    'the correction goes over the slip, as this volunteer’s own (%s: %s; signal at Save: %s)', async (_when, fails, signal) => {
      const slow = gate()
      await slipSent(fails ? 'never' : { answers: slow.wait })
      choose(HIV, 'invalid')
      await slow.open()
      await saveAndSend(signal)
      expect(health.row('hiv')!.result).toBe('invalid')
      expect(await kept()).toEqual([])
      expect(says('Someone else')).toBe(false)
    })
  it('put back, it is as the nurse recorded it', async () => {
    const slow = gate()
    await slipSent({ answers: slow.wait })
    choose(HIV, 'non_reactive')
    await slow.open()
    await saveAndSend(true)
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', ...NURSE })
    expect(says('Someone else')).toBe(false)
  })
})

describe('what someone else ticked on the same result, after a save here that never arrived', () => {
  it.each([['saved on the page', true], ['sent by the phone', false]] as const)('stays, though that tick was taken off here (%s)', async (_how, page) => {
    await open()
    choose(HIV, 'reactive')
    tick(HIV, 'Post-test counselling given')
    health.saves = ['never']
    await save()
    expect(health.row('hiv')).toBeUndefined()
    // Theirs, first version: nothing of this phone's was ever in it, and it isn't identical to what was sent.
    health.other('hiv', 'reactive', { posttestCounselled: true, resultGivenInPerson: true, referredTo: 'Demo Clinic N' })
    tick(HIV, 'Post-test counselling given')
    health.signal = page
    await save()
    health.signal = true
    if (!page) await phoneSends()
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', testerName: 'Other Tester', resultGivenInPerson: true, referredTo: 'Demo Clinic N', posttestCounselled: true })
  })
})

describe('what this volunteer takes off a result someone else recorded too, once an answer was lost', () => {
  const EXISTS = new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' })
  it('a tick and a clinic stay off after two sends with no answer', async () => {
    await open()
    health.other('hiv', 'reactive')
    choose(HIV, 'reactive')
    tick(HIV, 'Post-test counselling given')
    write(/Referred to/, 'Demo Clinic A')
    health.saves = [EXISTS, 'lost']
    await save()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: true, referredTo: 'Demo Clinic A' })
    tick(HIV, 'Post-test counselling given')
    write(/Referred to/, '')
    health.saves = ['never']
    await save()
    tick(HIV, 'Result given to them in person')
    await save()
    expect(says(SENSITIVE_SAVED)).toBe(true)
    expect(health.row('hiv')).toMatchObject({ resultGivenInPerson: true, posttestCounselled: false, referredTo: null })
  })
  it('a tester’s name and an agreement stay off', async () => {
    await open()
    health.other('hiv', 'reactive', { testerName: null })
    choose(HIV, 'reactive')
    write(/Tested by/, 'Tester A')
    fireEvent.change(agreed(), { target: { value: 'self' } })
    health.saves = [EXISTS, 'lost']
    await save()
    expect(health.row('hiv')).toMatchObject({ testerName: 'Tester A', consented: true })
    write(/Tested by/, '')
    fireEvent.change(agreed(), { target: { value: '' } })
    await save()
    expect(says(SENSITIVE_SAVED)).toBe(true)
    expect(health.row('hiv')).toMatchObject({ testerName: null, consented: false, consentMethod: null })
  })
  it('a tick stays off when the nurse has added a clinic since', async () => {
    health.other('hiv', 'reactive', { testerName: 'Demo Nurse' })
    await open({ [HIV]: 'reactive' })
    tick(HIV, 'Post-test counselling given')
    health.saves = ['lost']
    await save()
    health.other('hiv', 'reactive', { testerName: 'Demo Nurse', posttestCounselled: true, referredTo: 'Demo Clinic N' })
    tick(HIV, 'Post-test counselling given')
    await save()
    expect(health.row('hiv')).toMatchObject({ posttestCounselled: false, referredTo: 'Demo Clinic N' })
    expect(says(theirsStaysText([HIV]))).toBe(false)
  })
})

describe('a name corrected here as the phone sends the result it is for', () => {
  it('never goes on the other result someone else recorded since', async () => {
    health.signal = false
    await open()
    choose(HIV, 'reactive')
    write(/Tested by/, 'Tester A')
    await save()
    write(/Tested by/, 'Tester B')
    health.signal = true
    const slow = gate()
    // The phone's own read, then the page's, which is slow.
    health.reads = [undefined as unknown as Fate, { arrives: slow.wait }]
    await phoneSends()
    health.other('hiv', 'non_reactive')
    await slow.open()
    await waitFor(() => expect(box(HIV).value).toBe('non_reactive'))
    await save()
    expect(health.row('hiv')).toMatchObject({ result: 'non_reactive', testerName: 'Other Tester' })
  })
})

it('someone else’s result that has become this same one by the time this is saved is never said to be replaced', async () => {
  await open()
  health.other('hiv', 'reactive')
  choose(HIV, 'invalid')
  write(/Tested by/, 'Tester A')
  // Theirs is changed to Invalid between this save's read and its send.
  const read = gate()
  health.reads = [{ answers: read.wait }]
  await act(async () => { fireEvent.click(within(region()).getByRole('button', { name: 'Save results' })) })
  health.other('hiv', 'invalid')
  await read.open()
  await waitFor(() => expect(says(sensitiveSavedOverText([]))).toBe(true))
  expect(says('yours replaced theirs')).toBe(false)
  expect(health.row('hiv')).toMatchObject({ result: 'invalid', testerName: 'Tester A' })
})

describe('when this phone’s storage fails just as a result that was sent is taken off it', () => {
  /** Writes fail once Health ID has the result: the next `times` of them. */
  function removalFails(times: number) {
    const change = store.change.bind(store)
    let left = times
    const spy = vi.spyOn(store, 'change').mockImplementation(update => {
      if (health.row('hiv') && left > 0) { left -= 1; return Promise.reject(new Error('storage')) }
      return change(update)
    })
    return () => { left = 0; spy.mockRestore() }
  }

  it.each([1, 2, 50])('saved on the page, it is said to be saved, and it comes off at the next try, saved once (%i writes fail)', async (times) => {
    await open()
    const works = removalFails(times)
    choose(HIV, 'reactive')
    await save()
    expect(says(SENSITIVE_SAVED)).toBe(true)
    expect(says(SENSITIVE_WAITING)).toBe(false)
    expect(says(SENSITIVE_KEPT)).toBe(false)
    expect(box(HIV).value).toBe('reactive')
    works()
    await phoneSends()
    expect(await kept()).toEqual([])
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', version: 1 })
    expect(says('Someone else')).toBe(false)
  })

  it.each([1, 2, 50])('sent by the phone, it is said to be sent, and it comes off at the next try, saved once (%i writes fail)', async (times) => {
    health.signal = false
    await open()
    choose(HIV, 'reactive')
    await save()
    expect(says(SENSITIVE_KEPT)).toBe(true)
    const works = removalFails(times)
    health.signal = true
    await phoneSends()
    await waitFor(() => expect(says(SENSITIVE_SENT)).toBe(true))
    expect(says(SENSITIVE_KEPT)).toBe(false)
    works()
    await phoneSends()
    expect(await kept()).toEqual([])
    expect(health.row('hiv')).toMatchObject({ result: 'reactive', version: 1 })
    expect(box(HIV).value).toBe('reactive')
    expect(says('Someone else')).toBe(false)
  })
})

describe('results on this phone that couldn’t be read as others were typed for the same person', () => {
  /** A phone that keeps a reactive HIV and a reactive hepatitis B result for them, and can't be opened for now. */
  function phone() {
    const database = fakeIndexedDb('entryId')
    const at = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    database.rows.set('entry-1', { entryId: 'entry-1', accountId: ACCOUNT, facilityId: GROUP_ID, target: { caseId: CASE_ID }, tests: [input('hiv', 'reactive'), input('hbsag', 'reactive')], idempotencyKey: 'key-1',
      baseVersion: null, base: { hiv: null, hbsag: null }, attempted: false, savedAt: at, keptAt: at, state: 'waiting' })
    database.refuses.open = () => true
    vi.stubGlobal('indexedDB', database.factory)
    setOutreachSensitiveStore(null)
    const before = JSON.stringify([...database.rows])
    return { rows: database.rows, room: () => { database.refuses.open = () => false }, untouched: () => JSON.stringify([...database.rows]) === before }
  }
  /** What the page and then the phone keep, sent as each comes to be used. */
  const allSent = () => act(async () => {
    for (let round = 0; round < 3; round += 1) {
      for (const entry of await (await outreachSensitiveStore()).list()) await sendSensitiveNow(entry.entryId)
      sensitiveChanged()
      await Promise.resolve()
    }
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([['with no signal', false], ['with signal', true]] as const)('those on the phone stay as they are, the new one goes first, and the older one of the same test is shown to check, never put over it (%s)', async (_, signal) => {
    const here = phone()
    health.signal = signal
    await open()
    expect(says(SENSITIVE_UNREADABLE)).toBe(true)
    here.room()
    choose(HIV, 'non_reactive')
    await save()
    expect(here.untouched()).toBe(true)
    if (!signal) {
      expect(says(SENSITIVE_KEPT_PAGE)).toBe(true)
      expect(region().textContent).not.toMatch(/saved on this phone and will be sent|They are saved on this phone/)
    }
    health.signal = true
    await allSent()
    expect(health.sent[0]).toEqual(['hiv non_reactive'])
    expect([health.row('hiv')!.result, health.row('hbsag')!.result]).toEqual(['non_reactive', 'reactive'])
    // The older HIV result is still on the phone, and on screen beside the one Health ID holds once they are opened again.
    expect([...here.rows.values()].flatMap(entry => (entry as PendingSensitiveTests).tests.map(({ test, result }) => `${test} ${result}`))).toEqual(['hiv reactive'])
    if (signal) { cleanup(); await open({}) }
    await waitFor(() => expect(says(SENSITIVE_KEPT_CLASH) || says(SENSITIVE_KEPT_CLASH_OWN)).toBe(true))
    expect(says(SENSITIVE_UNREADABLE)).toBe(false)
    await press('Show their results')
    expect([health.row('hiv')!.result, box(HIV).value]).toEqual(['non_reactive', 'non_reactive'])
  })

  it('typed before those on the phone were read and saved after: never put over them either', async () => {
    const here = phone()
    health.signal = false
    await open()
    choose(HIV, 'invalid')
    await save()
    expect(says(SENSITIVE_KEPT_PAGE)).toBe(true)
    choose(HBSAG, 'non_reactive')
    here.room()
    health.signal = true
    // The page's own goes, and the phone's are used again.
    await act(async () => { await sendSensitiveNow((await (await outreachSensitiveStore()).list())[0]!.entryId); sensitiveChanged() })
    await waitFor(() => expect(says(SENSITIVE_WAITING) || says(SENSITIVE_KEPT_PAGE)).toBe(false))
    expect([box(HIV).value, box(HBSAG).value, here.untouched()]).toEqual(['invalid', 'non_reactive', true])
    health.signal = false
    await save()
    expect(here.untouched()).toBe(true)
    health.signal = true
    await allSent()
    expect(health.sent).toEqual([['hiv invalid'], ['hbsag non_reactive']])
    expect([...here.rows.values()].flatMap(entry => (entry as PendingSensitiveTests).tests.map(({ test, result }) => `${test} ${result}`))).toEqual(['hiv reactive', 'hbsag reactive'])
  })

  it('where the phone turns out to keep none for them, the new one is saved on the phone', async () => {
    const here = phone()
    here.rows.set('entry-1', { ...here.rows.get('entry-1') as PendingSensitiveTests, target: { caseId: 'case-9' } })
    health.signal = false
    await open()
    expect(says(SENSITIVE_UNREADABLE)).toBe(true)
    here.room()
    choose(HIV, 'non_reactive')
    await save()
    expect(says(SENSITIVE_KEPT)).toBe(true)
    expect(says(SENSITIVE_UNREADABLE)).toBe(false)
    expect([...here.rows.values()].map(entry => (entry as PendingSensitiveTests).tests.map(({ test, result }) => `${test} ${result}`))).toEqual([['hiv reactive', 'hbsag reactive'], ['hiv non_reactive']])
  })
})
