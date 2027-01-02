import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Badge, cx } from '../../../kasuwa/ui'

/*
 * Health checks as closed rows (owner, 29 Dec 2026): each group is one row, opened by a tap, one open at a time, so the
 * whole of a person's checks fits a phone. What is in a closed row stays on the page, only not shown: closing never loses
 * typing. Its prompts are drawn in full under the row itself, open or closed, and so is the mark for what needs checking.
 */

/** Said on a row nothing is recorded in. */
export const NOT_DONE = 'Not done'
/** On a closed row with something inside that can't be saved as it is. */
export const ROW_NEEDS_CHECKING = 'Check this'
/** On a row that starts with what the last person had. */
export const SAME_AS_LAST = 'Same as last person'

/**
 * Which rows are open: none at first, and one at a time by hand. `toggle` is the row's own button: it stays where it is on the
 * screen as the row that was open above it closes, so the row tapped never jumps out of sight; `unfinished` rows (a value in
 * them can't be saved as it is) don't close for another. `open` is the page's own: every row that needs looking at.
 */
export function useOpenRow() {
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set())
  const held = useRef<{ readonly button: HTMLElement; readonly top: number } | null>(null)
  useLayoutEffect(() => {
    const from = held.current
    held.current = null
    const moved = from ? from.button.getBoundingClientRect().top - from.top : 0
    if (moved) window.scrollBy(0, moved)
  }, [shown])
  const toggle = useCallback((row: string, button: HTMLElement, unfinished?: ReadonlySet<string>) => {
    held.current = { button, top: button.getBoundingClientRect().top }
    setShown(current => (current.has(row) ? new Set([...current].filter(other => other !== row))
      : new Set([row, ...[...current].filter(other => unfinished?.has(other))])))
  }, [])
  const open = useCallback((...rows: readonly string[]) => {
    setShown(current => (rows.every(row => current.has(row)) ? current : new Set([...current, ...rows])))
  }, [])
  return { shown, open, toggle }
}

export function CheckRow({ id, title, summary, done, open, onToggle, needsChecking = false, tag, foot, long = false, children }: {
  readonly id: string
  readonly title: string
  /** What is recorded, in a few words, or that nothing is. */
  readonly summary: string
  readonly done: boolean
  readonly open: boolean
  readonly onToggle: (button: HTMLElement) => void
  /** A red note is inside, or a value that can't be saved as it is. */
  readonly needsChecking?: boolean
  readonly tag?: string
  /** Words more than readings: cut after two lines. Readings are never cut. */
  readonly long?: boolean
  /** Always shown, open or closed: the prompts its readings give. */
  readonly foot?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 border-t border-line p-0 pt-3 first:border-t-0 first:pt-0" aria-labelledby={id}>
      <legend className="sr-only">{title}</legend>
      <h3 className="m-0">
        <button type="button" aria-expanded={open} aria-controls={`${id}-panel`} onClick={event => onToggle(event.currentTarget)}
          className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left hover:bg-subtle focus-visible:outline-2 focus-visible:outline-[var(--focus-ring-color)]">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span id={id} className="text-title-3 text-ink">{title}</span>
            <span className={cx(long && 'line-clamp-2', 'text-[0.8125rem] leading-snug font-normal break-words', done ? 'text-ink-2' : 'text-ink-3')}>{summary}</span>
            {tag ? <span className="text-[0.8125rem] font-medium text-brand-ink">{tag}</span> : null}
          </span>
          {needsChecking && !open ? <Badge size="sm" tone="danger">{ROW_NEEDS_CHECKING}</Badge> : null}
          <ChevronDown className={cx('size-5 shrink-0 text-ink-3 transition-transform motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
        </button>
      </h3>
      <div id={`${id}-panel`} hidden={!open} className="flex flex-col gap-3">{children}</div>
      {foot}
    </fieldset>
  )
}
