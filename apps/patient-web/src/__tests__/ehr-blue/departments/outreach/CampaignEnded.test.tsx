import { act, cleanup, configure, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { forgetLastReadChecks, HealthChecks, KeptHealthChecksPage, leaveHealthChecks, SCREENING_QUEUED, SCREENING_SAVED, SEE_CLINICIAN } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import {
  keepHealthChecks, memoryChecksStore, memoryQueueStore, sendHealthChecksNow, sendWaitingOutreachEntriesFor, setOutreachChecksStore, setOutreachQueueStore, useOutreachQueue, type HealthChecksStore,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachServed, noteOutreachRegistrations } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { SENSITIVE_NEEDS_SIGNAL, SENSITIVE_SAVED } from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import { changeSensitive, memorySensitiveStore, setOutreachSensitiveStore, stopOf, type SensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { formOfInput, keptForm, OUTCOME_ADD_HINT, SCREENING_INVALID, SCREENING_OUT_OF_RANGE } from '../../../../ehr-blue/departments/outreach/screening'
import { TYPE_AGAIN } from '../../../../ehr-blue/departments/outreach/typedWhileSaving'
import { forgetOutreachTab, giveUpWork } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { queueSyncText } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { outreachProblemText } from '../../../../outreachProblems'
import type { OutreachScreeningInput, OutreachSensitiveTestInput } from '../../../../staff/api'
import { outcomeAccepted } from './endedOutcome'

/*
 * Once an outreach campaign has ended, volunteers can't change saved results (the owner's rule of 30 December 2026,
 * contract 48.9): first results, counselling and referral still can be saved. Played through the page and the phone's own
 * sending against a stand-in that judges as outreach-api does. The words are the clinical lead's. Fictional data only.
 */
configure({ defaultHidden: true })
const session = vi.hoisted(() => ({ permissions: [] as string[], roles: [] as string[] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(session.permissions, { id: 'group-1', name: 'Demo Outreach', roles: session.roles })) }
})
const api = vi.hoisted(() => ({
  outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(), createOutreachCase: vi.fn(),
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(), outreachInvitations: vi.fn(),
  outreachCases: vi.fn(), outreachCasesPage: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const REFUSED = 'This campaign has ended, so the saved result was not changed. What you typed is still on this phone. Tell your organiser today.'
const REFUSED_PAGE = 'This campaign has ended, so the saved result was not changed. Tell your organiser today.'
const READ_ONLY = 'This campaign has ended. Saved results can’t be changed here. You can still record counselling and referral. If a result is wrong, tell your organiser today.'
const ACCESS_ENDED = 'Your access to this group has ended. What is saved on this phone is not sent yet. Ask the organiser for a new invitation: after you accept it, it is sent by itself. After 14 days it can be deleted from this phone. Then it is gone.'
const NOT_SAVED = 'What you typed, not saved'

const GROUP = 'group-1'
const CASE = 'case-1'
const ACCOUNT = 'staff-demo-1'
const VOLUNTEER = ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write', 'outreach.sensitive-test.read', 'outreach.sensitive-test.write']
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
const RUNNING: { id: string; status: string; endsAt: string | null } = { id: 'campaign-1', status: 'active', endsAt: null }
const CLOSED = { ...RUNNING, status: 'closed' }

const NULLS: Record<string, unknown> = {
  bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
  glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
  seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
}
const input = (values: Record<string, unknown>) => ({ ...NULLS, ...values }) as unknown as OutreachScreeningInput
type Row = OutreachSensitiveTestInput & { version?: number }
const row = (test: Row['test'], result: Row['result'], values: Partial<Row> = {}): Row => ({
  test, result, consented: false, consentMethod: null, guardianName: null, hivPretestCounselled: test === 'hiv' ? false : null, repeatedAfterInvalid: false,
  resultGivenInPerson: result === 'reactive' ? false : null, posttestCounselled: result === 'reactive' ? false : null, referredTo: null, testerName: null,
  counsellorName: null, consentNoticeVersion: null, ...values })

/** Health ID after the end, as outreach-api judges it for someone without outreach.campaign.write. */
const health = {
  rule: true, signal: true,
  checks: null as null | { version: number; values: Record<string, unknown> },
  tests: null as null | { version: number; rows: Row[] },
  keys: new Set<string>(), checksSent: [] as Record<string, unknown>[], testsSent: [] as { tests: string[]; key: string }[],
}
const ended = (details: Record<string, string>) => new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_ENDED', details })
const screening = () => health.checks && { ...NULLS, ...health.checks.values, caseId: CASE, version: health.checks.version, recordedAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z' }
const FOLLOW_UP = ['seenByClinician', 'clinicianName', 'referred', 'referredTo']
function putChecks(values: Record<string, unknown>) {
  const now = health.checks?.values ?? {}
  if (health.rule) for (const [key, value] of Object.entries(values)) {
    const before = now[key] ?? null
    if (JSON.stringify(before) === JSON.stringify(value) || before === null) continue
    if (key === 'medicinesGiven' && (before as unknown[]).every(one => ((value ?? []) as unknown[]).some(other => JSON.stringify(other) === JSON.stringify(one)))) continue
    if (before === 'not_done' && value !== null) continue
    if (key === 'outcome' && typeof value === 'string' && outcomeAccepted(before as string, value)) continue
    if (FOLLOW_UP.includes(key) && (before === false ? value === true : typeof before === 'string' && value !== null)) continue
    throw ended({ field: key })
  }
  health.checks = { version: (health.checks?.version ?? 0) + 1, values: { ...values } }
}
function putTests(tests: Row[]) {
  const held = (code: string) => health.tests?.rows.find(({ test }) => test === code)
  if (health.rule) for (const next of tests) {
    const before = held(next.test)
    if (!before || (before.version === 1 && ['not_done', 'invalid'].includes(before.result) && next.result !== 'not_done' && next.result !== before.result)) continue
    if (before.result !== next.result) throw ended({ test: next.test, field: 'result' })
    for (const key of ['testerName', 'consentMethod', 'hivPretestCounselled'] as const) if (before[key] && before[key] !== next[key]) throw ended({ test: next.test, field: key })
    for (const key of ['resultGivenInPerson', 'posttestCounselled', 'referredTo', 'counsellorName'] as const) if (before[key] && !next[key]) throw ended({ test: next.test, field: key })
  }
  health.tests = { version: (health.tests?.version ?? 0) + 1, rows: [...(health.tests?.rows ?? []).filter(({ test }) => !tests.some(one => one.test === test)),
    ...tests.map(one => ({ ...one, version: (held(one.test)?.version ?? 0) + 1 }))] }
}

let checks: HealthChecksStore
let sensitive: SensitiveStore
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(health, { rule: true, signal: true, checks: null, tests: null, keys: new Set(), checksSent: [], testsSent: [] })
  session.permissions = VOLUNTEER
  session.roles = ['outreach_volunteer']
  forgetOutreachServed()
  forgetLastReadChecks()
  forgetOutreachTab()
  sessionStorage.clear()
  localStorage.clear()
  checks = { ...memoryChecksStore(), durable: true }
  sensitive = { ...memorySensitiveStore(), durable: true }
  setOutreachChecksStore(checks)
  setOutreachSensitiveStore(sensitive)
  api.outreachScreening.mockImplementation(async () => { if (!health.signal) throw NO_SIGNAL; return { screening: screening(), offers: { fields: [], sensitiveTests: ['hiv', 'hbsag', 'syphilis'] } } })
  api.saveOutreachScreening.mockImplementation(async (_f: string, _c: string, values: Record<string, unknown>, { idempotencyKey, version }: { idempotencyKey: string; version?: number }) => {
    if (!health.signal) throw NO_SIGNAL
    if (health.keys.has(idempotencyKey)) throw new Error('sent twice under one key')
    health.checksSent.push(values)
    if ((version ?? null) !== (health.checks?.version ?? null)) throw new HidApiError(health.checks && version === undefined ? 409 : 412, 'x', { code: version === undefined ? 'OUTREACH_SCREENING_EXISTS' : 'VERSION_CONFLICT' })
    putChecks(values)
    health.keys.add(idempotencyKey)
    return { screening: screening() }
  })
  const set = () => ({ sensitiveTests: health.tests && { caseId: CASE, version: health.tests.version, tests: health.tests.rows }, offers: { sensitiveTests: ['hiv', 'hbsag', 'syphilis'] } })
  api.outreachSensitiveTests.mockImplementation(async () => { if (!health.signal) throw NO_SIGNAL; return set() })
  api.saveOutreachSensitiveTests.mockImplementation(async (_f: string, _c: string, tests: Row[], { idempotencyKey, version }: { idempotencyKey: string; version: number | null }) => {
    if (!health.signal) throw NO_SIGNAL
    health.testsSent.push({ tests: tests.map(({ test }) => test), key: idempotencyKey })
    if (version !== (health.tests?.version ?? null)) throw new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })
    putTests(tests)
    return set()
  })
})
afterEach(() => { cleanup(); setOutreachChecksStore(null); setOutreachSensitiveStore(null) })

const press = async (button: HTMLElement) => { await act(async () => { fireEvent.click(button) }) }
type Shown = { readonly campaign?: Partial<typeof RUNNING>; readonly phone?: boolean; readonly results?: boolean }
async function open({ campaign = RUNNING, phone = true, results = false }: Shown = {}) {
  if (!results) session.permissions = session.permissions.filter(right => !right.includes('sensitive'))
  const view = renderDept(<HealthChecks facilityId={GROUP} caseId={CASE} canWrite keepOffline={phone} keepSensitive={phone} campaignId="campaign-1" campaign={{ ...RUNNING, ...campaign }} />)
  await screen.findByRole('button', { name: 'Save health checks' })
  if (results) await screen.findByRole('button', { name: 'Save results' })
  await act(async () => undefined)
  return view
}
const region = () => screen.getByRole('region', { name: 'Health checks' })
const box = (name: RegExp | string) => within(region()).getByRole('textbox', { name }) as HTMLInputElement
const pick = (name: RegExp | string) => within(region()).getByRole('combobox', { name }) as HTMLSelectElement
const type = (name: RegExp | string, value: string) => fireEvent.change(box(name), { target: { value } })
const saveChecks = () => press(within(region()).getByRole('button', { name: 'Save health checks' }))
const results = () => screen.getByRole('region', { name: 'Sensitive tests' })
const result = (test: string) => within(results()).getByRole('combobox', { name: `${test} result` }) as HTMLSelectElement
const setResult = (test: string, value: string) => fireEvent.change(result(test), { target: { value } })
const saveResults = () => press(within(results()).getByRole('button', { name: 'Save results' }))
const HIV = 'HIV rapid test'
const HBSAG = 'Hepatitis B rapid test (HBsAg)'
const SYPHILIS = 'Syphilis rapid test'
const listedNotSaved = () => within(region()).queryByRole('list', { name: NOT_SAVED })
const wait = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 50) }) })
const notSaved = (where = region()) => within(within(where).getByRole('list', { name: NOT_SAVED })).getAllByRole('listitem').map(item => item.textContent)

