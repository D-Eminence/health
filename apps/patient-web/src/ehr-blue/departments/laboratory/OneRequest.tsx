import { useEffect, useState } from 'react'
import { formatDate, formatDateTime, formatPhone } from '@hid/ui/display'
import { ArrowRight, Pencil, RotateCcw } from 'lucide-react'
import { FormPage, PageState } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, DescriptionList } from '../../../kasuwa/ui'
import { useFocusById } from '../../../staff/focus'
import type { WalkInRequest, WalkInRequestTest } from '../../../staff/labWalkIns'
import { naira } from '../commerce/money'
import { useTabReturn } from '../commerce/useTabReturn'
import { CRITICAL_ON_PAPER } from './asFile'
import { useEveryMinute, useLasting } from './calls'
import { CancelTests } from './CancelTests'
import { MaySwapped } from './MaySwapped'
import { Said } from './GiveResult'
import { needsDoctor, whyNotHere } from './handOver'
import { HandOvers } from './HandOvers'
import { requestBanner } from './LabRequest'
import { Owing } from './Owing'
import { Refused } from './Refused'
import { detailsHref, REQUESTS_HREF, workHref } from './requestSearch'
import { ENDED, isChild } from './stage'
import { billOf, owed, useWalkInRequest, waitsForSample } from './walkInRequest'
import { useEndsForWrongPerson, WrongPersonLink } from './WrongPersonLink'

const person = ({ name, relation }: NonNullable<WalkInRequest['details']['guardian']>) => `${name} (${relation})`


/** Where a test stands, in the words the other pages have for it, and the page that goes on with it: the samples have one page for all, below. */
function standing(request: WalkInRequest, test: WalkInRequestTest): { readonly text: string; readonly to: string | null; readonly go: string } {
  const work = workHref(test.workItemId)
  if (test.ended) return { text: `${ENDED}.`, to: null, go: '' }
  if (waitsForSample(test)) return { text: test.notForAge ? 'Not for this age.' : test.takeAgain ? 'A new sample is needed.' : 'Waiting for the sample.', to: null, go: '' }
  if (!test.resultId) return { text: 'Being tested.', to: work, go: 'Open the test' }
  const why = whyNotHere(request, test)
  // A child's may be held by what it says, so nothing about paper is said here.
  const critical = needsDoctor(test), child = isChild(request), now = critical ? child ? 'Needs a doctor now.' : CRITICAL_ON_PAPER : ''
  if (why) return { text: [child ? now : '', why].filter(Boolean).join(' '), to: work, go: 'Open the test' }
  // A hand-over doesn't say which result it was: one that was corrected may not have been given to anybody yet.
  const gone = test.resultVersion === 1 && request.handOvers?.some(of => of.workItemIds?.includes(test.workItemId) && !of.wrongAddress)
  return { text: [now, gone ? 'Given out before.' : child ? 'Under 18: open it to see whether it can be given out here.' : critical ? '' : 'Ready to give out.'].filter(Boolean).join(' '), to: `/provider/laboratory/results/${encodeURIComponent(test.workItemId)}`, go: 'Give the result' }
}

/**
 * One request made at the counter (laboratory/requests/:id), however old: who it is for, where each of its tests stands, what is to
 * pay and what was given out; and where tests that have no result yet are cancelled. `onRead`: what it says now, for the list behind it.
 */
