import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import type { AdminActor, CommercialPrice, CommercialProduct, PriceProposal, PricingCatalog } from '../api'
import { PricingPage } from '../Pages'
import { StepUpProvider } from '../StepUp'
import { ToastProvider } from '../../kasuwa/toast'

/**
 * The pricing catalogue drives the prices the public website shows. hid-system
 * POST /admin/pricing/products/:slug and .../prices/:context each need If-Match,
 * an Idempotency-Key, a reason and step-up (platform.pricing.product and
 * platform.pricing.price); a quote price has no amount (PricePricingCommandDto).
 */
const mocks = vi.hoisted(() => ({ api: { pricing: vi.fn(), priceProposals: vi.fn(), command: vi.fn(), stepUp: vi.fn() }, keys: 0 }))
vi.mock('../api', () => ({ adminApi: mocks.api, newIdempotencyKey: () => `key-${++mocks.keys}` }))

const product = (overrides: Partial<CommercialProduct> = {}): CommercialProduct => ({ slug: 'ehr', name: 'Health ID EHR',
  status: 'active', version: 2, ...overrides })
const price = (overrides: Partial<CommercialPrice> = {}): CommercialPrice => ({ product_slug: 'ehr', context: 'core',
  visibility: 'contact_sales', amount_minor: null, currency: 'NGN', billing_period: null, unit: null, active: true,
  version: 5, ...overrides })
const catalog = (prices: CommercialPrice[] = [price()], products: CommercialProduct[] = [product()]): PricingCatalog =>
  ({ products, prices })
const actor = (permissions: readonly string[]): AdminActor => ({ accountId: 'admin-1', subject: 'staff:1', displayName: 'Ada',
  email: 'ada@example.test', platformRoles: [], platformPermissions: ['platform.pricing.read', ...permissions] })
const MANAGE = ['platform.pricing.manage']
/** The two forms a price is typed in. */
const FORMS = [['Edit price', 'Save price', MANAGE], ['Propose a change', 'Send for approval', ['platform.pricing.propose']]] as const

function open(permissions: readonly string[]) {
  render(<ToastProvider><StepUpProvider><PricingPage actor={actor(permissions)} /></StepUpProvider></ToastProvider>)
}

/** The form inside the disclosure whose summary reads `title`. */
const form = (title: string) => within(screen.getByText(title).closest('details')!)

/** What isn't an amount stays in the box as it was typed, the page says how to write it, and nothing is sent. */
function refusesAmounts(editor: ReturnType<typeof form>, button: string) {
  const amount = editor.getByLabelText('Amount in naira') as HTMLInputElement
  expect(amount.inputMode).toBe('decimal')
  const marks = 'Write thousands like 1,250 and kobo after a point, like 1,250.50.', words = 'Type an amount in naira, like 12,500 or 12500.00.'
  for (const [typed, said] of [['2,5', marks], ['12,50', marks], ['12.505', marks], ['1.250,00', marks], ['1e6', words], ['-1', words], ['+5', words], ['½', words]] as const) {
    fireEvent.change(amount, { target: { value: typed } })
    fireEvent.click(editor.getByRole('button', { name: button }))
    expect(amount.value, typed).toBe(typed)
    expect(editor.getByRole('alert').textContent, typed).toBe(said)
  }
  expect(mocks.api.command).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.resetAllMocks(); mocks.keys = 0
  mocks.api.priceProposals.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'NOT_FOUND' }))
})

