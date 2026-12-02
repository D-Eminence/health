import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { isHidApiError } from '@hid/http'
import { adminApi, type ActivityDays, type AdminActor, type CursorPage, type PlatformActivity, type PlatformOverview, type SecurityScan } from './api'
import { CareSection, MigrateAskSection, PeopleSection, PeriodSwitch, ProductAnalyticsSection, RecentSignupsSection, RecentUploadsSection,
  SECURITY_SCAN_STATES, SecurityScanSection, SystemHealthSection, type Optional } from './Activity'
import { canOpen, navigationItemFor } from './navigation'
import { has, useResource, type Resource } from './ui'
import { Blocks, Building2, ChevronRight, CircleCheck, ClipboardCheck, FileCheck2, Megaphone, RefreshCw, ScanFace, ShieldAlert, Stethoscope, TriangleAlert, Users } from 'lucide-react'
import { Alert, Badge, Button, Card, IconChip, ListRow, PageHeader, SectionHeader, StatCard, StatGroup, type Icon, type Tone } from '../kasuwa/ui'
import { LoadingRows } from '../kasuwa/parts'
import { unreviewedWrongPatientReports } from './WrongPatientReports'

const number = (value: number) => new Intl.NumberFormat('en-NG').format(value)

/** `GET /admin/overview` totals, labelled as the backend defines them. */
export const TOTALS: ReadonlyArray<{ key: keyof PlatformOverview; title: string; link?: string }> = [
  { key: 'registeredPatients', title: 'Registered patients' },
  { key: 'facilities', title: 'Facilities', link: '/admin/facilities' },
  { key: 'verifiedFacilities', title: 'Verified facilities', link: '/admin/facilities?status=verified' },
  { key: 'suspendedFacilities', title: 'Suspended facilities', link: '/admin/facilities?status=suspended' },
  { key: 'activeStaffMemberships', title: 'Active staff memberships' },
  { key: 'pendingIdentityReviews', title: 'Pending identity reviews', link: '/admin/reviews' },
]

/**
 * Waiting work is read one page at a time: "N+" when the list has more than
 * that page. Demo requests ask for 100 rows; approvals use the backend's
 * default page of 50, because an Identity build before Stage 4A refuses `limit` there.
 */
const ATTENTION_PAGE = 100
function counted(page: CursorPage<unknown>) {
  return page.nextCursor ? `${number(page.items.length)}+` : number(page.items.length)
}

/** Nothing to read: the administrator may not open that area. */
const nothing = () => Promise.resolve(null)

/** The backend refused this administrator the area: the overview leaves it out instead of showing an error. */
const UNAVAILABLE = { unavailable: true } as const
type Unavailable = typeof UNAVAILABLE
const isUnavailable = (value: unknown): value is Unavailable => value === UNAVAILABLE

/**
 * Refusals the administrator can act on, shown in the plain words of `problems.ts`: a session that ended or needs
 * signing in again, and platform-wide pauses. Every other failure reads as the screen's own plain sentence.
 */
const ACTIONABLE = new Set(['AUTHENTICATION_REQUIRED', 'PLATFORM_SESSION_EXPIRED', 'PLATFORM_SESSION_REVOKED',
  'PLATFORM_SESSION_REQUIRED', 'CSRF_VALIDATION_FAILED', 'PLATFORM_PORTAL_DISABLED', 'PLATFORM_MAINTENANCE'])

/**
 * Owner rule: the overview never shows a reference id, a problem code or the server's own text. A refusal of the
 * area itself (403) leaves it out; a session or platform-wide refusal keeps its plain message; anything else becomes
 * a plain Error, which `useResource` shows as the screen's own sentence.
 */
