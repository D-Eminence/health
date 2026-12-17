import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type * as AdminApi from '../api'
import type { AdminActor } from '../api'
import { AuditPage } from '../Audit'
import { FacilitiesPage, FacilityDetailPage } from '../Facilities'
import { ApplicationsPage } from '../Organizations'
import { OrderRoutesPage } from '../OrderRoutes'
import { ReviewsPage } from '../Pages'
import { PrincipalsPage } from '../Principals'
import { StepUpProvider } from '../StepUp'
import { WrongPatientReportsPage } from '../WrongPatientReports'
import { ToastProvider } from '../../kasuwa/toast'

/**
 * QA item 16 (hid-system #433): every support list that marks the demo tenant's rows with `demo` also marks the sealed QA
 * tenant's with `qa`, and the admin site shows "Test" beside a row with `qa: true`. A row with `qa: false`, or with no
 * `qa` (an Identity before #433), shows nothing new. Every name and id here is fictional.
 */
const mocks = vi.hoisted(() => ({
  facilities: vi.fn(), facility: vi.fn(), audit: vi.fn(), assistedRegistration: vi.fn(), principals: vi.fn(), reviews: vi.fn(),
  applications: vi.fn(), findOrderRoutes: vi.fn(), wrongPatientReports: vi.fn(), command: vi.fn(), stepUp: vi.fn(),
}))
vi.mock('../api', async importOriginal => ({ ...await importOriginal<typeof AdminApi>(), adminApi: mocks }))
vi.mock('../env', () => ({ environment: () => ({ name: 'local', turnstileSiteKey: null, apiBaseUrl: 'https://gateway.example.test' }) }))

const QA_ID = '0f8c6d2e-4b1a-4c3d-9e5f-1a2b3c4d5e61'
const REAL_ID = '0f8c6d2e-4b1a-4c3d-9e5f-1a2b3c4d5e62'
const OLD_ID = '0f8c6d2e-4b1a-4c3d-9e5f-1a2b3c4d5e63'
const actor = (permissions: string[] = []): AdminActor => ({ accountId: 'admin-1', subject: 'staff:1', displayName: 'Ada',
  email: 'ada@example.test', platformRoles: [], platformPermissions: permissions })

function open(path: string, element: ReactElement, route = new URL(path, 'http://admin.test').pathname) {
  render(<ToastProvider><MemoryRouter initialEntries={[path]}><StepUpProvider><Routes>
    <Route path={route} element={element} />
  </Routes></StepUpProvider></MemoryRouter></ToastProvider>)
}

/** The row (or card) that holds `text`. */
const rowOf = (text: string) => screen.getByText(text).closest('tr, article, li') as HTMLElement
/** QA's row says "Test"; the real row (qa false) and the row from an Identity before #433 (no qa) say nothing new. */
function onlyQaSaysTest(qa: string, real: string, old: string) {
  expect(within(rowOf(qa)).getByText('Test')).toBeDefined()
  expect(within(rowOf(real)).queryByText('Test')).toBeNull()
  expect(within(rowOf(old)).queryByText('Test')).toBeNull()
  expect(screen.getAllByText('Test')).toHaveLength(1)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.audit.mockResolvedValue({ items: [], nextBeforeSequenceId: null })
  mocks.assistedRegistration.mockResolvedValue({ facilityId: QA_ID, designated: false, status: null, addressLine: null,
    town: null, lga: null, state: null, hours: null, reason: null, version: 0, updatedAt: null })
})

const facility = (id: string, name: string, qa?: boolean) => ({ id, organizationId: 'org-1', organizationName: 'Fictional Health',
  name, code: name.slice(0, 3).toUpperCase(), status: 'active', statusReason: null, statusChangedAt: null,
  createdAt: '2026-09-01T09:00:00.000Z', membershipCount: 2, version: 1, demo: false, ...(qa === undefined ? {} : { qa }) })

describe('facilities', () => {
  it('marks the QA facility in the list', async () => {
    mocks.facilities.mockResolvedValue({ items: [facility(QA_ID, 'QA Hospital', true), facility(REAL_ID, 'Ikeja Clinic', false),
      facility(OLD_ID, 'Yaba Clinic')], page: 1, pageSize: 25, total: 3 })
    open('/admin/facilities', <FacilitiesPage actor={actor()} />)
    await screen.findByText('QA Hospital')
    onlyQaSaysTest('QA Hospital', 'Ikeja Clinic', 'Yaba Clinic')
  })

  it.each([[true, 1], [false, 0], [undefined, 0]] as const)('marks one facility\'s page when qa is %s', async (qa, shown) => {
    mocks.facility.mockResolvedValue(facility(QA_ID, 'Lekki Clinic', qa))
    open(`/admin/facilities/${QA_ID}`, <FacilityDetailPage actor={actor()} />, '/admin/facilities/:facilityId')
    await screen.findByText('Fictional Health')
    expect(screen.queryAllByText('Test')).toHaveLength(shown)
  })
})

