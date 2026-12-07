import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { AdminActor } from '../api'

/**
 * The Partner Hub's money in the admin console (hid-system EARN-1, docs/PARTNER_HUB_CONTRACT.md section 10): defect 15
 * (an adjustment's reason of at least 5 characters, said before submit and refused here, with the server's 422
 * `REASON_TOO_SHORT` on the same field), a reversal's 10, and a sale recorded only with the figures checked first
 * (`expectedPreviewSha256`; `PREVIEW_STALE` checks again). Fictional data only.
 */
vi.mock('../env', () => ({ environment: () => ({ name: 'local', turnstileSiteKey: null, apiBaseUrl: 'https://gateway.example.test' }) }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ type: 'about:blank', title: 'Refused', status, detail: 'Refused.', code, ...extra }),
    { status, headers: { 'Content-Type': 'application/problem+json' } })
const actor = (permissions: string[]): AdminActor => ({ accountId: 'admin-1', subject: 'staff:1', displayName: 'Ada',
  email: 'ada@example.test', platformRoles: [], platformPermissions: permissions })

const FINANCE = ['platform.admin.access', 'platform.partner.read', 'platform.partner.ledger']
const BASE = '/api/v1/admin/partners'
const MEMBER_ID = '7b2e1d3f-2c3e-4d4f-9a51-6b7c8d9e0f01'
const LEAD_ID = '7b2e1d3f-2c3e-4d4f-9a51-6b7c8d9e0f02'
const SERVICE_ID = '7b2e1d3f-2c3e-4d4f-9a51-6b7c8d9e0f03'
const COMMISSION_ID = '7b2e1d3f-2c3e-4d4f-9a51-6b7c8d9e0f04'
const PAYMENT_ID = '7b2e1d3f-2c3e-4d4f-9a51-6b7c8d9e0f05'
const page = <T,>(items: T[]) => ({ items, page: 1, pageSize: 25, total: items.length })

const COMMISSION = { commissionId: COMMISSION_ID, transactionId: '7b2e1d3f-2c3e-4d4f-9a51-6b7c8d9e0f06', transactionDate: '2026-11-20',
  leadId: LEAD_ID, leadName: 'Clinic One', serviceId: SERVICE_ID, serviceName: 'Hospital records', earningKind: 'direct',
  rate: { commissionType: 'percentage', commissionValue: 1000 }, originalKobo: 1_000_000, adjustmentsKobo: 0, earnedKobo: 1_000_000,
  allocatedKobo: 400_000, outstandingKobo: 600_000, paymentStatus: 'partially_paid', createdAt: '2026-11-20T10:00:00.000Z',
  memberId: MEMBER_ID, memberName: 'Partner One' }
const LEAD = { id: LEAD_ID, name: 'Clinic One', categoryId: '7b2e1d3f-2c3e-4d4f-9a51-6b7c8d9e0f07', categoryName: 'Hospital',
  contactPerson: 'Contact One', contactEmail: null, contactPhone: '+2348000000010', state: 'Lagos', city: 'Ikeja', address: '',
  memberId: MEMBER_ID, memberName: 'Partner One', onboardingStatus: 'onboarded', registeredOn: '2026-11-10', notes: '',
  serviceIds: [SERVICE_ID], linkedToCustomer: false, rowVersion: 1, createdAt: '2026-11-10T09:00:00.000Z', updatedAt: '2026-11-10T09:00:00.000Z',
  organizationId: null, facilityId: null, organizationApplicationId: null, linkedAt: null, identityNameMatch: false,
  statusHistory: [], duplicateReviews: [], commissions: [], activity: [] }
const SERVICES = { items: [{ id: SERVICE_ID, name: 'Hospital records', description: '', productCode: null, commissionType: 'percentage',
  defaultCommissionValue: 1000, status: 'active', rowVersion: 1 }] }
const preview = (sha: string, kobo: number) => ({ rows: [{ memberId: MEMBER_ID, memberName: 'Partner One', earningKind: 'direct',
  commissionType: 'percentage', commissionValue: 1000, commissionAmountKobo: kobo }], totalKobo: kobo, previewSha256: sha })
