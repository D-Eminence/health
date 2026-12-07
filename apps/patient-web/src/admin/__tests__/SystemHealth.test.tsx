import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type * as ApiModule from '../api'
import { parseOperationsHealth, parseSecurityFindings } from '../api'
import { SystemHealthPage, healthAttention } from '../SystemHealth'
import { NAVIGATION_ITEMS } from '../navigation'
import { DEBIAN_FINDING, FINDINGS, HEALTH } from './healthFixtures'

const mocks = vi.hoisted(() => ({ operationsHealth: vi.fn(), securityFindings: vi.fn() }))
vi.mock('../api', async () => ({ ...await vi.importActual<typeof ApiModule>('../api'), adminApi: mocks }))

const open = () => render(<MemoryRouter><SystemHealthPage /></MemoryRouter>)
const card = (name: string) => within(screen.getByRole('region', { name }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.operationsHealth.mockResolvedValue(parseOperationsHealth(HEALTH))
  mocks.securityFindings.mockResolvedValue(parseSecurityFindings(FINDINGS))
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
    for (const name of ['Alarms now', 'Services', 'Server errors', 'Messages', 'Handled failures', 'Event delivery', 'Scheduled jobs', 'Database', 'Backups',
      'Document scanning', 'Release', 'Security scan', 'AWS spending']) expect(screen.getByRole('region', { name })).toBeTruthy()
    expect(card('Alarms now').getByText('1 firing')).toBeTruthy()
    expect(card('Alarms now').getByText('Appointment reminder sweep heartbeat')).toBeTruthy()
    expect(card('Services').getByText('Document reading')).toBeTruthy()
    expect(card('Services').getByText('0 of 1 running')).toBeTruthy()
    expect(card('Messages').getByText('Patient’s contact details could not be found')).toBeTruthy()
    expect(card('Scheduled jobs').getByText('Appointment reminders')).toBeTruthy()
    expect(card('Scheduled jobs').getAllByText('Late')).toHaveLength(2)
    expect(card('Scheduled jobs').getByText('Identity check quota clean-up')).toBeTruthy()
    expect(card('Scheduled jobs').getByText('Switched off')).toBeTruthy()
    expect(card('Handled failures').getByText('8 logged')).toBeTruthy()
    expect(card('Handled failures').getByText(/last 24 hours/)).toBeTruthy()
    expect(card('Handled failures').getByText('NIN checks that failed')).toBeTruthy()
    expect(card('Handled failures').getByText('5')).toBeTruthy()
    expect(card('Handled failures').getByText('Failures without a known code')).toBeTruthy()
    expect(card('Release').getByText(/Rolled back/)).toBeTruthy()
    expect(card('Security scan').getByText('Clean')).toBeTruthy()
    expect(card('Security scan').getByText('12')).toBeTruthy()
    expect(card('Document scanning').getByText('Needs a person')).toBeTruthy()
    // A section that is not set up says so; its figures are never shown as zero.
    expect(card('AWS spending').getByText('Not available')).toBeTruthy()
    expect(card('AWS spending').getByText('Not set up yet.')).toBeTruthy()
    expect(card('AWS spending').queryByText(/\$0/)).toBeNull()
    // The findings list too: no reason code, AWS resource or bucket.
    await screen.findByRole('table')
    expect(document.body.textContent).not.toMatch(/hid-staging|NOT_CONFIGURED|PATIENT_RECIPIENT|NIN_CHECK|UNSPECIFIED|identity-api|CRITICAL_NOT_ADMITTED|NOT_FOUND|arn:|rescan-reports|hid-production/)
  })

  it('lists the most frequent handled failures first, at most eight, and says when there are none', async () => {
    const byCode = Array.from({ length: 10 }, (_, index) => ({ code: `CODE_${String.fromCharCode(65 + index)}_FAILED`, count: index + 1 }))
    mocks.operationsHealth.mockResolvedValue(parseOperationsHealth({ ...HEALTH, abnormalities: { state: 'ok', data: { windowHours: 24, total: 55, byCode } } }))
    const { unmount } = open()
    const failures = within(await screen.findByRole('region', { name: 'Handled failures' }))
    const rows = failures.getAllByRole('listitem').map(item => item.textContent)
    expect(rows).toHaveLength(8)
    expect(rows[0]).toMatch(/^Code j failed.*10$/)
    expect(failures.queryByText('Code a failed')).toBeNull()
    expect(failures.getByText('55 logged')).toBeTruthy()
    unmount()
    mocks.operationsHealth.mockResolvedValue(parseOperationsHealth({ ...HEALTH, abnormalities: { state: 'ok', data: { windowHours: 24, total: 0, byCode: [] } } }))
    open()
    const none = within(await screen.findByRole('region', { name: 'Handled failures' }))
    expect(none.getByText('None')).toBeTruthy()
    expect(none.queryByRole('listitem')).toBeNull()
  })

  it('says the number waiting for a scan is not known yet, and still shows the other document figures', async () => {
    mocks.operationsHealth.mockResolvedValue(parseOperationsHealth({ ...HEALTH, documentScanning: { state: 'ok', data: { pending: null, threatsFound: 1, needsPerson: 2 } } }))
    open()
    const documents = within(await screen.findByRole('region', { name: 'Document scanning' }))
    expect(documents.getByText('Not known yet')).toBeTruthy()
    expect(documents.getByText('Threat found')).toBeTruthy()
    expect(documents.getByText('2')).toBeTruthy()
    expect(documents.queryByText('Not available')).toBeNull()
  })

  it('says a scheduled job is switched off, never late, and so does the card when every job is off', async () => {
    mocks.operationsHealth.mockResolvedValue(parseOperationsHealth({ ...HEALTH, jobs: { state: 'ok', data: { items: [
      { name: 'appointment-reminder-sweep', lastCompletedAt: null, state: 'off' }, { name: 'verification-quota-prune', lastCompletedAt: null, state: 'off' }] } } }))
    open()
    const jobs = within(await screen.findByRole('region', { name: 'Scheduled jobs' }))
    expect(jobs.getAllByText('Switched off')).toHaveLength(3)
    expect(jobs.queryByText('Late')).toBeNull()
    expect(jobs.queryByText('On time')).toBeNull()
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

const findingsAre = (data: Record<string, unknown>) => mocks.securityFindings.mockResolvedValue(parseSecurityFindings({ state: 'ok', data: { ...FINDINGS.data, ...data } }))
const findingsSection = async () => within(await screen.findByRole('region', { name: 'Security scan findings' }))
const scanIs = (status: string) => mocks.operationsHealth.mockResolvedValue(parseOperationsHealth({ ...HEALTH,
  securityScan: { state: 'ok', data: { ...HEALTH.securityScan.data, status, findingsHigh: 2, findingsCritical: 1 } } }))

describe('the security scan findings on the System health page', () => {
  it('lists the findings Critical first, in plain words, with advisory links that open safely', async () => {
    open()
    const findings = await findingsSection()
    await findings.findByRole('table')
    const rows = findings.getAllByRole('row').slice(1)
    expect(rows.map(row => within(row).getAllByRole('cell')[1]!.textContent)).toEqual(['CVE-0000-0001', 'GHSA-2222-3333-4444', 'CVE-0000-0002'])
    const [critical, ehr, gateway] = rows.map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))
    expect(critical).toEqual(['Critical', 'CVE-0000-0001', 'Website connection', 'example-zlibdeb', '1.2.3-1', '1.2.3-2, 1.2.4',
      'Critical weaknesses are never accepted.'])
    expect(ehr).toEqual(['High', 'GHSA-2222-3333-4444', 'EHR, Laboratory and Pharmacy', 'example-parsernpm', '2.0.0', '2.0.1', 'The review has expired.'])
    expect(gateway![5]).toBe('No fix yet')
    expect(gateway![6]).toBe('Not yet reviewed.')
    expect(findings.getByText('Found on 3 Dec 2026, 02:05: 1 critical and 2 high.')).toBeTruthy()
    expect(findings.getByText('Sign-in token helper: the image couldn’t be pulled')).toBeTruthy()
    const links = findings.getAllByRole('link')
    expect(links.map(link => link.textContent)).toEqual(['CVE-0000-0001', 'CVE-0000-0002'])
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
    // A weakness without a known advisory site is plain text.
    expect(findings.getByText('GHSA-2222-3333-4444').closest('a')).toBeNull()
    expect(document.body.textContent).not.toMatch(/CRITICAL_NOT_ADMITTED|NOT_ASSESSED|ECR_PULL_REFUSED|workload-token-agent|arn:|rescan-reports|abcdef012345/)
  })

  it('shows Debian versions and package names with their + and ~', async () => {
    findingsAre({ findings: [DEBIAN_FINDING], totalFindings: 1 })
    open()
    const findings = await findingsSection()
    await findings.findByRole('table')
    const [row] = findings.getAllByRole('row').slice(1)
    expect(within(row!).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['Critical', 'CVE-0000-0004', 'Sign-in and Health ID lookups',
      'example-libstdc++6deb', '2.41-12+deb13u1', '2.41-12+deb13u2, 1.0~rc2', 'Critical weaknesses are never accepted.'])
    expect(findings.queryByText('Not known')).toBeNull()
  })

  it('names every value by its column on phones', async () => {
    open()
    const findings = await findingsSection()
    await findings.findByRole('table')
    for (const row of findings.getAllByRole('row').slice(1)) {
      expect(within(row).getAllByRole('cell').map(cell => cell.getAttribute('data-label')))
        .toEqual(['Severity', 'Weakness', 'Service', 'Package', 'Installed', 'Fixed in', 'Why it’s listed'])
    }
  })

  it('says when the list may be out of date', async () => {
    findingsAre({ stale: true })
    open()
    const findings = await findingsSection()
    expect((await findings.findByRole('alert')).textContent)
      .toContain('This list is from 3 Dec 2026, 02:05. The daily scan hasn’t reported since, so it may be out of date.')
    expect(findings.getByRole('table')).toBeTruthy()
  })

  it('says when the list was cut short', async () => {
    findingsAre({ truncated: true, totalFindings: 1200 })
    open()
    const findings = await findingsSection()
    expect(await findings.findByText('Showing the first 3 of 1,200. The rest are in the full report the owner can open.')).toBeTruthy()
  })

  it('says a clean scan found nothing, without an empty table', async () => {
    findingsAre({ status: 'clean', findings: [], totalFindings: 0, counts: { scanned: 14, notScanned: 0, high: 0, critical: 0 },
      services: [{ service: 'gateway', scanned: true, notScannedCode: null, revision: null }] })
    open()
    const findings = await findingsSection()
    expect(await findings.findByText('The last daily scan found no high or critical weakness that isn’t covered by a review.')).toBeTruthy()
    expect(findings.queryByRole('table')).toBeNull()
  })

  it('says no list has been saved yet, and why another list cannot be shown, never the code', async () => {
    mocks.securityFindings.mockResolvedValue(parseSecurityFindings({ state: 'unavailable', reason: 'NOT_FOUND' }))
    const { unmount } = open()
    expect(await (await findingsSection()).findByText('No findings list has been saved yet. It appears after the next daily scan.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/NOT_FOUND/)
    unmount()
    mocks.securityFindings.mockResolvedValue(parseSecurityFindings({ state: 'unavailable', reason: 'AWS_ACCESS_DENIED' }))
    const second = open()
    // Health ID may read only the latest list, so before the first list is saved S3 answers 'access denied'.
    expect(await (await findingsSection()).findByText('No findings list can be read yet. It appears after the next daily scan once the private report store is set up.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/AWS_ACCESS_DENIED/)
    second.unmount()
    mocks.securityFindings.mockResolvedValue(parseSecurityFindings({ state: 'ok', data: { ...FINDINGS.data, findings: [{ id: 'CVE-0000-0003' }] } }))
    const third = open()
    expect(await (await findingsSection()).findByText('The answer for this could not be read.')).toBeTruthy()
    third.unmount()
    // A saved list identity-api cannot read stays so until the next daily scan: the page does not say to refresh.
    mocks.securityFindings.mockResolvedValue(parseSecurityFindings({ state: 'unavailable', reason: 'INVALID_REPORT' }))
    open()
    expect(await (await findingsSection()).findByText('The saved findings list could not be read. The next daily scan saves a new one.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/INVALID_REPORT|Select Refresh/)
  })

  it('says "not set up yet" before the backend serves the list, and "not available to your role" for a 403', async () => {
    mocks.securityFindings.mockRejectedValueOnce(new HidApiError(404, 'Not Found', { code: 'NOT_FOUND' }))
    const { unmount } = open()
    expect(await (await findingsSection()).findByText('Not set up yet.')).toBeTruthy()
    unmount()
    mocks.securityFindings.mockRejectedValueOnce(new HidApiError(403, 'Forbidden', { code: 'PERMISSION_DENIED' }))
    open()
    expect(await (await findingsSection()).findByText('Not available to your role.')).toBeTruthy()
    // The cards are on screen whatever the list says.
    expect(card('Alarms now').getByText('1 firing')).toBeTruthy()
  })

  it('says a failed read in its own words, keeps the cards, and tries the list again', async () => {
    mocks.securityFindings.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'INTERNAL', detail: 'AccessDenied arn:aws:s3:::example', requestId: 'hid_web_f' }))
    open()
    const findings = await findingsSection()
    expect(await findings.findByText('Couldn’t load the findings list. Select Try again in a minute.')).toBeTruthy()
    expect(card('Alarms now').getByText('1 firing')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/AccessDenied|arn:aws|hid_web_f|INTERNAL/)
    fireEvent.click(findings.getByRole('button', { name: 'Try again' }))
    expect(await findings.findByRole('table')).toBeTruthy()
    expect(mocks.securityFindings).toHaveBeenCalledTimes(2)
    expect(mocks.operationsHealth).toHaveBeenCalledTimes(1)
  })

  it('reloads the cards and the list together', async () => {
    open()
    await (await findingsSection()).findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    await waitFor(() => expect(mocks.securityFindings).toHaveBeenCalledTimes(2))
    expect(mocks.operationsHealth).toHaveBeenCalledTimes(2)
  })

  it('links the security scan card to the list only when the scan found something', async () => {
    scanIs('findings')
    const { unmount } = open()
    const link = await within(await screen.findByRole('region', { name: 'Security scan' })).findByRole('link', { name: 'See the findings' })
    expect(link.getAttribute('href')).toBe('#health-security-findings')
    const heading = document.getElementById('health-security-findings')!
    expect(heading.textContent).toBe('Security scan findings')
    // It moves the page and keyboard focus to the list, as the app's other in-page links do, and leaves the address alone.
    const scroll = vi.fn()
    heading.scrollIntoView = scroll
    const address = window.location.href
    expect(fireEvent.click(link)).toBe(false)
    expect(scroll).toHaveBeenCalledWith({ block: 'start' })
    expect(document.activeElement).toBe(heading)
    expect(window.location.href).toBe(address)
    unmount()
    for (const status of ['clean', 'incomplete', 'missed']) {
      scanIs(status)
      const { unmount: close } = open()
      await screen.findByRole('region', { name: 'Security scan' })
      expect(screen.queryByRole('link', { name: 'See the findings' })).toBeNull()
      close()
    }
  })
})
