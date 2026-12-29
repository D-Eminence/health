import { formatDate } from '@hid/ui/display'
import { useRef, useState } from 'react'
import { staffApi } from '../../../../staff/api'
import { parseSameMedicine, type SameMedicine, type SameMedicineAnswer } from '../../../../staff/sameMedicine'
import { useAfterPress } from '../../parts/afterPress'
import type { Chart } from '../../parts/chart'
import { statusWords } from '../../parts/format'

/** ORD-13: always above Save, so that no warning is never read as "no interactions". */
export const INTERACTIONS_NOT_CHECKED = 'Drug interactions are not checked by Health ID. Check them in your usual reference.'
/** What the same-medicine check covers (Lane D, 28 Dec 2026): always beside it, so that nothing found is never read as "takes nothing else". */
export const SAME_MEDICINE_COVERS = 'The same-medicine check looks only at current prescriptions written at this facility, by medicine name. '
  + 'Ask the patient what else they take.'
/** A save with no clear answer: the last one, or one before it, once another has been sent (Lane D, 29 Dec 2026). */
export type UnclearSave = 'last' | 'earlier' | null
const UNCLEAR_SAVE = {
  last: 'Your last save may have gone through. Check the consultation’s orders before you save again.',
  earlier: 'An earlier save may have gone through. Check the consultation’s orders before you save again.',
}
/** The check could not run, or its answer could not be read: said, and nothing is held up for it. */
export const SAME_MEDICINE_UNREAD = 'This page couldn’t check whether the patient already has a current prescription for this medicine. '
  + 'Check their prescriptions before you continue.'

const NOT_CHECKED: SameMedicineAnswer = { checked: false, matches: [], message: null }
/** More than these are counted, not listed. */
const LISTED = 5

/** What an answer has to say, or '' when there is nothing. */
function wordsOf(answer: SameMedicineAnswer): string {
  return answer.checked ? answer.message ?? '' : SAME_MEDICINE_UNREAD
}

/** What a prescription's own create found (`duplicateMedicines`), for its page; '' when the answer doesn't say. */
export function foundOnSave(duplicateMedicines: unknown): string {
  if (duplicateMedicines === undefined) return ''
  try { return wordsOf(parseSameMedicine(duplicateMedicines)) } catch { return SAME_MEDICINE_UNREAD }
}

/**
 * The check of the medicine in the field: null before one was asked about, `answer` null until the EHR answers. `again`: it
 * is asked again after it could not run, which stays said until there is an answer.
 */
export type SameMedicineCheck = { readonly answer: SameMedicineAnswer | null; readonly again?: boolean } | null

/** The question before saving says what is known by then: a check that failed or is still out is never passed over in silence. */
function questionOf(check: SameMedicineCheck): string {
  if (!check?.answer) return ' This page hasn’t finished checking whether they already have a current prescription for this medicine.'
  if (!check.answer.checked) return ' This page couldn’t check whether they already have a current prescription for this medicine.'
  return check.answer.matches.length ? ' They already have a current prescription for this medicine.' : ''
}

/** Where the check finishes while the question is open: it looks at names, at this facility only (Lane D, 29 Dec 2026). */
const FOUND_NONE = ' The check has finished. It found no current prescription with this medicine name at this facility. Ask the patient what else they take.'

/**
 * That sentence inside the open question, live: an answer that arrives meanwhile takes its place, and is announced. That
 * nothing was found is said only where this question had said that the check wasn't finished.
 */
export function SameMedicineQuestion({ check }: { check: SameMedicineCheck }) {
  const checked = check?.answer?.checked === true
  const [waited, setWaited] = useState(false)
  if (!checked && !waited) setWaited(true)
  return <span role="status" aria-label="Same medicine">{questionOf(check) || (waited ? FOUND_NONE : '')}</span>
}

/**
 * The same-medicine check of a new prescription (ORD-10): asked once a medicine is picked or its field is left, once for
 * each medicine unless the check failed. Only the latest request's answer is shown, and nothing of it is drawn while a
 * button is pressed: Save is pressed straight from the medicine's field, and must not move away under the press.
 */
export function useSameMedicine(chart: Chart) {
  const [check, setCheck] = useState<SameMedicineCheck>(null)
  const latest = useRef<{ readonly medicine: string; failed: boolean } | null>(null)
  const afterPress = useAfterPress()
  const clear = () => { latest.current = null; setCheck(null) }
  return {
    check,
    clear,
    changed(medicine: string) { if (medicine.trim() !== latest.current?.medicine) clear() },
    ask(typed: string) {
      const medicine = typed.trim()
      if (!medicine || (medicine === latest.current?.medicine && !latest.current.failed)) return
      const again = medicine === latest.current?.medicine
      const mine = { medicine, failed: false }
      latest.current = mine
      const draw = (answer: SameMedicineAnswer | null) => afterPress(() => {
        if (latest.current !== mine) return
        // One that did not run is asked again when the field is left again.
        mine.failed = answer?.checked === false
        setCheck(answer ? { answer } : { answer, again })
      })
      draw(null)
      void Promise.resolve().then(() => staffApi.duplicateMedicineCheck(chart.facilityId, chart.patientId, medicine))
        .then(draw, () => draw(NOT_CHECKED))
    },
  }
}

function lineOf({ medicine, status, startsOn, endsOn, writtenAt }: SameMedicine): string {
  const [from, to] = [formatDate(startsOn), formatDate(endsOn)]
  const when = from && to ? `${from} to ${to}` : from ? `from ${from}` : to ? `until ${to}` : writtenAt ? `written ${formatDate(writtenAt)}` : ''
  return `${medicine}: ${[statusWords(status).toLowerCase(), when].filter(Boolean).join(', ')}`
}

/**
 * Above Save: what the check found, with each prescription, then the fixed lines on what is checked and what isn't. Save
 * stays on. The line that it is checking keeps its space when it isn't said, so that asking moves nothing.
 */
export function MedicineNotes({ check, unclearSave }: { check: SameMedicineCheck; unclearSave: UnclearSave }) {
  const answer = check?.answer
  const words = answer ? wordsOf(answer) : check?.again ? SAME_MEDICINE_UNREAD : ''
  const more = (answer?.matches.length ?? 0) - LISTED
  return (
    <>
      <div role="status" aria-label="Same medicine">
        {unclearSave ? <p className="hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-tone-caution">{UNCLEAR_SAVE[unclearSave]}</p> : null}
        {words ? (
          <div className="hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-tone-caution">
            <p>{words}</p>
            {answer && answer.matches.length > 0 ? (
              <ul>
                {answer.matches.slice(0, LISTED).map((match, index) => <li key={index}>{lineOf(match)}</li>)}
                {more > 0 ? <li>{`And ${more} more.`}</li> : null}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="hid-ehr-clinical-note">{SAME_MEDICINE_COVERS}</p>
      <p className="hid-ehr-clinical-note">{INTERACTIONS_NOT_CHECKED}</p>
      <p className={`hid-ehr-clinical-note${check && !answer ? '' : ' hid-ehr-clinical-orders-unsaid'}`}>Checking their current prescriptions for this medicine…</p>
    </>
  )
}
