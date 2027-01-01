import { useLayoutEffect, useRef, useState } from 'react'
import { UserPlus } from 'lucide-react'
import { Button } from '../../../kasuwa/ui'
import { useToast } from '../../../kasuwa/toast'
import { billName, commerce, healthIdEnding, type Bill, type BillPatient, type CommerceResult } from '../commerce/api'
import { reasonOf, useStillUnsure } from '../commerce/stillUnsure'
import { useDeptAccess } from '../parts/access'
import { useAnswers } from '../parts/answers'
import { MadeHealthIdPanel, MAYBE_ON_IT, NewHealthIdForm, notOnItYet, Refusal, useFocusAsAnswered, type Unfinished } from './newHealthId'
import type { MadeHealthId } from './walkIn'

/*
 * After a sale (never before it): the customer may be given a Health ID, made through the facility registration
 * (newHealthId.tsx), and the sale is then put under their name (POST bills/:billId/patient). Only the pharmacy's own bill
 * gets the name: the sale isn't in their Health ID record, and the words here say so. Offered on the finished sale and on a
 * sale opened from Sales & receipts, only while the sale has no Health ID.
 */

/** A sale with a person on it: the pharmacy's own bill has their name, and nothing of it is in their Health ID yet. */
export const SALE_UNDER_NAME = 'This sale is under their name at this pharmacy. It doesn’t show in their Health ID yet.'

/**
 * A hand-over refused because the sale changed since it was read (VERSION_CONFLICT: nothing was recorded). The sale is
 * read again at once, so the words say so; the next press is a new request with the version read.
 */
export const SALE_CHANGED = 'Someone else changed this sale meanwhile. It has been read again: check it, then press Handed over again.'

/**
 * Refusals of a hand-over that say the sale is not as it was read (changed, no longer paid, or a transfer not confirmed),
 * with nothing recorded: it is read again.
 */
export const SALE_MOVED: ReadonlySet<string> = new Set(['VERSION_CONFLICT', 'PRECONDITION_FAILED', 'PAYMENT_REQUIRED', 'PAYMENT_PENDING_CHECK'])

/** Whether a sale can still be given a Health ID: an anonymous counter sale (BILL-1 §3), and the role may make one. */
function canGiveHealthId(bill: Bill, permissions: readonly string[]): boolean {
  return !bill.patient && bill.counter !== false && bill.source === 'pharmacy' && permissions.includes('identity.registration.write') && permissions.includes('identity.registration.approve')
}

/**
 * After a sale or a request refused to go on a Health ID: its bill as it is now, where it is on one already. Trying again can't
 * change that. null where it isn't, or can't be read, and where no answer came: trying again is the same request then.
 */
export async function onOneAlready(facilityId: string, billId: string, refused: CommerceResult<Bill>): Promise<Bill & { readonly patient: BillPatient } | null> {
  if (refused.ok || refused.notAvailable || !refused.status || refused.status < 400 || refused.status >= 500) return null
  const now = await commerce.bill(facilityId, billId)
  return now.ok && now.data.patient ? { ...now.data, patient: now.data.patient } : null
}
/** Whose Health ID it is on, in place of "Try again". */
export function OnOneAlready({ work, patient, onClose }: { readonly work: 'sale' | 'request'; readonly patient: BillPatient; readonly onClose: () => void }) {
  const whose = [patient.displayName, healthIdEnding(patient)].filter(Boolean).join(', ')
  return <Refusal intent="info" title={`This ${work} already has a Health ID`} action={<Button size="sm" onClick={onClose}>Close</Button>}>
    {work === 'sale' ? <>It is under the name of {whose}. It doesn’t show in their Health ID yet.</> : <>It is on the record of {whose}.</>}</Refusal>
}

type Attach = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done' } | { kind: 'kept' } | { kind: 'taken'; patient: BillPatient } | { kind: 'error'; message: string; lost: boolean }

/**
 * "Give them a Health ID", on a sale that can have one: a closed button until asked, then the registration form, then the
 * new Health ID with the sale put on it (at once, or only once staff say the sale is theirs: the form's one rule). It then
 * stays, with its slip, until staff close it: `closeTo` is what gets the focus. It is one sale's: another sale in its place
 * starts it anew. `onAttached` hears the bill as it now stands, `onUnfinished` what another sale in its place would lose.
 */
export function GiveHealthId(props: GiveHealthIdProps) {
  return <GiveForSale key={props.bill.id} {...props} />
}

