import { useCallback, useState, type ReactNode } from 'react'
import { isHidApiError } from '@hid/http'
import { adminApi, FUNNEL_STEPS, type ActivityDays, type AdminActor, type GrowthAudience, type GrowthFunnel,
  type GrowthSources, type GrowthSummary } from './api'
import { NotSetUp, PeriodSwitch, Section } from './Activity'
import { ACTIONABLE_REFUSALS } from './problems'
import { Page, Refresh, has, label, useResource, type Resource } from './ui'
import { Card, StatCard, StatGroup } from '../kasuwa/ui'
import { Segmented } from '../kasuwa/interactive'
import { LoadingRows } from '../kasuwa/parts'

/**
 * The Growth page (docs/GROWTH_DASHBOARD_SPEC.md): what the growth and marketing role works from. Platform
 * figures, the facility and patient funnels, where people come from, and links to Pricing and Demo requests. Every
 * figure is read from the backend; a part the backend does not serve yet says so and never shows a made-up number.
 */

const number = (value: number) => new Intl.NumberFormat('en-NG').format(value)
const percent = (value: number) => `${new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(value)}%`

/** A read the backend does not serve yet (404), or refuses this administrator (403): said, not shown as an error. */
const NOT_CONNECTED = { notConnected: true } as const
type NotConnected = typeof NOT_CONNECTED
const isNotConnected = (value: unknown): value is NotConnected => value === NOT_CONNECTED
function growthRead<T>(load: Promise<T>): Promise<T | NotConnected> {
  return load.catch((error: unknown) => {
    if (isHidApiError(error) && (error.status === 404 || (error.status === 403 && !ACTIONABLE_REFUSALS.has(error.code)))) return NOT_CONNECTED
    throw error
  })
}

/** What each product is called on this page. */
const PRODUCT_TITLES: Readonly<Record<string, string>> = {
  ehr: 'Hospitals and clinics on EHR', pharmacy: 'Pharmacies', laboratory: 'Laboratories', migrate: 'Facilities on Migrate',
  outreach: 'Outreach organisers',
}

