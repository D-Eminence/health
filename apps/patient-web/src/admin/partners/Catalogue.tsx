import { useCallback, useState } from 'react'
import { History, Pencil, Plus } from 'lucide-react'
import { lagosDay } from '@hid/ui/display'
import { naira, parseNaira } from '../../ehr-blue/departments/commerce/money'
import { Button, Field, Input, Select, Textarea } from '../../kasuwa/ui'
import { Drawer } from '../../kasuwa/interactive'
import { MEMBER_TYPE_WORDS, percentOf, rateWords } from '../../partner/words'
import type { AdminActor } from '../api'
import { Page, Pager, Refresh, Table, pageNumber, useUrlFilters } from '../ui'
import { partnerAdminApi, PARTNER_PAGE_SIZE } from './api'
import type { AdminCategory, AdminService, MemberType, Rate, RuleRow } from './types'
import { canManage, day, FormCheck, FormDialog, HubView, moment, useHubResource, useWriteKey } from './ui'

/**
 * Services, kinds of facility and rates (contract section 10, functions 36 to 42). A rate is what a partner earns on a
 * service: a percentage (stored in basis points) or a fixed amount (stored in kobo), on their own facilities or, for a
 * master partner, on their team's. Every change to a rate is kept as a revision.
 */

const STATUS_WORDS = { active: 'Offered', inactive: 'Not offered' } as const
const RULE_STATUS_WORDS = { active: 'In use', inactive: 'Not in use' } as const
const SCOPE_WORDS = { direct: 'On their own facilities', override: 'On their team’s facilities' } as const

/** What a typed rate is stored as: a percentage in basis points, a fixed amount in kobo. Null when it isn't one. */
export function rateFromText(type: Rate['commissionType'], text: string): number | null {
  if (type === 'fixed') return parseNaira(text)
  const cleaned = text.trim().replace(/%$/, '').trim()
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(cleaned)) return null
  const value = Math.round(Number(cleaned) * 100)
  return value <= 10_000 ? value : null
}
/** A stored rate as it is typed back: "12.5" or "5,000.00". */
export function rateToText(type: Rate['commissionType'], value: number | null): string {
  if (value === null) return ''
  return type === 'fixed' ? naira(value).replace('₦', '') : percentOf(value).replace('%', '')
}

