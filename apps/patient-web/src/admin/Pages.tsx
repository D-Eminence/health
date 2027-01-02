import { formatPhone } from '@hid/ui/display'
import { useCallback, useId, useMemo, useState, type FormEvent } from 'react'
import {
  adminApi,
  type AdminActor,
  type CommercialPrice,
  type DemoRequest,
  type DemoStatus,
  type PlatformControl,
  type PriceProposal,
  type PriceTerms,
} from './api'
import { isHidApiError } from '@hid/http'
import { Card } from '../kasuwa/ui'
import { typedText } from '../typedNumber'
import { amountWords, naira, parseNaira } from '../ehr-blue/departments/commerce/money'
import {
  ActionForm, ConfirmAction, Subject, LoadMore, Page, Pager, Refresh, ResourceView, Status, Table, TestBadge, date, has, label, pageNumber,
  useCursorPages,
  useGovernedSubmit, useResource, useUrlFilters,
} from './ui'

/** `ListIdentityReviewsDto` statuses. */
const REVIEW_STATUSES = ['pending_new_identity_approval', 'review_required', 'resolved_existing_identity',
  'linked_existing', 'approved_new_identity', 'rejected', 'cancelled'] as const
/** `ListDemoRequestsDto` values. */
const DEMO_STATUSES: readonly DemoStatus[] = ['new', 'contacted', 'qualified', 'closed']
const DEMO_PRODUCTS = ['ehr', 'migrate', 'laboratory', 'pharmacy', 'outreach', 'api', 'general'] as const
/** The public site's "Earn with Health ID" referrals (apps/public-web/lib/referral.ts REFERRAL_SECTION). */
const REFERRAL_SECTION = 'referral'

export function ReviewsPage() {
  const [filters, setFilters] = useUrlFilters(['status', 'page'] as const)
  const page = pageNumber(filters.page)
  const load = useCallback((signal?: AbortSignal) => adminApi.reviews({ page,
    ...(filters.status ? { status: filters.status } : {}) }, signal), [page, filters.status])
  const resource = useResource(load, 'Identity reviews could not be loaded.')
  return <Page eyebrow="People and access" title="Identity review"
    description="Registration cases that need identity oversight. Decisions are made in the facility workflow; this view is read-only."
    action={<Refresh onClick={resource.reload} disabled={resource.loading} />}>
    <div className="admin-filters">
      <label>Status<select value={filters.status} onChange={event => setFilters({ status: event.target.value, page: '' })}>
        <option value="">Any status</option>
        {REVIEW_STATUSES.map(value => <option key={value} value={value}>{label(value)}</option>)}
      </select></label>
    </div>
    <ResourceView resource={resource} empty={result => result.items.length === 0}>{result => <>
      <p className="admin-result-count">Showing {result.items.length} of {result.total} reviews</p>
      <Table headings={['Case', 'Facility', 'Provider', 'Candidates', 'Status', 'Opened', 'Updated']}>
        {result.items.map(review => <tr key={review.id}><td>{review.maskedNin}</td><td>{review.facilityName}<TestBadge qa={review.qa} /></td>
          <td>{label(review.provider)}</td><td>{review.candidateCount}</td><td><Status value={review.status} /></td>
          <td>{date(review.createdAt)}</td><td>{date(review.updatedAt)}</td></tr>)}
      </Table>
      <Pager page={result.page} pageSize={result.pageSize} total={result.total} disabled={resource.loading}
        onPage={next => setFilters({ page: String(next) })} />
    </>}</ResourceView>
  </Page>
}