export function OneRequest({ facilityId, requestId, permissions, onRead }: {
  readonly facilityId: string; readonly requestId: string; readonly permissions: readonly string[]; readonly onRead: (request: WalkInRequest) => void
}) {
  // Or to the page that opened it (RequestLink): the page's heading sees to that.
  const back = { to: REQUESTS_HREF, label: 'Back to the requests' }
  const read = useLasting(requestId, useWalkInRequest(facilityId, requestId))
  const request = read.data
  useTabReturn(read.reload)
  useEveryMinute(read.reload)
  useEffect(() => { if (request) onRead(request) }, [request, onRead])
  const focus = useFocusById()
  const ends = useEndsForWrongPerson()
  const [said, setSaid] = useState('')
  const [moved, setMoved] = useState({ why: '', times: 0 })
  /** The button goes with the words it stands beside. */
  const again = () => { read.reload(); focus('lab-record-title') }
  const error = read.status === 'off' ? 'This request can’t be read here.' : read.error
  const title = <span id="lab-record-title" tabIndex={-1} className="outline-none">{request ? `Request ${request.request.number}` : 'Request'}</span>

  if (!request) return <FormPage wide title={title} back={back}>
    <PageState loading={read.status === 'loading'} error={error} hasData={false} onRetry={again} what="the request">{null}</PageState>
  </FormPage>
  const { details, bill, tests, request: { takenAt, takenBy, outside, clinicalNote, priority } } = request
  const waiting = permissions.includes('lab.specimen.collect') ? tests.find(test => waitsForSample(test) && !test.notForAge) : undefined
  /** Where there is nothing to pay and nothing to give back. */
  const due = billOf(request), settled = bill?.refundDueKobo || (due && owed(due)) ? '' : due ? 'Nothing to pay now.' : 'Nothing is on a bill.'
  return <FormPage wide title={title} back={back} description={`Taken ${formatDateTime(takenAt)}${takenBy ? ` by ${takenBy}` : ''}`}
    actions={priority === 'urgent' ? <Badge tone="danger">Urgent</Badge> : undefined}>
    {requestBanner(details)}
    {error ? <Alert intent="warning" title="Couldn’t load the request again" action={<Button size="sm" icon={RotateCcw} onClick={again}>Try again</Button>}>{error}</Alert> : null}
    {request.swap ? <MaySwapped requestId={requestId} /> : null}
    <div id="lab-request-said" tabIndex={-1} className="outline-none empty:hidden"><Said>{said}</Said></div>
    {moved.why ? <Refused key={moved.times} focused text={moved.why} /> : null}
    <Card aria-labelledby="lab-request-tests">
      <CardHeader as="h2" titleId="lab-request-tests" title={tests.length === 1 ? 'Test' : 'Tests'} />
      <ul aria-labelledby="lab-request-tests" className="m-0 list-none divide-y divide-line p-0">
        {tests.map(test => { const { text, to, go } = standing(request, test); return <li key={test.workItemId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
          <div className="min-w-0 flex-[1_1_14rem]">
            <p className="m-0 text-[0.9375rem] font-medium text-ink [overflow-wrap:anywhere]">{test.testName}</p>
            <p className="m-0 text-[0.875rem] text-ink-2">{text}{test.sample && !test.ended ? ` Drawn ${formatDateTime(test.sample.collectedAt)}.` : ''}</p>
          </div>
          {to ? <Button size="sm" to={to} iconRight={ArrowRight}>{go}<span className="sr-only">: {test.testName}</span></Button> : null}
        </li> })}
      </ul>
      <div className="flex flex-wrap gap-2 border-t border-line px-5 py-4 empty:hidden">
        {waiting ? <Button variant="primary" to={workHref(waiting.workItemId)} iconRight={ArrowRight}>Take the sample</Button> : null}
        {permissions.includes('lab.walk-in.create') ? <CancelTests facilityId={facilityId} requestId={requestId} tests={tests} subject={requestBanner(details, true)}
          onDone={(cancelled, answer) => {
            const names = (of: readonly WalkInRequestTest[]) => of.map(test => test.testName).join(', ')
            const stay = cancelled.filter(test => answer.linesStay.includes(test.workItemId))
            setMoved(({ times }) => ({ why: '', times }))
            setSaid([`Cancelled: ${names(cancelled)}.`, stay.length > 0 ? `Still on the bill: ${names(stay)}.` : '', answer.refundDueKobo > 0 ? `Money to give back: ${naira(answer.refundDueKobo)}.` : ''].filter(Boolean).join(' '))
            read.reload(); focus('lab-request-said')
          }}
          onMoved={why => { setSaid(''); setMoved(({ times }) => ({ why, times: times + 1 })); read.reload() }} /> : null}
      </div>
    </Card>
    <Card>
      <CardHeader as="h2" title="Bill" />
      <div className="flex flex-col gap-2 p-5">
        {settled ? <p className="m-0 text-[0.9375rem] text-ink">{settled}</p> : null}
        <Owing facilityId={facilityId} request={request} permissions={permissions} onPaid={read.reload} />
      </div>
    </Card>
    <HandOvers facilityId={facilityId} request={request} onReread={read.reload} />
    <Card>
      <CardHeader as="h2" title="Details" actions={permissions.includes('lab.walk-in.create') ? <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={Pencil} to={detailsHref(requestId)}>Correct the details</Button>
        {ends && tests.some(test => !test.ended) ? <WrongPersonLink requestId={requestId} /> : null}
      </div> : undefined} />
      <DescriptionList items={[
        ['Phone', details.phone ? formatPhone(details.phone) : 'None'],
        details.secondContact ? ['Somebody else to call', `${details.secondContact.name}, ${formatPhone(details.secondContact.phone)}`] : null,
        details.guardian ? ['Adult', person(details.guardian)] : details.noAdultReason ? ['No adult', details.noAdultReason] : null,
        details.collector ? ['May collect the paper', person(details.collector)] : null,
        outside ? ['Doctor’s paper', [outside.prescriberName, outside.facilityName, outside.writtenOn ? formatDate(outside.writtenOn) : null].filter(Boolean).join(', ')] : null,
        outside && details.doctorPhone !== undefined ? ['Doctor’s phone', details.doctorPhone ? formatPhone(details.doctorPhone) : 'None'] : null,
        outside && typeof details.tellDoctor === 'boolean' ? ['May tell the doctor', details.tellDoctor ? 'Yes' : 'No'] : null,
        clinicalNote ? ['Clinical note', <span className="whitespace-pre-line break-words">{clinicalNote}</span>] : null,
      ]} />
    </Card>
  </FormPage>
}