function RateFields({ id, type, text, onType, onText, error, optional = false }: {
  id: string; type: Rate['commissionType'] | ''; text: string; onType: (type: Rate['commissionType'] | '') => void
  onText: (text: string) => void; error?: string; optional?: boolean
}) {
  return <div className="grid gap-3 sm:grid-cols-2">
    <Field label="Kind of rate" htmlFor={`${id}-type`}>
      <Select id={`${id}-type`} value={type} onChange={event => onType(event.target.value as Rate['commissionType'] | '')}>
        {optional && <option value="">No default rate</option>}
        <option value="percentage">A percentage of the sale</option>
        <option value="fixed">A fixed amount for each sale</option>
      </Select>
    </Field>
    {type && <Field label={type === 'fixed' ? 'Amount (₦)' : 'Percentage (%)'} htmlFor={`${id}-value`} error={error} errorId={`${id}-value-error`}>
      <Input id={`${id}-value`} inputMode="decimal" required value={text} onChange={event => onText(event.target.value)}
        aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-value-error` : undefined} />
    </Field>}
  </div>
}

export function PartnerCataloguePage({ actor }: { actor: AdminActor }) {
  const services = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.services(signal), []), 'The services could not be loaded.')
  const categories = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.categories(signal), []),
    'The kinds of facility could not be loaded.')
  const manage = canManage(actor)
  const [service, setService] = useState<AdminService | 'new' | null>(null)
  const [category, setCategory] = useState<AdminCategory | 'new' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  return <Page eyebrow="Partners" title="Services and rates"
    description="What partners can sell, the kinds of facility they register, and what each partner earns."
    action={<Refresh onClick={() => { services.reload(); categories.reload() }} disabled={services.loading || categories.loading} />}>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <section aria-labelledby="partner-services-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="partner-services-title" className="m-0 text-title-3 text-ink">Services</h2>
        {manage && !services.closed && <Button size="sm" icon={Plus} onClick={() => setService('new')}>Add service</Button>}
      </div>
      <HubView resource={services} empty={value => value.items.length === 0} emptyTitle="No service yet.">{value =>
        <Table headings={['Service', 'Default rate', 'Status', '']}>
          {value.items.map(item => <tr key={item.id}>
            <td><strong>{item.name}</strong>{item.description ? <small>{item.description}</small> : null}</td>
            <td>{item.commissionType && item.defaultCommissionValue !== null
              ? rateWords({ commissionType: item.commissionType, commissionValue: item.defaultCommissionValue }) : 'None'}</td>
            <td>{STATUS_WORDS[item.status]}</td>
            <td>{manage && <Button size="sm" icon={Pencil} onClick={() => setService(item)} aria-label={`Edit ${item.name}`}>Edit</Button>}</td>
          </tr>)}
        </Table>}</HubView>
    </section>
    <section aria-labelledby="partner-categories-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="partner-categories-title" className="m-0 text-title-3 text-ink">Kinds of facility</h2>
        {manage && !categories.closed && <Button size="sm" icon={Plus} onClick={() => setCategory('new')}>Add kind of facility</Button>}
      </div>
      <HubView resource={categories} empty={value => value.items.length === 0} emptyTitle="No kind of facility yet.">{value =>
        <Table headings={['Kind of facility', 'Status', '']}>
          {value.items.map(item => <tr key={item.id}>
            <td><strong>{item.name}</strong></td><td>{STATUS_WORDS[item.status]}</td>
            <td>{manage && <Button size="sm" icon={Pencil} onClick={() => setCategory(item)} aria-label={`Edit ${item.name}`}>Edit</Button>}</td>
          </tr>)}
        </Table>}</HubView>
    </section>
    {!services.closed && <RulesPanel actor={actor} />}
    {service && <ServiceDialog service={service === 'new' ? null : service} onClose={() => setService(null)}
      onSaved={name => { setService(null); setNotice(`${name} is saved.`); services.reload() }} />}
    {category && <CategoryDialog category={category === 'new' ? null : category} onClose={() => setCategory(null)}
      onSaved={name => { setCategory(null); setNotice(`${name} is saved.`); categories.reload() }} />}
  </Page>
}

function ServiceDialog({ service, onClose, onSaved }: { service: AdminService | null; onClose: () => void; onSaved: (name: string) => void }) {
  const writeKey = useWriteKey()
  const [name, setName] = useState(service?.name ?? '')
  const [description, setDescription] = useState(service?.description ?? '')
  const [productCode, setProductCode] = useState(service?.productCode ?? '')
  const [type, setType] = useState<Rate['commissionType'] | ''>(service?.commissionType ?? '')
  const [rate, setRate] = useState(service?.commissionType ? rateToText(service.commissionType, service.defaultCommissionValue) : '')
  const [status, setStatus] = useState<AdminService['status']>(service?.status ?? 'active')

  async function save() {
    const value = type ? rateFromText(type, rate) : null
    if (type && value === null) throw new FormCheck(type === 'fixed' ? 'Enter an amount in naira.' : 'Enter a percentage from 0 to 100.', 'rate')
    await partnerAdminApi.saveService(service ?? {}, { name: name.trim(), description: description.trim(),
      productCode: productCode.trim() || null, commissionType: type || null, defaultCommissionValue: value, status }, { key: writeKey.key() })
    writeKey.done()
    onSaved(name.trim())
  }

  return <FormDialog title={service ? `Edit ${service.name}` : 'Add service'} submitLabel="Save service" onClose={onClose} onSubmit={save}
    fallback="The service could not be saved. Try again.">{fields => <>
    <Field label="Name" htmlFor="service-name" error={fields.name}><Input id="service-name" required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></Field>
    <Field label="What it is" htmlFor="service-description" optional><Textarea id="service-description" rows={2} maxLength={500} value={description} onChange={event => setDescription(event.target.value)} /></Field>
    <Field label="Health ID product it belongs to" htmlFor="service-product" optional hint="The product name in Health ID’s price list, if there is one.">
      <Input id="service-product" maxLength={80} value={productCode} onChange={event => setProductCode(event.target.value)} /></Field>
    <RateFields id="service-rate" type={type} text={rate} onType={setType} onText={setRate} optional
      error={fields.rate ?? fields.defaultCommissionValue} />
    <Field label="Status" htmlFor="service-status">
      <Select id="service-status" value={status} onChange={event => setStatus(event.target.value as AdminService['status'])}>
        <option value="active">{STATUS_WORDS.active}</option><option value="inactive">{STATUS_WORDS.inactive}</option>
      </Select>
    </Field>
  </>}</FormDialog>
}

function CategoryDialog({ category, onClose, onSaved }: { category: AdminCategory | null; onClose: () => void; onSaved: (name: string) => void }) {
  const writeKey = useWriteKey()
  const [name, setName] = useState(category?.name ?? '')
  const [status, setStatus] = useState<AdminCategory['status']>(category?.status ?? 'active')
  async function save() {
    await partnerAdminApi.saveCategory(category ?? {}, { name: name.trim(), status }, { key: writeKey.key() })
    writeKey.done()
    onSaved(name.trim())
  }
  return <FormDialog title={category ? `Edit ${category.name}` : 'Add kind of facility'} submitLabel="Save" onClose={onClose} onSubmit={save}
    fallback="The kind of facility could not be saved. Try again." size="sm">{fields => <>
    <Field label="Name" htmlFor="category-name" error={fields.name} hint="For example: Hospital, Laboratory, Pharmacy.">
      <Input id="category-name" required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></Field>
    <Field label="Status" htmlFor="category-status">
      <Select id="category-status" value={status} onChange={event => setStatus(event.target.value as AdminCategory['status'])}>
        <option value="active">{STATUS_WORDS.active}</option><option value="inactive">{STATUS_WORDS.inactive}</option>
      </Select>
    </Field>
  </>}</FormDialog>
}

/**
 * Rates (functions 40 to 42): on the Services and rates page for every partner, filtered in the address; on a partner's
 * page for that partner only.
 */
export function RulesPanel({ actor, memberId, memberType }: { actor: AdminActor; memberId?: string; memberType?: MemberType }) {
  const [filters, setFilters] = useUrlFilters(['rulesService', 'rulesPage'] as const)
  const page = pageNumber(filters.rulesPage)
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.rules({ memberId, serviceId: filters.rulesService || undefined, page }, signal),
    [memberId, filters.rulesService, page])
  const rules = useHubResource(load, 'The rates could not be loaded.')
  const services = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.services(signal), []), 'The services could not be loaded.')
  const [editing, setEditing] = useState<RuleRow | 'new' | null>(null)
  const [history, setHistory] = useState<RuleRow | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const manage = canManage(actor)

  return <section aria-labelledby="partner-rules-title" className="flex flex-col gap-3">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <h2 id="partner-rules-title" className="m-0 text-title-3 text-ink">Rates</h2>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Service" htmlFor="rules-service">
          <Select id="rules-service" value={filters.rulesService} onChange={event => setFilters({ rulesService: event.target.value, rulesPage: '' })}>
            <option value="">Every service</option>
            {(services.data?.items ?? []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </Field>
        {manage && !rules.closed && <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>Add rate</Button>}
      </div>
    </div>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <HubView resource={rules} empty={value => value.items.length === 0} emptyTitle="No rate yet.">{value => <>
      <Table headings={[...(memberId ? [] : ['Partner']), 'Service', 'Earns', 'From', 'Status', '']}>
        {value.items.map(rule => <tr key={rule.id}>
          {memberId ? null : <td><strong>{rule.memberName}</strong></td>}
          <td>{rule.serviceName}</td>
          <td>{rateWords(rule)}<small>{SCOPE_WORDS[rule.ruleScope]}</small></td>
          <td>{day(rule.effectiveFrom)}</td>
          <td>{RULE_STATUS_WORDS[rule.status]}</td>
          <td><div className="flex flex-wrap gap-2">
            {manage && <Button size="sm" icon={Pencil} onClick={() => setEditing(rule)} aria-label={`Edit rate for ${rule.serviceName}`}>Edit</Button>}
            <Button size="sm" icon={History} onClick={() => setHistory(rule)} aria-label={`Changes to the rate for ${rule.serviceName}`}>Changes</Button>
          </div></td>
        </tr>)}
      </Table>
      <Pager page={value.page} pageSize={value.pageSize || PARTNER_PAGE_SIZE} total={value.total} disabled={rules.loading}
        onPage={next => setFilters({ rulesPage: next > 1 ? String(next) : '' })} />
    </>}</HubView>
    {editing && <RuleDialog rule={editing === 'new' ? null : editing} memberId={memberId} memberType={memberType}
      services={(services.data?.items ?? []).filter(item => item.status === 'active' || (editing !== 'new' && item.id === editing.serviceId))}
      onClose={() => setEditing(null)} onSaved={text => { setEditing(null); setNotice(text); rules.reload() }} />}
    {history && <RuleHistory rule={history} onClose={() => setHistory(null)} />}
  </section>
}

function RuleDialog({ rule, memberId, memberType, services, onClose, onSaved }: {
  rule: RuleRow | null; memberId?: string; memberType?: MemberType; services: AdminService[]
  onClose: () => void; onSaved: (text: string) => void
}) {
  const writeKey = useWriteKey()
  const members = useHubResource(useCallback((signal?: AbortSignal) => memberId || rule
    ? Promise.resolve(null) : partnerAdminApi.members({ status: 'active', pageSize: 200, includeQa: true }, signal), [memberId, rule]),
  'The partners could not be loaded.')
  const [member, setMember] = useState(rule?.memberId ?? memberId ?? '')
  const [serviceId, setServiceId] = useState(rule?.serviceId ?? '')
  const [scope, setScope] = useState<RuleRow['ruleScope']>(rule?.ruleScope ?? 'direct')
  const [type, setType] = useState<Rate['commissionType'] | ''>(rule?.commissionType ?? 'percentage')
  const [text, setText] = useState(rule ? rateToText(rule.commissionType, rule.commissionValue) : '')
  const [effectiveFrom, setEffectiveFrom] = useState(rule?.effectiveFrom ?? lagosDay())
  const [status, setStatus] = useState<RuleRow['status']>(rule?.status ?? 'active')
  const chosenType = memberType ?? members.data?.items.find(item => item.id === member)?.memberType

  async function save() {
    const commissionType = type || 'percentage'
    const commissionValue = rateFromText(commissionType, text)
    if (commissionValue === null) throw new FormCheck(commissionType === 'fixed' ? 'Enter an amount in naira.' : 'Enter a percentage from 0 to 100.', 'rate')
    if (rule) {
      await partnerAdminApi.updateRule(rule, { commissionType, commissionValue, effectiveFrom, status }, { key: writeKey.key() })
      writeKey.done()
      onSaved(`The rate for ${rule.serviceName} is saved.`)
      return
    }
    if (!member) throw new FormCheck('Choose the partner.', 'memberId')
    if (!serviceId) throw new FormCheck('Choose the service.', 'serviceId')
    await partnerAdminApi.createRule({ memberId: member, serviceId, ruleScope: scope, commissionType, commissionValue, effectiveFrom, status },
      { key: writeKey.key() })
    writeKey.done()
    onSaved(`The rate for ${services.find(item => item.id === serviceId)?.name ?? 'the service'} is saved.`)
  }

  return <FormDialog title={rule ? `Edit the rate for ${rule.serviceName}` : 'Add rate'} submitLabel="Save rate" onClose={onClose} onSubmit={save}
    fallback="The rate could not be saved. Try again."
    description={rule ? `${rule.memberName}, ${SCOPE_WORDS[rule.ruleScope].toLowerCase()}. The earlier rate is kept in its changes.` : undefined}>{fields => <>
    {!rule && !memberId && <Field label="Partner" htmlFor="rule-member" error={fields.memberId}>
      <Select id="rule-member" value={member} onChange={event => setMember(event.target.value)}>
        <option value="">Choose a partner</option>
        {(members.data?.items ?? []).map(item => <option key={item.id} value={item.id}>{item.fullName} ({MEMBER_TYPE_WORDS[item.memberType]})</option>)}
      </Select>
    </Field>}
    {!rule && <Field label="Service" htmlFor="rule-service" error={fields.serviceId}>
      <Select id="rule-service" value={serviceId} onChange={event => setServiceId(event.target.value)}>
        <option value="">Choose a service</option>
        {services.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Select>
    </Field>}
    {!rule && <Field label="Earned" htmlFor="rule-scope" error={fields.ruleScope}
      hint={chosenType === 'field' ? 'A field agent earns only on their own facilities.' : undefined}>
      <Select id="rule-scope" value={scope} onChange={event => setScope(event.target.value as RuleRow['ruleScope'])}>
        <option value="direct">{SCOPE_WORDS.direct}</option>
        {chosenType !== 'field' && <option value="override">{SCOPE_WORDS.override}</option>}
      </Select>
    </Field>}
    <RateFields id="rule-rate" type={type} text={text} onType={setType} onText={setText} error={fields.rate ?? fields.commissionValue} />
    <Field label="From" htmlFor="rule-from" error={fields.effectiveFrom} hint="Sales on or after this day use this rate.">
      <Input id="rule-from" type="date" required value={effectiveFrom} onChange={event => setEffectiveFrom(event.target.value)} />
    </Field>
    <Field label="Status" htmlFor="rule-status">
      <Select id="rule-status" value={status} onChange={event => setStatus(event.target.value as RuleRow['status'])}>
        <option value="active">{RULE_STATUS_WORDS.active}</option><option value="inactive">{RULE_STATUS_WORDS.inactive}</option>
      </Select>
    </Field>
  </>}</FormDialog>
}

/** A revision's rate, day and status in words, from what it stored. */
function revisionWords(value: Record<string, unknown> | null): string {
  if (!value) return 'No rate'
  const type = value.commissionType === 'fixed' || value.commissionType === 'percentage' ? value.commissionType : null
  const amount = typeof value.commissionValue === 'number' ? value.commissionValue : null
  const parts = [type && amount !== null ? rateWords({ commissionType: type, commissionValue: amount }) : null,
    typeof value.effectiveFrom === 'string' ? `from ${day(value.effectiveFrom)}` : null,
    value.status === 'active' || value.status === 'inactive' ? RULE_STATUS_WORDS[value.status].toLowerCase() : null]
  return parts.filter(Boolean).join(', ') || 'Changed'
}

function RuleHistory({ rule, onClose }: { rule: RuleRow; onClose: () => void }) {
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.ruleRevisions(rule.id, signal), [rule.id])
  const revisions = useHubResource(load, 'The changes could not be loaded.')
  return <Drawer open onClose={onClose} title={`Changes to the rate for ${rule.serviceName}`} description={rule.memberName}>
    <HubView resource={revisions} empty={value => value.items.length === 0} emptyTitle="No change recorded.">{value =>
      <ol className="m-0 flex flex-col gap-3 pl-5 text-sm">
        {value.items.map(item => <li key={item.revision}>
          <p className="m-0 font-medium text-ink">{moment(item.createdAt)}</p>
          <p className="m-0 text-ink-2">{item.before ? `${revisionWords(item.before)}, then ${revisionWords(item.after)}` : `Set to ${revisionWords(item.after)}`}</p>
        </li>)}
      </ol>}</HubView>
  </Drawer>
}
