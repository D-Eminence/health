import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatPhone } from '@hid/ui/display'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ChevronRight, FileText, Printer, RotateCcw, Search } from 'lucide-react'
import { FormPage, PageState, Value } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, EmptyState, Input, PageHeader } from '../../../kasuwa/ui'
import { staffApi, type LabExecution, type LabResultRevision, type LabWorkItem } from '../../../staff/api'
import type { WalkInRow } from '../../../staff/labWalkIns'
import { useFocusById } from '../../../staff/focus'
import { SAME_SCIENTIST, replacesReleased, sameScientistCheck } from '../../../staff/labRevisions'
import { isWithdrawn, withdrawnVersion } from '../../../staff/labWithdrawal'
import { LAB_WORK, refusedWorkText } from '../../../staff/refusedWork'
import { labCounterOpen } from '../commerce/served'
import { useTabReturn } from '../commerce/useTabReturn'
import { useDeptAccess } from '../parts/access'
import { countText, matchesSearch } from '../parts/format'
import { useFacilityRead } from '../parts/useFacilityRead'
import { personBanner, requestBanner } from './LabRequest'
import type { PrintJob } from '../../../print/printPaper'
import { useLabRecord } from './labRecord'
import { ResultSlip, usePrint, type SlipLine } from './labPrint'
import { correctionWaiting, flagLevel, LAB_RESULTS_HIDDEN, revisionText, stampText } from './labText'
import { useEveryMinute, useLasting } from './calls'
import { TO_THE_DOCTOR, TO_THE_LEAD } from './asFile'
import { NOT_NOW, whyNotHere } from './handOver'
import { WhoseSampleLink } from './MaySwapped'
import { HandOvers } from './HandOvers'
import { leftText, useTries } from './handOverTries'
import { useFocusBack, useFocusOnOpened } from './listFocus'
import { OlderItem, useOlderItem } from './olderItem'
import { findAll, FindRequest, RequestLink } from './RequestLinks'
import { useWalkInRequest } from './walkInRequest'
import { MAY_BE_SWAPPED } from './walkInRow'
import { CallNote, GiveResult, Said } from './GiveResult'
import { ageSex, listSaysStage, personOf, releasedAtOf, requestOf, stageOf, walkInOf, withdrawnItem } from './stage'

const RESULTS_HREF = '/provider/laboratory/results'

function openId(pathname: string): string | null {
  const match = /\/laboratory\/results\/([^/]+)\/?$/.exec(pathname)
  return match ? decodeURIComponent(match[1]!) : null
}

/** The version of a result that was released: what the patient and the doctor see. None of one that was withdrawn. */
function releasedOf(execution: LabExecution): LabResultRevision | null {
  const result = execution.result
  if (!result || result.currentReleasedVersion == null || isWithdrawn(result)) return null
  return result.revisions.find(revision => revision.version === result.currentReleasedVersion && !withdrawnVersion(revision)) ?? null
}

/**
 * Results (laboratory/results): the released results, searched by name, test or number; one opens below the list
 * (laboratory/results/:id) to print for the patient or, for a walk-in, to hand over on paper or as a file (GiveResult).
 */
