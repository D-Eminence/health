import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { ageInYears } from '@hid/ui/display'
import { NewRequest } from '../../../../ehr-blue/departments/laboratory/NewRequest'
import { changed, EMPTY_DRAFT, isChild, patientProblems, requestOf, testsProblems, type Draft } from '../../../../ehr-blue/departments/laboratory/walkInForm'
import type { WalkInMade, WalkInRequestInput, WalkInTest } from '../../../../staff/labWalkIns'
import { billOf, settingsOf } from '../commerce/billingFixtures'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'

/*
 * New request at the laboratory for somebody who walks in (docs/POINT_OF_CARE_SPEC.md §4), against a stand-in for its
 * routes, which no Health ID release serves yet. Every person and facility is fictional.
 */
const api = vi.hoisted(() => ({ labWalkInTests: vi.fn(), takeLabWalkIn: vi.fn() }))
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
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const test = (id: string, name: string, over: Partial<WalkInTest> = {}): WalkInTest => ({ catalogueItemId: id, name, cashKobo: 500000, counterAllowed: true,
  needsRequest: false, minAgeYears: 0, private: false, tube: 'Purple top (EDTA), 1 tube', fastingMatters: false, ...over })
const FBC = test('t-fbc', 'Full blood count'), SUGAR = test('t-sugar', 'Fasting blood sugar', { fastingMatters: true, cashKobo: 200000 })
const PSA = test('t-psa', 'Prostate test', { needsRequest: true }), PREG = test('t-preg', 'Pregnancy test', { private: true })
const HEP = test('t-hep', 'Hepatitis B screen', { counterAllowed: false })
const MADE: WalkInMade = {
  request: { id: 'r-1', number: 'L-000123', takenAt: '2027-01-04T09:05:00.000Z' }, workItems: [{ id: 'w-1', testName: 'Full blood count', tube: null, private: false }],
  bill: { id: 'bill-1', number: 'B-000123', status: 'unpaid', dueKobo: 500000 }, slip: { tests: ['Full blood count'], tellDoctor: null, collector: null },
}
const refusal = (status: number, code: string, errors?: unknown) => new HidApiError(status, 'Refused by the server', { code, ...(errors ? { details: errors } : {}) })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })

