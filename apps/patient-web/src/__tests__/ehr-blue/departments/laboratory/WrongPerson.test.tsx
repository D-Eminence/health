import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes, useLocation } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { LabAccession, LabExecution, LabResult, LabResultRevision, LabWorkItem } from '../../../../staff/api'
import type { WalkInRequest, WalkInRequestTest, WrongPersonEnded, WrongPersonInput } from '../../../../staff/labWalkIns'
import { startStaffSessionGeneration } from '../../../../staff/session'
import { Requests } from '../../../../ehr-blue/departments/laboratory/Requests'
import { asBrowsersFocus, Frame } from '../framed'
import { fakeFacility, renderDept, walkInRequest, walkInRow, walkInTest, type FakeFacility } from '../harness'

/*
 * Wrong person (laboratory/requests/:id/wrong-person): the whole request was made for somebody else, and is ended in one press, with what is
 * to be done then. Every person, number and facility here is made up.
 */
const api = vi.hoisted(() => ({ labWalkInRequest: vi.fn(), labWorkItem: vi.fn(), labAccession: vi.fn(), labExecutions: vi.fn(), endLabWalkInForWrongPerson: vi.fn(), findLabWalkIns: vi.fn() }))
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: { incoming: async () => ({ items: [] }) } }))
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})

const ENDS = ['lab.work-item.read', 'lab.walk-in.create', 'lab.result.entered-in-error']
const ONE = '/provider/laboratory/requests/lr-1', WRONG = `${ONE}/wrong-person`
const END = 'End the whole request', WHAT = 'What happened?', WHY = 'The form was given to another person'
const QUESTION = 'Does this result need a doctor now?', URGENT = /^(Potassium: )?This result was marked as needing a doctor now\. Find out whose sample it was/
const NOT_FOUND = 'If you can’t find out, phone the person named on this request now, without giving the result: they should go to a hospital now.'
const sample = { collectedAt: '2027-01-01T08:30:00.000Z', drawnBy: 'Nurse Example', fasting: null, medicines: null, pregnant: null, lastPeriod: null }
const FBC = walkInTest('w-1'), TAKEN = walkInTest('w-2', { testName: 'Malaria parasite test', sample })
const POTASSIUM = walkInTest('w-3', { testName: 'Potassium', sample, resultId: 'result-3', giveOut: { paper: 'RESULT_NOT_RELEASED', file: 'RESULT_NOT_RELEASED' } })
const SODIUM = walkInTest('w-4', { testName: 'Sodium', sample, resultId: 'result-4', giveOut: { paper: 'RESULT_NOT_RELEASED', file: 'RESULT_NOT_RELEASED' } })
const revision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({ version: 1, resultType: 'numeric', numericValue: 6.9, textValue: null, unit: 'mmol/L', referenceRange: '3.5-5.1',
  abnormalFlag: 'high', entrySource: 'manual', verificationStatus: 'unverified', releaseStatus: 'not_released', enteredAt: '2027-01-01T10:00:00.000Z', correctionReason: null, ...overrides })
const entered = (id: string, overrides: Partial<LabResult> = {}, of: Partial<LabResultRevision> = {}): LabResult => ({ id, executionId: `execution-${id}`, status: 'entered_unverified', verificationStatus: 'unverified',
  currentVersion: 1, currentReleasedVersion: null, revisions: [revision(of)], ...overrides })
const checked = (id: string) => entered(id, { status: 'verified_not_released', verificationStatus: 'verified' }, { verificationStatus: 'verified', releaseStatus: 'verified_not_released' })
const released = (id: string) => entered(id, { status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1 }, { verificationStatus: 'verified', releaseStatus: 'released', releasedAt: '2027-01-01T10:30:00.000Z' })
const refusal = (status: number, code: string, details: object = {}) => new HidApiError(status, 'not shown', { code, ...details })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })

/** The request as the server has it, its results, and what was ended: each key once. */
let atServer: WalkInRequest
let results: Record<string, LabResult | Error>
let critical: string[] = []
let kept: { key: string; body: WrongPersonInput }[] = []
let answer: Partial<WrongPersonEnded> = {}
const has = (tests: readonly WalkInRequestTest[], more: Partial<WalkInRequest> = {}) => { atServer = { ...walkInRequest({ sex: 'female', dateOfBirth: '1984-06-02' }, tests), ...more } }
async function serve(_facility: string, _request: string, body: WrongPersonInput, key: string): Promise<WrongPersonEnded> {
  const open = atServer.tests.filter(test => !test.ended)
  if (!kept.some(one => one.key === key)) {
    if (open.length === 0) throw refusal(409, 'WORK_ENDED')
    kept.push({ key, body }); atServer = { ...atServer, tests: atServer.tests.map(test => ({ ...test, ended: {} })) }
  }
  return { ended: open.map(test => test.workItemId), withdrawn: open.filter(test => test.resultId).map(test => test.workItemId), linesStay: open.filter(test => test.sample).map(test => test.workItemId),
    refundDueKobo: 0, swapQuestion: open.some(test => test.sample), ...answer }
}

