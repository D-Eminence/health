import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { reportCsv } from '../../partner/csv'
import { AGENT_ID, expectPlainWords, json, MASTER_ID, meBody, ME, openHub, PARTNER, problem, sentTo, serve } from './partnerHarness'

/**
 * The hub's other pages (contract section 9): facilities, earnings, payments, reports and the partner's own profile,
 * with money in naira, days as dates, words for every stored value, and a dialog after each saved change. Fictional
 * facilities and partners only.
 */
vi.mock('../../env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../Turnstile', () => ({ Turnstile: () => null }))
const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }))
vi.mock('../../download', () => ({ saveFile: (blob: Blob, name: string) => { saved.files.push({ blob, name }) } }))
afterEach(() => { saved.files = []; vi.unstubAllGlobals(); vi.resetModules() })

const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/
const LEAD_ID = '5a7e0000-0000-4000-8000-0000000000c1'
const CATEGORY_ID = '5a7e0000-0000-4000-8000-0000000000d1'
const SERVICE_ID = '5a7e0000-0000-4000-8000-0000000000e1'
const page = (items: unknown[]) => json({ items, page: 1, pageSize: 25, total: items.length })
const LEAD = { id: LEAD_ID, name: 'Example Clinic', categoryId: CATEGORY_ID, categoryName: 'Clinic', contactPerson: 'Contact One',
  contactEmail: null, contactPhone: '+2348000000010', state: 'Lagos', city: 'Ikeja', address: '', memberId: AGENT_ID, memberName: 'Agent Two',
  onboardingStatus: 'in_progress', registeredOn: '2026-11-20', notes: '', serviceIds: [SERVICE_ID], linkedToCustomer: false, rowVersion: 4,
  createdAt: '2026-11-20T09:00:00Z', updatedAt: '2026-11-21T09:00:00Z' }
const EARNING = { commissionId: 'c-1', transactionId: 't-1', transactionDate: '2026-11-25', leadId: LEAD_ID, leadName: 'Example Clinic',
  serviceId: SERVICE_ID, serviceName: 'Health ID EHR', earningKind: 'override', rate: { commissionType: 'percentage', commissionValue: 1250 },
  originalKobo: 600000, adjustmentsKobo: -100000, earnedKobo: 500000, allocatedKobo: 200000, outstandingKobo: 300000,
  paymentStatus: 'partially_paid', createdAt: '2026-11-25T10:00:00Z' }

