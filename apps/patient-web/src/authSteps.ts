import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isHidApiError, plainErrorText } from '@hid/http'
import { focusOnWrapper } from './wrapperFocus'

/**
 * Keyboard focus for the auth forms that show one step at a time: enrollment
 * and password recovery (PA-02, PA-03, PA-04, A11Y-BR-04). Each step replaces
 * the form before it, so the control that was used is gone (or disabled while
 * the request runs) and focus falls to the page. `focus()` asks for the
 * current step's target once the render showing it has committed: after a
 * step change, the new step's field (or its heading when it has none); after a
 * refused step, the field again. Focus the person has moved elsewhere in the
 * meantime is left where it is. A code's six boxes (CodeBoxes.tsx) are one
 * field, whose target is the first box: focus in a later box, where the sixth
 * digit sent the code, returns to it, and its description says why.
 */
export function useStepFocus() {
  const target = useRef<HTMLElement | null>(null)
  const [request, setRequest] = useState(0)
  // In the commit that shows the step, not an effect a task later: a check made
  // as soon as it is shown finds the focus moved.
  useLayoutEffect(() => {
    const element = target.current
    if (!request || !element?.isConnected) return
    const active = document.activeElement
    const form = element.closest('form')
    // A submit button still holding focus while disabled (Chromium moves it to the
    // page; other engines may not) is the step just sent, not a place the person chose.
    const lost = !(active instanceof HTMLElement) || active === document.body || !active.isConnected
      || active === element || inSameCode(active, element)
      // A wrapper around the step that a second tap on its busy button focused (focusOnWrapper).
      || focusOnWrapper(element)
      // The form's own submit button, inside it or (a form's footer) outside it and naming it with form="…".
      || (form !== null && active instanceof HTMLButtonElement && active.type === 'submit' && (form.contains(active) || active.form === form))
    if (lost) element.focus()
  }, [request])
  return {
    /** Ref for the element focus goes to on the step now shown. */
    target: useCallback((element: HTMLElement | null) => { if (element) target.current = element }, []),
    focus: useCallback(() => setRequest(value => value + 1), []),
    /** Whether focus is on the step's field now: the step is being sent with Enter there. */
    onTarget: useCallback(() => target.current !== null && document.activeElement === target.current, []),
  }
}

/** Whether `element` is a box of the code (CodeBoxes.tsx) that `target` is a box of. */
function inSameCode(element: Element, target: Element): boolean {
  const code = target.closest('[data-code-boxes]')
  return code !== null && element.closest('[data-code-boxes]') === code
}

/**
 * Whether a form was sent with Enter in one of its fields, where focus stays.
 * A refusal must then be an alert: focus does not move, so a description on
 * the focused field (or on another field) is not read. On a step with more
 * than one field, `useStepFocus().onTarget()` cannot tell: the target may be
 * another field.
 */
export function sentFromField(event: { currentTarget: EventTarget | null }): boolean {
  const form = event.currentTarget
  const active = document.activeElement
  // From a code's later box focus returns to its first (useStepFocus), where the error is read: it moves.
  return form instanceof HTMLFormElement && active instanceof HTMLElement && form.contains(active)
    && active.matches('input, select, textarea') && !active.matches('[data-code-box]:not([data-code-box="1"])')
}

/** Refusals sent as 400 that are not about the value typed: the security check, the request's own key. */
const NOT_ABOUT_THE_VALUE = new Set(['TURNSTILE_REQUIRED', 'IDEMPOTENCY_KEY_INVALID'])

/** What every page with a new password says beside its field when Identity refuses a very common one. */
export const PASSWORD_TOO_COMMON = 'This password is too easy to guess. Choose another one.'

/** What they say when a password of 8 to 11 characters can't be taken just now (while a release is under way, say). */
export const PASSWORD_NOT_TAKEN_NOW = 'This password couldn’t be taken right now. Try a longer one, with 12 characters or more, or try again later.'

/** After a new account whose first sign-in could not be completed: wrong tries of its email before may hold it up for 15 minutes. */
export const NOT_IN_YET = 'If it doesn’t let you in, wait 15 minutes, then try again.'

