import { useCallback, useState } from 'react'
import { Download } from 'lucide-react'
import { useDocumentTitle } from '../../authSteps'
import { saveFile } from '../../download'
import { Button, Card, EmptyState, Field, Select } from '../../kasuwa/ui'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { columnHeading, reportCsv, shownColumns, type ReportCell, type ReportRow } from '../csv'
import { REPORT_KINDS, type MemberType, type OnboardingStatus, type PaymentStatus, type ReportKind } from '../types'
import { Cell, DataTable, DateRange, day, money, PartnerPage, ReadState, usePartnerRead } from '../ui'
import { EARNING_KIND_WORDS, facilityName, MEMBER_TYPE_WORDS, methodWords, ONBOARDING_WORDS, partnerProblem, PAYMENT_STATUS_WORDS } from '../words'

/** The seven reports of contract 9.1, by name. */
export const REPORT_WORDS: Readonly<Record<ReportKind, string>> = {
  'aggregator-list': 'Partners',
  'aggregator-performance': 'Partner performance',
  'facility-registrations': 'Facility registrations',
  'onboarding-conversions': 'Onboarding conversions',
  'commission-earnings': 'Commission earnings',
  'recorded-payments': 'Payments received',
  'outstanding-balances': 'Balances still to be paid',
}

/** A stored value ("in_progress", "override", "inactive") as the words the hub shows everywhere else. */
export function readableRow(row: ReportRow): ReportRow {
  const out: Record<string, ReportCell> = { ...row }
  const text = (key: string) => typeof row[key] === 'string' ? row[key] : null
  const onboarding = text('onboardingStatus'); if (onboarding) out.onboardingStatus = ONBOARDING_WORDS[onboarding as OnboardingStatus] ?? onboarding
  const paid = text('paymentStatus'); if (paid) out.paymentStatus = PAYMENT_STATUS_WORDS[paid as PaymentStatus] ?? paid
  const kind = text('earningKind'); if (kind) out.earningKind = EARNING_KIND_WORDS[kind as 'direct' | 'override'] ?? kind
  const type = text('memberType'); if (type) out.memberType = MEMBER_TYPE_WORDS[type as MemberType] ?? type
  const status = text('status'); if (status) out.status = status === 'active' ? 'Active' : status === 'inactive' ? 'Not active' : status
  const method = text('paymentMethod'); if (method) out.paymentMethod = methodWords(method)
  // A facility named on a row that is not this network's to name now (its field agent moved): moved, never a blank.
  if ('leadName' in row) out.leadName = facilityName(text('leadName'))
  return out
}

/** A cell on screen: kobo as naira, days as dates, yes or no. */
function shown(key: string, value: ReportCell): string {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number' && key.endsWith('Kobo')) return money(value)
  if (typeof value === 'string' && /(On|Date)$/.test(key)) return day(value)
  return String(value)
}

/**
 * The hub's reports (contract section 9, function 29, and 9.1): the rows the server sends for the partner's own part
 * of the hub, shown as a table and saved as CSV built here (BOM, CRLF, quoting, formula guard). Ids are never shown.
 */
export function ReportsPage() {
  useDocumentTitle(`Reports · ${PARTNER_PRODUCT_NAME}`)
  const [kind, setKind] = useState<ReportKind>('facility-registrations')
  const [range, setRange] = useState({ from: '', to: '' })
  const dated = kind !== 'outstanding-balances'
  const load = useCallback(() => partnerApi.report(kind, dated ? range : {}), [kind, dated, range])
  const report = usePartnerRead(load, 'this report')
  const failed = report.failure ? partnerProblem(report.failure, 'We couldn’t make this report. Try again.') : null
  const rows = report.data?.rows.map(readableRow) ?? []

  function download() {
    const name = `${kind}${dated && range.from ? `-from-${range.from}` : ''}${dated && range.to ? `-to-${range.to}` : ''}.csv`
    saveFile(new Blob([reportCsv(rows)], { type: 'text/csv;charset=utf-8' }), name)
  }

  return <PartnerPage title="Reports" description="Reports on your part of the Partner Hub, to read here or save as a spreadsheet."
    actions={rows.length ? <Button icon={Download} onClick={download}>Download CSV</Button> : undefined}>
    <div className="flex flex-wrap items-end gap-2">
      <Field label="Report" htmlFor="report-kind">
        <Select id="report-kind" value={kind} onChange={event => setKind(event.target.value as ReportKind)}>
          {REPORT_KINDS.map(value => <option key={value} value={value}>{REPORT_WORDS[value]}</option>)}
        </Select>
      </Field>
      {dated && <DateRange id="report" from={range.from} to={range.to} onChange={setRange} />}
    </div>
    <ReadState read={{ ...report, error: failed }} what="this report">{() => {
      const columns = shownColumns(rows)
      return rows.length === 0 ? <Card><EmptyState title="Nothing to show" description="This report has no rows for these dates." /></Card>
        : <DataTable label={REPORT_WORDS[kind]} headings={columns.map(columnHeading)}>
          {rows.map((row, index) => <tr key={index}>{columns.map(key => <Cell key={key}>{shown(key, row[key])}</Cell>)}</tr>)}
        </DataTable>
    }}</ReadState>
  </PartnerPage>
}
