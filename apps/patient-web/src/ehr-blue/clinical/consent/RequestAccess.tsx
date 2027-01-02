import { HEALTH_ID_PREFIX, normalizeHealthIdInput } from '@hid/contracts'
import { plainErrorText } from '@hid/http'
import { Send } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { FormActions, FormPage } from '../../../kasuwa/parts'
import { Alert, Button, Card, Field, Input, Textarea, cx } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { formSent } from '../../frame/typedIn'
import type { FieldErrors, FormValues } from '../parts/RecordForm'
import { useClinical, useWorkspaceHref } from '../parts/Workspace'
import {
  COMMAND_FAILED, HID_FORMAT, METHOD_ROUTES, actionUnavailable, administratorOf, dropOfferedHealthId, healthIdProblem,
  offeredHealthId,
} from './access'
import { SCOPE_LABELS } from './requests'

/** Today always asks for 60 minutes and offers no choice of how long (Patients.tsx:183), so this form asks the same. */
export const REQUEST_MINUTES = 60
export const REQUEST_TITLE = 'Ask the patient for access'
/** Patients.tsx:165. */
export const REASON_PROBLEM = 'Enter a clinical reason of at least 8 characters.'
/** Patients.tsx:184. */
export const REQUEST_SENT = 'Access request sent. The patient must approve it before records are available.'
/** Patients.tsx:258, today's sentence above the request's fields. */
export const REQUEST_LEDE = 'Ask the patient to approve access. A pending request does not expose their record.'

function text(values: FormValues, key: string): string {
  const value = values[key]
  return typeof value === 'string' ? value : ''
}

/**
 * Today's checks for an access request. A Health ID of HID- alone (the field's start) is empty: "Enter the patient’s Health ID.".
 */
export function requestProblems(values: FormValues): FieldErrors {
  const errors: Record<string, string> = {}
  const hidProblem = healthIdProblem(normalizeHealthIdInput(text(values, 'hid')))
  if (hidProblem) errors.hid = hidProblem
  if (text(values, 'reason').trim().length < 8) errors.reason = REASON_PROBLEM
  return errors
}

type Scope = 'read_records' | 'write_records'
const ORDER = ['hid', 'scope', 'reason'] as const
type Key = (typeof ORDER)[number]

/** Today's two scopes, named only (Patients.tsx:258): no hint under either. */
const SCOPES: ReadonlyArray<{ value: Scope; label: string }> = [
  { value: 'read_records', label: SCOPE_LABELS.read_records },
  { value: 'write_records', label: SCOPE_LABELS.write_records },
]

/**
 * "Ask the patient for access" (today's "Request" method). A request waiting for the patient shows nothing of their
 * record. Sent, the form stays and says so, as today's does (Patients.tsx:181-184). One column, the Health ID handed over
 * from Find a patient already in it.
 */
