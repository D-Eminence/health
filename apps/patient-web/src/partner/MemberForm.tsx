import { useState, type FormEvent, type ReactNode } from 'react'
import { isHidApiError } from '@hid/http'
import { Alert, Button, Field, Input, Textarea } from '../kasuwa/ui'
import { Modal } from '../kasuwa/interactive'
import type { AgentInput } from './types'
import { fieldProblems, partnerProblem } from './words'

/**
 * A partner's details, as a master adds a field agent (with the email the invitation goes to) or anyone edits a
 * member's details (contract section 9, functions 14 and 15: name, phone, state, city, address; the email is the
 * account's and is not changed here). One form, in a dialog; the page shows what was done once it is saved (defect 13).
 */
export type MemberValues = AgentInput

const LABELS: Readonly<Record<keyof MemberValues, string>> = {
  fullName: 'Full name', email: 'Email', phone: 'Phone number', state: 'State', city: 'City or town', address: 'Address',
}

export function MemberFormDialog({ open, title, initial, withEmail, submitLabel, onClose, onSubmit, note, children, wordsFor = partnerProblem }: {
  open: boolean; title: string; initial: MemberValues; withEmail: boolean; submitLabel: string
  onClose: () => void
  /** Saves the values; a refusal is shown in the form, by field where it names one. */
  onSubmit: (values: MemberValues) => Promise<void>
  note?: ReactNode
  /** More fields after the address, kept by the caller (the admin console's type, team and notes). */
  children?: ReactNode
  /** The words for a refusal: the hub's by default, the admin console's there. */
  wordsFor?: (error: unknown, fallback: string) => string
}) {
  const [values, setValues] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const set = (key: keyof MemberValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setProblem(null); setFields({})
    try {
      await onSubmit({ ...values, fullName: values.fullName.trim(), email: values.email.trim(), phone: values.phone.trim(),
        state: values.state.trim(), city: values.city.trim(), address: values.address.trim() })
    } catch (caught) {
      const named = fieldProblems(caught)
      const own = wordsFor(caught, 'We couldn’t save these details. Try again.')
      // Only a field this form shows can be marked; any other refusal is said above the form.
      const marked = Object.keys(named).some(key => key in LABELS && (key !== 'email' || withEmail))
      // An address another partner has, or one this team's accounts cannot use, is said under the email.
      if (withEmail && isHidApiError(caught) && EMAIL_CODES.includes(caught.code)) {
        setFields({ ...named, email: own }); setProblem(null)
      } else {
        setFields(named); setProblem(marked ? 'Check the details marked below.' : own)
      }
    } finally { setBusy(false) }
  }

  const field = (key: keyof MemberValues, input: ReactNode) =>
    <Field label={LABELS[key]} htmlFor={`member-${key}`} error={fields[key]} errorId={`member-${key}-error`}>{input}</Field>
  const describe = (key: keyof MemberValues) => fields[key] ? { 'aria-invalid': true, 'aria-describedby': `member-${key}-error` } : {}

  return <Modal open={open} onClose={() => { if (!busy) onClose() }} title={title}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button>
      <Button type="submit" form="partner-member-form" variant="primary" loading={busy} disabled={busy}>{submitLabel}</Button></>}>
    <form id="partner-member-form" className="flex flex-col gap-4" onSubmit={event => void submit(event)}>
      {note}
      {problem && <Alert intent="error" size="sm">{problem}</Alert>}
      {field('fullName', <Input id="member-fullName" required maxLength={120} autoComplete="name" value={values.fullName}
        onChange={set('fullName')} {...describe('fullName')} />)}
      {withEmail && field('email', <Input id="member-email" type="email" required maxLength={254} autoComplete="email" value={values.email}
        onChange={set('email')} {...describe('email')} />)}
      {field('phone', <Input id="member-phone" type="tel" required maxLength={20} autoComplete="tel" value={values.phone}
        onChange={set('phone')} {...describe('phone')} />)}
      <div className="grid gap-4 sm:grid-cols-2">
        {field('state', <Input id="member-state" required maxLength={60} value={values.state} onChange={set('state')} {...describe('state')} />)}
        {field('city', <Input id="member-city" required maxLength={80} value={values.city} onChange={set('city')} {...describe('city')} />)}
      </div>
      {field('address', <Textarea id="member-address" rows={2} maxLength={300} value={values.address} onChange={set('address')} {...describe('address')} />)}
      {children}
    </form>
  </Modal>
}

const EMAIL_CODES = ['EMAIL_IN_USE', 'QA_ADDRESS_REQUIRED']

export const EMPTY_MEMBER: MemberValues = { fullName: '', email: '', phone: '', state: '', city: '', address: '' }
