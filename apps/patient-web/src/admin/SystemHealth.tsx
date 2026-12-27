import { formatDate, formatDateTime } from '@hid/ui/display'
import { useCallback, type MouseEvent, type ReactNode } from 'react'
import { isHidApiError } from '@hid/http'
import { Clock3, ShieldCheck } from 'lucide-react'
import {
  adminApi, UNREADABLE,
  type AlarmGroup, type BackupState, type HealthSection, type JobState, type OperationsHealth, type ReleaseState, type ReleaseStatus,
  type SecurityFinding, type SecurityFindingsReport, type SecurityScan, type SecurityScanStatus,
} from './api'
import { Page, Refresh, Table, label, useResource, type Resource } from './ui'
import { ACTIONABLE_REFUSALS } from './problems'
import { Alert, Badge, Button, Card, EmptyState, TONE_DOT, buttonClass, cx, type Tone } from '../kasuwa/ui'
import { LoadingRows } from '../kasuwa/parts'

/*
 * The admin "System health" page (monitoring plan, owner-approved 3 Dec 2026): one snapshot of the platform, read by
 * the backend from AWS and Health ID's own database (GET /admin/operations/health), never from GitHub or a third party.
 * Super admin only (platform.dashboard.read), as the overview's activity figures. Every card says plainly when its
 * source cannot be read, and never shows a missing figure as zero.
 */

export const SYSTEM_HEALTH_PATH = '/admin/system-health'
export const SYSTEM_HEALTH_PERMISSION = 'platform.dashboard.read'

const number = (value: number) => new Intl.NumberFormat('en-NG').format(value)
const percent = (value: number) => `${new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(value)}%`
const usd = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value)
const NOT_KNOWN = 'Not known'

/** Why a section cannot be shown, in plain words. The backend's reason codes are never shown. */
export function unavailableText(reason: string): string {
  switch (reason) {
    case 'NOT_CONFIGURED': return 'Not set up yet.'
    case 'ACCESS_DENIED':
    case 'AWS_ACCESS_DENIED':
    case 'NOT_PERMITTED': return 'Health ID is not allowed to read this yet.'
    case UNREADABLE: return 'The answer for this could not be read.'
    default: return 'This could not be checked just now. Select Refresh in a minute.'
  }
}

/** Service names in the words people use for them; an unknown service keeps a readable form of its name. */
const SERVICE_NAMES: Record<string, string> = {
  'identity-api': 'Sign-in and Health ID lookups', 'ehr-api': 'EHR, Laboratory and Pharmacy', gateway: 'Website connection',
  'notification-api': 'Messages (email and SMS)', 'notification-worker': 'Message sending', 'notifications-api': 'Messages (email and SMS)',
  'document-api': 'Document storage', 'documents-api': 'Document storage', 'ocr-api': 'Document scanning and Migrate',
  'ocr-worker': 'Document reading', 'migrate-api': 'Document scanning and Migrate', 'lab-api': 'Laboratory',
  'pharmacy-api': 'Pharmacy', 'outreach-api': 'Outreach', 'support-api': 'Support chat', 'event-dispatcher': 'Event delivery',
  'workload-token-agent': 'Sign-in token helper', 'database-migration': 'Database update',
}
export const serviceName = (name: string) => SERVICE_NAMES[name] ?? label(name.replace(/-(api|worker)$/, ''))

export const ALARM_GROUPS: Readonly<Record<AlarmGroup, string>> = {
  services: 'Services', database: 'Database', messages: 'Messages', events: 'Event delivery', jobs: 'Scheduled jobs',
  ocr: 'Document reading', documents: 'Document storage and scanning', edge: 'Website connection', other: 'Other',
}
/** An alarm's name without the environment prefix, in words: `hid-staging-ehr-api-server-errors` is "Ehr api server errors". */
export const alarmName = (name: string) => label(name.replace(/^hid-(?:staging|production)-/, ''))