export function OperationsPage() {
  const services = useResource(adminApi.services, 'Service status could not be loaded.')
  const events = useResource(adminApi.events, 'Event delivery status could not be loaded.')
  return <Page eyebrow="Operations" title="Service health" description="Current service checks and event delivery state."
    action={<Refresh onClick={() => { services.reload(); events.reload() }} disabled={services.loading || events.loading} />}>
    <div className="admin-stack"><section className="admin-panel"><h2>Services</h2>
      <ResourceView resource={services} empty={result => result.services.length === 0}>{result => <>
        <p className="admin-result-count">Checked {date(result.checkedAt)}</p>
        <Table headings={['Service', 'State', 'Detail', 'Checked']}>
          {result.services.map(item => <tr key={item.service}><td><strong>{item.service}</strong></td>
            <td><Status value={item.state} /></td><td>{item.code ? label(item.code) : 'Not available'}</td>
            <td>{date(item.checkedAt)}</td></tr>)}
        </Table>
      </>}</ResourceView>
    </section><section className="admin-panel"><h2>Event delivery</h2>
      <ResourceView resource={events}>{result => <>
        <p><Status value={result.state} /> {result.code ? label(result.code) : null}</p>
        {result.metrics && <dl className="admin-detail-grid">{Object.entries(result.metrics).map(([key, value]) =>
          <div key={key}><dt>{label(key)}</dt><dd>{typeof value === 'boolean' ? value ? 'Yes' : 'No' : new Intl.NumberFormat('en-NG').format(value)}</dd></div>)}</dl>}
        {result.failures.length === 0 ? <p className="admin-note">No recent delivery failures reported.</p> : <>
          <p className="admin-note">{result.failures.length} recent delivery failures (newest 50 from the event dispatcher).</p>
          <Table headings={['Failed', 'Event type', 'Producer', 'Attempts', 'Error']}>
            {result.failures.map((item, index) => <tr key={item.eventId ?? index}><td>{date(item.failedAt)}</td>
              <td>{item.eventType ?? 'Unknown'}</td><td>{item.producer ?? 'Unknown'}</td><td>{item.attemptCount ?? '—'}</td>
              <td>{item.errorCode ? label(item.errorCode) : 'Not reported'}{item.errorSummary ? <small>{item.errorSummary}</small> : null}</td></tr>)}
          </Table>
        </>}
      </>}</ResourceView>
    </section></div>
  </Page>
}

/** The editor restarts from the server's values for each version; the confirmation outlives that reset. */
function PriceEdit({ price, reload }: { price: CommercialPrice; reload: () => void }) {
  const [notice, setNotice] = useState<string | null>(null)
  return <>
    <PriceEditor key={price.version} price={price} onEdit={() => setNotice(null)}
      onSaved={() => { setNotice('Pricing saved. Current catalog is being refreshed.'); reload() }} />
    {notice && <p role="status" className="admin-success">{notice}</p>}
  </>
}

/** An amount typed in minor units: plain digits only, so "2,5" is never 25 and "1,250" is never guessed. Null for anything else. */
function minorAmount(typed: string): number | null {
  const text = typedText(typed)
  return /^(0|[1-9]\d*)$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null
}
/** What an amount is typed in: naira, as everywhere on the site, or for another currency its minor units. What is sent is always minor units. */
const typedIn = (currency: string) => currency === 'NGN' ? 'naira' : `minor ${currency} units`
const typedAmount = (typed: string, currency: string) => currency === 'NGN' ? parseNaira(typed) : minorAmount(typed)
/** An amount as its box first shows it: "12,500.00". Empty for one that did not come as a number. */
const amountText = (amount: number | null, currency: string) => amount === null || !Number.isSafeInteger(amount) ? '' : currency === 'NGN' ? naira(amount).replace('₦', '') : String(amount)
const amountHelp = (typed: string, currency: string) => currency === 'NGN' ? amountWords(typed, 'Type an amount in naira, like 12,500 or 12500.00.')
  : `Enter the amount as a whole number of minor ${currency} units, with no comma, point or space, like 1250000.`
/** "₦12,500.00", or for another currency its minor units: "1,250,000 minor USD units". Never "₦0.00" for one that did not come as a number. */
const priceAmount = (amount: number, currency: string) => !Number.isSafeInteger(amount) ? 'No amount' : currency === 'NGN' ? naira(amount) : `${new Intl.NumberFormat('en-NG').format(amount)} ${typedIn(currency)}`

/** The amount of a price, with how it is read under it, and the price of now beside another one: a hundredfold slip is seen before it is saved. */
function AmountField({ value, now, currency, busy, onChange }: { value: string; now: number | null; currency: string; busy: boolean; onChange: (value: string) => void }) {
  const id = useId()
  const inNaira = currency === 'NGN'
  const amount = typedAmount(value, currency)
  const before = now !== null && Number.isSafeInteger(now) && now !== amount ? ` The price is ${naira(now)} now.` : ''
  return <>
    <label>Amount in {typedIn(currency)}<input inputMode={inNaira ? 'decimal' : 'numeric'} autoComplete="off" required aria-describedby={inNaira ? `${id}-naira` : undefined}
      value={value} readOnly={busy} onChange={event => onChange(event.target.value)} /></label>
    {inNaira && <p id={`${id}-naira`} className="admin-hint">{amount === null ? `In naira, like 12,500.00.${before}` : `That is ${naira(amount)}.${before}`}</p>}
  </>
}

