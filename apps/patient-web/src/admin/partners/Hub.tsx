import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { Building2, CircleCheck, Download, UserRound, Users } from 'lucide-react'
import { lagosDay } from '@hid/ui/display'
import { Button, Field, Input, Select, StatCard, StatGroup } from '../../kasuwa/ui'
import { columnHeading, csvValue, reportCsv, shownColumns } from '../../partner/csv'
import { MEMBER_TYPE_WORDS, ONBOARDING_WORDS, PAYMENT_STATUS_WORDS } from '../../partner/words'
import { REPORT_KINDS, type ReportKind } from '../../partner/types'
import { saveFile } from '../download'
import { Page, Pager, Refresh, Table, pageNumber, useUrlFilters } from '../ui'
import { partnerAdminApi, PARTNER_PAGE_SIZE } from './api'
import { day, HubNotOpen, hubClosed, HubView, money, moment, Problem, TestAccountsFilter, useHubResource } from './ui'
import { adminEventWords, hubProblem } from './words'

/**
 * The Partner Hub's network overview, reports and activity (contract section 10, functions 30, 64 and 65), for every
 * administrator who holds a partner code. Test accounts are left out unless asked for, as the contract's lists do.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'] as const

/** "2026-07" to "July 2026": a calendar month the backend names, so no time zone applies. */
function monthWords(month: string): string {
  const [year, number] = month.split('-').map(Number)
  const name = number ? MONTHS[number - 1] : undefined
  return year && name ? `${name} ${year}` : month
}

export function PartnerOverviewPage() {
  const [filters, setFilters] = useUrlFilters(['tests'] as const)
  const includeQa = filters.tests === 'yes'
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.overview(includeQa, signal), [includeQa])
  const resource = useHubResource(load, 'The partner overview could not be loaded.')

  return <Page eyebrow="Partners" title="Partner overview" description="The partner network: who is in it, what they registered and what they earned."
    action={<Refresh onClick={resource.reload} disabled={resource.loading} />}>
    {!resource.closed && <TestAccountsFilter checked={includeQa} onChange={checked => setFilters({ tests: checked ? 'yes' : '' })} />}
    <HubView resource={resource}>{value => {
      const most = Math.max(1, ...value.registrations.map(row => row.count))
      return <>
        <StatGroup label="The partner network">
          <StatCard icon={Users} label="Master partners" value={value.counts.masters} to="/admin/partners/members" />
          <StatCard icon={UserRound} label="Field agents" value={value.counts.fieldAgents} hint={`${value.counts.activeMembers} partners active`} />
          <StatCard icon={Building2} label="Facilities registered" value={value.counts.facilities} to="/admin/partners/facilities" />
          <StatCard icon={CircleCheck} tone="success" label="Facilities onboarded" value={value.counts.onboarded} />
        </StatGroup>
        <StatGroup cols={3} label="Earnings">
          <StatCard label="Earned by partners" value={money(value.earnings.earnedKobo)} to="/admin/partners/commissions" />
          <StatCard label="Paid to partners" value={money(value.earnings.paidKobo)} to="/admin/partners/payments" />
          <StatCard label="Still to pay" value={money(value.earnings.outstandingKobo)} />
        </StatGroup>
        <section aria-labelledby="partner-overview-registrations" className="flex flex-col gap-3">
          <h2 id="partner-overview-registrations" className="m-0 text-title-3 text-ink">Facilities registered, last six months</h2>
          <ul className="m-0 flex flex-col gap-2 p-0">
            {value.registrations.map(row => <li key={row.month} className="grid list-none grid-cols-[8rem_1fr_3rem] items-center gap-3 text-sm">
              <span className="text-ink-2">{monthWords(row.month)}</span>
              <span aria-hidden="true" className="h-2 rounded-full bg-brand-fill" style={{ width: `${Math.round((row.count / most) * 100)}%` }} />
              <span className="text-right text-ink tabular">{row.count}</span>
            </li>)}
          </ul>
        </section>
        <section aria-labelledby="partner-overview-performance" className="flex flex-col gap-3">
          <h2 id="partner-overview-performance" className="m-0 text-title-3 text-ink">Partners by results</h2>
          {value.aggregatorPerformance.length === 0 ? <p className="m-0 text-sm text-ink-3">No partner has registered a facility yet.</p>
            : <Table headings={['Partner', 'Kind', 'Facilities', 'Onboarded', 'Earned']}>
              {value.aggregatorPerformance.map(row => <tr key={row.memberId}>
                <td><Link to={`/admin/partners/members/${encodeURIComponent(row.memberId)}`}><strong>{row.fullName}</strong></Link></td>
                <td>{MEMBER_TYPE_WORDS[row.memberType]}</td><td>{row.facilities}</td><td>{row.onboarded}</td><td>{money(row.earnedKobo)}</td>
              </tr>)}
            </Table>}
        </section>
      </>
    }}</HubView>
  </Page>
}

