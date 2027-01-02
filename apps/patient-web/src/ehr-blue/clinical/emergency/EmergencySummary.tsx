import { formatDate, formatTime } from '@hid/ui/display'
import { AlertTriangle, RotateCcw, Siren, UserSearch } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { FormPage, LoadingRows, PatientBanner, Value } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, EmptyState, type Tone } from '../../../kasuwa/ui'
import { usesNovuBackend } from '../../../backendContract'
import { fileTypeLabel, routeLabel, visitClassLabel } from '../../../plainLabels'
import { staffApi, type EmergencyRecords, type EmergencySection } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import { priorityLabel } from '../../../staff/orderRoutes'
import { selfServiceReview } from '../../../staff/staffAccess'
import {
  NOTHING_REPORTED, OLD_HEALTH_ID_SOURCE, RecordedAllergyFacts, RecordedHeading, ReportedHeading, oldRecordUpdated, profileUpdated,
} from '../patients/AllergiesCard'
import { oldVitalsLine } from '../nursing/observations'
import { ChartGate, EMERGENCY_REDIRECTED, isEmergencyRedirect, readEndsAccess, type Chart } from '../parts/chart'
import { formatWhen } from '../parts/format'
import { codeText, MoreDetails } from '../parts/MoreDetails'
import { useClinical, useWorkspaceHref } from '../parts/Workspace'
import { EmergencyBoardArrival } from '../../departments/emergency/EmergencyBoardArrival'
import { ACCESS_CLOSED, CLOSE_FAILED, CLOSE_GRANT, CLOSE_REASON, actionUnavailable } from './access'
import { emergencyAllergies, type EmergencyAllergies } from './emergencyAllergies'
import { ReleasedResults } from './ReleasedResults'
import { plainErrorText } from '@hid/http'

/** Today's emergency summary wording (Clinical.tsx EmergencySummary), word for word. */
export const SUMMARY_EYEBROW = 'Emergency summary'
export const SUMMARY_LEDE = 'View only. This facility’s finished visits, signed notes, diagnoses, prescriptions, lab tests and documents that your role may see. Every opening is recorded.'
export const VITALS_NOTICE = 'Vital signs aren’t shown here: a recorded value may have been corrected since.'
/** Before any medicine, wherever the allergies can't be shown or the patient's own list is empty (Ola, W5). */
export const ASK_ABOUT_ALLERGIES = 'Ask the patient, or the person with them, about allergies before giving any medicine.'
/**
 * The emergency read carries no allergies (an EHR before hid-system#218 at 7fbb04aa), or carries some that can't be
 * read: said plainly, so the summary's silence is never read as "no allergies".
 */
export const EMERGENCY_ALLERGIES_NOT_SHOWN = `Allergies can’t be shown here. ${ASK_ABOUT_ALLERGIES}`
/** The emergency read's recorded list is empty: no clinician recorded one, which is not "no allergies". */
export const NO_RECORDED_ALLERGIES = 'No allergies recorded by clinicians.'
/** Where the patient's own words come from, as the EHR says it. */
export const PATIENT_REPORTED_SOURCE = 'Entered by the patient in their Health ID portal, not checked by a clinician.'
export const SUMMARY_FAILED = 'Please try again.'
export const LOADING_SUMMARY = 'Loading emergency summary'

// What EHR's emergency summary sends of each section at most (Clinical.tsx EMERGENCY_CAPS).
const EMERGENCY_CAPS = { encounters: 50, notes: 50, diagnoses: 100, prescriptions: 100, labRequests: 100, documents: 100 } as const

// Prescription and lab request statuses (EHR OrderStatus), what is current first, each with today's tone
// (Clinical.tsx:1006-1013 ORDER_STATUSES).
const ORDER_STATUSES: Readonly<Record<string, { readonly label: string; readonly tone: Tone; readonly rank: number }>> = {
  active: { label: 'Active', tone: 'success', rank: 0 },
  on_hold: { label: 'On hold', tone: 'warn', rank: 1 },
  draft: { label: 'Draft', tone: 'info', rank: 2 },
  completed: { label: 'Completed', tone: 'neutral', rank: 3 },
  cancelled: { label: 'Cancelled', tone: 'neutral', rank: 4 },
  entered_in_error: { label: 'Entered in error', tone: 'danger', rank: 5 },
}

