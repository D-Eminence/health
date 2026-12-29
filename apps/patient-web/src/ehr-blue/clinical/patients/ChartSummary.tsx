import { isHidApiError } from '@hid/http'
import { formatTime, lagosDay, sameLagosDay } from '@hid/ui/display'
import { ClipboardList, RotateCcw } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Flag, PageState, Value, type FlagLevel } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, ListRow } from '../../../kasuwa/ui'
import { priorityLabel, routeLabel } from '../../../plainLabels'
import { foundTarget, useRetryOnce } from '../../../routes/actionFocus'
import { staffApi, type LabAbnormalFlag } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import { BEING_CORRECTED, LAB_CORRECTING, POSSIBLY_CRITICAL, criticalFirst } from '../../../staff/labRevisions'
import { routeStatusText } from '../../../staff/orderRoutes'
import { importedRecordsEnabled } from '../../../staff/stagingOnlyFeatures'
import { FLAG_WORDS, flagLevel } from '../../departments/laboratory/labText'
import { detailLines } from '../../prescriptionDetails'
import { orderPath } from '../consult/orders'
import { orderStatusLabel, ownDepartment, patientWord } from '../consult/orders/orders'
import { labHasCopy, labHasNoCopy, labIsCorrecting, ownProgressWords } from '../consult/orders/progress'
import { readOrderRoute } from '../consult/orders/words'
import { fromPatient } from '../parts/cameFrom'
import type { Chart } from '../parts/chart'
import { ageInYears, courseWords, decimalText, formatDate, formatWhen, statusWords } from '../parts/format'
import { useWorkspaceHref } from '../parts/Workspace'
import { recordKey } from '../triage/records'
import { vitalFlag, worstFlag } from '../triage/ranges'
import { VITAL_FIELDS, bodyMassIndex, vitalNumber } from '../triage/vitals'
import {
  LEFT_OUT_PERMISSION, LEFT_OUT_UNAVAILABLE, courseState, noEndRecorded, parseChartSummary, shortText, timeMayHavePassed, type ChartList,
  type ChartSummary as Summary, type FromMergedRecord, type ImportedRecords, type LabRequest, type LatestVital, type Medication, type RecentResults, type ReleasedResult, type ResultBeingCorrected, type Shown,
} from './chartSummary'

/** Where the chart summary's own Refresh could not read it again: the summary shown stays, and this stands right under its title. */
export const REFRESH_FAILED = 'Couldn’t refresh the chart summary'

/** Said whether or not there are rows: every list here is this facility's alone, and a list with one medicine looks complete too. */
export const ONLY_FROM_HERE = 'Only what this facility recorded, and only what your role may see. Ask the patient about anything from elsewhere, on paper or in an old Health ID.'

/** In a child's vitals: the marks and the BMI go by adults' ranges, and an unmarked value would read as a normal one. */
export const NO_MARKS_FOR_A_CHILD = 'High and Low aren’t marked for a child, and the BMI isn’t worked out: the ranges here are for adults.'

/** Lane D's words (29 Dec 2026) for a result being corrected, and for one whose released version was marked as an error. */
export const RESULT_BEING_CORRECTED = `${BEING_CORRECTED}. ${LAB_CORRECTING[0]} Check with the lab before you use it.`
export const RESULT_RELEASED_IN_ERROR = 'The lab has marked this result as an error and is preparing a new one. Don’t use the old one.'
/** The request or its visit was marked as entered in error after the laboratory released the result. */
export const REQUEST_IN_ERROR = 'The request or visit for this result was marked as entered in error. Check that it is this patient’s result before you use it.'
/** A row of a record merged into this patient's (ID-8b). Its page would say "Record not found", so it has no link. */
export const FROM_LINKED_RECORD = 'From a linked record of this patient'
/** The EHR's answer doesn't say whether a result is being corrected, and leaves such a one out of the others. */
export const CORRECTIONS_NOT_KNOWN = 'A result that the lab is correcting may be missing here. If one you expect isn’t listed, ask the lab.'

/** Under a text result of which only the start is shown. */
export const RESULT_CUT = 'Only the start is shown. Read all of it on its lab request.'
/** The same where its lab request doesn't open. */
export const RESULT_CUT_ASK = 'Only the start is shown. Ask the lab for all of it.'