const REPORT_WORDS: Readonly<Record<ReportKind, string>> = {
  'aggregator-list': 'Partners', 'aggregator-performance': 'Partners by results', 'facility-registrations': 'Facilities registered',
  'onboarding-conversions': 'Facilities onboarded', 'commission-earnings': 'Commissions', 'recorded-payments': 'Payments to partners',
  'outstanding-balances': 'Still to pay',
}
/** Rows shown on the page before the file is downloaded; the file has every row. */
const SHOWN_ROWS = 50

/** The report values stored as words of the hub's own, said as a person reads them. */
const VALUE_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  memberType: MEMBER_TYPE_WORDS, onboardingStatus: ONBOARDING_WORDS, paymentStatus: PAYMENT_STATUS_WORDS,
  earningKind: { direct: 'Their own facility', override: 'Their team’s facility' }, status: { active: 'Active', inactive: 'Not active' },
}

/** A report cell as the page shows it: money in naira, days as dates, yes or no, the hub's values in words. */
function cellText(key: string, value: string | number | boolean | null): string {
  if (value === null) return ''
  if (typeof value === 'string' && VALUE_WORDS[key]?.[value]) return VALUE_WORDS[key][value]
  if (typeof value === 'number' && key.endsWith('Kobo')) return money(value)
  if (typeof value === 'string' && /On$|Date$/.test(key)) return day(value)
  return csvValue(key, value)
}

