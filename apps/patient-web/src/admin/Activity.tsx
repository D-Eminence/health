import { formatDate } from '@hid/ui/display'
import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronRight, CircleCheck, Clock3 } from 'lucide-react'
import type { ActivityDays, DayCount, OperationsHealth, PlatformActivity, UploadKind, WebVisits } from './api'
import { label } from './ui'
import { Avatar, Badge, Button, Card, StatCard, StatGroup, cx, timeAgo, type Tone } from '../kasuwa/ui'
import { SECURITY_SCAN_STATES, SYSTEM_HEALTH_PATH, unavailableText } from './SystemHealth'

/**
 * The overview's activity sections (owner's design, 2 Nov 2026; monitoring plan, 3 Dec 2026), in the owner's order:
 * People, Care activity, Migrate and Ask, System health (a summary of the System health page), Public website visits,
 * Recent sign-ups, Recent uploads. Every figure comes from the backend as it is; names, emails and Health IDs arrive
 * already shortened and are shown as they arrive.
 */

const number = (value: number) => new Intl.NumberFormat('en-NG').format(value)
const percent = (value: number) => `${new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(value)}%`
/** A share of all accounts, or nothing when there are none to divide by. */
const shareOf = (part: number, whole: number) => whole > 0 ? `${percent(Math.round(part / whole * 1000) / 10)} of accounts` : undefined

export const PERIODS: ReadonlyArray<{ value: ActivityDays; label: string }> = [
  { value: 7, label: '7 days' }, { value: 30, label: '30 days' }, { value: 90, label: '90 days' },
]

/**
 * The 7, 30 or 90 days switch: a radio group, so it is one Tab stop and the arrow keys (and Home and End) move the
 * choice, as WAI-ARIA describes for radio groups.
 */
export function PeriodSwitch({ value, onChange }: { value: ActivityDays; onChange: (days: ActivityDays) => void }) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const choose = (index: number) => {
    const next = PERIODS[(index + PERIODS.length) % PERIODS.length]!
    onChange(next.value)
    buttons.current[PERIODS.indexOf(next)]?.focus()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const moves: Record<string, number> = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: PERIODS.length - 1 }
    const to = moves[event.key]
    if (to === undefined) return
    event.preventDefault()
    choose(to)
  }
  return <div role="radiogroup" aria-label="Show activity for the last" className="inline-flex max-w-full items-center gap-0.5 rounded-lg bg-tray p-1">
    {PERIODS.map((period, index) => {
      const checked = period.value === value
      return <button key={period.value} ref={element => { buttons.current[index] = element }} type="button" role="radio" aria-checked={checked}
        tabIndex={checked ? 0 : -1} onClick={() => onChange(period.value)} onKeyDown={event => onKeyDown(event, index)}
        className={cx('inline-flex h-10 cursor-pointer items-center justify-center rounded-md border-0 px-3 text-[13px] font-medium whitespace-nowrap sm:h-8',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring-color)]',
          checked ? 'bg-surface text-ink shadow-[var(--shadow-xs)] ring-1 ring-line' : 'bg-transparent text-ink-3 hover:text-ink')}>{period.label}</button>
    })}
  </div>
}

/** A section with a visible heading and a one-line description, labelled by its heading. */
export function Section({ id, title, description, children }: { id: string; title: string; description: string; children: ReactNode }) {
  return <section aria-labelledby={id} className="flex flex-col gap-3">
    <div>
      <h2 id={id} className="m-0 text-title-3 text-ink">{title}</h2>
      <p className="m-0 mt-0.5 text-sm text-ink-3">{description}</p>
    </div>
    {children}
  </section>
}

/** A figure the backend cannot measure yet reads as such, never as zero. */
function measured(value: number | null, format: (value: number) => string = number) {
  return value === null ? 'Not yet' : format(value)
}
const NOT_MEASURED = 'Not measured yet'

