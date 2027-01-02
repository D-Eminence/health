import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fallbackMessageForStatus, HidApiError, PLAIN } from '@hid/http'
import type { PharmacyWorkItem } from '../../../../staff/api'
import { Pharmacy } from '../../../../ehr-blue/departments/pharmacy/Pharmacy'
import { MODULE_NOT_IN_SERVICE } from '../../../../ehr-blue/departments/parts/errors'
import { FIELDS_REFUSED } from '../../../../staff/fieldProblem'
import { DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { SAID_TRY_SHORTLY, SAID_UNAVAILABLE } from '../../../said'
import {
  accepted, ALL, AMOXICILLIN, cardOf, confirmPatient, CREATE, deferred, DISPENSING_READ, dispensed, expectNoFullPatientIds, fillDispensing,
  METFORMIN, nowDispensed, otherActions, pickCard, PRESCRIPTIONS, pressDispense, READ, recorded, recordStatus, refusal, REVERSE,
  reversed, row, SALBUTAMOL, showTab, tick, Where,
} from './fixtures'

/**
 * Dispensing and reversing from a prescription's picking view (the owner's redesign: a checklist ticked at the shelf,
 * the quantity and label, one Dispense confirmed against the patient, then a done state with Next prescription; reversing
 * set apart under Other actions, also confirmed), on today's checks, requests and refusals (staff/routes/Operations.tsx
 * PharmacyAction): the reason of 8 characters, a positive quantity and a unit, the dispensing read again before it is
 * reversed at its current version, Pharmacy refusing work whose prescription changed, and each refusal said in plain words,
 * never the server's.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
const api = vi.hoisted(() => ({ pharmacyWorkItems: vi.fn(), dispense: vi.fn(), dispensing: vi.fn(), reverseDispensing: vi.fn() }))
const strays = vi.hoisted(() => new Set<string>())

const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
vi.mock('../../../../staff/api', () => ({
  staffApi: new Proxy(api, { get(target, key) {
    if (typeof key === 'string' && !(key in target)) strays.add(key)
    return target[key as keyof typeof target]
  } }),
  orderRoutesApi: {},
}))

const ACCESS_DENIED = 'Pharmacy access is not authorized'
const WORK_ITEM_VERSION_CONFLICT = 'Dispensing must bind to the exact accepted work-item version'
const DISPENSING_VERSION_CONFLICT = 'Reversal must bind to the exact dispensing version'
const REASON = 'Full course dispensed at counter'
/** What a failed dispensing or reversal says, as today's portal does: never the server's words. */
const ACTION_FAILED = 'Pharmacy action could not be recorded.'
/** The blue design's line under a failure, dropped for classic's words (parity row 11b): never shown. */
const RETRY_LINE = 'Fix what’s marked, or try again with the same button. Nothing is saved until it says so.'
/** Classic's words for a prescription changed meanwhile (errorText: the words every page shares for a conflict). */
const CHANGED = PLAIN.changed
/**
 * Classic's words for a dispensing or reversal refused for the role (errorText: the words every page shares for no access
 * at a facility), never a sentence of the blue page's own (parity row 11b).
 */
const NO_ACCESS = PLAIN.noAccessFacility
/** The blue page's own sentences for three failures, dropped for classic's words (parity row 11b): never shown. */
const BLUE_ONLY = [/Your role at this facility doesn’t include/, /already recorded as dispensed/, /took too long to answer/]
/** A cream prescribed with no dose and no unit, as classic and the EHR allow; accepted after Amoxicillin. */
const CREAM: PharmacyWorkItem = { ...accepted, id: 'f6a7b8c9-work-item-6', acceptedAt: '2026-10-08T10:00:00.000Z',
  medication: { display: 'Hydrocortisone 1% cream' }, doseQuantity: null, doseUnit: null, routeCode: 'topical',
  frequency: 'Twice daily', instructions: 'Apply thinly to the rash' }

/**
 * A failure as the HTTP client builds it from the server's answer: its message is the client's own plain sentence for
 * the status, and the server's words are kept in `detail`, which no screen shows.
 */
function serverError(status: number, code: string, detail: string, details?: unknown) {
  return new HidApiError(status, fallbackMessageForStatus(status), { code, detail, details })
}

function working(permissions: string[]) {
  session.facility = fakeFacility(permissions, { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['pharmacist'] })
}

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  vi.resetAllMocks()
  strays.clear()
  working([READ, CREATE])
  api.pharmacyWorkItems.mockResolvedValue({ items: [accepted, dispensed, reversed] })
  api.dispense.mockResolvedValue({ id: 'dispensing-new' })
  api.dispensing.mockResolvedValue({ id: 'dispensing-2', version: 5 })
  api.reverseDispensing.mockResolvedValue({ id: 'reversal-1' })
})
afterEach(() => { expect([...strays]).toEqual([]) })

/** Opens a prescription from the queue's All tab. */
async function openRecord(name: string) {
  renderDept(<><Pharmacy /><Where /></>, { route: PRESCRIPTIONS })
  await screen.findByRole('button', { name: cardOf(AMOXICILLIN), hidden: true }).catch(() => undefined)
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading prescriptions' })).toBeNull())
  showTab('All')
  fireEvent.click(await screen.findByRole('button', { name: cardOf(name) }))
}

/** Ticks the checklist, fills the picking view and presses Dispense; the confirm sheet then asks. */
function dispenseWith(values: { quantity?: string; unit?: string; reason?: string }) {
  tick()
  const form = fillDispensing(values)
  pressDispense()
  return form
}

