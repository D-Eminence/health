import type { WalkInCall, WalkInRow } from '../../../staff/labWalkIns'
import type { Tone } from '../../../kasuwa/ui'
import { waitedText } from './stage'

/*
 * What a walk-in's row on the work list asks for, and where it stands: the server says both, and the page works nothing out
 * of its own. The words are the clinical side's.
 */

const CRITICAL: Readonly<Record<string, string>> = { check_first: 'Critical: check now.', release_first: 'Critical: release now.', needed: 'Critical: call needed.' }
const CALLS: Readonly<Record<string, string>> = {
  correction: 'The result changed. Tell them.', ended: 'The result was taken back. Tell them.', new_sample: 'A new sample is needed. Call the patient.',
}
/** A call this page doesn't know is still a call. */
export const callText = ({ about, state }: WalkInCall): string => about === 'critical' ? CRITICAL[state ?? ''] ?? CRITICAL.needed! : CALLS[about] ?? 'Call needed.'

/** How long a result with no flag waits for its check before it goes up. */
const UNFLAGGED_MS = 30 * 60_000
const longUnflagged = ({ flagNotSet, waitingCheckSince }: WalkInRow, now: number) => flagNotSet && waitingCheckSince !== null && now - Date.parse(waitingCheckSince) > UNFLAGGED_MS

/** Who comes first: a call, then what has to be done again, then a result waiting long with no flag. Three is everybody else, in the list's own order. */
export function walkInRank(row: WalkInRow | null, now = Date.now()): 0 | 1 | 2 | 3 {
  if (!row || row.ended) return 3
  return row.call ? 0 : row.checkAgain || row.swap || row.takeAgain ? 1 : longUnflagged(row, now) ? 2 : 3
}

export interface RowWords { readonly text: string; readonly tone: Extract<Tone, 'danger' | 'warn' | 'neutral'> }
/** What is said on the row, the most urgent first. */
export function walkInSays(row: WalkInRow | null, now = Date.now()): RowWords[] {
  if (!row) return []
  if (row.ended) return [{ text: 'Cancelled or ended', tone: 'neutral' }]
  const waiting = row.flagNotSet ? waitedText(row.waitingCheckSince, now) : null
  const all: (RowWords | false)[] = [
    row.call !== null && { text: callText(row.call), tone: row.call.about === 'critical' ? 'danger' : 'warn' },
    row.swap !== null && { text: 'The sample may be someone else’s.', tone: 'warn' },
    row.checkAgain && { text: 'Sex or age changed. Save, check and release it again.', tone: 'warn' },
    row.notForAge && { text: 'Not for this age.', tone: 'warn' },
    row.takeAgain && row.call?.about !== 'new_sample' && { text: 'A new sample is needed.', tone: 'warn' },
    row.flagNotSet && { text: `Flag not set. Waiting for a check${waiting && waiting !== 'just now' ? `: ${waiting}` : ''}.`, tone: 'neutral' },
  ]
  return all.filter((words): words is RowWords => words !== false)
}
