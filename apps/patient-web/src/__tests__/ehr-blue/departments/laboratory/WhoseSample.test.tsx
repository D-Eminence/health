import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes, useLocation } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { FoundRequest, SwapAnswerInput, WalkInRequest } from '../../../../staff/labWalkIns'
import { startStaffSessionGeneration } from '../../../../staff/session'
import { MaySwapped } from '../../../../ehr-blue/departments/laboratory/MaySwapped'
import { Requests } from '../../../../ehr-blue/departments/laboratory/Requests'
import { asBrowsersFocus, Frame } from '../framed'
import { fakeFacility, renderDept, walkInRequest, walkInTest, type FakeFacility } from '../harness'

/*
 * Whose sample is it? (laboratory/requests/:id/whose-sample): no, with how they know; or yes, with the other requests it could belong to,
 * which wait then too. Every person, number and facility here is made up.
 */
const api = vi.hoisted(() => ({ labWalkInRequest: vi.fn(), findLabWalkIns: vi.fn(), answerLabSwap: vi.fn() }))
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: { incoming: async () => ({ items: [] }) } }))
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})

const ALL = ['lab.work-item.read', 'lab.walk-in.create', 'lab.specimen.reject', 'lab.result.entered-in-error']
const ONE = '/provider/laboratory/requests/lr-1', WHOSE = `${ONE}/whose-sample`
const sample = { collectedAt: '2027-01-01T08:30:00.000Z', drawnBy: 'Nurse Example', fasting: null, medicines: null, pregnant: null, lastPeriod: null }
const FBC = walkInTest('w-1', { sample, takeAgain: true }), MALARIA = walkInTest('w-2', { testName: 'Malaria parasite test', sample, tube: 'Grey top, 1 tube' })
const refusal = (status: number, code: string) => new HidApiError(status, 'not shown', { code })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })
const found = (number: number, name: string, overrides: Partial<FoundRequest> = {}): FoundRequest => ({
  id: `lr-${number}`, number: `L-${String(number).padStart(6, '0')}`, takenAt: '2027-01-01T08:00:00.000Z', name, sex: 'male', dateOfBirth: null, age: { value: 30, unit: 'years' }, tests: ['Widal test'], ended: false, ...overrides,
})
const BOLA = found(7, 'Bola Example'), CHIDI = found(8, 'Chidi Example'), OWN = found(1, 'Ada Example (fictional)')

/** The request as the server has it, and the answers it saved: each key once. */
let atServer: WalkInRequest
let kept: { key: string; body: SwapAnswerInput }[] = []
const has = (more: Partial<WalkInRequest> = {}) => { atServer = { ...walkInRequest({ sex: 'female', dateOfBirth: '1984-06-02' }, [FBC, MALARIA]), swap: 'asked', ...more } }
async function serve(_facility: string, _request: string, body: SwapAnswerInput, key: string) {
  if (kept.some(one => one.key === key)) return { replayed: true }
  if (!atServer.swap) throw refusal(409, 'NOT_ASKED')
  const becomes = body.answer === 'yes' ? 'named' : null
  kept.push({ key, body }); atServer = { ...atServer, swap: becomes }
  return { swap: becomes }
}

const Where = () => { const { pathname } = useLocation(); return <output data-testid="where" hidden>{pathname}</output> }
const where = () => screen.getByTestId('where').textContent
const site = (route = WHOSE) => renderDept(<><Frame><Routes><Route path="/provider/laboratory/requests/*" element={<Requests />} /></Routes></Frame><Where /></>, { route })
async function open(more: Partial<WalkInRequest> = {}) {
  has(more)
  const view = site()
  await screen.findByRole('heading', { name: /^Could (the sample in doubt|a sample of this request) be someone else’s\?$/ })
  return view
}
const press = async (name: string | RegExp, place: HTMLElement = document.body) => { await act(async () => { const button = within(place).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
const follow = async (name: string | RegExp, at = 0) => { await act(async () => { const link = screen.getAllByRole('link', { name })[at]!; link.focus(); fireEvent.click(link) }) }
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const tick = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }))
const SEARCH = 'The other request’s number, phone number or name'
const search = async (text: string) => { type(SEARCH, text); await press('Search') }
const focused = () => document.activeElement?.textContent
/** What is said at the box that has the focus, and which box it is. */
const wrong = () => [document.activeElement?.id, document.getElementById(document.activeElement?.getAttribute('aria-describedby') ?? '')?.textContent]
const ticks = () => screen.getAllByRole<HTMLInputElement>('checkbox').map(box => [box.closest('label')!.textContent, box.checked])