describe('pricing catalogue', () => {
  it('shows a quote price as available on request, never with a made-up amount', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog([price(), price({ context: 'standalone', visibility: 'fixed',
      amount_minor: 1250000, billing_period: 'monthly', unit: 'facility' })]))
    open([])
    expect(await screen.findByText('Amount available on request')).toBeTruthy()
    expect(screen.getByText('₦12,500.00 · Monthly · facility')).toBeTruthy()
    expect(screen.queryByText('Edit price')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Change status' })).toBeNull()
  })

  it.each(FORMS)('opens with the price in naira, and says under the box how it reads what is typed, beside the price of now: %s', async (title, _button, permissions) => {
    mocks.api.pricing.mockResolvedValueOnce(catalog([price({ visibility: 'fixed', amount_minor: 1250000 })]))
    mocks.api.priceProposals.mockReset().mockResolvedValue({ items: [] })
    open(permissions)
    await screen.findByText(title)
    const amount = form(title).getByLabelText('Amount in naira') as HTMLInputElement
    const said = () => document.getElementById(amount.getAttribute('aria-describedby')!)?.textContent
    expect([amount.value, said()]).toEqual(['12,500.00', 'That is ₦12,500.00.'])
    // The price of now in kobo, as the box took it before: a hundred times as much.
    fireEvent.change(amount, { target: { value: '1250000' } })
    expect(said()).toBe('That is ₦1,250,000.00. The price is ₦12,500.00 now.')
    for (const typed of ['12500', '12 500', '₦12,500', 'N12,500.00']) { fireEvent.change(amount, { target: { value: typed } }); expect(said(), typed).toBe('That is ₦12,500.00.') }
    for (const typed of ['', '12,50']) { fireEvent.change(amount, { target: { value: typed } }); expect(said(), typed).toBe('In naira, like 12,500.00. The price is ₦12,500.00 now.') }
  })

  it('opens with an empty box where there is no price, or none that came as a number', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog([null, undefined, 12.5].map((amount, index) =>
      price({ context: `c-${index}`, visibility: 'fixed', amount_minor: amount as unknown as number }))))
    open(MANAGE)
    const boxes = await screen.findAllByLabelText<HTMLInputElement>('Amount in naira')
    expect(boxes.map(box => [box.value, document.getElementById(box.getAttribute('aria-describedby')!)?.textContent]))
      .toEqual(Array.from({ length: 3 }, () => ['', 'In naira, like 12,500.00.']))
  })

  it('takes its refusal of an amount away once the amount is typed again', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog([price({ visibility: 'fixed', amount_minor: 1250000 })]))
    open(MANAGE)
    await screen.findByText('Edit price')
    const editor = form('Edit price')
    fireEvent.change(editor.getByLabelText('Reason for this change'), { target: { value: 'Launch price approved' } })
    fireEvent.change(editor.getByLabelText('Amount in naira'), { target: { value: '12,50' } })
    fireEvent.click(editor.getByRole('button', { name: 'Save price' }))
    expect(editor.getByRole('alert').textContent).toMatch(/^Write thousands like 1,250/)
    fireEvent.change(editor.getByLabelText('Amount in naira'), { target: { value: '12,500' } })
    expect(editor.queryByRole('alert')).toBeNull()
    expect(editor.getByText('That is ₦12,500.00.')).toBeTruthy()
  })

  it('never shows a price of nothing for an amount that did not come as a number', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog([undefined, '1250000', 12.5].map((amount, index) =>
      price({ context: `c-${index}`, visibility: 'fixed', amount_minor: amount as unknown as number }))))
    open([])
    expect(await screen.findAllByText('No amount')).toHaveLength(3)
    expect(screen.queryByText(/₦/)).toBeNull()
  })

  it('names another currency’s amounts as its minor units, as before', async () => {
    mocks.api.pricing.mockResolvedValue(catalog([price({ visibility: 'fixed', amount_minor: 1250000, currency: 'USD' })]))
    open(MANAGE)
    expect(await screen.findByText('1,250,000 minor USD units')).toBeTruthy()
    const editor = form('Edit price'), amount = editor.getByLabelText<HTMLInputElement>('Amount in minor USD units')
    expect([amount.value, amount.inputMode, amount.getAttribute('aria-describedby')]).toEqual(['1250000', 'numeric', null])
    fireEvent.change(editor.getByLabelText('Reason for this change'), { target: { value: 'Launch price approved' } })
    fireEvent.change(amount, { target: { value: '12,500.00' } })
    fireEvent.click(editor.getByRole('button', { name: 'Save price' }))
    expect(editor.getByRole('alert').textContent).toBe('Enter the amount as a whole number of minor USD units, with no comma, point or space, like 1250000.')
    fireEvent.change(amount, { target: { value: '1300000' } })
    mocks.api.command.mockResolvedValueOnce({ version: 6 })
    fireEvent.click(editor.getByRole('button', { name: 'Save price' }))
    await waitFor(() => expect(mocks.api.command.mock.calls[0]?.[1]).toMatchObject({ amountMinor: 1300000, currency: 'USD' }))
  })

  it.each(FORMS)('sends the price as it was where only something else changes: %s', async (title, button, permissions) => {
    mocks.api.pricing.mockResolvedValue(catalog([price({ visibility: 'fixed', amount_minor: 1250050 })]))
    mocks.api.priceProposals.mockReset().mockResolvedValue({ items: [] })
    let answer: (value: unknown) => void = () => {}
    mocks.api.command.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    open(permissions)
    await screen.findByText(title)
    const editor = form(title), amount = editor.getByLabelText<HTMLInputElement>('Amount in naira')
    expect(amount.value).toBe('12,500.50')
    fireEvent.change(editor.getByLabelText('Visibility'), { target: { value: 'starting_from' } })
    fireEvent.change(editor.getByLabelText(/^(Reason for|Why) this change$/), { target: { value: 'Now a starting price' } })
    fireEvent.click(editor.getByRole('button', { name: button }))
    await waitFor(() => expect(mocks.api.command.mock.calls[0]?.[1]).toMatchObject({ visibility: 'starting_from', amountMinor: 1250050 }))
    // What is sent is what the page says under the box, until the answer is there.
    expect(amount.readOnly).toBe(true)
    await act(async () => { answer({ version: 6 }) })
  })

  it('takes its refusal of an amount away with the box', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog([price({ visibility: 'fixed', amount_minor: 1250000 })]))
    open(MANAGE)
    await screen.findByText('Edit price')
    const editor = form('Edit price')
    fireEvent.change(editor.getByLabelText('Reason for this change'), { target: { value: 'Launch price approved' } })
    fireEvent.change(editor.getByLabelText('Amount in naira'), { target: { value: '12,50' } })
    fireEvent.click(editor.getByRole('button', { name: 'Save price' }))
    expect(editor.getByRole('alert')).toBeTruthy()
    fireEvent.change(editor.getByLabelText('Visibility'), { target: { value: 'hidden' } })
    expect(editor.queryByRole('alert')).toBeNull()
  })

  it('takes a fixed price in naira and sends it in kobo with its version, one key across step-up, then reloads', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog())
      .mockResolvedValueOnce(catalog([price({ visibility: 'fixed', amount_minor: 1250000, version: 6 })]))
    mocks.api.command.mockRejectedValueOnce(new HidApiError(403, 'Step-up required', { code: 'STEP_UP_REQUIRED' }))
      .mockResolvedValueOnce({ version: 6 })
    mocks.api.stepUp.mockResolvedValueOnce({ stepUpExpiresAt: '2026-10-08T12:05:00.000Z' })
    open(MANAGE)
    await screen.findByText('Amount available on request')
    const editor = form('Edit price')
    fireEvent.change(editor.getByLabelText('Visibility'), { target: { value: 'fixed' } })
    fireEvent.change(editor.getByLabelText('Reason for this change'), { target: { value: 'Launch price approved' } })

    // The box keeps what was typed: "2,5" never becomes 25.
    refusesAmounts(editor, 'Save price')

    fireEvent.change(editor.getByLabelText('Amount in naira'), { target: { value: '12,500.00' } })
    fireEvent.click(editor.getByRole('button', { name: 'Save price' }))
    fireEvent.change(await screen.findByLabelText('Authenticator code'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and continue' }))
    expect(await screen.findByText('Pricing saved. Current catalog is being refreshed.')).toBeTruthy()
    await waitFor(() => expect(mocks.api.pricing).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('₦12,500.00')).toBeTruthy()

    const command = ['/api/v1/admin/pricing/products/ehr/prices/core', { visibility: 'fixed', amountMinor: 1250000,
      currency: 'NGN', billingPeriod: null, unit: null, active: true, reason: 'Launch price approved' },
      { version: 5, idempotencyKey: 'key-1' }]
    expect(mocks.api.command.mock.calls).toEqual([command, command])
  })

  it('sends no amount for a quote price, whatever amount the price had', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog([price({ visibility: 'starting_from', amount_minor: 500000 })]))
      .mockResolvedValueOnce(catalog())
    mocks.api.command.mockResolvedValueOnce({ version: 6 })
    open(MANAGE)
    await screen.findByText('₦5,000.00')
    const editor = form('Edit price')
    fireEvent.change(editor.getByLabelText('Visibility'), { target: { value: 'contact_sales' } })
    expect(editor.queryByLabelText(/^Amount/)).toBeNull()
    fireEvent.change(editor.getByLabelText('Reason for this change'), { target: { value: 'Moving to sales-led quotes' } })
    fireEvent.click(editor.getByRole('button', { name: 'Save price' }))
    await waitFor(() => expect(mocks.api.command).toHaveBeenCalledWith('/api/v1/admin/pricing/products/ehr/prices/core',
      expect.objectContaining({ visibility: 'contact_sales', amountMinor: null }), { version: 5, idempotencyKey: 'key-1' }))
  })

  it('changes a product status with its name, a reason, its version and one key', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog()).mockResolvedValueOnce(catalog([price()], [product({ status: 'coming_soon', version: 3 })]))
    mocks.api.command.mockResolvedValueOnce({ version: 3 })
    open(MANAGE)
    await screen.findByText('Amount available on request')
    fireEvent.click(screen.getByRole('button', { name: 'Change status' }))
    const choices = within(screen.getByRole('dialog')).getByLabelText('Change to') as HTMLSelectElement
    expect([...choices.options].map(option => option.value)).toEqual(['coming_soon', 'draft', 'retired'])
    fireEvent.change(choices, { target: { value: 'coming_soon' } })
    const status = within(screen.getByRole('dialog', { name: 'Change Health ID EHR?' }))
    fireEvent.change(status.getByLabelText('Reason for this change'), { target: { value: 'Pausing new sign-ups' } })
    fireEvent.click(status.getByRole('button', { name: 'Make it coming soon' }))
    expect(await screen.findByText('Health ID EHR is now coming soon.')).toBeTruthy()
    expect(mocks.api.command).toHaveBeenCalledWith('/api/v1/admin/pricing/products/ehr',
      { name: 'Health ID EHR', status: 'coming_soon', reason: 'Pausing new sign-ups' }, { version: 2, idempotencyKey: 'key-1' })
    await waitFor(() => expect(mocks.api.pricing).toHaveBeenCalledTimes(2))
  })

  it('explains a change that would leave the catalogue as it is', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog())
    mocks.api.command.mockRejectedValueOnce(new HidApiError(409, 'Pricing unchanged', { code: 'PRICING_UNCHANGED' }))
    open(MANAGE)
    await screen.findByText('Amount available on request')
    const editor = form('Edit price')
    fireEvent.change(editor.getByLabelText('Reason for this change'), { target: { value: 'Confirming current quote' } })
    fireEvent.click(editor.getByRole('button', { name: 'Save price' }))
    expect((await editor.findByRole('alert')).textContent).toBe('Nothing changed: the catalog already has these values.')
    expect(screen.queryByText('Pricing saved. Current catalog is being refreshed.')).toBeNull()
    expect(mocks.api.pricing).toHaveBeenCalledTimes(1)
  })
})