const Where = () => { const { pathname } = useLocation(); return <output data-testid="where" hidden>{pathname}</output> }
const where = () => screen.getByTestId('where').textContent
const site = (route = WRONG) => renderDept(<><Frame><Routes><Route path="/provider/laboratory/requests/*" element={<Requests />} /></Routes></Frame><Where /></>, { route })
async function open(tests: readonly WalkInRequestTest[], more: Partial<WalkInRequest> = {}) {
  has(tests, more)
  const view = site()
  await screen.findByRole('button', { name: END })
  return view
}
const press = async (name: string | RegExp = END, place: HTMLElement = document.body) => { await act(async () => { const button = within(place).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
const follow = async (name: string | RegExp, at = 0) => { await act(async () => { const link = screen.getAllByRole('link', { name })[at]!; link.focus(); fireEvent.click(link) }) }
const why = (value = WHY) => fireEvent.change(screen.getByLabelText(WHAT), { target: { value } })
const text = () => document.body.textContent!
const focused = () => document.activeElement?.textContent
/** The question about one test's result. */
const question = (test: string) => within(screen.getByRole('region', { name: test })).getByRole('radiogroup', { name: QUESTION })
const say = (test: string, said: 'Yes' | 'No') => fireEvent.click(within(question(test)).getByRole('radio', { name: said }))
const lines = () => within(screen.getByRole('list', { name: /^What happens to its tests?$/ })).getAllByRole('listitem').map(row => row.textContent)
const done = () => screen.getByRole('region', { name: 'The request is ended' })
const steps = () => within(done()).queryAllByRole('listitem').map(step => step.textContent)

beforeEach(() => {
  startStaffSessionGeneration()
  session.facility = fakeFacility(ENDS); kept = []; answer = {}; critical = []; results = { 'w-3': entered('result-3'), 'w-4': entered('result-4', {}, { numericValue: 120 }) }
  for (const mock of Object.values(api)) mock.mockReset()
  api.labWalkInRequest.mockImplementation(async () => atServer)
  api.labWorkItem.mockImplementation(async (_facility: string, id: string) => ({ id, accessionId: `accession-${id}`, walkIn: walkInRow({ call: critical.includes(id) ? { about: 'critical', dueAt: null, lateAt: null } as never : null }) }) as unknown as LabWorkItem)
  api.labAccession.mockImplementation(async (_facility: string, id: string) => ({ id, specimens: [{ id: id.replace('accession', 'specimen'), status: 'received' }] }) as unknown as LabAccession)
  api.labExecutions.mockImplementation(async (_facility: string, id: string) => {
    const result = results[id.replace('specimen-', '')]!
    if (result instanceof Error) throw result
    return { items: [{ id: result.executionId, result }] as unknown as LabExecution[] }
  })
  api.endLabWalkInForWrongPerson.mockImplementation(serve)
})
afterEach(() => { vi.restoreAllMocks() })

describe('a request made for the wrong person', () => {
  it('is opened from the request, and says what happens to each of its tests', async () => {
    asBrowsersFocus()
    has([FBC, TAKEN, POTASSIUM, { ...SODIUM, ended: {} }]); site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    await follow('Wrong person')
    await screen.findByRole('button', { name: END })
    expect([where(), focused()]).toEqual([WRONG, 'Wrong person'])
    expect(text()).toContain('Request L-000121')
    expect(text()).toContain('Ada Example (fictional)')
    expect(text()).toContain('Use it only if it was made for somebody else than the person who was here. Is it the same person, with a mistake in the name or the age? Then correct the details.')
    expect(screen.getByRole('link', { name: 'Correct the details' }).getAttribute('href')).toBe(`${ONE}/details`)
    expect(lines()).toEqual(['Full blood countNo sample yet: the test ends, and comes off the bill.', 'Malaria parasite testThe sample was taken: the test ends, and stays on the bill.',
      'PotassiumIt has a result: that is taken back, and the test ends.'])
    expect(api.labWorkItem.mock.calls.map(call => call[1] as string)).toEqual(['w-3'])
    await follow('Back to the request')
    expect([where(), focused()]).toEqual([ONE, 'Request L-000121'])
  })

  it('isn’t offered where every test is over', async () => {
    has([{ ...FBC, ended: {} }]); site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    expect([screen.queryByRole('link', { name: 'Wrong person' }), screen.queryByText('Ask a colleague in the laboratory who can.')]).toEqual([null, null])
  })

  it.each(['lab.walk-in.create', 'lab.result.entered-in-error'])('is for who may make requests and take results back: not without %s', async lacking => {
    session.facility = fakeFacility(ENDS.filter(name => name !== lacking))
    has([FBC]); const view = site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    expect([screen.queryByRole('link', { name: 'Wrong person' }), screen.queryByText('Ask a colleague in the laboratory who can.')]).toEqual([null, null])
    view.unmount(); api.labWalkInRequest.mockClear(); site()
    expect(await screen.findByText('Your role can’t end this request')).toBeTruthy()
    expect(text()).toContain('Ask a colleague in the laboratory who can.')
    expect([api.labWalkInRequest.mock.calls.length, screen.queryByRole('button', { name: END })]).toEqual([0, null])
  })

  it('isn’t there at a real facility', async () => {
    session.facility = { ...fakeFacility(ENDS), id: 'a-real-facility' }
    has([FBC]); site()
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
    expect([screen.queryByRole('button', { name: END }), api.labWalkInRequest.mock.calls.length]).toEqual([null, 0])
  })

  it('is ended with what happened, and says what is on the bill and to give back', async () => {
    answer = { refundDueKobo: 250_000 }
    await open([FBC, TAKEN])
    expect(screen.queryByRole('radiogroup')).toBeNull()
    why('  The form  was given to another person '); await press()
    expect(kept.map(({ body }) => body)).toEqual([{ reason: WHY, criticalAnswers: [] }])
    expect(focused()).toBe('The request is ended')
    expect(done().textContent).toContain('Ended: Full blood count, Malaria parasite test.Still on the bill: Malaria parasite test.Money to give back: ₦2,500.00.')
    expect(done().textContent).not.toMatch(/Taken back|list of calls/)
    expect(steps()).toEqual([expect.stringContaining('Its sample may be someone else’s'), 'The right person needs a new request and a new sample.New request'])
    expect(within(done()).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([['Whose sample is it?', `${ONE}/whose-sample`], ['New request', '/provider/laboratory/new'], ['Back to the request', ONE]])
    expect(sessionStorage.length).toBe(0)
  })

  it('asks for what happened first', async () => {
    await open([FBC])
    why('   too sh '); await press()
    expect([document.activeElement?.id, document.getElementById(document.activeElement!.getAttribute('aria-describedby')!)?.textContent]).toEqual(['lab-wrong-reason', 'Write at least 8 characters.'])
    expect(api.endLabWalkInForWrongPerson).not.toHaveBeenCalled()
    why()
    expect(screen.queryByText('Write at least 8 characters.')).toBeNull()
  })

  it('has no sample to settle where none was taken', async () => {
    await open([FBC]); why(); await press()
    expect(done().textContent).not.toMatch(/someone else’s|Still on the bill|Money to give back/)
    expect(done().textContent).toContain('The right person needs a new request and a new sample.')
  })
})

describe('the results of a request made for the wrong person', () => {
  it('are each asked about where nobody had checked them, with the result beside the question', async () => {
    results['w-4'] = checked('result-4')
    await open([POTASSIUM, SODIUM])
    expect(screen.getAllByRole('radiogroup', { name: QUESTION }).length).toBe(1)
    expect(document.getElementById(question('Potassium').getAttribute('aria-describedby')!)!.textContent).toMatch(/^Potassium.*6\.9/)
    expect(within(question('Potassium')).getAllByRole<HTMLInputElement>('radio').map(one => one.checked)).toEqual([false, false])
    why(); await press()
    expect(within(question('Potassium')).getByText('Answer this first.')).toBeTruthy()
    expect([document.activeElement, api.endLabWalkInForWrongPerson.mock.calls.length]).toEqual([within(question('Potassium')).getByRole('radio', { name: 'Yes' }), 0])
    say('Potassium', 'No'); await press()
    expect(kept.map(({ body }) => body.criticalAnswers)).toEqual([[{ workItemId: 'w-3', critical: false }]])
  })

  it('have the patient of an urgent one found first, and say who was told', async () => {
    session.facility = fakeFacility([...ENDS, 'lab.result.enter'])
    results['w-4'] = released('result-4')
    await open([POTASSIUM, SODIUM])
    say('Potassium', 'Yes'); why(); await press()
    expect(done().textContent).toContain('Taken back: Potassium, Sodium.')
    expect(steps()[0]).toMatch(/^Potassium: This result was marked as needing a doctor now\. Find out whose sample it was/)
    expect(steps().filter(step => URGENT.test(step!)).length).toBe(1)
    expect(steps()[1]).toBe(NOT_FOUND)
    expect(steps()[2]).toContain('Its sample may be someone else’s')
    expect(steps().join(' ')).toContain('Tell anyone who has a printed copy not to use it.')
    // Nobody is handed this result: the right person gets a new request and a new sample.
    expect([steps().includes('Check the tests ordered or handled with it.'), text().includes('Make sure the right person gets their result')]).toEqual([true, false])
    // One new request is made for all of them, and that stands by itself.
    expect(steps().join(' ')).not.toMatch(/make a new request/i)
    expect(within(done()).getByRole('link', { name: 'Open the calls' }).getAttribute('href')).toBe('/provider/laboratory')
  })

  it.each([['a child', { value: 6, unit: 'years' }], ['somebody of unknown age', null]] as const)('have the adult named for %s phoned, where nobody can tell whose sample it was', async (_who, age) => {
    await open([POTASSIUM], walkInRequest({ sex: 'female', dateOfBirth: null, age }, [POTASSIUM])); say('Potassium', 'Yes'); why(); await press()
    expect(steps()[1]).toBe('If you can’t find out, phone the person named on this request now, or the adult named for a child, without giving the result: they should go to a hospital now.')
  })

  it('have each urgent one said, with its test', async () => {
    await open([POTASSIUM, SODIUM]); say('Potassium', 'Yes'); say('Sodium', 'Yes'); why(); await press()
    // What to do where nobody can tell is said once, after all of them.
    expect(steps().slice(0, 4).map(step => step!.slice(0, 24))).toEqual(['Potassium: This result w', 'Sodium: This result was ', 'If you can’t find out, p', 'Its sample may be someon'])
    expect(steps().filter(step => step === NOT_FOUND).length).toBe(1)
    expect(steps().slice(2).join(' ')).not.toContain('needing a doctor now')
  })

  // Somebody else may have marked it: on the flag, at its check, or when the patient was warned.
  it('have one urgent that the laboratory’s server says was marked, as after a “Yes”', async () => {
    answer = { critical: ['w-4'] }
    await open([POTASSIUM, SODIUM]); say('Potassium', 'No'); say('Sodium', 'No'); why(); await press()
    expect(steps()[0]).toMatch(/^Sodium: This result was marked as needing a doctor now\. Find out whose sample it was/)
    expect([steps()[1], steps().filter(step => step!.includes('needing a doctor now')).length]).toEqual([NOT_FOUND, 1])
  })

  // Of a corrected one the server also says it where the patient was phoned about the version before.
  it('say of a corrected one only that it needed a doctor', async () => {
    answer = { critical: ['w-4'] }
    await open([POTASSIUM, { ...SODIUM, resultVersion: 2 }]); say('Potassium', 'No'); say('Sodium', 'No'); why(); await press()
    expect(steps()[0]).toMatch(/^Sodium: This result needed a doctor now\. Find out whose sample it was/)
  })

  it.each([['says that none was', { critical: [] }], ['doesn’t say it', {}]] as const)('have a “Yes” count as before where the server %s', async (_what, said) => {
    answer = said
    await open([POTASSIUM]); say('Potassium', 'Yes'); why(); await press()
    expect([URGENT.test(steps()[0]!), steps()[1]]).toEqual([true, NOT_FOUND])
  })

  it('have nothing urgent after a “No”', async () => {
    await open([POTASSIUM]); say('Potassium', 'No'); why(); await press()
    expect([steps().some(step => URGENT.test(step!)), text().includes('If you can’t find out')]).toEqual([false, false])
    expect(steps()).toContain('It was not released. If you phoned it to anyone, phone them again.')
    expect(within(done()).queryByRole('link', { name: 'Open the calls' })).toBeNull()
  })

  it.each([['the list of work', ['w-3'], {}], ['the way it may be given out', [], { giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } }]] as const)(
    'are urgent too where a checker had said so, which %s tells', async (_what, listed, more) => {
      critical = [...listed]; results['w-3'] = checked('result-3')
      await open([{ ...POTASSIUM, ...more }])
      expect(screen.queryByRole('radiogroup')).toBeNull()
      why(); await press()
      expect(steps()[0]).toMatch(URGENT)
    })

  it.each([['was put on it while the page was open', [], ['w-3']], ['went off it then', ['w-3'], []]] as const)('are urgent too where the call about them %s', async (_what, before, after) => {
    critical = [...before]; results['w-3'] = checked('result-3')
    await open([POTASSIUM]); why(); critical = [...after]; await press()
    expect(steps()[0]).toMatch(URGENT)
  })

  // The page would otherwise have nothing to answer, and no press could ever be taken.
  it('are asked about where the server asks, whatever the page makes of them', async () => {
    results['w-3'] = entered('result-3', { status: 'entered_in_error' })
    api.endLabWalkInForWrongPerson.mockRejectedValueOnce(refusal(422, 'CRITICAL_ANSWER_NEEDED', { details: [{ field: 'tests', messages: ['w-3'] }] }))
    await open([POTASSIUM]); why(); await press(); say('Potassium', 'No'); await press()
    expect(kept.map(({ body }) => body.criticalAnswers)).toEqual([[{ workItemId: 'w-3', critical: false }]])
  })

  it('are asked about where they can’t be read either, and says so', async () => {
    results['w-3'] = refusal(503, 'UNAVAILABLE')
    await open([POTASSIUM, { ...SODIUM, giveOut: { paper: null, file: null } }])
    expect(screen.getAllByRole('radiogroup').length).toBe(2)
    // Nobody says “No” to a value they can't see: that stands at the question, and is read out with it.
    expect(screen.getByRole('region', { name: 'Potassium' }).textContent).toContain('The result can’t be shown just now. Open the test to see it.If you can’t see it, answer Yes.')
    expect(document.getElementById(question('Potassium').getAttribute('aria-describedby')!)!.textContent).toContain('If you can’t see it, answer Yes.')
    expect(screen.getByRole('region', { name: 'Sodium' }).textContent).not.toContain('If you can’t see it')
    say('Potassium', 'Yes'); say('Sodium', 'No'); why(); await press()
    expect(kept[0]!.body.criticalAnswers).toEqual([{ workItemId: 'w-3', critical: true }, { workItemId: 'w-4', critical: false }])
  })

  it('aren’t asked about where they can’t be read and were given out, nor once they can be', async () => {
    results['w-3'] = refusal(503, 'UNAVAILABLE')
    await open([{ ...POTASSIUM, giveOut: { paper: null, file: null } }])
    expect(screen.queryByRole('radiogroup')).toBeNull()
    why(); results['w-3'] = released('result-3'); await press()
    expect([kept.length, screen.queryByRole('radiogroup')]).toEqual([0, null])
    await press()
    expect(kept.map(({ body }) => body.criticalAnswers)).toEqual([[]])
  })

  it.each([['can be read', () => { results['w-3'] = entered('result-3', { status: 'entered_in_error' }) }], ['can’t', () => { results['w-3'] = refusal(503, 'UNAVAILABLE') }]] as const)('aren’t taken back again where they were before, and nothing is asked of one that %s', async (_what, set) => {
    set(); answer = { withdrawn: [] }
    await open([{ ...POTASSIUM, giveOut: { paper: 'RESULT_WITHDRAWN', file: 'RESULT_WITHDRAWN' } }])
    expect([lines(), screen.queryByRole('radiogroup')]).toEqual([['PotassiumIts result was taken back before: the test ends.'], null])
  })

  it('may have one name between them', async () => {
    const problem = vi.spyOn(console, 'error')
    await open([{ ...POTASSIUM, testName: 'Laboratory test' }, { ...SODIUM, testName: 'Laboratory test' }])
    for (const yes of screen.getAllByRole('radio', { name: 'Yes' })) fireEvent.click(yes)
    why(); await press()
    expect([steps().filter(step => step!.startsWith('Laboratory test: This result')).length, problem.mock.calls]).toEqual([2, []])
  })

  it('have each thing to do said once', async () => {
    await open([POTASSIUM, SODIUM]); say('Potassium', 'No'); say('Sodium', 'No'); why(); await press()
    expect([steps().length > 1, new Set(steps()).size]).toEqual([true, steps().length])
  })

  it('are shown as they are where the server asks about one that changed just then', async () => {
    results['w-3'] = checked('result-3')
    await open([POTASSIUM]); why()
    api.endLabWalkInForWrongPerson.mockImplementationOnce(async (): Promise<never> => {
      results['w-3'] = entered('result-3', { currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 8.4 })] })
      throw refusal(422, 'CRITICAL_ANSWER_NEEDED', { details: [{ field: 'tests', messages: ['w-3'] }] })
    })
    await press()
    expect(screen.getByRole('region', { name: 'Potassium' }).textContent).toContain('8.4')
    say('Potassium', 'No'); await press()
    expect(kept.map(({ body }) => body.criticalAnswers)).toEqual([[{ workItemId: 'w-3', critical: false }]])
  })

  it('are asked about where the server asks, and sent then', async () => {
    results['w-3'] = checked('result-3')
    api.endLabWalkInForWrongPerson.mockRejectedValueOnce(refusal(422, 'CRITICAL_ANSWER_NEEDED', { details: [{ field: 'tests', messages: ['w-3'] }] }))
    await open([POTASSIUM]); why(); await press()
    expect(focused()).toContain('Nothing was saved. Say first of each result above whether it needs a doctor now.')
    say('Potassium', 'Yes'); await press()
    expect(kept.map(({ body }) => body.criticalAnswers)).toEqual([[{ workItemId: 'w-3', critical: true }]])
    const keys = api.endLabWalkInForWrongPerson.mock.calls.map(call => call[3] as string)
    expect(keys[0]).not.toBe(keys[1])
  })
})

