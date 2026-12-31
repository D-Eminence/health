import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { onPrintsClosed, type PrintJob } from '../../../print/printPaper'
import { nextStaffSessionChange, staffSessionActor, staffSessionGeneration, staffSessionReadyFor } from '../../../staff/session'
import { paperName, type PaperKind } from './clinicalPrint'
import type { PaperAllergies } from './paperAllergies'
import { onTurn, takeTurn, turnTaken } from './paperTurn'

/*
 * A paper whose page was left while the patient's allergies were read for it: a side drawer closed, another page opened,
 * the page under a drawer drawn again as the drawer closes. It prints all the same, as its page last held it. And what to
 * say of a paper that didn't, on the next page of that patient which prints.
 */

/** Said on the page from the press until the paper prints. */
export const GETTING_READY = 'Getting the paper ready to print…'
/** The page was left while a part of the paper itself was still being read. */
export const NOT_PRINTED_LEFT = 'Not printed: the page was left before the paper was ready. Print it again.'
export const NOT_PRINTED_CHANGED = 'Not printed: a medicine on it may have changed since. Print it again.'
export const NOT_PRINTED_VISIT_CHANGED = 'Not printed: the visit may have changed since. Print it again.'
export const NOT_PRINTED_CLOSED = 'Not printed: its tab was closed before the paper was ready. Print it again.'
/** The page couldn't print it then, and can now ("Try again" has read it). */
export const NOT_PRINTED_AGAIN = 'Not printed. Print it again.'
/** The browser refused to print it. Another paper may have printed just before or after: it says which one didn't. */
export const refusedText = (kind: PaperKind) => `${paperName(kind)} not printed. Print it again.`

/** Whose paper, and of what (a visit, a prescription). */
export interface PaperOf {
  readonly facilityId: string
  readonly patientId: string
  readonly subject: string
}

/** Who is signed in: a paper prints only for the account, in the session, that asked for it. */
export interface PaperSession { readonly generation: number; readonly account: string | null }
export const sessionNow = (): PaperSession => ({ generation: staffSessionGeneration(), account: staffSessionActor() })
export const sameSession = (one: PaperSession, other: PaperSession) => one.generation === other.generation && one.account === other.account

export interface LeftPaper {
  readonly kind: PaperKind
  readonly of: PaperOf
  readonly job: PrintJob
  /** As it was at the press. */
  readonly session: PaperSession
  /** The paper as its page last held it. */
  readonly paper: (allergies: PaperAllergies) => ReactNode
  /** The prescriptions on it. */
  readonly medicines: readonly string[]
  readonly read: Promise<PaperAllergies>
}

/** How long a page opened later still says why a paper wasn't printed. */
const SAID_FOR_MS = 15_000
let said: { readonly of: PaperOf; readonly words: string; readonly until: number } | null = null
const waiting = new Set<LeftPaper>()
const listeners = new Set<() => void>()
const samePatient = (one: PaperOf, other: PaperOf) => one.facilityId === other.facilityId && one.patientId === other.patientId

/** What to say of this patient's paper on a page that isn't the one it was asked for on, or null. */
export function saidOfLeft(of: PaperOf): string | null {
  if ([...waiting].some(item => samePatient(item.of, of))) return GETTING_READY
  return said && samePatient(said.of, of) && Date.now() < said.until ? said.words : null
}