const JOB_NAMES: Record<string, string> = {
  'consultation-draft-sweep': 'Clearing old consultation drafts', 'appointment-reminder-sweep': 'Appointment reminders',
  'outreach-retention-sweep': 'Outreach data retention', 'patient-lifecycle-sweep': 'Patient account lifecycle',
  'verification-quota-prune': 'Identity check quota clean-up', 'ocr-source-deletion': 'Deleting scanned originals',
}
const jobName = (name: string) => JOB_NAMES[name] ?? label(name)
const JOB_STATES: Readonly<Record<JobState, { text: string; tone: Tone }>> = {
  ok: { text: 'On time', tone: 'success' }, late: { text: 'Late', tone: 'warn' }, failing: { text: 'Failing', tone: 'danger' },
  off: { text: 'Switched off', tone: 'neutral' },
}

/** Message failure and abnormality codes in plain words; an unknown code keeps a readable form of itself. */
const FAILURE_CODES: Record<string, string> = {
  PATIENT_RECIPIENT_LOOKUP_FAILED: 'Patient’s contact details could not be found',
  NOTIFICATION_WORKLOAD_TOKEN_UNAVAILABLE: 'The message service could not be reached',
  OTP_SEND_FAILED: 'Sign-in codes not sent', WELCOME_EMAIL_SEND_FAILED: 'Welcome emails not sent',
  PASSWORD_UPDATED_EMAIL_SEND_FAILED: 'Password-change emails not sent', NIN_CHECK_FAILED: 'NIN checks that failed',
  SHARING_EMAIL_SEND_FAILED: 'Record-sharing emails not sent', RECORD_ACCESS_NOTICE_FAILED: 'Record access notices not sent',
  CONTACT_CHANGE_EMAIL_SEND_FAILED: 'Contact-change emails not sent',
  ORGANIZATION_COMPLETION_CODE_SEND_FAILED: 'Organization sign-up codes not sent',
  UNSPECIFIED: 'Failures without a known code', INVALID_ABNORMALITY_CODE: 'Failures without a known code',
}
const failureCode = (code: string) => FAILURE_CODES[code] ?? label(code.toLowerCase())
/** The abnormality codes the card lists, most frequent first; the total counts every one. */
const TOP_ABNORMALITIES = 8

export const SECURITY_SCAN_STATES: Readonly<Record<SecurityScanStatus, { text: string; tone: Tone; detail: (scan: SecurityScan) => string }>> = {
  clean: { text: 'Clean', tone: 'success', detail: () => 'The last daily scan of the running services found no high or critical weakness.' },
  findings: { text: 'Needs attention', tone: 'danger', detail: scan =>
    `The last daily scan found ${scan.findingsCritical === null ? 'some' : number(scan.findingsCritical)} critical and ${scan.findingsHigh === null ? 'some' : number(scan.findingsHigh)} high weaknesses.` },
  incomplete: { text: 'Incomplete', tone: 'warn', detail: () => 'The last daily scan could not check every running service.' },
  missed: { text: 'Missed', tone: 'danger', detail: () => 'The daily scan has not reported for more than 36 hours.' },
}

const RELEASE_STATES: Readonly<Record<ReleaseStatus, { text: string; tone: Tone }>> = {
  deployed: { text: 'Live', tone: 'success' }, in_progress: { text: 'Deploying now', tone: 'info' },
  failed: { text: 'Failed', tone: 'danger' }, rolled_back: { text: 'Rolled back', tone: 'warn' },
}
const BACKUP_STATES: Readonly<Record<BackupState, { text: string; tone: Tone }>> = {
  COMPLETED: { text: 'Completed', tone: 'success' }, RUNNING: { text: 'Running', tone: 'info' },
  FAILED: { text: 'Failed', tone: 'danger' }, NONE: { text: 'No backup yet', tone: 'warn' },
}

const DAY_MS = 24 * 60 * 60 * 1000
/** Whether the security approvals expire within the next 7 days (or already have). */
export function approvalsExpireSoon(scan: SecurityScan, now = Date.now()): boolean {
  return scan.approvalsExpireAt !== null && Date.parse(scan.approvalsExpireAt) - now < 7 * DAY_MS
}

