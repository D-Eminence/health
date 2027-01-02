import type { ReactElement } from 'react'
import { act, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { WalkInRequest, WalkInRequestTest, WalkInRow } from '../../../staff/labWalkIns'

/**
 * Shared helpers for the blue department pages' tests. All data is fictional:
 * "Patient One", HID-ZDEMAAA2, "Demo Laboratory".
 *
 * Each test file mocks the staff session and API itself (vi.mock is hoisted per
 * file), as the existing provider tests do:
 *
 *   const session = vi.hoisted(() => ({ permissions: [] as string[] }))
 *   vi.mock('../../../staff/App', () => ({ useStaff: () => staffContext(session.permissions) }))
 *   const api = vi.hoisted(() => ({ labWorkItems: vi.fn() }))
 *   vi.mock('../../../staff/api', () => ({ staffApi: api }))
 *
 * `staffContext` is imported inside the factory with `await import('./harness')`
 * when a factory needs it, or written out inline.
 */

export const DEMO_LABORATORY_ID = '98d00002-0000-4000-8000-000000000002'
export const DEMO_PHARMACY_ID = '98d00002-0000-4000-8000-000000000003'
export const DEMO_HOSPITAL_ID = '98d00002-0000-4000-8000-000000000001'

export interface FakeFacility {
  id: string
  membershipId: string
  organizationId: string
  name: string
  roles: string[]
  permissions: string[]
  isPrimary: boolean
  code?: string
  selfService?: { review: string; organizationType: string }
}

/** A fictional facility membership holding `permissions`. */
export function fakeFacility(permissions: string[], overrides: Partial<FakeFacility> = {}): FakeFacility {
  return {
    id: DEMO_LABORATORY_ID,
    membershipId: 'membership-demo-1',
    organizationId: 'organization-demo-1',
    name: 'Demo Laboratory',
    roles: ['lab_scientist'],
    permissions,
    isPrimary: true,
    ...overrides,
  }
}

/** What the laboratory's server says of a walk-in on a row of the work list: nothing asked for, unless `overrides` says so. */
export const walkInRow = (overrides: Partial<WalkInRow> = {}): WalkInRow => ({
  requestId: 'lr-1', number: 'L-000121', age: null, tube: 'Purple top (EDTA), 1 tube', private: false, takeAgain: false, checkAgain: false, notForAge: false,
  swap: null, flagNotSet: false, waitingCheckSince: null, ended: null, call: null, ...overrides,
})

/** One test of a walk-in's request, its sample still to be taken. */
export const walkInTest = (workItemId = 'work-item-1', overrides: Partial<WalkInRequestTest> = {}): WalkInRequestTest => ({
  workItemId, testName: 'Full blood count', private: false, tube: 'Purple top (EDTA), 1 tube', sample: null, takeAgain: false, checkAgain: false, notForAge: false,
  ended: null, resultId: null, ...overrides,
})

/** The whole request, as its own page reads it. */
export const walkInRequest = (details: Partial<WalkInRequest['details']> = {}, tests: readonly WalkInRequestTest[] = [walkInTest()], request: Partial<WalkInRequest['request']> = {}): WalkInRequest => ({
  request: { id: 'lr-1', number: 'L-000121', takenAt: '2026-10-09T08:00:00.000Z', priority: 'routine', outside: null, clinicalNote: null, ...request },
  detailsVersion: 1, details: { name: 'Ada Example (fictional)', phone: '+2348031234567', secondContact: null, guardian: null, ...details }, tests,
})

/** What useStaff() answers for a signed-in member working at `facility`. */
export function staffContext(facility: FakeFacility | undefined) {
  return {
    state: {
      status: 'ready' as const,
      session: {
        actor: {
          kind: 'staff' as const,
          id: 'staff-demo-1',
          email: 'demo.scientist@example.test',
          displayName: 'Demo Scientist',
          roles: facility?.roles ?? [],
          permissions: facility?.permissions ?? [],
          facilities: facility ? [facility] : [],
          facility,
        },
      },
    },
    lock: null,
    activePatient: null,
    setActivePatient: () => true,
    refresh: async () => {},
    checkSession: () => {},
  }
}

const dateNow = Date.now
/** Moves the clock on a second: a person's page at an outreach takes no tap in its first (HealthChecks.tsx FIRST_TAP_AFTER_MS). */
export function aSecondLater() {
  const before = Date.now
  Date.now = () => before() + 1000
}
/**
 * The page's first second is over. The page notes when it was drawn just after it is in the document: moved on before that,
 * the clock would start the second again, and a test's first tap would be taken for one too early.
 */
export async function firstSecondOver() {
  const turn = () => new Promise(done => { setTimeout(done, 0) })
  await act(async () => { await turn(); await turn() })
  aSecondLater()
}
/** Puts the clock right again, after a test. */
export function clockBack() {
  Date.now = dateNow
}

/** Renders a page as the frame would: inside the .hid-ehr root, under a router. */
export function renderDept(ui: ReactElement, { route = '/ehr' }: { route?: string } = {}) {
  return render(<MemoryRouter initialEntries={[route]}><div className="hid-ehr">{ui}</div></MemoryRouter>)
}

/**
 * The point-of-care API (ehr-blue/departments/commerce/api) for a test file's vi.mock: every call answers "not switched
 * on yet" (404) unless the test puts its own function in `overrides` (cleared by the test).
 *
 *   const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
 *   vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
 *     const { commerceMock } = await import('../harness')
 *     return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
 *   })
 */
export function commerceMock(overrides: Record<string, (...args: never[]) => unknown>) {
  return new Proxy(overrides, {
    get(target, key) {
      if (typeof key !== 'string') return undefined
      return target[key] ?? (async () => ({ ok: false, notAvailable: true }))
    },
  })
}