export function RequestAccess() {
  const { facility, permissions, setActivePatient } = useClinical()
  const href = useWorkspaceHref()
  const id = useId()
  // A Health ID handed over from Patients, read once; otherwise the field starts at HID-, as today's does.
  const [hid, setHid] = useState(() => offeredHealthId(facility?.id, setActivePatient) || HEALTH_ID_PREFIX)
  useEffect(() => { dropOfferedHealthId() }, [])
  const [scope, setScope] = useState<Scope>('read_records')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<ReactNode>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [focusRequest, setFocusRequest] = useState<{ key: Key; n: number } | null>(null)
  // A problem refused from Enter in its own field: focus does not move there, so the field's description would not be
  // read again. It is an alert instead, new for each refusal (today's Patients.tsx:106-113,132,237 and
  // staff/useFieldProblems.tsx:12-15,25-27,45); as both it would be spoken twice.
  const [alerted, setAlerted] = useState<{ key: Key; n: number } | null>(null)
  const sending = useRef(false)
  const unavailable = actionUnavailable(METHOD_ROUTES.request, permissions, administratorOf(facility, permissions))
  const unavailableId = `${id}-unavailable`

  // The first problem gets focus as it is shown.
  useLayoutEffect(() => { if (focusRequest) document.getElementById(`${id}-${focusRequest.key}`)?.focus() }, [focusRequest, id])
  const clear = (key: Key) => setErrors(current => {
    if (!(key in current)) return current
    const next = { ...current }
    delete next[key]
    return next
  })

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    if (sending.current || !facility || unavailable) return
    // Each press starts afresh, as today's clearFeedback does (Patients.tsx:129,168).
    setFormError(null)
    setMessage('')
    const found = requestProblems({ hid, scope, reason })
    setErrors(found)
    const first = ORDER.find(key => found[key])
    if (first && document.activeElement === document.getElementById(`${id}-${first}`)) {
      setAlerted(current => ({ key: first, n: (current?.n ?? 0) + 1 }))
      return
    }
    setAlerted(null)
    if (first) { setFocusRequest(current => ({ key: first, n: (current?.n ?? 0) + 1 })); return }
    sending.current = true
    setBusy(true)
    const arrived = formSent(form)
    try {
      // Said in words: never the request's id (owner rule, IDs on screen; Patients.tsx:182). Today's form keeps what was
      // typed after a send (Patients.tsx:181-184), so this one does too.
      await staffApi.requestAccess(facility.id, normalizeHealthIdInput(hid), scope, reason.trim(), REQUEST_MINUTES)
      // Focus stays on Send access request, as today's does (Patients.tsx:262): the status region, mounted throughout,
      // announces the sentence (Patients.tsx:272-273).
      setMessage(REQUEST_SENT)
      arrived()
    } catch (caught) {
      // Today's words for a request that failed (Patients.tsx:183-190, 226): plainErrorText for the facility, with no
      // words of the chart's own, so an unknown Health ID reads as today's 404 sentence (parity 22a).
      setFormError(plainErrorText(caught, COMMAND_FAILED, { audience: 'facility' }))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const said = (key: Key): ReactNode => errors[key] && alerted?.key === key ? <span key={alerted.n} role="alert">{errors[key]}</span> : errors[key]
  const describe = (key: Key, hint?: boolean) => [errors[key] ? `${id}-${key}-error` : hint ? `${id}-${key}-hint` : ''].filter(Boolean).join(' ') || undefined

  return (
    <FormPage title={REQUEST_TITLE} description={REQUEST_LEDE}
      back={{ to: href(), label: 'Back to access requests' }}>
      <Card>
        <form noValidate className="flex flex-col gap-5 p-5" onSubmit={event => void submit(event)}>
          <Field label="Health ID" htmlFor={`${id}-hid`} hint={HID_FORMAT} hintId={`${id}-hid-hint`} error={said('hid')} errorId={`${id}-hid-error`}>
            <Input id={`${id}-hid`} value={hid} placeholder="HID-ADA2345" autoComplete="off" spellCheck={false}
              className="font-medium tracking-[.06em] uppercase" aria-invalid={errors.hid ? true : undefined} aria-describedby={describe('hid', true)}
              onChange={event => { setHid(normalizeHealthIdInput(event.target.value)); clear('hid') }} />
          </Field>

          <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
            <legend className="mb-1.5 p-0 text-[0.8125rem] font-medium text-ink-2">Access scope</legend>
            <div className="grid gap-2 @md:grid-cols-2">
              {SCOPES.map((option, index) => <label key={option.value} className={cx('flex min-h-11 cursor-pointer items-start gap-3 rounded-lg p-3 ring-1',
                scope === option.value ? 'bg-brand-soft ring-brand-line' : 'bg-surface ring-line-control')}>
                <input id={index === 0 ? `${id}-scope` : undefined} type="radio" name={`${id}-scope`} value={option.value} checked={scope === option.value}
                  onChange={() => setScope(option.value)} className="mt-0.5 size-4 accent-brand-fill" />
                <span className="min-w-0 text-sm font-medium text-ink">{option.label}</span>
              </label>)}
            </div>
          </fieldset>

          <Field label="Clinical reason" htmlFor={`${id}-reason`} error={said('reason')} errorId={`${id}-reason-error`}>
            <Textarea id={`${id}-reason`} rows={3} maxLength={500} value={reason}
              aria-invalid={errors.reason ? true : undefined} aria-describedby={describe('reason')}
              onChange={event => { setReason(event.target.value); clear('reason') }} />
          </Field>

          {/* Mounted throughout and never display:none, so what a send says is announced (Patients.tsx:272-273); while
              empty it takes no room (it cancels the form's gap above it). */}
          <div role="status" className="empty:-mt-5">
            {message ? <Alert intent="success" live={false}>{message}</Alert> : null}
          </div>
          {/* Today's error has no title of its own (Patients.tsx:271). */}
          {formError ? <Alert intent="error">{formError}</Alert> : null}
          {unavailable ? <p id={unavailableId} className="m-0 text-[0.8125rem] text-ink-3">{unavailable}</p> : null}
          <FormActions sticky={false}>
            {/* Busy, it stays focusable (aria-disabled, not disabled), as Verify PIN and open does: focus is not lost while the
                request is sent, and a second press sends nothing (submit returns while one is on its way). */}
            <Button type="submit" variant="primary" icon={Send} disabled={!facility || unavailable !== null}
              aria-disabled={busy || undefined} aria-busy={busy || undefined}
              aria-describedby={unavailable ? unavailableId : undefined}>{busy ? 'Working…' : 'Send access request'}</Button>
          </FormActions>
        </form>
      </Card>
    </FormPage>
  )
}