/** Gives Reverse dispensing its reason and sends it (the confirm sheet then asks). */
function reverse(reason: string) {
  const form = screen.getByRole('form', { name: 'Reverse dispensing' })
  fireEvent.change(within(form).getByRole('textbox', { name: 'Reversal reason' }), { target: { value: reason } })
  fireEvent.click(within(form).getByRole('button', { name: 'Reverse dispensing' }))
  return form
}

const back = () => screen.getByRole('button', { name: 'Back to prescriptions' })

describe('the picking view', () => {
  it('leads with the drug, a checklist, the quantity and the label in plain words', async () => {
    await openRecord(AMOXICILLIN)
    const pick = pickCard()
    const checklist = within(pick).getByRole('group', { name: 'Checklist' })
    expect(within(checklist).getAllByRole('checkbox').map(box => box.closest('label')?.textContent)).toEqual([
      `Picked ${AMOXICILLIN}: the right medicine and strength`, 'Counted the quantity to hand over', 'Label written and checked with the patient'])
    expect(within(checklist).getAllByRole('checkbox').every(box => !(box as HTMLInputElement).checked)).toBe(true)
    expect(within(pick).getByText('On the label').nextElementSibling?.textContent).toBe('Take 1 capsule by mouth Three times daily. Take with food.\nFinish the course.')
    const form = screen.getByRole('form', { name: 'Dispense' })
    const quantity = within(form).getByRole('textbox', { name: 'Quantity to hand over' }) as HTMLInputElement
    expect(quantity.value).toBe('')
    expect(document.getElementById(quantity.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe('The whole amount. Part of a dispensing can’t be recorded.')
    expect((within(form).getByRole('textbox', { name: 'Unit' }) as HTMLInputElement).value).toBe('capsule')
    expect((within(form).getByRole('textbox', { name: 'Reason' }) as HTMLTextAreaElement).value).toBe('')
    expect(within(form).getByRole('button', { name: 'Dispense' }).getAttribute('type')).toBe('submit')
    // A form on this facility's own work does not name the patient to check.
    expect(form.textContent).not.toMatch(/Check that the person/)
  })

  it('says a dose that is missing on the label, and has the prescriber confirm it', async () => {
    working(ALL)
    api.pharmacyWorkItems.mockResolvedValue({ items: [{ ...accepted, frequency: null }] })
    await openRecord(AMOXICILLIN)
    expect(within(pickCard()).getByText(/^Can’t dispense: dose missing\. Ask the prescriber/)).toBeTruthy()
    expect(within(pickCard()).getByText('Dose and how often confirmed with the prescriber')).toBeTruthy()
  })

  it('labels a prescription saved with no dose and no unit from its route, how often and instructions', async () => {
    api.pharmacyWorkItems.mockResolvedValue({ items: [accepted, CREAM] })
    await openRecord(CREAM.medication.display)
    expect(within(pickCard()).getByText('On the label').nextElementSibling?.textContent).toBe('Apply on the skin Twice daily. Apply thinly to the rash.')
    expect(within(pickCard()).queryByText(/Can’t dispense/)).toBeNull()
    expect(within(pickCard()).getByText('Label written and checked with the patient')).toBeTruthy()
  })

  it('refuses until every step is ticked, at the checklist with focus on the first left, and sends nothing', async () => {
    await openRecord(AMOXICILLIN)
    tick(2)
    fillDispensing({ quantity: '21' })
    pressDispense()
    const checklist = within(pickCard()).getByRole('group', { name: 'Checklist' })
    expect(document.getElementById(checklist.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Tick each step once it’s done.')
    await waitFor(() => expect(document.activeElement).toBe(within(checklist).getAllByRole('checkbox')[2]))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.dispense).not.toHaveBeenCalled()
  })
})

/**
 * The reason kept in the record is the pharmacist's own (parity report 3.1 #11): the box starts empty, as today's
 * portal has it, so the audit never holds a stock phrase nobody typed.
 */
describe('the dispensing reason', () => {
  it('starts empty, with a hint that asks for the pharmacist’s own words', async () => {
    await openRecord(AMOXICILLIN)
    const reason = within(screen.getByRole('form', { name: 'Dispense' })).getByRole('textbox', { name: 'Reason' }) as HTMLTextAreaElement
    expect(reason.value).toBe('')
    expect(reason.defaultValue).toBe('')
    expect(document.getElementById(reason.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe('In your own words, at least 8 characters. It’s kept in the record.')
    expect(screen.queryByText(/Dispensed as prescribed/)).toBeNull()
  })

  it('blocks Dispense until at least 8 characters are typed, then sends what was typed', async () => {
    await openRecord(AMOXICILLIN)
    // Nothing typed: the checklist and quantity are done, but the reason is refused at its field.
    const form = dispenseWith({ quantity: '21' })
    const reason = within(form).getByRole('textbox', { name: 'Reason' })
    expect(refusal(reason)).toBe('Enter a reason of at least 8 characters.')
    await waitFor(() => expect(document.activeElement).toBe(reason))
    expect(screen.queryByRole('dialog')).toBeNull()
    // Seven characters are still too few.
    fillDispensing({ reason: 'Counted' })
    pressDispense()
    expect(refusal(reason)).toBe('Enter a reason of at least 8 characters.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.dispense).not.toHaveBeenCalled()
    fillDispensing({ reason: 'Two strips handed over at the counter' })
    pressDispense()
    await confirmPatient('Dispense')
    expect(api.dispense).toHaveBeenCalledTimes(1)
    expect(api.dispense).toHaveBeenCalledWith(DEMO_PHARMACY_ID, accepted, 21, 'capsule', 'Two strips handed over at the counter')
    await waitFor(() => expect(recorded()).toBe('Dispensing recorded.'))
  })

  // Classic's words (Operations.tsx PharmacyAction, errorText): the words every page shares for the status, else
  // "Pharmacy action could not be recorded.", with no retry line (parity row 11b).
  it.each([
    ['the server’s own words', serverError(500, 'INTERNAL_ERROR', 'Dispensing store write failed on replica 3'),
      ['Dispensing store write failed', 'INTERNAL_ERROR'], PLAIN.unavailable],
    ['the fields a 400 refused', serverError(400, 'VALIDATION_FAILED', 'Request validation failed',
      [{ field: 'quantityUnit', messages: ['quantityUnit must be shorter than or equal to 80 characters'] }]),
    ['Request validation failed', 'VALIDATION_FAILED', 'Quantity unit', 'quantityUnit'], FIELDS_REFUSED],
    ['too many tries', serverError(429, 'RATE_LIMITED', 'Rate limit exceeded for bucket pharmacy'), ['Rate limit exceeded', 'RATE_LIMITED'], PLAIN.tooMany],
    ['a raw error’s words', new Error('Failed to fetch'), ['Failed to fetch'], ACTION_FAILED],
    ['no message at all', { status: 0 }, [], ACTION_FAILED],
  ])('says classic’s words for a failure with %s, never the server’s words', async (_case, caught, unsaid, text) => {
    api.dispense.mockRejectedValueOnce(caught)
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    expect((await within(form).findByRole('alert')).textContent).toBe(text)
    expect(within(form).queryByText(RETRY_LINE)).toBeNull()
    for (const words of unsaid) expect(document.body.textContent).not.toContain(words)
  })
})

describe('Dispense', () => {
  it('asks to confirm the patient, records the dispensing with the quantity, unit and trimmed reason, then reads the list again', async () => {
    const recording = deferred<unknown>()
    api.dispense.mockReturnValueOnce(recording.promise)
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted] }).mockResolvedValueOnce({ items: [nowDispensed] })
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', reason: '  Full seven-day course dispensed at the counter  ' })
    // Nothing is sent before the patient is confirmed.
    const sheet = await screen.findByRole('dialog', { name: 'Confirm the patient' })
    expect(api.dispense).not.toHaveBeenCalled()
    expect(within(sheet).getByRole('region', { name: 'Patient: Patient (name not shown)' })).toBeTruthy()
    expect(within(sheet).getByText(`Dispense 21 capsule of ${AMOXICILLIN} to Patient (name not shown)?`)).toBeTruthy()
    expect(within(sheet).getByText('If this was a mistake, you can reverse the dispensing afterwards.')).toBeTruthy()
    await confirmPatient('Dispense')
    expect(api.dispense).toHaveBeenCalledTimes(1)
    expect(api.dispense).toHaveBeenCalledWith(DEMO_PHARMACY_ID, accepted, 21, 'capsule', 'Full seven-day course dispensed at the counter')
    const busy = within(form).getByRole('button', { name: 'Saving…' })
    expect(busy.getAttribute('aria-disabled')).toBe('true')
    expect(busy.getAttribute('aria-busy')).toBe('true')
    expect(busy.hasAttribute('disabled')).toBe(false)
    // A second press while it is sent does nothing.
    fireEvent.click(busy)
    expect(api.dispense).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()

    await act(async () => { recording.resolve({ id: 'dispensing-9' }) })
    await waitFor(() => expect(recorded()).toBe('Dispensing recorded.'))
    // The done state: what was handed to whom, with focus on it.
    const done = await screen.findByRole('heading', { name: 'Dispensed' })
    const handed = done.nextElementSibling as HTMLElement
    // The quantity and its unit are drawn apart (kasuwa Value), then what and to whom.
    expect([within(handed).getByText('21').textContent, within(handed).getByText('capsule').textContent]).toEqual(['21', 'capsule'])
    expect(handed.textContent).toMatch(new RegExp(`of ${AMOXICILLIN} handed to Patient \\(name not shown\\)\\.$`))
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(done))
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(2)
    expect(api.pharmacyWorkItems).toHaveBeenLastCalledWith(DEMO_PHARMACY_ID)
    expect(api.dispensing).not.toHaveBeenCalled()
    expect(api.reverseDispensing).not.toHaveBeenCalled()
    expectNoFullPatientIds()
  })

  it('sends nothing when the patient is not confirmed, and keeps the form', async () => {
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Cancel')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.dispense).not.toHaveBeenCalled()
    expect(screen.getByRole('form', { name: 'Dispense' })).toBeTruthy()
    expect(recorded()).toBe('')
  })

  it('offers the next prescription waiting from the done state', async () => {
    const second = { ...accepted, id: 'e1f2a3b4-work-item-5', acceptedAt: '2026-10-08T10:00:00.000Z', medication: { display: 'Ibuprofen 400 mg tablet' } }
    api.pharmacyWorkItems.mockResolvedValue({ items: [accepted, second] })
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await screen.findByRole('heading', { name: 'Dispensed' })
    expect(screen.getByText('Next: Ibuprofen 400 mg tablet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next prescription' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Ibuprofen 400 mg tablet' })).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe(`${PRESCRIPTIONS}/${second.id}`)
    await waitFor(() => expect(document.activeElement?.id).toBe(`pharmacy-${second.id}-title`))
  })

  it('offers a prescription saved with no dose and no unit as the next one', async () => {
    api.pharmacyWorkItems.mockResolvedValue({ items: [accepted, CREAM] })
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await screen.findByRole('heading', { name: 'Dispensed' })
    expect(screen.getByText(`Next: ${CREAM.medication.display}`)).toBeTruthy()
  })

  it('records the unit the pharmacist enters instead of the prescribed one', async () => {
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '1.5', unit: ' blister pack ', reason: 'Dispensed in original blister packs' })
    await confirmPatient('Dispense')
    expect(api.dispense).toHaveBeenCalledWith(DEMO_PHARMACY_ID, accepted, 1.5, 'blister pack', 'Dispensed in original blister packs')
    await waitFor(() => expect(recorded()).toBe('Dispensing recorded.'))
  })

  it('refuses a reason under 8 characters at its field, with focus there, and sends nothing', async () => {
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', reason: '  Counter  ' })
    const reason = within(form).getByRole('textbox', { name: 'Reason' })
    expect(refusal(reason)).toBe('Enter a reason of at least 8 characters.')
    await waitFor(() => expect(document.activeElement).toBe(reason))
    expect(recorded()).toBe('')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.dispense).not.toHaveBeenCalled()
  })

  it('checks the reason before the quantity, as today', async () => {
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '0', reason: 'short' })
    expect(refusal(within(form).getByRole('textbox', { name: 'Reason' }))).toBe('Enter a reason of at least 8 characters.')
    expect(refusal(within(form).getByRole('textbox', { name: 'Quantity to hand over' }))).toBeNull()
  })

  it('accepts a reason of exactly 8 characters once trimmed', async () => {
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: '  Complete  ' })
    await confirmPatient('Dispense')
    expect(api.dispense).toHaveBeenCalledWith(DEMO_PHARMACY_ID, accepted, 21, 'capsule', 'Complete')
    await waitFor(() => expect(recorded()).toBe('Dispensing recorded.'))
  })

  it.each([['', 'Enter a positive quantity and unit.'], ['0', 'Enter a number above 0.'], ['-2', 'Enter a number above 0.'],
    ['1,250', 'Use a point for decimals, like 2.5, and no comma for thousands, like 1000.'],
    ['1 250', 'Enter the number without spaces, like 1000.'], ['2½', 'Write a half as 0.5.'], ['1/2', 'Write a half as 0.5.'],
    ['21 capsules', 'Enter only the number here. The unit goes in its own box.'], ['2.55555', 'Enter at most 4 decimal places.'],
  ])('refuses a quantity of “%s” at its field and sends nothing', async (quantity, said) => {
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity, reason: REASON })
    const control = within(form).getByRole('textbox', { name: 'Quantity to hand over' })
    expect(refusal(control)).toBe(said)
    expect((control as HTMLInputElement).value).toBe(quantity)
    // Still described by its hint as well.
    expect(control.getAttribute('aria-describedby')).toContain(`pharmacy-quantity-${accepted.id}-hint`)
    await waitFor(() => expect(document.activeElement).toBe(control))
    expect(api.dispense).not.toHaveBeenCalled()
  })

  // A scanner types into the field that has the focus; the record keeps at most 99,999,999.9999.
  it.each(['5012345678900', '100000000'])('refuses a quantity of %s, too large to be one, at its field', async quantity => {
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity, reason: REASON })
    const control = within(form).getByRole('textbox', { name: 'Quantity to hand over' })
    expect(refusal(control)).toBe('This quantity is too large. Check that a barcode wasn’t scanned into this field.')
    await waitFor(() => expect(document.activeElement).toBe(control))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.dispense).not.toHaveBeenCalled()
  })

  it('hands over 2.5 where 2,5 was typed', async () => {
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '2,5', unit: 'ml', reason: REASON })
    await confirmPatient('Dispense')
    expect(api.dispense).toHaveBeenCalledWith(DEMO_PHARMACY_ID, accepted, 2.5, 'ml', REASON)
  })

  it('refuses a blank unit at its field and sends nothing', async () => {
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', unit: '   ', reason: REASON })
    expect(refusal(within(form).getByRole('textbox', { name: 'Unit' }))).toBe('Enter a positive quantity and unit.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.dispense).not.toHaveBeenCalled()
  })

  it('clears a field’s refusal once the form is sent again', async () => {
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', reason: 'short' })
    expect(refusal(within(form).getByRole('textbox', { name: 'Reason' }))).not.toBeNull()
    fillDispensing({ reason: REASON })
    pressDispense()
    expect(refusal(within(form).getByRole('textbox', { name: 'Reason' }))).toBeNull()
    await confirmPatient('Dispense')
    await waitFor(() => expect(recorded()).toBe('Dispensing recorded.'))
  })

  it.each([
    // Classic's words (Operations.tsx PharmacyAction, errorText), not the blue page's own (parity row 11b).
    [403, 'PHARMACY_ACCESS_DENIED', ACCESS_DENIED, NO_ACCESS],
    [409, 'PHARMACY_WORK_ITEM_ALREADY_DISPENSED', 'A full dispensing is already recorded for this work item; partial dispensing is not supported',
      ACTION_FAILED],
    [412, 'PHARMACY_WORK_ITEM_VERSION_CONFLICT', WORK_ITEM_VERSION_CONFLICT, CHANGED],
  ])('says a %i refusal in plain words, with no retry line, and keeps the form', async (status, code, detail, text) => {
    api.dispense.mockRejectedValueOnce(serverError(status, code, detail))
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    expect((await within(form).findByRole('alert')).textContent).toBe(text)
    expect(document.body.textContent).not.toContain(detail)
    expect(document.body.textContent).not.toContain(code)
    expect(within(form).queryByText(RETRY_LINE)).toBeNull()
    expect(recorded()).toBe('')
    expect(recordStatus()).toBe('To dispense')
    expect(within(form).getByRole('button', { name: 'Dispense' }).getAttribute('aria-disabled')).toBeNull()
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(1)
    expectNoFullPatientIds()
  })

  it.each([
    ['work paused between facilities', serverError(423, 'CROSS_FACILITY_ORDERS_UNAVAILABLE', 'Paused'),
      'Health ID has paused work on orders from other facilities. Try again later.'],
    ['a closed order', serverError(409, 'ORDER_ROUTE_CLOSED', 'Closed'),
      'This order from another facility is closed: it was cancelled, or its time for work has ended, so nothing more can be recorded on it. Refresh the list.'],
    ['a workspace not in service', serverError(404, 'API_ROUTE_NOT_FOUND', 'Route not found'), MODULE_NOT_IN_SERVICE],
    ['a fault between services', serverError(503, 'PHARMACY_SERVICE_AUTH_UNAVAILABLE', 'Upstream workload identity refused'), SAID_TRY_SHORTLY],
    // The HTTP client's own failures, built as it builds them: classic's words for no connection.
    ['no connection', new HidApiError(0, PLAIN.network, { code: 'NETWORK_ERROR' }), PLAIN.network],
    // Classic's words for no answer in time (parity row 11b).
    ['no answer in time', new HidApiError(408, fallbackMessageForStatus(408), { code: 'REQUEST_TIMEOUT' }), PLAIN.timeout],
    ['an ended session', serverError(401, 'AUTHENTICATION_REQUIRED', 'Session revoked by policy'), PLAIN.signedOut],
  ])('says a failure with %s plainly, with no retry line', async (_case, caught, text) => {
    api.dispense.mockRejectedValueOnce(caught)
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    expect((await within(form).findByRole('alert')).textContent).toBe(text)
    expect(within(form).queryByText(RETRY_LINE)).toBeNull()
    // Never the server's words or the code, nor the client's sentence for the status where the page has its own.
    if (caught.detail !== null) expect(document.body.textContent).not.toContain(caught.detail)
    if (caught.message !== text) expect(document.body.textContent).not.toContain(caught.message)
    expect(document.body.textContent).not.toContain(caught.code)
  })

  it('marks work whose prescription changed as not dispensable, and offers no dispensing for it', async () => {
    api.dispense.mockRejectedValueOnce(serverError(409, 'PHARMACY_PRESCRIPTION_NOT_DISPENSABLE',
      'The EHR prescription for this work item is no longer active at the version Pharmacy accepted; nothing was dispensed'))
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    const said = await screen.findByRole('alert')
    expect(said.textContent).toBe('Not dispensableThis prescription is no longer active as Pharmacy received it, or it could not be checked. '
      + 'A new prescription and handoff are needed.')
    expect(recordStatus()).toBe('Not dispensable')
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Dispense' })).toBeNull()
    expect(recorded()).toBe('')
    await waitFor(() => expect(document.activeElement?.id).toBe(`pharmacy-${accepted.id}-title`))
    // The list says so too, while the work stays listed; other work is unchanged.
    fireEvent.click(back())
    showTab('All')
    expect(within(row(AMOXICILLIN)).getByText('Not dispensable')).toBeTruthy()
    expect(within(row(METFORMIN)).getByText('Dispensed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: cardOf(AMOXICILLIN) }))
    expect(recordStatus()).toBe('Not dispensable')
    expect(screen.getByRole('alert').textContent).toMatch(/^Not dispensable/)
  })

  it('forgets that work was not dispensable once it has left the list, as today', async () => {
    api.dispense.mockRejectedValueOnce(serverError(409, 'PHARMACY_PRESCRIPTION_NOT_DISPENSABLE', 'No'))
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted, dispensed] }).mockResolvedValueOnce({ items: [dispensed] })
      .mockResolvedValueOnce({ items: [accepted, dispensed] })
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await screen.findByRole('alert')
    fireEvent.click(back())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh work' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: cardOf(AMOXICILLIN) })).toBeNull())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh work' }).getAttribute('aria-busy')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh work' }))
    await screen.findByRole('button', { name: cardOf(AMOXICILLIN) })
    expect(within(row(AMOXICILLIN)).getByText('To dispense')).toBeTruthy()
  })

  it('dispenses against the work item as read again after a version conflict', async () => {
    const refreshed: PharmacyWorkItem = { ...accepted, version: 4 }
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted] }).mockResolvedValueOnce({ items: [refreshed] })
      .mockResolvedValueOnce({ items: [{ ...refreshed, version: 5, dispensing: { id: 'dispensing-9', reversed: false } }] })
    api.dispense.mockRejectedValueOnce(serverError(412, 'PHARMACY_WORK_ITEM_VERSION_CONFLICT', WORK_ITEM_VERSION_CONFLICT))
      .mockResolvedValueOnce({ id: 'dispensing-9' })
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    expect((await within(form).findByRole('alert')).textContent).toBe(CHANGED)
    expect(within(form).queryByText(RETRY_LINE)).toBeNull()
    // The picking view has no refresh of its own: back to the queue, read it again, and open the prescription again.
    fireEvent.click(back())
    const refresh = screen.getByRole('button', { name: 'Refresh work' })
    fireEvent.click(refresh)
    await waitFor(() => expect(refresh.getAttribute('aria-busy')).toBeNull())
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: cardOf(AMOXICILLIN) }))
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await waitFor(() => expect(recorded()).toBe('Dispensing recorded.'))
    expect(api.dispense).toHaveBeenNthCalledWith(1, DEMO_PHARMACY_ID, accepted, 21, 'capsule', REASON)
    expect(api.dispense).toHaveBeenNthCalledWith(2, DEMO_PHARMACY_ID, refreshed, 21, 'capsule', REASON)
  })

  it('keeps what was recorded when the read after it fails, and says the list may be out of date', async () => {
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted] })
      .mockRejectedValueOnce(serverError(503, 'PHARMACY_SERVICE_UNAVAILABLE', 'Pharmacy work is temporarily unavailable.'))
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await waitFor(() => expect(recorded()).toBe('Dispensing recorded.'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).not.toContain('Couldn’t refresh prescriptions')
    expect(alert.textContent).toContain(`${SAID_UNAVAILABLE} What is shown may be out of date.`)
    expect(document.body.textContent).not.toContain('Pharmacy work is temporarily unavailable.')
    expect(document.body.textContent).not.toContain('PHARMACY_SERVICE_UNAVAILABLE')
    expect(screen.getByRole('heading', { name: 'Dispensed' })).toBeTruthy()
    expect(api.dispense).toHaveBeenCalledTimes(1)
  })

  it('does not let an older, slower read overwrite the list read after a dispensing', async () => {
    const slow = deferred<{ items: PharmacyWorkItem[] }>()
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted] }).mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ items: [nowDispensed] })
    renderDept(<><Pharmacy /><Where /></>, { route: PRESCRIPTIONS })
    await screen.findByRole('button', { name: cardOf(AMOXICILLIN) })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh work' }))
    fireEvent.click(screen.getByRole('button', { name: cardOf(AMOXICILLIN) }))
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await waitFor(() => expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(3))
    await screen.findByRole('heading', { name: 'Dispensed' })
    await act(async () => { slow.resolve({ items: [accepted] }) })
    fireEvent.click(back())
    showTab('All')
    expect(within(row(AMOXICILLIN)).getByText('Dispensed')).toBeTruthy()
  })

  it('is not offered without pharmacy.dispensing.create', async () => {
    working([READ, DISPENSING_READ, REVERSE])
    await openRecord(AMOXICILLIN)
    expect(screen.queryByRole('form', { name: 'Dispense' })).toBeNull()
    expect(screen.getByText('You can’t dispense here')).toBeTruthy()
    expect(screen.getByText('Your role can see prescriptions but not dispense them. Ask a pharmacist.')).toBeTruthy()
  })
})