function plainFailure(error: unknown): never {
  if (isHidApiError(error) && (ACTIONABLE.has(error.code) || error.status === 401 || error.status === 429)) throw error
  throw new Error('overview read failed')
}
function overviewRead<T>(load: Promise<T>): Promise<T | Unavailable> {
  return load.catch((error: unknown) => isHidApiError(error) && error.status === 403 && !ACTIONABLE.has(error.code)
    ? UNAVAILABLE : plainFailure(error))
}
/**
 * The activity figures are new (contract of 11 Nov 2026): an Identity build without them answers 404, and the overview
 * then shows only the totals and waiting work, as before. A refusal of the area itself leaves it out the same way.
 */
const NOT_SERVED = { notServed: true } as const
type NotServed = typeof NOT_SERVED
const isNotServed = (value: unknown): value is NotServed => value === NOT_SERVED
function activityRead<T>(load: Promise<T>): Promise<T | NotServed> {
  return load.catch((error: unknown) => isHidApiError(error) && (error.status === 404 || (error.status === 403 && !ACTIONABLE.has(error.code)))
    ? NOT_SERVED : plainFailure(error))
}
/**
 * Service checks, error reporting and the security scan answer 503 `not_configured` until they are set up (404 before
 * they are deployed).
 */
const NOT_SET_UP = { notSetUp: true } as const
type NotSetUp = typeof NOT_SET_UP
function operationsRead<T>(load: Promise<T>): Promise<T | NotSetUp | NotServed> {
  return load.catch((error: unknown) => {
    if (!isHidApiError(error)) return plainFailure(error)
    if ((error.status === 503 && error.code.toLowerCase() === 'not_configured') || error.status === 404) return NOT_SET_UP
    if (error.status === 403 && !ACTIONABLE.has(error.code)) return NOT_SERVED
    return plainFailure(error)
  })
}
function optional<T>(resource: Resource<T | NotSetUp | NotServed | null>): Optional<T> {
  if (resource.error) return { state: 'failed' }
  if (resource.data === null) return { state: 'loading' }
  if (resource.data === NOT_SET_UP || isNotServed(resource.data)) return { state: 'not-set-up' }
  return { state: 'ready', value: resource.data as T }
}

const plain = (what: string) => `Couldn’t check ${what} just now. Select Try again in a minute.`

/**
 * The security scan under "Waiting for attention", as `waiting` gives each area: a row when it failed, was missed, timed
 * out (danger) or is not watched (warn); its failure when it could not be read (so the section never says "All clear"
 * beside a card that could not check, nor keeps an older row after a reload failed); loading while it is read first.
 * Nothing while it is OK, running, has no result yet, is not set up or is not this administrator's to read. The row
 * links nowhere: the card above it, on this page, is the only place the scan is shown.
 */
function securityScanWaiting(resource: Resource<SecurityScan | NotSetUp | NotServed | null>):
  { row: Waiting | null; failed: string | null; loading: boolean } {
  if (resource.error) return { row: null, failed: `Security scan: ${resource.error}`, loading: false }
  const data = resource.data
  if (data === null) return { row: null, failed: null, loading: resource.loading }
  if (data === NOT_SET_UP || isNotServed(data)) return { row: null, failed: null, loading: false }
  const { state } = data as SecurityScan
  if (state === 'ok' || state === 'running' || state === 'not_known') return { row: null, failed: null, loading: false }
  const shown = SECURITY_SCAN_STATES[state]
  return { row: { key: 'security-scan', title: 'Security scan', icon: ShieldAlert, tone: shown.tone, count: 1, badge: shown.text, detail: shown.detail },
    failed: null, loading: false }
}

/** One row of waiting work. `to` is the page it links to; a row without one links nowhere. */
interface Waiting { key: string; title: string; to?: string; icon: Icon; tone: Tone; count: number; badge: string; detail: string }

