import { isHidApiError } from '@hid/http'
import { ClipboardList, RotateCcw } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Flag, PageState, Value, type FlagLevel } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, ListRow } from '../../../kasuwa/ui'
import { priorityLabel, routeLabel } from '../../../plainLabels'
import { foundTarget, useRetryOnce } from '../../../routes/actionFocus'
import { staffApi, type LabAbnormalFlag } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import { LAB_CORRECTING } from '../../../staff/labRevisions'
import { routeStatusText } from '../../../staff/orderRoutes'
import { FLAG_WORDS, flagLevel } from '../../departments/laboratory/labText'
import { detailLines } from '../../prescriptionDetails'
import { orderPath } from '../consult/orders'
import { orderStatusLabel, ownDepartment, patientWord } from '../consult/orders/orders'
import { labHasCopy, labHasNoCopy, ownProgressWords, progressTime } from '../consult/orders/progress'
import { readOrderRoute } from '../consult/orders/words'
import { fromPatient } from '../parts/cameFrom'
import type { Chart } from '../parts/chart'
import { ageInYears, courseWords, decimalText, formatDate, formatWhen, statusWords } from '../parts/format'
import { useWorkspaceHref } from '../parts/Workspace'
import { recordKey } from '../triage/records'
import { vitalFlag, worstFlag } from '../triage/ranges'
import { VITAL_FIELDS, bodyMassIndex, vitalNumber } from '../triage/vitals'
import {
  LEFT_OUT_PERMISSION, LEFT_OUT_UNAVAILABLE, courseState, parseChartSummary, shortText, type ChartList, type ChartSummary as Summary,
  type LabRequest, type LatestVital, type Medication, type ReleasedResult, type Shown,
} from './chartSummary'

/** Where the chart summary's own Refresh could not read it again: the summary shown stays, and this stands right under its title. */
export const REFRESH_FAILED = 'Couldn’t refresh the chart summary'

/** Said whether or not there are rows: every list here is this facility's alone, and a list with one medicine looks complete too. */
export const ONLY_FROM_HERE = 'Only what this facility recorded, and only what your role may see. Ask the patient about anything from elsewhere, on paper or in an old Health ID.'

/** In a child's vitals: the marks and the BMI go by adults' ranges, and an unmarked value would read as a normal one. */
export const NO_MARKS_FOR_A_CHILD = 'High and Low aren’t marked for a child, and the BMI isn’t worked out: the ranges here are for adults.'

/** In place of a value the laboratory is correcting: as an order's released results say it, which show the earlier value below. */
export const RESULT_BEING_CORRECTED = `${LAB_CORRECTING[0]} Check with the lab before you use it.`

/** Under a text result of which only the start is shown. */
export const RESULT_CUT = 'Only the start is shown. Read all of it on its lab request.'

export const COURSE_SHOULD_HAVE_ENDED = 'Course should have ended'

/** A summary, and when it was asked for: what it shows is no newer than that. */
interface Read { readonly summary: Summary; readonly at: string }

/**
 * The patient's chart in one call (EHR-C4, GET chart-summary): active problems, current medicines, latest vitals, open
 * lab requests and recent lab results, each with its link to the visit or order it belongs to. The visits have their own
 * card and read ("Visits here"), which this never holds up. What the role may not see is said once; a part that could not
 * be loaded says so in the contract's words where it would be. Allergies are the Allergies card's, on this page with their
 * own read (adding one and marking one entered in error need what that read gives), so they are not said twice: only when
 * the summary leaves them out does its sentence show.
 *
 * It always says when it was read. Should the call fail, the card says so and offers Try again; one shown before stays, but
 * not where the EHR refuses it, which is its answer that this chart may not be read. The first read is the
 * summary alone (the EHR checks the patient's consent on it); Refresh and Try again re-check access first, which closes the
 * patient where it has ended.
 */