describe('health checks once the campaign has ended', () => {
  it('a changed value is refused with the words, stays readable, and the first values typed with it are saved', async () => {
    health.checks = { version: 1, values: { weightKg: 64 } }
    await open()
    type(/^Weight/, '46')
    type(/^Pulse/, '80')
    await saveChecks()
    await waitFor(() => expect(within(region()).getByText(REFUSED)).toBeTruthy())
    expect(health.checks).toMatchObject({ version: 2, values: { weightKg: 64, pulseBpm: 80 } })
    expect(notSaved()).toEqual(['Weight: 46 kg'])
    // What is saved is what the form shows, and it is read only from then on.
    expect([box(/^Weight/).value, box(/^Weight/).readOnly, box(/^Pulse/).value]).toEqual(['64', true, '80'])
    expect(within(region()).getByText(READ_ONLY)).toBeTruthy()
    expect(within(region()).queryByText(SCREENING_SAVED)).toBeNull()
    // Kept on the phone, refused: read again after a reload, and never sent again.
    const [entry] = await checks.list()
    expect(entry).toMatchObject({ state: 'refused', refusal: REFUSED, form: { weightKg: '46' } })
    const sent = health.checksSent.length
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    await sendHealthChecksNow(entry!.entryId)
    cleanup()
    await open()
    expect(health.checksSent.length).toBe(sent)
    expect(within(region()).getByText(REFUSED)).toBeTruthy()
    expect(notSaved()).toEqual(['Weight: 46 kg'])
    expect(leaveHealthChecks()).toBe(true)
  })

  it.each([['has ended', CLOSED, false], ['runs', RUNNING, true]])('typed in a box while it saves, and the campaign %s: asked to type it again only where that can be done', async (_what, campaign, again) => {
    await open({ campaign })
    type(/^Pulse/, '80')
    const save = api.saveOutreachScreening.getMockImplementation()!
    let answer = () => {}
    api.saveOutreachScreening.mockImplementationOnce(async (...sent: unknown[]) => { await new Promise<void>(done => { answer = done }); return save(...sent) })
    await saveChecks()
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalled())
    box(/^Pulse/).focus()
    fireEvent.keyDown(box(/^Pulse/), { key: '5' })
    await act(async () => { answer() }); await wait()
    expect([box(/^Pulse/).value, box(/^Pulse/).readOnly]).toEqual(['80', !again])
    expect(region().textContent!.includes(TYPE_AGAIN)).toBe(again)
  })

  it('kept on the phone and sent later: the first values are saved once, the rest stays with the words', async () => {
    health.checks = { version: 3, values: { weightKg: 64 } }
    const typed = input({ weightKg: 46, pulseBpm: 80, referred: true, referredTo: 'Demo Clinic' })
    await keepHealthChecks({ accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, personName: 'Demo Person', input: typed, idempotencyKey: 'key-1', baseVersion: 1, base: input({ weightKg: 64 }),
      form: keptForm(formOfInput(typed)), attempted: false })
    const [entry] = await checks.list()
    expect(await sendHealthChecksNow(entry!.entryId)).toMatchObject({ kind: 'refused', refusal: REFUSED })
    expect(health.checks).toMatchObject({ version: 4, values: { weightKg: 64, pulseBpm: 80, referred: true, referredTo: 'Demo Clinic' } })
    await sendHealthChecksNow(entry!.entryId)
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.checks!.version).toBe(4)
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, input: { weightKg: 46 } }])
  })

  it('a value typed after a refusal, saved with signal or kept with none, never loses what was refused', async () => {
    health.checks = { version: 1, values: { weightKg: 64 } }
    await open()
    type(/^Weight/, '46')
    await saveChecks()
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg']))
    type(/^Pulse/, '80')
    await saveChecks()
    await waitFor(() => expect(within(region()).getAllByText(SCREENING_SAVED).length).toBeGreaterThan(0))
    expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 80 })
    expect(notSaved()).toEqual(['Weight: 46 kg'])
    expect(await checks.list()).toMatchObject([{ state: 'refused', form: { weightKg: '46' } }])
    health.signal = false
    type(/^Temperature/, '37.2')
    await saveChecks()
    await waitFor(() => expect(within(region()).getAllByText(SCREENING_QUEUED).length).toBeGreaterThan(0))
    // The weight refused is beside it, only to be told: never sent again.
    expect(await checks.list()).toMatchObject([{ state: 'waiting', input: { weightKg: 64, temperatureC: 37.2 }, form: { weightKg: '64', temperatureC: '37.2' }, notTaken: { form: { weightKg: '46' } } }])
    health.signal = true
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 80, temperatureC: 37.2 })
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { weightKg: '46' } }])
  })

  describe('two pages open on the same person, each with something not taken', () => {
    /** This page has the weight refused; then another page of this phone has the pulse refused. */
    async function both() {
      health.checks = { version: 1, values: { weightKg: 64, pulseBpm: 72 } }
      await open()
      type(/^Weight/, '46')
      await saveChecks()
      await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg']))
      const typed = input({ weightKg: 64, pulseBpm: 99 })
      const { entry } = await keepHealthChecks({ accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, personName: 'Demo Person', input: typed, idempotencyKey: 'key-other-page', baseVersion: 1,
        base: input({ weightKg: 64, pulseBpm: 72 }), form: keptForm(formOfInput(typed)), attempted: false, ended: true })
      await sendHealthChecksNow(entry.entryId)
      expect(await checks.list()).toMatchObject([{ state: 'refused', form: { weightKg: '46', pulseBpm: '99' } }])
    }
    const BOTH = ['Weight: 46 kg', 'Pulse: 99 beats a minute']

    it('the next save here, with signal: both stay on the phone, and this page tells both', async () => {
      await both()
      type(/^Temperature/, '37.2')
      await saveChecks()
      await waitFor(() => expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 72, temperatureC: 37.2 }))
      await waitFor(() => expect(notSaved().sort()).toEqual([...BOTH].sort()))
      expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { weightKg: '46', pulseBpm: '99' } }])
    })

    it('with no signal, sent later: the same', async () => {
      await both()
      health.signal = false
      type(/^Temperature/, '37.2')
      await saveChecks()
      await waitFor(async () => expect(await checks.list()).toMatchObject([{ state: 'waiting', notTaken: { form: { weightKg: '46', pulseBpm: '99' } } }]))
      await waitFor(() => expect(notSaved().sort()).toEqual([...BOTH].sort()))
      health.signal = true
      await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
      expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 72, temperatureC: 37.2 })
      expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { weightKg: '46', pulseBpm: '99' } }])
    })

    it('what is on record by now is told no more', async () => {
      await both()
      health.checks = { version: 2, values: { weightKg: 46, pulseBpm: 72 } }
      type(/^Temperature/, '37.2')
      await saveChecks()
      await waitFor(async () => expect(await checks.list()).toMatchObject([{ state: 'refused', form: { weightKg: '46', pulseBpm: '99' }, base: { weightKg: 46, pulseBpm: 72 } }]))
      await waitFor(() => expect(notSaved()).toEqual(['Pulse: 99 beats a minute']))
    })
  })

  describe('given up while what may still be saved is on its way', () => {
    const MEMBERSHIP_ENDED = new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' })
    const yes = () => { const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true); expect(leaveHealthChecks()).toBe(true); confirm.mockRestore() }
    /** Weight 46 over a saved 64, and a first pulse: refused, and held at the request `at` asks for next. */
    async function heldAt(at: 'read' | 'save', phone = true) {
      health.checks = { version: 1, values: { weightKg: 64 } }
      const view = await open({ phone })
      type(/^Weight/, '46')
      type(/^Pulse/, '80')
      let go = () => {}
      const [read, save] = [api.outreachScreening.getMockImplementation()!, api.saveOutreachScreening.getMockImplementation()!]
      const held = () => new Promise<void>(done => { go = done })
      if (at === 'read') api.outreachScreening.mockImplementationOnce(async (...sent: unknown[]) => { await held(); return read(...sent) })
      let saves = 0
      api.saveOutreachScreening.mockImplementation(async (...sent: unknown[]) => {
        saves += 1
        if (at === 'save' && saves === (phone ? 3 : 2)) { const answer = await save(...sent); await held(); return answer }
        return save(...sent)
      })
      await saveChecks()
      const reads = api.outreachScreening.mock.calls.length
      await waitFor(() => { if (at === 'save') expect(health.checks!.version).toBe(2); else expect(reads).toBeGreaterThan(1) })
      return { view, go: async () => { await act(async () => { go() }); await wait() } }
    }
    it.each([['on the phone’s site', true], ['on the hospital EHR’s site', false]])('"Leave anyway?" answered yes, %s: nothing more of it is sent, and nothing stays on the phone', async (_where, phone) => {
      const { go } = await heldAt('read', phone)
      const sent = health.checksSent.length
      yes()
      cleanup()
      await wait()
      expect(await checks.list()).toEqual([])
      await go()
      expect(health.checksSent.length).toBe(sent)
      expect(health.checks).toEqual({ version: 1, values: { weightKg: 64 } })
      expect(await checks.list()).toEqual([])
    })
    it('"Sign out and delete" as the rest was just sent: what was refused goes from the phone too', async () => {
      const before = Date.now()
      const { go } = await heldAt('save')
      await go()
      expect(await checks.list()).toMatchObject([{ state: 'refused', input: { weightKg: 46 } }])
      await act(async () => { await giveUpWork(before) })
      expect(await checks.list()).toEqual([])
    })
    it('"Sign out and delete" after their access to the group ended and the page went by itself: what was kept since the question goes', async () => {
      await open()
      type(/^Pulse/, '80')
      let answer = () => {}
      api.saveOutreachScreening.mockImplementationOnce(async () => { await new Promise<void>(done => { answer = done }); throw MEMBERSHIP_ENDED })
      await saveChecks()
      const asked = Date.now()
      cleanup()
      await act(async () => { answer() }); await wait()
      expect(await checks.list()).toMatchObject([{ state: 'waiting', input: { pulseBpm: 80 } }])
      // Leaving another person's page takes nothing of this one.
      await act(async () => { await giveUpWork() })
      expect(await checks.list()).toHaveLength(1)
      await act(async () => { await giveUpWork(asked) })
      expect(await checks.list()).toEqual([])
    })
    it('a sign-out that failed: what was typed is still on the page, to save again', async () => {
      const asked = Date.now()
      const { go } = await heldAt('read')
      await act(async () => { await giveUpWork(asked) })
      await go()
      expect([box(/^Weight/).value, box(/^Pulse/).value]).toEqual(['46', '80'])
      expect(await checks.list()).toEqual([])
      await saveChecks(); await wait()
      expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 80 })
      expect(notSaved()).toEqual(['Weight: 46 kg'])
    })
  })

  it('with nothing kept on the device: the words without the phone, the typing listed, and leaving asks', async () => {
    health.checks = { version: 1, values: { weightKg: 64 } }
    await open({ phone: false })
    type(/^Weight/, '46')
    type(/^Pulse/, '80')
    await saveChecks()
    await waitFor(() => expect(within(region()).getByText(REFUSED_PAGE)).toBeTruthy())
    expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 80 })
    expect(notSaved()).toEqual(['Weight: 46 kg'])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(leaveHealthChecks()).toBe(false)
    confirm.mockRestore()
    expect(await checks.list()).toEqual([])
  })

  it('a closed campaign shows saved values read only with the words; empty fields, a result over Not done, counselling and referral stay open', async () => {
    health.checks = { version: 1, values: { weightKg: 64, malariaRdt: 'not_done', hearingLeft: 'normal', referred: false, seenByClinician: true, clinicianName: 'Demo Clinician', medicinesGiven: [{ name: 'Demo Tablet', dose: '500 mg' }] } }
    await open({ campaign: CLOSED })
    expect(within(region()).getByText(READ_ONLY)).toBeTruthy()
    expect([box(/^Weight/).readOnly, pick('Left ear').disabled, pick('Seen by a clinician').disabled]).toEqual([true, true, true])
    expect([box(/^Pulse/).readOnly, pick('Right ear').disabled, pick(/^Malaria/).disabled, pick('Referred').disabled]).toEqual([false, false, false, false])
    expect(within(pick(/^Malaria/)).queryByRole('option', { name: 'Not recorded' })).toBeNull()
    expect([box('Medicine 1').readOnly, box(/^Dose of medicine 1/).readOnly]).toEqual([true, true])
    expect(within(region()).queryByRole('button', { name: 'Remove medicine 1' })).toBeNull()
    expect(within(region()).getByRole('button', { name: 'Add a medicine' })).toBeTruthy()
    // A saved name can be put right, never emptied.
    type(/^Clinician’s name/, '')
    fireEvent.blur(box(/^Clinician’s name/))
    expect(box(/^Clinician’s name/).value).toBe('Demo Clinician')
    fireEvent.change(pick(/^Malaria/), { target: { value: 'positive' } })
    fireEvent.change(pick('Referred'), { target: { value: 'yes' } })
    type(/^Referred to/, 'Demo Clinic')
    await saveChecks()
    await waitFor(() => expect(health.checks!.version).toBe(2))
    expect(health.checks!.values).toMatchObject({ weightKg: 64, malariaRdt: 'positive', referred: true, referredTo: 'Demo Clinic' })
    expect(within(region()).queryByText(REFUSED)).toBeNull()
  })

  it('someone with outreach.campaign.write sees no change in a closed campaign', async () => {
    session.permissions = [...VOLUNTEER, 'outreach.campaign.write']
    health.rule = false
    health.checks = { version: 1, values: { weightKg: 64 } }
    await open({ campaign: CLOSED })
    expect(within(region()).queryByText(READ_ONLY)).toBeNull()
    type(/^Weight/, '46')
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ weightKg: 46 }))
  })

  it('past its end only by a time Health ID wrote: a phone’s wrong clock never locks a running campaign', async () => {
    health.checks = { version: 1, values: { weightKg: 64 } }
    const endsAt = '2027-01-05T00:00:00.000Z'
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2031-01-01T00:00:00.000Z') })
    try {
      await open({ campaign: { endsAt } })
      expect(box(/^Weight/).readOnly).toBe(false)
      expect(within(region()).queryByText(READ_ONLY)).toBeNull()
      cleanup()
      vi.setSystemTime(new Date('2020-01-01T00:00:00.000Z'))
      noteOutreachRegistrations([{ id: 'case-9', createdAt: '2027-01-05T08:00:00.000Z' }] as unknown as Parameters<typeof noteOutreachRegistrations>[0])
      await open({ campaign: { endsAt } })
      expect(box(/^Weight/).readOnly).toBe(true)
      expect(within(region()).getByText(READ_ONLY)).toBeTruthy()
    } finally { vi.useRealTimers() }
  })

  it('no signal while the first values are being saved: all of it stays on the phone, waiting, and is saved once later', async () => {
    health.checks = { version: 1, values: { weightKg: 64 } }
    const typed = input({ weightKg: 46, pulseBpm: 80 })
    await keepHealthChecks({ accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, personName: 'Demo Person', input: typed, idempotencyKey: 'key-1', baseVersion: 1, base: input({ weightKg: 64 }),
      form: keptForm(formOfInput(typed)), attempted: false })
    const [entry] = await checks.list()
    // Stored, and the answer lost.
    const real = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementationOnce(real).mockImplementationOnce(async (...sent: unknown[]) => { await real(...sent); throw NO_SIGNAL })
    expect(await sendHealthChecksNow(entry!.entryId)).toMatchObject({ kind: 'unsent' })
    expect(await checks.list()).toMatchObject([{ state: 'waiting' }])
    expect(await sendHealthChecksNow(entry!.entryId)).toMatchObject({ kind: 'refused', refusal: REFUSED })
    expect(health.checks).toMatchObject({ version: 2, values: { weightKg: 64, pulseBpm: 80 } })
  })
})

