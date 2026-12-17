import { useCallback } from 'react'
import { Building2, CircleCheck, Coins, Hourglass, Users, Wallet } from 'lucide-react'
import { useDocumentTitle } from '../../authSteps'
import { Alert, Button, Card, CardHeader, PageSkeleton, StatCard, StatGroup, Timeline } from '../../kasuwa/ui'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { usePartner } from '../session'
import type { TeamPerformanceRow } from '../types'
import { Cell, DataTable, moment, money, PartnerPage, usePartnerRead } from '../ui'
import { eventWords, MEMBER_TYPE_WORDS, percentOf } from '../words'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "2026-11" → "Nov 2026". */
const monthOf = (value: string) => {
  const [year, month] = value.split('-')
  const name = MONTHS[Number(month) - 1]
  return name && year ? `${name} ${year}` : value
}

/**
 * The partner's home (contract section 9, functions 11 and 27): facilities registered and onboarded, the conversion,
 * the last six months' registrations, earnings (own facilities, the team's, still to be paid), the latest activity,
 * and for a master the team's performance.
 */
export function OverviewPage() {
  useDocumentTitle(`Overview · ${PARTNER_PRODUCT_NAME}`)
  const { me, isMaster, can } = usePartner()
  const load = useCallback(() => partnerApi.overview(), [])
  const overview = usePartnerRead(load, 'your overview')
  const seesTeam = isMaster && can('partner.team.read')
  const loadTeam = useCallback(() => seesTeam ? partnerApi.teamPerformance() : Promise.resolve({ items: [] as TeamPerformanceRow[] }), [seesTeam])
  const team = usePartnerRead(loadTeam, 'your team’s performance')
  const data = overview.data
  const firstName = me.member.fullName.split(/\s+/)[0] ?? me.member.fullName
  if (overview.loading && !data) return <PageSkeleton />
  if (!data) {
    return <PartnerPage title={`Welcome, ${firstName}`}>
      <Alert intent="error" title="Couldn’t load your overview" action={<Button size="sm" onClick={overview.reload}>Try again</Button>}>{overview.error}</Alert>
    </PartnerPage>
  }
  const teamRows = team.data?.items.filter(row => row.memberId !== me.member.id) ?? []
  const peak = Math.max(1, ...data.registrations.map(month => month.count))
  return <PartnerPage title={`Welcome, ${firstName}`} description={`${MEMBER_TYPE_WORDS[me.member.memberType]}${me.reportingMaster ? ` in ${me.reportingMaster.name}’s team` : ''}`}
    actions={can('partner.lead.write') ? <Button variant="primary" icon={Building2} to="/facilities?add=1">Register a facility</Button> : undefined}>
    <StatGroup label="Your facilities">
      <StatCard label="Facilities registered" value={data.counts.facilities} icon={Building2} to="/facilities" />
      <StatCard label="Onboarded" value={data.counts.onboarded} icon={CircleCheck} tone="success" hint={`${percentOf(data.conversionBasisPoints)} of those registered`} />
      <StatCard label="In progress" value={data.counts.inProgress} icon={Hourglass} tone="info" />
      {data.counts.teamMembers !== null && <StatCard label="Team members" value={data.counts.teamMembers} icon={Users} to="/team" />}
    </StatGroup>
    <StatGroup label="Your earnings" cols={3}>
      <StatCard label="From your facilities" value={money(data.earnings.directKobo)} icon={Coins} />
      <StatCard label="From your team’s facilities" value={money(data.earnings.overrideKobo)} icon={Users} />
      <StatCard label="Still to be paid" value={money(data.earnings.outstandingKobo)} icon={Wallet} tone="warn" to="/earnings" />
    </StatGroup>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Registrations, last six months" />
        <ul className="m-0 flex list-none flex-col gap-2 px-5 pb-5">
          {data.registrations.map(month => <li key={month.month} className="flex items-center gap-3 text-sm">
            <span className="w-20 shrink-0 text-ink-2">{monthOf(month.month)}</span>
            <span className="h-2 rounded-full bg-brand-fill/70" style={{ width: `${Math.round((month.count / peak) * 100)}%`, minWidth: month.count ? '0.5rem' : 0 }} aria-hidden />
            <span className="tabular text-ink">{month.count}</span>
          </li>)}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Recent activity" actions={<Button size="sm" variant="ghost" to="/activity">See all</Button>} />
        <Timeline empty="Nothing yet. Registered facilities and payments show here."
          items={data.recentActivity.map(event => ({ id: event.id, who: event.actorLabel, text: eventWords(event), when: moment(event.createdAt) }))} />
      </Card>
    </div>
    {teamRows.length > 0 && <section className="flex flex-col gap-3" aria-labelledby="team-performance">
      <h2 id="team-performance" className="m-0 text-title-3 text-ink">Team performance</h2>
      <DataTable label="Team performance" headings={['Agent', 'Facilities', 'Onboarded', 'Earned']}>
        {teamRows.map(row => <tr key={row.memberId}>
          <Cell>{row.fullName}</Cell><Cell>{row.facilities}</Cell><Cell>{row.onboarded}</Cell><Cell>{money(row.earnedKobo)}</Cell>
        </tr>)}
      </DataTable>
    </section>}
  </PartnerPage>
}