/** One kind of waiting work: a row while there is some (or its read failed), else nothing. */
function waiting<T>(resource: Resource<T | null | Unavailable>, row: Omit<Waiting, 'count' | 'badge' | 'detail'>, read: (value: T) => { count: number; badge: string; detail: string }):
  { row: Waiting | null; failed: string | null; loading: boolean; unavailable: string | null } {
  if (resource.error) return { row: null, failed: `${row.title}: ${resource.error}`, loading: false, unavailable: null }
  if (resource.data === null) return { row: null, failed: null, loading: resource.loading, unavailable: null }
  if (isUnavailable(resource.data)) return { row: null, failed: null, loading: false, unavailable: row.title }
  const shown = read(resource.data)
  return { row: shown.count > 0 ? { ...row, ...shown } : null, failed: null, loading: false, unavailable: null }
}

/**
 * The dashboard shows only what the backend reports. Each count comes from
 * the endpoint of the page it links to and is read only for administrators
 * who may open that page. Waiting work lists only what has something waiting.
 */
export function OverviewPage({ actor }: { actor: AdminActor }) {
  const totals = useResource(useCallback((signal?: AbortSignal) => adminApi.overview(signal).catch(plainFailure), []),
    'The platform totals couldn’t be loaded just now. Select Try again in a minute.')
  // A total links to its area only for an administrator who may open it there.
  const opens = (link: string) => { const item = navigationItemFor(link.split('?')[0] ?? link); return item !== undefined && canOpen(item, actor) }
  const mayApprovals = opens('/admin/approvals')
  const mayWrongPatient = opens('/admin/wrong-patient-reports')
  const mayApplications = has(actor, 'platform.identity-review.read')
  const mayDemos = has(actor, 'platform.demo.read')
  const mayIntegrations = has(actor, 'platform.integration.read')
  // Super admin only: the activity figures, service checks and errors.
  const mayActivity = has(actor, 'platform.dashboard.read')
  // The daily security scan: for whoever may read operations, whether or not the activity figures are served.
  const mayOperations = has(actor, 'platform.operations.read')

  const [days, setDays] = useState<ActivityDays>(30)
  const activity = useResource(useCallback((signal?: AbortSignal) => mayActivity ? activityRead(adminApi.activity(days, signal)) : nothing(), [mayActivity, days]),
    'The activity figures couldn’t be loaded just now. Select Try again in a minute.')
  const health = useResource(useCallback((signal?: AbortSignal) => mayActivity ? operationsRead(adminApi.operationsHealth(signal)) : nothing(), [mayActivity]),
    plain('the services'))
  const errors = useResource(useCallback((signal?: AbortSignal) => mayActivity ? operationsRead(adminApi.operationsErrors(signal)) : nothing(), [mayActivity]),
    plain('for errors'))
  const scan = useResource(useCallback((signal?: AbortSignal) => mayOperations ? operationsRead(adminApi.securityScan(signal)) : nothing(), [mayOperations]),
    plain('the security scan'))
  // A new period keeps the last figures on screen (dimmed) until the new ones arrive, so the page does not jump.
  const [shown, setShown] = useState<PlatformActivity | null>(null)
  useEffect(() => { if (activity.data && !isNotServed(activity.data)) setShown(activity.data) }, [activity.data])
  const activityServed = mayActivity && !isNotServed(activity.data)

  const approvals = useResource(useCallback((signal?: AbortSignal) => mayApprovals ? overviewRead(adminApi.approvals('pending', {}, signal)) : nothing(), [mayApprovals]),
    plain('for approvals'))
  // Item 3 (D11): reports to review, where the backend serves them (an Identity without the list reads as none).
  const wrongPatient = useResource(useCallback((signal?: AbortSignal) => mayWrongPatient ? overviewRead(unreviewedWrongPatientReports(signal)) : nothing(), [mayWrongPatient]),
    plain('for wrong-patient reports'))
  const applications = useResource(useCallback((signal?: AbortSignal) => mayApplications ? overviewRead(adminApi.applications(undefined, signal)) : nothing(), [mayApplications]),
    plain('for organization applications'))
  const demos = useResource(useCallback((signal?: AbortSignal) => mayDemos ? overviewRead(adminApi.demos({ status: 'new' }, { limit: ATTENTION_PAGE }, signal)) : nothing(), [mayDemos]),
    plain('for new demo requests'))
  const integrations = useResource(useCallback((signal?: AbortSignal) => mayIntegrations ? overviewRead(adminApi.integrations(signal)) : nothing(), [mayIntegrations]),
    plain('the integrations'))

  const reads = [
    waiting(approvals, { key: 'approvals', title: 'Approvals', to: '/admin/approvals', icon: ClipboardCheck, tone: 'warn' }, value =>
      ({ count: value.items.length, badge: `${counted(value)} waiting`, detail: 'A second Super Admin must decide' })),
    waiting(wrongPatient, { key: 'wrong-patient', title: 'Wrong-patient reports', to: '/admin/wrong-patient-reports', icon: TriangleAlert, tone: 'danger' }, value =>
      ({ count: value.items.length, badge: `${number(value.items.length)} to review`, detail: 'Orders accepted for the wrong person' })),
    waiting(applications, { key: 'applications', title: 'Organization applications', to: '/admin/applications', icon: FileCheck2, tone: 'warn' }, value => {
      const ready = value.items.filter(item => item.status === 'ready_for_review').length
      const verifying = value.items.filter(item => item.status === 'pending_verification').length
      return { count: ready, badge: `${number(ready)} ready`, detail: verifying ? `${number(verifying)} more waiting for the CAC check` : 'Ready for your review' }
    }),
    waiting(demos, { key: 'demos', title: 'Demo requests', to: '/admin/demos?status=new', icon: Megaphone, tone: 'info' }, value =>
      ({ count: value.items.length, badge: `${counted(value)} new`, detail: 'Not contacted yet' })),
    waiting(integrations, { key: 'integrations', title: 'Integrations', to: '/admin/integrations', icon: Blocks, tone: 'danger' }, value => {
      const failed = value.items.filter(item => item.health === 'failed').length
      return { count: failed, badge: `${number(failed)} failing`, detail: 'Their last test failed' }
    }),
  ]
  // Only for whoever may read it: otherwise it is never read, and says nothing here.
  const scanWaiting = mayOperations ? securityScanWaiting(scan) : { row: null, failed: null, loading: false }
  const rows = [...scanWaiting.row ? [scanWaiting.row] : [], ...reads.flatMap(read => read.row ? [read.row] : [])]
  const failures = [...scanWaiting.failed ? [scanWaiting.failed] : [], ...reads.flatMap(read => read.failed ? [read.failed] : [])]
  const unavailable = reads.flatMap(read => read.unavailable ? [read.unavailable] : [])
  const stillLoading = scanWaiting.loading || reads.some(read => read.loading)
  const anyArea = mayApprovals || mayWrongPatient || mayApplications || mayDemos || mayIntegrations || mayOperations
  const reloadAll = () => {
    totals.reload(); if (mayActivity) { activity.reload(); health.reload(); errors.reload() } if (mayOperations) scan.reload()
    approvals.reload(); wrongPatient.reload(); applications.reload(); demos.reload(); integrations.reload()
  }

  let attention: ReactNode
  if (rows.length > 0) attention = <ul className="m-0 list-none divide-y divide-line p-0">{rows.map(row => <li key={row.key}>
    <ListRow to={row.to} leading={<IconChip size="sm" icon={row.icon} tone={row.tone} />} title={row.title} subtitle={row.detail}
      trailing={<span className="flex items-center gap-2"><Badge size="sm" solid tone={row.tone}>{row.badge}</Badge>{row.to && <ChevronRight className="size-4 text-ink-3" aria-hidden />}</span>} />
  </li>)}</ul>
  else if (stillLoading) attention = <LoadingRows rows={2} label="Loading waiting work" />
  else if (failures.length === 0) attention = <p className="m-0 flex items-center gap-2 px-5 py-4 text-sm text-ink-2" role="status">
    <CircleCheck className="size-4 text-success" aria-hidden />{unavailable.length ? 'Nothing is waiting in the areas checked here.' : 'All clear. Nothing is waiting.'}</p>

  const t = totals.data
  return <div className="flex flex-col gap-8">
    <PageHeader title="Overview" description={activityServed ? 'Platform totals, pilot activity and the work waiting for you.' : 'Platform totals and the work waiting for you.'}
      actions={<>{activityServed && <PeriodSwitch value={days} onChange={setDays} />}<Button icon={RefreshCw} onClick={reloadAll} disabled={totals.loading}>Refresh</Button></>} />
    {totals.error && <Alert intent="error" title="Couldn’t load the totals" action={<Button size="sm" onClick={totals.reload}>Try again</Button>}>{totals.error}</Alert>}
    <section aria-labelledby="admin-totals-title" className="flex flex-col gap-3">
      <h2 id="admin-totals-title" className="sr-only">Platform totals</h2>
      <StatGroup>
        <StatCard icon={Users} tone="brand" label="Registered patients" value={t ? number(t.registeredPatients) : '…'} hint="Health IDs issued" />
        <StatCard icon={Building2} tone="info" label="Facilities" value={t ? number(t.facilities) : '…'} to={opens('/admin/facilities') ? '/admin/facilities' : undefined}
          hint={t ? <>{number(t.verifiedFacilities)} verified · {t.suspendedFacilities ? <span className="font-medium text-danger-ink">{number(t.suspendedFacilities)} suspended</span> : 'none suspended'}</> : undefined} />
        <StatCard icon={Stethoscope} tone="success" label="Active staff memberships" value={t ? number(t.activeStaffMemberships) : '…'} hint="Clinicians and staff at facilities" />
        <StatCard icon={ScanFace} tone="warn" label="Identity reviews" value={t ? number(t.pendingIdentityReviews) : '…'} to={opens('/admin/reviews') ? '/admin/reviews' : undefined}
          hint={t?.pendingIdentityReviews ? 'Waiting for a check' : 'Nothing to review'} />
      </StatGroup>
    </section>
    {activityServed && activity.error && <Alert intent="error" title="Couldn’t load the activity figures"
      action={<Button size="sm" onClick={activity.reload}>Try again</Button>}>{activity.error}</Alert>}
    {activityServed && !activity.error && shown && <div className={activity.loading ? 'flex flex-col gap-8 opacity-60 transition-opacity' : 'flex flex-col gap-8'}
      aria-busy={activity.loading || undefined}>
      <PeopleSection activity={shown} />
      <CareSection activity={shown} />
      <MigrateAskSection activity={shown} />
      <SystemHealthSection health={optional(health)} errors={optional(errors)} />
      <ProductAnalyticsSection />
      <RecentSignupsSection activity={shown} />
      <RecentUploadsSection activity={shown} />
    </div>}
    {activityServed && !activity.error && !shown && activity.loading && <LoadingRows rows={3} label="Loading activity" />}
    {/* A refusal of the area itself (403) leaves the card out, as it does the activity figures: never "Not set up yet". */}
    {mayOperations && !isNotServed(scan.data) && <SecurityScanSection scan={optional(scan)} />}
    {anyArea && <section aria-labelledby="admin-attention-title" className="flex flex-col gap-3">
      <SectionHeader id="admin-attention-title" title="Waiting for attention" count={rows.length || null} />
      {failures.map(message => <Alert key={message} intent="error" size="sm" action={<Button size="sm" onClick={reloadAll}>Try again</Button>}>{message}</Alert>)}
      {attention && <Card>{attention}</Card>}
      {unavailable.map(title => <p key={title} className="m-0 px-1 text-sm text-ink-3">{title} aren’t available here right now.</p>)}
    </section>}
  </div>
}