describe('Reverse dispensing', () => {
  beforeEach(() => { working([READ, DISPENSING_READ, REVERSE]) })

  it('is offered only on a dispensing still in effect, under Other actions, as classic’s form with no button to open it', async () => {
    await openRecord(METFORMIN)
    // Classic's inline form (Operations.tsx PharmacyAction; parity 3.3-70): its reason and its one button, nothing to open first.
    const form = within(otherActions()).getByRole('form', { name: 'Reverse dispensing' })
    expect(within(form).getByRole('textbox', { name: 'Reversal reason' })).toBeTruthy()
    expect(within(otherActions()).getAllByRole('button').map(button => button.textContent)).toEqual(['Reverse dispensing'])
    expect(within(otherActions()).queryByRole('button', { expanded: false })).toBeNull()
    fireEvent.click(back())
    for (const name of [AMOXICILLIN, SALBUTAMOL]) {
      fireEvent.click(screen.getByRole('button', { name: cardOf(name) }))
      expect(screen.queryByRole('button', { name: 'Reverse dispensing' })).toBeNull()
      fireEvent.click(back())
    }
  })

  it('asks to confirm, reads the dispensing again, reverses it at its current version, then reads the list again', async () => {
    const reversing = deferred<unknown>()
    api.reverseDispensing.mockReturnValueOnce(reversing.promise)
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [dispensed] })
      .mockResolvedValueOnce({ items: [{ ...dispensed, version: 8, dispensing: { id: 'dispensing-2', reversed: true } }] })
    await openRecord(METFORMIN)
    const form = reverse('  Medication returned unopened by the patient  ')
    const sheet = await screen.findByRole('dialog', { name: 'Confirm the patient' })
    expect(within(sheet).getByText(`Reverse the dispensing of ${METFORMIN} for Patient (name not shown)?`)).toBeTruthy()
    // A reversal corrects the record only: no stock goes back unless the pharmacist counts it back.
    expect(within(sheet).getByText(/The stock count does not change: if the medicine came back to the shelf, correct the count on the Stock page\./)).toBeTruthy()
    expect(api.dispensing).not.toHaveBeenCalled()
    await confirmPatient('Reverse dispensing')
    await waitFor(() => expect(api.reverseDispensing).toHaveBeenCalledTimes(1))
    expect(api.dispensing).toHaveBeenCalledWith(DEMO_PHARMACY_ID, 'dispensing-2')
    expect(api.reverseDispensing).toHaveBeenCalledWith(DEMO_PHARMACY_ID, 'dispensing-2', 5, 'Medication returned unopened by the patient')
    expect(api.dispensing.mock.invocationCallOrder[0]).toBeLessThan(api.reverseDispensing.mock.invocationCallOrder[0] ?? -1)
    // Classic's busy word (Operations.tsx PharmacyAction; parity row 3.3-70).
    expect(within(form).getByRole('button', { name: 'Recording…' }).getAttribute('aria-busy')).toBe('true')
    await act(async () => { reversing.resolve({ id: 'reversal-1' }) })
    await waitFor(() => expect(recorded()).toBe('Dispensing reversal recorded.'))
    await waitFor(() => expect(recordStatus()).toBe('Reversed'))
    expect(screen.queryByRole('button', { name: 'Reverse dispensing' })).toBeNull()
    await waitFor(() => expect(document.activeElement?.id).toBe(`pharmacy-${dispensed.id}-title`))
    expect(api.dispense).not.toHaveBeenCalled()
  })

  it('sends nothing when the reversal is not confirmed', async () => {
    await openRecord(METFORMIN)
    reverse('Medication returned unopened by the patient')
    await confirmPatient('Cancel')
    expect(api.dispensing).not.toHaveBeenCalled()
    expect(api.reverseDispensing).not.toHaveBeenCalled()
    expect(screen.getByRole('form', { name: 'Reverse dispensing' })).toBeTruthy()
  })

  it('reads the dispensing on every try, so a retry after a version conflict uses its newer version', async () => {
    const reason = 'Medication returned unopened by the patient'
    api.dispensing.mockResolvedValueOnce({ id: 'dispensing-2', version: 5 }).mockResolvedValueOnce({ id: 'dispensing-2', version: 6 })
    api.reverseDispensing.mockRejectedValueOnce(serverError(412, 'PHARMACY_DISPENSING_VERSION_CONFLICT', DISPENSING_VERSION_CONFLICT))
      .mockResolvedValueOnce({ id: 'reversal-1' })
    await openRecord(METFORMIN)
    const form = reverse(reason)
    await confirmPatient('Reverse dispensing')
    expect((await within(form).findByRole('alert')).textContent).toBe(CHANGED)
    expect(document.body.textContent).not.toContain(DISPENSING_VERSION_CONFLICT)
    expect(document.body.textContent).not.toContain('PHARMACY_DISPENSING_VERSION_CONFLICT')
    expect(within(form).queryByText(RETRY_LINE)).toBeNull()
    fireEvent.click(within(form).getByRole('button', { name: 'Reverse dispensing' }))
    await confirmPatient('Reverse dispensing')
    await waitFor(() => expect(recorded()).toBe('Dispensing reversal recorded.'))
    expect(api.reverseDispensing).toHaveBeenNthCalledWith(1, DEMO_PHARMACY_ID, 'dispensing-2', 5, reason)
    expect(api.reverseDispensing).toHaveBeenNthCalledWith(2, DEMO_PHARMACY_ID, 'dispensing-2', 6, reason)
  })

  it('refuses a reason under 8 characters at its field and reads nothing', async () => {
    await openRecord(METFORMIN)
    const form = reverse('   Recall   ')
    expect(refusal(within(form).getByRole('textbox', { name: 'Reversal reason' }))).toBe('Enter a reason of at least 8 characters.')
    // Classic's field (Operations.tsx PharmacyAction): "Reversal reason", with no hint of the blue page's own (parity row 3.3-70).
    expect(within(form).queryByText('Why the dispensing is being reversed, for the record.')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.dispensing).not.toHaveBeenCalled()
    expect(api.reverseDispensing).not.toHaveBeenCalled()
  })

  it.each([
    [403, 'PHARMACY_ACCESS_DENIED', ACCESS_DENIED, NO_ACCESS],
    [404, 'PHARMACY_DISPENSING_NOT_FOUND', 'Dispensing was not found', PLAIN.notFound],
  ])('does not reverse when the dispensing can’t be read (%i)', async (status, code, detail, text) => {
    api.dispensing.mockRejectedValueOnce(serverError(status, code, detail))
    await openRecord(METFORMIN)
    const form = reverse('Medication returned unopened by the patient')
    await confirmPatient('Reverse dispensing')
    expect((await within(form).findByRole('alert')).textContent).toBe(text)
    expect(document.body.textContent).not.toContain(detail)
    expect(document.body.textContent).not.toContain(code)
    expect(api.reverseDispensing).not.toHaveBeenCalled()
    expect(recordStatus()).toBe('Dispensed')
  })

  it.each([
    ['pharmacy.dispensing.read', [READ, CREATE, REVERSE]],
    ['pharmacy.dispensing.reverse', [READ, CREATE, DISPENSING_READ]],
  ])('is not offered without %s', async (_missing, permissions) => {
    working(permissions)
    await openRecord(METFORMIN)
    expect(screen.queryByRole('button', { name: 'Reverse dispensing' })).toBeNull()
  })

  it('clears what was recorded when a following reversal is refused', async () => {
    working(ALL)
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted] }).mockResolvedValueOnce({ items: [nowDispensed] })
    api.dispensing.mockResolvedValueOnce({ id: 'dispensing-9', version: 1 })
    api.reverseDispensing.mockRejectedValueOnce(serverError(403, 'PHARMACY_ACCESS_DENIED', ACCESS_DENIED))
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await waitFor(() => expect(recorded()).toBe('Dispensing recorded.'))
    await within(otherActions()).findByRole('button', { name: 'Reverse dispensing' })
    const reversal = reverse('Dispensed against the wrong prescription')
    await confirmPatient('Reverse dispensing')
    expect((await within(reversal).findByRole('alert')).textContent).toBe(NO_ACCESS)
    expect(within(reversal).queryByText(RETRY_LINE)).toBeNull()
    expect(recorded()).toBe('')
    expect(api.reverseDispensing).toHaveBeenCalledWith(DEMO_PHARMACY_ID, 'dispensing-9', 1, 'Dispensed against the wrong prescription')
  })

  it('shows one form at a time', async () => {
    working(ALL)
    api.pharmacyWorkItems.mockResolvedValue({ items: [accepted, dispensed] })
    await openRecord(METFORMIN)
    expect(screen.getAllByRole('form').map(form => form.getAttribute('aria-label'))).toEqual(['Reverse dispensing'])
  })
})