/** Called whenever that changes; returns an undo. */
export function onLeft(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Says it on the pages of this patient that print; null once another paper is asked for. */
export function sayOfLeft(of: PaperOf, words: string | null): void {
  if (words === null && !(said && samePatient(said.of, of))) return
  said = words === null ? null : { of, words, until: Date.now() + SAID_FOR_MS }
  for (const listener of [...listeners]) listener()
}

/** Whether this very paper waits already, from before its page was drawn again. */
export function leftWaits(kind: PaperKind, of: PaperOf): boolean {
  return [...waiting].some(item => item.kind === kind && samePatient(item.of, of) && item.of.subject === of.subject)
}

/** A paper whose PDF is being made. `say`: where its page says that it isn't printed after all. */
interface PaperMade {
  readonly job: PrintJob
  readonly of: PaperOf
  readonly medicines: readonly string[]
  readonly say: (words: string) => void
}
const made = new Set<PaperMade>()
/** Its PDF is made from now on: a medicine changed meanwhile, on any page, lets it go. Returns how that ends. */
export function whileMade(paper: PaperMade): () => void {
  made.add(paper)
  return () => { made.delete(paper) }
}

type MedicineChanged = (ids: readonly string[], on: string, answered: boolean) => void
const changes = new Set<MedicineChanged>()
/**
 * Called with the prescriptions that were changed, the visit whose page changed them all, and whether the change was
 * answered; returns an undo.
 */
export function onMedicineChanged(listener: MedicineChanged): () => void {
  changes.add(listener)
  return () => { changes.delete(listener) }
}

/**
 * Prescriptions are changed, or may have been: no paper that waits, or is being made, names one as it was. Said as the
 * change is sent, and again once it is `answered`, or no answer will come. `on`: the visit, where it was changed as a whole, whose papers that wait go too; its own page,
 * or the prescription's, knows by itself what becomes of its papers.
 */
export function medicineMayHaveChanged(ids: string | readonly string[], { on = '', answered = false } = {}): void {
  const changed = typeof ids === 'string' ? [ids] : ids
  for (const item of [...made]) {
    const named = item.medicines.some(id => changed.includes(id))
    if ((named || item.of.subject === on) && item.job.drop?.()) item.say(named ? NOT_PRINTED_CHANGED : NOT_PRINTED_VISIT_CHANGED)
  }
  for (const item of [...waiting]) {
    if (item.medicines.some(id => changed.includes(id))) drop(item, NOT_PRINTED_CHANGED)
    else if (item.of.subject === on) drop(item, NOT_PRINTED_VISIT_CHANGED)
  }
  for (const listener of [...changes]) listener(changed, on, answered)
}

function drop(item: LeftPaper, words: string | null) {
  if (!waiting.delete(item)) return
  item.job.cancel()
  sayOfLeft(item.of, words)
}

/** The papers on the page now, by how each is taken off it. `again`: that paper has been asked for again since. */
const shown = new Map<() => void, { readonly item: LeftPaper; again: boolean }>()

/** This very paper is asked for again: that one says what becomes of it, not one that is on the page from before. */
export function askedAgain(kind: PaperKind, of: PaperOf): void {
  for (const paper of shown.values()) {
    if (paper.item.kind === kind && samePatient(paper.item.of, of) && paper.item.of.subject === of.subject) paper.again = true
  }
}

// Signed out, or the session over: nothing of a patient is printed after it, nor stays on the page.
onPrintsClosed(() => {
  for (const item of [...waiting]) drop(item, null)
  for (const takeOff of [...shown.keys()]) takeOff()
  made.clear()
  said = null
})

/** Prints it once its allergies are read, the session is there and no other paper prints. */
export function printOnceLeft(item: LeftPaper): void {
  const { generation, account } = item.session
  // Signed out, or somebody else signed in, since the press: a page goes only after the prints were closed (staff/App.tsx).
  if (!sameSession(item.session, sessionNow())) return item.job.cancel()
  waiting.add(item)
  sayOfLeft(item.of, null)
  for (const listener of [...listeners]) listener()
  const wait = async () => {
    const allergies = await item.read
    while (waiting.has(item)) {
      if (item.job.tabClosed?.()) return drop(item, NOT_PRINTED_CLOSED)
      // Throws once the session has ended. Behind the paper's own tab the page is out of view, which is no lock.
      const ready = staffSessionReadyFor(generation)
      if (staffSessionActor() !== account) return drop(item, null)
      if (account !== null && !ready && !(item.job.inTab && document.visibilityState === 'hidden')) await nextStaffSessionChange()
      else if (turnTaken()) await new Promise<void>(next => { const undo = onTurn(() => { undo(); next() }) })
      else return show(item, allergies)
    }
  }
  wait().catch(() => { drop(item, null) })
}

function show(item: LeftPaper, allergies: PaperAllergies) {
  waiting.delete(item)
  const place = document.createElement('div')
  place.setAttribute('data-clinical-print', item.kind)
  place.setAttribute('aria-hidden', 'true')
  const root = createRoot(place)
  const release = takeTurn()
  const isMade = whileMade({ job: item.job, of: item.of, medicines: item.medicines, say: words => { sayOfLeft(item.of, words) } })
  let undo = () => {}
  const takeOff = () => {
    if (!shown.delete(takeOff)) return
    isMade()
    release()
    undo()
    place.remove()
    // Not while React draws: a print can end inside a page's own drawing.
    queueMicrotask(() => { root.unmount() })
  }
  const mine = { item, again: false }
  shown.set(takeOff, mine)
  document.body.appendChild(place)
  flushSync(() => { root.render(item.paper(allergies)) })
  undo = item.job.run(place, takeOff, what => {
    if (what !== 'page' && !mine.again) sayOfLeft(item.of, what === 'closed' ? NOT_PRINTED_CLOSED : refusedText(item.kind))
  })
  for (const listener of [...listeners]) listener()
}