beforeEach(() => {
  session.facility = fakeFacility(['lab.work-item.read', 'lab.walk-in.create', 'billing.payment.record', 'billing.bill.read'])
  api.labWalkInTests.mockReset().mockResolvedValue({ items: [FBC, SUGAR, PSA, PREG, HEP], nextPage: null, listVersion: 1 })
  api.takeLabWalkIn.mockReset().mockResolvedValue(MADE)
  for (const name of Object.keys(commerceApi)) delete commerceApi[name]
  commerceApi.paymentSettings = async () => ({ ok: true, data: settingsOf() })
  commerceApi.bill = async () => ({ ok: true, data: billOf({ id: 'bill-1', number: 'B-000123', source: 'lab', status: 'unpaid', paidKobo: 0, totalKobo: 500000, dueKobo: 500000, payments: [] }) })
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

const open = () => renderDept(<NewRequest />, { route: '/provider/laboratory/new' })
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const answer = (question: string | RegExp, said: string) => fireEvent.click(within(screen.getByRole('radiogroup', { name: question })).getByRole('radio', { name: said }))
const add = async (name: string) => fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^Add: ${name}`) }))
const PAPER = 'Is there a doctor’s paper?', AGREE = 'Do you agree to these tests?', COLLECT = 'May somebody else collect the result on paper?'
const said = (id: string) => document.getElementById(`lab-new-${id}-error`)?.textContent ?? null
const sent = () => api.takeLabWalkIn.mock.calls.at(-1)![1] as WalkInRequestInput

/** The first step done, with one test and no paper. */
async function toPatient(tests = ['Full blood count'], paper: 'Yes' | 'No' = 'No') {
  open()
  for (const name of tests) await add(name)
  fireEvent.click(screen.getByRole('checkbox', { name: /done here, at this laboratory$/ }))
  answer(PAPER, paper)
  if (paper === 'Yes') type('Doctor’s name', 'Dr Example')
  press('Continue')
}
function patient() {
  type('Full name', 'Patient One')
  answer('Sex', 'Female')
  fireEvent.click(screen.getByRole('radio', { name: 'Age' }))
  type('Age in years', '34')
  type('Phone', '0803 123 4567')
}
const ask = () => { answer(AGREE, 'Yes'); answer(COLLECT, 'No') }
const save = async () => { await act(async () => { press('Save and take payment') }) }

describe('step 1, the tests', () => {
  it('says before anything is typed that walk-ins are not open here, when the route isn’t served', async () => {
    api.labWalkInTests.mockRejectedValue(refusal(404, 'NOT_FOUND'))
    open()
    expect(await screen.findByText('New requests aren’t open here yet')).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByRole('link', { name: 'Open the work list' }).getAttribute('href')).toBe('/provider/laboratory/work')
  })

  it('offers the laboratory’s own tests with their rules, and can’t add one that isn’t taken at the counter', async () => {
    open()
    const hepatitis = await screen.findByRole('button', { name: 'Add: Hepatitis B screen, ₦5,000.00. Not taken at the counter.' })
    expect(hepatitis).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Add: Pregnancy test, ₦5,000.00. Result on paper only, in private.' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add: Prostate test, ₦5,000.00. Needs a doctor’s paper.' })).toBeTruthy()
    await add('Fasting blood sugar')
    expect(screen.getByText('Ask if they have eaten.')).toBeTruthy()
    expect(api.labWalkInTests.mock.calls[0]!.slice(0, 2)).toEqual([DEMO_LABORATORY_ID, ''])
  })

  it('asks for a test, for the tick that it is done here, and for an answer about the paper, and ticks none of them itself', async () => {
    open()
    await screen.findByRole('button', { name: /^Add: Full/ })
    press('Continue')
    expect(said('tests')).toBe('Add at least one test.')
    expect(said('paper')).toBe('Say whether there is a doctor’s paper.')
    expect(document.activeElement).toBe(screen.getByRole('searchbox'))
    await add('Full blood count')
    const here = screen.getByRole('checkbox', { name: 'This test is done here, at this laboratory' }) as HTMLInputElement
    expect(here.checked).toBe(false)
    press('Continue')
    expect(said('testedHere')).toBe('Only tests done here can be taken.')
    expect(document.activeElement).toBe(here)
    fireEvent.click(here)
    // Another test is another question.
    await add('Fasting blood sugar')
    expect(screen.getByRole('checkbox', { name: 'All these tests are done here, at this laboratory' })).toHaveProperty('checked', false)
    expect(within(screen.getByRole('radiogroup', { name: PAPER })).queryAllByRole('radio', { checked: true })).toEqual([])
  })

  it('doesn’t go on without a doctor’s paper when a test needs one, and names the test', async () => {
    await toPatient(['Full blood count', 'Prostate test'])
    expect(said('paper')).toBe('Needs a doctor’s paper: Prostate test.')
    expect(screen.queryByLabelText('Full name')).toBeNull()
    answer(PAPER, 'Yes')
    press('Continue')
    expect(said('doctor')).toBe('Type the doctor’s name as written.')
    type('Doctor’s name', 'Dr Example')
    press('Continue')
    expect(document.activeElement).toBe(screen.getByLabelText('Full name'))
  })

  it('never sends a Health ID or a NIN typed into the search', async () => {
    open()
    await screen.findByRole('button', { name: /^Add: Full/ })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '12345678901' } })
    await act(async () => { await new Promise(done => setTimeout(done, 300)) })
    expect(api.labWalkInTests.mock.calls.map(call => call[1])).toEqual([''])
  })

  it('says when a list isn’t whole, and when it can’t be read', async () => {
    api.labWalkInTests.mockResolvedValueOnce({ items: [FBC], nextPage: 2, listVersion: 1 })
    const { unmount } = open()
    expect(await screen.findByText('There are more tests. Type part of the name to find them.')).toBeTruthy()
    unmount()
    api.labWalkInTests.mockRejectedValue(refusal(403, 'WALK_IN_ACCESS_DENIED'))
    open()
    expect(await screen.findByText('You can’t open laboratory walk-ins with this role.')).toBeTruthy()
    expect(screen.queryByText(/No tests/)).toBeNull()
  })
})

describe('step 2, the patient', () => {
  it('sends what was asked, and nothing that wasn’t', async () => {
    await toPatient()
    patient(); ask()
    expect(screen.getByLabelText('Age in years').getAttribute('inputmode')).toBe('numeric')
    // On a phone the buttons stand in the page, so they never cover a box or the Total.
    expect([...document.querySelectorAll('[data-form-actions]')].map(bar => bar.getAttribute('data-form-actions'))).toEqual([''])
    await save()
    expect(api.takeLabWalkIn).toHaveBeenCalledTimes(1)
    expect(api.takeLabWalkIn.mock.calls[0]![0]).toBe(DEMO_LABORATORY_ID)
    expect(sent()).toEqual({
      patient: { name: 'Patient One', sex: 'female', dateOfBirth: null, age: { value: 34, unit: 'years' }, phone: '+2348031234567', noPhoneReason: null, secondContact: null },
      guardian: null, noAdultReason: null, outside: null, paperTestsNotTaken: 0, tests: [{ catalogueItemId: 't-fbc', testedHere: true }],
      priority: 'routine', clinicalNote: null, agreed: { tests: true, tellDoctor: null, collector: null },
    })
  })

  it('sends the doctor’s paper, what it asks for that isn’t taken here, and who may collect', async () => {
    open()
    await add('Prostate test')
    fireEvent.click(screen.getByRole('checkbox'))
    answer(PAPER, 'Yes')
    type('Doctor’s name', 'Dr Example'); type('Doctor’s phone (optional)', '0805 000 0001'); type('Date on the paper (optional)', '2026-12-30'); type('Tests on it you don’t take (optional)', '2')
    press('Continue')
    patient()
    expect(screen.queryByRole('radiogroup', { name: AGREE })).toBeTruthy()
    answer(AGREE, 'Yes'); answer(COLLECT, 'Yes')
    await save()
    expect([said('tellDoctor'), said('collector'), said('collectorIs')]).toEqual(['Ask, then press Yes or No.', 'Type the name of who may collect it.', 'Type who they are to the patient, like Sister.'])
    expect(api.takeLabWalkIn).not.toHaveBeenCalled()
    answer('May we tell Dr Example about the result?', 'No'); type('Who may collect it', 'Patient Two'); type('Who they are to the patient', 'Sister')
    await save()
    expect(sent().outside).toEqual({ prescriberName: 'Dr Example', facilityName: null, prescriberPhone: '+2348050000001', writtenOn: '2026-12-30', paperReference: null })
    expect(sent().paperTestsNotTaken).toBe(2)
    expect(sent().agreed).toEqual({ tests: true, tellDoctor: false, collector: { name: 'Patient Two', relation: 'Sister' } })
  })

  it('answers none of the three questions itself, and asks them again when the tests change', async () => {
    await toPatient()
    patient()
    await save()
    expect([said('agreed'), said('collect')]).toEqual(['Ask, then press Yes or No.', 'Ask, then press Yes or No.'])
    answer(AGREE, 'No')
    await save()
    expect(said('agreed')).toBe('The patient must agree to the tests first.')
    ask()
    press('Back')
    await add('Fasting blood sugar')
    fireEvent.click(screen.getByRole('checkbox'))
    press('Continue')
    expect(screen.getByLabelText('Full name')).toHaveProperty('value', 'Patient One')
    expect(within(screen.getByRole('radiogroup', { name: AGREE })).queryAllByRole('radio', { checked: true })).toEqual([])
    expect(api.takeLabWalkIn).not.toHaveBeenCalled()
  })

  it('takes somebody without a phone with the reason and somebody else to call', async () => {
    await toPatient()
    patient(); ask()
    press('They have no phone')
    await save()
    expect([said('noPhoneReason'), said('second'), said('secondPhone')]).toEqual(['Say why there is no phone.', 'Type who the laboratory can call instead.', 'Type a phone number, like 0803 123 4567.'])
    type('Why is there no phone?', 'Stolen'); type('Name', 'Patient Two'); type('Their phone', '08031234568')
    await save()
    expect(sent().patient).toMatchObject({ phone: null, noPhoneReason: 'Stolen', secondContact: { name: 'Patient Two', phone: '+2348031234568' } })
  })

  it('takes a baby’s age in days, asks for the adult, and asks the adult', async () => {
    await toPatient()
    patient()
    type('Age in years', '0')
    await save()
    expect(said('age')).toBe('Under one year: choose Months or Days.')
    fireEvent.click(screen.getByRole('radio', { name: 'Days' }))
    type('Age in days', '5')
    expect(screen.getByRole('heading', { name: 'Ask the adult' })).toBeTruthy()
    expect(screen.getByText('Without an adult, a doctor’s paper is needed.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'No adult is here' })).toBeNull()
    ask()
    await save()
    expect(said('adult')).toBe('Under 18: who is the adult?')
    type('Adult’s name', 'Patient Two'); type('Who they are to the child', 'Mother')
    // The answers were given before it was known by whom.
    await save()
    expect(said('agreed')).toBe('Ask, then press Yes or No.')
    ask()
    await save()
    expect(sent().patient.age).toEqual({ value: 5, unit: 'days' })
    expect(sent().guardian).toEqual({ name: 'Patient Two', relation: 'Mother' })
  })

  it('takes a child alone only with a doctor’s paper, and with the reason', async () => {
    await toPatient(['Full blood count'], 'Yes')
    patient()
    type('Age in years', '16')
    press('No adult is here')
    expect(screen.getByRole('heading', { name: 'Ask the patient' })).toBeTruthy()
    answer(AGREE, 'Yes'); answer('May we tell Dr Example about the result?', 'Yes'); answer(COLLECT, 'No')
    await save()
    expect(said('noAdultReason')).toBe('Say why there is no adult.')
    type('Why is there no adult?', 'Lives alone at school')
    await save()
    expect(sent()).toMatchObject({ guardian: null, noAdultReason: 'Lives alone at school' })
  })
})

describe('a result that isn’t given out under 18', () => {
  const ONE = 'Say this first: “This result goes to the doctor who asked for it, not to you.”', LEAD = 'Not given out here for somebody under 18. Ask the clinical lead.'
  const HIV = test('t-hiv', 'HIV screening'), OWN = test('t-esr', 'ESR', { private: true })
  const child = () => { patient(); type('Age in years', '9') }
  /** The note stands before the first question, so it is said before they agree. */
  const note = (words: string) => {
    const at = screen.getByText(words), questions = screen.getByRole('radiogroup', { name: AGREE })
    expect(at.compareDocumentPosition(questions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    return at.closest('[role=alert], [role=status]')!.textContent
  }
  beforeEach(() => { api.labWalkInTests.mockResolvedValue({ items: [FBC, SUGAR, PREG, HIV, OWN], nextPage: null, listVersion: 1 }) })

  it('is said before they agree and pay, with the test’s name', async () => {
    await toPatient(['Full blood count', 'HIV screening'], 'Yes')
    patient()
    expect(screen.queryByText(ONE)).toBeNull()
    type('Age in years', '9')
    expect(note(ONE)).toContain('HIV screening')
    expect(note(ONE)).not.toContain('Full blood count')
    answer('May we tell Dr Example about the result?', 'Yes')
    expect(screen.getByText(ONE)).toBeTruthy()
  })

  it('goes to the clinical lead where the doctor may not be told, or there is no paper', async () => {
    await toPatient(['HIV screening'], 'Yes')
    child(); answer('May we tell Dr Example about the result?', 'No')
    expect(note(LEAD)).toContain('HIV screening')
    expect(screen.queryByText(ONE)).toBeNull()
    cleanup()
    await toPatient(['HIV screening'])
    child()
    expect(screen.getByText(LEAD)).toBeTruthy()
  })

  it('has them agree again when something else is said first', async () => {
    const agreed = (word: string) => (within(screen.getByRole('radiogroup', { name: AGREE })).getByRole('radio', { name: word }) as HTMLElement).getAttribute('aria-checked')
    await toPatient(['HIV screening'], 'Yes')
    child(); answer(AGREE, 'Yes'); answer('May we tell Dr Example about the result?', 'Yes')
    expect(agreed('Yes')).toBe('true')
    answer('May we tell Dr Example about the result?', 'No')
    expect(screen.getByText(LEAD)).toBeTruthy(); expect(agreed('Yes')).toBe('false')
    answer(AGREE, 'Yes'); answer('May we tell Dr Example about the result?', 'Yes')
    expect(screen.getByText(ONE)).toBeTruthy(); expect(agreed('Yes')).toBe('false')
    // Nothing is said first about an everyday test, and it stays agreed.
    cleanup(); await toPatient(['Full blood count'], 'Yes')
    child(); answer(AGREE, 'Yes'); answer('May we tell Dr Example about the result?', 'No')
    expect(agreed('Yes')).toBe('true')
  })

  it('names several, by the laboratory’s own mark too, and says it to a child who came alone', async () => {
    await toPatient(['HIV screening', 'ESR'], 'Yes')
    patient(); type('Age in years', '16'); press('No adult is here')
    expect(note('Say this first: “These results go to the doctor who asked for them, not to you.”')).toContain('HIV screening, ESR')
  })

  it('isn’t said of a test that isn’t taken at this age: that one comes off', async () => {
    api.labWalkInTests.mockResolvedValue({ items: [FBC, HIV, test('t-preg', 'Pregnancy test', { private: true, minAgeYears: 18 })], nextPage: null, listVersion: 1 })
    await toPatient(['HIV screening', 'Pregnancy test'], 'Yes')
    child()
    expect(screen.getByText('Not taken at the counter at this age: Pregnancy test. Go back to take it off.')).toBeTruthy()
    expect(note(ONE)).not.toContain('Pregnancy test')
  })

  it('isn’t said of everyday tests, nor to somebody of 18', async () => {
    await toPatient(['Full blood count', 'Fasting blood sugar'], 'Yes')
    child()
    expect(screen.queryByText(/who asked for (it|them), not to you/)).toBeNull(); expect(screen.queryByText(LEAD)).toBeNull()
    cleanup()
    await toPatient(['HIV screening'], 'Yes')
    patient(); type('Age in years', '18')
    expect(screen.queryByText(ONE)).toBeNull(); expect(screen.queryByText(LEAD)).toBeNull()
  })
})

describe('a save that is refused or lost', () => {
  it('names the test a refusal is about, in plain words, and keeps all that was typed', async () => {
    api.takeLabWalkIn.mockRejectedValueOnce(refusal(422, 'TEST_NOT_FOR_AGE', [{ field: 'tests', messages: ['t-fbc'] }]))
    await toPatient()
    patient(); ask()
    await save()
    const alert = screen.getByText('The request wasn’t made').closest('[role="alert"]')!
    expect(alert.textContent).toContain('Full blood count: Not taken at the counter at this age.')
    expect(alert.textContent).toContain('Nothing was saved.')
    expect(screen.getByLabelText('Full name')).toHaveProperty('value', 'Patient One')
  })

  it('doesn’t know after a lost answer, and makes the same request once when it is pressed again', async () => {
    api.takeLabWalkIn.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(429, 'RATE_LIMITED')).mockRejectedValueOnce(refusal(404, 'NOT_FOUND'))
    await toPatient()
    patient(); ask()
    await save()
    const words = () => screen.getByText('We don’t know yet if the request was made').closest('[role="alert"]')!.textContent
    expect(words()).toContain('the same request won’t be made twice. If you change something first, look in the work list whether it was made.')
    // Too many tries says nothing of the press before it, and nor does a route that answers 404 for a moment.
    await save()
    expect(words()).not.toContain('Nothing was saved')
    await save()
    expect(words()).not.toContain('Nothing was saved')
    await save()
    const keys = api.takeLabWalkIn.mock.calls.map(call => call[2])
    expect(new Set(keys).size).toBe(1)
    expect(await screen.findByText('Request L-000123 is made')).toBeTruthy()
  })
})

describe('a refusal after a lost answer', () => {
  it('settles it: nothing was saved, and a key already used for other details is used no more', async () => {
    api.takeLabWalkIn.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(422, 'TEST_NOT_AT_COUNTER', [{ field: 'tests', messages: ['t-fbc'] }]))
      .mockRejectedValueOnce(refusal(409, 'IDEMPOTENCY_CONFLICT'))
    await toPatient()
    patient(); ask()
    await save()
    await save()
    expect(screen.getByText('The request wasn’t made').closest('[role="alert"]')!.textContent).toContain('Nothing was saved.')
    await save()
    expect(screen.getByText(/An earlier try was already saved with other details/)).toBeTruthy()
    await save()
    const keys = api.takeLabWalkIn.mock.calls.map(call => call[2])
    expect(keys[3]).not.toBe(keys[2])
  })
})

describe('once it is made', () => {
  const made = async () => { await toPatient(); patient(); ask(); await save() }

  it('prints a slip in two parts: the tests and the signature for the laboratory, no test’s name on the patient’s', async () => {
    let paper = ''
    vi.spyOn(window, 'print').mockImplementation(() => { paper = document.querySelector('[data-lab-print="request"]')?.textContent ?? '' })
    await made()
    press('Print the slip')
    await waitFor(() => expect(paper).not.toBe(''))
    const [lab, patients] = paper.split('Patient’s part.')
    expect(lab).toContain('Request L-000123')
    expect(lab).toContain('TestsFull blood count')
    expect(lab).toContain('I agree to these testsYes')
    expect(lab).toContain('Signature or thumbprint of Patient One')
    expect(patients).toContain('Request L-000123')
    expect(patients).not.toMatch(/blood|Patient One|₦/)
  })

  it('takes the payment now or later, and never lets it hold the sample', async () => {
    await made()
    expect(document.activeElement?.textContent).toBe('Request L-000123 is made')
    expect(await screen.findByRole('button', { name: 'Pay later' })).toBeTruthy()
    expect(screen.getByText('You can take the sample now: it doesn’t wait for the payment.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Payment first|Paid bills only|Bill follows/)
    expect(screen.queryByText('Next: take the sample')).toBeNull()
    press('Pay later')
    expect(document.activeElement?.textContent).toBe('Next: take the sample')
    expect(screen.getByText(/is in the work list/).textContent).toBe('L-000123 is in the work list, waiting for the sample. Unpaid: ₦5,000.00. This doesn’t hold the sample or the result.')
    expect(screen.getByRole('link', { name: 'Open work list' }).getAttribute('href')).toBe('/provider/laboratory/work?stage=collect')
    press('New request')
    expect(await screen.findByRole('searchbox')).toBeTruthy()
    expect(screen.queryByText('Tests asked for')).toBeNull()
    expect(screen.queryByText('Request L-000123 is made')).toBeNull()
  })

  it('goes on without the payment when it can’t be taken here now', async () => {
    commerceApi.paymentSettings = async () => ({ ok: false, error: 'Couldn’t reach Health ID.', status: 500, code: 'INTERNAL_ERROR' })
    await made()
    expect(await screen.findByText('Couldn’t load the payment setup')).toBeTruthy()
    press('Pay later')
    expect(screen.getByText('Next: take the sample')).toBeTruthy()
  })

  it('gives the next person’s request a key of its own, even when it is typed the same', async () => {
    await made()
    fireEvent.click(await screen.findByRole('button', { name: 'Pay later' }))
    press('New request')
    await add('Full blood count')
    fireEvent.click(screen.getByRole('checkbox')); answer(PAPER, 'No'); press('Continue')
    patient(); ask()
    await save()
    const [first, second] = api.takeLabWalkIn.mock.calls
    expect(second![1]).toEqual(first![1])
    expect(second![2]).not.toBe(first![2])
  })
})

describe('what is saved and what is shown', () => {
  /** The printed slip's text. */
  function paper() {
    const print = { text: '' }
    vi.spyOn(window, 'print').mockImplementation(() => { print.text = document.querySelector('[data-lab-print="request"]')?.textContent ?? '' })
    return print
  }

  it('holds the form while it is saved, and shows and prints only what was sent', async () => {
    let answerNow: (made: WalkInMade) => void = () => {}
    api.takeLabWalkIn.mockReturnValue(new Promise(done => { answerNow = done }))
    const slip = paper()
    await toPatient(); patient(); ask(); await save()
    expect(screen.getByRole('button', { name: 'Saving…' }).getAttribute('aria-disabled')).toBe('true')
    type('Full name', 'Patient Two'); type('Phone', '0809 999 9999'); answer('Sex', 'Male'); answer(AGREE, 'No')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Saving…' })) })
    expect(api.takeLabWalkIn).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Full name')).toHaveProperty('value', 'Patient One')
    await act(async () => { answerNow(MADE) })
    expect(screen.getByRole('region', { name: 'Patient: Patient One' }).textContent).toContain('L-000123 · 34 years')
    expect(screen.getByText(/^The laboratory calls/).textContent).toBe('The laboratory calls 0803 123 4567 about the result.')
    press('Print the slip')
    await waitFor(() => expect(slip.text).toContain('I agree to these testsYes'))
    expect(slip.text).toContain('PatientPatient OneSexFemaleAge34 years')
    expect(slip.text).not.toMatch(/Patient Two|0809/)
  })

  it('sends and prints all of a child’s request: the date of birth, the paper, the adult, who may collect and who else to call', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T09:00:00.000Z') })
    const slip = paper()
    api.takeLabWalkIn.mockResolvedValue({ ...MADE, slip: { tests: ['Full blood count'], tellDoctor: true, collector: { name: 'Patient Four', relation: 'Aunt' } } })
    await toPatient(['Full blood count'], 'Yes')
    press('Change: Tests')
    fireEvent.click(screen.getByRole('radio', { name: 'Urgent' }))
    type('Hospital or clinic (optional)', 'Demo Hospital'); type('Number on the paper (optional)', 'P-77'); type('Clinical note (optional)', 'Fever for 3 days')
    press('Continue')
    type('Full name', 'Patient One'); answer('Sex', 'Male'); type('Date of birth', '2026-12-31')
    type('Adult’s name', 'Patient Two'); type('Who they are to the child', 'Mother')
    type('Phone of the adult or the child', '0803 123 4567'); type('Somebody else to call (optional)', 'Patient Three'); type('Phone of somebody else (optional)', '803 123 4568')
    answer(AGREE, 'Yes'); answer('May we tell Dr Example about the result?', 'Yes'); answer(COLLECT, 'Yes')
    type('Who may collect it', 'Patient Four'); type('Who they are to the patient', 'Aunt')
    await save()
    expect(sent()).toEqual({
      patient: { name: 'Patient One', sex: 'male', dateOfBirth: '2026-12-31', age: null, phone: '+2348031234567', noPhoneReason: null, secondContact: { name: 'Patient Three', phone: '+2348031234568' } },
      guardian: { name: 'Patient Two', relation: 'Mother' }, noAdultReason: null,
      outside: { prescriberName: 'Dr Example', facilityName: 'Demo Hospital', prescriberPhone: null, writtenOn: null, paperReference: 'P-77' },
      paperTestsNotTaken: 0, tests: [{ catalogueItemId: 't-fbc', testedHere: true }], priority: 'urgent', clinicalNote: 'Fever for 3 days',
      agreed: { tests: true, tellDoctor: true, collector: { name: 'Patient Four', relation: 'Aunt' } },
    })
    // A newborn is never "0" years old.
    const banner = screen.getByRole('region', { name: 'Patient: Patient One' }).textContent
    expect(banner).toContain('L-000123 · born 31 Dec 2026 (4 days)')
    expect(banner).not.toContain('(0)')
    press('Print the slip')
    await waitFor(() => expect(slip.text).not.toBe(''))
    for (const words of ['Date of birth31 Dec 2026 (4 days)', 'Phone0803 123 4567', 'Somebody else to callPatient Three, 0803 123 4568', 'AdultPatient Two (Mother)', 'Doctor’s paperDr Example, Demo Hospital',
      'You may tell Dr Example about the resultYes', 'Somebody else may collect the resultYes: Patient Four (Aunt)', 'Signature or thumbprint of Patient Two (Mother)', 'Patient Four may collect it for you.']) expect(slip.text).toContain(words)
  })

  it('takes no date that is typed by half', async () => {
    await toPatient(); patient(); ask()
    fireEvent.click(screen.getByRole('radio', { name: 'Date of birth' }))
    Object.defineProperty(screen.getByLabelText('Date of birth'), 'validity', { value: { badInput: true } })
    await save()
    expect(said('born')).toBe('Type the whole date, with a four-digit year.')
    expect(api.takeLabWalkIn).not.toHaveBeenCalled()
  })

  it('starts a new form at another facility', async () => {
    function Page() {
      const [, turn] = useState(0)
      return <><button onClick={() => { session.facility = { ...session.facility!, id: 'another-laboratory' }; turn(1) }}>Another facility</button><NewRequest /></>
    }
    renderDept(<Page />, { route: '/provider/laboratory/new' })
    await add('Full blood count')
    expect(screen.getByRole('list', { name: 'Tests asked for' })).toBeTruthy()
    await act(async () => { press('Another facility') })
    expect(screen.queryByRole('list', { name: 'Tests asked for' })).toBeNull()
  })

  it('says before the questions that a test isn’t taken at this age', async () => {
    api.labWalkInTests.mockResolvedValue({ items: [{ ...PREG, minAgeYears: 18 }], nextPage: null, listVersion: 1 })
    await toPatient(['Pregnancy test'])
    patient()
    const words = 'Not taken at the counter at this age: Pregnancy test. Go back to take it off.'
    expect(said('age')).toBeNull()
    type('Age in years', '17')
    expect(said('age')).toBe(words)
    fireEvent.click(screen.getByRole('radio', { name: 'Months' })); type('Age in months', '30')
    expect(said('age')).toBe(words)
    fireEvent.click(screen.getByRole('radio', { name: 'Date of birth' }))
    expect(said('born')).toBeNull()
    type('Date of birth', '2020-01-01')
    expect(said('born')).toBe(words)
    await save()
    expect(document.activeElement?.id).toBe('lab-new-born')
    expect(api.takeLabWalkIn).not.toHaveBeenCalled()
  })
})

describe('a request whose answer was lost', () => {
  const UNSURE = 'We don’t know yet if the request was made'
  const lose = async () => { api.takeLabWalkIn.mockRejectedValueOnce(lost()); await toPatient(); patient(); ask(); await save() }

  it('says so in both steps, and asks before a changed one is made beside it', async () => {
    await lose()
    press('Back')
    expect(screen.getByText(UNSURE)).toBeTruthy()
    press('Continue')
    expect(screen.getByText(UNSURE)).toBeTruthy()
    type('Full name', 'Patient One B'); ask()
    await save()
    expect(api.takeLabWalkIn).toHaveBeenCalledTimes(1)
    expect(within(screen.getByRole('dialog', { name: 'Make a second request?' })).getByText(/the first one may be there too/)).toBeTruthy()
    press('Cancel')
    expect(screen.queryByRole('dialog')).toBeNull()
    // Refused: nothing is said to be unsaved while the first one isn't known.
    api.takeLabWalkIn.mockRejectedValueOnce(refusal(422, 'TEST_NOT_FOR_AGE', [{ field: 'tests', messages: ['t-fbc'] }]))
    await save()
    await act(async () => { press('Make a second request') })
    const alert = screen.getByText('The request wasn’t made').closest('[role="alert"]')!.textContent
    expect(alert).toContain('We don’t know yet if the one before it was made: look in the work list.')
    expect(document.body.textContent).not.toContain('Nothing was saved')
    await save()
    await act(async () => { press('Make a second request') })
    expect(api.takeLabWalkIn.mock.calls[2]![2]).not.toBe(api.takeLabWalkIn.mock.calls[0]![2])
    expect(screen.getByText('There may be two requests')).toBeTruthy()
  })

  it('is made once when it is put back as it was, and says nothing of two then', async () => {
    await lose()
    type('Full name', 'Patient One B'); type('Full name', 'Patient One'); ask()
    await save()
    const calls = api.takeLabWalkIn.mock.calls
    expect(calls[1]![2]).toBe(calls[0]![2])
    expect(screen.getByText('Request L-000123 is made')).toBeTruthy()
    expect(screen.queryByText('There may be two requests')).toBeNull()
  })

  it('asks before the page is left, until it is known', async () => {
    await toPatient(); patient(); ask()
    const back = () => screen.getByRole('link', { name: 'Back to the work list' })
    api.takeLabWalkIn.mockRejectedValueOnce(lost())
    await save()
    fireEvent.click(back())
    expect(within(screen.getByRole('dialog', { name: 'Leave this page?' })).getByText(/^We don’t know yet if the request was made/)).toBeTruthy()
    press('Cancel')
    api.takeLabWalkIn.mockRejectedValueOnce(refusal(422, 'TEST_NOT_AT_COUNTER', [{ field: 'tests', messages: ['t-fbc'] }]))
    await save()
    fireEvent.click(back())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks for no second request when one that was sent before is saved again as it is', async () => {
    await lose()
    type('Full name', 'Patient One B'); ask()
    await save()
    api.takeLabWalkIn.mockRejectedValueOnce(lost())
    await act(async () => { press('Make a second request') })
    await save()
    expect(screen.queryByRole('dialog')).toBeNull()
    const calls = api.takeLabWalkIn.mock.calls
    expect(calls).toHaveLength(3)
    expect(calls[2]![2]).toBe(calls[1]![2])
  })

  it('sends nobody from one question back to the other: leaving names the work list', async () => {
    await lose()
    fireEvent.click(screen.getByRole('link', { name: 'Back to the work list' }))
    const sheet = screen.getByRole('dialog', { name: 'Leave this page?' })
    expect(sheet.textContent).toContain('We don’t know yet if the request was made, and what you typed goes with the page. The work list shows whether it was made.')
    expect(sheet.textContent).not.toMatch(/save it again/)
  })

  it('keeps the page, and what it says, where the tests are no longer served meanwhile', async () => {
    await lose()
    press('Back')
    api.labWalkInTests.mockRejectedValue(refusal(404, 'NOT_FOUND'))
    type('Search lab tests', 'mal')
    await waitFor(() => expect(api.labWalkInTests).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(screen.queryByText('New requests aren’t open here yet')).toBeNull()
    expect(screen.getByText(UNSURE)).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: 'Back to the work list' }))
    expect(screen.getByRole('dialog', { name: 'Leave this page?' })).toBeTruthy()
  })

  it('asks while it is being saved too, and stops asking once the answer is there', async () => {
    let answered: (made: WalkInMade) => void = () => {}, refused: (error: unknown) => void = () => {}
    const wait = () => api.takeLabWalkIn.mockImplementationOnce(() => new Promise<WalkInMade>((resolve, reject) => { answered = resolve; refused = reject }))
    wait(); await toPatient(); patient(); ask(); await save()
    const leave = () => fireEvent.click(screen.getByRole('link', { name: 'Back to the work list' }))
    leave()
    expect(screen.getByRole('dialog', { name: 'Leave this page?' })).toBeTruthy()
    await act(async () => { refused(refusal(400, 'VALIDATION_FAILED', [{ field: 'patient.phone', messages: ['is wrong'] }])) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement?.id).toBe('lab-new-phone')
    wait(); await save(); leave()
    await act(async () => { answered(MADE) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('Request L-000123 is made')).toBeTruthy()
  })

  it('is forgotten with the next person', async () => {
    await lose()
    type('Full name', 'Patient One B'); ask()
    await save()
    await act(async () => { press('Make a second request') })
    press('Pay later'); press('New request')
    expect(screen.queryByText(UNSURE)).toBeNull()
  })

  it('isn’t settled by a refusal of who may come in, which is given before the key is looked for', async () => {
    await lose()
    api.takeLabWalkIn.mockRejectedValueOnce(refusal(403, 'WALK_IN_ACCESS_DENIED'))
    await save()
    expect(screen.getByText(UNSURE).closest('[role="alert"]')!.textContent).toContain('You can’t open laboratory walk-ins with this role.')
  })
})

describe('a refusal and its box', () => {
  const refuse = async (...args: Parameters<typeof refusal>) => { api.takeLabWalkIn.mockRejectedValueOnce(refusal(...args)); await toPatient(['Full blood count'], 'Yes'); patient(); ask(); answer(/^May we tell/, 'No'); await save() }

  it.each([['patient.phone', 'phone'], ['patient.age.value', 'age'], ['patient.secondContact.phone', 'secondPhone'], ['agreed.tellDoctor', 'tellDoctor']])('marks the box of %s and goes to it', async (field, box) => {
    await refuse(400, 'VALIDATION_FAILED', [{ field, messages: ['is wrong'] }])
    expect(said(box)).toBe('This wasn’t accepted. Check it.')
    expect(document.activeElement?.id).toBe(`lab-new-${box}`)
    expect(screen.getByText('The request wasn’t made').closest('[role="alert"]')!.textContent).toMatch(/This wasn’t accepted\. Check what you typed, then try again\. Nothing was saved\.$/)
  })

  it('goes back to the first step where the box stands there', async () => {
    await refuse(400, 'VALIDATION_FAILED', [{ field: 'patient.phone', messages: ['is wrong'] }, { field: 'outside.prescriberName', messages: ['is wrong'] }])
    expect(said('doctor')).toBe('This wasn’t accepted. Check it.')
    expect(document.activeElement?.id).toBe('lab-new-doctor')
    expect(screen.getByText('The request wasn’t made')).toBeTruthy()
  })

  it('goes to the question where the patient hasn’t agreed, and keeps the focus on the button where no box is named', async () => {
    await refuse(422, 'CONSENT_NEEDED')
    expect(document.activeElement?.getAttribute('role')).toBe('radiogroup')
    expect(document.activeElement?.getAttribute('aria-describedby')).toBe('lab-new-agreed-error')
    api.takeLabWalkIn.mockRejectedValueOnce(refusal(400, 'VALIDATION_FAILED', [{ field: 'other', messages: [] }]))
    screen.getByRole('button', { name: 'Save and take payment' }).focus()
    await save()
    expect(document.activeElement?.textContent).toBe('Save and take payment')
  })

  it('has one name for a question, not one inside another', async () => {
    await toPatient()
    expect(screen.queryByRole('group', { name: 'Sex' })).toBeNull()
    expect(screen.getAllByRole('radiogroup', { name: 'Sex' })).toHaveLength(1)
  })
})

describe('the payment left for later', () => {
  const leave = async (bill: object) => {
    await toPatient(); patient(); ask(); await save()
    await screen.findByRole('button', { name: 'Pay later' })
    commerceApi.bill = async () => ({ ok: true, data: { ...billOf({ id: 'bill-1', number: 'B-000123', source: 'lab', totalKobo: 500000, payments: [] }), version: 9, ...bill } })
    await act(async () => { press('Check again') })
  }
  const line = () => screen.getByText(/is in the work list/).textContent

  it('says what is left after a part of it was taken', async () => {
    await leave({ status: 'part_paid', paidKobo: 300000, dueKobo: 200000 })
    press('Pay later')
    expect(line()).toBe('L-000123 is in the work list, waiting for the sample. Part paid, ₦2,000.00 left. This doesn’t hold the sample or the result.')
  })

  it('says that a transfer isn’t confirmed, not that it is unpaid', async () => {
    await leave({ status: 'paid', paidKobo: 500000, dueKobo: 0, pendingCheckKobo: 500000, payments: [{ ...billOf().payments[0]!, method: 'transfer', amountKobo: 500000, status: 'pending' }] })
    press('Pay later')
    expect(line()).toBe('L-000123 is in the work list, waiting for the sample. ₦5,000.00 by transfer isn’t confirmed yet. This doesn’t hold the sample or the result.')
  })

  it('goes on by itself once it is paid', async () => {
    await leave({ status: 'paid', paidKobo: 500000, dueKobo: 0, receiptNumber: 'R-000123' })
    expect(line()).toBe('L-000123 is in the work list, waiting for the sample.')
    expect(screen.getByText('Paid, receipt R-000123. You can go on.')).toBeTruthy()
  })
})

describe('the form’s rules', () => {
  const whole: Draft = { ...EMPTY_DRAFT, tests: [FBC], testedHere: true, paper: 'no', name: 'Patient One', sex: 'male', by: 'age', age: '34', phone: '08031234567', agreed: 'yes', collect: 'no' }

  it.each([
    ['years', '2,5', 'Type their age in years, like 34.'], ['years', '', 'Type their age in years, like 34.'], ['years', '131', 'Type their age in years, like 34.'],
    ['years', '0', 'Under one year: choose Months or Days.'], ['years', ' 34\u200e', undefined], ['months', '0', 'Under one month: choose Days.'], ['months', '121', 'Over 10 years: choose Years.'],
    ['months', '1.5', 'Type their age in months, like 6.'], ['months', '120', undefined], ['days', '0', undefined], ['days', '367', 'Over a year: choose Months or Years.'], ['days', '-1', 'Type their age in days, like 5.'],
  ] as const)('reads an age in %s typed as “%s”', (unit, age, words) => {
    expect(patientProblems({ ...whole, unit, age, adult: 'Patient Two', adultIs: 'Mother' }).age).toBe(words)
  })

  it('goes by Nigeria’s day for a date of birth, a date on the paper and who is a child', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T23:30:00.000Z') })
    const born = (day: string) => ({ ...whole, by: 'birth' as const, born: day })
    expect(ageInYears('2009-01-05')).toBe(18)
    expect([isChild(born('2009-01-05')), isChild(born('2009-01-06')), isChild(born('2027-01-05'))]).toEqual([false, true, true])
    expect(patientProblems(born('2027-01-06')).born).toBe('The date of birth can’t be after today.')
    expect(patientProblems(born('1890-01-01')).born).toBe('That is more than 120 years ago. Check the year.')
    expect(patientProblems(born(''), box => box === 'born').born).toBe('Type the whole date, with a four-digit year.')
    expect(testsProblems({ ...whole, paper: 'yes', doctor: 'Dr Example', writtenOn: '2027-01-06' }).writtenOn).toBe('The date can’t be after today.')
  })

  it.each([['0803 123 4567', '+2348031234567'], ['+234 0803 123 4567', '+2348031234567'], ['803 123 4567', '+2348031234567'], ['00234 803 123 4567', '+2348031234567'], ['09 461 1234', '+23494611234'], ['+44 20 7946 0000', '+442079460000']])(
    'sends the phone %s as %s', (typed, number) => {
      expect(requestOf({ ...whole, phone: typed }).patient.phone).toBe(number)
      expect(patientProblems({ ...whole, phone: typed }).phone).toBeUndefined()
    })
  it.each(['0803 123 456', '0803 123 45678', '+234 803 123 456', '12345'])('doesn’t take the phone %s', typed => {
    expect(patientProblems({ ...whole, phone: typed }).phone).toBe('Type a phone number, like 0803 123 4567. The laboratory calls it about the result.')
  })

  it('takes at most 20 tests, and says what to do with more', () => {
    expect(testsProblems({ ...whole, tests: Array.from({ length: 20 }, (_, n) => test(`t-${n}`, `Test ${n}`)) })).toEqual({})
    expect(testsProblems({ ...whole, tests: Array.from({ length: 21 }, (_, n) => test(`t-${n}`, `Test ${n}`)) }).tests).toBe('At most 20 tests in one request. Make another request for the rest.')
  })

  it('leaves out what was typed and then put aside', () => {
    const aside: Draft = { ...whole, doctor: 'Dr Example', notTaken: '3', noPhoneReason: 'Stolen', noAdult: true, noAdultReason: 'Alone', adult: 'Patient Two', adultIs: 'Mother', collector: 'Patient Two', born: '2020-01-01' }
    expect(requestOf(aside)).toEqual(requestOf(whole))
  })

  it('asks again only what a change touches', () => {
    const asked: Draft = { ...whole, paper: 'yes', doctor: 'Dr Example', tellDoctor: 'yes' }
    expect(changed(asked, { phone: '08031234568', sex: 'female' })).toMatchObject({ agreed: 'yes', tellDoctor: 'yes', collect: 'no', testedHere: true })
    // Another name may be another person; the same one with a space more isn't.
    expect(changed(asked, { name: 'Patient  One ' })).toMatchObject({ agreed: 'yes', tellDoctor: 'yes', collect: 'no' })
    expect(changed(asked, { name: 'Patient Three' })).toMatchObject({ agreed: '', tellDoctor: '', collect: '', testedHere: true })
    expect(changed(asked, { doctor: 'Dr Other' })).toMatchObject({ agreed: 'yes', tellDoctor: '', collect: 'no' })
    expect(changed(asked, { age: '12' })).toMatchObject({ agreed: '', tellDoctor: '', collect: '' })
    expect(changed(asked, { tests: [FBC, SUGAR] })).toMatchObject({ agreed: '', testedHere: false })
    const child: Draft = { ...asked, age: '16', adult: 'Patient Two', adultIs: 'Mother' }, again = { agreed: '', tellDoctor: '', collect: '' }
    expect(changed(child, { adultIs: 'Aunt' })).toMatchObject({ agreed: 'yes' })
    expect(changed(child, { adult: 'Patient Three' })).toMatchObject(again)
    expect(changed(child, { noAdult: true })).toMatchObject(again)
    expect(changed({ ...child, noAdult: true, noAdultReason: 'At school' }, { paper: 'no' })).toMatchObject(again)
    // Who wrote the paper changes only what is asked about them.
    expect(changed(asked, { paper: 'no' })).toMatchObject({ agreed: 'yes', tellDoctor: '', collect: 'no' })
  })
})