export function Results() {
  const { facilityId, permissions, facility } = useDeptAccess()
  const canRead = permissions.includes('lab.work-item.read')
  const read = useFacilityRead(facilityId, canRead, useCallback((id: string) => staffApi.labWorkItems(id), []))
  const location = useLocation()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const id = openId(location.pathname)
  const items = (read.value?.items ?? []).filter(item => stageOf(item) === 'done' && !withdrawnItem(item) && !item.walkIn?.ended)
  // Today's work list sends no stage past the sample, so it can't say which results are released: then this list says so, not "none".
  const listsResults = (read.value?.items ?? []).some(listSaysStage)
  const listed = id ? read.value?.items.find(item => item.id === id) ?? null : null
  const older = useOlderItem(facilityId, id, read.value ? listed !== null : undefined, read.value)
  const chosen = listed ?? older.item
  useFocusBack(id, read.value, was => [`lab-result-${was}`, 'lab-results-title'])
  const waits = older.looking || older.error !== null
  const listBox = useRef<HTMLDivElement>(null)
  useFocusOnOpened(chosen?.id ?? (waits ? 'waits' : undefined), listBox)
  const stale = Boolean(id && read.value && !chosen && !waits)
  useLayoutEffect(() => { if (stale) navigate(RESULTS_HREF, { replace: true }) }, [stale, navigate])

  if (!facilityId || !canRead) return <div className="flex flex-col gap-5"><PageHeader title="Results" />
    <EmptyState icon={FileText} title="You can’t see lab results here" description={refusedWorkText(facility, permissions, LAB_WORK)} /></div>
  const shown = items.filter(item => {
    const person = personOf(item)
    return matchesSearch(search, [person.name, item.testName, item.accessionNumber, requestOf(item)?.number])
  }).sort((a, b) => Date.parse(releasedAtOf(b) ?? b.acceptedAt ?? '') - Date.parse(releasedAtOf(a) ?? a.acceptedAt ?? ''))

  return <div>
    {chosen ? <ResultView key={chosen.id} facilityId={facilityId} item={chosen} permissions={permissions} /> : null}
    {waits ? <OlderItem older={older} back={{ to: RESULTS_HREF, label: 'Back to results' }} /> : null}
    <div ref={listBox} hidden={Boolean(chosen) || waits} className="flex flex-col gap-5">
      <PageHeader title={<span id="lab-results-title" tabIndex={-1} className="outline-none">Results</span>}
        actions={<><Button icon={RotateCcw} loading={read.loading && read.value !== null} onClick={() => void read.refresh()}>Refresh</Button>
          <FindRequest facilityId={facilityId} typed={search}>Find a request</FindRequest></>} />
      <Input icon={Search} type="search" aria-label="Search results" placeholder="Name, test or number" value={search}
        onChange={event => setSearch(event.target.value)} className="@3xl:max-w-md" />
      <PageState loading={read.loading} error={read.error || null} hasData={read.value !== null} onRetry={() => void read.refresh()} what="results" rows={4}
        found={{ asked: search.trim(), words: countText(shown.length, 'result') }}
        empty={shown.length === 0 ? { icon: FileText, title: search.trim() ? 'Nothing matches' : listsResults ? 'No results released yet' : 'Results aren’t listed here yet',
          description: search.trim() ? 'Check the spelling.' : listsResults ? 'Results show here once they are checked and released.'
            : 'Open a request from the Work list to see its result and give it to the patient.',
          action: findAll(facilityId, search) } : null}>
        <ul aria-label="Released results" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
          {shown.map(item => {
            const person = personOf(item)
            const released = releasedAtOf(item)
            return <li key={item.id} className="min-w-0">
              <Link id={`lab-result-${item.id}`} to={`${RESULTS_HREF}/${encodeURIComponent(item.id)}`}
                className="flex min-h-11 items-center gap-3 rounded-xl bg-surface p-4 text-ink no-underline shadow-[var(--shadow-card)] ring-1 ring-line hover:bg-subtle">
                <span className="min-w-0 flex-1">
                  <span className="block text-title-3 text-ink break-words">{person.name}</span>
                  <span className="block text-caption text-ink-2">{ageSex(person)}</span>
                  <span className="mt-1 block text-[0.9375rem] font-medium text-ink break-words">{item.testName ?? 'Lab test'}</span>
                  {released ? <span className="block text-caption text-ink-3">Released {stampText(released)}</span> : null}
                </span>
                <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />
              </Link>
            </li>
          })}
        </ul>
      </PageState>
    </div>
  </div>
}

