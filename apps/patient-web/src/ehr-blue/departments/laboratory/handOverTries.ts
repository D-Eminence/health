import { useCallback, useRef, useState } from 'react'
import type { HandOverInput } from '../../../staff/labWalkIns'
import type { CommerceResult } from '../commerce/api'
import { useStillUnsure } from '../commerce/stillUnsure'
import { HAND_OVER_WORDS, type Draft } from './handOver'
import { WALK_IN_BEFORE_THE_KEY } from './walkInAnswer'

/*
 * What was pressed on the sheets that give out a result (GiveResult.tsx). The page with the list of results holds it (Results.tsx),
 * not the card: the card goes while nothing may be given out, and with each way back to the list, and what it knew of an earlier
 * try would go with it.
 */

/** One hand-over as it is sent, of whom, and as it was ticked. */
export interface Press {
  readonly sent: string; readonly key: string; readonly body: HandOverInput; readonly draft: Draft
  /** The sheet it was pressed on last. */
  sheet: number
  /** Its answer was lost, or its page was left before one came, and none since says that it was written down. */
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

/** Everything pressed since the list was opened; gives what was pressed of one test. */
export function useTries() {
  const stillUnsure = useStillUnsure(HAND_OVER_WORDS, WALK_IN_BEFORE_THE_KEY)
  const all = useRef<readonly Press[]>([])
  const [left, setLeft] = useState<readonly Press[]>([])
  const [sheet, setSheet] = useState(0)
  /** To be called after each change of a press. */
  const note = useCallback((press: Press) => {
    if (!all.current.includes(press)) all.current = [...all.current, press]
    setLeft(all.current.filter(isLeft))
  }, [])
  const answered = useCallback((press: Press, came: CommerceResult<unknown>) => {
    press.written ||= came.ok
    press.unsure = stillUnsure(press.key, came) && !press.written
    note(press)
  }, [stillUnsure, note])
  const again = (sent: string): Press | null => all.current.find(press => isAgain(press, sent, sheet)) ?? null
  return (workItemId: string) => {
    const about = (press: Press) => press.body.results.some(result => result.workItemId === workItemId)
    return {
      left: left.filter(about), sheet, note, answered, again,
      /**
       * A sheet opens. What is left of the tries before it: one nobody knows the fate of until somebody does, and any other unless
       * one went out since, as then that was said beside it.
       */
      begin: (): readonly Press[] => {
        if (all.current.some(press => about(press) && press.out > 0)) all.current = all.current.filter(press => press.unsure || !about(press))
        const still = all.current.filter(isLeft)
        setLeft(still); setSheet(number => number + 1)
        return still.filter(about)
      },
    }
  }
}
export type Tries = ReturnType<ReturnType<typeof useTries>>

/** What is said of them, in the sheet and on the page. */
export function leftText(left: readonly Press[]): string {
  const never = (form: HandOverInput['form'], what: string) => left.some(press => !press.unsure && press.body.form === form)
    ? `An earlier try stands under “Handed over” as given out, though ${what}.` : ''
  return [left.some(({ unsure }) => unsure) ? 'We don’t know yet if an earlier try was written down. Look under “Handed over” on this page before you give it out again.' : '',
    never('paper', 'nothing was printed'), never('file', 'the file wasn’t sent')].filter(Boolean).join(' ')
}