/** What on the snapshot needs someone, for the overview's "Waiting for attention". */
export function healthAttention(health: OperationsHealth): Array<{ key: string; title: string; tone: Tone; badge: string; detail: string }> {
  const rows: Array<{ key: string; title: string; tone: Tone; badge: string; detail: string }> = []
  if (health.alarms.state === 'ok' && health.alarms.data.firingCount > 0) {
    const firing = health.alarms.data.firingCount
    const groups = [...new Set(health.alarms.data.firing.map(alarm => ALARM_GROUPS[alarm.group]))]
    rows.push({ key: 'alarms', title: 'Alarms', tone: 'danger', badge: `${number(firing)} firing`,
      detail: groups.length ? groups.join(', ') : 'An AWS alarm is firing' })
  }
  if (health.securityScan.state === 'ok') {
    const scan = health.securityScan.data
    if (scan.status !== 'clean') {
      const shown = SECURITY_SCAN_STATES[scan.status]
      rows.push({ key: 'security-scan', title: 'Security scan', tone: shown.tone, badge: shown.text, detail: shown.detail(scan) })
    }
    // Whatever the scan found: an expiry matters most when the scan is not clean.
    if (approvalsExpireSoon(scan)) {
      rows.push({ key: 'security-approvals', title: 'Security approvals', tone: 'warn', badge: 'Expiring',
        detail: `The security approvals expire on ${formatDate(scan.approvalsExpireAt, NOT_KNOWN)}.` })
    }
  }
  if (health.backups.state === 'ok' && health.backups.data.lastState === 'FAILED') {
    rows.push({ key: 'backups', title: 'Database backup', tone: 'danger', badge: 'Failed', detail: 'The last database backup failed' })
  }
  return rows
}

const Dot = ({ tone }: { tone: Tone }) => <span aria-hidden="true" className={cx('size-2 shrink-0 rounded-full', TONE_DOT[tone])} />

/** One card: its heading, a badge, and its body, or the plain reason its source cannot be read. */
function HealthCard<T>({ id, title, section, badge, children }: {
  id: string; title: string; section: HealthSection<T>; badge?: (data: T) => { text: string; tone: Tone } | null; children: (data: T) => ReactNode
}) {
  const shown = section.state === 'ok' ? badge?.(section.data) ?? null : null
  return <Card aria-labelledby={id} className="flex flex-col gap-3 p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={id} className="m-0 text-sm font-semibold text-ink">{title}</h3>
      {section.state === 'unavailable' ? <Badge size="sm" tone="neutral">Not available</Badge>
        : shown && <Badge size="sm" solid tone={shown.tone}>{shown.text}</Badge>}
    </div>
    {section.state === 'unavailable'
      ? <p className="m-0 flex items-start gap-2 text-sm text-ink-2"><Clock3 className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />{unavailableText(section.reason)}</p>
      : children(section.data)}
  </Card>
}

function Figures({ items }: { items: Array<[string, string]> }) {
  return <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2">
    {items.map(([term, value]) => <div key={term} className="flex flex-col-reverse rounded-lg p-3 ring-1 ring-line">
      <dt className="mt-1 text-xs text-ink-2">{term}</dt>
      <dd className="m-0 text-xl font-semibold text-ink tabular">{value}</dd>
    </div>)}
  </dl>
}