export const TIME_PASSED = 'Prescribed time has passed'
const ASK_IF_TAKEN = 'Ask if the patient still takes it.'
const TIME_MAY_HAVE_PASSED = `Its prescribed time may have passed. ${ASK_IF_TAKEN}`
export const NOT_CHECKED_WITH_LAB = 'We couldn’t check every test with the laboratory, so some of these may already have results.'
const FINISHED_NOT_READ = 'Tests with results back could not be loaded just now.'
const OLDER_NOT_CHECKED = 'Older records were not checked.'
const PAPER_NOTES_NOT_READ = 'Notes from paper records could not be loaded just now.'
const PAPER_NOTES_NOT_FOR_ROLE = 'Notes from paper records aren’t shown for your role.'
/** The clinical lead's words (hid-system#486, 8198936261) for a dispensing at another pharmacy that nobody could check. */
const REVERSAL_NOT_CHECKED = 'We couldn’t check whether that was reversed since.'
const ASK_IF_THEY_HAVE_IT = 'Ask the patient whether they have this medicine.'
const NOT_ALL_RESULTS_READ = 'Not all lab results could be read, so newer ones may be missing here. Each lab request lists its own results.'

/** "at 08:34" today in Lagos, else "on 28 Dec at 08:34", with the year where that is over too. */
function readTime(at: string): string {
  const today = lagosDay()
  const day = formatDate(at)
  return `${lagosDay(at) === today ? '' : `on ${lagosDay(at).slice(0, 4) === today.slice(0, 4) ? day.slice(0, -5) : day} `}at ${formatTime(at)}`
}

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
        <span className="text-[13px] text-ink-2">{`Read ${readTime(read.at)}`}</span>
        <Button size="sm" icon={RotateCcw} aria-disabled={busy || undefined} aria-busy={busy || undefined}
          onClick={() => { if (!busy) void load() }}>{busy ? 'Refreshing…' : 'Refresh'}</Button>
      </> : undefined} />
    {read ? <>
      {problem ? <div className="border-b border-line px-5 py-3"><Alert intent="error" title={REFRESH_FAILED}>
        {`The chart below was read ${readTime(read.at)}. ${problem}`}
      </Alert></div> : null}
      <SummarySections summary={read.summary} child={(ageInYears(chart.facts.dateOfBirth) ?? 18) < 18} laboratory={ownDepartment('laboratory', chart.facilityName)}
        patient={patientWord(chart)} resultsForRole={chart.can('lab.result.released.read')} consultOpen={opens('consult') && chart.can('ehr.encounter.read')}
        oldRecordsForRole={chart.can('ehr.note.read')} vitalsOpen={opens('triage')} />
    </> : <div className={problem ? 'p-5' : undefined}>
      <PageState loading={busy} error={problem} hasData={false} what="the chart summary" onRetry={() => retry(() => load())} retryRef={button}>{null}</PageState>
    </div>}
  </Card>
}

