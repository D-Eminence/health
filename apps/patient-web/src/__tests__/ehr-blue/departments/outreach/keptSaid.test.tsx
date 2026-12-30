/* What a person’s page says of results that left the phone: sent, or cleared. Fictional data only. */
import { act, configure, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { HealthChecks, PendingHealthChecksPage } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore, useOutreachQueue, type HealthChecksStore, type OutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { memorySensitiveStore, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { SENSITIVE_EXPIRED, SENSITIVE_SENT } from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import { clearedFor, forgetCleared, forgetOutreachTab, noteHeard } from '../../../../ehr-blue/departments/outreach/tabMemory'

// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(['outreach.registration.read', 'outreach.registration.write', 'outreach.sensitive-test.read', 'outreach.sensitive-test.write'],
    { id: 'f-1', name: 'Demo Outreach', roles: ['clinician'] })) }
})
const api = vi.hoisted(() => ({ createOutreachCase: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const ACCOUNT = 'staff-demo-1'
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
let queue: OutreachQueueStore
let checks: HealthChecksStore
let store: SensitiveStore
const hiv = (n: number, days: number, target: PendingSensitiveTests['target']): PendingSensitiveTests => ({
  entryId: `e-${n}`, accountId: ACCOUNT, facilityId: 'f-1', target, idempotencyKey: `key-${n}`, baseVersion: null, base: {}, attempted: false, savedAt: daysAgo(days), keptAt: daysAgo(days), state: 'waiting',
  tests: [{ test: 'hiv', result: 'reactive', consented: false, consentMethod: null, guardianName: null, hivPretestCounselled: true, repeatedAfterInvalid: false, resultGivenInPerson: false,
    posttestCounselled: false, referredTo: null, testerName: 'Demo Tester', counsellorName: null, consentNoticeVersion: null } as never] })
const region = () => screen.getByRole('region', { name: 'Sensitive tests' })
const shows = () => waitFor(() => expect((within(region()).getByRole('combobox', { name: 'HIV rapid test result' }) as HTMLSelectElement).value).toBe('reactive'))
const says = (text: string) => region().textContent!.includes(text)

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset()
  api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [], sensitiveTests: ['hiv'] } })
  forgetOutreachTab(); localStorage.clear(); sessionStorage.clear(); forgetCleared(ACCOUNT); noteHeard(new Date().toISOString())
  queue = { ...memoryQueueStore(), durable: true }; checks = { ...memoryChecksStore(), durable: true }; store = { ...memorySensitiveStore(), durable: true }
  setOutreachQueueStore(queue); setOutreachChecksStore(checks); setOutreachSensitiveStore(store)
})
afterEach(() => { setOutreachQueueStore(null); setOutreachChecksStore(null); setOutreachSensitiveStore(null); localStorage.clear() })

it('results cleared with their registration are never said to have been sent', async () => {
  await queue.put({ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', accountId: ACCOUNT, facilityId: 'f-1', savedAt: daysAgo(15), state: 'waiting',
    input: { campaignId: 'campaign-1', fullName: 'Demo Person', sex: 'female', ageYears: 30 } })
  await store.change(() => ({ put: [hiv(1, 1, { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' })], result: undefined }))
  api.createOutreachCase.mockRejectedValue(new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }))
  renderDept(<PendingHealthChecksPage facilityId="f-1" accountId={ACCOUNT} knownFields={[]} knownSensitiveTests={['hiv']} keepSensitive
    registration={{ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', name: 'Demo Person', ageYears: 30, sex: 'female' }} onBack={() => undefined} />)
  await shows()
  renderHook(() => useOutreachQueue(ACCOUNT, 'f-1', () => undefined))
  await waitFor(() => expect(clearedFor(ACCOUNT)).toMatchObject({ registrations: 1, sensitive: 1 }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
  expect(await store.list()).toEqual([])
  expect(says(SENSITIVE_SENT)).toBe(false)
})

it('a result past its 14 days that another tab sent is never said to be removed and never sent', async () => {
  await store.change(() => ({ put: [hiv(1, 15, { caseId: 'case-1' })], result: undefined }))
  api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
  api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
  renderDept(<HealthChecks facilityId="f-1" caseId="case-1" canWrite ageYears={30} sex="female" keepOffline keepSensitive accountId={ACCOUNT} />)
  await shows()
  // As the backend does: what was saved is what is read.
  const holds = new Map<string, unknown>()
  api.saveOutreachSensitiveTests.mockReset().mockImplementation(async (_f: string, caseId: string, tests: unknown) => { holds.set(caseId, { caseId, version: 1, tests }); return { sensitiveTests: holds.get(caseId) } })
  api.outreachSensitiveTests.mockReset().mockImplementation(async (_f: string, caseId: string) => ({ sensitiveTests: holds.get(caseId) ?? null, offers: { sensitiveTests: ['hiv'] } }))
  vi.resetModules()
  const other = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
  const otherSensitive = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
  other.setOutreachQueueStore(queue); other.setOutreachChecksStore(checks); otherSensitive.setOutreachSensitiveStore(store)
  await act(async () => { await other.sweepOutreachQueue(ACCOUNT) })
  expect(api.saveOutreachSensitiveTests.mock.calls.map(call => call[1])).toEqual(['case-1'])
  expect(clearedFor(ACCOUNT)).toBeNull()
  await store.change(() => ({ put: [hiv(2, 1, { caseId: 'case-2' })], result: undefined }))
  renderHook(() => useOutreachQueue(ACCOUNT, 'f-1', () => undefined))
  await waitFor(() => expect(api.saveOutreachSensitiveTests.mock.calls.map(call => call[1])).toEqual(['case-1', 'case-2']))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(says(SENSITIVE_EXPIRED)).toBe(false)
})