describe('facilities', () => {
  it('lists facilities with progress in words and registers one, confirmed in a dialog', async () => {
    const calls = serve({ [`GET ${PARTNER}/leads`]: [page([LEAD])],
      [`GET ${PARTNER}/categories`]: [json({ items: [{ id: CATEGORY_ID, name: 'Clinic' }] })],
      [`GET ${PARTNER}/services`]: [json({ items: [{ id: SERVICE_ID, name: 'Health ID EHR', description: 'Records for clinics', productCode: 'ehr' }] })],
      [`GET ${PARTNER}/members`]: [page([])],
      [`POST ${PARTNER}/leads`]: [json({ id: LEAD_ID, replayed: false }, 201)] })
    await openHub('/facilities')
    const row = (await screen.findByRole('link', { name: 'Example Clinic' })).closest('tr')!
    expect(within(row).getByText('In progress')).toBeTruthy()
    expect(within(row).getByText('Agent Two')).toBeTruthy()
    expect(within(row).getByText('20 Nov 2026')).toBeTruthy()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Register a facility' })) })
    const form = await screen.findByRole('dialog', { name: 'Register a facility' })
    const field = (label: string, value: string) => fireEvent.change(within(form).getByLabelText(label), { target: { value } })
    field('Facility name', 'Second Clinic'); field('Kind of facility', CATEGORY_ID); field('Contact person', 'Contact Two')
    field('Contact phone', '+2348000000011'); field('State', 'Lagos'); field('City or town', 'Yaba')
    fireEvent.click(within(form).getByLabelText(/Health ID EHR/))
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Register facility' })) })
    const [created] = sentTo(calls, 'POST', `${PARTNER}/leads`)
    expect(created!.headers.get('Idempotency-Key')).toMatch(KEY)
    expect(created!.body).toMatchObject({ name: 'Second Clinic', categoryId: CATEGORY_ID, serviceIds: [SERVICE_ID], onboardingStatus: 'new' })
    const dialog = await screen.findByRole('dialog', { name: 'Facility registered' })
    expect(within(dialog).getByText('Second Clinic is registered. You can follow its progress here.')).toBeTruthy()
    expectPlainWords()
  })

  it('says a facility may already be registered, on 409 POTENTIAL_DUPLICATE', async () => {
    serve({ [`GET ${PARTNER}/leads`]: [page([])], [`GET ${PARTNER}/categories`]: [json({ items: [{ id: CATEGORY_ID, name: 'Clinic' }] })],
      [`GET ${PARTNER}/services`]: [json({ items: [] })], [`GET ${PARTNER}/members`]: [page([])],
      [`POST ${PARTNER}/leads`]: [problem(409, 'POTENTIAL_DUPLICATE', 'Potential duplicate')] })
    await openHub('/facilities?add=1')
    const form = await screen.findByRole('dialog', { name: 'Register a facility' })
    await within(form).findByLabelText('Facility name')
    const field = (label: string, value: string) => fireEvent.change(within(form).getByLabelText(label), { target: { value } })
    field('Facility name', 'Example Clinic'); field('Kind of facility', CATEGORY_ID); field('Contact person', 'Contact One')
    field('Contact phone', '+2348000000010'); field('State', 'Lagos'); field('City or town', 'Ikeja')
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Register facility' })) })
    expect(await within(form).findByText('This facility may already be registered. Check your facilities before adding it again.')).toBeTruthy()
    expectPlainWords()
  })
})

describe('money', () => {
  it('shows earnings in naira, the rate as a percentage, and payment status in words', async () => {
    serve({ [`GET ${PARTNER}/earnings`]: [page([EARNING])] })
    await openHub('/earnings')
    const row = (await screen.findByText('Example Clinic')).closest('tr')!
    for (const text of ['Your team’s facility', '12.5%', '₦5,000.00', '₦2,000.00', '₦3,000.00', 'Partly paid', 'Adjusted by -₦1,000.00', '25 Nov 2026']) {
      expect(within(row).getByText(text)).toBeTruthy()
    }
    expectPlainWords()
  })

  it('opens what a payment paid in a dialog', async () => {
    serve({ [`GET ${PARTNER}/payments`]: [page([{ id: 'p-1', paymentDate: '2026-12-01', amountKobo: 200000, paymentMethod: 'bank_transfer',
      reference: 'REF-001', reversed: false, allocations: [{ commissionId: 'c-1', transactionDate: '2026-11-25', leadName: 'Example Clinic',
        serviceName: 'Health ID EHR', earningKind: 'direct', amountKobo: 200000 }] }])] })
    await openHub('/payments')
    expect(await screen.findByText('Bank transfer')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'See details' })) })
    const dialog = await screen.findByRole('dialog', { name: 'Payment of ₦2,000.00' })
    expect(within(dialog).getByText('Example Clinic')).toBeTruthy()
    expect(within(dialog).getByText('Your facility')).toBeTruthy()
  })
})

/**
 * After a field agent moves to another master, the old master's network keeps its totals but not the facility's name
 * (E4 decision, #258 comment 7480712086, 7 Dec). The contract does not name the field yet: a null, missing or blank
 * `leadName` is read as such a facility. It shows as moved, never as a blank or an id, and its amounts stay.
 */