describe('a result that can’t be shown', () => {
  const unread = () => { results['w-3'] = refusal(503, 'UNAVAILABLE') }
  const reads = (numericValue: number, more: Partial<LabResult> = {}, of: Partial<LabResultRevision> = {}) => { results['w-3'] = entered('result-3', more, { numericValue, ...of }) }
  const sent = () => kept.map(({ body }) => body.criticalAnswers)
  const NOW = 'Nothing was saved: a result can be shown now that couldn’t be shown before. Look at it before you press.'
  const GONE = 'Nothing was saved: a result can’t be shown any more. Look at the page again before you press.'
  const CANT = 'The result can’t be shown just now. Open the test to see it.'

  it.each([['after a “Yes”', POTASSIUM, 'Yes'], ['where a checker had said so', { ...POTASSIUM, giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } }, null]] as const)('is urgent all the same %s', async (_what, test, said) => {
    unread(); await open([test]); if (said) say('Potassium', said); why(); await press()
    expect(steps()[0]).toMatch(URGENT)
    // The only one: its name stands above already.
    expect(steps()[0]).toMatch(/^This result was marked/)
  })

  it.each([['was given out', null, true], ['was never released', 'RESULT_NOT_RELEASED', false]] as const)('%s, and who is to be told goes by that', async (_what, paper, out) => {
    unread(); await open([{ ...POTASSIUM, giveOut: { paper, file: paper } }]); if (!out) say('Potassium', 'No'); why(); await press()
    expect([steps().includes('Tell anyone who has a printed copy not to use it.'), steps().includes('It was not released. If you phoned it to anyone, phone them again.')]).toEqual([out, !out])
  })

  it('is asked about where its correction waits', async () => {
    unread(); await open([{ ...POTASSIUM, giveOut: { paper: 'CORRECTION_WAITING', file: 'CORRECTION_WAITING' } }]); say('Potassium', 'Yes'); why(); await press()
    expect([sent(), steps().includes('Tell anyone who has a printed copy not to use it.')]).toEqual([[[{ workItemId: 'w-3', critical: true }]], true])
  })

  it.each([['as the page opened', false], ['at the press', true]])('says what to do by what it was, where it could be read only %s', async (_what, later) => {
    const was = () => reads(8.4, { status: 'released', currentReleasedVersion: 1 }, { abnormalFlag: 'critical_candidate', releaseStatus: 'released' })
    if (later) unread(); else was()
    await open([{ ...POTASSIUM, giveOut: { paper: null, file: null } }]); why()
    if (later) was(); else unread()
    await press(); if (later) { expect(kept.length).toBe(0); unread(); await press() }
    expect([sent(), /^This value was critical\. Find out whose sample it was/.test(steps()[0]!)]).toEqual([[[]], true])
  })

  it.each([['to answer', POTASSIUM, {}], ['to answer, which was checked meanwhile', POTASSIUM, { status: 'verified_not_released' }], ['that nobody was asked about', { ...POTASSIUM, giveOut: { paper: null, file: null } }, { currentReleasedVersion: 1 }]] as const)(
    'is looked at before anything is sent once it can be: one %s', async (_what, test, more) => {
      unread(); await open([test]); const asked = screen.queryByRole('radiogroup') !== null; if (asked) say('Potassium', 'No'); why()
      reads(8.4, more); await press()
      expect([focused(), kept.length]).toEqual([`Error: ${NOW}`, 0])
      const again = more && 'status' in more ? null : question('Potassium')
      if (again) { expect([text().includes('8.4'), within(again).queryByRole('radio', { checked: true })]).toEqual([true, null]); say('Potassium', 'Yes') }
      await press()
      expect(sent()).toEqual([again ? [{ workItemId: 'w-3', critical: true }] : []])
    })

  it.each([['to answer', entered('result-3')], ['that was checked', checked('result-3')]])('any more is asked about as it is now, and can be ended all the same: one %s', async (_what, was) => {
    results['w-3'] = was; await open([POTASSIUM]); if (screen.queryByRole('radiogroup')) say('Potassium', 'Yes'); why(); unread(); await press()
    expect([focused(), kept.length, text().includes('6.9'), text().includes(CANT), within(question('Potassium')).queryByRole('radio', { checked: true })]).toEqual([`Error: ${GONE}`, 0, false, true, null])
    say('Potassium', 'No'); await press()
    expect(sent()).toEqual([[{ workItemId: 'w-3', critical: false }]])
  })

  it('any more goes by the newest that was read', async () => {
    const answers = async () => { if (screen.queryByRole('radiogroup')) say('Potassium', 'No'); await press() }
    await open([POTASSIUM]); why(); say('Potassium', 'No')
    results['w-3'] = entered('result-3', { currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 8.4, abnormalFlag: 'critical_candidate' })] })
    await press(); unread(); await answers(); await answers()
    expect([kept.length, /^This value was critical\./.test(steps()[0]!)]).toEqual([1, true])
  })

  it('sends nobody to a hospital where only an earlier version was critical, and the value now was answered with “No”', async () => {
    const corrected = (now: Partial<LabResultRevision>) => entered('result-3', { currentVersion: 2, revisions: [revision({ abnormalFlag: 'critical_candidate' }), revision({ version: 2, numericValue: 4.1, ...now })] })
    results['w-3'] = corrected({}); await open([POTASSIUM]); say('Potassium', 'No'); why(); await press()
    expect([steps()[0]!.startsWith('An earlier version of this result was critical.'), steps().includes(NOT_FOUND)]).toEqual([true, false])
  })

  it.each([['the value now', () => entered('result-3', {}, { abnormalFlag: 'critical_candidate' })],
    ['the value that was released, with a correction waiting', () => ({ ...released('result-3'), currentVersion: 2, revisions: [{ ...released('result-3').revisions[0]!, abnormalFlag: 'critical_candidate' as const }, revision({ version: 2, numericValue: 4.1 })] })],
  ])('says what to do where nobody can tell, also after a “No”, where %s is flagged critical', async (_what, result) => {
    results['w-3'] = result(); await open([POTASSIUM]); if (screen.queryByRole('radiogroup')) say('Potassium', 'No'); why(); await press()
    expect(steps()[1]).toBe(NOT_FOUND)
  })

  it('any more, and was released meanwhile: those who have a copy are told', async () => {
    results['w-3'] = checked('result-3'); await open([POTASSIUM]); why()
    unread(); atServer = { ...atServer, tests: [{ ...POTASSIUM, giveOut: { paper: null, file: null } }] }; await press(); await press()
    expect(steps()).toContain('Tell anyone who has a printed copy not to use it.')
  })

  it('just now, but was given out and seen, doesn’t hold the press back, whatever else is looked at again', async () => {
    const GIVEN = { ...POTASSIUM, giveOut: { paper: null, file: null } }
    results['w-3'] = released('result-3'); await open([GIVEN, SODIUM]); say('Sodium', 'No'); why()
    unread(); results['w-4'] = entered('result-4', { currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 130 })] }); await press()
    expect([focused(), text().includes('6.9'), text().includes(CANT)]).toEqual([expect.stringContaining('The request changed while this page was open'), true, false])
    say('Sodium', 'No'); await press()
    expect(kept.length).toBe(1)
  })

  it.each([['another version', { resultVersion: 2 }], ['another result', { resultId: 'result-3b' }], ['one that was taken back', { giveOut: { paper: 'RESULT_WITHDRAWN', file: 'RESULT_WITHDRAWN' } }]] as const)('just now isn’t taken for what was seen where the request has %s', async (_what, by) => {
    const GIVEN = { ...POTASSIUM, resultVersion: 1, giveOut: { paper: null, file: null } }
    results['w-3'] = released('result-3'); await open([GIVEN, FBC]); why()
    unread(); atServer = { ...atServer, tests: [{ ...GIVEN, ...by }, FBC] }; await press()
    expect([kept.length, text().includes('6.9')]).toEqual([0, false])
  })

  it('just now, but was given out and seen: its correction is asked about all the same', async () => {
    results['w-3'] = released('result-3'); await open([{ ...POTASSIUM, giveOut: { paper: null, file: null } }]); why()
    unread(); atServer = { ...atServer, tests: [{ ...POTASSIUM, giveOut: { paper: 'CORRECTION_WAITING', file: 'CORRECTION_WAITING' } }] }; await press()
    expect([kept.length, text().includes(CANT), within(question('Potassium')).queryByRole('radio', { checked: true })]).toEqual([0, true, null])
  })

  it('just now, but was given out and seen: where the server asks about it, the old value isn’t what “No” is said to', async () => {
    const HELD = { ...POTASSIUM, resultVersion: 1, giveOut: { paper: 'SWAP_OPEN', file: 'SWAP_OPEN' } }
    results['w-3'] = released('result-3'); await open([HELD]); why(); unread()
    api.endLabWalkInForWrongPerson.mockImplementationOnce(async (): Promise<never> => {
      api.labWalkInRequest.mockRejectedValueOnce(lost())
      throw refusal(422, 'CRITICAL_ANSWER_NEEDED', { details: [{ field: 'tests', messages: ['w-3'] }] })
    })
    await press(); say('Potassium', 'No'); await press()
    expect([kept.length, focused()]).toEqual([0, `Error: ${GONE}`])
  })

  it('and was taken back before isn’t to be looked at once it can be read', async () => {
    unread(); await open([{ ...POTASSIUM, giveOut: { paper: 'RESULT_WITHDRAWN', file: 'RESULT_WITHDRAWN' } }, FBC]); why()
    results['w-3'] = entered('result-3', { status: 'entered_in_error' }); await press()
    expect(kept.length).toBe(1)
  })

  it('says so before it is ended too, where nobody is asked about it', async () => {
    unread(); await open([{ ...POTASSIUM, giveOut: { paper: 'SWAP_OPEN', file: 'SWAP_OPEN' } }])
    expect(lines()).toEqual([`PotassiumIt has a result: that is taken back, and the test ends.${CANT}`])
  })

  it('and was checked by the time it can be: the value is shown, and the “Yes” counts', async () => {
    unread(); await open([POTASSIUM]); say('Potassium', 'Yes'); why(); results['w-3'] = checked('result-3'); await press()
    expect([focused(), screen.queryByRole('radiogroup'), lines()[0]]).toEqual([`Error: ${NOW}`, null, expect.stringContaining('6.9')])
    await press()
    expect([sent(), URGENT.test(steps()[0]!)]).toEqual([[[]], true])
  })

  it('any more, as something else changed, keeps the flag that was read', async () => {
    critical = ['w-3']; results['w-3'] = checked('result-3')
    await open([POTASSIUM, SODIUM]); say('Sodium', 'No'); why()
    const was = api.labWorkItem.getMockImplementation()!
    api.labWorkItem.mockImplementation(async (facility: string, id: string): Promise<LabWorkItem> => { if (id === 'w-3') throw refusal(503, 'UNAVAILABLE'); return was(facility, id) as Promise<LabWorkItem> })
    results['w-4'] = entered('result-4', { currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 130 })] }); await press()
    say('Potassium', 'No'); say('Sodium', 'No'); await press()
    expect(steps()[0]).toMatch(URGENT)
  })

  it('has to be answered again where the request says that it is another version', async () => {
    unread(); await open([{ ...POTASSIUM, resultVersion: 1 }]); say('Potassium', 'No'); why()
    atServer = { ...atServer, tests: [{ ...POTASSIUM, resultVersion: 2 }] }; await press()
    expect([kept.length, focused(), within(question('Potassium')).queryByRole('radio', { checked: true })]).toEqual([0, 'Error: The request changed while this page was open, so nothing was saved. Look at it again before you press.', null])
  })
})

