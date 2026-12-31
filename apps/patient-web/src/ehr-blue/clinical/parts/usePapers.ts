import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { onPrintsClosed, type PrintJob } from '../../../print/printPaper'
import { nextStaffSessionChange, staffSessionActor, staffSessionGeneration, staffSessionReadyFor } from '../../../staff/session'
import type { Chart } from './chart'
import { startPaper, usePaperPrint } from './clinicalPrint'
import { GETTING_READY, NOT_PRINTED_AGAIN, NOT_PRINTED_CHANGED, NOT_PRINTED_CLOSED, NOT_PRINTED_LEFT, askedAgain, leftWaits, onLeft, onMedicineChanged, printOnceLeft, refusedText, saidOfLeft, sameSession, sayOfLeft, sessionNow, whileMade, type PaperSession } from './leftPapers'
import type { PaperAllergies } from './paperAllergies'
import { turnTaken } from './paperTurn'
import { readPaperAllergies } from './readPaperAllergies'

export { GETTING_READY, NOT_PRINTED_AGAIN, NOT_PRINTED_CHANGED, NOT_PRINTED_CLOSED, NOT_PRINTED_LEFT, NOT_PRINTED_VISIT_CHANGED, medicineMayHaveChanged, onMedicineChanged, refusedText } from './leftPapers'

/** The papers that name the patient's allergies. */
export type AllergyPaper = 'prescription' | 'discharge'

/** What the page has of a paper just now. */
export type PaperNow =
  /**
   * All of it is read: the paper, with these allergies. `unsure`: a read after a change failed, so it may not be as shown;
   * a paper that waited isn't printed then (it says `unsureWhy`), and one pressed now is, as the page shows it.
   * `medicines`: the prescriptions on it, where another page may change one while it waits.
   */
  | { readonly state: 'ready'; readonly paper: (allergies: PaperAllergies) => ReactNode; readonly unsure?: boolean; readonly unsureWhy?: string
      readonly medicines?: readonly string[] }
  /** A part is being read, or changed: the paper waits for it. */
  | { readonly state: 'reading' }
  /** It isn't printed: a part couldn't be read, or nothing is left to print. `why`, where the page doesn't say so already. */
  | { readonly state: 'not'; readonly why?: string }

/** Said once it is made, to someone who came back from its tab (Safari) to the page. */
export const PAPER_IN_TAB = 'The paper opens in its own tab.'
/** Why a prescription's paper isn't printed after all. */
export const NOT_PRINTED_OVER = 'Not printed: the prescription is no longer active.'
export const NOT_PRINTED_UNSURE = 'Not printed: the prescription may have changed, and it couldn’t be read again. Print it again to print it as shown here.'
export const NOT_PRINTED_VISIT_UNSURE = 'Not printed: the visit has changed, and it couldn’t be read again. Print it again to print it as shown here.'
/** A change was saved, or may have been, and what it left hasn't been read: what the page shows is never printed as it is. */
export const NOT_PRINTED_UNREAD = 'Not printed: the prescription may have changed. Open it again, then print.'
export const NOT_PRINTED_VISIT_UNREAD = 'Not printed: the visit may have changed. Open it again, then print.'
/** The page it is on was changed while its PDF was made. */
export const NOT_PRINTED_SINCE = 'Not printed: something on it may have changed since. Print it again.'

interface Waiting {
  readonly kind: AllergyPaper
  readonly job: PrintJob
  readonly session: PaperSession
  /** Pressed when what the page shows may already have changed (`unsure`). */
  readonly unsure: boolean
  /** Null while they are read. */
  readonly allergies: PaperAllergies | null
  readonly read: Promise<PaperAllergies>
}

/** How long after someone is back on the page its paper's tab is looked at again: a browser may say late that it was closed. */
const CLOSED_BY_MS = 500

/** Whether nothing of a patient may be shown now: the session is being checked, or the page is out of view (staff/App.tsx). */
function locked(job: PrintJob): boolean {
  // The paper's own tab in front of the page is what puts it out of view.
  if (job.inTab && document.visibilityState === 'hidden') return false
  try { return staffSessionActor() !== null && !staffSessionReadyFor(staffSessionGeneration()) } catch { return true }
}