const PAYMENT = { id: PAYMENT_ID, paymentDate: '2026-11-25', amountKobo: 400_000, paymentMethod: 'bank_transfer', reference: 'PAY-1',
  reversed: false, allocations: [{ commissionId: COMMISSION_ID, transactionDate: '2026-11-20', leadName: 'Clinic One',
    serviceName: 'Hospital records', earningKind: 'direct', amountKobo: 400_000 }], memberId: MEMBER_ID, memberName: 'Partner One',
  notes: '', source: 'manual', recordedByAccountId: null, createdAt: '2026-11-25T12:00:00.000Z', reversal: null }

interface Call { path: string; method: string; body: Record<string, unknown> | null; key: string | null }
type Answer = (call: Call) => Response | undefined

function serve(permissions: string[], answer: Answer = () => undefined) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const target = new URL(url)
    const call = { path: target.pathname, method: String(init.method ?? 'GET'),
      body: init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null, key: new Headers(init.headers).get('Idempotency-Key') }
    calls.push(call)
    if (target.pathname === '/api/v1/admin/session') return json({ actor: actor(permissions), expiresAt: '2026-12-03T20:00:00Z' })
    const special = answer(call)
    if (special) return special
    if (call.path === `${BASE}/commissions`) return json(page([COMMISSION]))
    if (call.path === `${BASE}/transactions` && call.method === 'GET') return json(page([]))
    if (call.path === `${BASE}/leads/${LEAD_ID}`) return json(LEAD)
    if (call.path === `${BASE}/services`) return json(SERVICES)
    if (call.path === `${BASE}/payments/${PAYMENT_ID}`) return json(PAYMENT)
    if (call.path === `${BASE}/members`) return json(page([]))
    return problem(404, 'NOT_FOUND')
  }))
  return calls
}