export function PartnerReportsPage() {
  const [kind, setKind] = useState<ReportKind>('aggregator-list')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [includeQa, setIncludeQa] = useState(false)
  const [busy, setBusy] = useState(false)
  const [closed, setClosed] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [report, setReport] = useState<{ kind: ReportKind; rows: Record<string, string | number | boolean | null>[] } | null>(null)
  const today = lagosDay()
  const dated = kind !== 'outstanding-balances'

  async function run() {
    if (busy) return
    setBusy(true); setProblem(null); setReport(null)
    try {
      setReport(await partnerAdminApi.report(kind, { from: dated ? from || undefined : undefined, to: dated ? to || undefined : undefined,
        includeQa: includeQa || undefined }))
      setClosed(false)
    } catch (caught) {
      if (hubClosed(caught)) setClosed(true)
      else setProblem(hubProblem(caught, 'The report could not be made. Try again.'))
    } finally { setBusy(false) }
  }

  function download() {
    if (!report) return
    saveFile(new Blob([reportCsv(report.rows)], { type: 'text/csv;charset=utf-8' }), `partner-${report.kind}-${today}.csv`)
  }

  const columns = report ? shownColumns(report.rows) : []
  return <Page eyebrow="Partners" title="Partner reports" description="The hub’s reports over every partner, as a table or a spreadsheet file.">
    {closed ? <HubNotOpen onRetry={() => void run()} /> : <>
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void run() }}>
        <Field label="Report" htmlFor="partner-report-kind">
          <Select id="partner-report-kind" value={kind} onChange={event => { setKind(event.target.value as ReportKind); setReport(null) }}>
            {REPORT_KINDS.map(item => <option key={item} value={item}>{REPORT_WORDS[item]}</option>)}
          </Select>
        </Field>
        {dated && <>
          <Field label="From" htmlFor="partner-report-from"><Input id="partner-report-from" type="date" max={to || today} value={from}
            onChange={event => setFrom(event.target.value)} /></Field>
          <Field label="To" htmlFor="partner-report-to"><Input id="partner-report-to" type="date" min={from || undefined} max={today} value={to}
            onChange={event => setTo(event.target.value)} /></Field>
        </>}
        <TestAccountsFilter checked={includeQa} onChange={setIncludeQa} />
        <Button type="submit" variant="primary" loading={busy} disabled={busy}>Show report</Button>
      </form>
      <Problem text={problem} />
      {report && <section aria-labelledby="partner-report-title" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="partner-report-title" className="m-0 text-title-3 text-ink">{REPORT_WORDS[report.kind]}: {report.rows.length === 1 ? '1 row' : `${report.rows.length} rows`}</h2>
          {report.rows.length > 0 && <Button icon={Download} onClick={download}>Download spreadsheet (CSV)</Button>}
        </div>
        {report.rows.length === 0 ? <p className="m-0 text-sm text-ink-3">Nothing to report for these dates.</p> : <>
          <Table headings={columns.map(columnHeading)}>
            {report.rows.slice(0, SHOWN_ROWS).map((row, index) => <tr key={index}>
              {columns.map(key => <td key={key}>{cellText(key, row[key] ?? null)}</td>)}
            </tr>)}
          </Table>
          {report.rows.length > SHOWN_ROWS && <p className="m-0 text-sm text-ink-3">The first {SHOWN_ROWS} rows are shown. The file has all of them.</p>}
        </>}
      </section>}
    </>}
  </Page>
}

export function PartnerActivityPage() {
  const [filters, setFilters] = useUrlFilters(['from', 'to', 'member', 'page'] as const)
  const page = pageNumber(filters.page)
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.activity({ from: filters.from || undefined, to: filters.to || undefined,
    memberId: filters.member || undefined, page }, signal), [filters.from, filters.to, filters.member, page])
  const resource = useHubResource(load, 'The activity could not be loaded.')
  const today = lagosDay()

  return <Page eyebrow="Partners" title="Partner activity" description="What partners and Health ID staff did in the Partner Hub, newest first."
    action={<Refresh onClick={resource.reload} disabled={resource.loading} />}>
    <div className="flex flex-wrap items-end gap-3">
      <Field label="From" htmlFor="partner-activity-from"><Input id="partner-activity-from" type="date" max={filters.to || today} value={filters.from}
        onChange={event => setFilters({ from: event.target.value, page: '' })} /></Field>
      <Field label="To" htmlFor="partner-activity-to"><Input id="partner-activity-to" type="date" min={filters.from || undefined} max={today} value={filters.to}
        onChange={event => setFilters({ to: event.target.value, page: '' })} /></Field>
      {filters.member && <Button size="sm" onClick={() => setFilters({ member: '', page: '' })}>Show every partner’s</Button>}
    </div>
    <HubView resource={resource} empty={value => value.items.length === 0} emptyTitle="Nothing has happened yet.">{value => <>
      <Table headings={['When', 'Who', 'What']}>
        {value.items.map(event => <tr key={event.id}>
          <td>{moment(event.createdAt)}</td>
          <td>{event.actorLabel}{event.details.imported === true ? <small>From the earlier hub</small> : null}</td>
          <td>{adminEventWords(event)}{event.scopeMemberId
            ? <small><Link to={`/admin/partners/members/${encodeURIComponent(event.scopeMemberId)}`}>Open the partner</Link></small> : null}</td>
        </tr>)}
      </Table>
      <Pager page={value.page} pageSize={value.pageSize || PARTNER_PAGE_SIZE} total={value.total} disabled={resource.loading}
        onPage={next => setFilters({ page: next > 1 ? String(next) : '' })} />
    </>}</HubView>
  </Page>
}
