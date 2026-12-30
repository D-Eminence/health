import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { forgetLastReadChecks, HealthChecks } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, sendSensitiveNow, setOutreachChecksStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { memorySensitiveStore, sensitiveChanged, setOutreachSensitiveStore, type SensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
// Fictional data only. A small stand-in for outreach-api.
// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(['outreach.registration.read', 'outreach.registration.write', 'outreach.sensitive-test.read', 'outreach.sensitive-test.write'], { id: 'group-1', name: 'Demo Outreach', roles: ['clinician'] })) }
})
const api = vi.hoisted(() => ({ outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
type Row = Record<string, unknown>
const [HIV, SYPHILIS, ME, NURSE] = ['HIV rapid test', 'Syphilis rapid test', 'membership-demo-1', 'membership-demo-2']
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
const health = { version: null as number | null, rows: [] as Row[], signal: true, reads: [] as string[] }
const offers = { fields: [], sensitiveTests: ['hiv', 'syphilis'] }
const answer = () => ({ sensitiveTests: health.version === null ? null : { caseId: 'case-1', version: health.version, tests: [...health.rows] }, offers })
const held = (test: unknown) => health.rows.find(row => row.test === test)
function put(tests: readonly Row[], by: string) {
  const at = '2026-12-17T09:40:00.000Z'
  const next = tests.map(row => ({ consented: false, repeatedAfterInvalid: false, ...row, version: Number(held(row.test)?.version ?? 0) + 1, recordedAt: at, updatedAt: at, recordedByMembershipId: held(row.test)?.recordedByMembershipId ?? by }))
  health.rows = [...health.rows.filter(row => !tests.some(({ test }) => test === row.test)), ...next]
  health.version = (health.version ?? 0) + 1
}
let store: SensitiveStore
beforeEach(() => {
  Object.assign(health, { version: null, rows: [], signal: true, reads: [] })
  forgetLastReadChecks(); sessionStorage.clear(); localStorage.clear()
  setOutreachChecksStore(memoryChecksStore())
  store = { ...memorySensitiveStore(), durable: true }
  setOutreachSensitiveStore(store)
  api.outreachScreening.mockImplementation(async () => ({ screening: null, offers }))
  api.outreachSensitiveTests.mockImplementation(async () => { if (!health.signal || health.reads.shift() === 'fails') throw NO_SIGNAL; return answer() })
  api.saveOutreachSensitiveTests.mockImplementation(async (_f: string, _c: string, tests: Row[], { version }: { version: number | null }) => {
    if (!health.signal) throw NO_SIGNAL
    if (version !== health.version) throw new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })
    put(tests, ME)
    return answer()
  })
})
afterEach(() => { vi.restoreAllMocks(); setOutreachSensitiveStore(null) })
const region = () => screen.getByRole('region', { name: 'Sensitive tests' })
const group = (label: string) => within(within(region()).getByRole('group', { name: label }))
const box = (label: string) => group(label).getByRole('combobox', { name: `${label} result` }) as HTMLSelectElement
const chosen = (label: string) => box(label).selectedOptions[0]!.textContent
const choose = (label: string, value: string) => fireEvent.change(box(label), { target: { value } })
const tick = (label: string, name: string) => fireEvent.click(group(label).getByRole('checkbox', { name }))
const text = () => region().textContent!
const pause = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 200) }) })
const press = async (name: string) => { await act(async () => { fireEvent.click(within(region()).getByRole('button', { name })) }); await pause() }
const signalBack = async () => { health.signal = true; await act(async () => { window.dispatchEvent(new Event('online')) }); await pause() }
const phoneSends = async () => { await act(async () => { for (const entry of await store.list()) await sendSensitiveNow(entry.entryId); sensitiveChanged() }); await pause() }
const kept = async () => (await store.list()).flatMap(entry => entry.tests.map(({ test, result }) => `${test} ${result}`))
async function open() {
  const page = renderDept(<HealthChecks facilityId="group-1" caseId="case-1" canWrite ageYears={30} sex="female" keepOffline keepSensitive accountId="staff-demo-1" />)
  await waitFor(() => expect(region()).toBeTruthy())
  await pause()
  return page
}

