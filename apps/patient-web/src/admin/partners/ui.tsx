import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Clock3, Inbox, RotateCcw } from 'lucide-react'
import { formatDate, formatDateTime } from '@hid/ui/display'
import { isHidApiError } from '@hid/http'
import { naira } from '../../ehr-blue/departments/commerce/money'
import { Alert, Button, EmptyState } from '../../kasuwa/ui'
import { LoadingRows } from '../../kasuwa/parts'
import { Modal } from '../../kasuwa/interactive'
import { newIdempotencyKey, type AdminActor } from '../api'
import { has } from '../ui'
import { HUB_UNAVAILABLE, hubFieldProblems, hubProblem } from './words'

/** The partner codes of contract 4.2 are listed once, in navigation.ts (PARTNER_ADMIN_PERMISSIONS); these read two of them. */
export const canManage = (actor: AdminActor) => has(actor, 'platform.partner.manage')
export const canLedger = (actor: AdminActor) => has(actor, 'platform.partner.ledger')

/** Money and dates as every Health ID page writes them: kobo as naira (en-NG), days and moments in Lagos. */
export const money = (kobo: number | null | undefined) => kobo === null || kobo === undefined ? 'Not given' : naira(kobo)
export const day = (value: string | null | undefined) => formatDate(value, 'Not given')
export const moment = (value: string | null | undefined) => formatDateTime(value, 'Not given')

/**
 * Whether a read says the Partner Hub is not open here: any 503 (the flag off, the schema missing, a database failure,
 * all delivered by the gateway as 503 `UPSTREAM_UNAVAILABLE`; contract section 3), or an Identity without the hub's
 * routes at all (the router's own 404, before EARN-1 is deployed). A domain 404 (`MEMBER_NOT_FOUND`) is not this.
 */
export function hubClosed(error: unknown): boolean {
  return isHidApiError(error) && (error.status === 503
    || (error.status === 404 && (error.code === 'NOT_FOUND' || error.code === 'API_ROUTE_NOT_FOUND')))
}

export interface HubResource<T> {
  readonly data: T | null
  readonly loading: boolean
  readonly error: string | null
  /** The hub is not open (or not here): the page shows its quiet state, not an error. */
  readonly closed: boolean
  readonly reload: () => void
}

