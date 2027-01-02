import type { ReactNode } from 'react'
import { cx } from '../../../kasuwa/ui'

/** One thing to tick, large enough for a thumb. What somebody vouches for is never ticked beforehand. */
export function Tick({ id, on, onTick, describedBy, children }: {
  readonly id: string; readonly on: boolean; readonly onTick: (on: boolean) => void; readonly describedBy?: string; readonly children: ReactNode
}) {
  return <label htmlFor={id} className={cx('flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ring-1 ring-inset transition-colors',
    on ? 'bg-success-soft ring-success/40' : 'bg-surface ring-line-strong hover:bg-subtle')}>
    <input id={id} type="checkbox" checked={on} aria-describedby={describedBy} onChange={event => onTick(event.target.checked)}
      className="m-0 size-6 shrink-0 cursor-pointer accent-[var(--color-success)]" />
    <span className="min-w-0 text-[0.9375rem] text-ink [overflow-wrap:anywhere]">{children}</span>
  </label>
}

/** One of several to choose, as large as a Tick. */
export function Choose({ id, name, on, onChoose, describedBy, disabled, children }: {
  readonly id: string; readonly name: string; readonly on: boolean; readonly onChoose: () => void; readonly describedBy?: string; readonly disabled?: boolean; readonly children: ReactNode
}) {
  return <label htmlFor={id} className={cx('flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ring-1 ring-inset transition-colors',
    on ? 'bg-brand-soft ring-brand/40' : 'bg-surface ring-line-strong hover:bg-subtle')}>
    <input id={id} type="radio" name={name} checked={on} disabled={disabled} aria-describedby={describedBy} onChange={onChoose} className="m-0 size-5 shrink-0 cursor-pointer accent-[var(--color-brand)]" />
    <span className="min-w-0 text-[0.9375rem] text-ink [overflow-wrap:anywhere]">{children}</span>
  </label>
}