describe('what was refused stays beside the form, never in it', () => {
  /** A weight refused in a visit whose referral, clinician, medicine and pulse were saved. */
  async function refused() {
    health.checks = { version: 1, values: { weightKg: 64 } }
    await open()
    type(/^Weight/, '46')
    type(/^Pulse/, '80')
    fireEvent.change(pick('Seen by a clinician'), { target: { value: 'yes' } })
    type(/^Clinician’s name/, 'Demo Clinician One')
    fireEvent.change(pick('Referred'), { target: { value: 'yes' } })
    type(/^Referred to/, 'Demo Clinic A')
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    type('Medicine 1', 'Demo Tablet')
    await saveChecks()
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg']))
    expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 80, clinicianName: 'Demo Clinician One', referredTo: 'Demo Clinic A', medicinesGiven: [{ name: 'Demo Tablet', dose: null }] })
  }
  /** The organiser puts it right at Health ID meanwhile. */
  const organiser = (values: Record<string, unknown>) => { health.checks = { version: 9, values: { ...health.checks!.values, ...values } } }

  it('opened again after the organiser put the rest right: theirs is shown, and nothing old goes back with the next person', async () => {
    await refused()
    cleanup()
    const theirs = { pulseBpm: 88, clinicianName: 'Demo Clinician Two', referredTo: 'Demo Hospital C', medicinesGiven: null }
    organiser(theirs)
    const go = vi.fn()
    renderDept(<HealthChecks facilityId={GROUP} caseId={CASE} canWrite keepOffline keepSensitive campaignId="campaign-1" campaign={{ ...RUNNING, ...CLOSED }} next={{ go, held: false, ref: { current: null } }} />)
    await screen.findByRole('button', { name: /^Save and next person|^Next person/ })
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg']))
    expect([box(/^Pulse/).value, box(/^Clinician’s name/).value, box(/^Referred to/).value]).toEqual(['88', 'Demo Clinician Two', 'Demo Hospital C'])
    expect(within(region()).queryByRole('textbox', { name: 'Medicine 1' })).toBeNull()
    // Nothing typed: nothing to ask about, and nothing to send.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(leaveHealthChecks()).toBe(true)
    confirm.mockRestore()
    await press(within(region()).getByRole('button', { name: /^Save and next person|^Next person/ }))
    await wait()
    expect(health.checks).toMatchObject({ version: 9, values: theirs })
  })

  it('the referral put right since, by this volunteer: kept when the page is opened again and something else is saved', async () => {
    await refused()
    type(/^Referred to/, 'Demo Clinic B')
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ referredTo: 'Demo Clinic B' }))
    cleanup()
    await open()
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg']))
    expect(box(/^Referred to/).value).toBe('Demo Clinic B')
    type(/^Temperature/, '37.2')
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ temperatureC: 37.2 }))
    expect(health.checks!.values).toMatchObject({ referredTo: 'Demo Clinic B', weightKg: 64 })
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { weightKg: '46' } }])
  })

  it.each([['on the open page', false], ['after a reload', true]])('a referral and a clinician put right with no signal, %s, are kept and sent as typed last', async (_when, reload) => {
    await refused()
    if (reload) cleanup()
    health.signal = false
    if (reload) { await open(); await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg'])) }
    type(/^Referred to/, 'Demo Clinic B')
    type(/^Clinician’s name/, 'Demo Clinician Two')
    await saveChecks()
    await waitFor(() => expect(within(region()).getAllByText(SCREENING_QUEUED).length).toBeGreaterThan(0))
    expect(await checks.list()).toMatchObject([{ state: 'waiting', input: { referredTo: 'Demo Clinic B', clinicianName: 'Demo Clinician Two', weightKg: 64 }, notTaken: { form: { weightKg: '46' } } }])
    health.signal = true
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(health.checks!.values).toMatchObject({ referredTo: 'Demo Clinic B', clinicianName: 'Demo Clinician Two', weightKg: 64 })
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { weightKg: '46' } }])
  })

  it('opened from the phone’s own list: only what was not saved is shown', async () => {
    await refused()
    cleanup()
    const [entry] = await checks.list()
    renderDept(<KeptHealthChecksPage entry={entry!} moveTo={[]} onMoved={vi.fn()} onBack={vi.fn()} />)
    const card = screen.getByRole('region', { name: 'Readings' })
    expect(card.querySelectorAll('dt')).toHaveLength(1)
    expect(card.querySelector('dl')!.textContent).toBe('Weight46 kg')
  })

  it('opened from there with a very high pressure not taken: what to do for them is said under the readings', async () => {
    const [saved, typed] = [{ bpSystolic: 120, bpDiastolic: 80, pulseBpm: 130 }, { bpSystolic: 200, bpDiastolic: 125, pulseBpm: 130 }].map(input)
    renderDept(<KeptHealthChecksPage entry={{ entryId: 'entry-1', accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, personName: 'Demo Person', input: typed!, idempotencyKey: 'key-1', baseVersion: 1, base: saved!,
      form: keptForm(formOfInput(typed!)), attempted: false, savedAt: '2026-12-29T09:00:00.000Z', state: 'refused', refusal: REFUSED }} moveTo={[]} onMoved={() => undefined} onBack={() => undefined} />)
    const readings = screen.getByRole('region', { name: 'Readings' }).textContent
    expect(readings).toContain(`${SEE_CLINICIAN}${FINDING_TEXT.bloodPressure}`)
    expect(readings).not.toContain(FINDING_TEXT.pulse)
  })

  it('the refused value is on record since: nothing is left to tell, and the phone lets go of it', async () => {
    await refused()
    cleanup()
    organiser({ weightKg: 46 })
    await open()
    await waitFor(async () => expect(await checks.list()).toEqual([]))
    expect(listedNotSaved()).toBeNull()
  })

  it('a first value Health ID refuses all the same stays on the phone, listed', async () => {
    api.saveOutreachScreening.mockImplementation(async () => { throw ended({ field: 'pulseBpm' }) })
    await open()
    type(/^Pulse/, '80')
    await saveChecks()
    await waitFor(() => expect(notSaved()).toEqual(['Pulse: 80 beats a minute']))
    expect(within(region()).getByText(REFUSED)).toBeTruthy()
    expect(await checks.list()).toMatchObject([{ state: 'refused', form: { pulseBpm: '80' } }])
  })

  it.each([['three', 3], ['more than one save leaves out one by one', 7]])('first values are refused too, one named at a time, %s of them: every one stays on the phone, listed, on the page and sent later alike', async (_many, count) => {
    const typed = [[/^Pulse/, 'pulseBpm', '80'], [/^Temperature/, 'temperatureC', '37.2'], [/^Weight/, 'weightKg', '64'], [/^Height/, 'heightCm', '170'],
      [/^Main complaint/, 'mainComplaint', 'cough'], [/^Outcome/, 'outcome', 'Rest'], [/^Reading/, 'glucoseValue', '5.5']].slice(0, count) as [RegExp, string, string][]
    const real = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementation(async (...sent: unknown[]) => {
      const named = health.signal && typed.map(([, key]) => key).find(key => (sent[2] as Record<string, unknown>)[key] !== null)
      if (named) throw ended({ field: named })
      return real(...sent)
    })
    health.checks = { version: 1, values: {} }
    await open()
    for (const [name, , value] of typed) type(name, value)
    if (count === 7) fireEvent.change(pick(/^Unit/), { target: { value: 'mmol/L' } })
    health.signal = false
    await saveChecks()
    await waitFor(async () => expect(await checks.list()).toMatchObject([{ state: 'waiting' }]))
    health.signal = true
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: Object.fromEntries(typed.map(([, key, value]) => [key, value])) }])
    await waitFor(() => expect(notSaved()).toHaveLength(count))
  })

  it('with a backend that doesn’t have the rule yet: what was refused is never sent over what is saved, whatever is typed since', async () => {
    await refused()
    health.rule = false
    health.signal = false
    type(/^Temperature/, '37.2')
    await saveChecks()
    await waitFor(async () => expect(await checks.list()).toMatchObject([{ state: 'waiting' }]))
    health.signal = true
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(health.checks!.values).toMatchObject({ weightKg: 64, temperatureC: 37.2 })
    expect(await checks.list()).toMatchObject([{ state: 'refused', form: { weightKg: '46' } }])
  })

  it('kept again by a page that hadn’t heard of the refusal: what was refused still stays, to be told', async () => {
    await refused()
    const typed = input({ ...health.checks!.values, temperatureC: 37.2 })
    await keepHealthChecks({ accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, personName: 'Demo Person', input: typed, idempotencyKey: 'key-9', baseVersion: 2, base: input(health.checks!.values),
      form: keptForm(formOfInput(typed)), attempted: false })
    const [entry] = await checks.list()
    expect(entry).toMatchObject({ state: 'waiting', notTaken: { form: { weightKg: '46' } } })
    renderDept(<KeptHealthChecksPage entry={entry!} moveTo={[]} onMoved={vi.fn()} onBack={vi.fn()} />)
    expect(screen.getByRole('region', { name: 'Readings' }).textContent).toMatch(/Weight64 kg.*Weight46 kg/)
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(health.checks!.values).toMatchObject({ weightKg: 64, temperatureC: 37.2 })
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { weightKg: '46' } }])
  })

  it('an unfinished reading typed beside it stays in the form, and on the phone', async () => {
    health.checks = { version: 1, values: { weightKg: 64 } }
    await open()
    type(/^Weight/, '46')
    type(/^Blood pressure, top/, '150')
    await saveChecks()
    await waitFor(() => expect(notSaved()).toContain('Weight: 46 kg'))
    expect(box(/^Blood pressure, top/).value).toBe('150')
    expect(await checks.list()).toMatchObject([{ state: 'refused', form: { weightKg: '46', bpSystolic: '150' } }])
    type(/^Blood pressure, bottom/, '95')
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ weightKg: 64, bpSystolic: 150, bpDiastolic: 95 }))
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg']))
  })
})

