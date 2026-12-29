import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { formatDate, formatDateTime, lagosDay } from '@hid/ui/display'
import { naira } from '../ehr-blue/departments/commerce/money'
import { LoadingRows } from '../kasuwa/parts'
import { Alert, Button, cx, Field, Input } from '../kasuwa/ui'
import { newIdempotencyKey } from './api'
import { partnerProblem } from './words'

/** Money and dates as every Health ID page writes them: kobo as naira (en-NG), days and moments in Lagos. */
export const money = (kobo: number | null | undefined) => kobo === null || kobo === undefined ? 'Not shown' : naira(kobo)
export const day = (value: string | null | undefined) => formatDate(value, 'Not given')
export const moment = (value: string | null | undefined) => formatDateTime(value, 'Not given')

export interface Read<T> {
  readonly data: T | null
  readonly loading: boolean
  /** The words to show when the read failed; a hub-wide refusal (503, 428, 401) moves the whole hub instead. */
  readonly error: string | null
  /** The refusal itself, for a page that branches on its code. */
  readonly failure: unknown
  readonly reload: () => void
}

/** A read for a page: loading, its data, a failure in plain words, and Try again. A new `load` starts again. */
export function usePartnerRead<T>(load: () => Promise<T>, what: string): Read<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  const [revision, setRevision] = useState(0)
  const loaded = useRef(load)
  useEffect(() => {
    if (loaded.current !== load) { loaded.current = load; setData(null) }
    let active = true
    setLoading(true)
    setError(null)
    setFailure(null)
    load().then(value => { if (active) setData(value) })
      .catch(reason => {
        if (!active) return
        setFailure(reason)
        setError(partnerProblem(reason, `We couldn’t load ${what}. Try again.`))
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [load, what, revision])
  const reload = useCallback(() => setRevision(value => value + 1), [])
  return { data, loading, error, failure, reload }
}

/**
 * One Idempotency-Key per change (contract section 7): the same key for every retry of a form until it succeeds, so
 * a second press or a lost answer never makes a second change; a fresh one for the next change.
 */
export function useWriteKey(): { readonly key: () => string; readonly done: () => void } {
  const current = useRef<string | null>(null)
  return {
    key: () => (current.current ??= newIdempotencyKey()),
    done: () => { current.current = null },
  }
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages <= 1) return null
  return <nav className="flex flex-wrap items-center gap-3 text-[13px] text-ink-2" aria-label="Pages">
    <Button size="sm" icon={ChevronLeft} disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
    <span aria-current="page">Page {page} of {pages}</span>
    <Button size="sm" iconRight={ChevronRight} disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
  </nav>
}

/** A table that scrolls sideways inside its card on a narrow screen, never the page. */
export function DataTable({ headings, children, label }: { headings: readonly string[]; children: ReactNode; label: string }) {
  return <div className="overflow-x-auto rounded-xl bg-surface ring-1 ring-line">
    <table className="w-full min-w-[36rem] border-collapse text-left text-sm" aria-label={label}>
      <thead className="bg-tray text-[13px] text-ink-3"><tr>{headings.map(heading =>
        <th key={heading} scope="col" className="px-4 py-2.5 font-medium whitespace-nowrap">{heading}</th>)}</tr></thead>
      <tbody className="divide-y divide-line text-ink">{children}</tbody>
    </table>
  </div>
}

export function Cell({ children, className }: { children: ReactNode; className?: string }) {
  return <td className={cx('px-4 py-3 align-top', className)}>{children}</td>
}

/** A page of the hub: its heading, an optional line under it and actions, then the page. */
export function PartnerPage({ title, description, actions, children, back }: {
  title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; back?: { to: string; label: string }
}) {
  return <div className="flex flex-col gap-6">
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0 flex-[1_1_20rem]">
        {back && <Button variant="link" size="sm" icon={ChevronLeft} to={back.to}>{back.label}</Button>}
        <h1 tabIndex={-1} className="m-0 text-title-1 break-words text-ink outline-none">{title}</h1>
        {description && <p className="m-0 mt-1 max-w-2xl text-sm text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </div>
    {children}
  </div>
}

/** A read's loading, failure (with Try again) or data, the same on every page. */
export function ReadState<T>({ read, what, children }: { read: Read<T>; what: string; children: (data: T) => ReactNode }) {
  if (read.loading && !read.data) return <LoadingRows label={`Loading ${what}`} />
  if (!read.data) {
    return <Alert intent="error" title={`Couldn’t load ${what}`} action={<Button size="sm" onClick={read.reload}>Try again</Button>}>
      {read.error ?? `We couldn’t load ${what}. Try again.`}</Alert>
  }
  return <>{children(read.data)}</>
}

/** From and to days (Lagos, inclusive), never later than today. Empty means no limit. */
export function DateRange({ id, from, to, onChange }: {
  id: string; from: string; to: string; onChange: (range: { from: string; to: string }) => void
}) {
  const today = lagosDay()
  return <div className="flex flex-wrap items-end gap-2">
    <Field label="From" htmlFor={`${id}-from`}>
      <Input id={`${id}-from`} type="date" max={to || today} value={from} onChange={event => onChange({ from: event.target.value, to })} />
    </Field>
    <Field label="To" htmlFor={`${id}-to`}>
      <Input id={`${id}-to`} type="date" min={from || undefined} max={today} value={to} onChange={event => onChange({ from, to: event.target.value })} />
    </Field>
  </div>
}