function Rows({ rows, empty }: { rows: Array<{ key: string; name: ReactNode; value: ReactNode; tone?: Tone }>; empty: string }) {
  if (rows.length === 0) return <p className="m-0 text-sm text-ink-3">{empty}</p>
  return <ul className="m-0 list-none divide-y divide-line p-0">{rows.map(row => <li key={row.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
    <span className="flex min-w-0 items-center gap-2 text-ink">{row.tone && <Dot tone={row.tone} />}<span className="break-words">{row.name}</span></span>
    <span className="text-ink-2 tabular">{row.value}</span>
  </li>)}</ul>
}

const measured = (value: number | null, format: (value: number) => string = number) => value === null ? NOT_KNOWN : format(value)

function releaseRow(key: string, name: string, state: ReleaseState | null) {
  if (!state) return { key, name, value: 'Not known' }
  const shown = RELEASE_STATES[state.status]
  return { key, name, tone: shown.tone, value: <>{shown.text}{state.at ? ` · ${formatDateTime(state.at)}` : ''}<span className="block text-xs text-ink-3">Release {state.releaseId}</span></> }
}

/** Every card of the snapshot, in the order an operator reads them: what is wrong now, then each area. */
export function HealthCards({ health }: { health: OperationsHealth }) {
  return <div className="grid gap-3 lg:grid-cols-2">
    <HealthCard id="health-alarms" title="Alarms now" section={health.alarms}
      badge={data => data.firingCount > 0 ? { text: `${number(data.firingCount)} firing`, tone: 'danger' } : { text: 'None firing', tone: 'success' }}>
      {data => <>
        <p className="m-0 text-sm text-ink-2">{data.firingCount > 0 ? `${number(data.firingCount)} of ${number(data.firingCount + data.okCount)} alarms are firing.` : `All ${number(data.okCount)} alarms are quiet.`}</p>
        {data.firing.length > 0 && <Rows empty="" rows={data.firing.map(alarm => ({ key: alarm.name, tone: 'danger' as Tone,
          name: <>{alarmName(alarm.name)}<span className="block text-xs text-ink-3">{ALARM_GROUPS[alarm.group]}</span></>,
          value: alarm.since ? `Since ${formatDateTime(alarm.since)}` : NOT_KNOWN }))} />}
      </>}
    </HealthCard>
    <HealthCard id="health-services" title="Services" section={health.services}
      badge={data => {
        const short = data.items.filter(item => item.running < item.desired).length
        return short > 0 ? { text: `${number(short)} short of tasks`, tone: 'danger' } : { text: 'All running', tone: 'success' }
      }}>
      {data => <Rows empty="No services reported yet." rows={data.items.map(item => ({ key: item.name, name: serviceName(item.name),
        tone: (item.desired > 0 && item.running === 0 ? 'danger' : item.running < item.desired ? 'warn' : 'success') as Tone,
        value: `${number(item.running)} of ${number(item.desired)} running` }))} />}
    </HealthCard>
    <HealthCard id="health-errors" title="Server errors" section={health.errors}
      badge={data => data.byService.some(item => item.serverErrors > 0) ? { text: 'Some errors', tone: 'warn' } : { text: 'None', tone: 'success' }}>
      {data => <>
        <p className="m-0 text-sm text-ink-2">In the last {number(data.windowHours)} hours. {data.gatewayErrorRatePct === null ? '' : `${percent(data.gatewayErrorRatePct)} of requests failed at the website connection.`}</p>
        <Rows empty="No services reported yet." rows={data.byService.map(item => ({ key: item.service, name: serviceName(item.service),
          tone: (item.serverErrors > 0 ? 'warn' : 'success') as Tone, value: `${number(item.serverErrors)} server ${item.serverErrors === 1 ? 'error' : 'errors'}` }))} />
      </>}
    </HealthCard>
    <HealthCard id="health-messages" title="Messages" section={health.messages}
      badge={data => data.failed24h > 0 ? { text: `${number(data.failed24h)} failed`, tone: 'warn' } : { text: 'None failed', tone: 'success' }}>
      {data => <>
        <p className="m-0 text-sm text-ink-2">Emails, texts and alerts that failed in the last 24 hours.</p>
        {data.byCode.length > 0 && <Rows empty="" rows={data.byCode.map(item => ({ key: item.code, name: failureCode(item.code), value: number(item.count) }))} />}
      </>}
    </HealthCard>
    <HealthCard id="health-abnormalities" title="Handled failures" section={health.abnormalities}
      badge={data => data.total > 0 ? { text: `${number(data.total)} logged`, tone: 'warn' } : { text: 'None', tone: 'success' }}>
      {data => <>
        <p className="m-0 text-sm text-ink-2">Failures the services caught and logged in the last {number(data.windowHours)} hours, such as a message that could not be sent after a request finished. The same failure is logged at most once a minute by each running copy of a service.</p>
        {data.byCode.length > 0 && <Rows empty="" rows={[...data.byCode].sort((a, b) => b.count - a.count).slice(0, TOP_ABNORMALITIES)
          .map(item => ({ key: item.code, name: failureCode(item.code), value: number(item.count) }))} />}
      </>}
    </HealthCard>
    <HealthCard id="health-events" title="Event delivery" section={health.events}
      badge={data => data.failedTerminal > 0 ? { text: `${number(data.failedTerminal)} failed`, tone: 'danger' } : { text: 'Delivering', tone: 'success' }}>
      {data => <Figures items={[['Waiting to send', number(data.pending)], ['Being retried', number(data.retrying)], ['Failed for good', number(data.failedTerminal)]]} />}
    </HealthCard>
    <HealthCard id="health-jobs" title="Scheduled jobs" section={health.jobs}
      badge={data => data.items.some(item => item.state === 'failing') ? { text: 'Failing', tone: 'danger' }
        : data.items.some(item => item.state === 'late') ? { text: 'Late', tone: 'warn' }
          : data.items.length > 0 && data.items.every(item => item.state === 'off') ? { text: 'Switched off', tone: 'neutral' } : { text: 'On time', tone: 'success' }}>
      {data => <Rows empty="No scheduled jobs reported yet." rows={data.items.map(item => ({ key: item.name, name: jobName(item.name), tone: JOB_STATES[item.state].tone,
        value: <>{JOB_STATES[item.state].text}<span className="block text-xs text-ink-3">Last finished {formatDateTime(item.lastCompletedAt, 'never')}</span></> }))} />}
    </HealthCard>
    <HealthCard id="health-database" title="Database" section={health.database}>
      {data => <Figures items={[['Processor in use', measured(data.cpuPct, percent)], ['Free storage', measured(data.freeStorageGiB, value => `${number(Math.round(value))} GiB`)],
        ['Connections', measured(data.connections)]]} />}
    </HealthCard>
    <HealthCard id="health-backups" title="Backups" section={health.backups} badge={data => BACKUP_STATES[data.lastState]}>
      {data => <p className="m-0 text-sm text-ink-2">{data.lastState === 'NONE' ? 'No database backup has run yet.' : `Last backup ${formatDateTime(data.lastJobAt, 'at a time not known')}.`}</p>}
    </HealthCard>
    <HealthCard id="health-documents" title="Document scanning" section={health.documentScanning}
      badge={data => data.threatsFound > 0 ? { text: 'Threat found', tone: 'danger' } : data.needsPerson > 0 ? { text: 'Needs a person', tone: 'warn' } : { text: 'Working', tone: 'success' }}>
      {data => <Figures items={[['Waiting for a scan', data.pending === null ? 'Not known yet' : number(data.pending)], ['Threats found', number(data.threatsFound)], ['Need a person to check', number(data.needsPerson)]]} />}
    </HealthCard>
    <HealthCard id="health-release" title="Release" section={health.release}>
      {data => <Rows empty="" rows={[releaseRow('backend', 'Services (backend)', data.backend), releaseRow('website', 'Websites', data.website)]} />}
    </HealthCard>
    <HealthCard id="health-security-scan" title="Security scan" section={health.securityScan} badge={data => SECURITY_SCAN_STATES[data.status]}>
      {data => <>
        <p className="m-0 text-sm text-ink-2">{SECURITY_SCAN_STATES[data.status].detail(data)}</p>
        <Figures items={[['Last run', formatDateTime(data.generatedAt, 'Not yet')], ['Services scanned', measured(data.scannedCount)],
          ['Not scanned', measured(data.notScannedCount)], ['Weakness list from', formatDate(data.grypeDbBuilt, NOT_KNOWN)]]} />
        {data.approvalsExpireAt && <p className={cx('m-0 text-sm', approvalsExpireSoon(data) ? 'font-medium text-warn-ink' : 'text-ink-2')}>
          Security approvals expire on {formatDate(data.approvalsExpireAt, NOT_KNOWN)}.</p>}
        {data.status === 'findings' && <p className="m-0"><a href={`#${FINDINGS_ID}`} onClick={showFindings} className={buttonClass({ variant: 'link', size: 'sm' })}>See the findings</a></p>}
      </>}
    </HealthCard>
    <HealthCard id="health-cost" title="AWS spending" section={health.cost}
      badge={data => data.forecastUsd !== null && data.budgetUsd !== null && data.forecastUsd > data.budgetUsd ? { text: 'Over budget', tone: 'danger' } : null}>
      {data => <Figures items={[['Spent this month', measured(data.monthToDateUsd, usd)], ['Expected this month', measured(data.forecastUsd, usd)], ['Monthly budget', measured(data.budgetUsd, usd)]]} />}
    </HealthCard>
  </div>
}

/** The findings list's heading id: the security scan card links to it. */
const FINDINGS_ID = 'health-security-findings'
/** Moves the page and keyboard focus to the findings list, leaving the address as it is. */
function showFindings(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault()
  const heading = document.getElementById(FINDINGS_ID)
  heading?.scrollIntoView?.({ block: 'start' })
  heading?.focus()
}

/** Why a finding is listed, in plain words; a code the page does not know reads in general words. */
const FINDING_REASONS: Record<string, string> = {
  CRITICAL_NOT_ADMITTED: 'Critical weaknesses are never accepted.', NOT_ASSESSED: 'Not yet reviewed.',
  ASSESSMENT_EXPIRED: 'The review has expired.', ASSESSMENT_REFUSED: 'The review check refused this service.',
  VEX_NOT_APPLIED: 'The review could not be applied.', VEX_NOT_APPROVED: 'The review could not be applied.',
  VEX_REFUSED: 'The review could not be applied.', GATEWAY_VEX_MISSING: 'The gateway review is missing or out of date.',
  GATEWAY_VEX_UNUSABLE: 'The gateway review is missing or out of date.',
}
export const findingReason = (code: string) => FINDING_REASONS[code] ?? 'Not covered by a review.'

/** Why a service was not scanned, in plain words; a code the page does not know reads in general words. */
const NOT_SCANNED_REASONS: Record<string, string> = {
  ECR_PULL_REFUSED: 'the image couldn’t be pulled', IMAGE_NOT_FOUND: 'the image wasn’t found',
  NOT_DIGEST_PINNED: 'the image isn’t pinned to an exact build', NOT_ARM64: 'the image isn’t the one the release check reviewed',
  NO_REVISION_LABEL: 'the image doesn’t say which source it was built from', DISTRO_UNKNOWN: 'the image’s operating system couldn’t be identified',
  GRYPE_INCOMPLETE: 'the scanner’s report was incomplete', RUNNER_DISK_FULL: 'the scan ran out of disk space',
}
const notScannedReason = (code: string | null) => (code && NOT_SCANNED_REASONS[code]) ?? 'the scan didn’t finish'

const SEVERITY_TONES: Readonly<Record<SecurityFinding['severity'], Tone>> = { Critical: 'danger', High: 'warn' }

/** Critical first, then by service as named on the page, then by weakness id; rows that tie keep their order. */
export function sortFindings(findings: readonly SecurityFinding[]): SecurityFinding[] {
  const rank = (finding: SecurityFinding) => finding.severity === 'Critical' ? 0 : 1
  return [...findings].sort((a, b) => rank(a) - rank(b) || serviceName(a.service).localeCompare(serviceName(b.service)) || a.id.localeCompare(b.id))
}

function fixedIn(finding: SecurityFinding) {
  if (finding.fixedIn.length > 0) return finding.fixedIn.join(', ')
  if (finding.fixState === 'not-fixed') return 'No fix yet'
  if (finding.fixState === 'wont-fix') return 'Won’t be fixed upstream'
  return NOT_KNOWN
}

/** Why the findings list cannot be shown: a saved list that cannot be read stays so until the next daily scan saves a new one. */
function findingsUnavailableText(reason: string): string {
  if (reason === 'NOT_FOUND') return 'No findings list has been saved yet. It appears after the next daily scan.'
  // Health ID may read only the latest list, so before the first list is saved S3 answers 'access denied', not 'not found'.
  if (reason === 'AWS_ACCESS_DENIED') return 'No findings list can be read yet. It appears after the next daily scan once the private report store is set up.'
  if (reason === 'INVALID_REPORT') return 'The saved findings list could not be read. The next daily scan saves a new one.'
  return unavailableText(reason)
}

/** What the findings list can say when it cannot be shown: not set up (404 or 503 not_configured), or refused. */
type FindingsRead = HealthSection<SecurityFindingsReport> | 'refused'
export function readSecurityFindings(signal?: AbortSignal): Promise<FindingsRead> {
  return adminApi.securityFindings(signal).catch((error: unknown) => {
    if (isHidApiError(error) && (ACTIONABLE_REFUSALS.has(error.code) || error.status === 401 || error.status === 429)) throw error
    if (isHidApiError(error) && ((error.status === 503 && error.code.toLowerCase() === 'not_configured') || error.status === 404)) {
      return { state: 'unavailable' as const, reason: 'NOT_CONFIGURED' }
    }
    if (isHidApiError(error) && error.status === 403) return 'refused' as const
    throw new Error('findings read failed')
  })
}

function FindingsTable({ findings }: { findings: readonly SecurityFinding[] }) {
  return <Table headings={['Severity', 'Weakness', 'Service', 'Package', 'Installed', 'Fixed in', 'Why it’s listed']}>
    {sortFindings(findings).map((finding, index) => <tr key={`${finding.service}-${finding.id}-${finding.package ?? ''}-${finding.installed ?? ''}-${index}`}>
      <td><Badge size="sm" solid tone={SEVERITY_TONES[finding.severity]}>{finding.severity}</Badge></td>
      <td className="break-words">{finding.advisoryUrl
        ? <a href={finding.advisoryUrl} target="_blank" rel="noopener noreferrer" className="text-brand-ink underline-offset-4 hover:underline">{finding.id}</a>
        : finding.id}</td>
      <td>{serviceName(finding.service)}</td>
      <td className="break-words">{finding.package ?? NOT_KNOWN}{finding.packageType && <span className="block text-xs text-ink-3">{finding.packageType}</span>}</td>
      <td className="break-words tabular">{finding.installed ?? NOT_KNOWN}</td>
      <td className="break-words tabular">{fixedIn(finding)}</td>
      <td>{findingReason(finding.reasonCode)}</td>
    </tr>)}
  </Table>
}

function FindingsReport({ report }: { report: SecurityFindingsReport }) {
  const notScanned = report.services.filter(item => !item.scanned)
  return <>
    {report.stale && <Alert intent="warning">
      This list is from {formatDateTime(report.generatedAt, NOT_KNOWN)}. The daily scan hasn’t reported since, so it may be out of date.</Alert>}
    {report.findings.length === 0 && report.status === 'clean'
      ? <EmptyState compact icon={ShieldCheck} title="The last daily scan found no high or critical weakness that isn’t covered by a review." />
      : <p className="m-0 text-sm text-ink-2 tabular">
        Found on {formatDateTime(report.generatedAt, NOT_KNOWN)}: {number(report.counts.critical)} critical and {number(report.counts.high)} high.</p>}
    {notScanned.length > 0 && <div>
      <h4 className="m-0 text-sm font-semibold text-ink">Not scanned</h4>
      <Rows empty="" rows={notScanned.map(item => ({ key: item.service, tone: 'warn' as Tone,
        name: `${serviceName(item.service)}: ${notScannedReason(item.notScannedCode)}`, value: '' }))} />
    </div>}
    {report.findings.length > 0 && <FindingsTable findings={report.findings} />}
    {report.truncated && <p className="m-0 text-sm text-ink-2 tabular">
      Showing the first {number(report.findings.length)} of {number(report.totalFindings)}. The rest are in the full report the owner can open.</p>}
  </>
}

/**
 * The rows behind the security scan card (owner decision of 7 Dec 2026): read on its own, after the page opens, so the
 * cards never wait for it, and only here: the overview never reads it.
 */
function SecurityFindingsSection({ findings }: { findings: Resource<FindingsRead> }) {
  const data = findings.data
  return <Card aria-labelledby={FINDINGS_ID} className="flex flex-col gap-3 p-5">
    <h3 id={FINDINGS_ID} tabIndex={-1} className="m-0 text-sm font-semibold text-ink">Security scan findings</h3>
    {findings.error && <Alert intent="error" action={<Button size="sm" onClick={findings.reload}>Try again</Button>}>{findings.error}</Alert>}
    {!findings.error && data === null && <LoadingRows rows={3} label="Loading the security scan findings" />}
    {data === 'refused' && <p className="m-0 text-sm text-ink-2" role="status">Not available to your role.</p>}
    {data !== null && data !== 'refused' && (data.state === 'unavailable'
      ? <p className="m-0 flex items-start gap-2 text-sm text-ink-2" role="status"><Clock3 className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
        {findingsUnavailableText(data.reason)}</p>
      : <FindingsReport report={data.data} />)}
  </Card>
}

/** What the page can say when the whole snapshot cannot be shown: not set up, refused, or a failure. */
type HealthRead = OperationsHealth | 'not-set-up' | 'refused'
export function readHealth(signal?: AbortSignal): Promise<HealthRead> {
  return adminApi.operationsHealth(signal).catch((error: unknown) => {
    // A session that ended, a failed security check or a platform-wide pause keeps its own plain message, which the
    // administrator acts on (signing in again), as on the overview: never "not available to your role".
    if (isHidApiError(error) && (ACTIONABLE_REFUSALS.has(error.code) || error.status === 401 || error.status === 429)) throw error
    if (isHidApiError(error) && ((error.status === 503 && error.code.toLowerCase() === 'not_configured') || error.status === 404)) return 'not-set-up' as const
    if (isHidApiError(error) && error.status === 403) return 'refused' as const
    // The server's own words, codes and reference ids are never shown: the page says it in its own words.
    throw new Error('health read failed')
  })
}

export function SystemHealthPage() {
  const health = useResource(useCallback((signal?: AbortSignal) => readHealth(signal), []),
    'Couldn’t check the system just now. Select Try again in a minute.')
  const findings = useResource(useCallback((signal?: AbortSignal) => readSecurityFindings(signal), []),
    'Couldn’t load the findings list. Select Try again in a minute.')
  const data = health.data
  const refresh = () => { health.reload(); findings.reload() }
  return <Page eyebrow="Operations" title="System health"
    description="Alarms, services, errors, messages, handled failures, scheduled jobs, the database, backups, releases, the security scan and spending, as AWS and Health ID’s own records show them."
    action={<Refresh onClick={refresh} disabled={health.loading || findings.loading} />}>
    {health.error && <Alert intent="error" title="Couldn’t check the system" action={<Button size="sm" onClick={health.reload}>Try again</Button>}>{health.error}</Alert>}
    {!health.error && data === null && <LoadingRows rows={4} label="Loading system health" />}
    {data === 'not-set-up' && <Card className="p-5"><p className="m-0 text-sm text-ink-2" role="status">System health is not set up yet. It will show here once the backend can read it from AWS.</p></Card>}
    {data === 'refused' && <Card className="p-5"><p className="m-0 text-sm text-ink-2" role="status">System health is not available to your role.</p></Card>}
    {data !== null && typeof data === 'object' && <>
      <p className="m-0 text-sm text-ink-3" role="status">Checked {formatDateTime(data.generatedAt, 'just now')}. The figures are at most a minute old.</p>
      <HealthCards health={data} />
    </>}
    <SecurityFindingsSection findings={findings} />
  </Page>
}