/** "+21% on the previous 30 days", in green when more, red when fewer. */
function change(now: number, before: number, days: number): ReactNode {
  if (before === 0) return now > 0 ? `none in the ${days} days before` : null
  const pct = Math.round((now - before) / before * 100)
  if (pct === 0) return `same as the ${days} days before`
  return <><span className={pct > 0 ? 'font-medium text-success-ink' : 'font-medium text-danger-ink'}>{pct > 0 ? '+' : '−'}{Math.abs(pct)}%</span> on the {days} days before</>
}

export function PeopleSection({ activity }: { activity: PlatformActivity }) {
  const p = activity.people
  const days = activity.days
  const trend = change(p.newInPeriod, p.prevNewInPeriod, days)
  return <Section id="admin-people-title" title="People" description={`Accounts across the pilot, last ${days} days.`}>
    <StatGroup cols={2} label="People">
      <StatCard label="Total accounts" value={number(p.accounts)} hint={<>{number(p.newInPeriod)} new{trend ? <> · {trend}</> : null}</>} />
      <StatCard label="Identity verified" value={measured(p.verifiedPct, percent)} hint={p.verifiedPct === null ? NOT_MEASURED : 'Identity checked'} />
      <StatCard label="Profiles complete" value={measured(p.profilesCompletePct, percent)} hint={p.profilesCompletePct === null ? NOT_MEASURED : 'Every detail filled in'} />
      <StatCard label={`Active in the last ${days} days`} value={number(p.activeInPeriod)} hint={shareOf(p.activeInPeriod, p.accounts)} />
      <StatCard label="Shared with a facility" value={number(p.sharedWithFacility)} hint={shareOf(p.sharedWithFacility, p.accounts)} />
      <StatCard label="Access PINs set" value={number(p.accessPins)} hint={shareOf(p.accessPins, p.accounts)} />
      {activity.registrationsCompleted && <StatCard label="Registrations completed" value={number(activity.registrationsCompleted.total)}
        hint="Sign-ups that finished every step" />}
    </StatGroup>
    {(() => {
      const signups = activity.daily.length > 0 ? activity.daily.map(day => ({ date: day.date, value: day.signups })) : points(activity.signups?.byDay)
      const active = activity.daily.length > 0 ? activity.daily.map(day => ({ date: day.date, value: day.activeAccounts })) : points(activity.activeAccounts?.daily)
      const completed = points(activity.registrationsCompleted?.byDay)
      if (signups.length === 0 && active.length === 0 && completed.length === 0) return null
      return <div className="grid gap-3 md:grid-cols-2">
        {signups.length > 0 && <DailyBars id="admin-daily-signups" title="New sign-ups each day" points={signups} />}
        {active.length > 0 && <DailyBars id="admin-daily-active" title="Active accounts each day" points={active} />}
        {completed.length > 0 && <DailyBars id="admin-daily-registrations" title="Registrations completed each day" points={completed} />}
      </div>
    })()}
  </Section>
}

/** A day-by-day series as the bars draw it. */
const points = (days: readonly DayCount[] | undefined) => (days ?? []).map(day => ({ date: day.day, value: day.count }))

const shortDate = (iso: string) => {
  return formatDate(iso, iso)
}

/** A plain bar per day. The bars are a picture; the same numbers are in a table for screen readers. */
function DailyBars({ id, title, points }: { id: string; title: string; points: ReadonlyArray<{ date: string; value: number }> }) {
  const peak = Math.max(0, ...points.map(point => point.value))
  const total = points.reduce((sum, point) => sum + point.value, 0)
  const ticks = points.length > 1 ? [points[0]!, points[Math.floor((points.length - 1) / 2)]!, points[points.length - 1]!] : points
  return <Card aria-labelledby={id} className="p-5">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 id={id} className="m-0 text-sm font-semibold text-ink">{title}</h3>
      <span className="text-xs text-ink-3 tabular">Highest {number(peak)} · total {number(total)}</span>
    </div>
    <div aria-hidden="true" className="mt-4 flex h-28 items-end gap-px">
      {points.map(point => <span key={point.date} title={`${shortDate(point.date)}: ${number(point.value)}`}
        className="min-w-0 flex-1 rounded-t-sm bg-brand-fill"
        style={{ height: peak > 0 ? `${Math.max(2, point.value / peak * 100)}%` : '2px', opacity: point.value === peak && peak > 0 ? 1 : 0.55 }} />)}
    </div>
    <div aria-hidden="true" className="mt-2 flex justify-between text-[11px] text-ink-3">{ticks.map(point => <span key={point.date}>{shortDate(point.date)}</span>)}</div>
    <table className="sr-only">
      <caption>{title}</caption>
      <thead><tr><th scope="col">Day</th><th scope="col">Count</th></tr></thead>
      <tbody>{points.map(point => <tr key={point.date}><td>{shortDate(point.date)}</td><td>{number(point.value)}</td></tr>)}</tbody>
    </table>
  </Card>
}

