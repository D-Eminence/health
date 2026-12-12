import { useCallback, useState, type FormEvent, type ReactNode } from 'react'
import { lagosDay } from '@hid/ui/display'
import { Alert, Button, Field, Input, Select, Textarea } from '../kasuwa/ui'
import { LoadingRows } from '../kasuwa/parts'
import { Modal } from '../kasuwa/interactive'
import { partnerApi } from './api'
import type { CategoryItem, LeadInput, MemberRow, ServiceItem } from './types'
import { usePartnerRead } from './ui'
import { fieldProblems, ONBOARDING_STATUSES, ONBOARDING_WORDS, partnerProblem } from './words'

/**
 * A facility a partner registers or edits (contract section 9, functions 19 and 20; "facilities" on screen, leads in
 * the API). The kinds of facility and the services come from the hub's active lists; a master may register one for
 * an active agent. The registration day is a Lagos day, never later than today.
 */
export interface LeadChoices { categories: CategoryItem[]; services: ServiceItem[]; agents: MemberRow[] }

const EMPTY: LeadInput = {
  name: '', categoryId: '', contactPerson: '', contactEmail: '', contactPhone: '', state: '', city: '', address: '',
  onboardingStatus: 'new', registeredOn: '', notes: '', serviceIds: [],
}

export function LeadFormDialog({ title, submitLabel, initial, agentsOf, selfId, onClose, onSubmit }: {
  title: string; submitLabel: string; initial?: LeadInput
  /** For a new facility only: whose it is (a master's own, or an agent's). Null when the choice is not offered. */
  agentsOf: boolean
  selfId: string
  onClose: () => void
  onSubmit: (lead: LeadInput) => Promise<void>
}) {
  const load = useCallback(async (): Promise<LeadChoices> => {
    const [categories, services, members] = await Promise.all([partnerApi.categories(), partnerApi.services(),
      agentsOf ? partnerApi.members({ status: 'active', pageSize: 200 }) : Promise.resolve(null)])
    return { categories: categories.items, services: services.items, agents: members?.items.filter(member => member.id !== selfId) ?? [] }
  }, [agentsOf, selfId])
  const choices = usePartnerRead(load, 'the form')
  const [values, setValues] = useState<LeadInput>(() => ({ ...EMPTY, registeredOn: lagosDay(), ...initial }))
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const today = lagosDay()
  const set = <K extends keyof LeadInput>(key: K, value: LeadInput[K]) => setValues(current => ({ ...current, [key]: value }))
  const text = (key: keyof LeadInput) => (event: { target: { value: string } }) => set(key, event.target.value as never)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (values.registeredOn > today) { setFields({ registeredOn: 'Enter a date no later than today.' }); return }
    setBusy(true); setProblem(null); setFields({})
    const trimmed = (value: string | undefined) => value?.trim() || undefined
    try {
      await onSubmit({
        ...values, name: values.name.trim(), contactPerson: values.contactPerson.trim(), contactPhone: values.contactPhone.trim(),
        state: values.state.trim(), city: values.city.trim(), contactEmail: trimmed(values.contactEmail), address: trimmed(values.address),
        notes: trimmed(values.notes), memberId: trimmed(values.memberId),
      })
    } catch (caught) {
      const named = fieldProblems(caught)
      setFields(named)
      setProblem(Object.keys(named).length ? 'Check the details marked below.' : partnerProblem(caught, 'We couldn’t save this facility. Try again.'))
    } finally { setBusy(false) }
  }

  const field = (key: keyof LeadInput, label: string, input: ReactNode, optional = false) =>
    <Field label={label} optional={optional} htmlFor={`lead-${key}`} error={fields[key]} errorId={`lead-${key}-error`}>{input}</Field>
  const invalid = (key: keyof LeadInput) => fields[key] ? { 'aria-invalid': true, 'aria-describedby': `lead-${key}-error` } : {}
  const options = choices.data

  return <Modal open size="lg" onClose={() => { if (!busy) onClose() }} title={title}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button>
      <Button type="submit" form="partner-lead-form" variant="primary" loading={busy} disabled={busy || !options}>{submitLabel}</Button></>}>
    {!options ? (choices.error ? <Alert intent="error" action={<Button size="sm" onClick={choices.reload}>Try again</Button>}>{choices.error}</Alert>
      : <LoadingRows label="Loading the form" />)
      : <form id="partner-lead-form" className="flex flex-col gap-4" onSubmit={event => void submit(event)}>
        {problem && <Alert intent="error" size="sm">{problem}</Alert>}
        {field('name', 'Facility name', <Input id="lead-name" required maxLength={160} value={values.name} onChange={text('name')} {...invalid('name')} />)}
        {field('categoryId', 'Kind of facility', <Select id="lead-categoryId" required value={values.categoryId} onChange={text('categoryId')} {...invalid('categoryId')}>
          <option value="">Choose one</option>
          {options.categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
        </Select>)}
        {agentsOf && options.agents.length > 0 && field('memberId', 'Registered by', <Select id="lead-memberId" value={values.memberId ?? ''} onChange={text('memberId')}>
          <option value="">You</option>
          {options.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.fullName}</option>)}
        </Select>)}
        <div className="grid gap-4 sm:grid-cols-2">
          {field('contactPerson', 'Contact person', <Input id="lead-contactPerson" required maxLength={120} value={values.contactPerson} onChange={text('contactPerson')} {...invalid('contactPerson')} />)}
          {field('contactPhone', 'Contact phone', <Input id="lead-contactPhone" type="tel" required maxLength={20} value={values.contactPhone} onChange={text('contactPhone')} {...invalid('contactPhone')} />)}
        </div>
        {field('contactEmail', 'Contact email', <Input id="lead-contactEmail" type="email" maxLength={254} value={values.contactEmail ?? ''} onChange={text('contactEmail')} {...invalid('contactEmail')} />, true)}
        <div className="grid gap-4 sm:grid-cols-2">
          {field('state', 'State', <Input id="lead-state" required maxLength={60} value={values.state} onChange={text('state')} {...invalid('state')} />)}
          {field('city', 'City or town', <Input id="lead-city" required maxLength={80} value={values.city} onChange={text('city')} {...invalid('city')} />)}
        </div>
        {field('address', 'Address', <Textarea id="lead-address" rows={2} maxLength={300} value={values.address ?? ''} onChange={text('address')} />, true)}
        <div className="grid gap-4 sm:grid-cols-2">
          {field('onboardingStatus', 'Progress', <Select id="lead-onboardingStatus" value={values.onboardingStatus ?? 'new'} onChange={text('onboardingStatus')}>
            {ONBOARDING_STATUSES.map(status => <option key={status} value={status}>{ONBOARDING_WORDS[status]}</option>)}
          </Select>)}
          {field('registeredOn', 'Registered on', <Input id="lead-registeredOn" type="date" required max={today} value={values.registeredOn} onChange={text('registeredOn')} {...invalid('registeredOn')} />)}
        </div>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 text-[13px] font-medium text-ink-2">Services they are interested in <span className="font-normal text-ink-3">(optional)</span></legend>
          {options.services.map(service => <label key={service.id} className="flex items-start gap-2 text-sm text-ink">
            <input type="checkbox" className="mt-1" checked={values.serviceIds.includes(service.id)}
              onChange={event => set('serviceIds', event.target.checked ? [...values.serviceIds, service.id] : values.serviceIds.filter(id => id !== service.id))} />
            <span>{service.name}{service.description && <span className="block text-[13px] text-ink-3">{service.description}</span>}</span>
          </label>)}
        </fieldset>
        {field('notes', 'Notes', <Textarea id="lead-notes" rows={3} maxLength={2000} value={values.notes ?? ''} onChange={text('notes')} />, true)}
      </form>}
  </Modal>
}