function PriceEditor({ price, onEdit, onSaved }: { price: CommercialPrice; onEdit: () => void; onSaved: () => void }) {
  const [visibility, setVisibility] = useState<CommercialPrice['visibility']>(price.visibility)
  const [amount, setAmount] = useState(() => amountText(price.amount_minor, price.currency))
  const [active, setActive] = useState(price.active)
  const [reason, setReason] = useState('')
  const governed = useGovernedSubmit()
  const { busy, error } = governed
  const needsAmount = visibility === 'fixed' || visibility === 'starting_from'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || reason.trim().length < 8) return
    const amountMinor = needsAmount ? typedAmount(amount, price.currency) : null
    if (needsAmount && amountMinor === null) { governed.setError(amountHelp(amount, price.currency)); return }
    onEdit()
    const done = await governed.submit(idempotencyKey => adminApi.command(
      `/api/v1/admin/pricing/products/${encodeURIComponent(price.product_slug)}/prices/${encodeURIComponent(price.context)}`,
      { visibility, amountMinor, currency: price.currency, billingPeriod: price.billing_period,
        unit: price.unit, active, reason: reason.trim() },
      { version: price.version, idempotencyKey }), 'Pricing could not be updated.')
    if (done !== null) onSaved()
  }

  return <details className="admin-action"><summary>Edit price</summary><form className="admin-action-form" onSubmit={event => void submit(event)}>
    <label>Visibility<select value={visibility} onChange={event => { setVisibility(event.target.value as CommercialPrice['visibility']); governed.setError(null) }}>
      {['fixed', 'starting_from', 'contact_sales', 'custom_quote', 'hidden'].map(value => <option key={value} value={value}>{label(value)}</option>)}
    </select></label>
    {needsAmount && <AmountField value={amount} now={price.amount_minor} currency={price.currency} busy={busy} onChange={value => { setAmount(value); governed.setError(null) }} />}
    <label className="admin-checkbox"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} /> Active</label>
    <label>Reason for this change<textarea minLength={8} maxLength={500} required rows={3}
      value={reason} onChange={event => setReason(event.target.value)} /></label>
    <button className="admin-primary" type="submit" disabled={busy || reason.trim().length < 8}>{busy ? 'Saving…' : 'Save price'}</button>
    {error && <p role="alert" className="admin-error">{error}</p>}
  </form></details>
}

/** A price's terms in words: "Fixed · ₦12,500.00 · Active". */
function terms(value: PriceTerms, currency: string) {
  const amount = value.amountMinor === null ? 'No amount' : priceAmount(value.amountMinor, currency)
  return `${label(value.visibility)} · ${amount} · ${value.active ? 'Active' : 'Inactive'}`
}

/**
 * Price proposals (GROWTH_DASHBOARD_SPEC.md §4): the growth role proposes, another administrator with pricing.manage
 * approves or rejects. 404 means the backend does not serve them yet; then nobody is offered a form that cannot save.
 */
type ProposalsState = { state: 'served'; items: PriceProposal[] } | { state: 'not-served' } | { state: 'none' }
function proposalsRead(signal?: AbortSignal): Promise<ProposalsState> {
  return adminApi.priceProposals(signal).then(list => ({ state: 'served' as const, items: list.items }))
    .catch((error: unknown) => {
      if (isHidApiError(error) && error.status === 404) return { state: 'not-served' as const }
      throw error
    })
}