/**
 * What a page with a new password says beside its field when the password sent was refused, or undefined when the refusal
 * is about something else: a very common one (400 PASSWORD_TOO_COMMON), or one of 8 to 11 characters answered 400
 * VALIDATION_FAILED, unless the answer names other fields only. Either is refused before a code, a link or an invitation
 * is used up, so the page keeps what was typed and another password can be sent at once.
 */
export function newPasswordRefusal(reason: unknown, password: string): string | undefined {
  if (!isHidApiError(reason) || reason.status !== 400) return undefined
  if (reason.code === 'PASSWORD_TOO_COMMON') return PASSWORD_TOO_COMMON
  if (reason.code !== 'VALIDATION_FAILED' || passwordLength(password) < 8 || passwordLength(password) > 11) return undefined
  const named = Array.isArray(reason.details) ? (reason.details as ReadonlyArray<{ readonly field?: unknown } | null>).map(entry => entry?.field)
    .filter(field => typeof field === 'string') : []
  return named.length === 0 || named.includes('password') ? PASSWORD_NOT_TAKEN_NOW : undefined
}

/** A password-reset step's own words, for the patient and staff resets alike. Never Identity's own text. */
export const RECOVERY_FAILED = 'We couldn’t complete that step. Please try again.'
const RECOVERY_CODES: Readonly<Record<string, string>> = {
  OTP_INVALID_OR_EXPIRED: 'That code is wrong or has expired. Check the latest message, or start again for a new code.',
  TURNSTILE_REQUIRED: 'Please complete the security check, then try again.',
  IDEMPOTENCY_KEY_INVALID: RECOVERY_FAILED,
}
const RECOVERY_STATUSES: Readonly<Partial<Record<number, string>>> = {
  400: 'Check what you entered and try again.',
  422: 'Check what you entered and try again.',
}

/** What a refused password-reset step says, in plain words. `password`: the new one sent, on the last step. */
export function recoveryRefusal(reason: unknown, audience: 'patient' | 'facility' = 'patient', password = ''): string {
  return newPasswordRefusal(reason, password) ?? plainErrorText(reason, RECOVERY_FAILED, { codes: RECOVERY_CODES, statuses: RECOVERY_STATUSES, audience })
}

/**
 * Whether a refused step is about the value in its field: a malformed or
 * rejected value (400, 422), or one of the step's own codes, such as a wrong or
 * expired recovery code on the code step (`OTP_INVALID_OR_EXPIRED`, which on the
 * password step means the verification ran out, not that the password is wrong).
 * Rate limits, outages, the security check and other refusals leave the field valid.
 */
export function isFieldProblem(reason: unknown, stepCodes: readonly string[] = []): boolean {
  if (!isHidApiError(reason)) return false
  if (stepCodes.includes(reason.code)) return true
  return (reason.status === 400 || reason.status === 422) && !NOT_ABOUT_THE_VALUE.has(reason.code)
}

/**
 * How many characters a new password has, as Identity counts them (class-validator's length): an emoji is one, with or
 * without its variation selector, where JavaScript's length gives two or three. The page never sends one it would refuse.
 */
export function passwordLength(password: string): number {
  return [...password.replace(/([^\uFE0E\uFE0F])[\uFE0E\uFE0F]/g, '$1')].length
}

/** What is wrong with a new password's length (Identity takes 8 to 256 characters), or nothing. */
export function newPasswordProblem(password: string): string | undefined {
  const length = passwordLength(password)
  return length < 8 ? 'Use at least 8 characters.' : length > 256 ? 'Use at most 256 characters.' : undefined
}

/** The aria-describedby value for ids that may be absent. */
export function describedBy(...ids: Array<string | false | null | undefined>): string | undefined {
  const present = ids.filter(Boolean)
  return present.length ? present.join(' ') : undefined
}

/** Names the browser tab after the page, which index.html names for patients only (PA-12, PR-06). */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    const before = document.title
    document.title = title
    return () => { document.title = before }
  }, [title])
}
