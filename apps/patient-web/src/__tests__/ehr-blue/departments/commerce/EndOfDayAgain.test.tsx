import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EndOfDay } from '../../../../ehr-blue/departments/commerce/EndOfDay'
import type { Shift } from '../../../../ehr-blue/departments/commerce/api'
import { DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { ok, refused, settingsOf } from './billingFixtures'

/**
 * End of day beside a counter that is still selling: the day is read again when the tab comes back, before the count is
 * confirmed and after any refusal, and a day that changed says so with the new expected amount. All fictional.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))

const day = (expected: number, patch: Partial<Shift> = {}): Shift => ({
  id: 'day-1', scope: 'facility', openedBy: 'Ade Pharmacist', openedAt: '2026-11-26T08:00:00.000Z', openingCashKobo: 100000, expectedCashKobo: expected,
  totals: [{ method: 'cash', count: 2, amountKobo: expected - 100000 }], unpaidBills: { count: 0, amountKobo: 0 }, deferredBills: { count: 0, amountKobo: 0 },
  countedCashKobo: null, differenceKobo: null, closedAt: null, version: 1, ...patch })
const lost = { ok: false as const, error: 'Couldn’t reach Health ID. Check the connection and try again.', status: 0, code: 'NETWORK_ERROR' }

let now: Shift | null = null
beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  session.facility = fakeFacility(['billing.shift.own', 'billing.bill.read'], { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['pharmacist'] })
  commerceApi.paymentSettings = async () => ok(settingsOf())
  now = day(500000)
  commerceApi.currentShift = async () => ok(now)
})
const count = async (text: string) => fireEvent.change(await screen.findByLabelText('Cash counted'), { target: { value: text } })
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
const comeBack = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })

describe('End of day and transfers nobody has confirmed', () => {
  const both = { totals: [{ method: 'cash' as const, count: 2, amountKobo: 400000 }, { method: 'transfer' as const, count: 2, amountKobo: 71500 }] }

  it('says what was recorded, never "taken", and that transfers still waiting for check are in it', async () => {
    now = day(500000, both)
    renderDept(<EndOfDay />)
    const day1 = await screen.findByRole('group', { name: 'Recorded today by way of paying' })
    expect(day1.textContent).toContain('2 payments. Includes any still waiting for check')
    expect(document.body.textContent).toContain('What was recorded today')
    expect(document.body.textContent).toMatch(/Recorded today.*transfers still waiting for check.*₦4,715\.00/)
    expect(document.body.textContent).not.toMatch(/What was taken|Taken today/)
  })

  it('says nothing about a check where no transfer was recorded', async () => {
    renderDept(<EndOfDay />)
    await screen.findByLabelText('Cash counted')
    expect(document.body.textContent).not.toContain('waiting for check')
  })

  it('says it in the overview of every day too', async () => {
    session.facility = fakeFacility(['billing.shift.manage', 'billing.bill.read'], { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['org_admin'] })
    commerceApi.shifts = async () => ok({ items: [day(500000, both)], nextPage: null })
    renderDept(<EndOfDay />)
    const card = (await screen.findByText('Opened by Ade Pharmacist')).closest('li')!
    expect(card.textContent).toContain('Recorded₦4,715.00')
    expect(card.textContent).toContain('Includes any transfers still waiting for check')
    expect(card.textContent).not.toContain('Taken')
  })
})

describe('End of day while the counter still sells', () => {
  it('reads the day again when the tab comes back: the new expected amount, with what was typed kept', async () => {
    renderDept(<EndOfDay />)
    await count('5000')
    expect(screen.getByText('Matches')).toBeTruthy()
    now = day(520000)
    await comeBack()
    const said = await screen.findByText(/The day changed/)
    expect(said.closest('[role]')!.textContent).toContain('₦5,200.00')
    expect(said.closest('[role]')!.textContent).toContain('₦5,000.00')
    expect(screen.getByLabelText('Cash counted')).toHaveProperty('value', '5000')
    expect(screen.getByText('₦200.00 short')).toBeTruthy()
  })

  it('keeps the day just opened when a reading asked for before it answers late', async () => {
    now = null
    let answer!: (value: unknown) => void
    renderDept(<EndOfDay />)
    await screen.findByRole('button', { name: 'Open day' })
    commerceApi.currentShift = (() => new Promise(resolve => { answer = resolve })) as never
    await comeBack()
    commerceApi.openShift = async () => ok(day(100000))
    fireEvent.click(screen.getByRole('button', { name: 'Open day' }))
    expect(await screen.findByLabelText('Cash counted')).toBeTruthy()
    await act(async () => { answer(ok(null)) })
    expect(screen.getByLabelText('Cash counted')).toBeTruthy()
    expect(screen.queryByText('This day was closed')).toBeNull()
  })

  it('reads it before confirming: a day that changed is not confirmed on the old amount', async () => {
    const close = vi.fn()
    commerceApi.closeShift = close
    renderDept(<EndOfDay />)
    await count('5000')
    now = day(520000)
    press()
    expect(await screen.findByText(/The day changed/)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await count('5200')
    press()
    const sheet = await screen.findByRole('dialog', { name: 'Close the day?' })
    expect(within(sheet).getByText('Matches')).toBeTruthy()
    expect(close).not.toHaveBeenCalled()
  })

  it('does not confirm on a day it couldn’t read again', async () => {
    renderDept(<EndOfDay />)
    await count('5000')
    commerceApi.currentShift = async () => lost
    press()
    expect(await screen.findByText(/couldn’t be checked/)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText('Cash counted')).toHaveProperty('value', '5000')
  })

  it('reads it after a refusal: a sale made as Close day was pressed is said with the new amount, and marks the note', async () => {
    commerceApi.closeShift = async () => { now = day(520000); return refused('VALIDATION_FAILED', 'x', 400, 'note') }
    renderDept(<EndOfDay />)
    await count('5000')
    press()
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
    expect(await screen.findByText(/The day changed/)).toBeTruthy()
    expect(screen.getAllByText(/₦5,200\.00/).length).toBeGreaterThan(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText(/^Note/).getAttribute('aria-invalid')).toBe('true')
  })

  it('finishes a close whose answer was lost: the day is closed already, so the same request is asked for its answer', async () => {
    const closed = day(500000, { closedAt: '2026-11-26T18:00:00Z', countedCashKobo: 500000, differenceKobo: 0 })
    const close = vi.fn().mockImplementationOnce(async () => { now = null; return lost }).mockImplementationOnce(async () => ok(closed))
    commerceApi.closeShift = close
    renderDept(<EndOfDay />)
    await count('5000')
    press()
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
    expect(await screen.findByText('Day closed')).toBeTruthy()
    expect(close).toHaveBeenCalledTimes(2)
    expect(close.mock.calls[1]).toEqual(close.mock.calls[0])
  })

  it('sends a corrected count with its own key after a lost answer, never the old key with other figures', async () => {
    const close = vi.fn(async (..._args: unknown[]) => lost)
    commerceApi.closeShift = close
    renderDept(<EndOfDay />)
    await count('5000')
    press()
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
    expect(await screen.findByText(/still open/)).toBeTruthy()
    await count('4900')
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: 'Change given twice' } })
    press()
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
    await waitFor(() => expect(close).toHaveBeenCalledTimes(2))
    expect(close.mock.calls[1]![5]).not.toBe(close.mock.calls[0]![5])
  })

  it('says someone else closed the day, when it is gone', async () => {
    renderDept(<EndOfDay />)
    await count('5000')
    now = null
    await comeBack()
    expect(await screen.findByText(/This day was closed/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open day' })).toBeTruthy()
  })

  it('takes a return to the tab as it shows what changed, never as it was before: the close is still this person’s', async () => {
    const closed = day(500000, { closedAt: '2026-11-26T18:00:00Z', countedCashKobo: 500000, differenceKobo: 0 })
    commerceApi.closeShift = async () => { now = null; return ok(closed) }
    renderDept(<EndOfDay />)
    await count('5000')
    press()
    const sheet = await screen.findByRole('dialog')
    const read = vi.fn(async () => ok(now))
    commerceApi.currentShift = read
    // The window takes focus in the same turn as the closed day appears.
    let back = false
    const watch = new MutationObserver(() => {
      if (back || !screen.queryByText('Day closed')) return
      back = true
      window.dispatchEvent(new Event('focus'))
    })
    watch.observe(document.body, { childList: true, subtree: true })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close day' }))
    await waitFor(() => expect(back).toBe(true))
    watch.disconnect()
    await waitFor(() => expect(read).toHaveBeenCalled())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(screen.getByText('Day closed')).toBeTruthy()
    expect(screen.queryByText(/This day was closed/)).toBeNull()
  })

  it('goes to the day already open when opening one is refused', async () => {
    now = null
    commerceApi.openShift = async () => { now = day(500000); return refused('SHIFT_ALREADY_OPEN', 'A day is already open here.') }
    renderDept(<EndOfDay />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open day' }))
    expect(await screen.findByLabelText('Cash counted')).toBeTruthy()
  })
})