describe('price proposals (GROWTH_DASHBOARD_SPEC.md §4)', () => {
  const PROPOSE = ['platform.pricing.propose']
  const proposal = (overrides: Partial<PriceProposal> = {}): PriceProposal => ({ id: 'prop-1', productSlug: 'ehr', context: 'core',
    currency: 'NGN', billingPeriod: null, unit: null, priceVersion: 5, reason: 'Launch price for January',
    current: { visibility: 'contact_sales', amountMinor: null, active: true },
    proposed: { visibility: 'fixed', amountMinor: 1250000, active: true },
    proposedBy: { accountId: 'growth-1', name: 'Hikmah O.' }, proposedAt: '2026-12-26T09:00:00Z', status: 'pending',
    decidedBy: null, decidedAt: null, decisionNote: null, version: 1, ...overrides })

  it('offers no proposal form while the backend does not serve proposals, and says so', async () => {
    mocks.api.pricing.mockResolvedValueOnce(catalog())
    open(PROPOSE)
    expect(await screen.findByText(/Proposing a price change isn’t connected yet/)).toBeTruthy()
    expect(screen.queryByText('Propose a change')).toBeNull()
    expect(screen.queryByText('Edit price')).toBeNull()
  })

  it('sends a proposal with the price version it was based on, and leaves the price as it is', async () => {
    mocks.api.pricing.mockResolvedValue(catalog())
    mocks.api.priceProposals.mockReset().mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: [proposal({ proposedBy: { accountId: 'admin-1', name: 'Ada' } })] })
    mocks.api.command.mockResolvedValueOnce(proposal())
    open(PROPOSE)
    await screen.findByText('No price changes are waiting.')
    const editor = form('Propose a change')
    fireEvent.change(editor.getByLabelText('Visibility'), { target: { value: 'fixed' } })
    fireEvent.change(editor.getByLabelText('Why this change'), { target: { value: 'Launch price for January' } })
    refusesAmounts(editor, 'Send for approval')
    fireEvent.change(editor.getByLabelText('Amount in naira'), { target: { value: '12,500.00' } })
    fireEvent.click(editor.getByRole('button', { name: 'Send for approval' }))
    expect(await screen.findByText('Sent for approval. The price stays as it is until someone approves it.')).toBeTruthy()
    expect(mocks.api.command).toHaveBeenCalledWith('/api/v1/admin/pricing/proposals', { productSlug: 'ehr', context: 'core',
      priceVersion: 5, visibility: 'fixed', amountMinor: 1250000, active: true, reason: 'Launch price for January' },
    { idempotencyKey: 'key-1' })
    expect(await screen.findByText('Proposed: Fixed · ₦12,500.00 · Active')).toBeTruthy()
    // The proposer can withdraw their own proposal, never approve it.
    expect(screen.getByText('Withdraw')).toBeTruthy()
    expect(screen.queryByText('Approve')).toBeNull()
  })

  it('lets a pricing manager approve someone else’s proposal with its version', async () => {
    mocks.api.pricing.mockResolvedValue(catalog())
    mocks.api.priceProposals.mockReset().mockResolvedValueOnce({ items: [proposal()] }).mockResolvedValueOnce({ items: [] })
    mocks.api.command.mockResolvedValueOnce({ version: 2 })
    open(MANAGE)
    await screen.findByText('Now: Contact sales · No amount · Active')
    const approve = form('Approve')
    fireEvent.click(approve.getByRole('button', { name: 'Approve proposal' }))
    expect(await screen.findByText('Approved. The new price is live on the public website.')).toBeTruthy()
    expect(mocks.api.command).toHaveBeenCalledWith('/api/v1/admin/pricing/proposals/prop-1/approve', { note: null },
      { version: 1, idempotencyKey: 'key-1' })
  })

  it('needs a reason to reject', async () => {
    mocks.api.pricing.mockResolvedValue(catalog())
    mocks.api.priceProposals.mockReset().mockResolvedValue({ items: [proposal()] })
    open(MANAGE)
    await screen.findByText('Now: Contact sales · No amount · Active')
    const reject = form('Reject')
    expect((reject.getByRole('button', { name: 'Reject proposal' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(reject.getByLabelText('Why you are rejecting it'), { target: { value: 'Too high for clinics' } })
    expect((reject.getByRole('button', { name: 'Reject proposal' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