beforeEach(() => {
  startStaffSessionGeneration()
  session.facility = fakeFacility(ALL); kept = []
  for (const mock of Object.values(api)) mock.mockReset()
  api.labWalkInRequest.mockImplementation(async () => atServer)
  api.answerLabSwap.mockImplementation(serve)
  api.findLabWalkIns.mockImplementation(async (_facility: string, q: string) => ({ items: q === 'Chidi' ? [CHIDI] : [BOLA, OWN], nextPage: null }))
})
afterEach(() => { vi.restoreAllMocks() })

describe('whose sample it is', () => {
  it('is asked from the request, with what there is to know of its samples', async () => {
    asBrowsersFocus()
    has(); site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    await follow('Whose sample is it?')
    expect([where(), focused()]).toEqual([WHOSE, 'Whose sample is it?'])
    expect(within(screen.getByRole('list', { name: 'The samples' })).getAllByRole('listitem').map(row => row.textContent)).toEqual([
      expect.stringMatching(/^Full blood count.*drawn 1 Jan 2027, 09:30 by Nurse ExampleMarked as no good\.$/), expect.stringMatching(/^Malaria parasite testGrey top, 1 tube · drawn 1 Jan 2027, 09:30 by Nurse Example$/)])
    expect(document.body.textContent).toContain('Nothing of this request is given out until this is settled. Not sure yet? Leave it open.')
    await follow('Back to the request')
    expect([where(), focused()]).toEqual([ONE, 'Request L-000121'])
  })

  it('shows a tube once, also where it is no good for only one of its tests', async () => {
    await open({ tests: [FBC, { ...MALARIA, tube: FBC.tube }] })
    expect(within(screen.getByRole('list', { name: 'The sample' })).getAllByRole('listitem').map(row => row.textContent)).toEqual([
      expect.stringMatching(/^Full blood count, Malaria parasite test.*Marked as no good for Full blood count\.$/)])
  })

  it('takes a no with how they know, and says what is left to take', async () => {
    await open()
    await press('Save')
    expect(wrong()).toEqual(['lab-whose-no', 'Choose one.'])
    choose('No, it is theirs')
    expect(screen.queryByText('Choose one.')).toBeNull()
    await press('Save')
    expect(wrong()).toEqual(['lab-whose-reason', 'Write at least 8 characters.'])
    type('How do you know?', '  The label   was read twice '); await press('Save')
    expect(kept.map(({ body }) => body)).toEqual([{ answer: 'no', otherRequestIds: [], reason: 'The label was read twice' }])
    expect(focused()).toBe('Saved: the sample is theirs')
    expect(document.body.textContent).toContain('Still to take for L-000121Full blood count: a new sample is needed.')
    expect(document.body.textContent).not.toMatch(/settle the other|Look at the other samples|o longer held|asked again/)
    await follow('Back to the request', -1 + screen.getAllByRole('link', { name: 'Back to the request' }).length)
    expect([where(), focused()]).toEqual([ONE, 'Request L-000121'])
  })

  it('asks for no new sample of a test that is over', async () => {
    await open({ tests: [FBC, { ...MALARIA, takeAgain: true, ended: {} }] })
    choose('No, it is theirs'); type('How do you know?', 'The label is right'); await press('Save')
    expect(document.body.textContent).toContain('Still to take for L-000121Full blood count: a new sample is needed.')
  })

  it('takes a yes with the requests it could belong to, and leads to each of them', async () => {
    await open()
    choose('Yes, it could be')
    await press('Save')
    expect(wrong()).toEqual(['lab-pick', 'Find the other request, then tick it.'])
    await search('ab')
    expect(wrong()).toEqual(['lab-pick', 'Type a request number, a phone number, or at least 3 letters of a name.'])
    type(SEARCH, 'Exa')
    expect(screen.queryByText(/at least 3 letters/)).toBeNull()
    await search('Example')
    // The request itself is none of them.
    expect([screen.getByText(/^1 other request for/).textContent, ticks()]).toEqual(['1 other request for “Example”.', [['Bola Example30 y · Male · Widal testL-000007 · 1 Jan 2027', false]]])
    tick(/^Bola/); await search('Chidi')
    expect(ticks().map(([, on]) => on)).toEqual([true, false])
    tick(/^Chidi/); await search('Chidi')
    expect(ticks()).toHaveLength(2)
    // Unticked by mistake: still there to tick again.
    tick(/^Bola/)
    expect(ticks().map(([, on]) => on)).toEqual([false, true])
    tick(/^Bola/)
    type('What happened?', 'Two tubes lay together'); await press('Save')
    expect(kept.map(({ body }) => body)).toEqual([{ answer: 'yes', otherRequestIds: ['lr-8', 'lr-7'], reason: 'Two tubes lay together' }])
    expect(focused()).toBe('Saved: it could be someone else’s')
    expect(screen.getAllByRole('link', { name: /^Whose sample is it\?/ }).map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Whose sample is it?: Chidi Example, L-000008', '/provider/laboratory/requests/lr-8/whose-sample'], ['Whose sample is it?: Bola Example, L-000007', '/provider/laboratory/requests/lr-7/whose-sample']])
    // The one that is marked already is to be taken again, and the other is still in use.
    expect(document.body.textContent).toContain('Look at the other samples of L-000121 tooMalaria parasite test: these stay held until each is answered. Could that sample be someone else’s as well?')
  })

  it('leaves out one that was unticked, at the next search', async () => {
    await open()
    choose('Yes, it could be'); await search('Example'); tick(/^Bola/); await search('Chidi'); tick(/^Bola/); await search('Chidi')
    expect(ticks().map(([name]) => name)).toEqual([expect.stringMatching(/^Chidi/)])
    choose('No, it is theirs'); choose('Yes, it could be')
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('names nobody with a no, where somebody was ticked first', async () => {
    await open()
    choose('Yes, it could be'); await search('Example'); tick(/^Bola/); choose('No, it is theirs')
    type('How do you know?', 'The label is right'); await press('Save')
    expect(kept.map(({ body }) => body.otherRequestIds)).toEqual([[]])
  })

  it('says so where the only request found is this one', async () => {
    await open()
    choose('Yes, it could be')
    api.findLabWalkIns.mockResolvedValueOnce({ items: [OWN], nextPage: null }); await search('121')
    expect(screen.getByText('No other request found for “121”. Check the spelling, or search by another name or number.')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('searches once more where it couldn’t, and goes on to older ones', async () => {
    await open()
    choose('Yes, it could be')
    api.findLabWalkIns.mockRejectedValueOnce(lost()); await search('Example')
    expect(screen.getByText('Couldn’t search')).toBeTruthy()
    api.findLabWalkIns.mockResolvedValueOnce({ items: [BOLA], nextPage: 2 }); await press('Try again')
    expect(ticks()).toHaveLength(1)
    api.findLabWalkIns.mockResolvedValueOnce({ items: [BOLA, CHIDI], nextPage: null }); await press('Show older ones')
    expect([ticks().length, document.activeElement?.id, api.findLabWalkIns.mock.calls.at(-1)?.[2]]).toEqual([2, 'lab-pick-lr-8', 2])
  })
})

describe('which sample it is about', () => {
  it('is the one in doubt, not one taken since', async () => {
    await open({ tests: [{ ...FBC, takeAgain: false }] })
    expect(screen.getByRole('group', { name: 'Could the sample in doubt be someone else’s?' }).getAttribute('aria-describedby')).toBe('lab-whose-about')
    expect(document.getElementById('lab-whose-about')!.textContent).toBe('The one that was marked as no good, or whose result was withdrawn. Not one that was taken since.')
    expect(document.body.textContent).toContain('The sampleWhere a new sample was taken since, only the new one is shown.')
  })

  it('says nothing of a new one where the one in doubt is shown', async () => {
    await open()
    expect(document.body.textContent).not.toContain('Where a new sample was taken since')
  })

  it('has the other tests of the same tube stopped before a yes, which would let them go on', async () => {
    await open({ tests: [FBC, { ...MALARIA, tube: FBC.tube }, walkInTest('w-3', { testName: 'Widal test', sample, tube: 'Red top, 1 tube' })] })
    choose('Yes, it could be')
    const todo = screen.getByRole('region', { name: 'What to do' })
    expect(todo.textContent).toContain('Malaria parasite test: from the same tube. Mark that as no good first, or withdraw its result. Then answer here. The other request isn’t held until then: find it now, and mark its sample as no good too.')
    expect(within(todo).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([['Malaria parasite test', '/provider/laboratory/work/w-2'], ['Find a request', '/provider/laboratory/requests']])
    expect([screen.queryByRole('button', { name: 'Save' }), screen.queryByLabelText(SEARCH)]).toEqual([null, null])
    choose('No, it is theirs')
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })

  it('doesn’t wait for a test of the same tube that is over', async () => {
    await open({ tests: [FBC, { ...MALARIA, tube: FBC.tube, ended: {} }] })
    choose('Yes, it could be')
    expect([screen.queryByRole('region', { name: 'What to do' }), screen.getByLabelText(SEARCH) !== null]).toEqual([null, true])
    // Nothing else of this request was held.
    expect(document.body.textContent).not.toContain('These stay held')
  })

  it('names before the save what stays held after a yes', async () => {
    await open()
    expect(document.body.textContent).not.toContain('These stay held')
    choose('Yes, it could be')
    expect(document.body.textContent).toContain('These stay heldMalaria parasite test: they stay held until each is answered. If one of them was in the same tube as the sample in doubt, or could be someone else’s too, mark it as no good first.')
    choose('No, it is theirs')
    expect(document.body.textContent).not.toContain('These stay held')
  })

  it('takes no reason over from one answer to the other', async () => {
    await open()
    choose('No, it is theirs'); type('How do you know?', 'The label is right'); choose('Yes, it could be')
    expect(screen.getByLabelText<HTMLTextAreaElement>('What happened?').value).toBe('')
  })

  it('marks each box that something is missing in', async () => {
    await open()
    choose('Yes, it could be'); await press('Save')
    expect(screen.getByLabelText(SEARCH).getAttribute('aria-invalid')).toBe('true')
    await search('Example'); tick(/^Bola/); await press('Save')
    expect([screen.getByLabelText(SEARCH).getAttribute('aria-invalid'), screen.getByLabelText('What happened?').getAttribute('aria-invalid')]).toEqual([null, 'true'])
  })

  it('says whose request it is, what ticking does, and which of them are over', async () => {
    await open()
    api.findLabWalkIns.mockResolvedValueOnce({ items: [BOLA, { ...CHIDI, ended: true }], nextPage: null })
    choose('Yes, it could be'); await search('Example')
    expect(ticks().map(([text]) => /Cancelled or ended$/.test(String(text)))).toEqual([false, true])
    expect(document.body.textContent).toContain('Nothing of a request you tick is given out either, until it is settled there too.')
    expect(document.body.textContent).toContain('Ada Example (fictional)')
  })
})

describe('named by another request', () => {
  it('can say that the sample is theirs', async () => {
    await open({ swap: 'named', tests: [{ ...FBC, takeAgain: false }] })
    expect(document.body.textContent).toContain('Another request may have been mixed up with this one')
    expect(document.body.textContent).not.toContain('only the new one is shown')
    choose('No, it is theirs'); type('How do you know?', 'The label is right'); await press('Save')
    expect(kept.map(({ body }) => body.answer)).toEqual(['no'])
  })

  it('leads to the samples still in use, with no yes to send, and says when each was drawn', async () => {
    await open({ swap: 'named' })
    choose('Yes, it could be')
    const todo = screen.getByRole('region', { name: 'What to do' })
    expect(todo.textContent).toContain('Then a new sample is needed here. Open each test, and mark its sample as no good: choose “Something else”, and write what happened. Where it has a result, withdraw that. A sample that was taken since can stay.')
    expect(within(todo).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([['Wrong person', `${ONE}/wrong-person`], ['Malaria parasite test, drawn 1 Jan 2027, 09:30', '/provider/laboratory/work/w-2']])
    expect([screen.queryByRole('button', { name: 'Save' }), screen.queryByLabelText(SEARCH)]).toEqual([null, null])
  })

  it('leads to the tests whose sample is to be taken, where none is in use', async () => {
    await open({ swap: 'named', tests: [FBC, { ...MALARIA, ended: {} }] })
    choose('Yes, it could be')
    const todo = screen.getByRole('region', { name: 'What to do' })
    expect([todo.textContent, within(todo).getAllByRole('link').length]).toEqual(['Then a new sample is needed here. Take it, and nothing of the last one is used.Was the whole request made for somebody else? Then end it instead.Wrong personFull blood count', 2])
  })

  it('has nothing to take where every test is over', async () => {
    await open({ swap: 'named', tests: [{ ...FBC, takeAgain: false, ended: {} }] })
    choose('Yes, it could be')
    const todo = screen.getByRole('region', { name: 'What to do' })
    expect([todo.textContent, within(todo).queryByRole('link')]).toEqual(['Every test of this request has ended, so there is no new sample to take.', null])
  })

  it.each([['lab.specimen.reject'], ['lab.result.entered-in-error']])('sends who can’t do all of it to a colleague: without %s', async lacking => {
    session.facility = fakeFacility(ALL.filter(name => name !== lacking))
    await open({ swap: 'named' })
    choose('Yes, it could be')
    expect(screen.getByRole('region', { name: 'What to do' }).textContent).toContain('What you can’t do yourself, a colleague in the laboratory can.')
  })

  it('names no colleague for who can do it', async () => {
    await open({ swap: 'named' })
    choose('Yes, it could be')
    expect(screen.getByRole('region', { name: 'What to do' }).textContent).not.toContain('a colleague')
  })
})

describe('where it isn’t saved', () => {
  const no = async () => { choose('No, it is theirs'); type('How do you know?', 'The label is right'); await press('Save') }
  const yes = async () => { choose('Yes, it could be'); await search('Example'); tick(/^Bola/); type('What happened?', 'Two tubes lay together') }
  const ANSWERED = 'This was answered already, by a colleague or in an earlier try. What you chose was not saved. The request shows how its tests stand.'

  it('sends the same press again after a lost answer, and asks before they leave', async () => {
    await open()
    api.answerLabSwap.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
    await no()
    expect(document.body.textContent).toContain('We don’t know yet if this was saved')
    await follow('Back to the request')
    expect([where(), screen.getByRole('dialog').textContent]).toEqual([WHOSE, expect.stringContaining('Request L-000121 shows if it is settled.')])
    await press('Cancel', screen.getByRole('dialog'))
    await press('Save')
    expect([kept.length, new Set(api.answerLabSwap.mock.calls.map(asked => asked[3] as string)).size, focused()]).toEqual([1, 1, 'Saved: the sample is theirs'])
    // Nothing is in doubt any more.
    await follow('Back to the request')
    expect([where(), screen.queryByRole('dialog')]).toEqual([ONE, null])
  })

  it('keeps Save on the screen where the words above it push it down', async () => {
    await open()
    choose('No, it is theirs'); type('How do you know?', 'The label is right')
    api.answerLabSwap.mockRejectedValueOnce(lost())
    const into = vi.fn(); const button = screen.getByRole('button', { name: 'Save' })
    Object.assign(button, { scrollIntoView: into })
    await press('Save')
    expect(into).toHaveBeenCalled()
  })

  it('is in doubt no more once the same press is refused', async () => {
    await open()
    api.answerLabSwap.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(400, 'VALIDATION_FAILED'))
    await no(); await press('Save')
    expect([document.body.textContent?.includes('We don’t know yet'), focused()]).toEqual([false, expect.stringContaining('This wasn’t accepted.')])
    await follow('Back to the request')
    expect(where()).toBe(ONE)
  })

  it('asks before they leave while it saves, and no more once it is answered', async () => {
    await open()
    let refuse: (why: unknown) => void = () => {}
    api.answerLabSwap.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject }))
    await no(); await follow('Back to the request')
    expect([where(), screen.queryByRole('dialog') !== null]).toEqual([WHOSE, true])
    await act(async () => { refuse(refusal(400, 'VALIDATION_FAILED')) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows that it is answered where a colleague was first', async () => {
    await open(); atServer = { ...atServer, swap: null }
    await no()
    await waitFor(() => expect(focused()).toBe(ANSWERED))
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('can’t be changed while nobody knows if it was saved, so no other answer looks saved in its place', async () => {
    await open()
    api.answerLabSwap.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
    await no()
    expect(document.body.textContent).toContain('Press Save again: it can’t be saved twice. Your answer stays as it is until we know.')
    expect(screen.getAllByRole<HTMLInputElement>('radio').map(radio => [radio.checked, radio.matches(':disabled')])).toEqual([[true, true], [false, true]])
    choose('Yes, it could be'); type('How do you know?', 'Another reason')
    expect([screen.queryByLabelText(SEARCH), screen.getByLabelText<HTMLTextAreaElement>('How do you know?').value]).toEqual([null, 'The label is right'])
    await press('Save')
    expect([kept.length, focused()]).toEqual([1, 'Saved: the sample is theirs'])
  })

  it('keeps the requests ticked while nobody knows if they were saved', async () => {
    await open(); await yes()
    api.answerLabSwap.mockRejectedValueOnce(lost())
    await press('Save')
    expect(screen.getByRole('checkbox').matches(':disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Search' }).matches(':disabled')).toBe(true)
  })

  it('can be changed again once the same press is refused, with a new try', async () => {
    await open()
    api.answerLabSwap.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(400, 'VALIDATION_FAILED'))
    await no(); await press('Save'); await press('Save')
    expect([kept.length, new Set(api.answerLabSwap.mock.calls.map(asked => asked[3] as string)).size]).toEqual([1, 2])
  })

  it('stays in doubt where the second press is refused before the server looks for the first', async () => {
    await open()
    api.answerLabSwap.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(403, 'WALK_IN_ACCESS_DENIED'))
    await no(); await press('Save')
    expect(document.body.textContent).toMatch(/We don’t know yet if this was saved.+Press Save again/)
    await press('Save')
    expect(new Set(api.answerLabSwap.mock.calls.map(asked => asked[3] as string)).size).toBe(1)
  })

  it('names the requests that a yes doesn’t hold, where a colleague was first', async () => {
    await open(); await yes(); atServer = { ...atServer, swap: null }
    await press('Save')
    await waitFor(() => expect(focused()).toBe(ANSWERED))
    const left = screen.getByRole('region', { name: 'Not held by what you chose' })
    expect(left.textContent).toContain('If the sample of this one could be someone else’s, open the request and mark the sample as no good there.')
    expect(within(left).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([['Open the request: Bola Example, L-000007', '/provider/laboratory/requests/lr-7']])
    expect(api.answerLabSwap).not.toHaveBeenCalled()
  })

  it('names nobody where nobody was ticked for the answer', async () => {
    await open(); await yes(); atServer = { ...atServer, swap: null }
    await no()
    await waitFor(() => expect(focused()).toBe(ANSWERED))
    expect(screen.queryByText('Not held by what you chose')).toBeNull()
  })

  it('says so where it was answered between the look and the save', async () => {
    await open()
    api.answerLabSwap.mockImplementationOnce(async () => { atServer = { ...atServer, swap: null }; throw refusal(409, 'NOT_ASKED') })
    await no()
    await waitFor(() => expect(focused()).toBe(ANSWERED))
  })

  it.each([
    ['another sample was marked', { tests: [FBC, { ...MALARIA, takeAgain: true }] }],
    ['a new sample was taken', { tests: [{ ...FBC, takeAgain: false, sample: { ...sample, collectedAt: '2027-01-01T09:00:00.000Z' } }, MALARIA] }],
    ['a new sample was taken and marked too', { tests: [{ ...FBC, sample: { ...sample, collectedAt: '2027-01-01T09:00:00.000Z' } }, MALARIA] }],
    ['a test ended', { tests: [FBC, { ...MALARIA, ended: {} }] }],
  ])('saves nothing for samples nobody looked at: %s meanwhile', async (_what, more: Partial<WalkInRequest>) => {
    await open(); atServer = { ...atServer, ...more }
    await no()
    expect([focused(), api.answerLabSwap.mock.calls.length]).toEqual(['Error: The samples changed while this page was open, so nothing was saved. Look at them again before you answer.', 0])
    await press('Save')
    expect([kept.length, focused()]).toEqual([1, 'Saved: the sample is theirs'])
  })

  it('asks no more if they want to leave, once nothing was sent', async () => {
    await open()
    let read: () => void = () => {}
    api.labWalkInRequest.mockImplementationOnce(() => new Promise(resolve => { read = () => resolve({ ...atServer, tests: [FBC, { ...MALARIA, takeAgain: true }] }) }))
    await no(); await follow('Back to the request')
    expect(screen.queryByRole('dialog')).not.toBeNull()
    await act(async () => { read() })
    expect([screen.queryByRole('dialog'), api.answerLabSwap.mock.calls.length]).toEqual([null, 0])
  })

  it('looks at the samples again where it was answered, and is asked once more', async () => {
    await open()
    api.answerLabSwap.mockRejectedValueOnce(refusal(409, 'NOT_ASKED'))
    await no()
    await waitFor(() => expect(focused()).toContain('The samples changed while this page was open, so nothing was saved.'))
  })

  it('saves nothing where the samples can’t be looked at again first', async () => {
    await open()
    api.labWalkInRequest.mockRejectedValueOnce(lost())
    await no()
    expect([focused(), api.answerLabSwap.mock.calls.length]).toEqual(['Error: Nothing was saved: the samples couldn’t be looked at again first. Press Save again.', 0])
    await press('Save')
    expect([kept.length, focused()]).toEqual([1, 'Saved: the sample is theirs'])
  })

  it('says that it is asked again, where another sample was marked before the answer came', async () => {
    await open()
    api.answerLabSwap.mockResolvedValueOnce({ swap: 'asked' })
    await no()
    expect([focused(), document.body.textContent?.includes('It is asked againAnother sample of L-000121 was marked since.')]).toEqual(['Saved: the sample is theirs', true])
  })

  it.each([['before the save', false], ['in the same moment', true]])('says that nothing was saved where another request named this one %s', async (_when, late) => {
    await open(); await yes()
    const name = () => { atServer = { ...atServer, swap: 'named' } }
    if (late) api.answerLabSwap.mockImplementationOnce(async () => { name(); throw refusal(409, 'USE_WRONG_PERSON') })
    else name()
    await press('Save')
    await waitFor(() => expect(document.body.textContent).toContain('Another request may have been mixed up with this one'))
    expect(screen.getByRole('region', { name: 'What to do' })).toBeTruthy()
    expect(focused()).toBe('Error: What you chose was not saved. At another request somebody said that its sample may have been mixed up with this one.')
  })

  it('takes no answer over to the other question, where another request named this one', async () => {
    await open(); choose('No, it is theirs'); type('How do you know?', 'The label is right')
    atServer = { ...atServer, swap: 'named' }; await press('Save')
    expect(screen.getByRole('group', { name: 'Could a sample of this request be someone else’s?' })).toBeTruthy()
    expect([screen.queryAllByRole('radio', { checked: true }), screen.queryByLabelText('How do you know?')]).toEqual([[], null])
  })

  it('says that another sample was marked since, where the request is asked again all the same after a yes', async () => {
    await open(); await yes()
    api.answerLabSwap.mockResolvedValueOnce({ swap: 'asked' })
    await press('Save')
    expect(document.body.textContent).toContain('It is asked againAnother sample of L-000121 was marked since. Nothing of the request is given out until that is settled too.')
    expect(document.body.textContent).not.toContain('stay held until each is answered')
  })

  // 'named' after a yes is this very save, so it is not news from another request, and what stays held is said instead.
  it('says what stays held, not that another request named it, after a yes', async () => {
    await open(); await yes()
    await press('Save')
    expect(document.body.textContent).not.toContain('It is asked again')
    expect(document.body.textContent).toContain('Malaria parasite test: these stay held until each is answered.')
  })


  it('says why, and keeps what was typed, where the request can’t be read again', async () => {
    await open()
    api.answerLabSwap.mockRejectedValueOnce(refusal(409, 'NOT_ASKED')); api.labWalkInRequest.mockResolvedValueOnce(atServer).mockRejectedValueOnce(lost())
    await no()
    await waitFor(() => expect(focused()).toBe('Error: This was answered already. What you chose was not saved.'))
    expect(screen.getByLabelText<HTMLTextAreaElement>('How do you know?').value).toBe('The label is right')
  })

  it('takes a new press for a new try where the server had another answer under the same one', async () => {
    await open()
    api.answerLabSwap.mockRejectedValueOnce(refusal(409, 'IDEMPOTENCY_CONFLICT'))
    await no()
    expect(focused()).toContain('An earlier try was already saved with another answer.')
    await press('Save')
    expect(new Set(api.answerLabSwap.mock.calls.map(asked => asked[3] as string)).size).toBe(2)
  })

  it('takes no second press while it saves, nor a change to what was sent', async () => {
    await open()
    let answer: (came: unknown) => void = () => {}
    api.answerLabSwap.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    await no(); await press('Saving…'); choose('Yes, it could be')
    expect([api.answerLabSwap.mock.calls.length, screen.queryByLabelText(SEARCH)]).toEqual([1, null])
    await act(async () => { answer({}) })
    expect(focused()).toBe('Saved: the sample is theirs')
  })
})

describe('who may settle it, and when', () => {
  it('is led to only where the counter is open', () => {
    session.facility = fakeFacility(ALL, { id: 'facility-of-its-own' })
    const view = renderDept(<MaySwapped requestId="lr-1" />)
    expect([document.body.textContent?.includes('until that is settled. Ask a colleague in the laboratory who can.'), screen.queryByRole('link')]).toEqual([true, null])
    view.unmount(); session.facility = fakeFacility(ALL); renderDept(<MaySwapped requestId="lr-1" />)
    expect(screen.getByRole('link', { name: 'Whose sample is it?' }).getAttribute('href')).toBe(WHOSE)
  })

  it('is nobody else’s to settle', async () => {
    session.facility = fakeFacility(['lab.work-item.read', 'lab.specimen.reject', 'lab.result.enter']); has()
    const view = site()
    expect(screen.getByText('Your role can’t settle this')).toBeTruthy()
    expect(api.labWalkInRequest).not.toHaveBeenCalled()
    view.unmount(); site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    expect([document.body.textContent?.includes('The sample may be someone else’s'), screen.queryByRole('link', { name: 'Whose sample is it?' })]).toEqual([true, null])
  })

  it('asks nothing where nobody doubts it', async () => {
    has({ swap: null }); site()
    expect(await screen.findByText('There is nothing to settle here.')).toBeTruthy()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('can read the request again where it couldn’t', async () => {
    has(); api.labWalkInRequest.mockRejectedValueOnce(lost()); site()
    await screen.findByRole('button', { name: 'Try again' })
    await press('Try again')
    expect(await screen.findByRole('heading', { name: 'Could the sample in doubt be someone else’s?' })).toBeTruthy()
  })
})