describe('“Outcome or advice” once the campaign has ended', () => {
  it('a saved text can be added to, never changed; a blood group can go before one that says none', async () => {
    health.checks = { version: 1, values: { outcome: 'Rest' } }
    await open({ campaign: CLOSED })
    expect([box(/^Outcome/).readOnly, pick('Blood group').disabled]).toEqual([false, false])
    // The saved text is fixed, above a box for what is added to it.
    expect(within(region()).getByText('Rest', { selector: 'p' })).toBeTruthy()
    expect(box(/^Outcome/).value).toBe('')
    expect(within(region()).getByText(new RegExp(OUTCOME_ADD_HINT))).toBeTruthy()
    type(/^Outcome/, ' ')
    expect(leaveHealthChecks()).toBe(true)
    type(/^Outcome/, 'To hospital today')
    // Both in one save.
    expect(pick('Blood group').disabled).toBe(false)
    fireEvent.change(pick('Blood group'), { target: { value: 'O+' } })
    expect(box(/^Outcome/).value).toBe('To hospital today')
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ outcome: 'Blood group: O+. Rest To hospital today' }))
    expect(within(region()).getByText('Rest To hospital today', { selector: 'p' })).toBeTruthy()
    await waitFor(() => expect(pick('Blood group').disabled).toBe(true))
    expect(within(region()).queryByText(REFUSED)).toBeNull()
  })

  it('“Not known” can become a blood group, never be emptied, and an old genotype stays before it', async () => {
    health.checks = { version: 1, values: { outcome: 'Genotype: AS. Blood group: Not known. Rest' } }
    await open({ campaign: CLOSED })
    expect(pick('Blood group').disabled).toBe(false)
    expect(within(pick('Blood group')).queryByRole('option', { name: 'Not recorded' })).toBeNull()
    fireEvent.change(pick('Blood group'), { target: { value: 'O+' } })
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ outcome: 'Genotype: AS. Blood group: O+. Rest' }))
    await waitFor(() => expect(pick('Blood group').disabled).toBe(true))
  })

  it('typed before the end was known, with a full stop after the saved text: saved as typed', async () => {
    health.checks = { version: 1, values: { weightKg: 64, outcome: 'Rest' } }
    await open()
    type(/^Weight/, '46')
    type(/^Outcome/, 'Rest. To hospital today')
    await saveChecks()
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg']))
    expect(health.checks!.values).toMatchObject({ weightKg: 64, outcome: 'Rest. To hospital today' })
  })

  it('advice can be added after a saved blood group, and no blood group to a text that says one already', async () => {
    health.checks = { version: 1, values: { outcome: 'Blood group: O+.' } }
    await open({ campaign: CLOSED })
    expect([box(/^Outcome/).readOnly, pick('Blood group').disabled]).toEqual([false, true])
    cleanup()
    health.checks = { version: 2, values: { outcome: 'Group O positive' } }
    await open({ campaign: CLOSED })
    expect(pick('Blood group').disabled).toBe(true)
  })

  it.each([['typed with the saved blood group in it', 'Blood group: O+. To hospital today'], ['typed without it', 'To hospital today']])('from the phone, beside a refused value: advice %s is saved after it', async (_how, outcome) => {
    health.checks = { version: 1, values: { weightKg: 64, outcome: 'Blood group: O+.' } }
    const typed = input({ weightKg: 46, bpSystolic: 200, bpDiastolic: 125, outcome })
    await keepHealthChecks({ accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, personName: 'Demo Person', input: typed, idempotencyKey: 'key-1', baseVersion: 1,
      base: input({ weightKg: 64, outcome: outcome.startsWith('Blood') ? 'Blood group: O+.' : null }), form: keptForm(formOfInput(typed)), attempted: false })
    const [entry] = await checks.list()
    expect(await sendHealthChecksNow(entry!.entryId)).toMatchObject({ kind: 'refused', refusal: REFUSED })
    expect(health.checks!.values).toMatchObject({ weightKg: 64, bpSystolic: 200, bpDiastolic: 125, outcome: 'Blood group: O+. To hospital today' })
    expect(await checks.list()).toMatchObject([{ state: 'refused', form: { weightKg: '46', bpSystolic: '200', outcome: 'To hospital today' }, base: { outcome: 'Blood group: O+. To hospital today' } }])
  })

  it('one refused, then another added with no signal: the one added is sent, and the one refused stays to be told', async () => {
    health.checks = { version: 1, values: { outcome: 'Rest' } }
    await open()
    type(/^Outcome/, 'Go home')
    await saveChecks()
    await waitFor(() => expect(notSaved()).toEqual(['Outcome or advice: Go home']))
    health.signal = false
    type(/^Outcome/, 'To hospital today')
    type(/^Pulse/, '80')
    await saveChecks()
    await waitFor(() => expect(within(region()).getAllByText(SCREENING_QUEUED).length).toBeGreaterThan(0))
    expect(await checks.list()).toMatchObject([{ state: 'waiting', input: { pulseBpm: 80, outcome: 'Rest To hospital today' }, notTaken: { form: { outcome: 'Go home' } } }])
    expect(notSaved()).toEqual(['Outcome or advice: Go home'])
    // Opened again with no signal, and from the phone's own list: both are told apart.
    cleanup()
    await open()
    expect([box(/^Outcome/).value, notSaved()]).toEqual(['To hospital today', ['Outcome or advice: Go home']])
    health.signal = true
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(health.checks!.values).toMatchObject({ pulseBpm: 80, outcome: 'Rest To hospital today' })
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { outcome: 'Go home' } }])
    await waitFor(() => expect(notSaved()).toEqual(['Outcome or advice: Go home']))
  })
})

