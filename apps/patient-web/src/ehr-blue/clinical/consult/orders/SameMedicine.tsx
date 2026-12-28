import { formatDate } from '@hid/ui/display'
import { useRef, useState } from 'react'
import { staffApi } from '../../../../staff/api'
import { parseSameMedicine, type SameMedicine, type SameMedicineAnswer } from '../../../../staff/sameMedicine'
import type { Chart } from '../../parts/chart'
import { statusWords } from '../../parts/format'

/** ORD-13: always above Save, so that no warning is never read as "no interactions". */
export const INTERACTIONS_NOT_CHECKED = 'Drug interactions are not checked by Health ID. Check them in your usual reference.'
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
 * The same-medicine check of a new prescription (ORD-10): asked once a medicine is picked or its field is left, once for
 * each medicine unless the check failed; an answer for a medicine since changed is never shown.
 */
export function useSameMedicine(chart: Chart) {
  const [answer, setAnswer] = useState<SameMedicineAnswer | null>(null)
  const asked = useRef('')
  const clear = () => { asked.current = ''; setAnswer(null) }
  return {
    answer,
    clear,
    changed(medicine: string) { if (medicine.trim() !== asked.current) clear() },
    ask(typed: string) {
      const medicine = typed.trim()
      if (!medicine || medicine === asked.current) return
      asked.current = medicine
      setAnswer(null)
      const show = (found: SameMedicineAnswer) => {
        if (asked.current !== medicine) return
        // One that did not run is asked again when the field is left again.
        if (!found.checked) asked.current = ''
        setAnswer(found)
      }
      void Promise.resolve().then(() => staffApi.duplicateMedicineCheck(chart.facilityId, chart.patientId, medicine))
        .then(show, () => show(NOT_CHECKED))
    },
  }
}

function lineOf({ medicine, status, startsOn, endsOn, writtenAt }: SameMedicine): string {
  const [from, to] = [formatDate(startsOn), formatDate(endsOn)]
  const when = from && to ? `${from} to ${to}` : from ? `from ${from}` : to ? `until ${to}` : writtenAt ? `written ${formatDate(writtenAt)}` : ''
  return `${medicine}: ${[statusWords(status).toLowerCase(), when].filter(Boolean).join(', ')}`
}

/** Above Save: what the check found, with each prescription, then the fixed line on interactions. Save stays on. */
export function MedicineNotes({ answer }: { answer: SameMedicineAnswer | null }) {
  const words = answer ? wordsOf(answer) : ''
  const more = (answer?.matches.length ?? 0) - LISTED
  return (
    <>
      <div role="status" aria-label="Same medicine">
        {answer && words ? (
          <div className="hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-tone-caution">
            <p>{words}</p>
            {answer.matches.length > 0 ? (
              <ul>
                {answer.matches.slice(0, LISTED).map((match, index) => <li key={index}>{lineOf(match)}</li>)}
                {more > 0 ? <li>{`And ${more} more.`}</li> : null}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="hid-ehr-clinical-note">{INTERACTIONS_NOT_CHECKED}</p>
    </>
  )
}
