import { useCallback, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Building2, Search } from 'lucide-react'
import { useDocumentTitle } from '../../authSteps'
import { Badge, Button, buttonClass, Card, EmptyState, Input, Select } from '../../kasuwa/ui'
import { SuccessModal } from '../../kasuwa/parts'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { LeadFormDialog } from '../LeadForm'
import { usePartner } from '../session'
import type { OnboardingStatus } from '../types'
import { Cell, DataTable, day, Pager, PartnerPage, ReadState, usePartnerRead, useWriteKey } from '../ui'
import { ONBOARDING_STATUSES, ONBOARDING_WORDS } from '../words'

const PAGE_SIZE = 25

/**
 * The facilities a partner registered, and for a master those of the team (contract section 9, functions 17 and 19;
 * "facilities" on screen, leads in the API): search, progress, and Register a facility, confirmed in a dialog once
 * it is saved. `?add=1` (the overview's quick action) opens the form at once.
 */
export function FacilitiesPage() {
  useDocumentTitle(`Facilities · ${PARTNER_PRODUCT_NAME}`)
  const { me, can, isMaster } = usePartner()
  const [params, setParams] = useSearchParams()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<OnboardingStatus | ''>('')
  const adding = params.get('add') === '1' && can('partner.lead.write')
  const [done, setDone] = useState<{ id: string; name: string } | null>(null)
  const writeKey = useWriteKey()
  const load = useCallback(() => partnerApi.leads({ page, pageSize: PAGE_SIZE, q, onboardingStatus: status }), [page, q, status])
  const leads = usePartnerRead(load, 'your facilities')
  const setAdding = (open: boolean) => setParams(open ? { add: '1' } : {}, { replace: true })
  const find = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); setPage(1); setQ(search.trim()) }
  const filtered = Boolean(q || status)

  return <PartnerPage title="Facilities" description={isMaster ? 'Facilities you and your team registered, and how far each has got.' : 'Facilities you registered, and how far each has got.'}
    actions={can('partner.lead.write') ? <Button variant="primary" icon={Building2} onClick={() => { writeKey.done(); setAdding(true) }}>Register a facility</Button> : undefined}>
    <form className="flex flex-wrap items-end gap-2" onSubmit={find} role="search">
      <label className="sr-only" htmlFor="facility-search">Search facilities</label>
      <Input id="facility-search" icon={Search} className="min-w-[12rem] flex-1" placeholder="Name, contact or place" value={search}
        onChange={event => setSearch(event.target.value)} />
      <label className="sr-only" htmlFor="facility-status">Progress</label>
      <Select id="facility-status" value={status} onChange={event => { setPage(1); setStatus(event.target.value as OnboardingStatus | '') }}>
        <option value="">Any progress</option>
        {ONBOARDING_STATUSES.map(value => <option key={value} value={value}>{ONBOARDING_WORDS[value]}</option>)}
      </Select>
      <Button type="submit">Search</Button>
    </form>
    <ReadState read={leads} what="your facilities">{data => data.items.length === 0
      ? <Card><EmptyState title={filtered ? 'No facilities match' : 'No facilities yet'}
        description={filtered ? 'Try another search.' : 'Facilities you register show here.'} /></Card>
      : <>
        <DataTable label="Facilities" headings={isMaster ? ['Facility', 'Kind', 'Where', 'Registered by', 'Registered', 'Progress'] : ['Facility', 'Kind', 'Where', 'Registered', 'Progress']}>
          {data.items.map(lead => <tr key={lead.id}>
            <Cell><Link to={`/facilities/${encodeURIComponent(lead.id)}`} className="font-medium text-ink">{lead.name}</Link>
              <div className="text-ink-3">{lead.contactPerson}</div></Cell>
            <Cell>{lead.categoryName}</Cell>
            <Cell>{[lead.city, lead.state].filter(Boolean).join(', ')}</Cell>
            {isMaster && <Cell>{lead.memberId === me.member.id ? 'You' : lead.memberName}</Cell>}
            <Cell>{day(lead.registeredOn)}</Cell>
            <Cell><Badge size="sm" tone={lead.onboardingStatus === 'onboarded' ? 'success' : lead.onboardingStatus === 'not_interested' ? 'neutral' : 'info'}>
              {ONBOARDING_WORDS[lead.onboardingStatus]}</Badge></Cell>
          </tr>)}
        </DataTable>
        <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </>}</ReadState>
    {adding && <LeadFormDialog title="Register a facility" submitLabel="Register facility" agentsOf={isMaster && can('partner.team.read')}
      selfId={me.member.id} onClose={() => setAdding(false)}
      onSubmit={async lead => {
        const answer = await partnerApi.createLead(lead, writeKey.key())
        writeKey.done()
        setAdding(false)
        setDone({ id: answer.id, name: lead.name })
        leads.reload()
      }} />}
    <SuccessModal open={done !== null} title="Facility registered" onClose={() => setDone(null)}
      action={done ? <Link className={buttonClass({})} to={`/facilities/${encodeURIComponent(done.id)}`}>Open the facility</Link> : undefined}>
      <p>{done?.name} is registered. You can follow its progress here.</p>
    </SuccessModal>
  </PartnerPage>
}
