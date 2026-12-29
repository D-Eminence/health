import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ConfirmSheet } from '../kasuwa/parts'
import { Alert, Field, Textarea } from '../kasuwa/ui'
import { staffApi, type RegistrationCase } from './api'
import { useFocusById } from './focus'
import { canBeClosed, closeRefused, useCommandKey } from './registrationFlow'

export const REGISTRATION_CLOSED = 'Registration closed. No Health ID was made. The NIN can be registered again.'

/**
 * "Close registration", for approvers (hid-system #472): an undecided registration with a NIN, also one they started, ended without
 * a Health ID. What it means and why it is done come first. `button`: drawn as the page's own buttons are. `onClosed` takes the
 * answer laid over the registration, `onRefused` what to say and what the registration says now, where that was read. The key is kept
 * here: a press that got no answer is the same request when it is pressed again.
 */
export function CloseRegistration({ facilityId, registration, whose, button, onClosed, onRefused }: {
  readonly facilityId: string; readonly registration: RegistrationCase; readonly whose?: string | null
  readonly button: (open: () => void) => ReactNode
  readonly onClosed: (closed: RegistrationCase) => void
  readonly onRefused: (text: string, found: RegistrationCase | null) => void
}) {
  const id = useId()
  const focus = useFocusById()
  const key = useCommandKey()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  // An answer after the page was left, or the facility changed, says nothing on the page that is there by then.
  const here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])
  if (!canBeClosed(registration)) return null

  /** The question goes, and gives the focus back, before the page says what came of it and moves the focus on. */
  const leave = () => flushSync(() => setOpen(false))

  async function close() {
    const why = reason.trim()
    setProblem('')
    if (why.length < 8 || why.length > 500) { setInvalid(true); focus(`${id}-why`); return }
    setBusy(true)
    try {
      const closed = await staffApi.closeRegistration(facilityId, registration, why,
        key.forInput(JSON.stringify([facilityId, registration.caseId, registration.version, why])))
      if (!here.current) return
      leave()
      onClosed({ ...registration, ...closed })
    } catch (caught) {
      const refused = await closeRefused(facilityId, registration, caught)
      if (!here.current) return
      if (refused.again) { setProblem(refused.text); focus(`${id}-why`, true); return }
      leave()
      onRefused(refused.text, refused.found)
    } finally { setBusy(false) }
  }

  return <>
    {button(() => { setProblem(''); setInvalid(false); setOpen(true) })}
    <ConfirmSheet open={open} onClose={() => setOpen(false)} title="Close this registration?" confirmLabel="Close registration" destructive busy={busy}
      subject={whose ? <p className="m-0 text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{whose}</p> : undefined}
      effect={<span id={`${id}-effect`}>No Health ID will be made. The NIN can be registered again. This can’t be undone.</span>} onConfirm={() => void close()}>
      <Field label="Why (for the record)" htmlFor={`${id}-why`} hint="8 to 500 characters." hintId={`${id}-hint`}
        error={invalid ? 'Write why, in 8 to 500 characters.' : undefined} errorId={`${id}-error`}>
        <Textarea id={`${id}-why`} value={reason} rows={3} maxLength={500} readOnly={busy} aria-required aria-invalid={invalid || undefined}
          aria-describedby={`${id}-effect ${id}-${invalid ? 'error' : 'hint'}`} onChange={event => { setReason(event.target.value); setInvalid(false); setProblem('') }} />
      </Field>
      {problem ? <Alert intent="error">{problem}</Alert> : null}
    </ConfirmSheet>
  </>
}