/**
 * A prescription's codes under More details (owner decision 33.4): the route code when its plain words lead the line
 * ("by mouth" for PO), and the medicine's code when its name leads. Nothing when no code would add anything.
 */
function PrescriptionCodes({ item }: { item: EmergencyRecords['prescriptions'][number] }) {
  const route = item.routeCode?.trim() ?? ''
  const routeCode = route && routeLabel(route) && route.toLowerCase() !== routeLabel(route) ? route : ''
  const medicine = item.medicationDisplay?.trim() ? codeText(item.medicationCodeSystem, item.medicationCode) : ''
  if (!routeCode && !medicine) return null
  return (
    <MoreDetails about={item.medicationDisplay}>
      {routeCode ? <span>Route code: {routeCode}</span> : null}
      {medicine ? <span>Medicine code: {medicine}</span> : null}
    </MoreDetails>
  )
}

function orderRank(status: string) { return ORDER_STATUSES[status]?.rank ?? 3 }

function diagnosisRank(item: EmergencyRecords['diagnoses'][number]) {
  if (item.verificationStatus === 'entered_in_error') return 3
  if (item.verificationStatus === 'refuted') return 2
  return ['inactive', 'remission', 'resolved'].includes(item.clinicalStatus) ? 1 : 0
}

/** The entries in `rank` order; EHR's own order, newest first, within a rank. */
function currentFirst<T>(items: readonly T[], rank: (item: T) => number): T[] {
  return [...items].sort((first, second) => rank(first) - rank(second))
}

const DAY_MS = 86_400_000

/** A prescription's start or end day: the day whose UTC midnight is nearest (Clinical.tsx calendarDay). */
function calendarDay(value: string) {
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  const instant = plain ? Date.UTC(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3])) : Date.parse(value)
  return Number.isNaN(instant) ? value : formatDate(new Date(Math.round(instant / DAY_MS) * DAY_MS).toISOString().slice(0, 10), value)
}

/** A file size in KB or MB. */
function fileSize(value: number | string | null | undefined): string {
  const count = value == null || value === '' ? NaN : Number(value)
  if (!Number.isFinite(count) || count < 0) return 'Size not known'
  return count >= 1024 * 1024 ? `${(count / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.ceil(count / 1024)).toLocaleString()} KB`
}

/** A file type in words ("JPEG image", "PDF document"), else "File": never the media type. */
function fileKind(mediaType: string | null | undefined): string {
  return fileTypeLabel(mediaType)
}

const words = (value: string) => { const text = value.replaceAll('_', ' '); return text.charAt(0).toUpperCase() + text.slice(1) }

function ErrorBadge() {
  return <Badge size="sm" tone="danger" solid>Entered in error</Badge>
}

/** An order's status in today's tone (Clinical.tsx:1047-1050 OrderStatus); entered in error as every other here. */
function OrderStatus({ status }: { status: string }) {
  if (status === 'entered_in_error') return <ErrorBadge />
  const known = ORDER_STATUSES[status]
  return <Badge size="sm" tone={known?.tone ?? 'neutral'}>{known?.label ?? words(status)}</Badge>
}

/**
 * One section of the summary, as a design card. A section EHR withheld was not read for this reader, so its empty
 * array is never shown as "none"; one EHR reports as cut short says so; from an EHR that reports nothing, one that
 * reaches its cap may have more.
 */
function SummarySection<T extends { id: string }>({ title, items, cap, empty, note, render, withheld = false, truncated }: {
  title: string
  items: readonly T[] | undefined
  cap: number
  empty: string
  note?: ReactNode
  render: (item: T) => ReactNode
  withheld?: boolean
  truncated?: boolean
}) {
  const line = (text: string) => <p className="m-0 px-5 py-4 text-[0.8125rem] text-ink-3">{text}</p>
  if (withheld && (!Array.isArray(items) || items.length === 0)) {
    return <Card><CardHeader as="h2" title={title} />{line(`${title} aren’t shared with your role here.`)}</Card>
  }
  const shortened = Array.isArray(items) && (truncated ?? items.length >= cap)
  return (
    <Card>
      <CardHeader as="h2" title={title} description={Array.isArray(items) && items.length > 0 ? `${items.length}` : undefined} />
      {note ? <div className="border-b border-line px-5 py-3 text-[0.8125rem] text-ink-3">{note}</div> : null}
      {!Array.isArray(items) ? line(`${title} aren’t available in this summary.`)
        : items.length === 0 ? line(empty)
          : <ul className="m-0 list-none divide-y divide-line p-0">
              {items.map(item => <li key={item.id} className="flex flex-col gap-1 px-5 py-3.5 text-[0.8125rem] text-ink-2">{render(item)}</li>)}
            </ul>}
      {/* One EHR reports as cut short has older entries; from one that reports nothing, it may (Clinical.tsx:1070-1073). */}
      {shortened ? (
        <p className="m-0 border-t border-line px-5 py-3 text-[0.75rem] text-ink-3">
          {truncated === undefined ? `Only the ${cap} most recent are shown.` : `Only the ${cap} most recent are shown; older ones exist and are not shown.`}
        </p>
      ) : null}
    </Card>
  )
}