/** A read for a Partner Hub page: its data, loading, a refusal in plain words, or that the hub is not open. */
export function useHubResource<T>(load: (signal?: AbortSignal) => Promise<T>, errorMessage: string): HubResource<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [closed, setClosed] = useState(false)
  const [revision, setRevision] = useState(0)
  const loaded = useRef(load)
  useEffect(() => {
    // A new query starts empty; a reload of the same one keeps what is shown, so open dialogs stay.
    if (loaded.current !== load) { loaded.current = load; setData(null) }
    const controller = new AbortController()
    setLoading(true); setError(null)
    load(controller.signal).then(value => {
      if (!controller.signal.aborted) { setData(value); setClosed(false) }
    }).catch(reason => {
      if (controller.signal.aborted) return
      if (hubClosed(reason)) { setClosed(true); setData(null) } else setError(hubProblem(reason, errorMessage))
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [load, errorMessage, revision])
  const reload = useCallback(() => setRevision(value => value + 1), [])
  return { data, loading, error, closed, reload }
}

/** The quiet state while the Partner Hub is not open: no error, no reference, one line and Try again. */
export function HubNotOpen({ onRetry }: { onRetry?: () => void }) {
  return <EmptyState icon={Clock3} title="Partner Hub not open yet" description={HUB_UNAVAILABLE}
    action={onRetry ? <Button size="sm" icon={RotateCcw} onClick={onRetry}>Try again</Button> : undefined} />
}

/** A read's loading, not-open state, refusal (with Try again) or data, the same on every Partner Hub page. */
export function HubView<T>({ resource, children, empty, emptyTitle = 'Nothing here yet' }: {
  resource: HubResource<T>; children: (value: T) => ReactNode; empty?: (value: T) => boolean; emptyTitle?: string
}) {
  if (resource.closed) return <HubNotOpen onRetry={resource.reload} />
  if (resource.loading && resource.data === null) return <div className="overflow-hidden rounded-xl bg-surface ring-1 ring-line"><LoadingRows label="Loading" /></div>
  if (resource.error && resource.data === null) {
    return <Alert intent="error" title="Couldn’t load this"
      action={<Button size="sm" icon={RotateCcw} onClick={resource.reload}>Try again</Button>}>{resource.error}</Alert>
  }
  if (resource.data === null) return <EmptyState compact icon={Inbox} title="Nothing came back" />
  if (empty?.(resource.data)) return <EmptyState compact icon={Inbox} title={emptyTitle} />
  return <>
    {resource.loading && <p className="sr-only" role="status">Refreshing…</p>}
    {children(resource.data)}
  </>
}

/**
 * One Idempotency-Key per change (contract section 7): the same key for every retry of a form until it is saved, so a
 * second press or a lost answer never makes a second change; a fresh one for the next change.
 */
export function useWriteKey(): { readonly key: () => string; readonly done: () => void } {
  const current = useRef<string | null>(null)
  return { key: () => (current.current ??= newIdempotencyKey()), done: () => { current.current = null } }
}

/**
 * A reason kept with a change, with its minimum said under it before anything is sent (defect 15), and the same line in
 * red when it is too short: on submit here, or when the server answers 422 `REASON_TOO_SHORT` naming `reason`.
 */
export function ReasonField({ id, label = 'Reason', value, onChange, min, error, keptWhere = 'It is kept with the change.' }: {
  id: string; label?: string; value: string; onChange: (value: string) => void; min: number; error?: string | null; keptWhere?: string
}) {
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  return <div className="flex flex-col gap-1.5">
    <label htmlFor={id} className="text-[13px] font-medium text-ink-2">{label}</label>
    <textarea id={id} rows={3} maxLength={500} value={value} aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${hintId} ${errorId}` : hintId} onChange={event => onChange(event.target.value)}
      className="w-full rounded-md border-0 bg-surface px-3.5 py-2.5 text-sm leading-relaxed text-ink shadow-[var(--shadow-xs)] ring-1 ring-line-control ring-inset focus:shadow-[var(--shadow-focus)] focus:ring-brand focus:outline-none aria-[invalid=true]:ring-danger" />
    <p id={hintId} className="m-0 text-xs text-ink-3">At least {min} characters. {keptWhere}</p>
    {error ? <p id={errorId} className="m-0 text-xs font-medium text-danger-ink">{error}</p> : null}
  </div>
}

/** The words under a reason that is too short, here or at the server. */
export const reasonTooShort = (min: number) => `Write at least ${min} characters.`

/** Whether the server refused the reason itself: 422 `REASON_TOO_SHORT`, or a refusal naming the `reason` field. */
export function reasonRefused(error: unknown): boolean {
  if (!isHidApiError(error)) return false
  if (error.code === 'REASON_TOO_SHORT') return true
  return Array.isArray(error.details) && (error.details as unknown[]).some(item =>
    typeof item === 'object' && item !== null && (item as { field?: unknown }).field === 'reason')
}

/** "Show test accounts": the contract's own filter (`includeQa`), off by default as the contract's is. */
export function TestAccountsFilter({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="inline-flex min-h-10 items-center gap-2 text-sm text-ink-2">
    <input type="checkbox" className="size-4" checked={checked} onChange={event => onChange(event.target.checked)} />
    Show test accounts
  </label>
}

/** A page's own refusal, said once under its actions. */
export function Problem({ text }: { text: string | null }) {
  return text ? <Alert intent="error" size="sm">{text}</Alert> : null
}

/** The longest notes a partner, facility, sale or payment takes (contract 5.2 to 5.4: at most 2,000 characters). */
export const NOTES_MAX = 2000

/** A check made here before anything is sent: its words are shown as they are. */
export class FormCheck extends Error {
  constructor(message: string, readonly field?: string) { super(message) }
}

/**
 * A change made in a dialog: its fields, Cancel and the action. While it is sent the dialog stays; a refusal is said in
 * it (by field where the server names one), and `onSubmit` closes it when the change is saved.
 */
export function FormDialog({ title, description, submitLabel, onClose, onSubmit, children, fallback, codes, size = 'md', destructive = false }: {
  title: string; description?: ReactNode; submitLabel: string; onClose: () => void
  onSubmit: () => Promise<void>
  /** The fields, given the server's or this form's words for each field it refused. */
  children: (fields: Readonly<Record<string, string>>) => ReactNode
  fallback: string; codes?: Readonly<Record<string, string>>; size?: 'sm' | 'md' | 'lg'; destructive?: boolean
}) {
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setProblem(null); setFields({})
    try {
      await onSubmit()
    } catch (caught) {
      if (caught instanceof FormCheck) {
        if (caught.field) setFields({ [caught.field]: caught.message }); else setProblem(caught.message)
      } else {
        const named = hubFieldProblems(caught)
        const words = hubProblem(caught, fallback, codes)
        setFields(named)
        setProblem(words === fallback && Object.keys(named).length ? 'Check the details marked below.' : words)
      }
    } finally { setBusy(false) }
  }

  return <Modal open onClose={() => { if (!busy) onClose() }} title={title} description={description} size={size}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button>
      <Button type="submit" form={id} variant={destructive ? 'destructive' : 'primary'} loading={busy} disabled={busy}>{submitLabel}</Button></>}>
    <form id={id} className="flex flex-col gap-4" onSubmit={event => void submit(event)}>
      {problem && <Alert intent="error" size="sm">{problem}</Alert>}
      {children(fields)}
    </form>
  </Modal>
}
