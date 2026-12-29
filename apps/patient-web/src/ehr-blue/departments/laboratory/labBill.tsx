import { useId, useState } from 'react'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Alert } from '../../../kasuwa/ui'
import { useFocusById } from '../../../staff/focus'
import { AddLineFields } from '../commerce/BillActions'
import { commerce, isLostAnswer, type Bill, type CatalogueItem } from '../commerce/api'
import { useAttemptKey } from '../commerce/attemptKey'
import { namesField, NOT_ACCEPTED } from '../commerce/limits'
import { NotSaved } from '../commerce/NotSaved'
import { NOT_SET_UP_UNSAVED } from '../commerce/NotSwitchedOn'
import { reasonOf, useStillUnsure } from '../commerce/stillUnsure'
import { useCommerceRead } from '../commerce/useCommerceRead'

/** A test ended here that was on a bill before: which bill, and the work item its line names. */
export interface BilledTest { readonly billId: string; readonly workItemId: string }

/**
 * Said beside the ending of a test another facility referred here, where its charge is still due (the clinical lead,
 * 29 December 2026, point 5). The bill is read after the ending, for its number and because the server may have taken the
 * line off by then: nothing is said unless the bill still has it. The patient is never named. Needs billing.bill.read.
 */
export function StillOnBill({ facilityId, test, className }: { readonly facilityId: string; readonly test: BilledTest; readonly className?: string }) {
  const read = useCommerceRead<Bill>(`ended-on-bill:${facilityId}:${test.billId}:${test.workItemId}`, signal => commerce.bill(facilityId, test.billId, signal))
  const bill = read.data
  if (!bill?.referral || bill.status === 'void' || !bill.lines.some(line => !line.cancelled && line.workItemId === test.workItemId)) return null
  return <Alert intent="warning" className={className}>This test is still on bill {bill.number}. Ask a billing officer or an administrator to take it off.</Alert>
}

/** What a refusal means for the test on screen: the work list is read again. */
const MOVED: ReadonlySet<string> = new Set(['WORK_ITEM_ALREADY_BILLED', 'REFERRAL_CLOSED', 'PATIENT_NOT_FOUND'])

/**
 * Puts a referred test that is on no bill yet on one (0184: POST bills on the lab work item): only which test of the price
 * list it is, the first words of its name searched for at once. Who pays is chosen on the payment drawer or on the bill.
 * A lost answer is sent again with the same key, and the work list, read again, shows the bill if there is one.
 */
export function BillTest({ facilityId, workItemId, test, onClose, onMade, onListChanged, onLost }: {
  readonly facilityId: string; readonly workItemId: string; readonly test: string
  readonly onClose: () => void
  readonly onMade: (bill: Bill & { merged?: boolean }) => void
  readonly onListChanged: () => void
  /** Nobody knows if the bill was made: the page closes this once the work list shows one. */
  readonly onLost: () => void
}) {
  const ids = useId()
  const focus = useFocusById()
  const keyFor = useAttemptKey()
  const stillUnsure = useStillUnsure()
  const [item, setItem] = useState<CatalogueItem | null>(null)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState(false)
  const [problem, setProblem] = useState<{ words: string; lost: boolean } | null>(null)
  const error = tried && !item ? 'Choose the test from the price list.' : refused ? NOT_ACCEPTED : null

  async function make() {
    setTried(true)
    if (busy) return
    if (!item) { focus(`${ids}-q`); return }
    setBusy(true); setProblem(null); setRefused(false)
    const key = keyFor(JSON.stringify([workItemId, item.id]))
    const result = await commerce.createBill(facilityId, { source: 'lab', patient: { labWorkItemId: workItemId }, lines: [{ catalogueItemId: item.id, quantity: 1 }] }, key)
    const lost = stillUnsure(key, result)
    setBusy(false)
    if (result.ok) { onMade(result.data); return }
    if (lost) { onLost(); onListChanged(); setProblem({ words: reasonOf(result), lost: true }); return }
    if (!result.notAvailable && MOVED.has(result.code ?? '')) onListChanged()
    if (namesField(result, 'lines')) { setRefused(true); return }
    setProblem({ words: result.notAvailable ? NOT_SET_UP_UNSAVED : result.error, lost: isLostAnswer(result) })
  }

  return <ConfirmSheet open onClose={() => { if (!busy) onClose() }} busy={busy} title="Put this test on a bill" confirmLabel="Make bill" onConfirm={() => { void make() }}
    subject={<p className="m-0 text-sm text-ink-2">{test}</p>}
    effect="At today’s cash price from the price list. If the patient was checked in here today, the test goes on that bill.">
    <div className="flex flex-col gap-4">
      <AddLineFields id={ids} kind="lab_test" start={test} item={item} onItem={next => { setItem(next); setRefused(false) }} error={error} />
      {problem ? <NotSaved size="sm" lost={problem.lost} title="No bill was made" unknown="We don’t know yet if the bill was made"
        again="Press Make bill again: it won’t be made twice.">{problem.words}</NotSaved> : null}
    </div>
  </ConfirmSheet>
}