describe('typed with no signal, over something else that was saved first', () => {
  const keep = async (values: Record<string, unknown>, more: Partial<Parameters<typeof keepHealthChecks>[0]> = {}) => {
    const typed = input(values)
    return (await keepHealthChecks({ accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, personName: 'Demo Person', input: typed, idempotencyKey: 'key-1', baseVersion: 'unknown', base: null,
      form: keptForm(formOfInput(typed)), attempted: false, campaignId: 'campaign-1', corrects: false, ...more })).entry!
  }
  const LATE = { mainComplaint: 'cough', bpSystolic: 200, bpDiastolic: 125, referred: true, referredTo: 'Demo Clinic' }
  beforeEach(() => {
    health.checks = { version: 1, values: { mainComplaint: 'headache' } }
    api.outreachCampaigns.mockResolvedValue([CLOSED])
  })

  it('after the end: the first values and the referral go, once, and only the field that differs waits', async () => {
    const entry = await keep(LATE)
    expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'refused', refusal: REFUSED })
    expect(health.checks).toMatchObject({ version: 2, values: { mainComplaint: 'headache', bpSystolic: 200, bpDiastolic: 125, referred: true, referredTo: 'Demo Clinic' } })
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, base: { mainComplaint: 'headache', bpSystolic: 200 } }])
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.checks!.version).toBe(2)
    await open({ campaign: CLOSED })
    await waitFor(() => expect(notSaved()).toEqual(['Main complaint: cough']))
    expect([box(/^Main complaint/).value, box(/^Referred to/).value]).toEqual(['headache', 'Demo Clinic'])
  })

  it('a referral someone recorded meanwhile stays theirs, and the one typed here is still told', async () => {
    health.checks = { version: 4, values: { referred: true, referredTo: 'Demo Hospital C' } }
    const entry = await keep({ ...LATE, mainComplaint: null })
    await sendHealthChecksNow(entry.entryId)
    expect(health.checks!.values).toMatchObject({ bpSystolic: 200, referredTo: 'Demo Hospital C' })
    await open({ campaign: CLOSED })
    await waitFor(() => expect(notSaved()).toEqual(['Referred: Yes, to Demo Clinic']))
  })

  it.each([['something else saved with no signal', '37.2', null], ['the referral typed again', '37.2', 'Demo Clinic B']])('a referral that stays theirs, then %s: the older one never goes by itself', async (_what, temperature, place) => {
    health.checks = { version: 4, values: { referred: true, referredTo: 'Demo Hospital C' } }
    await sendHealthChecksNow((await keep({ ...LATE, mainComplaint: null })).entryId)
    await open({ campaign: CLOSED })
    await waitFor(() => expect(notSaved()).toEqual(['Referred: Yes, to Demo Clinic']))
    health.signal = false
    type(/^Temperature/, temperature)
    if (place) type(/^Referred to/, place)
    await saveChecks()
    await waitFor(async () => expect(await checks.list()).toMatchObject([{ state: 'waiting' }]))
    health.signal = true
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(health.checks!.values).toMatchObject({ temperatureC: 37.2, bpSystolic: 200, referredTo: place ?? 'Demo Hospital C' })
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { referredTo: 'Demo Clinic' } }])
    await waitFor(() => expect(notSaved()).toEqual(['Referred: Yes, to Demo Clinic']))
  })

  it('past its end by a time Health ID wrote, though nobody closed it', async () => {
    api.outreachCampaigns.mockResolvedValue([{ ...RUNNING, endsAt: '2026-11-30T17:00:00.000Z' }])
    const entry = await keep(LATE)
    expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'refused' })
    expect(health.checks!.values).toMatchObject({ mainComplaint: 'headache', bpSystolic: 200 })
  })

  it.each([['in a running campaign', { campaignId: 'campaign-1' }, RUNNING], ['kept by someone who may correct saved results', { corrects: true }, CLOSED], ['kept by an older page, which names no campaign', { campaignId: undefined, corrects: undefined }, CLOSED]])('%s: all of it is kept to check, as before', async (_when, more, campaign) => {
    api.outreachCampaigns.mockResolvedValue([campaign])
    const entry = await keep(LATE, more)
    expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'clash' })
    expect(health.checks).toEqual({ version: 1, values: { mainComplaint: 'headache' } })
    expect(await checks.list()).toMatchObject([{ state: 'clash', input: LATE }])
  })

  it('no signal as the campaign is asked about: they wait, and go later', async () => {
    api.outreachCampaigns.mockRejectedValueOnce(NO_SIGNAL)
    const entry = await keep(LATE)
    expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'unsent' })
    expect(await checks.list()).toMatchObject([{ state: 'waiting', input: LATE }])
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.checks).toMatchObject({ version: 2, values: { bpSystolic: 200 } })
  })

  it('the answer lost as the first values go: saved once, and only the field that differs waits', async () => {
    const real = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementationOnce(async (...sent: unknown[]) => { await real(...sent); throw NO_SIGNAL })
    const entry = await keep(LATE)
    expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'unsent' })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.checks!.version).toBe(2)
    expect(await checks.list()).toMatchObject([{ state: 'refused', base: { bpSystolic: 200, mainComplaint: 'headache' } }])
  })

  it.each([
    ['running', RUNNING, 'Blood group: O+.', 'To hospital today'], ['running', RUNNING, 'To hospital today', 'Blood group: O+.'],
    ['ended', CLOSED, 'Blood group: O+.', 'To hospital today'], ['ended', CLOSED, 'To hospital today', 'Blood group: O+.'],
  ])('campaign %#, %s: one saved the blood group and the other the advice, and both are kept', async (state, campaign, saved, outcome) => {
    health.rule = state === 'ended'
    api.outreachCampaigns.mockResolvedValue([campaign])
    health.checks = { version: 1, values: { outcome: saved } }
    const entry = await keep({ outcome, bpSystolic: 200, bpDiastolic: 125 })
    expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'sent' })
    expect(health.checks!.values).toMatchObject({ outcome: 'Blood group: O+. To hospital today', bpSystolic: 200 })
    expect(await checks.list()).toEqual([])
  })

  it('two different blood groups are never joined: after the end the blood pressure goes, and the saved one stays', async () => {
    health.checks = { version: 1, values: { outcome: 'Blood group: A+.' } }
    const entry = await keep({ outcome: 'Group O+', bpSystolic: 200, bpDiastolic: 125 })
    expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'refused' })
    expect(health.checks!.values).toMatchObject({ outcome: 'Blood group: A+.', bpSystolic: 200 })
    expect(await checks.list()).toMatchObject([{ state: 'refused', form: { outcome: 'Group O+' } }])
  })

  describe('a medicine typed otherwise by two people', () => {
    const given = (...rows: [string, string | null][]) => rows.map(([name, dose]) => ({ name, dose }))
    const [HALF, ONE, TWO] = [given(['Demo Tablet A', '500 mg']), given(['Demo Tablet A', '1 g']), given(['Demo Tablet A', '2 g'])]
    const saved = () => health.checks!.values.medicinesGiven
    const doseOfFirst = async (dose: string) => {
      await press(within(within(region()).getByRole('group', { name: 'Medicines given' })).getAllByRole('button')[0]!)
      type('Dose of medicine 1', dose)
    }
    /** Typed on `base`, while an organiser saved `held` over it. */
    const corrected = (base = HALF, more: Partial<Parameters<typeof keepHealthChecks>[0]> = {}) => {
      health.checks = { version: 2, values: { medicinesGiven: TWO } }
      return keep({ medicinesGiven: ONE, pulseBpm: 80 }, { baseVersion: 1, base: input({ medicinesGiven: base }), ...more })
    }

    it.each([['another dose saved', HALF], ['no dose saved', given(['Demo Tablet A', null])]])('over %s: after the end the correction is never sent as one more medicine, and is told', async (_what, base) => {
      const entry = await corrected(base)
      expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'refused', refusal: REFUSED })
      expect(health.checks!.values).toMatchObject({ medicinesGiven: TWO, pulseBpm: 80 })
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(saved()).toEqual(TWO)
      await open({ campaign: CLOSED })
      await waitFor(() => expect(notSaved()).toEqual(['Medicine 2: Demo Tablet A, 1 g']))
      await waitFor(() => expect(box('Medicine 1').value).toBe('Demo Tablet A'))
      expect(within(region()).queryByRole('textbox', { name: 'Medicine 2' })).toBeNull()
    })

    it('the same where only Health ID’s refusal of something else says that the campaign has ended', async () => {
      health.checks = { version: 2, values: { medicinesGiven: TWO, weightKg: 64 } }
      api.outreachCampaigns.mockResolvedValue([])
      const entry = await keep({ medicinesGiven: ONE, weightKg: 46, pulseBpm: 80 }, { baseVersion: 1, base: input({ medicinesGiven: HALF, weightKg: 64 }) })
      expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'refused', refusal: REFUSED })
      expect(health.checks!.values).toMatchObject({ medicinesGiven: TWO, weightKg: 64, pulseBpm: 80 })
      await open({ campaign: CLOSED })
      await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg', 'Medicine 2: Demo Tablet A, 1 g']))
    })

    it('opened after the end and not sent just then: theirs is on the form, and the correction beside it, whatever is typed next', async () => {
      await corrected()
      api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
      await open({ campaign: CLOSED })
      await waitFor(() => expect(notSaved()).toEqual(['Medicine 2: Demo Tablet A, 1 g']))
      type(/^Temperature/, '37.2')
      await saveChecks()
      await wait()
      expect(health.checks!.values).toMatchObject({ medicinesGiven: TWO, temperatureC: 37.2 })
      expect(notSaved()).toEqual(['Medicine 2: Demo Tablet A, 1 g'])
    })

    it.each([['on the phone’s site', true], ['on the hospital EHR’s site', false]])('on the open page, %s: the same, though nothing said before that the campaign has ended', async (_where, phone) => {
      health.checks = { version: 1, values: { medicinesGiven: HALF } }
      await open({ phone })
      await doseOfFirst('1 g')
      type(/^Pulse/, '80')
      health.checks = { version: 2, values: { medicinesGiven: TWO } }
      await saveChecks()
      await waitFor(() => expect(notSaved()).toEqual(['Medicine 2: Demo Tablet A, 1 g']))
      expect(health.checks!.values).toMatchObject({ medicinesGiven: TWO, pulseBpm: 80 })
      expect(within(region()).getByText(phone ? REFUSED : REFUSED_PAGE)).toBeTruthy()
    })

    it.each([['on the phone’s site', true], ['on the hospital EHR’s site', false]])('on the open page, %s, where only Health ID’s refusal of something else says that it has ended', async (_where, phone) => {
      health.checks = { version: 1, values: { medicinesGiven: HALF, weightKg: 64 } }
      api.outreachCampaigns.mockResolvedValue([])
      await open({ phone })
      await doseOfFirst('1 g')
      type(/^Weight/, '46')
      type(/^Pulse/, '80')
      health.checks = { version: 2, values: { medicinesGiven: TWO, weightKg: 64 } }
      await saveChecks()
      await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg', 'Medicine 2: Demo Tablet A, 1 g']))
      expect(health.checks!.values).toMatchObject({ medicinesGiven: TWO, weightKg: 64, pulseBpm: 80 })
    })

    it.each([['in a running campaign', {}, RUNNING], ['by someone who may correct saved results', { corrects: true }, CLOSED]])('%s: both are saved, as before', async (_when, more, campaign) => {
      health.rule = false
      api.outreachCampaigns.mockResolvedValue([campaign])
      const entry = await corrected(HALF, more)
      expect(await sendHealthChecksNow(entry.entryId)).toMatchObject({ kind: 'sent' })
      expect(saved()).toEqual([...TWO, ...ONE])
    })

    it('medicines only added by both, or corrected by both to the same: all are saved, and nothing is left to tell', async () => {
      const [B, C] = [given(['Demo Tablet B', null]), given(['Demo Tablet C', '5 mg'])]
      health.checks = { version: 2, values: { medicinesGiven: [...HALF, ...B] } }
      const added = await keep({ medicinesGiven: [...HALF, ...C] }, { baseVersion: 1, base: input({ medicinesGiven: HALF }) })
      expect(await sendHealthChecksNow(added.entryId)).toMatchObject({ kind: 'sent' })
      expect(saved()).toEqual([...HALF, ...B, ...C])
      health.checks = { version: 2, values: { medicinesGiven: ONE } }
      const same = await keep({ medicinesGiven: ONE, pulseBpm: 80 }, { idempotencyKey: 'key-2', baseVersion: 1, base: input({ medicinesGiven: HALF }) })
      expect(await sendHealthChecksNow(same.entryId)).toMatchObject({ kind: 'sent' })
      expect(health.checks!.values).toMatchObject({ medicinesGiven: ONE, pulseBpm: 80 })
      expect(await checks.list()).toEqual([])
    })
  })

  it('the page keeps with them which campaign they are of, and whether who typed them may correct results', async () => {
    await open()
    health.signal = false
    type(/^Pulse/, '80')
    await saveChecks()
    await waitFor(async () => expect(await checks.list()).toMatchObject([{ campaignId: 'campaign-1', corrects: false }]))
  })
})