function Head({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">{children}</div>
}

function Text({ children }: { children: ReactNode }) {
  return <p className="m-0 whitespace-pre-wrap text-ink">{children}</p>
}

/**
 * The patient's allergies under emergency access (Ola, W5; hid-system#218 at 7fbb04aa), first: those clinicians recorded,
 * at this facility or another, in the EHR's order (most serious first, never sorted again here), then the patient's own
 * words, each labelled by its source with the chart card's headings and badges (RecordedHeading, ReportedHeading). The
 * date beside the patient's words is their health profile's (profileUpdated); words their old Health ID kept are labelled
 * as that, with the old record's date. Reading only: nothing here adds, marks or
 * reads anything; the allergy routes are direct care only. `allergies` null: the answer has none that can be shown, said
 * plainly, never as "none".
 */
function AllergiesSection({ allergies }: { allergies: EmergencyAllergies | null }) {
  const id = useId()
  const recordedId = `${id}-recorded`
  const reportedId = `${id}-reported`
  if (!allergies) {
    return (
      <Card>
        <CardHeader as="h2" title="Allergies" icon={AlertTriangle} iconTone="danger" />
        <div className="px-5 py-4"><Alert intent="warning" size="sm" live={false}>{EMERGENCY_ALLERGIES_NOT_SHOWN}</Alert></div>
      </Card>
    )
  }
  const { recorded, patientReported } = allergies
  return (
    <Card>
      <CardHeader as="h2" title="Allergies" icon={AlertTriangle} iconTone="danger" />
      <div className="flex flex-col gap-4 px-5 py-4">
        <section aria-labelledby={recordedId}>
          <RecordedHeading id={recordedId} />
          {recorded.length === 0
            ? <p className="m-0 mt-1 text-sm text-ink-3">{NO_RECORDED_ALLERGIES}</p>
            : <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
                {recorded.map(item => <li key={item.id} className="rounded-md border border-line px-3 py-2"><RecordedAllergyFacts item={item} /></li>)}
              </ul>}
        </section>
        <section aria-labelledby={reportedId}>
          <ReportedHeading id={reportedId} fromOldHealthId={patientReported.fromOldHealthId} />
          {patientReported.allergies ? <>
            <p className="m-0 mt-1 text-[0.75rem] text-ink-3">{patientReported.fromOldHealthId
              ? `${OLD_HEALTH_ID_SOURCE}${oldRecordUpdated(patientReported.updatedAt)}` : `${PATIENT_REPORTED_SOURCE}${profileUpdated(patientReported.updatedAt)}`}</p>
            <p className="m-0 mt-1 text-sm whitespace-pre-line text-ink [overflow-wrap:anywhere]">{patientReported.allergies}</p>
          </> : <p className="m-0 mt-1 text-sm text-ink-3">{NOTHING_REPORTED}</p>}
        </section>
        {!patientReported.allergies ? <p className="m-0 text-sm text-ink">{ASK_ABOUT_ALLERGIES}</p> : null}
      </div>
    </Card>
  )
}

/** The sections of one emergency summary. Reading only: no control here creates, changes, signs or sends anything. */
function Sections({ summary, facilityId, may }: { summary: EmergencyRecords; facilityId: string; may: (permission: string) => boolean }) {
  const sectionProps = (key: keyof typeof EMERGENCY_CAPS) => ({
    cap: summary.limits?.[key] ?? EMERGENCY_CAPS[key],
    withheld: summary.withheld?.includes(key) ?? false,
    truncated: summary.truncated ? summary.truncated[key] === true : undefined,
  })
  const released = (key: EmergencySection) => !summary.released || summary.released.includes(key)
  return (
    <>
      <AllergiesSection allergies={emergencyAllergies(summary)} />
      {released('vitals') ? <Alert intent="info" size="sm" live={false}>{VITALS_NOTICE}</Alert> : null}
      <SummarySection title="Finished visits" items={summary.encounters} {...sectionProps('encounters')}
        empty="No finished visits at this facility." render={item => <>
          <Head>{visitClassLabel(item.encounterType)}</Head>
          <span>{formatWhen(item.startedAt)}{item.endedAt ? ` to ${formatWhen(item.endedAt)}` : ''}</span>
        </>} />
      <SummarySection title="Signed notes" items={summary.notes} {...sectionProps('notes')}
        empty="No signed notes at this facility." render={item => <>
          <Head>{item.title}</Head>
          {/* The note's status says whether it was amended (Clinical.tsx:1130). */}
          <span>{words(item.noteType)} · {words(item.status)} · version {item.revisionNo}{item.signedAt ? ` · signed ${formatWhen(item.signedAt)}` : ''}</span>
          <Text>{item.content}</Text>
          {/* A nursing observation saved under the old "Vitals" category: a note, not vitals. */}
          {oldVitalsLine(item) ? <span className="text-[0.8125rem] text-ink-3">{oldVitalsLine(item)}</span> : null}
        </>} />
      {may('ehr.diagnosis.read') ? (
        <SummarySection title="Diagnoses" {...sectionProps('diagnoses')}
          items={Array.isArray(summary.diagnoses) ? currentFirst(summary.diagnoses, diagnosisRank) : undefined}
          empty="No diagnoses at this facility." render={item => <>
            <Head>
              {/* The plain name first; a diagnosis recorded with no name shows its code (it is all there is). */}
              {item.display?.trim() || codeText(item.codeSystem, item.code)}
              {item.verificationStatus === 'entered_in_error' ? <ErrorBadge /> : null}
              {item.verificationStatus === 'refuted' ? <Badge size="sm">Ruled out</Badge> : null}
            </Head>
            {item.verificationStatus === 'entered_in_error' ? <span className="font-medium text-danger-ink">Recorded in error: not a diagnosis of this patient.</span> : null}
            <span>{words(item.clinicalStatus)} · {words(item.verificationStatus)}</span>
            {/* The code with its code system, ICD-10 or SNOMED (Clinical.tsx:1141), under More details (owner decision 33.4). */}
            {item.display?.trim() && codeText(item.codeSystem, item.code) ? (
              <MoreDetails about={item.display}><span>Code: {codeText(item.codeSystem, item.code)}</span></MoreDetails>
            ) : null}
            {item.notes ? <Text>{item.notes}</Text> : null}
          </>} />
      ) : null}
      {may('ehr.prescription.read') ? (
        <SummarySection title="Prescriptions" {...sectionProps('prescriptions')}
          items={Array.isArray(summary.prescriptions) ? currentFirst(summary.prescriptions, item => orderRank(item.status)) : undefined}
          empty="No prescriptions at this facility." render={item => <>
            <Head>{item.medicationDisplay?.trim() || codeText(item.medicationCodeSystem, item.medicationCode)}<OrderStatus status={item.status} /></Head>
            {item.status === 'entered_in_error' ? <span className="font-medium text-danger-ink">Recorded in error: not a prescription for this patient.</span> : null}
            <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
              {/* A dose not recorded says so by name: "Not recorded" alone would not say what is missing. */}
              {item.doseQuantity == null || item.doseQuantity === '' ? <span className="text-ink-3">Dose not recorded</span>
                : <Value label="Dose" value={Number(item.doseQuantity)} unit={item.doseUnit} />}
              <span>· {routeLabel(item.routeCode) ?? (item.routeCode?.trim() ? `route ${item.routeCode.trim()}` : 'route not recorded')} · {item.frequency}</span>
            </span>
            <PrescriptionCodes item={item} />
            {item.instructions ? <Text>{item.instructions}</Text> : null}
            {item.startsOn || item.endsOn ? (
              <span>{[item.startsOn && `Starts ${calendarDay(item.startsOn)}`, item.endsOn && `Ends ${calendarDay(item.endsOn)}`].filter(Boolean).join(' · ')}</span>
            ) : null}
          </>} />
      ) : null}
      {may('ehr.lab-request.read') ? (
        <SummarySection title="Lab tests" {...sectionProps('labRequests')}
          items={Array.isArray(summary.labRequests) ? currentFirst(summary.labRequests, item => orderRank(item.status)) : undefined}
          empty="No lab tests at this facility." render={item => <>
            <Head>{item.testDisplay?.trim() || codeText(item.testCodeSystem, item.testCode)}<OrderStatus status={item.status} />{item.priority && item.priority !== 'routine' ? <Badge size="sm" tone="danger">{words(item.priority)}</Badge> : null}</Head>
            {item.status === 'entered_in_error' ? <span className="font-medium text-danger-ink">Recorded in error: not a test for this patient.</span> : null}
            {/* Its priority in words, routine too (Clinical.tsx:1158); the test's code with its code system under More details. */}
            <span>{item.priority ? `Priority: ${priorityLabel(item.priority)} · ` : ''}Asked for {formatWhen(item.createdAt)}</span>
            {item.testDisplay?.trim() && codeText(item.testCodeSystem, item.testCode) ? (
              <MoreDetails about={item.testDisplay}><span>Code: {codeText(item.testCodeSystem, item.testCode)}</span></MoreDetails>
            ) : null}
            {item.clinicalInformation ? <Text>{item.clinicalInformation}</Text> : null}
            {/* Lab allows a released-results read under an active emergency grant; a draft never reached Lab. */}
            {item.status !== 'draft' && may('lab.result.released.read') ? <ReleasedResults facilityId={facilityId} requestId={item.id} /> : null}
          </>} />
      ) : null}
      {may('ehr.document.read') ? (
        <SummarySection title="Documents" items={summary.documents} {...sectionProps('documents')}
          note={summary.released ? 'Listed only: documents can’t be opened here. Only files that passed the virus check are listed.'
            : 'Listed only: documents can’t be opened here, and they may not have been checked for viruses.'}
          empty="No documents at this facility." render={item => <>
            <Head>{item.fileName}</Head>
            <span>{fileKind(item.mediaType)} · {fileSize(item.sizeBytes)} · added {formatWhen(item.createdAt)}</span>
          </>} />
      ) : null}
    </>
  )
}

/**
 * The open emergency patient's view-only summary: today's re-check (an emergency lookup), then the emergency records.
 * The only actions are reading again, ending this clinician's own emergency access (at once, as today: nothing may
 * stand between a clinician and ending emergency access) and leaving.
 */
function Summary({ chart, onClosed }: { chart: Chart; onClosed: () => void }) {
  const { facility, permissions, setActivePatient } = useClinical()
  const href = useWorkspaceHref()
  const id = useId()
  // Taken here from the Consultation list (EncounterList's marker), not opened directly: said in one line.
  const redirected = isEmergencyRedirect(useLocation().state)
  const { facilityId, patientId } = chart
  const [summary, setSummary] = useState<EmergencyRecords | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [closeError, setCloseError] = useState('')
  const [ending, setEnding] = useState(false)
  // A close already on its way is not sent again by a second press.
  const closing = useRef(false)
  // The latest re-check, so a new function identity does not read the summary again.
  const verify = useRef(chart.verify)
  useLayoutEffect(() => { verify.current = chart.verify })
  // The latest chart: opened from an emergency search card (no Health ID to look up again), a refused read ends access.
  const latest = useRef(chart)
  useLayoutEffect(() => { latest.current = chart })

  useEffect(() => {
    let active = true
    setSummary(null)
    setLoading(true)
    setError('')
    verify.current()
      .then(() => staffApi.emergencyRecords(facilityId, patientId))
      .then(result => { if (active) setSummary(result) })
      .catch((caught: unknown) => {
        if (!active) return
        if (readEndsAccess(latest.current.patient, caught)) latest.current.endAccess()
        else setError(refusalText(caught, SUMMARY_FAILED))
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [facilityId, patientId, revision])

  const grantId = chart.patient.lookup.authorization.consentGrantId ?? null
  const administrator = usesNovuBackend() && permissions.includes('workforce.manage') ? selfServiceReview(facility) : null
  const closeUnavailable = actionUnavailable(CLOSE_GRANT, permissions, administrator)
  const closeUnavailableId = `${id}-close-unavailable`
  const expiresAt = chart.patient.lookup.authorization.expiresAt
  const expires = formatTime(expiresAt)

  async function closeGrant() {
    if (!grantId || closeUnavailable || closing.current) return
    closing.current = true
    setEnding(true)
    setCloseError('')
    try {
      await staffApi.closeGrant(facilityId, grantId, CLOSE_REASON)
    } catch (caught) {
      setCloseError(plainErrorText(caught, CLOSE_FAILED, { audience: 'facility' }))
      return
    } finally {
      closing.current = false
      setEnding(false)
    }
    setActivePatient(null)
    onClosed()
  }

  return (
    <>
      <PatientBanner name={chart.facts.name} hid={chart.facts.hid} dateOfBirth={chart.facts.dateOfBirth} sex={chart.facts.sex} sticky
        status={{ label: 'Emergency access', tone: 'danger' }} />
      {redirected ? <Alert intent="info" size="sm" live={false}>{EMERGENCY_REDIRECTED}</Alert> : null}
      <Card>
        <div className="flex flex-col gap-3 p-5">
          <p className="m-0 text-sm text-ink-2">{SUMMARY_LEDE}{expires ? ` Access ends at ${expires}.` : ''}</p>
          <div className="flex flex-wrap gap-2">
            {/* Busy, it stays focusable (aria-disabled, not disabled), so focus stays on it; a press while it reads does nothing. */}
            <Button icon={RotateCcw} aria-disabled={loading || undefined}
              onClick={() => { if (!loading) setRevision(value => value + 1) }}>Refresh</Button>
            {/* At once, as today: nothing may stand between a clinician and ending emergency access. */}
            {grantId ? <Button variant="danger" disabled={closeUnavailable !== null} aria-describedby={closeUnavailable ? closeUnavailableId : undefined}
              aria-disabled={ending || undefined} onClick={closeGrant}>End emergency access</Button> : null}
            {/* Find a patient opens only with identity.patient.read; any other role would land on Home. */}
            {permissions.includes('identity.patient.read')
              ? <Button variant="ghost" icon={UserSearch} to={href.to('patients')}>Find another patient</Button> : null}
          </div>
          {grantId && closeUnavailable ? <p id={closeUnavailableId} className="m-0 text-[0.8125rem] text-ink-3">{closeUnavailable}</p> : null}
          {/* Today's failure has no title of its own (Patients.tsx:246, 271). */}
          {closeError ? <Alert intent="error">{closeError}</Alert> : null}
        </div>
      </Card>
      {loading && !summary ? <Card><LoadingRows rows={3} label={LOADING_SUMMARY} /></Card> : null}
      {error ? <Alert intent="error" title="Couldn’t load the emergency summary"
        action={<Button size="sm" icon={RotateCcw} onClick={() => setRevision(value => value + 1)}>Try again</Button>}>{error}</Alert> : null}
      {summary ? <Sections summary={summary} facilityId={facilityId} may={permission => permissions.includes(permission)} /> : null}
    </>
  )
}

/** ChartGate's no-patient state, for a patient open in direct care: the emergency summary is for emergency access. */
function NoEmergencyPatient() {
  const href = useWorkspaceHref()
  return <EmptyState icon={Siren} title="No patient open with emergency access" description="Open one from Emergency access first."
    action={<Button to={href()}>Emergency access</Button>} />
}

/** emergency/summary: the read-only emergency summary of the patient open under emergency access. */
export function EmergencySummaryPage() {
  const href = useWorkspaceHref()
  const { permissions } = useClinical()
  const [closed, setClosed] = useState(0)
  const said = useRef<HTMLParagraphElement>(null)

  // Ending access removes the button that did it: focus goes to what the page now says, if it was lost.
  useLayoutEffect(() => {
    if (!closed) return
    const active = document.activeElement
    if (!active || active === document.body) said.current?.focus()
  }, [closed])

  return (
    <FormPage title="Emergency summary" back={{ to: href(), label: 'Back to emergency access' }} wide>
      <div role="status" className="empty:hidden">
        {closed ? <p ref={said} tabIndex={-1} className="m-0 rounded-lg bg-subtle px-4 py-3 text-sm text-ink outline-none">{ACCESS_CLOSED}</p> : null}
      </div>
      <ChartGate allowEmergency>
        {chart => chart.purpose === 'emergency'
          ? (
            <>
              <Summary key={chart.patientId} chart={chart} onClosed={() => setClosed(value => value + 1)} />
              <EmergencyBoardArrival facilityId={chart.facilityId} patientId={chart.patientId} permissions={permissions} />
            </>
          )
          : <NoEmergencyPatient />}
      </ChartGate>
    </FormPage>
  )
}
