import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type * as ApiModule from '../api'
import { parseOperationsHealth } from '../api'
import { SystemHealthPage, healthAttention } from '../SystemHealth'
import { NAVIGATION_ITEMS } from '../navigation'
import { HEALTH } from './healthFixtures'

const mocks = vi.hoisted(() => ({ operationsHealth: vi.fn() }))
vi.mock('../api', async () => ({ ...await vi.importActual<typeof ApiModule>('../api'), adminApi: mocks }))

const open = () => render(<MemoryRouter><SystemHealthPage /></MemoryRouter>)
const card = (name: string) => within(screen.getByRole('region', { name }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.operationsHealth.mockResolvedValue(parseOperationsHealth(HEALTH))
})

describe('the System health page', () => {
  it('is listed under Operations for super admins only (platform.dashboard.read), as the overview figures are', () => {
    const item = NAVIGATION_ITEMS.find(entry => entry.path === '/admin/system-health')!
    const actor = (permissions: string[]) => ({ accountId: 'a', subject: 's', displayName: 'Ada', email: 'a@example.test', platformRoles: [],
      platformPermissions: ['platform.admin.access', ...permissions] })
    expect(item.title).toBe('System health')
    expect(item.visible(actor(['platform.dashboard.read']))).toBe(true)
    expect(item.visible(actor(['platform.operations.read']))).toBe(false)
  })

  it('shows a card for every section, in plain words', async () => {
    open()
    await screen.findByRole('region', { name: 'Alarms now' })
    for (const name of ['Alarms now', 'Services', 'Server errors', 'Messages', 'Event delivery', 'Scheduled jobs', 'Database', 'Backups',
      'Document scanning', 'Release', 'Security scan', 'AWS spending']) expect(screen.getByRole('region', { name })).toBeTruthy()
    expect(card('Alarms now').getByText('1 firing')).toBeTruthy()
    expect(card('Alarms now').getByText('Appointment reminder sweep heartbeat')).toBeTruthy()
    expect(card('Services').getByText('Document reading')).toBeTruthy()
    expect(card('Services').getByText('0 of 1 running')).toBeTruthy()
    expect(card('Messages').getByText('Patient’s contact details could not be found')).toBeTruthy()
    expect(card('Scheduled jobs').getByText('Appointment reminders')).toBeTruthy()
    expect(card('Scheduled jobs').getAllByText('Late')).toHaveLength(2)
    expect(card('Release').getByText(/Rolled back/)).toBeTruthy()
    expect(card('Security scan').getByText('Clean')).toBeTruthy()
    expect(card('Security scan').getByText('12')).toBeTruthy()
    expect(card('Document scanning').getByText('Needs a person')).toBeTruthy()
    // A section that is not set up says so; its figures are never shown as zero.
    expect(card('AWS spending').getByText('Not available')).toBeTruthy()
    expect(card('AWS spending').getByText('Not set up yet.')).toBeTruthy()
    expect(card('AWS spending').queryByText(/\$0/)).toBeNull()
    expect(document.body.textContent).not.toMatch(/hid-staging|NOT_CONFIGURED|PATIENT_RECIPIENT|identity-api/)
  })

  it('says plainly when a section cannot be read, and leaves the others on screen', async () => {
    mocks.operationsHealth.mockResolvedValue(parseOperationsHealth({ ...HEALTH, database: { state: 'unavailable', reason: 'ACCESS_DENIED' },
      jobs: { state: 'ok', data: { broken: true } }, backups: { state: 'unavailable', reason: 'THROTTLED' } }))
    open()
    expect(await screen.findByRole('region', { name: 'Database' })).toBeTruthy()
    expect(card('Database').getByText('Health ID is not allowed to read this yet.')).toBeTruthy()
    expect(card('Scheduled jobs').getByText('The answer for this could not be read.')).toBeTruthy()
    expect(card('Backups').getByText(/could not be checked just now/)).toBeTruthy()
    expect(card('Alarms now').getByText('1 firing')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/ACCESS_DENIED|THROTTLED|UNREADABLE/)
  })

  it('warns when the security approvals expire within a week, and says a missed scan is missed', async () => {
    const soon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    mocks.operationsHealth.mockResolvedValue(parseOperationsHealth({ ...HEALTH,
      securityScan: { state: 'ok', data: { ...HEALTH.securityScan.data, status: 'missed', approvalsExpireAt: soon } } }))
    open()
    const scan = within(await screen.findByRole('region', { name: 'Security scan' }))
    expect(scan.getByText('Missed')).toBeTruthy()
    expect(scan.getByText(/has not reported for more than 36 hours/)).toBeTruthy()
    expect(scan.getByText(/Security approvals expire on/).className).toContain('text-warn-ink')
  })

  it('lists approvals that expire within a week for "Waiting for attention" whatever the scan found', () => {
    const soon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    for (const status of ['clean', 'findings', 'incomplete', 'missed'] as const) {
      const rows = healthAttention(parseOperationsHealth({ ...HEALTH, alarms: { state: 'ok', data: { firingCount: 0, okCount: 42, firing: [] } },
        securityScan: { state: 'ok', data: { ...HEALTH.securityScan.data, status, approvalsExpireAt: soon } } }))
      expect(rows.map(row => row.key)).toEqual(status === 'clean' ? ['security-approvals'] : ['security-scan', 'security-approvals'])
      expect(rows.find(row => row.key === 'security-approvals')).toMatchObject({ title: 'Security approvals', badge: 'Expiring', tone: 'warn' })
    }
    const later = healthAttention(parseOperationsHealth({ ...HEALTH, alarms: { state: 'ok', data: { firingCount: 0, okCount: 42, firing: [] } },
      securityScan: { state: 'ok', data: { ...HEALTH.securityScan.data, status: 'missed' } } }))
    expect(later.map(row => row.key)).toEqual(['security-scan'])
  })

  it('passes on a session or platform-wide refusal (403) in its own plain words, never "not available to your role"', async () => {
    for (const code of ['PLATFORM_SESSION_EXPIRED', 'CSRF_VALIDATION_FAILED', 'PLATFORM_MAINTENANCE']) {
      mocks.operationsHealth.mockRejectedValueOnce(new HidApiError(403, 'Forbidden', { code }))
      const { unmount } = open()
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toMatch(code === 'PLATFORM_MAINTENANCE' ? /.+/ : /Sign in again/)
      expect(alert.textContent).not.toContain(code)
      expect(screen.queryByText(/not available to your role/)).toBeNull()
      expect(screen.queryByText(/System health is not set up yet/)).toBeNull()
      unmount()
    }
  })

  it('says "not set up yet" for a 503 not_configured or a 404, and refused for a 403, never an error', async () => {
    for (const refusal of [new HidApiError(503, 'x', { code: 'not_configured' }), new HidApiError(404, 'Not Found', { code: 'NOT_FOUND' })]) {
      mocks.operationsHealth.mockRejectedValueOnce(refusal)
      const { unmount } = open()
      expect(await screen.findByText(/System health is not set up yet/)).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
      unmount()
    }
    mocks.operationsHealth.mockRejectedValueOnce(new HidApiError(403, 'Forbidden', { code: 'FORBIDDEN' }))
    open()
    expect(await screen.findByText(/not available to your role/)).toBeTruthy()
  })

  it('says a failed read in plain words, without the server\'s own text, and tries again', async () => {
    mocks.operationsHealth.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'INTERNAL', detail: 'AccessDenied arn:aws:iam::1:role/x', requestId: 'hid_web_q' }))
    open()
    expect(await screen.findByText(/Couldn’t check the system just now/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/AccessDenied|arn:aws|hid_web_q|INTERNAL/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('region', { name: 'Alarms now' })).toBeTruthy()
    expect(mocks.operationsHealth).toHaveBeenCalledTimes(2)
  })
})