function ProposeEditor({ price, onSent }: { price: CommercialPrice; onSent: () => void }) {
  const [visibility, setVisibility] = useState<CommercialPrice['visibility']>(price.visibility)
  const [amount, setAmount] = useState(() => amountText(price.amount_minor, price.currency))
  const [active, setActive] = useState(price.active)
  const [reason, setReason] = useState('')
  const governed = useGovernedSubmit()
  const { busy, error } = governed
  const needsAmount = visibility === 'fixed' || visibility === 'starting_from'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || reason.trim().length < 8) return
    const amountMinor = needsAmount ? typedAmount(amount, price.currency) : null
    if (needsAmount && amountMinor === null) { governed.setError(amountHelp(amount, price.currency)); return }
    const done = await governed.submit(idempotencyKey => adminApi.command('/api/v1/admin/pricing/proposals',
      { productSlug: price.product_slug, context: price.context, priceVersion: price.version, visibility, amountMinor,
        active, reason: reason.trim() }, { idempotencyKey }), 'The proposal could not be sent.')
    if (done !== null) onSent()
  }

  return <details className="admin-action"><summary>Propose a change</summary><form className="admin-action-form" onSubmit={event => void submit(event)}>
    <label>Visibility<select value={visibility} onChange={event => { setVisibility(event.target.value as CommercialPrice['visibility']); governed.setError(null) }}>
      {['fixed', 'starting_from', 'contact_sales', 'custom_quote', 'hidden'].map(value => <option key={value} value={value}>{label(value)}</option>)}
    </select></label>
    {needsAmount && <AmountField value={amount} now={price.amount_minor} currency={price.currency} busy={busy} onChange={value => { setAmount(value); governed.setError(null) }} />}
    <label className="admin-checkbox"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} /> Active</label>
    <label>Why this change<textarea minLength={8} maxLength={500} required rows={3}
      value={reason} onChange={event => setReason(event.target.value)} /></label>
    <button className="admin-primary" type="submit" disabled={busy || reason.trim().length < 8}>{busy ? 'Sending…' : 'Send for approval'}</button>
    {error && <p role="alert" className="admin-error">{error}</p>}
  </form></details>
}

function ProposalDecision({ proposal, action, onDone }: { proposal: PriceProposal; action: 'approve' | 'reject' | 'withdraw'; onDone: (text: string) => void }) {
  const [note, setNote] = useState('')
  const governed = useGovernedSubmit()
  const { busy, error } = governed
  const noteNeeded = action === 'reject'
  const title = action === 'approve' ? 'Approve' : action === 'reject' ? 'Reject' : 'Withdraw'
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || (noteNeeded && note.trim().length < 8)) return
    const done = await governed.submit(idempotencyKey => adminApi.command(
      `/api/v1/admin/pricing/proposals/${encodeURIComponent(proposal.id)}/${action}`,
      action === 'withdraw' ? {} : { note: note.trim() || null }, { version: proposal.version, idempotencyKey }),
    `The proposal could not be ${action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'withdrawn'}.`, undefined,
    `${action} the price proposal for ${label(proposal.productSlug)}`)
    if (done !== null) onDone(action === 'approve' ? 'Approved. The new price is live on the public website.'
      : action === 'reject' ? 'Rejected. The price has not changed.' : 'Withdrawn. The price has not changed.')
  }
  return <details className="admin-action"><summary>{title}</summary><form className="admin-action-form" onSubmit={event => void submit(event)}>
    {action === 'approve' && <p className="admin-note">The public website shows the new price as soon as you approve.</p>}
    {action !== 'withdraw' && <label>{noteNeeded ? 'Why you are rejecting it' : 'Note (optional)'}<textarea minLength={noteNeeded ? 8 : 0} maxLength={500}
      required={noteNeeded} rows={2} value={note} onChange={event => setNote(event.target.value)} /></label>}
    <button className={action === 'approve' ? 'admin-primary' : 'admin-secondary'} type="submit"
      disabled={busy || (noteNeeded && note.trim().length < 8)}>{busy ? 'Saving…' : `${title} proposal`}</button>
    {error && <p role="alert" className="admin-error">{error}</p>}
  </form></details>
}

function ProposalList({ items, actor, reload, productName }: { items: PriceProposal[]; actor: AdminActor; reload: () => void; productName: (slug: string) => string }) {
  const [notice, setNotice] = useState<string | null>(null)
  const canDecide = has(actor, 'platform.pricing.manage')
  const done = (text: string) => { setNotice(text); reload() }
  return <section className="admin-panel" aria-labelledby="admin-price-proposals">
    <div className="admin-panel-head"><div><h2 id="admin-price-proposals">Waiting for approval</h2>
      <p>{items.length === 0 ? 'No price changes are waiting.' : 'Price changes proposed by the growth team. Someone other than the person who proposed it approves.'}</p></div></div>
    {notice && <p role="status" className="admin-success">{notice}</p>}
    {items.length > 0 && <div className="admin-price-list">{items.map(proposal => {
      const own = proposal.proposedBy.accountId === actor.accountId
      return <div className="admin-price" key={proposal.id}>
        <div><strong>{productName(proposal.productSlug)} · {label(proposal.context)}</strong>
          <span>Now: {terms(proposal.current, proposal.currency)}</span>
          <span>Proposed: {terms(proposal.proposed, proposal.currency)}</span>
          <small>{proposal.reason} · {proposal.proposedBy.name ?? 'Someone'}, {date(proposal.proposedAt)}</small></div>
        <div>
          {canDecide && !own && <><ProposalDecision proposal={proposal} action="approve" onDone={done} />
            <ProposalDecision proposal={proposal} action="reject" onDone={done} /></>}
          {own && <ProposalDecision proposal={proposal} action="withdraw" onDone={done} />}
        </div>
      </div>
    })}</div>}
  </section>
}

