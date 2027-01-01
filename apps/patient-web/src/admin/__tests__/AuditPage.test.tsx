import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import { AuditPage } from '../Audit'

const mocks = vi.hoisted(() => ({ audit: vi.fn() }))
vi.mock('../api', () => ({ adminApi: { audit: mocks.audit } }))

const event = (sequenceId: string, action: string) => ({ sequenceId, eventId: `event-${sequenceId}`,
  occurredAt: '2026-10-08T12:00:00.000Z', action, outcome: 'success', actorSubject: 'staff:admin',
  correlationId: `corr-${sequenceId}` })

beforeEach(() => vi.clearAllMocks())

describe('platform audit page', () => {
  it('pages to older events with the returned cursor', async () => {
    mocks.audit.mockResolvedValueOnce({ items: [event('52', 'admin.audit.list')], nextBeforeSequenceId: '52' })
    mocks.audit.mockResolvedValueOnce({ items: [event('51', 'admin.account.disabled')], nextBeforeSequenceId: null })

    render(<MemoryRouter><AuditPage /></MemoryRouter>)
    expect(await screen.findByRole('cell', { name: 'Support viewed the platform audit log' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Load older events' }))
    expect(await screen.findByRole('cell', { name: 'Support disabled an account' })).toBeTruthy()
    expect(mocks.audit).toHaveBeenLastCalledWith({}, '52')
    expect(screen.getByRole('cell', { name: 'Support viewed the platform audit log' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Load older events' })).toBeNull()
  })

  it('keeps From and To as typed, and says it when To is before From or a date is typed by half', async () => {
    mocks.audit.mockResolvedValue({ items: [event('60', 'admin.overview')], nextBeforeSequenceId: null })
    render(<MemoryRouter><AuditPage /></MemoryRouter>)
    await screen.findByRole('cell', { name: 'Health ID support activity' })
    const from = screen.getByLabelText('From') as HTMLInputElement
    const to = screen.getByLabelText('To') as HTMLInputElement
    fireEvent.change(from, { target: { value: '2026-10-08T09:00' } })
    fireEvent.change(to, { target: { value: '2026-10-01T09:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(screen.getByText('To can’t be before From.')).toBeTruthy()
    expect(document.activeElement).toBe(to)
    expect(to.getAttribute('aria-invalid')).toBe('true')
    expect([from.value, to.value]).toEqual(['2026-10-08T09:00', '2026-10-01T09:00'])
    fireEvent.change(to, { target: { value: '' } })
    Object.defineProperty(to, 'validity', { configurable: true, value: { badInput: true } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(screen.getByText('Enter the date and the time, or clear both.')).toBeTruthy()
    expect(mocks.audit).toHaveBeenCalledTimes(1)
    Object.defineProperty(to, 'validity', { configurable: true, value: { badInput: false } })
    fireEvent.change(to, { target: { value: '2026-10-08T09:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await waitFor(() => expect(mocks.audit).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('To can’t be before From.')).toBeNull()
  })

  it('surfaces an audit failure with its reference and a retry', async () => {
    mocks.audit.mockRejectedValueOnce(new HidApiError(503, 'unavailable', { code: 'SERVICE_UNAVAILABLE', requestId: 'corr-503' }))
    mocks.audit.mockResolvedValueOnce({ items: [event('60', 'admin.overview')], nextBeforeSequenceId: null })

    render(<MemoryRouter><AuditPage /></MemoryRouter>)
    expect(await screen.findByText('Audit events could not be loaded. Reference: corr-503')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' }).at(-1)!)
    await waitFor(() => expect(screen.getByRole('cell', { name: 'Health ID support activity' })).toBeTruthy())
  })
})