describe('a facility that moved to another network', () => {
  const MOVED_LEAD_ID = '5a7e0000-0000-4000-8000-0000000000c2'
  const facilityCells = (label: string, column = 1) => within(screen.getByRole('table', { name: label })).getAllByRole('row').slice(1)
    .map(row => row.querySelectorAll('td')[column]!.textContent)

  it('shows its commissions as moved, without a name, and keeps what they earned', async () => {
    const { leadName: _dropped, ...withoutName } = EARNING
    serve({ [`GET ${PARTNER}/earnings`]: [page([EARNING,
      { ...EARNING, commissionId: 'c-2', leadId: MOVED_LEAD_ID, leadName: null, earnedKobo: 750000, allocatedKobo: 0, outstandingKobo: 750000,
        adjustmentsKobo: 0, paymentStatus: 'unpaid' },
      { ...withoutName, commissionId: 'c-3', leadId: MOVED_LEAD_ID, earnedKobo: 120000, allocatedKobo: 120000, outstandingKobo: 0, adjustmentsKobo: 0,
        paymentStatus: 'paid' },
      { ...EARNING, commissionId: 'c-4', leadId: MOVED_LEAD_ID, leadName: '  ', adjustmentsKobo: 0 }])] })
    await openHub('/earnings')
    await screen.findByText('Example Clinic')
    expect(facilityCells('Your earnings')).toEqual(['Example Clinic', 'Moved to another network', 'Moved to another network',
      'Moved to another network'])
    // Date, facility, service, from, rate, earned, paid, still to be paid, status: the totals stay.
    const cells = (index: number) => [...screen.getAllByText('Moved to another network')[index]!.closest('tr')!.querySelectorAll('td')]
      .map(cell => cell.textContent)
    expect(cells(0)).toEqual(['25 Nov 2026', 'Moved to another network', 'Health ID EHR', 'Your team’s facility', '12.5%', '₦7,500.00',
      '₦0.00', '₦7,500.00', 'Not paid'])
    expect(cells(1).slice(5)).toEqual(['₦1,200.00', '₦1,200.00', '₦0.00', 'Paid'])
    expectPlainWords()
  })

  it('lists its sales as moved, with their amounts', async () => {
    serve({ [`GET ${PARTNER}/transactions`]: [page([
      { id: 't-1', transactionDate: '2026-11-25', leadId: LEAD_ID, leadName: 'Example Clinic', serviceId: SERVICE_ID, serviceName: 'Health ID EHR',
        memberId: MASTER_ID, description: 'Annual plan', amountKobo: 4800000, reference: null },
      { id: 't-2', transactionDate: '2026-11-26', leadId: MOVED_LEAD_ID, leadName: null, serviceId: SERVICE_ID, serviceName: 'Health ID EHR',
        memberId: AGENT_ID, description: 'Annual plan', amountKobo: 3600000, reference: null }])] })
    await openHub('/transactions')
    await screen.findByText('Example Clinic')
    expect(facilityCells('Facility transactions')).toEqual(['Example Clinic', 'Moved to another network'])
    expect(within(screen.getByText('Moved to another network').closest('tr')!).getByText('₦36,000.00')).toBeTruthy()
    expectPlainWords()
  })

  it('shows what a payment paid on it as moved', async () => {
    serve({ [`GET ${PARTNER}/payments`]: [page([{ id: 'p-1', paymentDate: '2026-12-01', amountKobo: 300000, paymentMethod: 'bank_transfer',
      reference: null, reversed: false, allocations: [
        { commissionId: 'c-1', transactionDate: '2026-11-25', leadName: 'Example Clinic', serviceName: 'Health ID EHR', earningKind: 'direct', amountKobo: 200000 },
        { commissionId: 'c-2', transactionDate: '2026-11-26', leadName: null, serviceName: 'Health ID EHR', earningKind: 'override', amountKobo: 100000 }] }])] })
    await openHub('/payments')
    expect(await screen.findByText('Bank transfer')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'See details' })) })
    await screen.findByRole('dialog', { name: 'Payment of ₦3,000.00' })
    expect(facilityCells('What this payment paid')).toEqual(['Example Clinic', 'Moved to another network'])
    expect(within(screen.getByText('Moved to another network').closest('tr')!).getByText('₦1,000.00')).toBeTruthy()
    expectPlainWords()
  })

  it('names it as moved on a report row and in the CSV', async () => {
    const { readableRow } = await import('../../partner/pages/Reports')
    expect(readableRow({ leadId: MOVED_LEAD_ID, leadName: null, earnedKobo: 750000 }))
      .toEqual({ leadId: MOVED_LEAD_ID, leadName: 'Moved to another network', earnedKobo: 750000 })
    expect(readableRow({ leadName: 'Example Clinic' })).toEqual({ leadName: 'Example Clinic' })
    expect(reportCsv([readableRow({ leadId: MOVED_LEAD_ID, leadName: null, earnedKobo: 750000 })]))
      .toBe('\uFEFFLead name,Earned (₦)\r\nMoved to another network,7500.00\r\n')
  })
})