export function PricingPage({ actor }: { actor: AdminActor }) {
  const resource = useResource(adminApi.pricing, 'The pricing catalog could not be loaded.')
  const canManage = has(actor, 'platform.pricing.manage')
  const canPropose = has(actor, 'platform.pricing.propose') && !canManage
  const loadProposals = useCallback((signal?: AbortSignal): Promise<ProposalsState> => canManage || canPropose
    ? proposalsRead(signal) : Promise.resolve({ state: 'none' as const }), [canManage, canPropose])
  const proposals = useResource(loadProposals, 'Price proposals could not be loaded.')
  const proposing = canPropose && proposals.data?.state === 'served'
  const [sent, setSent] = useState<string | null>(null)
  const reload = () => { resource.reload(); proposals.reload() }
  return <Page eyebrow="Commercial" title="Pricing" description="The current catalog controls what the public website may display. Quote prices have no fabricated amount."
    action={<Refresh onClick={reload} disabled={resource.loading} />}>
    {canPropose && proposals.data?.state === 'not-served' && <p className="admin-note">Proposing a price change isn’t connected yet. You can see every price here; for now a founder changes them.</p>}
    {proposals.error && <p role="alert" className="admin-error">{proposals.error}</p>}
    {proposals.data?.state === 'served' && <ProposalList items={proposals.data.items} actor={actor} reload={reload}
      productName={slug => resource.data?.products.find(product => product.slug === slug)?.name ?? label(slug)} />}
    {sent && <p role="status" className="admin-success">{sent}</p>}
    <ResourceView resource={resource} empty={catalog => catalog.products.length === 0}>{catalog => <div className="admin-stack">
      {catalog.products.map(product => <section className="admin-panel" key={product.slug}>
        <div className="admin-panel-head"><div><h2>{product.name}</h2><p>{product.slug}</p></div><Status value={product.status} /></div>
        {canManage && <ActionForm title="Change status" subject={<Subject name={product.name} detail={`Now ${label(product.status).toLowerCase()}`} />}
          describe={choice => choice ? { title: `Change ${product.name}?`, effect: <>{product.name} becomes <strong>{choice.title.toLowerCase()}</strong> on the public website.</>,
            undo: 'You can change it back from this page.', confirmLabel: `Make it ${choice.title.toLowerCase()}`, done: `${product.name} is now ${choice.title.toLowerCase()}.`,
            destructive: choice.value === 'retired' } : {}} options={
          ['active', 'coming_soon', 'draft', 'retired'].filter(value => value !== product.status)
            .map(value => ({ value, title: label(value) }))
        } onSubmit={async (status, reason, idempotencyKey) => {
          await adminApi.command(`/api/v1/admin/pricing/products/${encodeURIComponent(product.slug)}`,
            { name: product.name, status, reason }, { version: product.version, idempotencyKey })
          resource.reload()
        }} />}
        {catalog.prices.filter(price => price.product_slug === product.slug).length === 0
          ? <p className="admin-note">No price contexts are configured for this product.</p>
          : <div className="admin-price-list">{catalog.prices.filter(price => price.product_slug === product.slug).map(price =>
            <div className="admin-price" key={price.context}>
              <div><strong>{label(price.context)}</strong><span>{label(price.visibility)} · {price.active ? 'Active' : 'Inactive'}</span>
                <small>{price.amount_minor === null ? 'Amount available on request' : priceAmount(price.amount_minor, price.currency)}
                  {price.billing_period ? ` · ${label(price.billing_period)}` : ''}{price.unit ? ` · ${price.unit}` : ''}</small></div>
              {canManage && <div><PriceEdit price={price} reload={resource.reload} /></div>}
              {proposing && <div><ProposeEditor key={price.version} price={price}
                onSent={() => { setSent('Sent for approval. The price stays as it is until someone approves it.'); proposals.reload() }} /></div>}
            </div>)}</div>}
      </section>)}
    </div>}</ResourceView>
  </Page>
}