interface GiveHealthIdProps {
  readonly idBase: string; readonly facilityId: string; readonly bill: Bill; readonly closeTo: string; readonly onAttached: (bill: Bill) => void
  readonly onUnfinished?: (left: Partial<Unfinished>) => void
}

function GiveForSale({ idBase, facilityId, bill, closeTo, onAttached, onUnfinished }: GiveHealthIdProps) {
  const { permissions } = useDeptAccess()
  const [closed, setClosed] = useState(false)
  const [open, setOpen] = useState(false)
  const [made, setMade] = useState<MadeHealthId | null>(null)
  const [attach, setAttach] = useState<Attach>({ kind: 'idle' })
  // One key per Health ID put on this sale: a retry after a lost answer sends the same request.
  const key = useRef('')
  const stillUnsure = useStillUnsure()
  const toast = useToast()
  const focus = useFocusAsAnswered()
  const answerOf = useAnswers()

  async function attachTo(hid: string) {
    if (attach.kind === 'busy') return
    setAttach({ kind: 'busy' })
    const result = await answerOf(commerce.attachPatient(facilityId, bill.id, hid, key.current))
    const unsure = stillUnsure(key.current, result)
    if (result.ok) {
      setAttach({ kind: 'done' })
      onAttached(result.data)
      toast.success({ title: 'This sale is now under their name', message: `${hid} · Bill ${bill.number}` })
      return
    }
    const taken = await answerOf(onOneAlready(facilityId, bill.id, result))
    if (taken) { setAttach({ kind: 'taken', patient: taken.patient }); onAttached(taken); return }
    // The Health ID stands either way; the sale keeps its receipt.
    setAttach(result.notAvailable && !unsure ? { kind: 'kept' } : { kind: 'error', message: reasonOf(result), lost: unsure })
  }

  // Their Health ID is made: until this sale is on it, or can't be, another sale in its place asks first. Told before the screen shows it, so a press finds it.
  const adding = attach.kind === 'busy' ? 'waiting' : attach.kind !== 'error' ? null : attach.lost ? 'unknown' : 'refused'
  useLayoutEffect(() => { if (made) onUnfinished?.({ question: adding ? notOnItYet('sale', adding) : '' }) }, [made, adding, onUnfinished])

  const close = () => { setClosed(true); focus(closeTo) }
  if (closed || (!made && !canGiveHealthId(bill, permissions))) return null
  if (!open) return <Button icon={UserPlus} onClick={() => { setOpen(true); focus(`${idBase}-hid-title`) }} aria-controls={`${idBase}-hid`}>Give them a Health ID</Button>
  return <section id={`${idBase}-hid`} aria-labelledby={`${idBase}-hid-title`} className="flex flex-col gap-4 rounded-xl bg-surface p-5 ring-1 ring-line">
    <h3 id={`${idBase}-hid-title`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none">Give them a Health ID</h3>
    {made ? <>
      <MadeHealthIdPanel idBase={idBase} made={made} />
      {attach.kind === 'busy' ? <p role="status" className="m-0 text-[14px] text-ink-2">Putting this sale under their name…</p> : null}
      {attach.kind === 'done' ? <>
        <p role="status" className="m-0 text-[14px] font-medium text-success-ink">{SALE_UNDER_NAME}</p>
        <Button className="self-start" onClick={close}>Close</Button>
      </> : null}
      {attach.kind === 'kept' ? <p role="status" className="m-0 text-[14px] text-ink-2">This sale stays on its receipt only.</p> : null}
      {attach.kind === 'taken' ? <OnOneAlready work="sale" patient={attach.patient} onClose={close} /> : null}
      {attach.kind === 'error' ? <Refusal title={attach.lost ? MAYBE_ON_IT.sale : 'This sale is not under their name'}
        action={<Button size="sm" onClick={() => { focus(`${idBase}-made`); void attachTo(made.hid) }}>Try again</Button>}>{attach.message}</Refusal> : null}
    </> : <NewHealthIdForm idBase={idBase} facilityId={facilityId} place="pharmacy" billId={bill.id} subject={`${billName(bill)} · Bill ${bill.number}`} subjectPerson={{ name: bill.displayName }} otcFallback={false} onUnfinished={onUnfinished}
      onMade={next => { setMade(next); focus(`${idBase}-made`); key.current = crypto.randomUUID(); void attachTo(next.hid) }} />}
  </section>
}