/**
 * Prints a prescription and a discharge summary with the patient's allergies on them. The print starts in the press, and
 * so does the read of the allergies (Safari opens the paper's tab only then, and the page sends nothing once that tab is
 * in front). It prints when both the allergies and every other part of the paper are read: what is on it is as the page
 * holds it then, never as it was before a change made meanwhile. One prints after the other; a paper pressed again while
 * it waits stays one. Once its page is left (a side drawer closed, too, draws the page under it again) it prints as that
 * page held it (leftPapers.ts). `subject`: the visit or prescription the papers are of.
 */
export function usePapers(chart: Chart, subject: string, papers: Readonly<Partial<Record<AllergyPaper, PaperNow>>>) {
  const { print, start, printing, area } = usePaperPrint()
  const [waiting, setWaiting] = useState<readonly Waiting[]>([])
  const [said, setWords] = useState<{ readonly words: string; readonly kind?: AllergyPaper; readonly couldNot?: boolean } | null>(null)
  /** `kind`: the paper that wasn't printed, where the page may say otherwise once it can print it, or can't at all. */
  const setSaid = useCallback((words: string | null, kind?: AllergyPaper, couldNot?: boolean) => { setWords(words === null ? null : { words, kind, couldNot }) }, [])
  const [, look] = useState(0)
  // As it is now, for a press or an answer before the page has drawn it.
  const held = useRef(waiting)
  const change = useCallback((next: readonly Waiting[]) => { held.current = next; setWaiting(next) }, [])
  const { facilityId, patientId } = chart
  // The papers as this page last drew them: read as the page is left, before the next patient's are here.
  const drawn = useRef(papers)
  useEffect(() => {
    const of = { facilityId, patientId, subject }
    return () => {
      for (const item of held.current) {
        const paper = drawn.current[item.kind]
        if (paper?.state === 'ready' && !(paper.unsure && !item.unsure)) {
          printOnceLeft({ kind: item.kind, of, job: item.job, session: item.session, paper: paper.paper, medicines: paper.medicines ?? [], read: item.read })
        } else {
          item.job.cancel()
          sayOfLeft(of, paper?.state === 'not' ? paper.why ?? null : paper?.state === 'ready' ? paper.unsureWhy ?? NOT_PRINTED_UNSURE : NOT_PRINTED_LEFT)
        }
      }
      change([])
      setSaid(null)
    }
  }, [change, setSaid, facilityId, patientId, subject])
  useEffect(() => { drawn.current = papers })

  // Changed on another page while it waits here (the prescription's own page, in the side drawer over this one). The page
  // that changed it reads it again, and says what became of its own paper. Which medicines are on one that still waits for
  // a part of it isn't known: it goes too, as the page may hold them as they were.
  useEffect(() => onMedicineChanged((ids, on) => {
    // Its own page's change, or the whole visit's, after which a prescription's page is out of date (OrderPage.tsx).
    if (on === subject || ids.includes(subject)) return
    for (const item of held.current) {
      const paper = drawn.current[item.kind]
      if (paper?.state === 'not' || (paper?.state === 'ready' && !paper.medicines?.some(id => ids.includes(id)))) continue
      item.job.cancel()
      change(held.current.filter(other => other !== item))
      setSaid(NOT_PRINTED_CHANGED, item.kind)
      // The page is drawn again as the drawer closes: it says it then.
      sayOfLeft({ facilityId, patientId, subject }, NOT_PRINTED_CHANGED)
    }
  }), [change, setSaid, facilityId, patientId, subject])
  // Signed out, or the session over: this page is still here as the prints are closed.
  useEffect(() => onPrintsClosed(() => {
    for (const item of held.current) item.job.cancel()
    change([])
    setSaid(null)
  }), [change, setSaid])
  // Also what this page itself left waiting as it was drawn again, which is known only once it is here.
  useEffect(() => {
    if (saidOfLeft({ facilityId, patientId, subject })) look(count => count + 1)
    return onLeft(() => { look(count => count + 1) })
  }, [facilityId, patientId, subject])

  // Back from the paper's tab: it may have been closed.
  const tabs = waiting.some(item => item.job.inTab)
  useEffect(() => {
    if (!tabs) return
    let later = 0
    const back = () => {
      look(count => count + 1)
      window.clearTimeout(later)
      later = window.setTimeout(() => { look(count => count + 1) }, CLOSED_BY_MS)
    }
    document.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    return () => {
      window.clearTimeout(later)
      document.removeEventListener('visibilitychange', back)
      window.removeEventListener('focus', back)
    }
  }, [tabs])

  const asking = useRef(false)
  /** The paper of each kind asked for last. */
  const latest = useRef<Partial<Record<AllergyPaper, PrintJob>>>({})
  /** The one whose PDF is made: let go as this page changes what is on it. */
  const making = useRef<{ readonly kind: AllergyPaper; readonly job: PrintJob } | null>(null)
  useEffect(() => {
    const now = ({ kind }: { readonly kind: AllergyPaper }): PaperNow => papers[kind] ?? { state: 'reading' }
    const made = making.current
    if (made && now(made).state !== 'ready') {
      making.current = null
      if (made.job.drop?.()) setSaid(NOT_PRINTED_SINCE, made.kind)
    }
    const without = (gone: Waiting) => held.current.filter(item => item !== gone)
    for (const item of held.current) {
      if (!sameSession(item.session, sessionNow())) {
        item.job.cancel()
        change(without(item))
        return
      }
      const paper = now(item)
      const nowUnsure = paper.state === 'ready' && paper.unsure === true && !item.unsure
      const closed = item.job.tabClosed?.() === true
      if (paper.state !== 'not' && !nowUnsure && !closed) continue
      item.job.cancel()
      change(without(item))
      if (paper.state === 'not') setSaid(paper.why ?? null, item.kind, true)
      else setSaid(paper.state === 'ready' && nowUnsure ? paper.unsureWhy ?? NOT_PRINTED_UNSURE : NOT_PRINTED_CLOSED)
      return
    }
    // As it is now, not as drawn: another page may have taken the turn in this same moment.
    if (printing || turnTaken()) return
    for (const item of held.current) {
      const paper = now(item)
      if (!item.allergies || paper.state !== 'ready') continue
      if (locked(item.job)) {
        if (asking.current) return
        asking.current = true
        void nextStaffSessionChange().then(() => { asking.current = false; look(count => count + 1) })
        return
      }
      change(without(item))
      if (item.job.inTab && document.visibilityState !== 'hidden') setSaid(PAPER_IN_TAB)
      making.current = item
      const of = { facilityId, patientId, subject }
      const isMade = whileMade({ job: item.job, of, medicines: paper.medicines ?? [], say: words => { setSaid(words, item.kind); sayOfLeft(of, words) } })
      const job: PrintJob = { ...item.job, run: (root, done, tell) => item.job.run(root, () => { isMade(); done() }, tell) }
      print(item.kind, paper.paper(item.allergies), job, what => {
        // It was asked for again since: that one says what becomes of it.
        if (what !== 'page' && latest.current[item.kind] !== item.job) return
        if (what === 'refused') setSaid(refusedText(item.kind), item.kind)
        // The page prints it itself after all, or nobody sees it.
        else setSaid(what === 'closed' ? NOT_PRINTED_CLOSED : null)
      })
      return
    }
  })

  const press = (kind: AllergyPaper) => {
    const of = { facilityId, patientId, subject }
    if (leftWaits(kind, of)) return
    const same = held.current.find(item => item.kind === kind)
    if (same) {
      if (!same.job.tabClosed?.()) return
      same.job.cancel()
      change(held.current.filter(item => item !== same))
    }
    const paper = papers[kind]
    sayOfLeft(of, null)
    setSaid(paper?.state === 'not' ? paper.why ?? null : null, kind, true)
    if (paper?.state === 'not') return
    askedAgain(kind, of)
    const read = readPaperAllergies(chart)
    const job = startPaper(kind)
    latest.current[kind] = job
    change([...held.current, { kind, job, session: sessionNow(), unsure: paper?.state === 'ready' && paper.unsure === true, allergies: null, read }])
    void read.then(allergies => {
      if (held.current.some(item => item.job === job)) change(held.current.map(item => item.job === job ? { ...item, allergies } : item))
    })
  }

  /** "Print it again" only where it can be, and "Open it again" only until it was. */
  const nowOf = ({ words, kind, couldNot }: NonNullable<typeof said>): string => {
    const paper = kind && papers[kind]
    if (paper?.state === 'not') return paper.why ?? words
    return couldNot && paper?.state === 'ready' ? NOT_PRINTED_AGAIN : words
  }

  return {
    press,
    /** Whether a paper pressed is not printed yet. */
    waits: (kind: AllergyPaper) => waiting.some(item => item.kind === kind) || leftWaits(kind, { facilityId, patientId, subject }),
    /** What to say beside the buttons, in a status region. */
    status: waiting.length > 0 ? GETTING_READY : said ? nowOf(said) : (Object.keys(papers).length > 0 ? saidOfLeft({ facilityId, patientId, subject }) : null),
    print, start, area,
  }
}