/**
 * The confirmation is page-level because the reload starts the list again from
 * its first page, which removes a row loaded with "Load more".
 */
function DemoAction({ request, onSaved }: { request: DemoRequest; onSaved: () => void }) {
  return <ActionForm title="Change status" subject={<Subject name={request.contactName} detail={request.organizationName ?? request.contactEmail} />}
    describe={choice => choice ? { title: 'Change this request’s status?', effect: <>It will show as <strong>{choice.title.toLowerCase()}</strong>.</>,
      undo: 'You can change it again later.', confirmLabel: `Mark ${choice.title.toLowerCase()}`,
      done: `The request from ${request.contactName} is now ${choice.title.toLowerCase()}.` } : {}}
    options={DEMO_STATUSES.filter(value => value !== request.status).map(value => ({ value, title: label(value) }))}
    onSubmit={async (status, reason) => {
      await adminApi.command(`/api/v1/admin/demo-requests/${encodeURIComponent(request.id)}/status`,
        { status, reason }, { version: request.version })
      onSaved()
    }} />
}

export function DemosPage({ actor }: { actor: AdminActor }) {
  const [filters, setFilters] = useUrlFilters(['status', 'product'] as const)
  const status = DEMO_STATUSES.find(value => value === filters.status)
  const product = DEMO_PRODUCTS.find(value => value === filters.product)
  const query = useMemo(() => ({ ...(status ? { status } : {}), ...(product ? { productCode: product } : {}) }),
    [status, product])
  const load = useCallback((signal?: AbortSignal) => adminApi.demos(query, {}, signal), [query])
  const resource = useResource(load, 'Demo requests could not be loaded.')
  const pages = useCursorPages(resource, (cursor, signal) => adminApi.demos(query, { cursor }, signal),
    'More demo requests could not be loaded.')
  const manage = has(actor, 'platform.demo.manage')
  return <Page eyebrow="Commercial" title="Demo requests" description="Requests from the public Health ID website."
    action={<Refresh onClick={resource.reload} disabled={resource.loading} />}>
    <div className="admin-filters">
      <label>Status<select value={filters.status} onChange={event => setFilters({ status: event.target.value })}>
        <option value="">Any status</option>
        {DEMO_STATUSES.map(value => <option key={value} value={value}>{label(value)}</option>)}
      </select></label>
      <label>Product<select value={filters.product} onChange={event => setFilters({ product: event.target.value })}>
        <option value="">Any product</option>
        {DEMO_PRODUCTS.map(value => <option key={value} value={value}>{label(value)}</option>)}
      </select></label>
    </div>
    <ResourceView resource={resource} emptyTitle="No demo requests match" empty={result => result.items.length === 0}>{() => <>
      <p className="m-0 text-caption text-ink-3">{pages.items.length} requests, newest first{pages.hasMore ? '. More below.' : ''}</p>
      <Table headings={['Contact', 'Organization', 'Product', 'Sent', 'Status', ...(manage ? [''] : [])]}>
      {pages.items.map(item => <tr key={item.id}>
        <td><strong>{item.contactName}</strong><small>{item.contactEmail}</small>
          {item.contactPhone && <small>{formatPhone(item.contactPhone)}</small>}{item.contactRole && <small>{item.contactRole}</small>}</td>
        <td>{item.sourceSection === REFERRAL_SECTION && <span className="mb-1.5 block"><Status value="referral" /></span>}
          {item.organizationName ? <strong>{item.organizationName}</strong> : 'Not provided'}
          {item.organizationType && <small>{label(item.organizationType)}</small>}
          {item.message && <details className="admin-action"><summary>Message</summary>
            <p className="admin-demo-message">{item.message}</p></details>}</td>
        <td>{label(item.productCode)}</td><td>{date(item.createdAt)}</td>
        <td><Status value={item.status} /></td>
        {manage && <td className="text-right"><DemoAction request={item} onSaved={resource.reload} /></td>}
      </tr>)}
    </Table>
      <LoadMore pages={pages} label="Load more requests" /></>}</ResourceView>
  </Page>
}

