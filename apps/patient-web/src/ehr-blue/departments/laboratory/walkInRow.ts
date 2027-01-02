import type { WalkInCall, WalkInRow } from '../../../staff/labWalkIns'
import type { Tone } from '../../../kasuwa/ui'
import { stepOf } from './calls'
import { ENDED, waitedText } from './stage'

/*
 * What a walk-in's row on the work list asks for, and where it stands: the server says both, and the page works nothing out
 * of its own. The words are the clinical side's.
 */

const CRITICAL: Readonly<Record<string, string>> = { check_first: 'Critical: check now.', release_first: 'Critical: release now.', needed: 'Critical: call needed.' }
const CALLS: Readonly<Record<string, string>> = {
  correction: 'The result changed. Tell them.', ended: 'The result was taken back. Tell them.', new_sample: 'A new sample is needed. Call the patient.',
}
export const MAY_BE_SWAPPED = 'The sample may be someone else’s.'

/**
 * What the call is about. Where it has to be settled first whose sample it is (`settle`), nobody is told about the result yet, or
 * without its value. A call this page doesn't know is still a call.
 */
export const callText = ({ about, state }: WalkInCall, settle = false): string => settle ? about === 'critical' ? 'Critical. Don’t say the value yet.' : 'The result changed. Don’t tell them yet.'
  : about === 'critical' ? CRITICAL[state ?? ''] ?? CRITICAL.needed! : CALLS[about] ?? 'Call needed.'

/** How long a result with no flag waits for its check before it goes up. */
const UNFLAGGED_MS = 30 * 60_000
const longUnflagged = ({ flagNotSet, waitingCheckSince }: WalkInRow, now: number) => flagNotSet && waitingCheckSince !== null && now - Date.parse(waitingCheckSince) > UNFLAGGED_MS

/** Who comes first: a call, then what has to be done again, then a result waiting long with no flag. Three is everybody else, in the list's own order. */
export function walkInRank(row: WalkInRow | null, now = Date.now()): 0 | 1 | 2 | 3 {
  if (!row) return 3
  // A test that was ended can still leave somebody to call, and a question to answer.
  if (row.call) return 0
  if (row.ended) return row.swap ? 1 : 3
  return row.checkAgain || row.swap || row.takeAgain ? 1 : longUnflagged(row, now) ? 2 : 3
}

export interface RowWords { readonly text: string; readonly tone: Extract<Tone, 'danger' | 'warn' | 'neutral'> }
/** What is said on the row, the most urgent first. */
export function walkInSays(row: WalkInRow | null, now = Date.now()): RowWords[] {
  if (!row) return []
  const waiting = row.flagNotSet ? waitedText(row.waitingCheckSince, now) : null
  const all: (RowWords | false)[] = [
    row.call !== null && { text: callText(row.call, stepOf({ ...row.call, swapOpen: row.swap !== null }) === 'settle'), tone: row.call.about === 'critical' ? 'danger' : 'warn' },
    row.swap !== null && { text: MAY_BE_SWAPPED, tone: 'warn' },
    ...(row.ended ? [{ text: ENDED, tone: 'neutral' as const }] : [
      row.checkAgain && { text: 'Sex or age changed. Save, check and release it again.', tone: 'warn' as const },
      row.notForAge && { text: 'Not for this age.', tone: 'warn' as const },
      row.takeAgain && row.call?.about !== 'new_sample' && { text: 'A new sample is needed.', tone: 'warn' as const },
      row.flagNotSet && { text: `Flag not set. Waiting for a check${waiting && waiting !== 'just now' ? `: ${waiting}` : ''}.`, tone: 'neutral' as const },
    ]),
  ]
  return all.filter((words): words is RowWords => words !== false)
}