/** "+21% on the 30 days before", or nothing when it can't be said. */
function change(now: number | null, before: number | null, days: number): string | undefined {
  if (now === null || before === null) return undefined
  if (before === 0) return now > 0 ? `${number(now)} new, none in the ${days} days before` : `None new in ${days} days`
  const pct = Math.round((now - before) / before * 100)
  return `${number(now)} new · ${pct === 0 ? 'same as' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}% on`} the ${days} days before`
}

function Part<T>({ resource, id, title, what, children }: {
  resource: Resource<T | NotConnected>; id: string; title: string; what: string; children: (value: T) => ReactNode
}) {
  if (resource.loading && resource.data === null) return <Card className="overflow-hidden"><LoadingRows label={`Loading ${title.toLowerCase()}`} /></Card>
  if (resource.error) return <Card aria-labelledby={id} className="p-5">
    <h3 id={id} className="m-0 text-sm font-semibold text-ink">{title}</h3>
    <p className="m-0 mt-1 text-sm text-ink-2" role="status">Couldn’t load {what} just now. Select Refresh in a minute.</p>
  </Card>
  if (resource.data === null) return null
  if (isNotConnected(resource.data)) return <NotSetUp id={id} title={title}>
    {`This will show ${what} once the backend serves it. Until then nothing here is estimated.`}
  </NotSetUp>
  return <>{children(resource.data)}</>
}

export function SummaryFigures({ summary }: { summary: GrowthSummary }) {
  const days = summary.days
  return <StatGroup cols={3} label="Platform figures">
    <StatCard label="Registered patients" value={number(summary.patients.total)}
      hint={change(summary.patients.newInPeriod, summary.patients.prevNewInPeriod, days)} />
    <StatCard label="Active healthcare staff" value={number(summary.staff.activeMemberships)}
      hint={summary.staff.newInPeriod === null ? undefined : `${number(summary.staff.newInPeriod)} joined in ${days} days`} />
    {summary.facilities.map(row => <StatCard key={row.product} label={PRODUCT_TITLES[row.product] ?? label(row.product)}
      value={number(row.onboarded)} hint={change(row.newInPeriod, row.prevNewInPeriod, days)} />)}
  </StatGroup>
}

/**
 * The funnel as one bar per step, each as wide as its share of the first step, with how many were kept from the step
 * before. The step that loses the most people is named in words, not by colour alone.
 */
export function FunnelChart({ funnel }: { funnel: GrowthFunnel }) {
  const counts = new Map(funnel.steps.map(step => [step.key, step.count]))
  const steps = FUNNEL_STEPS[funnel.audience].map(step => ({ ...step, count: counts.get(step.key) ?? null }))
  const first = steps.find(step => step.count !== null && step.count > 0)?.count ?? null
  let worst: { from: string; to: string; lost: number; pct: number } | null = null
  steps.forEach((step, index) => {
    const before = steps[index - 1]
    if (!before || before.count === null || step.count === null || before.count === 0) return
    const lost = before.count - step.count
    const pct = lost / before.count * 100
    if (lost > 0 && (!worst || pct > worst.pct)) worst = { from: before.title, to: step.title, lost, pct }
  })
  const biggest = worst as { from: string; to: string; lost: number; pct: number } | null
  const id = `admin-growth-funnel-${funnel.audience}`
  return <Card aria-labelledby={id} className="p-5">
    <h3 id={id} className="m-0 text-sm font-semibold text-ink">{funnel.audience === 'facility' ? 'Facilities, from first visit to first patient' : 'Patients, from first visit to sharing records'}</h3>
    {biggest && <p className="m-0 mt-1 text-sm text-ink-2">Biggest drop: <strong className="font-semibold text-ink">{biggest.from}</strong> to <strong className="font-semibold text-ink">{biggest.to}</strong>, {number(biggest.lost)} people ({percent(biggest.pct)}) lost.</p>}
    <ol className="m-0 mt-4 flex list-none flex-col gap-3 p-0">
      {steps.map((step, index) => {
        const before = steps[index - 1]?.count ?? null
        const kept = step.count !== null && before !== null && before > 0 ? step.count / before * 100 : null
        const width = step.count !== null && first ? Math.max(2, step.count / first * 100) : 0
        return <li key={step.key} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="text-ink">{step.title}</span>
            <span className="tabular text-ink-2">{step.count === null ? 'Not measured yet' : number(step.count)}{kept !== null && <span className="text-ink-3"> · {percent(kept)} of the step before</span>}</span>
          </div>
          <div aria-hidden="true" className="h-2.5 overflow-hidden rounded-sm bg-surface-tint">
            <span className="block h-full rounded-sm bg-brand-fill" style={{ width: `${width}%` }} />
          </div>
        </li>
      })}
    </ol>
  </Card>
}

export function SourcesTable({ sources }: { sources: GrowthSources }) {
  const id = `admin-growth-sources-${sources.audience}`
  const rows = [...sources.sources].sort((a, b) => b.started - a.started)
  return <Card aria-labelledby={id} className="p-5">
    <h3 id={id} className="m-0 text-sm font-semibold text-ink">Where they came from</h3>
    {rows.length === 0 ? <p className="m-0 mt-2 text-sm text-ink-3">No one started in this period.</p>
      : <div className="mt-2 overflow-x-auto"><table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">Where they came from</caption>
        <thead><tr className="text-xs text-ink-3">
          <th scope="col" className="py-1.5 pr-3 font-medium">Source</th>
          <th scope="col" className="py-1.5 pr-3 text-right font-medium">Visits</th>
          <th scope="col" className="py-1.5 pr-3 text-right font-medium">Started</th>
          <th scope="col" className="py-1.5 pr-3 text-right font-medium">Converted</th>
          <th scope="col" className="py-1.5 text-right font-medium">Conversion</th>
        </tr></thead>
        <tbody className="divide-y divide-line">{rows.map(row => <tr key={`${row.source}|${row.medium ?? ''}|${row.campaign ?? ''}`}>
          <td className="py-2 pr-3 text-ink"><span className="break-all">{row.source}</span>
            {(row.medium || row.campaign) && <span className="block text-xs text-ink-3">{[row.medium, row.campaign].filter(Boolean).join(' · ')}</span>}</td>
          <td className="py-2 pr-3 text-right tabular text-ink-2">{row.visits === null ? '–' : number(row.visits)}</td>
          <td className="py-2 pr-3 text-right tabular text-ink-2">{number(row.started)}</td>
          <td className="py-2 pr-3 text-right tabular text-ink-2">{number(row.activated)}</td>
          <td className="py-2 text-right tabular text-ink">{row.started > 0 ? percent(row.activated / row.started * 100) : '–'}</td>
        </tr>)}</tbody>
      </table></div>}
  </Card>
}

function LinkCard({ to, title, children }: { to: string; title: string; children: ReactNode }) {
  return <StatCard to={to} label={title} value={children} />
}

export function GrowthPage({ actor }: { actor: AdminActor }) {
  const [days, setDays] = useState<ActivityDays>(30)
  const [audience, setAudience] = useState<GrowthAudience>('facility')
  const summary = useResource(useCallback((signal?: AbortSignal) => growthRead(adminApi.growthSummary(days, signal)), [days]),
    'The platform figures could not be loaded.')
  const funnel = useResource(useCallback((signal?: AbortSignal) => growthRead(adminApi.growthFunnel(days, audience, signal)), [days, audience]),
    'The funnel could not be loaded.')
  const sources = useResource(useCallback((signal?: AbortSignal) => growthRead(adminApi.growthSources(days, audience, signal)), [days, audience]),
    'Where people came from could not be loaded.')
  const proposals = useResource(useCallback((signal?: AbortSignal) => has(actor, 'platform.pricing.read')
    ? growthRead(adminApi.priceProposals(signal)) : Promise.resolve(NOT_CONNECTED), [actor]), 'Price proposals could not be loaded.')
  const demos = useResource(useCallback((signal?: AbortSignal) => has(actor, 'platform.demo.read')
    ? growthRead(adminApi.demos({ status: 'new' }, { limit: 100 }, signal)) : Promise.resolve(NOT_CONNECTED), [actor]),
  'Demo requests could not be loaded.')
  const reload = () => { summary.reload(); funnel.reload(); sources.reload(); proposals.reload(); demos.reload() }
  const loading = summary.loading || funnel.loading || sources.loading

  const waitingProposals = proposals.data && !isNotConnected(proposals.data) ? proposals.data.items.length : null
  const newDemos = demos.data && !isNotConnected(demos.data) ? `${number(demos.data.items.length)}${demos.data.nextCursor ? '+' : ''}` : null

  return <Page eyebrow="Commercial" title="Growth" description="Platform figures, the sales funnel and where people come from. No person is identified here."
    action={<div className="flex flex-wrap items-center gap-2"><PeriodSwitch value={days} onChange={setDays} /><Refresh onClick={reload} disabled={loading} /></div>}>

    {(has(actor, 'platform.pricing.read') || has(actor, 'platform.demo.read')) && <StatGroup cols={2} label="Your queues">
      {has(actor, 'platform.demo.read') && (newDemos === null
        ? <LinkCard to="/admin/demos" title="See every demo request">Demo requests</LinkCard>
        : <LinkCard to="/admin/demos?status=new" title="New demo requests">{newDemos}</LinkCard>)}
      {has(actor, 'platform.pricing.read') && (waitingProposals === null
        ? <LinkCard to="/admin/pricing" title="See every price">Pricing</LinkCard>
        : <LinkCard to="/admin/pricing" title="Price changes waiting for approval">{number(waitingProposals)}</LinkCard>)}
    </StatGroup>}

    <Section id="admin-growth-figures" title="Platform figures" description={`Totals now, and what is new in the last ${days} days.`}>
      <Part resource={summary} id="admin-growth-figures-card" title="Platform figures" what="registered patients, staff and the facilities on each product">
        {value => <SummaryFigures summary={value} />}
      </Part>
    </Section>

    <Section id="admin-growth-funnel" title="Sales funnel" description={`People who started in the last ${days} days, and how far they got.`}>
      <Segmented className="self-start" ariaLabel="Funnel for" value={audience} onChange={setAudience}
        options={[{ value: 'facility', label: 'Facilities' }, { value: 'patient', label: 'Patients' }]} />
      <div className="grid gap-3 xl:grid-cols-2">
        <Part resource={funnel} id="admin-growth-funnel-card" title="Sales funnel" what="each step of sign-up and where people drop off">
          {value => <FunnelChart funnel={value} />}
        </Part>
        <Part resource={sources} id="admin-growth-sources-card" title="Where they came from" what="the sites and campaigns people came from, and how many of each converted">
          {value => <SourcesTable sources={value} />}
        </Part>
      </div>
    </Section>
  </Page>
}