function SummarySections({ summary, child, laboratory, patient, resultsForRole, consultOpen, oldRecordsForRole, vitalsOpen }: {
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
  /** Whether the role may read the old Health ID system's records. */
  oldRecordsForRole: boolean
  vitalsOpen: boolean
}) {
  const href = useWorkspaceHref()
  const back = fromPatient(href('open'))
  const { limits, medications, openLabRequests, importedRecords } = summary
  // The EHR says 'permission' for any refusal of Lab's, one for this patient alone included: only the role's own is said as such.
  const recentResults: Summary['recentResults'] = resultsForRole && notForRole(summary.recentResults)
    ? { shown: false, message: LEFT_OUT_UNAVAILABLE } : summary.recentResults
  // Without a number: those still running come first, so the ones listed aren't simply the newest.
  const noneCurrent = !medications.shown || (!medications.value.more && medications.value.items.length === 0)
    ? 'No current medicines prescribed at this facility. Ask what the patient is taking.'
    : !medications.value.more ? 'No prescription listed here is still within its prescribed time. Ask what the patient is taking.'
      : `No prescription listed here is still within its prescribed time, and older ones are not listed. ${consultOpen ? 'Open a visit to see them, and ask' : 'Ask'} what the patient is taking.`
  /** A link into Consultation, or none where Consultation does not open for this role. */
  const consult = (path: string) => consultOpen ? { to: href.to('consult', path), state: back } : {}
  /** Whether a row's page opens: one of a linked record would say that the record wasn't found. */
  const rowOpens = (row: FromMergedRecord) => consultOpen && !row.fromMergedRecord
  const rowLink = (row: FromMergedRecord, path: string) => rowOpens(row) ? consult(path) : {}
  const vitalLink = (row: LatestVital) => vitalsOpen && !row.fromMergedRecord ? { to: href.to('triage', recordKey(row.encounterId, row.vitalId)), state: back } : {}
  const forRole: [string, Shown<unknown>][] = [['active problems', summary.problems], ['current medicines', medications],
    ['allergies', summary.allergies], ['latest vitals', summary.latestVitals], ['open lab requests', openLabRequests],
    ['recent lab results', recentResults], ...(importedRecords ? [['older records', importedRecords] as [string, Shown<unknown>]] : [])]
  const hidden = forRole.filter(([, section]) => notForRole(section)).map(([title]) => title)
  const medicine = (item: Medication) => <li key={item.id}>
    <ListRow {...rowLink(item, orderPath(item.encounterId, 'pharmacy', item.id))} title={item.medicationDisplay}
      subtitle={lines(joined(item.doseQuantity ? [decimalText(item.doseQuantity), item.doseUnit].filter(Boolean).join(' ') : null, routeLabel(item.routeCode), item.frequency,
        courseWords(item.startsOn, item.endsOn, null)),
      joined(item.length ? `For ${lengthWords(item.length)}` : null, item.refills ? refillWords(item.refills) : null,
        item.createdAt ? `Written ${formatDate(item.createdAt)}` : null),
      item.instructions ? <span className="whitespace-pre-line">{item.instructions}</span> : null,
      courseNote(item), stateLine(medicineRoute(item, patient)),
      medicineSentUnknown(item) ? notLoaded('prescription', rowOpens(item)) : null, linkedRecord(item))}
      trailing={<Trailing status={item.status} progress={ownProgressWords('pharmacy', item)} caution={ownReversed(item)} />} />
  </li>
  const labRequest = (item: LabRequest, open: boolean) => <li key={item.id}>
    <ListRow {...rowLink(item, orderPath(item.encounterId, 'laboratory', item.id))} title={item.testDisplay}
      subtitle={lines(item.priority && item.priority !== 'routine' ? priorityLabel(item.priority) : null, stateLine(routeState(item.orderRoute, patient, open && rowOpens(item))),
        whereNotKnown(item) ? notLoaded('request', rowOpens(item)) : null, linkedRecord(item))}
      trailing={<Trailing status={item.status} label={orderStatusLabel('laboratory', item.status)}
        progress={ownProgressWords('laboratory', item, undefined, laboratory)} caution={labHasNoCopy(item) || labIsCorrecting(item)} />} />
  </li>
  const resultLink = (item: ReleasedResult | ResultBeingCorrected) => item.request && !requestCantOpen(item)
    ? consult(orderPath(item.request.encounterId, 'laboratory', item.request.id)) : {}
  const notAllRead = openLabRequests.shown && openLabRequests.value.allRead === false
    ? `Only the newest ${limits.labRequestsRead ? `${limits.labRequestsRead} ` : ''}requests were checked.${consultOpen ? ' Open a visit to see older ones.' : ''}` : null
  return <div className="divide-y divide-line">
    {hidden.length ? <p className="m-0 px-5 py-3 text-[13px] text-ink-3">{`Not shown for your role: ${hidden.join(', ')}.`}</p> : null}
    <Section title="Active problems" section={summary.problems} empty="No active problems recorded at this facility."
      more={list => newest(list, limits.problems, 'problems', consultOpen ? 'Open a visit to see all its diagnoses.' : null)}>
      {list => list.items.map(item => <li key={item.id}>
        <ListRow {...rowLink(item, item.encounterId)} title={item.display}
          subtitle={lines([statusWords(item.clinicalStatus), statusWords(item.verificationStatus), item.createdAt ? `Recorded ${formatDate(item.createdAt)}` : ''].filter(Boolean).join(' · '), linkedRecord(item))} />
      </li>)}
    </Section>
    {medicineParts(medications).map(({ title, section }, at) => <Section key={title} title={title} section={section}
      note={at === 0 ? summary.progressNotes.medications : null} empty={noneCurrent}
      first={at === 0 ? FIRST_CURRENT_MEDICINES : undefined}
      keep={list => list.items.map(item => medicineRoute(item, patient)?.tone === 'warning' || ownReversed(item) || onHold(item) || timeMayHavePassed(item))}
      more={at > 0 ? undefined : list => list.more
        ? <p className="m-0">{`Only ${limits.medications ?? (medications.shown ? medications.value.items.length : 0)} prescriptions are listed here. Older ones, long-term medicines included, may be missing.${consultOpen ? ' Open a visit to see all its prescriptions.' : ''}`}</p> : null}>
      {list => list.items.map(medicine)}
    </Section>)}
    {/* Shown by the Allergies card above; only a section left out is said here, where it would be. */}
    {summary.allergies.shown ? null : <Section title="Allergies" section={summary.allergies} empty="">{() => []}</Section>}
    <Section title="Latest vitals" section={summary.latestVitals} empty="No vitals recorded at this facility yet."
      note={child && summary.latestVitals.shown && summary.latestVitals.value.length ? NO_MARKS_FOR_A_CHILD : null}>
      {rows => [...rows.map(row => <li key={row.measure}>
        <ListRow {...vitalLink(row)}
          title={<VitalTitle text={`${vitalLabel(row)}: ${vitalValue(row)}`} flag={child ? null : latestFlag(row)} />}
          subtitle={lines([formatWhen(row.recordedAt), row.corrected ? 'Corrected' : ''].filter(Boolean).join(' · '), linkedRecord(row))} />
      </li>), ...(child ? [] : latestBmi(rows)).map(bmi => <li key="bmi">
        <ListRow {...vitalLink(bmi.reading)}
          title={`BMI: ${bmi.value} kg/m²`}
          subtitle={lines([formatWhen(bmi.reading.recordedAt), bmi.corrected ? 'Corrected' : '', 'Worked out from weight and height'].filter(Boolean).join(' · '), linkedRecord(bmi.reading))} />
      </li>)]}
    </Section>
    <Section title="Open lab requests" section={openLabRequests}
      note={openLabRequests.shown && openLabRequests.value.finishedKnown === false ? openLabRequests.value.items.length ? NOT_CHECKED_WITH_LAB : null
        : summary.progressNotes.openLabRequests}
      empty={openLabRequests.shown && openLabRequests.value.finishedKnown && openLabRequests.value.allRead && !openLabRequests.value.more ? 'No open lab requests from this facility.'
        : ['No open lab request is listed here, but there may be others.', notAllRead ?? (consultOpen ? 'Open a visit to check.' : null)].filter(Boolean).join(' ')}
      keep={list => list.items.map(item => routeState(item.orderRoute, patient)?.tone === 'warning' || labHasNoCopy(item) || labIsCorrecting(item))}
      more={list => list.more || notAllRead ? <>
        {newest(list, limits.openLabRequests, 'lab requests', consultOpen ? 'Open a visit to see all its lab requests.' : null)}
        {notAllRead ? <p className="m-0">{notAllRead}</p> : null}
      </> : null}
      below={({ finished, finishedKnown }) => finished === 'unread' ? <p className="m-0 border-t border-line px-5 py-3 text-[13px] text-ink-3">{FINISHED_NOT_READ}</p> : finished?.count ? <div className="border-t border-line pt-3">
        <p className="m-0 px-5 text-[13px] font-medium text-ink">{`Results are back for ${finishedKnown ? '' : 'at least '}${finished.count} ${finished.count === 1 ? 'test' : 'tests'}.`}</p>
        {finished.items.length ? <ul aria-label="Tests with results back" className="m-0 list-none divide-y divide-line p-0">{finished.items.map(item => labRequest(item, false))}</ul> : null}
        {finished.items.length && (finished.more || finished.count > finished.items.length)
          ? <p className="m-0 px-5 pb-3 text-[13px] text-ink-3">{`Only the newest ${finished.items.length} are listed here.${consultOpen ? ' Open a visit to see the others.' : ''}`}</p> : null}
      </div> : null}>
      {list => list.items.map(item => labRequest(item, true))}
    </Section>
    <Section title="Recent lab results" section={recentResults} empty={recentResults.shown ? noResults(recentResults.value) : ''}
      above={({ beingCorrected }) => beingCorrected?.items.length || beingCorrected?.more ? <div className="border-b border-line">
        <ul aria-label="Results being corrected" className="m-0 list-none divide-y divide-line p-0">{beingCorrected.items.map(item => <li key={item.id}>
          <ListRow {...resultLink(item)} title={item.title} subtitle={correctionLines(item)} />
        </li>)}</ul>
        {beingCorrected.more ? <p className="m-0 px-5 pb-3 text-[13px] text-ink-3">More results are being corrected than are listed here. Each lab request lists its own results.</p> : null}
      </div> : null}
      keep={results => criticalFirst(results.items, flagOf).map(neverFolded)}
      more={results => <>
        {results.complete === false ? <p className="m-0">{NOT_ALL_RESULTS_READ}</p> : newest(results, limits.recentResults, 'results', 'Each lab request lists its own results.')}
        {results.beingCorrected ? null : <p className="m-0">{CORRECTIONS_NOT_KNOWN}</p>}
        <p className="m-0">{FROM_ANOTHER_LAB}</p>
      </>}>
      {results => criticalFirst(results.items, flagOf).map(item => <li key={item.id}>
        <ListRow {...resultLink(item)} title={item.title} subtitle={resultLines(item, consultOpen && !requestCantOpen(item))} />
      </li>)}
    </Section>
    <OlderRecords section={importedRecords} notesNotForRole={summary.paperNotesNotForRole} forRole={oldRecordsForRole}
      link={oldRecordsForRole && importedRecordsEnabled() ? consult('') : {}} />
  </div>
}