async function openAt(path: string) {
  const { App } = await import('../App')
  render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/admin/*" element={<App />} /></Routes></MemoryRouter>)
}

function expectPlainScreen() {
  const text = document.body.textContent ?? ''
  expect(text).not.toMatch(/permission|unverified|Reference:/i)
  expect(text).not.toMatch(/\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b/)
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  expect(text).not.toMatch(/[\u2013\u2014]/)
}

beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1'); vi.resetModules() })
afterEach(() => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules()
  document.cookie = 'hid_access_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

async function openAdjust() {
  await openAt('/admin/partners/commissions')
  const row = (await screen.findByText('Partner One', { selector: 'strong' })).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: /Adjust/ }))
  return screen.findByRole('dialog', { name: 'Adjust commission' })
}

describe('Adjusting a commission (defect 15)', () => {
  it('says the 5-character minimum before anything is sent, and refuses a shorter reason here', async () => {
    const calls = serve(FINANCE)
    const dialog = await openAdjust()
    const reason = within(dialog).getByLabelText('Reason')
    // The minimum is on screen, tied to the field, before any submit.
    expect(within(dialog).getByText('At least 5 characters. It is kept with the change.')).toBeTruthy()
    expect(reason.getAttribute('aria-describedby')).toContain('adjust-reason-hint')
    fireEvent.change(within(dialog).getByLabelText('Amount (₦)'), { target: { value: '500' } })
    fireEvent.change(reason, { target: { value: ' abc ' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save adjustment' })) })
    expect(await within(dialog).findByText('Write at least 5 characters.')).toBeTruthy()
    expect(reason.getAttribute('aria-invalid')).toBe('true')
    expect(calls.some(call => call.path.endsWith('/adjustments'))).toBe(false)
    expectPlainScreen()
  })

  it('shows the server’s REASON_TOO_SHORT on the reason itself', async () => {
    const calls = serve(FINANCE, call => call.path.endsWith('/adjustments')
      ? problem(422, 'REASON_TOO_SHORT', { errors: [{ field: 'reason', messages: ['reason must be at least 5 characters'] }] }) : undefined)
    const dialog = await openAdjust()
    fireEvent.change(within(dialog).getByLabelText('Amount (₦)'), { target: { value: '500' } })
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Fixed' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save adjustment' })) })
    expect(await within(dialog).findByText('Write at least 5 characters.')).toBeTruthy()
    expect(within(dialog).getByLabelText('Reason').getAttribute('aria-invalid')).toBe('true')
    expect(calls.filter(call => call.path.endsWith('/adjustments'))).toHaveLength(1)
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expectPlainScreen()
  })

  it('takes an amount away with an Idempotency-Key and says what it now earns', async () => {
    const calls = serve(FINANCE, call => call.path.endsWith('/adjustments')
      ? json({ id: 'adj-1', commissionId: COMMISSION_ID, earnedKobo: 950_000, outstandingKobo: 550_000, replayed: false }, 201) : undefined)
    const dialog = await openAdjust()
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Take away from it' }))
    fireEvent.change(within(dialog).getByLabelText('Amount (₦)'), { target: { value: '500' } })
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Sale entered twice' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save adjustment' })) })
    expect(await screen.findByText(/now earns ₦9,500\.00, with ₦5,500\.00 still to pay/)).toBeTruthy()
    const sent = calls.find(call => call.path === `${BASE}/commissions/${COMMISSION_ID}/adjustments`)!
    expect(sent.body).toEqual({ amountKobo: -50_000, reason: 'Sale entered twice' })
    expect(sent.key).toBeTruthy()
  })

  it('says plainly when the commission can’t fall below what was paid', async () => {
    serve(FINANCE, call => call.path.endsWith('/adjustments') ? problem(422, 'ADJUSTMENT_BELOW_ALLOCATED') : undefined)
    const dialog = await openAdjust()
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Take away from it' }))
    fireEvent.change(within(dialog).getByLabelText('Amount (₦)'), { target: { value: '9000' } })
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Refund agreed' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save adjustment' })) })
    expect(await within(dialog).findByText(/can’t be lowered below what was paid/)).toBeTruthy()
    expectPlainScreen()
  })

  it('offers no adjustment to an administrator without the ledger code', async () => {
    serve(['platform.admin.access', 'platform.partner.read', 'platform.partner.manage'])
    await openAt('/admin/partners/commissions')
    expect(await screen.findByText('Partner One', { selector: 'strong' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Adjust/ })).toBeNull()
  })
})

describe('Reversing a payment', () => {
  it('says the 10-character minimum first and refuses a shorter reason here', async () => {
    const calls = serve(FINANCE)
    await openAt(`/admin/partners/payments/${PAYMENT_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse payment' }))
    const dialog = await screen.findByRole('dialog', { name: 'Reverse this payment?' })
    expect(within(dialog).getByText('At least 10 characters. It is kept with the change.')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Too short' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse payment' })) })
    expect(await within(dialog).findByText('Write at least 10 characters.')).toBeTruthy()
    expect(calls.some(call => call.path.endsWith('/reversal'))).toBe(false)
    expectPlainScreen()
  })
})

describe('Recording a sale (defect 16)', () => {
  async function fillSale() {
    await openAt(`/admin/partners/sales?facility=${LEAD_ID}`)
    const dialog = await screen.findByRole('dialog', { name: 'Record sale' })
    await within(dialog).findByText('Clinic One')
    fireEvent.change(await within(dialog).findByLabelText('Service'), { target: { value: SERVICE_ID } })
    fireEvent.change(within(dialog).getByLabelText('Amount of the sale (₦)'), { target: { value: '100,000' } })
    fireEvent.change(within(dialog).getByLabelText('What was sold'), { target: { value: 'Yearly records licence' } })
    return dialog
  }

  it('checks the commissions first, then records with the check’s figures', async () => {
    const calls = serve(FINANCE, call => {
      if (call.path === `${BASE}/commission-previews`) return json(preview('a'.repeat(64), 1_000_000))
      if (call.path === `${BASE}/transactions` && call.method === 'POST') {
        return json({ id: 'txn-1', commissions: [{ id: 'c-1', memberId: MEMBER_ID, earningKind: 'direct', commissionAmountKobo: 1_000_000 }], replayed: false }, 201)
      }
      return undefined
    })
    const dialog = await fillSale()
    expect(within(dialog).queryByRole('button', { name: 'Record sale' })).toBeNull()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Check commissions' })) })
    expect(await within(dialog).findByText('Total commissions: ₦10,000.00')).toBeTruthy()
    const check = calls.find(call => call.path === `${BASE}/commission-previews`)!
    expect(check.body).toEqual({ leadId: LEAD_ID, serviceId: SERVICE_ID, amountKobo: 10_000_000, transactionDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })
    expect(check.key).toBeNull()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Record sale' })) })
    expect(await screen.findByText('The sale to Clinic One is recorded, with ₦10,000.00 in commissions.')).toBeTruthy()
    const record = calls.find(call => call.path === `${BASE}/transactions` && call.method === 'POST')!
    expect(record.body).toMatchObject({ leadId: LEAD_ID, serviceId: SERVICE_ID, amountKobo: 10_000_000, description: 'Yearly records licence',
      expectedPreviewSha256: 'a'.repeat(64) })
    expect(record.key).toBeTruthy()
    expectPlainScreen()
  })

  it('checks again when the rates changed meanwhile, and records only with the new figures', async () => {
    let previews = 0
    let records = 0
    const calls = serve(FINANCE, call => {
      if (call.path === `${BASE}/commission-previews`) { previews += 1; return json(previews === 1 ? preview('a'.repeat(64), 1_000_000) : preview('b'.repeat(64), 1_200_000)) }
      if (call.path === `${BASE}/transactions` && call.method === 'POST') {
        records += 1
        return records === 1 ? problem(409, 'PREVIEW_STALE')
          : json({ id: 'txn-1', commissions: [{ id: 'c-1', memberId: MEMBER_ID, earningKind: 'direct', commissionAmountKobo: 1_200_000 }], replayed: false }, 201)
      }
      return undefined
    })
    const dialog = await fillSale()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Check commissions' })) })
    await within(dialog).findByText('Total commissions: ₦10,000.00')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Record sale' })) })
    expect(await within(dialog).findByText(/The rates changed since the preview/)).toBeTruthy()
    expect(await within(dialog).findByText('Total commissions: ₦12,000.00')).toBeTruthy()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Record sale' })) })
    await waitFor(() => expect(records).toBe(2))
    const [first, second] = calls.filter(call => call.path === `${BASE}/transactions` && call.method === 'POST')
    expect(first!.body?.expectedPreviewSha256).toBe('a'.repeat(64))
    expect(second!.body?.expectedPreviewSha256).toBe('b'.repeat(64))
    expect(second!.key).not.toBe(first!.key)
  })

  it('clears the check when the sale changes', async () => {
    serve(FINANCE, call => call.path === `${BASE}/commission-previews` ? json(preview('a'.repeat(64), 1_000_000)) : undefined)
    const dialog = await fillSale()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Check commissions' })) })
    await within(dialog).findByText('Total commissions: ₦10,000.00')
    fireEvent.change(within(dialog).getByLabelText('Amount of the sale (₦)'), { target: { value: '120,000' } })
    expect(within(dialog).queryByText('Total commissions: ₦10,000.00')).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Check commissions' })).toBeTruthy()
  })

  it('shows the quiet not-open state on the sales list’s 503', async () => {
    serve(FINANCE, call => call.path === `${BASE}/transactions` ? problem(503, 'UPSTREAM_UNAVAILABLE') : undefined)
    await openAt('/admin/partners/sales')
    expect(await screen.findByText('Partner Hub not open yet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Record sale' })).toBeNull()
    expectPlainScreen()
  })
})

describe('Notes on a sale or a payment take up to 2,000 characters (contract 5.4)', () => {
  it('lets a sale’s notes run to 2,000 characters', async () => {
    serve(FINANCE)
    await openAt(`/admin/partners/sales?facility=${LEAD_ID}`)
    const dialog = await screen.findByRole('dialog', { name: 'Record sale' })
    expect((await within(dialog).findByLabelText(/Notes/) as HTMLInputElement).maxLength).toBe(2000)
  })

  it('lets a payment’s notes run to 2,000 characters', async () => {
    serve(FINANCE, call => call.path === `${BASE}/payments` && call.method === 'GET' ? json(page([])) : undefined)
    await openAt('/admin/partners/payments')
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }))
    const dialog = await screen.findByRole('dialog', { name: 'Record payment' })
    expect((within(dialog).getByLabelText(/Notes/) as HTMLTextAreaElement).maxLength).toBe(2000)
  })
})
