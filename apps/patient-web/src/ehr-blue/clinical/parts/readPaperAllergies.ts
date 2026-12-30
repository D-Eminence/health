import { staffApi } from '../../../staff/api'
import type { AllergyList, RecordedAllergy } from '../../../staff/allergies'
import { importedRecordsEnabled } from '../../../staff/stagingOnlyFeatures'
import { parseImportedRecords, type ImportedMedicalRecord, type ImportedRecordsResponse } from '../../../importedRecords'
import { textOf } from '../../../routes/recordSearch'
import { recordedAllergyLine } from '../patients/AllergiesCard'
import { fromOldHealthIdWords } from './allergyWarning'
import type { Chart } from './chart'
import { REPORTED_ON_PAPER, type PaperAllergies } from './paperAllergies'

/** How long a paper waits for the allergies while its page is in view; after that it prints and says they couldn't be loaded. */
export const PAPER_ALLERGIES_MS = 8_000

/**
 * How long while the page is out of view. In Safari it is, as soon as the paper's own tab opens in front of it, and a
 * page out of view sends nothing new (staff/App.tsx locks it): a read that has to be sent again, after the sign-in is
 * renewed, goes out once the person is back, which the tab asks for (printPaper.ts). So it waits longer for them.
 */
export const PAPER_ALLERGIES_AWAY_MS = 15_000

/**
 * "No known drug allergy", "Nil known", recorded as if it were an allergy: the EHR refuses only the commonest ways to write
 * it. On paper it is no allergy with a severity, and never an answer to dispense by. Only the whole text counts: "No
 * known allergy but a rash with sulfa" is printed as it is.
 */
const NONE_KNOWN = /^(?:(?:no|nil|none|not)(?: (?:known|any|drugs?|medicines?|medications?|food|allerg(?:y|ies)|reactions?|recorded|reported|and|or))*|nkd?a|nkfa)$/
const saysNone = (item: RecordedAllergy) => NONE_KNOWN.test(item.substance.toLowerCase().replace(/[^a-z]+/g, ' ').trim())

/** An older record's allergy in a line: its name, then every detail it was kept with, whatever they are called. */
function olderLine(record: ImportedMedicalRecord): string {
  const kept = record.versions.find(version => version.id === record.currentVersionId)?.structuredData
  const details = kept !== null && typeof kept === 'object' && !Array.isArray(kept) ? Object.entries(kept) : []
  const named = details.find(([key]) => /^(allergy|allergen|substance)?_?(name)?$/i.test(key))
  const name = record.title?.trim() || (named ? textOf(named[1]).join(', ') : '') || 'Allergy, not named'
  const said = details.map(([key, value]) => [key.replace(/[_-]+/g, ' ').trim().toLowerCase(), textOf(value).map(text => text.trim()).join(', ')] as const)
    .filter(([, words]) => words && words.toLowerCase() !== name.toLowerCase()).map(([key, words]) => `${key}: ${words}`)
  const from = record.origin === 'provider-authored' ? 'from a healthcare provider' : 'added by the patient, not checked by a clinician'
  return `${name}${said.length ? ` (${said.join('; ')})` : ''}. Older health record, ${from}.`
}

/**
 * The allergies among the older health records. A list cut short may leave one out: with none among those read it is
 * 'unread', with some it says so (`olderCut`).
 */
export function olderAllergies(answer: ImportedRecordsResponse): Pick<Extract<PaperAllergies, { state: 'shown' }>, 'older' | 'olderCut'> | 'unread' {
  const records = parseImportedRecords(answer.importedRecords)
  const found = records.filter(record => /allerg/i.test(`${record.infoType ?? ''} ${record.category ?? ''}`)).map(record => ({ id: record.id, line: olderLine(record) }))
  const cut = Number.isInteger(answer.limit) && answer.limit > 0 && records.length >= answer.limit
  return !cut ? { older: found } : found.length === 0 ? 'unread' : { older: found, olderCut: true }
}

/** The chart's list as a paper writes it: what is marked entered in error is left out, as on the chart. */
export function paperAllergies(list: AllergyList): PaperAllergies {
  const { allergies, updatedAt, fromOldHealthId } = list.patientReported
  return {
    state: 'shown',
    recorded: list.recorded.filter(item => item.status === 'active').map(item => saysNone(item)
      ? { id: item.id, line: [item.substance.trim(), item.reaction].filter(Boolean).join(': '), none: true } : { id: item.id, line: recordedAllergyLine(item) }),
    reported: allergies ? { from: fromOldHealthId ? `${fromOldHealthIdWords(updatedAt)}, not checked by a clinician` : REPORTED_ON_PAPER, words: allergies } : null,
  }
}

/** Aborts `controller` once a paper has waited long enough: counted from the press, or from the return to its page. */
function limitWait(controller: AbortController): () => void {
  let since = Date.now()
  let timer: number | undefined
  const check = () => {
    window.clearTimeout(timer)
    const left = since + (document.visibilityState === 'hidden' ? PAPER_ALLERGIES_AWAY_MS : PAPER_ALLERGIES_MS) - Date.now()
    if (left <= 0) controller.abort()
    else timer = window.setTimeout(check, left)
  }
  const seen = () => {
    if (document.visibilityState !== 'hidden') since = Date.now()
    check()
  }
  document.addEventListener('visibilitychange', seen)
  check()
  return () => {
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', seen)
  }
}

/** `read`, or 'unread' once it is refused, late, or an answer that can't be read whole. Never rejects. */
function readOr<T>(read: Promise<T>, signal: AbortSignal): Promise<T | 'unread'> {
  return Promise.race([
    read.catch(() => 'unread' as const),
    new Promise<'unread'>(late => {
      if (signal.aborted) late('unread')
      else signal.addEventListener('abort', () => late('unread'), { once: true })
    }),
  ])
}

/**
 * The allergies for a paper, read now, with those among the older health records where the visit's page lists them
 * (TodaySections). Never rejects: what can't be read is 'unread', and the paper says so.
 */
export async function readPaperAllergies(chart: Chart): Promise<PaperAllergies> {
  // As the chart reads them (useAllergies): for direct care, by someone who may read them.
  if (chart.purpose !== 'direct-care' || !chart.can('ehr.note.read')) return { state: 'unread' }
  const controller = new AbortController()
  const stopWaiting = limitWait(controller)
  try {
    const [list, older] = await Promise.all([
      readOr(staffApi.allergies(chart.facilityId, chart.patientId, controller.signal).then(paperAllergies), controller.signal),
      importedRecordsEnabled()
        ? readOr(staffApi.importedRecords(chart.facilityId, chart.patientId, 'direct-care', controller.signal).then(olderAllergies), controller.signal)
        : undefined,
    ])
    // Without the allergies' own list, an older one is no answer: the paper says that they couldn't be loaded.
    return list === 'unread' || list.state === 'unread' ? { state: 'unread' } : older === undefined ? list : older === 'unread' ? { ...list, older } : { ...list, ...older }
  } finally {
    stopWaiting()
  }
}