const FROM_ANOTHER_LAB = 'A result from another laboratory is on its lab request.'

const notForRole = (section: Shown<unknown>) => !section.shown && section.message === LEFT_OUT_PERMISSION

/** What is said where no result is listed. Never that none was released: one that was withdrawn since leaves no trace in the answer. */
function noResults({ complete, beingCorrected }: RecentResults): string {
  const said = beingCorrected === null ? `${complete === false ? NOT_ALL_RESULTS_READ : 'No result is listed here.'} ${CORRECTIONS_NOT_KNOWN}` : complete === false ? NOT_ALL_RESULTS_READ
    : beingCorrected.items.length || beingCorrected.more ? '' : complete ? 'No released lab result to show from this facility’s laboratory.' : 'No result is listed here.'
  return [said, FROM_ANOTHER_LAB].filter(Boolean).join(' ')
}

/**
 * Old Health ID records and the notes made from paper, only where there are any or they aren't known: this count leaves out uploads and what was read from paper.
 * An answer that says nothing of them says so to a role that may read them (`forRole`). `link` opens the chart only where it lists them, so elsewhere the patient is asked.
 */
function OlderRecords({ section, notesNotForRole, forRole, link }: { section: Shown<ImportedRecords> | null; notesNotForRole: boolean; forRole: boolean; link: { to?: string; state?: unknown } }) {
  if (!section?.shown) {
    const notChecked = section === null && forRole
      ? [<li key="old"><ListRow {...link} title={`${OLDER_NOT_CHECKED} ${link.to ? 'Open the chart to see if there are any.' : 'Ask the patient about past illnesses, medicines and allergies.'}`} /></li>] : []
    if (!notesNotForRole) return section || notChecked.length ? <Section title="Older records" section={section ?? { shown: true, value: null }} empty="">{() => notChecked}</Section> : null
    return <Section title="Older records" section={{ shown: true, value: null }} note={section && !notForRole(section) ? section.message : null} empty="">
      {() => [...notChecked, <li key="paper"><ListRow title={PAPER_NOTES_NOT_FOR_ROLE} /></li>]}
    </Section>
  }
  const { count, more, newestAt, paperNotes } = section.value
  const { signed, unsigned } = paperNotes ?? { signed: 0, unsigned: 0 }
  const paper = notesNotForRole ? PAPER_NOTES_NOT_FOR_ROLE : paperNotes === null ? PAPER_NOTES_NOT_READ : [signed ? `${signed} signed ${signed === 1 ? 'note' : 'notes'} from paper records.` : '',
    !unsigned ? '' : `${unsigned}${signed ? '' : ` ${unsigned === 1 ? 'note' : 'notes'} from paper records`} ${unsigned === 1 ? 'isn’t signed yet: check it' : 'aren’t signed yet: check them'} against the paper.`]
    .filter(Boolean).join(' ')
  const rows = [
    ...(count ? [<li key="old"><ListRow {...link} title={`${more ? 'More than ' : ''}${count} ${count === 1 ? 'record' : 'records'} from the old Health ID system${newestAt ? `, newest ${formatDate(newestAt)}` : ''}.`} /></li>] : []),
    ...(paper ? [<li key="paper"><ListRow title={paper} /></li>] : []),
  ]
  return rows.length ? <Section title="Older records" section={section} empty="">{() => rows}</Section> : null
}