describe('reports', () => {
  it('shows a report without ids, in words, and saves it as CSV', async () => {
    const calls = serve({ [`GET ${PARTNER}/reports/facility-registrations`]: [json({ kind: 'facility-registrations', rows: [
      { leadId: LEAD_ID, name: '=Example Clinic', categoryName: 'Clinic', memberName: 'Agent Two', onboardingStatus: 'in_progress',
        registeredOn: '2026-11-20', linkedToCustomer: false }] })] })
    await openHub('/reports')
    const row = (await screen.findByText('=Example Clinic')).closest('tr')!
    expect(within(row).getByText('In progress')).toBeTruthy()
    expect(within(row).getByText('20 Nov 2026')).toBeTruthy()
    expect(within(row).getByText('No')).toBeTruthy()
    expect(sentTo(calls, 'GET', `${PARTNER}/reports/facility-registrations`)).toHaveLength(1)
    expectPlainWords()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Download CSV' })) })
    expect(saved.files[0]!.name).toBe('facility-registrations.csv')
    const bytes = new Uint8Array(await saved.files[0]!.blob.arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xEF, 0xBB, 0xBF])
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
    expect(text).toBe('\uFEFFName,Category name,Member name,Onboarding status,Registered on,Linked to customer\r\n\'=Example Clinic,Clinic,Agent Two,In progress,2026-11-20,No\r\n')
  })

  it('guards every cell a spreadsheet would run, and quotes as RFC 4180', () => {
    const csv = reportCsv([{ memberName: '+Agent', reference: '-1', note: '@x', other: '\tTab', quoted: 'a "b", c', earnedKobo: -50000 }])
    expect(csv.split('\r\n')[1]).toBe('\'+Agent,\'-1,\'@x,\'\tTab,"a ""b"", c",\'-500.00')
  })
})

describe('profile', () => {
  it('shows the master’s name to a field agent and saves the agent’s own details, confirmed in a dialog', async () => {
    const self = { id: AGENT_ID, fullName: 'Agent Two', email: 'agent2@example.test', phone: '+2348000000002', memberType: 'field',
      parentMemberId: MASTER_ID, status: 'active', state: 'Lagos', city: 'Yaba', joinedOn: '2026-11-10', facilities: 2, onboarded: 0,
      earnedKobo: 500000, invitationStatus: 'accepted', agreementAccepted: true, rowVersion: 7, address: '2 Example Road',
      finance: { earnedKobo: 500000, paidKobo: 200000, outstandingKobo: 300000 } }
    const calls = serve({ 'GET /api/v1/auth/session': [json({ actor: { products: ['partner'] } })], [ME]: [json(meBody('field'))],
      [`GET ${PARTNER}/members/${AGENT_ID}`]: [json(self)], [`PATCH ${PARTNER}/members/${AGENT_ID}`]: [json({ ...self, phone: '+2348000000099' })] })
    await openHub('/profile')
    expect(await screen.findByText('Your master partner')).toBeTruthy()
    expect(screen.getByText('₦3,000.00')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit details' })) })
    const form = await screen.findByRole('dialog', { name: 'Edit your details' })
    fireEvent.change(within(form).getByLabelText('Phone number'), { target: { value: '+2348000000099' } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })) })
    expect(sentTo(calls, 'PATCH', `${PARTNER}/members/${AGENT_ID}`)[0]!.headers.get('If-Match')).toBe('"7"')
    expect(await screen.findByRole('dialog', { name: 'Changes saved' })).toBeTruthy()
    expectPlainWords()
  })
})
