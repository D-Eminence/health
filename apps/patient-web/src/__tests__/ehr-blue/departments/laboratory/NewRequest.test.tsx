import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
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
    expect(patientProblems(born('1890-01-01')).born).toBe('That is more than 130 years ago. Check the year.')
    expect(patientProblems(born(''), box => box === 'born').born).toBe('Type the whole date, with a four-digit year.')
    expect(testsProblems({ ...whole, paper: 'yes', doctor: 'Dr Example', writtenOn: '2027-01-06' }).writtenOn).toBe('The date can’t be after today.')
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
    expect(changed(asked, { name: 'Patient Three' })).toMatchObject({ agreed: 'yes', tellDoctor: 'yes', collect: 'no', testedHere: true })
    expect(changed(asked, { doctor: 'Dr Other' })).toMatchObject({ agreed: 'yes', tellDoctor: '', collect: 'no' })
    expect(changed(asked, { age: '12' })).toMatchObject({ agreed: '', tellDoctor: '', collect: '' })
    expect(changed(asked, { tests: [FBC, SUGAR] })).toMatchObject({ agreed: '', testedHere: false })
  })
})