export function CareSection({ activity }: { activity: PlatformActivity }) {
  const c = activity.care
  return <Section id="admin-care-title" title="Care activity" description={`Work recorded at pilot facilities, last ${activity.days} days.`}>
    <StatGroup cols={2} label="Care activity">
      <StatCard label="Health records" value={measured(c.healthRecords)} hint={c.healthRecords === null ? NOT_MEASURED : 'Notes, vitals, diagnoses'} />
      <StatCard label="Visits recorded" value={measured(c.visits)} hint={c.visits === null ? NOT_MEASURED : 'Patients seen'} />
      <StatCard label="Lab requests" value={measured(c.labRequests)} hint={c.labRequests === null ? NOT_MEASURED : 'Tests asked for'} />
      <StatCard label="Prescriptions" value={measured(c.prescriptions)} hint={c.prescriptions === null ? NOT_MEASURED : 'Medicines prescribed'} />
      <StatCard label="Emergency access" value={number(c.emergencyAccess)} hint="Records opened in an emergency" />
      <StatCard label="Outreach sign-ups" value={number(c.outreachSignups)} hint="Registered in the field" />
      {activity.appointmentsBooked && <StatCard label="Appointments booked" value={number(activity.appointmentsBooked.total)} hint="At pilot facilities" />}
    </StatGroup>
    {activity.appointmentsBooked && activity.appointmentsBooked.byDay.length > 0
      && <DailyBars id="admin-daily-appointments" title="Appointments booked each day" points={points(activity.appointmentsBooked.byDay)} />}
  </Section>
}

export function MigrateAskSection({ activity }: { activity: PlatformActivity }) {
  const m = activity.migrateAsk
  return <Section id="admin-migrate-title" title="Migrate and Ask about this patient"
    description={`Records moved from paper and Health ID 1.0, and answers given to clinicians, last ${activity.days} days.`}>
    <StatGroup cols={2} label="Migrate and Ask about this patient">
      <StatCard label="Pages read" value={measured(m.pagesRead)} hint={m.pagesRead === null ? NOT_MEASURED : 'From scanned paper records'} />
      <StatCard label="Records moved" value={measured(m.recordsMoved)} hint={m.recordsMoved === null ? NOT_MEASURED : 'Checked by staff before saving'} />
      <StatCard label="Questions answered" value={measured(m.questionsAnswered)} hint={m.questionsAnswered === null ? NOT_MEASURED : 'Ask about this patient'} />
      <StatCard label="Answers with sources" value={measured(m.answersWithSourcesPct, percent)}
        hint={m.answersWithSourcesPct === null ? NOT_MEASURED : 'Linked to the record they came from'} />
    </StatGroup>
  </Section>
}