/**
 * A dispensing or reversal refused for the role says what classic's PharmacyAction says (errorText with "Pharmacy action
 * could not be recorded."): the words every page shares for no access at a facility, for every member, the administrator
 * of a facility that signed itself up included. Never the server's words, the blue page's own sentence, or the retry line
 * (parity row 11b).
 */
describe('a refusal for the role, in classic’s words', () => {
  const MANAGES_STAFF = 'workforce.manage'
  afterEach(() => { vi.unstubAllEnvs() })

  /** A member of a facility that signed itself up, on Novu: Health ID support has checked it, or is checking it. */
  function selfSignedUp(review: 'pending' | 'reviewed', organizationType: string, permissions: string[], roles = ['org_admin']) {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    session.facility = fakeFacility(permissions, { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles,
      selfService: { review, organizationType } })
  }

  async function refusedDispensing() {
    api.dispense.mockRejectedValueOnce(serverError(403, 'PHARMACY_ACCESS_DENIED', ACCESS_DENIED))
    await openRecord(AMOXICILLIN)
    const form = dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    return form
  }

  async function refusedReversal() {
    api.reverseDispensing.mockRejectedValueOnce(serverError(403, 'PHARMACY_ACCESS_DENIED', ACCESS_DENIED))
    await openRecord(METFORMIN)
    const form = reverse('Medication returned unopened by the patient')
    await confirmPatient('Reverse dispensing')
    return form
  }

  async function said(form: HTMLElement) {
    expect((await within(form).findByRole('alert')).textContent).toBe(NO_ACCESS)
    expect(within(form).queryByText(RETRY_LINE)).toBeNull()
    expect(document.body.textContent).not.toContain(ACCESS_DENIED)
    expect(document.body.textContent).not.toMatch(/PHARMACY_ACCESS_DENIED|permission|pharmacy\.\w|workforce/)
    for (const words of BLUE_ONLY) expect(document.body.textContent).not.toMatch(words)
  }

  const members: [string, () => void][] = [
    ['the administrator of a checked pharmacy', () => selfSignedUp('reviewed', 'pharmacy', [...ALL, MANAGES_STAFF])],
    ['the administrator of a facility that will not get Pharmacy', () => selfSignedUp('reviewed', 'other', [...ALL, MANAGES_STAFF])],
    ['the administrator while Health ID support checks the facility', () => selfSignedUp('pending', 'pharmacy', [...ALL, MANAGES_STAFF])],
    ['anyone else at a checked pharmacy', () => selfSignedUp('reviewed', 'pharmacy', ALL, ['pharmacist'])],
    ['the administrator of a facility Health ID support manages', () => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
      working([...ALL, MANAGES_STAFF])
    }],
    ['a facility administrator on today’s backend', () => {
      session.facility = fakeFacility([...ALL, MANAGES_STAFF], { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['org_admin'],
        selfService: { review: 'reviewed', organizationType: 'pharmacy' } })
    }],
  ]
  it.each(members.flatMap(([who, member]) => [[who, 'a dispensing', member, refusedDispensing], [who, 'a reversal', member, refusedReversal]] as const))(
    'says classic’s words to %s when %s is refused', async (_who, _work, member, refused) => {
      member()
      await said(await refused())
    })
})