/** The medicines apart by where they stand: those current, those not started, then those whose prescribed time has passed. */
function medicineParts(section: Summary['medications']): { title: string; section: Summary['medications'] }[] {
  if (!section.shown) return [{ title: 'Current medicines', section }]
  const { items, more } = section.value
  const part = (title: string, state: ReturnType<typeof courseState>) => {
    const rows = items.filter(item => courseState(item) === state)
    return state === 'current' || rows.length ? [{ title, section: { shown: true as const, value: { items: rows, more } } }] : []
  }
  return [...part('Current medicines', 'current'), ...part('Not started yet', 'later'), ...part(TIME_PASSED, 'passed')]
}

const lengthWords = (length: NonNullable<Medication['length']>) => detailLines({ ...length })[0]?.value
const refillWords = (refills: number) => `${refills} ${refills === 1 ? 'refill' : 'refills'}`

const onHold = (item: Medication) => item.status === 'on_hold'

/**
 * A medicine whose length may be over, but not its end date: both are said, as they disagree. It only may be over: it is
 * counted from the day it was written or starts, and it may have been given, or refilled, later.
 */
function mayHavePassedWords({ endsOn, length, refills }: Medication): string {
  if (length === null || endsOn === null || lagosDay(endsOn) < lagosDay()) return TIME_MAY_HAVE_PASSED
  return `Its length (${lengthWords(length)}${refills ? ` and ${refillWords(refills)}` : ''}) may be over, but its end date isn’t. ${ASK_IF_TAKEN}`
}