describe('kept by an older page, the whole visit, never said what of it was saved', () => {
  const VISIT = { weightKg: 46, pulseBpm: 80, referred: true, referredTo: 'Demo Clinic A', medicinesGiven: [{ name: 'Demo Tablet', dose: null }] }
  /** Typed on a weight of 64; the organiser recorded a referral since. */
  async function older(patch: Record<string, unknown>) {
    health.checks = { version: 1, values: { weightKg: 64 } }
    const typed = input(VISIT)
    await keepHealthChecks({ accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, personName: 'Demo Person', input: typed, idempotencyKey: 'key-1', baseVersion: 1, base: input({ weightKg: 64 }),
      form: keptForm(formOfInput(typed)), attempted: true })
    await checks.change(all => ({ put: all.map(entry => ({ ...entry, ...patch }) as typeof entry), result: undefined }))
    health.checks = { version: 5, values: { weightKg: 64, referred: true, referredTo: 'Demo Hospital C' } }
  }

  it.each([['refused in general words', { state: 'refused', refusal: SCREENING_INVALID, judged: true }], ['marked as someone else’s first', { state: 'clash' }]])('%s: opened after the end, what nobody saved goes, and nothing older goes over what is saved', async (_how, patch) => {
    await older(patch)
    await open({ campaign: CLOSED })
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg', 'Referred: Yes, to Demo Clinic A']))
    const now = { weightKg: 64, pulseBpm: 80, referredTo: 'Demo Hospital C', medicinesGiven: [{ name: 'Demo Tablet', dose: null }] }
    expect(health.checks!.values).toMatchObject(now)
    expect([box(/^Weight/).value, box(/^Pulse/).value, box(/^Referred to/).value]).toEqual(['64', '80', 'Demo Hospital C'])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(leaveHealthChecks()).toBe(true)
    confirm.mockRestore()
    type(/^Temperature/, '37.2')
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ ...now, temperatureC: 37.2 }))
    expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { weightKg: '46', referredTo: 'Demo Clinic A' } }])
  })

  it('refused for a number out of range: opened after the end, that number is left out and the rest goes', async () => {
    await older({ state: 'refused', refusal: SCREENING_OUT_OF_RANGE, judged: true })
    const real = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementation(async (...sent: unknown[]) => {
      if ((sent[2] as Record<string, unknown>).pulseBpm !== null) throw new HidApiError(422, 'x', { code: 'OUTREACH_SCREENING_OUT_OF_RANGE', detail: 'pulseBpm must be between 20 and 60' })
      return real(...sent)
    })
    await open({ campaign: CLOSED })
    await waitFor(() => expect(notSaved()).toEqual(['Pulse: 80 beats a minute', 'Weight: 46 kg', 'Referred: Yes, to Demo Clinic A']))
    expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: null, referredTo: 'Demo Hospital C', medicinesGiven: [{ name: 'Demo Tablet', dose: null }] })
  })

  it.each([['waiting', { state: 'waiting' }], ['marked as someone else’s first', { state: 'clash' }]])('%s, and not sent just now: theirs stays on the form, and once something is saved nothing of the older visit goes again', async (_how, patch) => {
    await older(patch)
    // Neither the send as it was typed nor the one of the rest goes through.
    const real = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementation(async () => { throw NO_SIGNAL })
    await open({ campaign: CLOSED })
    await wait()
    expect([box(/^Weight/).value, box(/^Pulse/).value, box(/^Referred to/).value, box('Medicine 1').value]).toEqual(['64', '80', 'Demo Hospital C', 'Demo Tablet'])
    expect(notSaved()).toEqual(['Weight: 46 kg', 'Referred: Yes, to Demo Clinic A'])
    expect(leaveHealthChecks()).toBe(true)
    api.saveOutreachScreening.mockImplementation(real)
    type(/^Pulse/, '82')
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 82, referredTo: 'Demo Hospital C' }))
    await waitFor(async () => expect(await checks.list()).toMatchObject([{ state: 'refused', refusal: REFUSED, form: { weightKg: '46', pulseBpm: '82', referredTo: 'Demo Clinic A' } }]))
    // The organiser takes the medicine out: it doesn't come back.
    health.checks = { version: 20, values: { ...health.checks!.values, medicinesGiven: null } }
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(health.checks).toMatchObject({ version: 20, values: { medicinesGiven: null } })
  })

  it('with a backend that doesn’t have the rule yet, a saved value is not changed either', async () => {
    await older({ state: 'refused', refusal: SCREENING_INVALID, judged: true })
    health.rule = false
    health.checks = { version: 1, values: { weightKg: 64 } }
    await open({ campaign: CLOSED })
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg']))
    expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 80, referredTo: 'Demo Clinic A' })
  })

  it('with nothing saved for them yet: all of it goes', async () => {
    await older({ state: 'refused', refusal: SCREENING_INVALID, judged: true })
    health.checks = null
    await open({ campaign: CLOSED })
    await waitFor(() => expect(health.checks!.values).toMatchObject(VISIT))
    await waitFor(async () => expect(await checks.list()).toEqual([]))
    expect(listedNotSaved()).toBeNull()
  })

  it('the signal goes as it is sent: it stays on the phone as it was, and goes the next time', async () => {
    await older({ state: 'clash' })
    api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
    await open({ campaign: CLOSED })
    await wait()
    expect(health.checks!.version).toBe(5)
    expect(await checks.list()).toMatchObject([{ state: 'clash', input: VISIT }])
    // Beside what is saved meanwhile, never over it.
    expect([box(/^Weight/).value, box(/^Referred to/).value]).toEqual(['64', 'Demo Hospital C'])
    expect(notSaved()).toContain('Referred: Yes, to Demo Clinic A')
    cleanup()
    await open({ campaign: CLOSED })
    await waitFor(() => expect(notSaved()).toEqual(['Weight: 46 kg', 'Referred: Yes, to Demo Clinic A']))
  })

  it('opened in a running campaign it is shown to check, as before, and nothing is sent', async () => {
    health.rule = false
    await older({ state: 'clash' })
    await open()
    await wait()
    expect(health.checks!.version).toBe(5)
    expect(await checks.list()).toMatchObject([{ state: 'clash', input: VISIT }])
  })
})