/** The released results among these tests, and whether they may be given out: not while one is being corrected. */
function givenOut(executions: readonly LabExecution[]) {
  const released = executions.flatMap(execution => { const revision = releasedOf(execution); return revision ? [{ execution, revision }] : [] })
  // A correction waiting to be checked: the released value shown is the one being corrected, so it is not given out.
  const correcting = executions.filter(execution => correctionWaiting(execution.result))
  const lines: SlipLine[] = released.map(({ execution, revision }) => ({
    key: execution.id, test: execution.test.name, value: revisionText(revision), text: revision.resultType === 'text', unit: revision.unit,
    range: revision.referenceRange, flag: revision.abnormalFlag, corrected: replacesReleased(execution.result!.revisions, revision),
  }))
  /** When the last of them was released: the paper's own time. */
  const at = released.map(({ revision }) => revision.releasedAt).filter((time): time is string => Boolean(time)).sort((one, other) => Date.parse(other) - Date.parse(one))[0]
  return { released, correcting, givable: released.length > 0 && correcting.length === 0, lines, at }
}
/** Why nothing of a walk-in's test may be given out now, as its row on the list says it, until the request itself is read. */
const heldBack = (row: WalkInRow): string => [
  row.ended ? 'This test was ended.' : '', row.swap ? MAY_BE_SWAPPED : '',
  row.notForAge ? 'Not for somebody under 18. Ask the clinical lead.' : '', row.checkAgain ? 'Sex or age changed. Save, check and release it again.' : '',
].filter(Boolean).join(' ')
/** What the result's own card says already, where it shows it. */
const SAID_BY_THE_RESULT: ReadonlySet<string> = new Set(['RESULT_NOT_RELEASED', 'RESULT_WITHDRAWN', 'CORRECTION_WAITING'])
/** How long Print waits for its read: in Safari the paper's own tab is in front meanwhile, and must not wait for ever. */
const READ_AGAIN_MS = 15_000

/**
 * One released result: its values, and the ways to give it to the patient. A walk-in's is given out through the server, which writes
 * it down and looks at it once more (GiveResult). Another's is read again before it is printed, as a paper lasts longer than a page
 * left open, and only what the page shows is printed: a result withdrawn, corrected or being corrected since is shown as it is now
 * instead.
 */
