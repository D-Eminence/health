import { useCallback, useSyncExternalStore } from 'react'
import type { HandOverInput } from '../../../staff/labWalkIns'
import { staffSessionGeneration } from '../../../staff/session'
import { isLostAnswer, type CommerceResult } from '../commerce/api'
import { settles } from '../commerce/stillUnsure'
import { HAND_OVER_WORDS, type Draft } from './handOver'
import { WALK_IN_BEFORE_THE_KEY } from './walkInAnswer'

/*
 * What was pressed on the sheets that give out a result (GiveResult.tsx). It is kept beside the pages, not by them: the card goes
 * while nothing may be given out, and the result with each way out of it, and what was known of an earlier try would go with them.
 * In this module's memory only, never stored, and for the staff session that pressed it: a page loaded anew knows nothing of it,
 * and there "Handed over" says what was written down.
 */

/** One hand-over as it is sent, of whom, and as it was ticked. */
export interface Press {
  readonly sent: string; readonly key: string; readonly body: HandOverInput; readonly draft: Draft
  /** The staff session it was pressed in. */
  readonly session: number
  /** The tests of it whose pages still speak of it. */
  about: readonly string[]
  /** The sheet it was pressed on last. */
  sheet: number
  /** How many of its answers are still to come. */
  awaiting: number
  /** An answer to it was lost, and none since says what became of it. */
  lost: boolean
  /** Nobody knows whether it was written down: an answer was lost, or its page was left before one came. */
  unsure: boolean
  /** The server wrote it down. */
  written: boolean
  /** How many times it went out: its paper printed, its file shared or saved. */
  out: number
  /** How many times this device's share list is open for it: until it closes, nobody knows. */
  sharing: number
}
/** Nothing takes one off the server's list again, so one that is there, or may be, and never left is not forgotten in silence. */
const isLeft = ({ unsure, written, out, sharing }: Press) => sharing === 0 && (unsure || (written && out === 0))
/**
 * Whether pressing what `sent` says is this one again, with its key. Of one nobody knows the fate of it always is, so it can't be
 * written down twice; any other only while its own sheet is open. Later, the same is another hand-over.
 */
export const isAgain = (press: Press, sent: string, sheet: number) => press.sent === sent && (press.unsure || press.sheet === sheet)

interface Kept { readonly generation: number; readonly pressed: readonly Press[]; /** What is left of them, as last noted. */ readonly left: readonly Press[]; /** The number of the sheet opened last. */ readonly sheet: number }
let kept: Kept = { generation: staffSessionGeneration(), pressed: [], left: [], sheet: 0 }
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
/** What an earlier staff session pressed is not this one's to see. */
function current(): Kept {
  const generation = staffSessionGeneration()
  if (kept.generation !== generation) kept = { ...kept, generation, pressed: [], left: [] }
  return kept
}
function keep(change: Partial<Kept>) {
  const next = { ...current(), ...change }
  kept = { ...next, left: next.pressed.filter(isLeft) }
  listeners.forEach(listener => listener())
}

const testsOf = (body: HandOverInput) => body.results.map(result => result.workItemId)

/** What was pressed of one test's result. */
export function useTries(workItemId: string) {
  const { left, sheet } = useSyncExternalStore(subscribe, current)
  const about = (press: Press) => press.about.includes(workItemId)
  /** To be called after each change of a press. */
  const note = useCallback((press: Press) => {
    if (press.session !== staffSessionGeneration()) return
    const { pressed } = current()
    keep({ pressed: pressed.includes(press) ? pressed : [...pressed, press] })
  }, [])
  return {
    left: left.filter(about), sheet, note,
    /** One that is pressed for the first time. */
    press: (of: Pick<Press, 'sent' | 'body' | 'draft'>): Press => ({ ...of, key: crypto.randomUUID(), session: staffSessionGeneration(), about: testsOf(of.body), sheet, awaiting: 0, lost: false, unsure: false, written: false, out: 0, sharing: 0 }),
    answered: (press: Press, came: CommerceResult<unknown>) => {
      press.awaiting -= 1
      press.written ||= came.ok
      press.lost = isLostAnswer(came) || (press.lost && !settles(came, HAND_OVER_WORDS, WALK_IN_BEFORE_THE_KEY))
      press.unsure = !press.written && (press.lost || press.awaiting > 0)
      note(press)
    },
    /** One that was thought to have gone out didn't: each of its pages speaks of it, also where it was forgotten since. */
    notOut: (press: Press) => { press.out -= 1; press.about = testsOf(press.body); note(press) },
    again: (sent: string): Press | null => current().pressed.find(press => isAgain(press, sent, sheet)) ?? null,
    /**
     * A sheet of this `form` opens, and takes up the one nobody knows the fate of that it would send again; `stands` is whether the
     * page would still send a press as it was sent. What is left of the tries before it: all, until one went out since, as then they
     * were said beside it. After that only one whose answer is still to come or whose share list is open, and one nobody knows the fate
     * of that can still be sent again, until somebody does.
     */
    begin: (form: HandOverInput['form'], stands: (press: Press) => boolean): Press | null => {
      const { pressed, sheet: before } = current()
      const over = pressed.some(press => about(press) && press.out > 0) ? pressed.filter(press => about(press) && press.awaiting === 0 && press.sharing === 0 && !(press.unsure && stands(press))) : []
      // The page of another test on the same paper was told nothing.
      for (const press of over) press.about = press.about.filter(test => test !== workItemId)
      const still = pressed.filter(press => press.about.length > 0)
      const again = still.filter(press => press.unsure && press.body.form === form && stands(press)).at(-1) ?? null
      if (again) again.sheet = before + 1
      keep({ pressed: still, sheet: before + 1 })
      return again
    },
  }
}
export type Tries = ReturnType<typeof useTries>

/** What is said of them, in the sheet and on the page. */
export function leftText(left: readonly Press[]): string {
  const never = (form: HandOverInput['form'], what: string) => left.some(press => !press.unsure && press.body.form === form)
    ? `An earlier try stands under “Handed over” as given out, though ${what}.` : ''
  return [left.some(({ unsure }) => unsure) ? 'We don’t know yet if an earlier try was written down. Look under “Handed over” on this page before you give it out again.' : '',
    never('paper', 'nothing was printed'), never('file', 'the file wasn’t sent')].filter(Boolean).join(' ')
}
