import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { AdminActor, GrowthFunnel, GrowthSources, GrowthSummary } from '../api'
import type * as ApiModule from '../api'
import { GrowthPage } from '../Growth'
import { canOpen, navigationItemFor } from '../navigation'

/**
 * The growth role's page (GROWTH_DASHBOARD_SPEC.md). Every figure comes from the backend; a part it does not serve yet (404)
 * says so, and nothing is estimated. These answers are test fixtures, never shown on a live page.
 */
const mocks = vi.hoisted(() => ({ api: { growthSummary: vi.fn(), growthFunnel: vi.fn(), growthSources: vi.fn(),
  priceProposals: vi.fn(), demos: vi.fn() } }))
vi.mock('../api', async importOriginal => ({ ...(await importOriginal<typeof ApiModule>()), adminApi: mocks.api }))

const notServed = () => new HidApiError(404, 'Not found', { code: 'NOT_FOUND' })
const actor = (permissions: string[]): AdminActor => ({ accountId: 'growth-1', subject: 'staff:9', displayName: 'Growth',
  email: 'growth@example.test', platformRoles: ['growth_marketing'], platformPermissions: ['platform.admin.access', 'platform.growth.read', ...permissions] })

const summary: GrowthSummary = { days: 30, generatedAt: '2026-12-26T10:00:00Z',
  patients: { total: 135, newInPeriod: 20, prevNewInPeriod: 10 }, staff: { activeMemberships: 41, newInPeriod: 6 },
  facilities: [{ product: 'ehr', onboarded: 3, newInPeriod: 1, prevNewInPeriod: 0 }, { product: 'pharmacy', onboarded: 1, newInPeriod: null, prevNewInPeriod: null }] }
const funnel: GrowthFunnel = { days: 30, generatedAt: '2026-12-26T10:00:00Z', audience: 'facility', steps: [
  { key: 'visits', count: 1000 }, { key: 'started', count: 80 }, { key: 'submitted', count: 40 }, { key: 'verified', count: 30 },
  { key: 'approved', count: 20 }, { key: 'activated', count: null }] }
const sources: GrowthSources = { days: 30, generatedAt: '2026-12-26T10:00:00Z', audience: 'facility', sources: [
  { source: 'linkedin', medium: 'social', campaign: 'wrapped-26', visits: 300, started: 30, activated: 3 },
  { source: 'direct', medium: null, campaign: null, visits: null, started: 50, activated: 10 }] }

function open(permissions: string[] = []) {
  render(<MemoryRouter><GrowthPage actor={actor(permissions)} /></MemoryRouter>)
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.api.priceProposals.mockRejectedValue(notServed())
  mocks.api.demos.mockResolvedValue({ items: [], nextCursor: null })
})

describe('growth page', () => {
  it('is listed and routed only for platform.growth.read', () => {
    const item = navigationItemFor('/admin/growth')
    expect(item?.title).toBe('Growth')
    expect(canOpen(item!, actor([]))).toBe(true)
    expect(canOpen(item!, { ...actor([]), platformPermissions: ['platform.admin.access'] })).toBe(false)
  })

  it('says each part is not connected yet when the backend does not serve it, and shows no number', async () => {
    mocks.api.growthSummary.mockRejectedValue(notServed())
    mocks.api.growthFunnel.mockRejectedValue(notServed())
    mocks.api.growthSources.mockRejectedValue(notServed())
    open()
    expect(await screen.findByText('Platform figures: Not set up yet')).toBeTruthy()
    expect(screen.getByText('Sales funnel: Not set up yet')).toBeTruthy()
    expect(screen.getByText('Where they came from: Not set up yet')).toBeTruthy()
    expect(screen.queryByText('135')).toBeNull()
  })

  it('shows the figures, the funnel with its biggest drop, and conversion by source', async () => {
    mocks.api.growthSummary.mockResolvedValue(summary)
    mocks.api.growthFunnel.mockResolvedValue(funnel)
    mocks.api.growthSources.mockResolvedValue(sources)
    open(['platform.demo.read'])
    expect(await screen.findByText('135')).toBeTruthy()
    expect(screen.getByText('20 new · +100% on the 30 days before')).toBeTruthy()
    expect(screen.getByText('Pharmacies')).toBeTruthy()
    // 1,000 visits to 80 started loses 92%: the biggest drop, said in words.
    expect(screen.getByText(/Biggest drop:/).textContent).toBe('Biggest drop: Visited the website to Started sign-up or asked for a demo, 920 people (92%) lost.')
    // A step the backend cannot measure reads as such, never as zero.
    expect(screen.getByText('Not measured yet')).toBeTruthy()
    const table = within(screen.getByRole('table', { name: 'Where they came from' }))
    const rows = table.getAllByRole('row').slice(1).map(row => row.textContent)
    expect(rows[0]).toBe('direct–501020%')
    expect(rows[1]).toBe('linkedinsocial · wrapped-2630030310%')
    expect(mocks.api.growthFunnel).toHaveBeenCalledWith(30, 'facility', expect.anything())
  })

  it('leaves the demo queue out for someone without demo access', async () => {
    mocks.api.growthSummary.mockRejectedValue(notServed())
    mocks.api.growthFunnel.mockRejectedValue(notServed())
    mocks.api.growthSources.mockRejectedValue(notServed())
    open()
    await screen.findByText('Platform figures: Not set up yet')
    expect(screen.queryByText('New demo requests')).toBeNull()
    expect(mocks.api.demos).not.toHaveBeenCalled()
  })
})