describe('sensitive results once the campaign has ended', () => {
  const recorded = (values: Partial<Row> = {}) => row('hiv', 'reactive', { version: 1, testerName: 'Demo Tester One', hivPretestCounselled: true, ...values })
  const again = row('hiv', 'reactive', { testerName: 'Demo Tester Two', hivPretestCounselled: true, posttestCounselled: true, resultGivenInPerson: true, referredTo: 'Demo Clinic' })
  const keepAgain = () => changeSensitive(sensitive, { accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, base: { hiv: null }, baseVersion: null, tests: [again, row('hbsag', 'reactive')] })

  it('the same result by another tester: the counselling and referral with it are saved with the saved name, and only the name stays', async () => {
    health.tests = { version: 1, rows: [recorded()] }
    await keepAgain()
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.tests!.rows.find(({ test }) => test === 'hiv')).toMatchObject({ result: 'reactive', testerName: 'Demo Tester One', posttestCounselled: true, resultGivenInPerson: true, referredTo: 'Demo Clinic' })
    expect(health.tests!.rows.find(({ test }) => test === 'hbsag')).toMatchObject({ result: 'reactive' })
    const [entry] = await sensitive.list()
    expect(entry!.tests).toMatchObject([{ test: 'hiv', testerName: 'Demo Tester Two', posttestCounselled: false, resultGivenInPerson: false, referredTo: null }])
    expect(stopOf(entry!, 'hiv')).toEqual({ refusal: REFUSED })
    expect(new Set(health.testsSent.map(({ key }) => key)).size).toBe(health.testsSent.length)
    const sent = health.testsSent.length
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.testsSent.length).toBe(sent)
    await open({ results: true, campaign: CLOSED })
    await waitFor(() => expect(notSaved(results())).toEqual(['HIV rapid test: Reactive. Tested by Demo Tester Two.']))
  })

  it('the same, with the answer lost: saved once, and only the name stays', async () => {
    health.tests = { version: 1, rows: [recorded()] }
    await keepAgain()
    const real = api.saveOutreachSensitiveTests.getMockImplementation()!
    let lose = true
    api.saveOutreachSensitiveTests.mockImplementation(async (...sent: unknown[]) => {
      const before = health.tests!.version
      const answer = await real(...sent)
      if (lose && health.tests!.version > before) { lose = false; throw NO_SIGNAL }
      return answer
    })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    const saved = health.tests!.version
    expect(await sensitive.list()).toMatchObject([{ state: 'waiting' }])
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.tests!.version).toBe(saved)
    expect(health.tests!.rows.find(({ test }) => test === 'hiv')).toMatchObject({ testerName: 'Demo Tester One', posttestCounselled: true, referredTo: 'Demo Clinic' })
    const [entry] = await sensitive.list()
    expect(entry).toMatchObject({ state: 'refused', refusal: REFUSED, tests: [{ test: 'hiv', testerName: 'Demo Tester Two', posttestCounselled: false }] })
  })

  it.each([['on the phone’s site', true], ['on the hospital EHR’s site', false]])('the same from the page, before it knows the campaign has ended, %s', async (_where, phone) => {
    health.tests = { version: 1, rows: [recorded()] }
    await open({ results: true, phone })
    fireEvent.change(within(results()).getByRole('textbox', { name: 'Tested by' }), { target: { value: 'Demo Tester Two' } })
    await press(within(within(results()).getByRole('group', { name: HIV })).getByRole('checkbox', { name: 'Post-test counselling given' }))
    await saveResults()
    await waitFor(() => expect(health.tests!.rows[0]).toMatchObject({ testerName: 'Demo Tester One', posttestCounselled: true }))
    await waitFor(() => expect(notSaved(results())).toEqual(['HIV rapid test: Reactive. Tested by Demo Tester Two.']))
    expect(results().textContent).toContain(phone ? REFUSED : REFUSED_PAGE)
    expect((within(within(results()).getByRole('group', { name: HIV })).getByRole('checkbox', { name: 'Post-test counselling given' }) as HTMLInputElement).checked).toBe(true)
  })

  it('one refused test never holds back the others: they go without it under a new key, and it stays on the phone to read', async () => {
    health.tests = { version: 1, rows: [row('hiv', 'non_reactive', { version: 1 })] }
    await open({ results: true })
    setResult(HIV, 'reactive')
    setResult(HBSAG, 'non_reactive')
    setResult(SYPHILIS, 'reactive')
    await saveResults()
    await waitFor(() => expect(within(results()).getAllByText(REFUSED, { exact: false }).length).toBeGreaterThan(0))
    expect(health.tests!.rows.map(({ test, result }) => `${test} ${result}`).sort()).toEqual(['hbsag non_reactive', 'hiv non_reactive', 'syphilis reactive'])
    expect(health.testsSent.map(({ tests }) => tests)).toEqual([['hiv', 'hbsag', 'syphilis'], ['hbsag', 'syphilis']])
    expect(new Set(health.testsSent.map(({ key }) => key)).size).toBe(2)
    expect([result(HIV).value, result(HIV).disabled]).toEqual(['non_reactive', true])
    expect(notSaved(results())).toEqual(['HIV rapid test: Reactive.'])
    const [entry] = await sensitive.list()
    expect(entry!.tests.map(({ test }) => test)).toEqual(['hiv'])
    expect(stopOf(entry!, 'hiv')).toEqual({ refusal: REFUSED })
    // Never sent again: by the phone, by a reload, or by Save.
    const sent = health.testsSent.length
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    await saveResults()
    cleanup()
    await open({ results: true })
    expect(health.testsSent.length).toBe(sent)
    await waitFor(() => expect(notSaved(results())).toEqual(['HIV rapid test: Reactive.']))
    // Told to the organiser, it can be taken off the phone.
    await press(within(results()).getByRole('button', { name: 'Remove from this phone' }))
    expect(await sensitive.list()).toHaveLength(1)
    await press(within(results()).getByRole('button', { name: 'Yes, remove it' }))
    expect(await sensitive.list()).toEqual([])
  })

  it('kept on the phone and sent later: a first result is not lost because another one was refused', async () => {
    health.tests = { version: 1, rows: [row('hiv', 'non_reactive', { version: 1 })] }
    await changeSensitive(sensitive, { accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, tests: [row('hiv', 'reactive'), row('hbsag', 'reactive')], base: { hiv: row('hiv', 'non_reactive'), hbsag: null }, baseVersion: 1 })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.tests!.rows.map(({ test, result }) => `${test} ${result}`).sort()).toEqual(['hbsag reactive', 'hiv non_reactive'])
    const [entry] = await sensitive.list()
    expect([entry!.tests.map(({ test }) => test), stopOf(entry!, 'hiv')]).toEqual([['hiv'], { refusal: REFUSED }])
    const sent = health.testsSent.length
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(health.testsSent.length).toBe(sent)
  })

  it('in a closed campaign: saved results read only, counselling and referral open, beside a refused one that stays on the phone', async () => {
    health.tests = { version: 1, rows: [row('hiv', 'reactive', { version: 2, testerName: 'Demo Tester', hivPretestCounselled: true, referredTo: 'Demo Clinic' }), row('hbsag', 'not_done', { version: 1 })] }
    await changeSensitive(sensitive, { accountId: ACCOUNT, facilityId: GROUP, target: { caseId: CASE }, tests: [row('hiv', 'non_reactive')], base: { hiv: row('hiv', 'reactive') }, baseVersion: 1 })
    await open({ results: true, campaign: CLOSED })
    await waitFor(() => expect(notSaved(results())).toEqual(['HIV rapid test: Non-reactive.']))
    expect(within(results()).getByText(READ_ONLY)).toBeTruthy()
    const tick = (name: string) => within(within(results()).getByRole('group', { name: HIV })).getByRole('checkbox', { name }) as HTMLInputElement
    expect([result(HIV).disabled, tick('Pre-test counselling given').disabled, tick('Post-test counselling given').disabled, result(HBSAG).disabled, result(SYPHILIS).disabled]).toEqual([true, true, false, false, false])
    await press(tick('Post-test counselling given'))
    const refer = within(within(results()).getByRole('group', { name: HIV })).getByRole('textbox', { name: 'Referred to' }) as HTMLInputElement
    fireEvent.change(refer, { target: { value: '' } })
    fireEvent.blur(refer)
    expect(refer.value).toBe('Demo Clinic')
    setResult(HBSAG, 'reactive')
    fireEvent.change(within(results()).getByRole('textbox', { name: 'Tested by' }), { target: { value: 'Another Tester' } })
    await saveResults()
    await waitFor(() => expect(within(results()).getByText(SENSITIVE_SAVED)).toBeTruthy())
    expect(health.tests!.rows.find(({ test }) => test === 'hiv')).toMatchObject({ result: 'reactive', posttestCounselled: true, testerName: 'Demo Tester', referredTo: 'Demo Clinic' })
    expect(health.tests!.rows.find(({ test }) => test === 'hbsag')).toMatchObject({ result: 'reactive', testerName: 'Another Tester' })
    expect((await sensitive.list()).map(entry => entry.tests.map(({ test, result }) => `${test} ${result}`))).toEqual([['hiv non_reactive']])
    expect(notSaved(results())).toEqual(['HIV rapid test: Non-reactive.'])
    // A follow-up beside a refused result needs signal: it is said, and the refused one is still on the phone.
    health.signal = false
    await press(tick('Result given to them in person'))
    await saveResults()
    await waitFor(() => expect(within(results()).getByText(SENSITIVE_NEEDS_SIGNAL, { exact: false })).toBeTruthy())
    expect((await sensitive.list())[0]!.tests).toMatchObject([{ test: 'hiv', result: 'non_reactive' }])
  })

  it('on the hospital EHR’s site: the words without the phone, listed on the page, and leaving asks', async () => {
    health.tests = { version: 1, rows: [row('hiv', 'non_reactive', { version: 1 })] }
    await open({ results: true, phone: false })
    setResult(HIV, 'reactive')
    setResult(HBSAG, 'non_reactive')
    await saveResults()
    await waitFor(() => expect(notSaved(results())).toEqual(['HIV rapid test: Reactive.']))
    expect(results().textContent).toContain(REFUSED_PAGE)
    expect(results().textContent).not.toContain('still on this phone')
    expect(health.tests!.rows.map(({ test, result }) => `${test} ${result}`).sort()).toEqual(['hbsag non_reactive', 'hiv non_reactive'])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(leaveHealthChecks()).toBe(false)
    confirm.mockRestore()
    expect(await sensitive.list()).toEqual([])
  })

  it('someone with outreach.campaign.write sees no change in a closed campaign', async () => {
    session.permissions = [...VOLUNTEER, 'outreach.campaign.write']
    health.rule = false
    health.tests = { version: 1, rows: [row('hiv', 'non_reactive', { version: 1 })] }
    await open({ results: true, campaign: CLOSED })
    expect(within(results()).queryByText(READ_ONLY)).toBeNull()
    setResult(HIV, 'reactive')
    await saveResults()
    await waitFor(() => expect(health.tests!.rows[0]).toMatchObject({ result: 'reactive' }))
  })
})