describe('a “Yes” about a result that a colleague took back first', () => {
  const LINE = (test: string) => `${test}: your “Yes” may not be saved, because the result was already taken back. Find out whose sample it was, and phone that patient’s clinician now, or the patient if no doctor asked for it.`
  const ended = () => { atServer = { ...atServer, tests: atServer.tests.map(test => ({ ...test, ended: {} })) } }

  it.each(['Yes', 'No'] as const)('is not lost with the page, where every test is over (%s)', async said => {
    await open([POTASSIUM]); say('Potassium', said); why(); ended(); await press()
    expect(focused()).toBe(`This request was ended already, by a colleague or in an earlier try. What you wrote was not saved.${said === 'Yes' ? LINE('Potassium') + NOT_FOUND : ''}`)
  })

  it.each([['ended', (test: WalkInRequestTest) => ({ ...test, ended: {} })], ['taken back', (test: WalkInRequestTest) => ({ ...test, giveOut: { paper: 'RESULT_WITHDRAWN', file: 'RESULT_WITHDRAWN' } })], ['gone', (test: WalkInRequestTest) => ({ ...test, resultId: null })]] as const)(
    'stays on the page, and comes first once the rest is ended (its result was %s)', async (_what, now) => {
      await open([POTASSIUM, SODIUM]); say('Potassium', 'Yes'); say('Sodium', 'Yes'); why()
      atServer = { ...atServer, tests: [now(POTASSIUM), SODIUM] }; results['w-3'] = entered('result-3', { status: 'entered_in_error' }); await press()
      expect(screen.getByText(`${LINE('Potassium')} ${NOT_FOUND}`).closest('[data-intent]')?.getAttribute('data-intent')).toBe('warning')
      expect(text()).not.toContain(LINE('Sodium'))
      why('The form was given to another patient'); await press()
      expect(steps()[0]).toBe(LINE('Potassium'))
      expect(steps()[1]).toMatch(/This result was marked as needing a doctor now\./)
    })

  it.each([['can', true], ['can’t', false]] as const)('isn’t lost where that result couldn’t be shown, and %s be read by now', async (_what, readable) => {
    results['w-3'] = refusal(503, 'UNAVAILABLE'); await open([POTASSIUM, FBC]); say('Potassium', 'Yes'); why()
    atServer = { ...atServer, tests: [{ ...POTASSIUM, giveOut: { paper: 'RESULT_WITHDRAWN', file: 'RESULT_WITHDRAWN' } }, FBC] }
    if (readable) results['w-3'] = entered('result-3', { status: 'entered_in_error' })
    await press()
    expect([kept.length, text().includes('The request changed while this page was open'), text().includes(LINE('Potassium'))]).toEqual([0, true, true])
    answer = { withdrawn: [] }; await press()
    expect([kept.length, steps()[0], steps()[1]]).toEqual([1, LINE('Potassium'), NOT_FOUND])
  })

  it('counts as well where it was checked first, and then ended', async () => {
    await open([POTASSIUM]); say('Potassium', 'Yes'); why(); results['w-3'] = checked('result-3'); await press(); ended(); await press()
    expect(focused()).toContain(LINE('Potassium'))
  })

  it('is said once, also where the server says that it took it back now', async () => {
    await open([POTASSIUM, SODIUM]); say('Potassium', 'Yes'); say('Sodium', 'No'); why()
    atServer = { ...atServer, tests: [{ ...POTASSIUM, giveOut: { paper: 'RESULT_WITHDRAWN', file: 'RESULT_WITHDRAWN' } }, SODIUM] }; results['w-3'] = entered('result-3', { status: 'entered_in_error' })
    answer = { withdrawn: ['w-3', 'w-4'] }; await press(); await press()
    expect(steps().filter(step => step!.startsWith('Potassium: '))).toEqual([LINE('Potassium')])
  })

  it('leaves no question behind, where the server had asked it', async () => {
    results['w-3'] = checked('result-3')
    api.endLabWalkInForWrongPerson.mockRejectedValueOnce(refusal(422, 'CRITICAL_ANSWER_NEEDED', { details: [{ field: 'tests', messages: ['w-3'] }] }))
    await open([POTASSIUM, FBC]); why(); await press(); say('Potassium', 'Yes')
    atServer = { ...atServer, tests: [{ ...POTASSIUM, resultId: null, giveOut: null }, FBC] }; await press()
    expect([screen.queryByRole('radiogroup'), text().includes(LINE('Potassium'))]).toEqual([null, true])
    await press()
    expect(kept.map(({ body }) => body.criticalAnswers)).toEqual([[]])
  })

  it('is said of none that was only checked', async () => {
    await open([POTASSIUM]); say('Potassium', 'Yes'); why(); results['w-3'] = checked('result-3'); await press()
    expect(text()).not.toContain('may not be saved')
    await press()
    expect(steps()[0]).toMatch(URGENT)
  })
})