/** A part of the overview that has nothing to read yet: calm, never an error. */
export function NotSetUp({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <Card aria-labelledby={id} className="flex items-start gap-3 p-5">
    <Clock3 className="mt-0.5 size-5 shrink-0 text-ink-3" aria-hidden />
    <div className="min-w-0">
      <h3 id={id} className="m-0 text-sm font-semibold text-ink">{title}: Not set up yet</h3>
      <p className="m-0 mt-1 text-sm text-ink-2">{children}</p>
    </div>
  </Card>
}

/** A part whose read failed: plain words, and what to do. */
function CouldNotCheck({ id, title, what }: { id: string; title: string; what: string }) {
  return <Card aria-labelledby={id} className="p-5">
    <h3 id={id} className="m-0 text-sm font-semibold text-ink">{title}</h3>
    <p className="m-0 mt-1 text-sm text-ink-2" role="status">Couldn’t check {what} just now. Select Refresh in a minute.</p>
  </Card>
}

export type Optional<T> = { state: 'ready'; value: T } | { state: 'not-set-up' } | { state: 'failed' } | { state: 'loading' }

/**
 * The overview's System health: how many alarms are firing and what the daily security scan says, from the same
 * snapshot as the System health page, which it links to for every card.
 */
export function SystemHealthSection({ health }: { health: Optional<OperationsHealth> }) {
  const id = 'admin-health-card'
  let body: ReactNode
  if (health.state === 'not-set-up') body = <NotSetUp id={id} title="System health">Alarms, services, scheduled jobs, backups and the security scan will show here once the backend can read them from AWS.</NotSetUp>
  else if (health.state === 'failed') body = <CouldNotCheck id={id} title="System health" what="the system" />
  else if (health.state === 'loading') body = <Card aria-labelledby={id} aria-busy="true" className="p-5"><h3 id={id} className="m-0 text-sm font-semibold text-ink">System health</h3><p className="m-0 mt-1 text-sm text-ink-3">Loading…</p></Card>
  else {
    const { alarms, securityScan } = health.value
    const firing = alarms.state === 'ok' ? alarms.data.firingCount : null
    const scan = securityScan.state === 'ok' ? SECURITY_SCAN_STATES[securityScan.data.status] : null
    body = <Card aria-labelledby={id} className="flex flex-col gap-3 p-5">
      <h3 id={id} className="m-0 text-sm font-semibold text-ink">Right now</h3>
      <ul className="m-0 list-none divide-y divide-line p-0">
        <li className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"><span className="text-ink">Alarms</span>
          {firing === null ? <span className="text-ink-3">{alarms.state === 'unavailable' ? unavailableText(alarms.reason) : ''}</span>
            : <Badge size="sm" solid tone={firing > 0 ? 'danger' : 'success'}>{firing > 0 ? `${number(firing)} firing` : 'None firing'}</Badge>}</li>
        <li className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"><span className="text-ink">Security scan</span>
          {scan === null ? <span className="text-ink-3">{securityScan.state === 'unavailable' ? unavailableText(securityScan.reason) : ''}</span>
            : <Badge size="sm" solid tone={scan.tone}>{scan.text}</Badge>}</li>
      </ul>
      <div><Button size="sm" to={SYSTEM_HEALTH_PATH} iconRight={ChevronRight}>Open System health</Button></div>
    </Card>
  }
  return <Section id="admin-health-title" title="System health" description="Alarms and the daily security scan. Every check is on the System health page.">{body}</Section>
}

/** A country's name in English, from its two-letter code; the code itself when the browser has no name for it. */
function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

function TopList({ id, title, head, rows, empty, footer }: {
  id: string; title: string; head: [string, string]; rows: Array<{ key: string; name: string; value: number }>; empty: string; footer?: string
}) {
  return <Card aria-labelledby={id} className="p-5">
    <h3 id={id} className="m-0 text-sm font-semibold text-ink">{title}</h3>
    {rows.length === 0 ? <p className="m-0 mt-2 text-sm text-ink-3">{empty}</p>
      : <table className="mt-2 w-full border-collapse text-left text-sm">
        <caption className="sr-only">{title}</caption>
        <thead><tr className="text-xs text-ink-3"><th scope="col" className="py-1.5 pr-3 font-medium">{head[0]}</th><th scope="col" className="py-1.5 text-right font-medium">{head[1]}</th></tr></thead>
        <tbody className="divide-y divide-line">{rows.map(row => <tr key={row.key}>
          <td className="py-2 pr-3 break-all text-ink">{row.name}</td><td className="py-2 text-right text-ink-2 tabular">{number(row.value)}</td>
        </tr>)}</tbody>
      </table>}
    {footer && <p className="m-0 mt-2 text-sm text-ink-2">{footer}</p>}
  </Card>
}

const TOP = 10

/**
 * Visits to the public website (healthidentitydirectory.com only; the patient, clinical and admin sites are not
 * counted), from Cloudflare Web Analytics: visits and page views by day, the countries visits come from, the pages
 * most read and the sites that sent people. No visitor is identified: there is no cookie and no IP address kept.
 */
export function WebVisitsSection({ activity }: { activity: PlatformActivity }) {
  const section = activity.webVisits
  const id = 'admin-web-visits-card'
  let body: ReactNode
  if (!section) body = <NotSetUp id={id} title="Website visits">Visits to healthidentitydirectory.com, the countries they come from and the pages people read will show here once the backend reads them.</NotSetUp>
  else if (section.state === 'unavailable') {
    body = section.reason === 'NOT_CONFIGURED'
      ? <NotSetUp id={id} title="Website visits">Visits to healthidentitydirectory.com will show here once Cloudflare Web Analytics is connected.</NotSetUp>
      : <Card aria-labelledby={id} className="p-5"><h3 id={id} className="m-0 text-sm font-semibold text-ink">Website visits</h3>
        <p className="m-0 mt-1 text-sm text-ink-2" role="status">{unavailableText(section.reason)}</p></Card>
  } else body = <WebVisitsFigures visits={section.data} days={activity.days} />
  return <Section id="admin-web-visits-title" title="Public website visits"
    description={`People visiting healthidentitydirectory.com, last ${activity.days} days. No visitor is identified.`}>{body}</Section>
}

function WebVisitsFigures({ visits, days }: { visits: WebVisits; days: ActivityDays }) {
  return <div className="flex flex-col gap-3">
    <StatGroup cols={2} label="Website visits">
      <StatCard label="Visits" value={number(visits.visits)} hint={`Last ${days} days`} />
      <StatCard label="Pages viewed" value={number(visits.pageViews)} hint={visits.visits > 0 ? `${new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(visits.pageViews / visits.visits)} pages a visit` : undefined} />
    </StatGroup>
    {visits.byDay.length > 0 && <div className="grid gap-3 md:grid-cols-2">
      <DailyBars id="admin-daily-visits" title="Visits each day" points={visits.byDay.map(day => ({ date: day.day, value: day.visits }))} />
      <DailyBars id="admin-daily-page-views" title="Pages viewed each day" points={visits.byDay.map(day => ({ date: day.day, value: day.pageViews }))} />
    </div>}
    <div className="grid gap-3 lg:grid-cols-3">
      <TopList id="admin-visit-countries" title="Countries" head={['Country', 'Visits']} empty="No visits yet."
        rows={visits.countries.slice(0, TOP).map(row => ({ key: row.country, name: countryName(row.country), value: row.visits }))} />
      <TopList id="admin-visit-pages" title="Most viewed pages" head={['Page', 'Views']} empty="No pages viewed yet."
        rows={visits.topPages.slice(0, TOP).map(row => ({ key: row.path, name: row.path, value: row.pageViews }))} />
      <TopList id="admin-visit-referrers" title="Sites that sent visitors" head={['Site', 'Visits']} empty="No visits from other sites yet."
        rows={visits.referrers.slice(0, TOP).map(row => ({ key: row.host, name: row.host, value: row.visits }))}
        footer={`${number(visits.directVisits)} ${visits.directVisits === 1 ? 'visit' : 'visits'} came straight in, with no site before them (typed in, a bookmark or an app).`} />
    </div>
  </div>
}

const SIGNUP_STATUS: Record<string, { text: string; tone: Tone }> = {
  verified: { text: 'Verified', tone: 'success' }, pending: { text: 'Not verified yet', tone: 'warn' }, suspended: { text: 'Suspended', tone: 'danger' },
}
const SCAN: Record<string, { text: string; tone: Tone }> = {
  clean: { text: 'Scanned clean', tone: 'success' }, pending: { text: 'Being checked', tone: 'info' }, refused: { text: 'Blocked as unsafe', tone: 'danger' },
}
const known = (table: Record<string, { text: string; tone: Tone }>, value: string) => table[value] ?? { text: label(value), tone: 'neutral' as Tone }

const TH = 'px-4 py-2.5 text-xs font-medium whitespace-nowrap text-ink-3'
const TD = 'px-4 py-3 text-sm text-ink-2'

function Table({ caption, head, children, empty }: { caption: string; head: string[]; children: ReactNode[]; empty: string }) {
  if (children.length === 0) return <Card className="p-5"><p className="m-0 text-sm text-ink-3">{empty}</p></Card>
  return <Card className="overflow-x-auto">
    <table className="w-full min-w-[40rem] border-collapse text-left">
      <caption className="sr-only">{caption}</caption>
      <thead className="bg-tray"><tr>{head.map(name => <th key={name} scope="col" className={TH}>{name}</th>)}</tr></thead>
      <tbody className="divide-y divide-line">{children}</tbody>
    </table>
  </Card>
}

export function RecentSignupsSection({ activity }: { activity: PlatformActivity }) {
  return <Section id="admin-signups-title" title="Recent sign-ups" description="Names, emails and Health IDs are shortened here to protect people’s privacy.">
    <Table caption="Recent sign-ups, newest first" head={['Name', 'Email', 'Health ID', 'Joined', 'Profile', 'Status']} empty="No one has signed up yet.">
      {activity.recentSignups.map((person, index) => {
        const status = known(SIGNUP_STATUS, person.status)
        return <tr key={`${person.healthId}-${index}`}>
          <th scope="row" className="px-4 py-3 text-left text-sm font-medium whitespace-nowrap text-ink"><span className="flex items-center gap-2.5"><Avatar size="sm" name={person.name} />{person.name}</span></th>
          <td className={TD}>{person.email}</td>
          <td className={cx(TD, 'whitespace-nowrap')}>{person.healthId}</td>
          <td className={cx(TD, 'whitespace-nowrap')}>{timeAgo(person.createdAt)}</td>
          <td className={cx(TD, 'tabular')}>{percent(person.profilePct)}</td>
          <td className={TD}><Badge size="sm" solid tone={status.tone}>{status.text}</Badge></td>
        </tr>
      })}
    </Table>
  </Section>
}

const DOCUMENT_KINDS: ReadonlyArray<UploadKind> = ['PDF', 'Image', 'Word', 'Document']
/**
 * The kind of file only: the backend sends one of four words and no part of the file name (hid-system#216). Anything
 * else (an older build that still sent a name) reads as "Document", so a file name is never shown.
 */
export function documentKind(value: string): UploadKind {
  return (DOCUMENT_KINDS as ReadonlyArray<string>).includes(value) ? value as UploadKind : 'Document'
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${number(bytes)} bytes`
  if (bytes < 1024 * 1024) return `${number(Math.round(bytes / 1024))} KB`
  return `${new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024))} MB`
}

export function RecentUploadsSection({ activity }: { activity: PlatformActivity }) {
  return <Section id="admin-uploads-title" title="Recent uploads" description="Documents added to records. Every file is scanned before anyone can open it.">
    <Table caption="Recent uploads, newest first" head={['Type', 'Patient', 'Facility', 'Size', 'Added', 'Check']} empty="No documents have been added yet.">
      {activity.recentUploads.map((upload, index) => {
        const scan = known(SCAN, upload.scan)
        return <tr key={`${upload.createdAt}-${index}`}>
          <th scope="row" className="px-4 py-3 text-left text-sm font-medium whitespace-nowrap text-ink">{documentKind(upload.document)}</th>
          <td className={cx(TD, 'whitespace-nowrap')}>{upload.patient}</td>
          <td className={TD}>{upload.facility}</td>
          <td className={cx(TD, 'whitespace-nowrap tabular')}>{fileSize(upload.sizeBytes)}</td>
          <td className={cx(TD, 'whitespace-nowrap')}>{timeAgo(upload.createdAt)}</td>
          <td className={TD}><Badge size="sm" solid tone={scan.tone} icon={upload.scan === 'clean' ? CircleCheck : undefined}>{scan.text}</Badge></td>
        </tr>
      })}
    </Table>
  </Section>
}