/**
 * Lane D's words (29 Dec 2026) for a medicine that isn't started, whose prescribed time has or may have passed, or that has no
 * end. One on hold isn't being taken, so nothing is guessed of its time.
 */
function courseNote(item: Medication): ReactNode {
  const state = courseState(item)
  const said = state === 'later' ? `Starts ${formatDate(item.startsOn)}. Not started yet.`
    : state === 'passed' ? [`${item.length ? `Prescribed for ${lengthWords(item.length)}; that time` : item.endsOn ? `Prescribed until ${formatDate(item.endsOn)}; that time` : 'Its prescribed time'} has passed.`,
      ASK_IF_TAKEN, item.countedFrom === 'prescribed' ? 'Counted from the day it was prescribed.' : ''].filter(Boolean).join(' ')
      : onHold(item) ? null : timeMayHavePassed(item) ? mayHavePassedWords(item) : noEndRecorded(item) ? 'No end date recorded. Check whether the patient still takes it.' : null
  return said ? <span className="font-medium text-warn-ink">{said}</span> : null
}

/** This hospital's pharmacy took back what it dispensed. What another pharmacy took back, didn't give or can't is its route's warning (medicineRoute). */
const ownReversed = (item: Medication) => item.ownProgress?.status === 'dispensing_reversed'

/** Whether nothing says where a prescription is: this hospital's pharmacy doesn't show that it has it, and its route could not be read. */
const medicineSentUnknown = (item: Medication) => readOrderRoute(item.orderRoute) === undefined
  && !['received', 'accepted', 'dispensed', 'dispensing_reversed', 'withdrawn'].includes(item.ownProgress?.status ?? '')

const notLoaded = (what: 'prescription' | 'request', opens: boolean) => `Where this was sent could not be loaded.${opens ? ` Open the ${what} to check.` : ''}`

const joined = (...said: (string | null)[]) => said.filter(Boolean).join(' · ')

/** A row's lines under its title, none where there is nothing to say. */
function lines(...said: ReactNode[]): ReactNode {
  const shown = said.filter(Boolean)
  return shown.length ? shown.map((line, at) => <span key={at} className="block">{line}</span>) : undefined
}