describe('a request that changed while the page was open', () => {
  const LOOK = 'The request changed while this page was open, so nothing was saved. Look at it again before you press.'
  const changes: readonly (readonly [string, () => void, string])[] = [
    ['its details', () => { atServer = { ...atServer, detailsVersion: 2, details: { ...atServer.details, name: 'Ada Exampel' } } }, 'Ada Exampel'],
    ['a sample', () => { atServer = { ...atServer, tests: [{ ...FBC, sample }, POTASSIUM] } }, 'The sample was taken: the test ends, and stays on the bill.'],
    ['a test that ended', () => { atServer = { ...atServer, tests: [{ ...FBC, ended: {} }, POTASSIUM] } }, 'What happens to its test'],
    ['a result that was entered', () => { atServer = { ...atServer, tests: [{ ...FBC, resultId: 'result-1' }, POTASSIUM] } }, 'Full blood countIt has a result'],
    ['a result', () => { results['w-3'] = entered('result-3', { currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 8.4 })] }) }, '8.4'],
    ['a result that was checked', () => { results['w-3'] = checked('result-3') }, 'It has a result'],
  ]
  it.each(changes)('is looked at again first: %s', async (_what, change, shown) => {
    await open([FBC, POTASSIUM]); say('Potassium', 'No'); why(); change(); await press()
    expect([api.endLabWalkInForWrongPerson.mock.calls.length, focused()]).toEqual([0, expect.stringContaining(LOOK)])
    expect(text()).toContain(shown)
    expect(screen.getByLabelText<HTMLTextAreaElement>(WHAT).value).toBe(WHY)
    why(`${WHY}, twice`)
    expect(text()).not.toContain(LOOK)
  })

  it('has the question asked again of another value', async () => {
    await open([POTASSIUM]); say('Potassium', 'No'); why()
    results['w-3'] = entered('result-3', { currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 8.4 })] }); await press()
    expect(within(question('Potassium')).getAllByRole<HTMLInputElement>('radio').map(one => one.checked)).toEqual([false, false])
    say('Potassium', 'Yes'); await press()
    expect(kept[0]!.body.criticalAnswers).toEqual([{ workItemId: 'w-3', critical: true }])
  })

  it('shows the newest of a result that was given out', async () => {
    results['w-3'] = released('result-3'); await open([{ ...POTASSIUM, giveOut: { paper: null, file: null } }]); why()
    results['w-3'] = entered('result-3', { status: 'correction_unverified' as LabResult['status'], currentVersion: 2, currentReleasedVersion: 1, revisions: [revision({ releaseStatus: 'released' }), revision({ version: 2, numericValue: 8.4 })] }); await press()
    expect([kept.length, text().includes('8.4'), text().includes(LOOK)]).toEqual([0, true, true])
  })

  it('has the question asked again of another result, though both are a first version', async () => {
    await open([POTASSIUM]); say('Potassium', 'No'); why()
    atServer = { ...atServer, tests: [{ ...POTASSIUM, resultId: 'result-3b' }] }; results['w-3'] = entered('result-3b', {}, { numericValue: 8.4 }); await press()
    expect([text().includes('8.4'), within(question('Potassium')).queryByRole('radio', { checked: true })]).toEqual([true, null])
  })

  it('isn’t ended where it can’t be looked at again', async () => {
    await open([FBC]); why(); api.labWalkInRequest.mockRejectedValueOnce(lost()); await press()
    expect([api.endLabWalkInForWrongPerson.mock.calls.length, focused()]).toEqual([0, expect.stringContaining('Nothing was saved: the request couldn’t be looked at again first. Press the button again.')])
    await press()
    expect(kept.length).toBe(1)
  })

  it('says that it was ended already', async () => {
    await open([FBC]); why(); atServer = { ...atServer, tests: [{ ...FBC, ended: {} }] }; await press()
    expect(focused()).toBe('This request was ended already, by a colleague or in an earlier try. What you wrote was not saved.')
    expect([api.endLabWalkInForWrongPerson.mock.calls.length, screen.queryByRole('button', { name: END })]).toEqual([0, null])
  })

  it('says as it opens that there is nothing left to end', async () => {
    has([{ ...FBC, ended: {} }]); site()
    expect(await screen.findByText('Every test of this request is cancelled or ended already.')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Back to the request' }).length).toBe(2)
  })

  it('shows what is left where the server found a test ended', async () => {
    await open([FBC, TAKEN]); why()
    api.endLabWalkInForWrongPerson.mockImplementationOnce(async (): Promise<never> => { atServer = { ...atServer, tests: [{ ...FBC, ended: {} }, TAKEN] }; throw refusal(409, 'WORK_ENDED') })
    await press()
    expect(focused()).toContain('Nothing was saved: a test of this request was cancelled or ended already.')
    expect(lines()).toEqual([expect.stringContaining('Malaria parasite test')])
    await press()
    expect(kept.length).toBe(1)
  })
})

