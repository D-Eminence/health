import { formatDateTime } from '@hid/ui/display'
import { useEffect, useId, useRef, useState } from 'react'
import { MapPinOff } from 'lucide-react'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Button, Card, CardHeader, Field, Textarea } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import type { HandOver, WalkInRequest } from '../../../staff/labWalkIns'
import { isLostAnswer } from '../commerce/api'
import { reasonOf } from '../commerce/stillUnsure'
import { HAND_OVER_WORDS, handedText, wrongText } from './handOver'
import { Refused } from './Refused'
import { walkInAnswer } from './walkInAnswer'

const REASON_MIN = 8
const REASON_MAX = 500

/** What of a request was given out already, newest first: to whom, when, how and by whom; and a file that went to a wrong number. */
export function HandOvers({ facilityId, request, onReread }: { readonly facilityId: string; readonly request: WalkInRequest; readonly onReread: () => void }) {
  const all = [...request.handOvers ?? []].sort((one, other) => Date.parse(other.at) - Date.parse(one.at))
  const many = request.tests.length > 1
  const focus = useFocusById()
  const [written, setWritten] = useState('')
  if (all.length === 0) return null
  return <Card aria-labelledby="lab-handed-over">
    <CardHeader as="h2" titleId="lab-handed-over" title="Handed over" />
    <div id="lab-handed-said" tabIndex={-1} role="status" className="outline-none">{written ? <p className="m-0 px-5 pt-4 text-[0.9375rem] font-medium text-ink">{written}</p> : null}</div>
    <ul aria-labelledby="lab-handed-over" className="m-0 list-none divide-y divide-line p-0">
      {all.map(of => <li key={of.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
        <div className="min-w-0 flex-[1_1_14rem] text-[0.875rem] text-ink-2">
          <p className="m-0 text-[0.9375rem] font-medium text-ink">{handedText(of)}</p>
          {many ? <p className="m-0 [overflow-wrap:anywhere]">{of.testNames.join(', ')}</p> : null}
          <p className="m-0 [overflow-wrap:anywhere]">{formatDateTime(of.at)}{of.by ? `, by ${of.by}` : ''}{of.typedLater ? `. Written down ${formatDateTime(of.recordedAt)}` : ''}</p>
          {of.wrongAddress ? <p className="m-0 font-medium text-danger-ink">{wrongText(of)}. Written down {formatDateTime(of.wrongAddress.at)}.</p> : null}
        </div>
        {of.form === 'file' && !of.wrongAddress ? <WentWrong facilityId={facilityId} requestId={request.request.id} of={of}
          onWritten={() => { setWritten(`${wrongText(of)}: written down.`); onReread(); focus('lab-handed-said') }} /> : null}
      </li>)}
    </ul>
  </Card>
}

function WentWrong({ facilityId, requestId, of, onWritten }: { readonly facilityId: string; readonly requestId: string; readonly of: HandOver
  /** It is on the list now, where this button was: always, as the closing sheet gives the focus back to it. */
  readonly onWritten: () => void }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [short, setShort] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState('')
  /** Kept with what was sent until an answer comes: pressed again, it isn't written down twice. */
  const lost = useRef<{ readonly reason: string; readonly key: string } | null>(null)
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])

  async function save() {
    if (busy) return
    const written = reason.trim().replace(/\s+/g, ' ')
    setShort(written.length < REASON_MIN); setRefused('')
    if (written.length < REASON_MIN) { document.getElementById(`${id}-reason`)?.focus(); return }
    const key = lost.current?.reason === written ? lost.current.key : crypto.randomUUID()
    setBusy(true)
    const came = await walkInAnswer(staffApi.labHandOverWentWrong(facilityId, requestId, of.id, written, key), HAND_OVER_WORDS)
    lost.current = isLostAnswer(came) ? { reason: written, key } : null
    if (gone.current) return
    setBusy(false)
    if (came.ok || (!came.notAvailable && came.code === 'ALREADY_RECORDED')) { setOpen(false); onWritten(); return }
    setRefused(lost.current ? 'We don’t know yet if this was saved. Press the same button again: it can’t be saved twice.' : reasonOf(came))
  }

  return <>
    <Button size="sm" variant="ghost" icon={MapPinOff} onClick={() => { setShort(false); setRefused(''); setOpen(true) }}>{wrongText(of)}<span className="sr-only">: {handedText(of)}, {formatDateTime(of.at)}</span></Button>
    <ConfirmSheet open={open} onClose={() => setOpen(false)} busy={busy} title={wrongText(of)} confirmLabel="Save" onConfirm={() => void save()}
      effect="The file can’t be taken back. Ask whoever got it to delete it, and tell the patient.">
      <Field label="What happened?" htmlFor={`${id}-reason`} error={short ? `Write at least ${REASON_MIN} characters.` : undefined} errorId={`${id}-wrong`}>
        <Textarea id={`${id}-reason`} rows={3} value={reason} maxLength={REASON_MAX} aria-invalid={short || undefined} aria-describedby={short ? `${id}-wrong` : undefined}
          onChange={event => { setReason(event.target.value); setShort(false) }} />
      </Field>
      {refused ? <Refused focused text={refused} /> : null}
    </ConfirmSheet>
  </>
}