function ResultView({ facilityId, item, permissions }: { readonly facilityId: string; readonly item: LabWorkItem; readonly permissions: readonly string[] }) {
  const tries = useTries(item.id)
  const { facility } = useDeptAccess()
  const person = personOf(item)
  const record = useLabRecord(facilityId, item.accessionId, permissions.includes('lab.accession.read'), permissions.includes('lab.execution.read'))
  const shown = givenOut(record.executions)
  const { released, correcting } = shown
  // Walk-ins come with the laboratory's counter, which Health ID doesn't serve yet (commerce/served.ts). A hospital's order has its own pages.
  const walkIn = labCounterOpen(facilityId) ? walkInOf(item) : null
  const gives = permissions.includes('lab.result.share')
  const requestId = walkIn && gives ? walkIn.requestId : null
  /** The request itself: how to reach them, who may take it, and what the server says of giving it out. It stays while it can't be read again, and with it a press in doubt. */
  const request = useLasting(requestId, useWalkInRequest(facilityId, requestId))
  const reread = () => { if (requestId) request.reload() }
  useTabReturn(reread)
  useEveryMinute(reread)
  const test = request.data?.tests.find(({ workItemId }) => workItemId === item.id) ?? null
  const held = !walkIn ? '' : !request.data ? heldBack(walkIn) : !test ? NOT_NOW
    : SAID_BY_THE_RESULT.has(test.giveOut?.paper ?? '') && (correcting.length > 0 || released.length === 0) ? '' : whyNotHere(request.data, test, shown.lines, walkIn.call?.about === 'critical') ?? ''
  const notHere = held === TO_THE_DOCTOR || held === TO_THE_LEAD
  const doctor = held === TO_THE_DOCTOR ? request.data?.request.outside : null
  const given = walkIn && shown.givable && !held && gives && request.data && test ? { walkIn, request: request.data, test } : null
  const withdrawn = record.executions.filter(execution => execution.result && isWithdrawn(execution.result))
  const { print, start, notPrinted: lost, area } = usePrint()
  const focus = useFocusById()
  const [checking, setChecking] = useState(false)
  const [notGiven, setNotGiven] = useState<{ title: string; text: string } | null>(null)
  /** The print whose result is being read again; leaving the page drops it. */
  const printing = useRef<PrintJob | null>(null)
  useEffect(() => () => { printing.current?.cancel(); printing.current = null }, [])
  // What was open to give it out goes with its card.
  const gave = useRef(false), canGive = given !== null
  useLayoutEffect(() => {
    if (gave.current && !canGive) focus(['lab-held', 'lab-record-title'], true)
    gave.current = canGive
  }, [canGive, focus])
  const number = record.accession?.accessionNumber ?? item.accessionNumber ?? requestOf(item)?.number ?? ''

  /** Reads the result again. Null where it is as shown; else what the page says now. */
  async function changedSince(): Promise<string | null> {
    let timer: number | undefined
    const read = await Promise.race([record.readNow(), new Promise<'late'>(late => { timer = window.setTimeout(() => late('late'), READ_AGAIN_MS) })])
    window.clearTimeout(timer)
    const now = read && read !== 'late' && !read.error && !read.hidden ? givenOut(read.executions) : null
    const same = (given: typeof shown) => JSON.stringify([given.givable, given.lines, given.at])
    if (!now) return 'The result could not be read again. Nothing was printed.'
    return same(now) === same(shown) ? null
      : `These results have changed since you opened them, so they were not printed. Check them${now.givable ? ', then press Print again' : ''}.`
  }

  async function printAsRead() {
    if (printing.current) return
    const job = start('slip')
    printing.current = job
    setNotGiven(null); setChecking(true)
    const changed = await changedSince()
    if (printing.current !== job) return
    printing.current = null
    setChecking(false)
    if (changed === null) {
      print('slip', <ResultSlip facility={facility?.name ?? 'Laboratory'} name={person.name} ageSex={ageSex(person)} hid={person.hidText}
        requestNumber={number} released={stampText(shown.at ?? releasedAtOf(item))} lines={shown.lines} />, job)
      return
    }
    job.cancel()
    setNotGiven({ title: 'Not printed', text: changed })
    // Where there is nothing left to print, its button goes.
    focus('lab-record-title', true)
  }
  /** The server wouldn't give it out after all: the page shows it again as it is now. */
  function refusedBecause(notice: { readonly title: string; readonly text: string } | null) {
    setNotGiven(notice)
    if (!notice) return
    record.reload(); request.reload()
    // Always, as the closing sheet gives the focus back to its button, and these words can be above the screen by then.
    focus('lab-record-title')
  }

  return <FormPage wide back={{ to: RESULTS_HREF, label: 'Back to results' }} description={walkIn ? <>Request <RequestLink requestId={walkIn.requestId} number={walkIn.number} /></> : undefined}
    title={<span id="lab-record-title" tabIndex={-1} className="outline-none">{item.testName ?? 'Lab test'}</span>}>
    {request.data ? requestBanner(request.data.details) : personBanner(person)}
    <Card>
      <CardHeader as="h2" title="Result" actions={shown.givable && !walkIn ? <Button icon={Printer} aria-busy={checking || undefined} aria-disabled={checking || undefined}
        onClick={() => void printAsRead()}>Print</Button> : undefined} />
      <div className="flex flex-col gap-4 p-5">
        <div role="status" className="empty:hidden">{checking ? <p className="m-0 text-[0.875rem] text-ink-3">Reading the result again before printing…</p> : null}</div>
        {notGiven ? <Alert intent="warning" title={notGiven.title}>{notGiven.text}</Alert> : null}
        {shown.givable && !walkIn ? lost : null}
        {held ? <div id="lab-held" tabIndex={-1} className="outline-none"><Alert intent="warning" live={false} title={notHere ? 'Don’t give this out here' : 'Don’t give this out now'}
          action={walkIn && (request.data ? request.data.swap : walkIn.swap) ? <WhoseSampleLink requestId={walkIn.requestId} from="Back to the result" /> : undefined}>{held}{doctor ? <> {[doctor.prescriberName, doctor.facilityName].filter(Boolean).join(', ')}: {doctor.prescriberPhone
            ? formatPhone(doctor.prescriberPhone) : 'their number isn’t on the request'}. Phone them to agree how they get it on paper. Don’t say the result by phone.</> : null}</Alert></div> : null}
        {/* The call about it can't wait for that. */}
        {walkIn && notHere ? <CallNote row={walkIn} workItemId={item.id} permissions={permissions} /> : null}
        {correcting.length > 0 ? <Alert intent="warning" title="A correction is waiting to be checked">
          {correcting.map(execution => execution.test.name).join(', ')}: the result below is being corrected. Don’t print or give it out until the
          correction is checked and released.</Alert> : null}
        {record.error ? <Alert intent="error" title="Couldn’t load the result" action={<Button size="sm" icon={RotateCcw} onClick={record.reload}>Try again</Button>}>{record.error}</Alert> : null}
        {record.hidden ? <Alert intent="warning" action={<Button size="sm" icon={RotateCcw} onClick={record.reload}>Refresh</Button>}>{LAB_RESULTS_HIDDEN[record.hidden]}</Alert> : null}
        {record.loading && released.length === 0 ? <p role="status" className="m-0 text-[0.875rem] text-ink-3">Loading…</p> : null}
        {!record.loading && !record.error && !record.hidden && released.length === 0 ? <p className="m-0 text-[0.9375rem] text-ink-2">{withdrawn.length > 0
          ? 'The lab withdrew this result. There is no released result to show.' : 'No released result to show.'}</p> : null}
        {released.length > 0 ? withdrawn.map(execution => <p key={execution.id} className="m-0 text-[0.9375rem] text-ink-2">{execution.test.name}: the lab withdrew this result.</p>) : null}
        {released.length > 0 ? <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {released.map(({ execution, revision }, index) => <li key={execution.id} className="flex flex-col gap-0.5 py-3 first:pt-0 last:pb-0">
            <span className="text-[0.9375rem] font-medium text-ink">{execution.test.name}</span>
            <span className="text-[1.1875rem]"><Value value={revisionText(revision)} unit={revision.unit} flag={flagLevel(revision.abnormalFlag)} lines={revision.resultType === 'text'} /></span>
            <span className="text-caption text-ink-3">{[revision.referenceRange ? `Reference range ${revision.referenceRange}` : null,
              revision.releasedAt ? `Released ${stampText(revision.releasedAt)}` : null].filter(Boolean).join(' · ')}</span>
            {sameScientistCheck(revision) ? <span className="text-caption text-ink-2">{SAME_SCIENTIST}</span> : null}
            {shown.lines[index]?.corrected ? <span className="text-caption text-ink-2">{shown.lines[index].corrected}</span> : null}
          </li>)}
        </ul> : null}
      </div>
    </Card>
    {!walkIn || !shown.givable || held ? null : !gives ? <p className="m-0 text-[0.9375rem] text-ink-2">Your role can’t give out results here.</p>
      : given ? <GiveResult facilityId={facilityId} laboratory={facility?.name ?? 'the laboratory'} row={given.walkIn} request={given.request} test={given.test} permissions={permissions} tries={tries}
        results={released.map(({ execution, revision }) => ({ workItemId: item.id, resultId: execution.result!.id, resultVersion: revision.version }))} lines={shown.lines}
        onReread={request.reload} onRefused={refusedBecause} />
        : request.status === 'loading' ? <p role="status" className="m-0 text-[0.875rem] text-ink-3">Loading the request…</p>
          : <Alert intent="warning" title="Couldn’t load the request" action={<Button size="sm" icon={RotateCcw} onClick={request.reload}>Try again</Button>}>
            Nothing can be given out without it.</Alert>}
    {request.data && request.error ? <Alert intent="warning" title="Couldn’t load the request again" action={<Button size="sm" icon={RotateCcw} onClick={request.reload}>Try again</Button>}>What is shown may be old.</Alert> : null}
    {walkIn ? <Said>{given ? '' : leftText(tries.left)}</Said> : null}
    {request.data ? <HandOvers facilityId={facilityId} request={request.data} onReread={request.reload} /> : null}
    {area}
  </FormPage>
}