describe('where it isn’t known if it was ended', () => {
  const UNKNOWN = 'We don’t know yet if this was saved'
  it('sends the same press again, and nothing else until then', async () => {
    await open([POTASSIUM]); say('Potassium', 'Yes'); why()
    api.endLabWalkInForWrongPerson.mockImplementationOnce(async (...sent: Parameters<typeof serve>) => { await serve(...sent); throw lost() })
    await press()
    expect(text()).toContain(UNKNOWN)
    expect(text()).toContain('Press the same button again: it can’t be saved twice. Your answers stay as they are until we know.')
    expect([screen.getByLabelText(WHAT).matches(':disabled'), within(question('Potassium')).getAllByRole('radio').every(one => one.matches(':disabled'))]).toEqual([true, true])
    const reads = api.labWalkInRequest.mock.calls.length
    answer = { ended: ['w-3'], withdrawn: ['w-3'], linesStay: ['w-3'], swapQuestion: true, replayed: true }
    await press()
    const sent = api.endLabWalkInForWrongPerson.mock.calls
    expect([sent.length, sent[0]![3] === sent[1]![3], JSON.stringify(sent[0]![2]) === JSON.stringify(sent[1]![2])]).toEqual([2, true, true])
    // It may be saved, so what the request is now says nothing of what was sent.
    expect(api.labWalkInRequest.mock.calls.length).toBe(reads)
    expect(steps()[0]).toMatch(URGENT)
    expect(kept.length).toBe(1)
  })

  it('stays so where the next answer doesn’t settle it', async () => {
    await open([FBC]); why()
    api.endLabWalkInForWrongPerson.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(429, 'RATE_LIMITED'))
    await press(); await press()
    expect(text()).toContain(UNKNOWN)
    await press()
    expect(focused()).toBe('The request is ended')
    expect(new Set(api.endLabWalkInForWrongPerson.mock.calls.map(call => call[3])).size).toBe(1)
  })

  it('asks before they leave, and lets them stay', async () => {
    await open([FBC]); why(); api.endLabWalkInForWrongPerson.mockRejectedValueOnce(lost()); await press()
    await follow('Back to the request')
    const sheet = screen.getByRole('dialog', { name: 'Leave this page?' })
    expect(sheet.textContent).toContain('We don’t know yet if this was saved. Request L-000121 shows if its tests are ended.')
    await press('Cancel', sheet)
    expect(where()).toBe(WRONG)
    await follow('Back to the request'); await press('Leave this page', screen.getByRole('dialog'))
    await waitFor(() => expect(where()).toBe(ONE))
  })

  it('keeps the focus on the button where it was sent from a box', async () => {
    await open([POTASSIUM]); say('Potassium', 'No'); why(); api.endLabWalkInForWrongPerson.mockRejectedValueOnce(lost())
    const no = within(question('Potassium')).getByRole('radio', { name: 'No' })
    no.focus(); await act(async () => { fireEvent.submit(no.closest('form')!) })
    expect([focused(), document.activeElement?.tagName]).toEqual([END, 'BUTTON'])
  })

  it('takes a second press while it is saved for nothing', async () => {
    let answerIt!: () => void
    await open([FBC]); why()
    api.endLabWalkInForWrongPerson.mockImplementationOnce((...sent: Parameters<typeof serve>) => new Promise<void>(go => { answerIt = go }).then(() => serve(...sent)))
    await press(); await press('Saving…')
    expect(api.endLabWalkInForWrongPerson.mock.calls.length).toBe(1)
    await act(async () => answerIt())
    expect(focused()).toBe('The request is ended')
  })

  it('says why after a refusal, and the next press is a new one', async () => {
    await open([FBC]); why(); api.endLabWalkInForWrongPerson.mockRejectedValueOnce(refusal(403, 'FORBIDDEN')); await press()
    expect(text()).not.toContain(UNKNOWN)
    expect([document.activeElement?.querySelector('[data-intent]')?.getAttribute('data-intent'), focused()!.length > 20]).toEqual(['error', true])
    await press()
    const keys = api.endLabWalkInForWrongPerson.mock.calls.map(call => call[3] as string)
    expect([kept.length, keys[0] === keys[1]]).toEqual([1, false])
  })
})