/**
 * An order sent to another facility: where it went and where it stands, as the Orders card says it; nothing without a route.
 * A lab request still open says what to do (`check`, where the role can open it): the other laboratory may have marked all its results as errors.
 */
function routeState(value: unknown, patient: string, check = false) {
  const route = readOrderRoute(value)
  if (!route) return null
  const state = routeStatusText(route, patient)
  return check && route.effectiveState === 'completed' && state.tone !== 'warning' ? { ...state, text: `${state.text} Open the request to check them.` } : state
}

/**
 * The same of a medicine. One that the other pharmacy took back is never said as dispensed, though its route still says so, and
 * one that nobody could check is never said as dispensed alone. A warning of the route itself stays, as that it was given to
 * someone else. The patient may be without it, unless this hospital's own pharmacy dispensed it.
 */
function medicineRoute(item: Medication, patient: string): ReturnType<typeof routeState> {
  const state = routeState(item.orderRoute, patient)
  if (item.routeDispensingReversed === false || state?.tone === 'warning') return state
  const route = readOrderRoute(item.orderRoute)
  const pharmacy = route?.receivingFacility.name?.trim()
  const dispensedHere = item.ownProgress?.status === 'dispensed'
  // Without its name, never "the pharmacy": that reads as this hospital's own.
  if (item.routeDispensingReversed === null) {
    // Only in place of "Dispensed by": a route that says something else claims no dispensing.
    if (route !== undefined && route?.effectiveState !== 'completed') return state
    const dispensed = `${pharmacy && state ? state.text : 'Dispensed at another pharmacy.'} ${REVERSAL_NOT_CHECKED}`
    return { tone: 'warning', text: dispensedHere ? dispensed : `${dispensed} ${ASK_IF_THEY_HAVE_IT}` }
  }
  const reversed = pharmacy ? `Dispensing reversed. Contact ${pharmacy}.` : 'Dispensing reversed at another pharmacy. Contact that pharmacy.'
  return { tone: 'warning', text: dispensedHere ? reversed : `${reversed} The patient may not have this medicine.` }
}

function stateLine(state: ReturnType<typeof routeState>): ReactNode {
  return state ? <span className={state.tone === 'warning' ? 'font-medium text-warn-ink' : undefined}>{state.text}</span> : null
}

/**
 * Whether nothing says where a lab request is: this hospital's laboratory shows no copy, and its route is left out, as the
 * EHR does for every row where it couldn't read them. Without a word it looks like one that is only waiting.
 */
const whereNotKnown = (item: LabRequest) => !labHasCopy(item) && readOrderRoute(item.orderRoute) === undefined

const flagOf = (result: ReleasedResult) => result.flag
const knownFlag = (flag: string) => Object.hasOwn(FLAG_WORDS, flag)
const noUnit = (result: ReleasedResult) => result.numeric && result.unit === null
const neverFolded = (result: ReleasedResult) => result.requestInError || !result.flag || ['unknown', 'critical_candidate'].includes(result.flag) || !knownFlag(result.flag) || noUnit(result)

const linkedRecord = (row: FromMergedRecord) => row.fromMergedRecord ? FROM_LINKED_RECORD : null
/** Whether a result's lab request can't be opened, whatever the role: it or its visit is in error, or it is a linked record's. */
const requestCantOpen = (result: ReleasedResult | ResultBeingCorrected) => result.requestInError || result.fromMergedRecord
const inErrorLine = (result: ReleasedResult | ResultBeingCorrected) => result.requestInError ? <span className="font-medium text-warn-ink">{REQUEST_IN_ERROR}</span> : null

function correctionLines(result: ResultBeingCorrected): ReactNode {
  return lines(inErrorLine(result), <span className="font-medium text-warn-ink">{result.releasedInError ? RESULT_RELEASED_IN_ERROR : RESULT_BEING_CORRECTED}</span>, sampleTaken(result), releasedOn(result.recordedAt), linkedRecord(result))
}

const releasedOn = (at: string | null) => at ? `Released ${formatWhen(at)}` : null
/** The day the sample was taken, unless it was released the same day: an old one corrected today stands first, and would read as today's. */
const sampleTaken = ({ sampleAt, recordedAt }: Pick<ReleasedResult, 'sampleAt' | 'recordedAt'>) => sampleAt === undefined ? null
  : sampleAt === null ? 'Sample date not recorded' : sameLagosDay(sampleAt, recordedAt) ? null : `Sample taken ${formatDate(sampleAt)}`