describe('users and roles', () => {
  const principal = (id: string, displayName: string, qa?: boolean) => ({ id, subject: `staff:${id}`, email: `${id}@example.test`,
    displayName, status: 'active', createdAt: '2026-09-01T09:00:00.000Z', platformRoles: [], activeSessionCount: 0, version: 1,
    memberships: [], demo: false, ...(qa === undefined ? {} : { qa }) })

  it('marks the QA login in the search results', async () => {
    mocks.principals.mockResolvedValue({ items: [principal('qa-1', 'Quinn Tester', true), principal('real-1', 'Ada Operator', false),
      principal('old-1', 'Bayo Older')], page: 1, pageSize: 25, total: 3 })
    open('/admin/principals', <PrincipalsPage actor={actor(['platform.principal.read'])} />)
    fireEvent.change(screen.getByLabelText('Name or email'), { target: { value: 'example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Quinn Tester')
    onlyQaSaysTest('Quinn Tester', 'Ada Operator', 'Bayo Older')
  })
})

describe('identity reviews', () => {
  const review = (id: string, facilityName: string, qa?: boolean) => ({ id, facilityId: QA_ID, facilityName, maskedNin: `•••• ${id}`,
    provider: 'qoreid', status: 'pending', candidateCount: 1, createdAt: '2026-09-01T09:00:00.000Z',
    updatedAt: '2026-09-01T09:00:00.000Z', version: 1, demo: false, ...(qa === undefined ? {} : { qa }) })

  it('marks a case at a QA facility', async () => {
    mocks.reviews.mockResolvedValue({ items: [review('1111', 'QA Hospital', true), review('2222', 'Ikeja Clinic', false),
      review('3333', 'Yaba Clinic')], page: 1, pageSize: 25, total: 3 })
    open('/admin/reviews', <ReviewsPage />)
    await screen.findByText('QA Hospital')
    onlyQaSaysTest('QA Hospital', 'Ikeja Clinic', 'Yaba Clinic')
  })
})

describe('platform audit', () => {
  const event = (id: string, reason: string, qa?: boolean) => ({ sequenceId: id, eventId: `event-${id}`,
    occurredAt: '2026-10-08T12:00:00.000Z', correlationId: `corr-${id}`, actorType: 'staff', actorSubject: `staff:${id}`,
    facilityId: QA_ID, action: 'admin.facility.status.request', outcome: 'success', resourceType: null, resourceId: null,
    purposeOfUse: null, reason, sourceSystem: 'hid', demo: false, ...(qa === undefined ? {} : { qa }) })

  it('marks an event at a QA facility or by a QA login', async () => {
    mocks.audit.mockResolvedValue({ items: [event('3', 'Testing the QA desk', true), event('2', 'Licence lapsed', false),
      event('1', 'Owner asked')], nextBeforeSequenceId: null })
    open('/admin/audit', <AuditPage />)
    await screen.findByText('Testing the QA desk')
    onlyQaSaysTest('Testing the QA desk', 'Licence lapsed', 'Owner asked')
  })
})

describe('orders between facilities', () => {
  const route = (reference: string, qa?: boolean) => ({ routeId: `route-${reference}`, reference, kind: 'lab_request',
    version: 1, effectiveState: 'completed', orderingFacilityId: QA_ID, orderingFacilityName: 'Ordering Clinic',
    receivingFacilityId: REAL_ID, receivingFacilityName: 'Receiving Laboratory', createdAt: '2026-10-01T09:00:00.000Z',
    acceptedAt: null, endedAt: null, endedKind: null, demo: false, ...(qa === undefined ? {} : { qa }) })

  it('marks an order between QA facilities', async () => {
    mocks.findOrderRoutes.mockResolvedValue({ items: [route('AAAA1111', true), route('BBBB2222', false), route('CCCC3333')] })
    open('/admin/order-routes', <OrderRoutesPage actor={actor(['platform.principal.read'])} />)
    fireEvent.change(screen.getByLabelText('Order reference (8 characters) or patient Health ID'), { target: { value: 'AAAA1111' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    await screen.findByText('AAAA1111')
    onlyQaSaysTest('AAAA1111', 'BBBB2222', 'CCCC3333')
  })
})

describe('wrong-patient reports', () => {
  const report = (reference: string, qa?: boolean) => ({ reportId: `report-${reference}`, version: 1, routeId: `route-${reference}`,
    reference, kind: 'lab_request', receivingFacility: { id: REAL_ID, name: 'Receiving Laboratory' },
    orderingFacility: { id: QA_ID, name: 'Ordering Clinic' }, reportedAt: '2026-10-01T09:00:00.000Z',
    reportedBy: { accountId: 'acc-1', name: 'Kemi Scientist' }, acceptedBy: { accountId: 'acc-2', name: 'Tayo Clerk' },
    sameMember: false, acceptedWith: 'health_id', acceptedAt: '2026-10-01T08:00:00.000Z', reason: 'wrong_order_chosen',
    note: `Note ${reference}`, noteRemoved: false, stateBefore: 'accepted', resultsVoided: 0, resultReportsMarked: 0,
    dispensingReversed: false, specimensCollected: 0, recordedBy: [], reporterRecordedWork: false, flags: [],
    facilityReportsLast30Days: 1, memberReportsLast30Days: 1, review: null, demo: false, ...(qa === undefined ? {} : { qa }) })

  it('marks a report about an order between QA facilities', async () => {
    mocks.wrongPatientReports.mockResolvedValue({ items: [report('AAAA1111', true), report('BBBB2222', false), report('CCCC3333')] })
    open('/admin/wrong-patient-reports', <WrongPatientReportsPage actor={actor(['platform.facility.read'])} />)
    await screen.findByText('AAAA1111')
    onlyQaSaysTest('AAAA1111', 'BBBB2222', 'CCCC3333')
  })
})

describe('organization applications', () => {
  const application = (applicationId: string, organizationName: string, qa?: boolean) => ({ applicationId, productCode: 'ehr',
    organizationName, organizationType: 'clinic', cacHint: null, administratorName: 'Bola Admin',
    administratorEmail: `${applicationId}@example.test`, status: 'approved', verificationResult: 'verified',
    verifiedOrganizationName: null, verifiedEntityType: null, verifiedRegistrationDate: null, verifiedAddress: null,
    verifiedRegistryStatus: null, profileCompanyName: null, profileEntityType: null, profileRegistrationDate: null,
    profileAddress: null, profileRegistryStatus: null, profileState: null, fieldSources: null, createdAt: '2026-09-01T09:00:00.000Z',
    verifiedAt: null, reviewedAt: null, version: 1, demo: false, ...(qa === undefined ? {} : { qa }) })

  it('marks a QA facility\'s application', async () => {
    mocks.applications.mockResolvedValue({ items: [application('app-1', 'QA Hospital Ltd', true),
      application('app-2', 'Ikeja Care Ltd', false), application('app-3', 'Yaba Care Ltd')] })
    open('/admin/organizations', <ApplicationsPage actor={actor(['platform.identity-review.read'])} />)
    await screen.findByText('QA Hospital Ltd')
    onlyQaSaysTest('QA Hospital Ltd', 'Ikeja Care Ltd', 'Yaba Care Ltd')
  })

  it('reads the QA application\'s heading with a space before "Test", and the others as before', async () => {
    mocks.applications.mockResolvedValue({ items: [application('app-1', 'QA Hospital Ltd', true),
      application('app-2', 'Ikeja Care Ltd', false), application('app-3', 'Yaba Care Ltd')] })
    open('/admin/organizations', <ApplicationsPage actor={actor(['platform.identity-review.read'])} />)
    await screen.findByText('QA Hospital Ltd')
    expect(screen.getByRole('heading', { level: 2, name: 'QA Hospital Ltd Test' })).toBeDefined()
    expect(screen.getByRole('heading', { level: 2, name: 'Ikeja Care Ltd' }).textContent).toBe('Ikeja Care Ltd')
    expect(screen.getByRole('heading', { level: 2, name: 'Yaba Care Ltd' }).textContent).toBe('Yaba Care Ltd')
  })

  it('marks the QA facility among the existing facilities to link an application to', async () => {
    mocks.applications.mockResolvedValue({ items: [{ ...application('app-1', 'Lekki Care Ltd', false), status: 'ready_for_review' }] })
    mocks.facilities.mockResolvedValue({ items: [facility(QA_ID, 'QA Hospital', true), facility(REAL_ID, 'Ikeja Clinic', false),
      facility(OLD_ID, 'Yaba Clinic')], page: 1, pageSize: 25, total: 3 })
    open('/admin/organizations', <ApplicationsPage actor={actor(['platform.identity-review.read', 'platform.facility.manage', 'platform.principal.manage', 'platform.role.manage'])} />)
    fireEvent.change(await screen.findByLabelText('Existing facility (optional)'), { target: { value: 'Clinic' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find facility' }))
    await screen.findByText('QA Hospital')
    onlyQaSaysTest('QA Hospital', 'Ikeja Clinic', 'Yaba Clinic')
  })
})
