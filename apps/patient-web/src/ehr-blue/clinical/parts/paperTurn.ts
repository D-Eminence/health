/*
 * One paper prints at a time, of every page open: a page in a side drawer and the one under it, and a paper whose page
 * was left while it waited (leftPapers.ts). Two on the page together would both come out, twice.
 */

let taken: symbol | null = null
const listeners = new Set<() => void>()
const tell = () => { for (const listener of [...listeners]) listener() }

/** Whether a paper is printing. */
export const turnTaken = (): boolean => taken !== null

/** Called whenever a paper begins or ends; returns an undo. */
export function onTurn(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** A paper prints now: returns how it ends. One printed in its own press takes the turn from the one before. */
export function takeTurn(): () => void {
  const mine = Symbol('paper')
  taken = mine
  tell()
  return () => {
    if (taken !== mine) return
    taken = null
    tell()
  }
}