/**
 * A result as the laboratory's results page shows it: its value with its unit and flag, its range, why it was corrected, when
 * its sample was taken and when it was released. A flag Lab may add later is said as flagged, never as its code. One not set says so, and so does a
 * number without a unit: beside rows marked High or Low, a row with no mark reads as normal. Where its lab request doesn't open
 * (`requestOpens`), the lab is who to ask; the row itself opens only where the answer names that request too.
 */
function resultLines(result: ReleasedResult, requestOpens: boolean): ReactNode {
  const value = result.value === null ? null : shortText(result.value)
  const flag = result.flag ?? 'unknown'
  return lines(
    inErrorLine(result),
    <span className="inline-flex flex-wrap items-baseline gap-1.5">
      <Value value={value?.text} unit={noUnit(result) ? 'unit not recorded' : result.unit} flag={flagLevel(flag as LabAbnormalFlag)}
        flagText={flag === 'critical_candidate' ? POSSIBLY_CRITICAL : undefined} lines />
      {knownFlag(flag) ? null : <Flag level="abnormal" text={requestOpens && result.request ? 'Flagged. Open the result.' : 'Flagged. Ask the lab.'} />}
      {flag === 'unknown' ? <span className="text-ink-3">Flag not set</span> : null}
    </span>,
    value?.cut ? <span className="font-medium text-ink-2">{requestOpens ? RESULT_CUT : RESULT_CUT_ASK}</span> : null,
    result.referenceRange ? `Reference range: ${result.referenceRange}` : null,
    result.corrected === null ? null : `Corrected${result.corrected ? `: ${result.corrected}` : ''}`,
    sampleTaken(result),
    releasedOn(result.recordedAt),
    linkedRecord(result),
  )
}

/**
 * One section: its rows, or, where the summary left it out, the contract's sentence in its place; nothing where the role may
 * not see it, which is said once for all. `note` is a sentence said above the rows (ORD-3 progress that could not be read);
 * `more` what is said under them; `first` how many rows show at first; `keep` the rows never folded away; `above`
 * and `below` what stands apart from the rows, also where there are none.
 */
function Section<Shows>({ title, section, empty, note, more, first, keep, above, below, children }: {
  title: string
  section: Shown<Shows>
  empty: string
  note?: string | null
  more?: (value: Shows) => ReactNode
  first?: number
  keep?: (value: Shows) => readonly boolean[]
  above?: (value: Shows) => ReactNode
  below?: (value: Shows) => ReactNode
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
        {above?.(section.value)}
        {rows.length === 0 ? <p className="m-0 px-5 py-3 text-[13px] text-ink-3">{empty}</p> : <Rows title={title} rows={rows} first={first} keep={keep?.(section.value)} />}
        {after ? <div className="flex flex-col gap-1 px-5 pb-3 text-[13px] text-ink-3">{after}</div> : null}
        {below?.(section.value)}
      </>}
  </section>
}

const FIRST_ROWS = 5
/** What a patient takes now is read as one list: five would hide most of a long one. */
const FIRST_CURRENT_MEDICINES = 20

/** The `first` rows, and any marked `keep`; the rest after "Show all (n)", with the focus on the first it adds. */
function Rows({ title, rows, first = FIRST_ROWS, keep }: { title: string; rows: readonly ReactNode[]; first?: number; keep?: readonly boolean[] }) {
  const [all, setAll] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  const folded = rows.findIndex((_, at) => at >= first && !keep?.[at])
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
    <ul ref={list} className="m-0 list-none divide-y divide-line p-0">{all ? rows : rows.filter((_, at) => at < first || keep?.[at])}</ul>
    {folded < 0 ? null : <div className="px-5 py-3">
      <Button size="sm" aria-expanded={all} onClick={() => { moveFocus.current = !all; setAll(!all) }}>
        {all ? 'Show less' : `Show all (${rows.length})`}{' '}<span className="sr-only">{title}</span>
      </Button>
    </div>}
  </>
}

/**
 * Under a list cut at the summary's limit, whether all its rows show or only the first: how many it holds, and where the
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