describe('while a dispensing or reversal is sent', () => {
  it('holds Back to prescriptions, so a refusal that comes after a press is still said in the record', async () => {
    const recording = deferred<unknown>()
    api.dispense.mockReturnValueOnce(recording.promise)
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    const way = back()
    expect(way.getAttribute('aria-disabled')).toBe('true')
    expect(way.hasAttribute('disabled')).toBe(false)
    way.focus()
    fireEvent.click(way)
    expect(screen.getByRole('heading', { level: 1, name: AMOXICILLIN })).toBeTruthy()
    expect(document.activeElement).toBe(way)
    await act(async () => { recording.reject(serverError(403, 'PHARMACY_ACCESS_DENIED', ACCESS_DENIED)) })
    expect((await within(screen.getByRole('form', { name: 'Dispense' })).findByRole('alert')).textContent).toBe(NO_ACCESS)
    expect(way.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(way)
    expect(await screen.findByRole('heading', { level: 1, name: 'Prescriptions' })).toBeTruthy()
  })

  it('holds Back to prescriptions during a reversal, so its success is announced', async () => {
    working([READ, DISPENSING_READ, REVERSE])
    const reversing = deferred<unknown>()
    api.reverseDispensing.mockReturnValueOnce(reversing.promise)
    await openRecord(METFORMIN)
    reverse('Medication returned unopened by the patient')
    await confirmPatient('Reverse dispensing')
    await waitFor(() => expect(api.reverseDispensing).toHaveBeenCalledTimes(1))
    fireEvent.click(back())
    expect(screen.getByRole('heading', { level: 1, name: METFORMIN })).toBeTruthy()
    await act(async () => { reversing.resolve({ id: 'reversal-1' }) })
    await waitFor(() => expect(recorded()).toBe('Dispensing reversal recorded.'))
  })

  it('moves focus to what was done as the picking view goes, before the list is read again', async () => {
    const reread = deferred<{ items: PharmacyWorkItem[] }>()
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted] }).mockReturnValueOnce(reread.promise)
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(2)
    expect(document.activeElement?.id).toBe(`pharmacy-${accepted.id}-done`)
    await act(async () => { reread.resolve({ items: [nowDispensed] }) })
    expect(document.activeElement?.id).toBe(`pharmacy-${accepted.id}-done`)
  })

  it('moves focus to the list’s heading when the record leaves the list as it is read again', async () => {
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted, dispensed] }).mockResolvedValueOnce({ items: [dispensed] })
    await openRecord(AMOXICILLIN)
    dispenseWith({ quantity: '21', reason: REASON })
    await confirmPatient('Dispense')
    await screen.findByRole('heading', { level: 1, name: 'Prescriptions' })
    await waitFor(() => expect(document.activeElement?.id).toBe('pharmacy-heading'))
    expect(screen.getByTestId('where').textContent).toBe(PRESCRIPTIONS)
  })
})