it('pre-test counselling ticked with no signal: once signal is back, the nurse’s Reactive is never shown as “Not recorded”', async () => {
  put([{ test: 'hiv', result: 'reactive', testerName: 'Demo Nurse', referredTo: 'Demo Clinic' }], NURSE)
  health.signal = false
  await open()
  expect(chosen(HIV)).toBe('Can’t be shown right now')
  tick(HIV, 'Pre-test counselling given')
  await signalBack()
  expect(text()).toContain('Last saved 17 Dec 2026')
  expect(text()).not.toContain('Results recorded earlier can’t be shown')
  expect(chosen(HIV)).not.toBe('Not recorded')
})
it('the same when the phone sends another result by itself, and the page is read again', async () => {
  health.signal = false
  const page = await open()
  choose(SYPHILIS, 'reactive')
  await press('Save results')
  page.unmount()
  await open()
  tick(HIV, 'Pre-test counselling given')
  put([{ test: 'hiv', result: 'reactive', testerName: 'Demo Nurse' }], NURSE)
  health.signal = true
  await phoneSends()
  expect(text()).toContain('Last saved 17 Dec 2026')
  expect(chosen(HIV)).not.toBe('Not recorded')
})

const WILL_BE_SENT = 'will be sent when there is signal'
it('a result the phone sent is not said to be waiting for signal, when the read after it fails', async () => {
  health.signal = false
  await open()
  choose(HIV, 'reactive')
  await press('Save results')
  expect(text()).toContain(WILL_BE_SENT)
  // Signal comes back: the phone reads, sends the result, and only the last read gets no answer.
  health.reads = ['answers', 'fails']
  await signalBack()
  expect(held('hiv')).toMatchObject({ result: 'reactive' })
  expect(await kept()).toEqual([])
  expect(text()).not.toContain(WILL_BE_SENT)
})
it('a result someone else’s is on record against is not said to be sent by itself', async () => {
  put([{ test: 'hiv', result: 'non_reactive', testerName: 'Demo Nurse' }], NURSE)
  health.signal = false
  await open()
  choose(HIV, 'reactive')
  await press('Save results')
  await signalBack()
  expect(text()).toContain('Someone else saved results for this person before yours were sent.')
  health.signal = false
  tick(HIV, 'Result given to them in person')
  await press('Save results')
  const said = text()
  health.signal = true
  await phoneSends()
  expect(held('hiv')).toMatchObject({ result: 'non_reactive' })
  expect(await kept()).toEqual(['hiv reactive'])
  expect(said).not.toContain(WILL_BE_SENT)
})

it('own earlier result, not on screen when this one was typed: a save over it never says someone else saved', async () => {
  put([{ test: 'hiv', result: 'non_reactive', testerName: 'Tester A' }], ME)
  health.signal = false
  await open()
  choose(HIV, 'reactive')
  await signalBack()
  await press('Save results')
  expect(held('hiv')).toMatchObject({ result: 'reactive', recordedByMembershipId: ME })
  expect(text()).not.toContain('Someone else')
})
it('stopped by the phone and said to be this volunteer’s own: saving it from the page says the same', async () => {
  put([{ test: 'hiv', result: 'non_reactive', testerName: 'Tester A' }], ME)
  health.signal = false
  await open()
  choose(HIV, 'reactive')
  await press('Save results')
  await signalBack()
  expect(text()).toContain('You recorded another result for this person before this one was sent.')
  tick(HIV, 'Result given to them in person')
  await press('Save results')
  expect(text()).not.toContain('Someone else')
})
it('and opened again with no signal, it is not turned into someone else’s', async () => {
  put([{ test: 'hiv', result: 'non_reactive', testerName: 'Tester A' }], ME)
  health.signal = false
  const page = await open()
  choose(HIV, 'reactive')
  await press('Save results')
  await signalBack()
  expect(text()).toContain('You recorded another result for this person before this one was sent.')
  page.unmount()
  health.signal = false
  await open()
  expect(text()).not.toContain('Someone else')
})

it('“Show their results” never says that this volunteer’s own result is what Health ID holds', async () => {
  put([{ test: 'hiv', result: 'non_reactive', testerName: 'Demo Nurse' }], NURSE)
  health.signal = false
  await open()
  choose(HIV, 'reactive')
  await press('Save results')
  await signalBack()
  expect(text()).toContain('Press Show their results')
  // One write to this phone's storage fails, just as this phone's copy is to be taken off.
  vi.spyOn(store, 'change').mockRejectedValueOnce(new Error('storage'))
  await press('Show their results')
  expect(held('hiv')).toMatchObject({ result: 'non_reactive' })
  if (text().includes('What Health ID holds now is shown here: HIV rapid test.')) expect(chosen(HIV)).toBe('Non-reactive')
})