export function ChartSummary({ chart, opens }: {
  chart: Chart
  /** Whether this site opens a workspace's pages: a row links only to a page that opens here. */
  opens: (workspace: string) => boolean
}) {
  const [read, setRead] = useState<Read | null>(null)
  const [busy, setBusy] = useState(true)
  const [problem, setProblem] = useState('')
  const { facilityId, patientId, verify } = chart
  // Read once per patient: the re-check itself may be a new function on each render.
  const recheck = useRef(verify)
  useLayoutEffect(() => { recheck.current = verify })
  // Each read is this patient's latest: an answer for an earlier read (or patient) is never shown.
  const reads = useRef(0)
  const titleId = useId()
  // Drawn again each minute, as a page may be left open: the time it was read then says its day, and a course ends.
  const [, setMinute] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setMinute(minute => minute + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const { button, retry } = useRetryOnce(foundTarget(() => document.getElementById(titleId)))

  /** Reads the summary; one already shown stays while it loads, and where it can't be read again but for a refusal. */
  async function load(first?: AbortSignal) {
    const current = ++reads.current
    setBusy(true)
    setProblem('')
    try {
      if (!first) await recheck.current()
      const at = new Date().toISOString()
      const summary = parseChartSummary(await staffApi.chartSummary(facilityId, patientId, first), patientId)
      if (current === reads.current) setRead({ summary, at })
    } catch (caught) {
      if (current !== reads.current) return
      if (isHidApiError(caught) && [401, 403, 404].includes(caught.status ?? 0)) setRead(null)
      setProblem(refusalText(caught, 'Please try again.'))
    } finally {
      if (current === reads.current) setBusy(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    setRead(null)
    void load(controller.signal)
    return () => { reads.current += 1; controller.abort() }
  }, [facilityId, patientId])

  return <Card>
    <CardHeader as="h2" titleId={titleId} title="Chart summary" description={ONLY_FROM_HERE} icon={ClipboardList}
      actions={read ? <>
        <span className="text-[13px] text-ink-2">{`Read at ${progressTime(read.at)}`}</span>
        <Button size="sm" icon={RotateCcw} aria-disabled={busy || undefined} aria-busy={busy || undefined}
          onClick={() => { if (!busy) void load() }}>{busy ? 'Refreshing…' : 'Refresh'}</Button>
      </> : undefined} />
    {read ? <>
      {problem ? <div className="border-b border-line px-5 py-3"><Alert intent="error" title={REFRESH_FAILED}>
        {`The chart below was read at ${progressTime(read.at)}. ${problem}`}
      </Alert></div> : null}
      <SummarySections summary={read.summary} child={(ageInYears(chart.facts.dateOfBirth) ?? 18) < 18} laboratory={ownDepartment('laboratory', chart.facilityName)}
        patient={patientWord(chart)} resultsForRole={chart.can('lab.result.released.read')} consultOpen={opens('consult') && chart.can('ehr.encounter.read')} vitalsOpen={opens('triage')} />
    </> : <div className={problem ? 'p-5' : undefined}>
      <PageState loading={busy} error={problem} hasData={false} what="the chart summary" onRetry={() => retry(() => load())} retryRef={button}>{null}</PageState>
    </div>}
  </Card>
}

function SummarySections({ summary, child, laboratory, patient, resultsForRole, consultOpen, vitalsOpen }: {
  summary: Summary
  /** Known to be under 18. */
  child: boolean
  /** This hospital's own laboratory by name (ownDepartment), which a lab request it received names, as the Orders card does. */
  laboratory: string
  /** The patient as the Orders card's words name them. */
  patient: string
  /** Whether the role may see the laboratory's released results. */
  resultsForRole: boolean
  /**
   * Whether Consultation opens here for this role (it needs ehr.encounter.read). The summary is shown to a role holding
   * any one of its reads (EHR-C4), so a lab or diagnosis-only role sees these rows without a link, as TriageRecord does.
   */
  consultOpen: boolean
  vitalsOpen: boolean
}) {
  const href = useWorkspaceHref()
  const back = fromPatient(href('open'))
  const { limits, medications } = summary
  // The EHR says 'permission' for any refusal of Lab's, one for this patient alone included: only the role's own is said as such.
  const recentResults: Summary['recentResults'] = resultsForRole && notForRole(summary.recentResults)
    ? { shown: false, message: LEFT_OUT_UNAVAILABLE } : summary.recentResults
  // Finished courses stay active until someone closes them, so an older medicine still taken may not be among the newest.
  const noneCurrent = medications.shown && medications.value.more
    ? `None of the newest ${limits.medications ?? medications.value.items.length} prescriptions is current. Older ones are not listed here. ${consultOpen ? 'Open a visit to see them, and ask' : 'Ask'} what the patient is taking.`
    : 'No current medicines prescribed at this facility. Ask what the patient is taking.'
  /** A row's link into Consultation, or none where Consultation does not open for this role. */
  const consult = (path: string) => consultOpen ? { to: href.to('consult', path), state: back } : {}
  const forRole: [string, Shown<unknown>][] = [['active problems', summary.problems], ['current medicines', medications],
    ['allergies', summary.allergies], ['latest vitals', summary.latestVitals], ['open lab requests', summary.openLabRequests],
    ['recent lab results', recentResults]]
  const hidden = forRole.filter(([, section]) => notForRole(section)).map(([title]) => title)
  const medicine = (item: Medication) => <li key={item.id}>
    <ListRow {...consult(orderPath(item.encounterId, 'pharmacy', item.id))} title={item.medicationDisplay}
      subtitle={lines([item.doseQuantity ? [decimalText(item.doseQuantity), item.doseUnit].filter(Boolean).join(' ') : '', routeLabel(item.routeCode) ?? '', item.frequency ?? '',
        courseWords(item.startsOn, item.endsOn, item.createdAt), item.length ? `for ${detailLines({ ...item.length })[0]?.value}` : '']
        .filter(Boolean).join(' · '), routeLine(item.orderRoute, patient))}
      trailing={<Trailing status={item.status} progress={ownProgressWords('pharmacy', item)} />} />
  </li>
  return <div className="divide-y divide-line">
    {hidden.length ? <p className="m-0 px-5 py-3 text-[13px] text-ink-3">{`Not shown for your role: ${hidden.join(', ')}.`}</p> : null}
    <Section title="Active problems" section={summary.problems} empty="No active problems recorded at this facility."
      more={list => newest(list, limits.problems, 'problems', consultOpen ? 'Open a visit to see all its diagnoses.' : null)}>
      {list => list.items.map(item => <li key={item.id}>
        <ListRow {...consult(item.encounterId)} title={item.display}
          subtitle={[statusWords(item.clinicalStatus), statusWords(item.verificationStatus), item.createdAt ? `Recorded ${formatDate(item.createdAt)}` : ''].filter(Boolean).join(' · ')} />
      </li>)}
    </Section>
    {medicineParts(medications).map(({ title, section }, at) => <Section key={title} title={title} section={section}
      note={at === 0 ? summary.progressNotes.medications : null} empty={noneCurrent}
      keep={list => list.items.map(item => routeState(item.orderRoute, patient)?.tone === 'warning')}
      more={at > 0 ? undefined : list => newest(list, limits.medications, 'prescriptions', consultOpen ? 'Open a visit to see all its prescriptions.' : null)}>
      {list => list.items.map(medicine)}
    </Section>)}
    {/* Shown by the Allergies card above; only a section left out is said here, where it would be. */}
    {summary.allergies.shown ? null : <Section title="Allergies" section={summary.allergies} empty="">{() => []}</Section>}
    <Section title="Latest vitals" section={summary.latestVitals} empty="No vitals recorded at this facility yet."
      note={child && summary.latestVitals.shown && summary.latestVitals.value.length ? NO_MARKS_FOR_A_CHILD : null}>
      {rows => [...rows.map(row => <li key={row.measure}>
        <ListRow to={vitalsOpen ? href.to('triage', recordKey(row.encounterId, row.vitalId)) : undefined} state={vitalsOpen ? back : undefined}
          title={<VitalTitle text={`${vitalLabel(row)}: ${vitalValue(row)}`} flag={child ? null : latestFlag(row)} />}
          subtitle={[formatWhen(row.recordedAt), row.corrected ? 'Corrected' : ''].filter(Boolean).join(' · ') || undefined} />
      </li>), ...(child ? [] : latestBmi(rows)).map(bmi => <li key="bmi">
        <ListRow to={vitalsOpen ? href.to('triage', recordKey(bmi.reading.encounterId, bmi.reading.vitalId)) : undefined} state={vitalsOpen ? back : undefined}
          title={`BMI: ${bmi.value} kg/m²`}
          subtitle={[formatWhen(bmi.reading.recordedAt), bmi.corrected ? 'Corrected' : '', 'Worked out from weight and height'].filter(Boolean).join(' · ')} />
      </li>)]}
    </Section>
    <Section title="Open lab requests" section={summary.openLabRequests} note={summary.progressNotes.openLabRequests} empty="No open lab requests from this facility."
      keep={list => list.items.map(item => routeState(item.orderRoute, patient)?.tone === 'warning' || labHasNoCopy(item))}
      more={list => newest(list, limits.openLabRequests, 'lab requests', consultOpen ? 'Open a visit to see all its lab requests.' : null)}>
      {list => list.items.map(item => <li key={item.id}>
        <ListRow {...consult(orderPath(item.encounterId, 'laboratory', item.id))} title={item.testDisplay}
          subtitle={lines(item.priority && item.priority !== 'routine' ? priorityLabel(item.priority) : null, routeLine(item.orderRoute, patient),
            whereNotKnown(item) ? `Where this was sent could not be loaded.${consultOpen ? ' Open the request to check.' : ''}` : null)}
          trailing={<Trailing status={item.status} label={orderStatusLabel('laboratory', item.status)}
            progress={ownProgressWords('laboratory', item, undefined, laboratory)} caution={labHasNoCopy(item)} />} />
      </li>)}
    </Section>
    <Section title="Recent lab results" section={recentResults} empty={`No results released by this facility’s laboratory yet. ${FROM_ANOTHER_LAB}`}
      keep={results => results.items.map(item => item.underCorrection || item.flag === 'critical_candidate' || !knownFlag(item.flag))}
      more={results => <>
        {/* EHR-C4: where Lab had more results than the summary reads, the newest may not be among these. */}
        {results.complete ? newest(results, limits.recentResults, 'results', 'Each lab request lists its own results.')
          : <p className="m-0">This patient has more lab results than the summary can read, so newer ones may be missing here. Each lab request lists its own results.</p>}
        <p className="m-0">{FROM_ANOTHER_LAB}</p>
      </>}>
      {results => results.items.map(item => <li key={item.id}>
        <ListRow {...(item.request ? consult(orderPath(item.request.encounterId, 'laboratory', item.request.id)) : {})} title={item.title}
          subtitle={resultLines(item)} />
      </li>)}
    </Section>
  </div>
}

const FROM_ANOTHER_LAB = 'A result from another laboratory is on its lab request.'

const notForRole = (section: Shown<unknown>) => !section.shown && section.message === LEFT_OUT_PERMISSION

/** The medicines apart by where their course stands: those current, then each later start under its day, then those that should have ended. */
function medicineParts(section: Summary['medications']): { title: string; section: Summary['medications'] }[] {
  if (!section.shown) return [{ title: 'Current medicines', section }]
  const { items, more } = section.value
  const part = (title: string, rows: readonly Medication[]) => ({ title, section: { shown: true as const, value: { items: rows, more } } })
  const later = items.filter(item => courseState(item) === 'later')
  const ended = items.filter(item => courseState(item) === 'ended')
  return [part('Current medicines', items.filter(item => courseState(item) === 'current')),
    ...[...new Set(later.map(item => item.startsOn))].sort().map(day => part(`Starts ${formatDate(day)}`, later.filter(item => item.startsOn === day))),
    ...(ended.length ? [part(COURSE_SHOULD_HAVE_ENDED, ended)] : [])]
}

/** A row's lines under its title, none where there is nothing to say. */
function lines(...said: ReactNode[]): ReactNode {
  const shown = said.filter(Boolean)
  return shown.length ? shown.map((line, at) => <span key={at} className="block">{line}</span>) : undefined
}

/** An order sent to another facility: where it went and where it stands, as the Orders card says it; nothing without a route. */
function routeState(value: unknown, patient: string) {
  const route = readOrderRoute(value)
  return route ? routeStatusText(route, patient) : null
}

function routeLine(value: unknown, patient: string): ReactNode {
  const state = routeState(value, patient)
  return state ? <span className={state.tone === 'warning' ? 'font-medium text-warn-ink' : undefined}>{state.text}</span> : null
}

/**
 * Whether nothing says where a lab request is: this hospital's laboratory shows no copy, and its route is left out, as the
 * EHR does for every row where it couldn't read them. Without a word it looks like one that is only waiting.
 */
const whereNotKnown = (item: LabRequest) => !labHasCopy(item) && readOrderRoute(item.orderRoute) === undefined

const knownFlag = (flag: string | null) => Object.hasOwn(FLAG_WORDS, flag ?? 'unknown')

/**
 * A result as the laboratory's results page shows it: its value with its unit and flag, its range, why it was corrected and
 * when it was released. One being corrected has no value here. A flag Lab may add later is said as flagged, never as its code. One not
 * set says so, and so does a number without a unit: beside rows marked High or Low, a row with no mark reads as normal.
 */
function resultLines(result: ReleasedResult): ReactNode {
  const released = result.recordedAt ? `Released ${formatWhen(result.recordedAt)}` : null
  if (result.underCorrection) return lines(<span className="font-medium text-warn-ink">{RESULT_BEING_CORRECTED}</span>, released)
  const value = result.value === null ? null : shortText(result.value)
  const flag = result.flag ?? 'unknown'
  return lines(
    <span className="inline-flex flex-wrap items-baseline gap-1.5">
      <Value value={value?.text} unit={result.unit ?? (result.numeric ? 'unit not recorded' : null)} flag={flagLevel(flag as LabAbnormalFlag)} lines />
      {knownFlag(flag) ? null : <Flag level="abnormal" text="Flagged" />}
      {flag === 'unknown' ? <span className="text-ink-3">Flag not set</span> : null}
    </span>,
    value?.cut ? <span className="font-medium text-ink-2">{RESULT_CUT}</span> : null,
    result.referenceRange ? `Reference range: ${result.referenceRange}` : null,
    result.corrected === null ? null : `Corrected${result.corrected ? `: ${result.corrected}` : ''}`,
    released,
  )
}

/**
 * One section: its rows, or, where the summary left it out, the contract's sentence in its place; nothing where the role may
 * not see it, which is said once for all. `note` is a sentence said above the rows (ORD-3 progress that could not be read);
 * `more` what is said under them; `keep` the rows never folded away.
 */
function Section<Shows>({ title, section, empty, note, more, keep, children }: {
  title: string
  section: Shown<Shows>
  empty: string
  note?: string | null
  more?: (value: Shows) => ReactNode
  keep?: (value: Shows) => readonly boolean[]
  children: (value: Shows) => readonly ReactNode[]
}) {
  if (notForRole(section)) return null
  const rows = section.shown ? children(section.value) : []
  const after = section.shown && rows.length > 0 && more ? more(section.value) : null
  return <section aria-label={title} className="py-1">
    <h3 className="m-0 px-5 pt-3 text-[13px] font-semibold text-ink">{title}</h3>
    {!section.shown ? <p className="m-0 px-5 py-3 text-[13px] text-ink-3">{section.message}</p>
      : <>
        {note ? <p className="m-0 px-5 pt-2 text-[13px] text-ink-3">{note}</p> : null}
        {rows.length === 0 ? <p className="m-0 px-5 py-3 text-[13px] text-ink-3">{empty}</p> : <Rows title={title} rows={rows} keep={keep?.(section.value)} />}
        {after ? <div className="flex flex-col gap-1 px-5 pb-3 text-[13px] text-ink-3">{after}</div> : null}
      </>}
  </section>
}

const FIRST_ROWS = 5

/** The first five rows, and any marked `keep`; the rest after "Show all (n)", with the focus on the first it adds. */
function Rows({ title, rows, keep }: { title: string; rows: readonly ReactNode[]; keep?: readonly boolean[] }) {
  const [all, setAll] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  const folded = rows.findIndex((_, at) => at >= FIRST_ROWS && !keep?.[at])
  const moveFocus = useRef(false)
  useLayoutEffect(() => {
    if (!all || !moveFocus.current) return
    moveFocus.current = false
    const row = list.current?.children[folded]
    const target = row?.querySelector<HTMLElement>('a') ?? row as HTMLElement | undefined
    if (target?.tagName === 'LI') target.tabIndex = -1
    target?.focus()
  }, [all, folded])
  return <>
    <ul ref={list} className="m-0 list-none divide-y divide-line p-0">{all ? rows : rows.filter((_, at) => at < FIRST_ROWS || keep?.[at])}</ul>
    {folded < 0 ? null : <div className="px-5 py-3">
      <Button size="sm" aria-expanded={all} onClick={() => { moveFocus.current = !all; setAll(!all) }}>
        {all ? 'Show less' : `Show all (${rows.length})`}{' '}<span className="sr-only">{title}</span>
      </Button>
    </div>}
  </>
}

/**
 * Under a list cut at the summary's limit, whether all its rows show or the first five: how many it holds, and where the
 * rest are (none where Consultation does not open for this role). Nothing when none were cut.
 */
function newest<Item>(list: ChartList<Item>, limit: number | undefined, what: string, rest: string | null): ReactNode {
  return list.more ? <p className="m-0">{[`Only the newest ${limit ?? list.items.length} ${what} are listed here.`, rest].filter(Boolean).join(' ')}</p> : null
}

/**
 * An order's status (in `label`'s words where it has its own, as an active lab request's "Ordered"), then where this
 * facility's own pharmacy or laboratory is with it (ORD-3), when there is something to say.
 */
function Trailing({ status, label, progress, caution = false }: { status: string; label?: string; progress: string | null; caution?: boolean }) {
  return <>
    {progress ? <span className={caution ? 'text-[12px] font-medium text-warn-ink' : 'text-[12px] text-ink-3'}>{progress}</span> : null}
    <Badge size="sm" tone={status === 'on_hold' ? 'warn' : 'neutral'}>{label ?? statusWords(status)}</Badge>
  </>
}

function vitalLabel(row: LatestVital): string {
  if (row.measure === 'bloodPressure') return 'Blood pressure'
  return VITAL_FIELDS.find(field => field.name === row.measure)?.label ?? 'Vital'
}

/** "94%", "70 kg", "37.5 °C": through the vitals screens' one formatter (vitalNumber), never padded. */
function vitalValue(row: LatestVital): string {
  if (typeof row.value !== 'number') return `${vitalNumber(row.value.systolicMmhg)}/${vitalNumber(row.value.diastolicMmhg)} mmHg`
  const unit = VITAL_FIELDS.find(field => field.name === row.measure)?.unit
  const value = vitalNumber(row.value)
  // A percentage is written against its number ("94%"), as the consultation's vitals line writes it.
  return !unit ? value : unit === '%' ? `${value}%` : `${value} ${unit}`
}

/** A latest value's flag outside the adult range, as the vitals entry flags it (ranges.ts); blood pressure by its worse number. */
function latestFlag(row: LatestVital): FlagLevel | null {
  if (typeof row.value !== 'number') {
    return worstFlag(vitalFlag('systolicMmhg', row.value.systolicMmhg), vitalFlag('diastolicMmhg', row.value.diastolicMmhg))
  }
  return row.measure === 'bloodPressure' ? null : vitalFlag(row.measure, row.value)
}

function VitalTitle({ text, flag }: { text: string; flag: FlagLevel | null }) {
  return <>{text}{flag ? <>{' '}<Flag level={flag} /></> : null}</>
}

/**
 * The BMI, as the vitals form works it out, from a latest weight and height taken in the same reading: one from two
 * readings (a child's height months ago) is not worked out. Corrected when either value is, as their rows say. None,
 * or one.
 */
function latestBmi(rows: readonly LatestVital[]): { value: string; reading: LatestVital; corrected: boolean }[] {
  const weight = rows.find(row => row.measure === 'weightKg')
  const height = rows.find(row => row.measure === 'heightCm')
  if (!weight || !height || weight.vitalId !== height.vitalId) return []
  const value = bodyMassIndex(weight.value, height.value)
  return value ? [{ value, reading: weight, corrected: weight.corrected || height.corrected }] : []
}