describe('health checks sent on top of someone else’s, whose answer never came', () => {
  const value = (name: RegExp | string) => box(name).value
  /** This volunteer's pulse and half a pressure, kept with no signal, then sent on top of the malaria test and the medicine someone else saved. */
  async function sentOnTheirs(landed: boolean) {
    health.rule = false
    health.checks = { version: 1, values: { weightKg: 64 } }
    await open()
    health.signal = false
    type(/^Pulse/, '80')
    type(/top number/, '150')
    await saveChecks()
    await waitFor(async () => expect(await checks.list()).toMatchObject([{ state: 'waiting', input: { pulseBpm: 80 } }]))
    // The site opened afresh, as after the browser was closed.
    cleanup()
    forgetLastReadChecks()
    sessionStorage.clear()
    health.signal = true
    health.checks = { version: 2, values: { weightKg: 64, malariaRdt: 'positive', medicinesGiven: [{ name: 'Demo Tablet', dose: '500 mg' }] } }
    const save = api.saveOutreachScreening.getMockImplementation()!
    // The answer is lost of the one put on top of theirs, not of those refused before it, as theirs came first.
    let lost = false
    api.saveOutreachScreening.mockImplementation(async (...sent: unknown[]) => {
      if (lost || (sent[3] as { version?: number }).version !== 2) return save(...sent)
      lost = true
      if (landed) await save(...sent)
      throw NO_SIGNAL
    })
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    // Kept as typed: theirs are never in it, so they can't look taken off here.
    expect(await checks.list()).toMatchObject([{ state: 'waiting', attempted: true, input: { pulseBpm: 80, malariaRdt: null } }])
  }
  it.each([['it was saved', true, false], ['it was saved, and there is signal', true, true], ['it was never saved', false, false]])('%s: opened again and saved once more, what the other person saved stays', async (_what, landed, signal) => {
    await sentOnTheirs(landed)
    health.signal = signal
    if (signal) api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
    await open()
    expect([value(/^Pulse/), value(/top number/)]).toEqual(['80', '150'])
    if (signal) expect([pick(/^Malaria/).value, value('Medicine 1')]).toEqual(['positive', 'Demo Tablet'])
    type(/^Temperature/, '37.2')
    await saveChecks()
    await wait()
    health.signal = true
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(health.checks!.values).toMatchObject({ weightKg: 64, pulseBpm: 80, temperatureC: 37.2, malariaRdt: 'positive', medicinesGiven: [{ name: 'Demo Tablet', dose: '500 mg' }] })
  })
})

describe('a saved medicine once the campaign has ended', () => {
  const SAVED = { version: 1, values: { medicinesGiven: [{ name: 'Demo Tablet', dose: '500 mg' }] } }
  const readOnly = () => [box('Medicine 1').readOnly, box(/^Dose of medicine 1/).readOnly, within(region()).queryByRole('button', { name: 'Remove medicine 1' })]
  const addMedicine = async (name: string) => {
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    type('Medicine 2', name)
  }
  it('stays read only after a save that left out a medicine with no name', async () => {
    health.checks = SAVED
    await open({ campaign: CLOSED })
    await addMedicine('')
    type('Dose of medicine 2', '5 ml')
    type(/^Pulse/, '80')
    await saveChecks()
    await waitFor(() => expect(health.checks!.values).toMatchObject({ pulseBpm: 80, ...SAVED.values }))
    expect(box(/^Dose of medicine 2/).value).toBe('5 ml')
    expect(readOnly()).toEqual([true, true, null])
    expect(box('Medicine 2').readOnly).toBe(false)
  })
  it('stays read only when health checks kept on the phone are opened again', async () => {
    health.checks = SAVED
    await open({ campaign: CLOSED })
    health.signal = false
    await addMedicine('Demo Syrup')
    await saveChecks()
    await waitFor(async () => expect(await checks.list()).toHaveLength(1))
    cleanup()
    await open({ campaign: CLOSED })
    expect(box('Medicine 2').value).toBe('Demo Syrup')
    expect(readOnly()).toEqual([true, true, null])
    expect(box('Medicine 2').readOnly).toBe(false)
  })
})

describe('someone whose access to the group has ended', () => {
  const gone = new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' })

  it('is told so, never to sign in again, and what they saved stays on the phone, waiting', async () => {
    health.checks = { version: 1, values: {} }
    api.saveOutreachScreening.mockRejectedValue(gone)
    api.saveOutreachSensitiveTests.mockRejectedValue(gone)
    await open({ results: true })
    type(/^Pulse/, '80')
    await saveChecks()
    await waitFor(() => expect(within(region()).getAllByText(ACCESS_ENDED, { exact: false }).length).toBeGreaterThan(0))
    setResult(HIV, 'reactive')
    await saveResults()
    await waitFor(() => expect(within(results()).getAllByText(ACCESS_ENDED, { exact: false }).length).toBeGreaterThan(0))
    expect(document.body.textContent).not.toMatch(/sign in again/i)
    expect(await checks.list()).toMatchObject([{ state: 'waiting', input: { pulseBpm: 80 } }])
    expect(await sensitive.list()).toMatchObject([{ state: 'waiting', tests: [{ test: 'hiv', result: 'reactive' }] }])
    expect(outreachProblemText(gone, 'x')).toBe(ACCESS_ENDED)
  })

  it('health checks whose page closes as the access ends are kept all the same', async () => {
    health.checks = { version: 1, values: {} }
    let answer: (error: unknown) => void = () => undefined
    api.saveOutreachScreening.mockImplementation(() => new Promise((_resolve, reject) => { answer = reject }))
    const view = await open()
    type(/^Pulse/, '80')
    await saveChecks()
    view.unmount()
    await act(async () => { answer(gone) })
    await waitFor(async () => expect(await checks.list()).toMatchObject([{ state: 'waiting', accountId: ACCOUNT, input: { pulseBpm: 80 } }]))
  })

  it('“Send now” says it once, for all that waits', () => {
    const said = queueSyncText({ sent: 0, waiting: 2, refused: 0, reason: 'membership', checksWaiting: 1, sensitiveWaiting: 1 })
    expect(said.split(ACCESS_ENDED)).toHaveLength(2)
    expect(said).not.toMatch(/sign in again/i)
    expect(queueSyncText({ sent: 0, waiting: 2, refused: 0, reason: 'session' })).toMatch(/Sign in again to send them/)
  })
  it('what they saved for another group still goes, in the same round', async () => {
    const queue = memoryQueueStore()
    setOutreachQueueStore(queue)
    try {
      const saved = (localCommandId: string, facilityId: string, minutesAgo: number) => queue.put({ localCommandId, temporaryPatientId: `tmp-${localCommandId}`, accountId: ACCOUNT, facilityId, savedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
        state: 'waiting', input: { fullName: 'Demo Person', sex: 'female', ageYears: 30 } })
      for (const [index, id] of ['cmd-1', 'cmd-2', 'cmd-3'].entries()) await saved(id, 'group-ended', 9 - index)
      await saved('cmd-4', GROUP, 1)
      api.createOutreachCase.mockImplementation(async (facilityId: string) => { if (facilityId === 'group-ended') throw gone; return { id: 'case-new' } })
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect((await queue.list()).map(({ localCommandId, state }) => `${localCommandId} ${state}`).sort()).toEqual(['cmd-1 waiting', 'cmd-2 waiting', 'cmd-3 waiting'])
      // The group is asked twice at most in a round, never once for each person.
      expect(api.createOutreachCase.mock.calls.filter(([facilityId]) => facilityId === 'group-ended')).toHaveLength(2)
    } finally { setOutreachQueueStore(null) }
  })
  it('a registration of theirs stays on the phone, waiting, and is not called refused', async () => {
    const queue = memoryQueueStore()
    setOutreachQueueStore(queue)
    try {
      await queue.put({ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', accountId: ACCOUNT, facilityId: GROUP, savedAt: new Date().toISOString(), state: 'waiting',
        input: { fullName: 'Demo Person', sex: 'female', ageYears: 30 } })
      api.createOutreachCase.mockRejectedValue(gone)
      expect(await sendWaitingOutreachEntriesFor(ACCOUNT)).toBe(1)
      expect(await queue.list()).toMatchObject([{ localCommandId: 'cmd-1', state: 'waiting' }])
      // On the page: why, never to sign in again.
      const { result } = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined))
      let synced: unknown
      await act(async () => { synced = await result.current.sync() })
      expect(synced).toMatchObject({ sent: 0, waiting: 1, refused: 0, reason: 'membership' })
    } finally { setOutreachQueueStore(null) }
  })
})

describe('a campaign’s staff list', () => {
  const staffList = async (members: readonly Record<string, unknown>[]) => {
    session.permissions = [...VOLUNTEER, 'outreach.campaign.write']
    session.roles = ['outreach_organiser']
    api.outreachCampaigns.mockResolvedValue([{ id: 'campaign-1', name: 'Demo health week', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', endsAt: null, rowVersion: 2 }])
    api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
    api.outreachCampaignMembers.mockResolvedValue([['m-1', 'membership-demo-1', 'admin'], ['m-2', 'membership-demo-2', 'enumerator'], ['m-3', 'membership-demo-3', 'enumerator']]
      .map(([id, membershipId, role]) => ({ id, campaignId: 'campaign-1', membershipId, role, createdAt: '2026-11-01T00:00:00.000Z' })))
    api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'admin', people: [{ membershipId: 'membership-demo-1', name: 'Demo Organiser', campaignRole: 'admin' }, { membershipId: 'membership-demo-2', name: 'Demo Volunteer', campaignRole: 'enumerator' }] })
    api.outreachInvitations.mockResolvedValue({ members, invitations: [] })
    api.outreachCases.mockResolvedValue([])
    api.outreachCasesPage.mockResolvedValue({ items: [], nextCursor: null })
    setOutreachQueueStore(memoryQueueStore())
    renderDept(<Outreach />)
    await waitFor(() => expect(api.outreachInvitations).toHaveBeenCalled())
    await press(within(await screen.findByRole('list', { name: 'Campaigns' })).getByRole('button', { name: /^Demo health week/ }))
    await waitFor(() => expect(screen.queryByText('Checking your role in this campaign…')).toBeNull())
    await screen.findByText('Demo Volunteer')
  }
  const member = (membershipId: string, name: string, status: string) => ({ membershipId, name, email: 'demo@example.test', roleCode: 'outreach_volunteer', status, joinedAt: '2026-11-10T09:00:00.000Z' })
  afterEach(() => setOutreachQueueStore(null))

  it('says “no longer in the group” beside a person whose access has ended, and beside nobody else', async () => {
    await staffList([member('membership-demo-2', 'Demo Volunteer', 'active'), member('membership-demo-3', 'Demo Leaver', 'ended')])
    const said = await screen.findAllByText('no longer in the group')
    expect(said).toHaveLength(1)
    expect(said[0]!.closest('li')!.textContent).toContain('Demo Leaver')
  })

  it('says nothing where the group’s list names nobody whose access ended', async () => {
    await staffList([member('membership-demo-2', 'Demo Volunteer', 'active')])
    expect(screen.queryByText('no longer in the group')).toBeNull()
  })
})