/** A control's name in words, where its key alone does not say it. */
const CONTROL_NAMES: Readonly<Record<string, string>> = {
  clinician_signup_enabled: 'Clinician sign-up',
  cross_facility_orders_enabled: 'Orders between facilities',
  cross_facility_route_access_enabled: 'Work on orders from other facilities',
  outreach_organiser_signup_enabled: 'Sign-up to run outreach',
}
const controlName = (key: string) => CONTROL_NAMES[key] ?? label(key.replace(/_enabled$/, ''))

/** What a control does, in a line. */
const CONTROL_NOTES: Readonly<Record<string, string>> = {
  // hid-system ADR-066 (0098), seeded off.
  clinician_signup_enabled: 'Lets doctors and nurses apply at /provider/join. Two Super Admins review each one, so turn it on '
    + 'only when the queue is staffed.',
  // P4c (Novu), seeded off: switched on with facility sign-up and staff invitations after the closed-state checks.
  cross_facility_orders_enabled: 'Lets clinicians send lab requests and prescriptions to other facilities. Turning it off stops '
    + 'new sends; accepted work carries on.',
  // P4c (Novu), seeded on: off only to stop all work on accepted orders at once if something goes wrong.
  cross_facility_route_access_enabled: 'Lets labs and pharmacies work on accepted orders from other facilities. Turn it off only '
    + 'to stop all of that work at once.',
  // Open sign-up on outreach. (owner decisions of 11 November 2026), seeded off.
  outreach_organiser_signup_enabled: 'Lets volunteers, NGOs and community groups sign up on Health ID Outreach, and lets a staff '
    + 'login start its own outreach group. Health ID does not check a new group before its campaigns start, so someone should '
    + 'watch “Outreach organisers” and pause any group that misuses it. Turning it off stops new sign-ups; existing groups carry on.',
}

function ControlAction({ control, reload }: { control: PlatformControl; reload: () => void }) {
  const name = controlName(control.controlKey)
  const turningOn = !control.enabled
  // Turning maintenance on stops the service; for every other switch, turning it off does.
  const stops = /maintenance/.test(control.controlKey) ? turningOn : !turningOn
  const verb = turningOn ? 'Turn on' : 'Turn off'
  return <ConfirmAction label={`${verb} ${name.toLowerCase()}`} variant={stops ? 'danger' : 'secondary'}
    spec={{ title: `${verb} ${name.toLowerCase()}?`, subject: <Subject name={name} detail={`Now ${control.enabled ? 'on' : 'off'}`} />,
      effect: `${name} is ${turningOn ? 'on' : 'off'} for everyone at once.`, undo: `You can turn it ${turningOn ? 'off' : 'back on'} from this page.`,
      confirmLabel: `${verb}`, destructive: stops, stepUp: `${verb.toLowerCase()} ${name.toLowerCase()}`,
      done: `${name} is ${turningOn ? 'on' : 'off'}.` }}
    onSubmit={async reason => {
      await adminApi.command('/api/v1/admin/controls', { controlKey: control.controlKey,
        enabled: !control.enabled, reason }, { version: control.version })
      reload()
    }} />
}

export function ControlsPage({ actor }: { actor: AdminActor }) {
  const resource = useResource(adminApi.controls, 'Platform controls could not be loaded.')
  return <Page eyebrow="Operations" title="Platform controls" description="Switches that change the platform for everyone. Each change is recorded."
    action={<Refresh onClick={resource.reload} disabled={resource.loading} />}>
    <ResourceView resource={resource} emptyTitle="No controls" empty={controls => controls.length === 0}>{controls => <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-4">
      {controls.map(control => <Card as="article" className="flex flex-col gap-3 p-5" key={control.controlKey}>
        <div className="flex items-start justify-between gap-3"><h2 className="m-0 text-title-3 text-ink">{controlName(control.controlKey)}</h2>
          <Status value={control.enabled ? 'on' : 'off'} text={control.enabled ? 'On' : 'Off'} /></div>
        {Object.hasOwn(CONTROL_NOTES, control.controlKey) && <p className="m-0 text-sm text-ink-2">{CONTROL_NOTES[control.controlKey]}</p>}
        <p className="m-0 text-caption text-ink-3">Last change {date(control.updatedAt)}{control.reason ? `: “${control.reason}”` : ''}</p>
        {has(actor, 'platform.control.manage') && <div><ControlAction control={control} reload={resource.reload} /></div>}
      </Card>)}
    </div>}</ResourceView>
  </Page>
}
