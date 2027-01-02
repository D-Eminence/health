import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes, useLocation } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { CorrectDetailsInput, DetailsCorrected, WalkInRequest } from '../../../../staff/labWalkIns'
import { startStaffSessionGeneration } from '../../../../staff/session'
import { changesOf, correctionOf, draftOf, newPhone, onto, saysSo, signsAgain } from '../../../../ehr-blue/departments/laboratory/correctDetails'
import { Requests } from '../../../../ehr-blue/departments/laboratory/Requests'
import type { Draft } from '../../../../ehr-blue/departments/laboratory/walkInForm'
import { fakeFacility, renderDept, walkInRequest, walkInTest, type FakeFacility } from '../harness'

/*
 * The details of a request that is there already, put right (laboratory/requests/:id/details): in the boxes they were typed in, then
 * what changes side by side, whether they signed for it, and why. Every person, number and facility here is made up.
 */
const api = vi.hoisted(() => ({ labWalkInRequest: vi.fn(), findLabWalkIns: vi.fn(), correctLabWalkIn: vi.fn() }))
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: { incoming: async () => ({ items: [] }) } }))
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})

const ALL = ['lab.work-item.read', 'lab.walk-in.create']
const NOW = Date.parse('2027-01-01T09:00:00.000Z')
const ONE = '/provider/laboratory/requests/lr-1', DETAILS = `${ONE}/details`
const ADA = 'Ada Example (fictional)'
const sample = { collectedAt: '2027-01-01T08:30:00.000Z', drawnBy: null, fasting: null, medicines: null, pregnant: null, lastPeriod: null }
const FBC = walkInTest('w-1', { sample }), MALARIA = walkInTest('w-2', { testName: 'Malaria parasite test', sample, resultId: 'result-2', resultVersion: 1 })
const DOCTOR = { prescriberName: 'Dr Demo Outside', facilityName: 'Demo Clinic', writtenOn: '2026-10-08', prescriberPhone: '+2348021112233', paperReference: null }
const refusal = (status: number, code: string, fields: string[] = []) => new HidApiError(status, 'not shown', { code, ...(fields.length > 0 ? { details: fields.map(field => ({ field, messages: ['x'] })) } : {}) })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })

/** The request as the server has it, and the corrections it saved: each key once, and each on the version it was made for. */
let atServer: WalkInRequest
let kept: { key: string; body: CorrectDetailsInput }[] = []
let says: Partial<DetailsCorrected> = {}
type Details = Partial<WalkInRequest['details']>
const has = (details: Details = {}, request: Partial<WalkInRequest['request']> = {}, more: Partial<WalkInRequest> = {}) => {
  atServer = { ...walkInRequest({ sex: 'female', dateOfBirth: '1984-06-02', collector: null, ...(request.outside ? { tellDoctor: false, doctorPhone: request.outside.prescriberPhone } : {}), ...details }, [FBC, MALARIA], request), ...more }
}
const save = ({ patient, guardian, noAdultReason, doctorPhone, tellDoctor, collector }: CorrectDetailsInput) => {
  atServer = { ...atServer, detailsVersion: atServer.detailsVersion + 1, details: { ...atServer.details, ...patient, guardian, noAdultReason, doctorPhone, tellDoctor, collector } }
}
async function serve(_facility: string, _request: string, body: CorrectDetailsInput, key: string): Promise<DetailsCorrected> {
  if (!kept.some(one => one.key === key)) {
    if (body.expectedVersion !== atServer.detailsVersion) throw refusal(412, 'VERSION_CONFLICT')
    kept.push({ key, body }); save(body)
  }
  return { version: atServer.detailsVersion, checkAgain: [], notForAge: [], reprintNeeded: false, fileSentAt: null, ...says }
}

const Where = () => { const { pathname } = useLocation(); return <output data-testid="where" hidden>{pathname}</output> }
const where = () => screen.getByTestId('where').textContent
const site = (route = DETAILS) => renderDept(<><Routes><Route path="/provider/laboratory/requests/*" element={<Requests />} /></Routes><Where /></>, { route })
async function open(...of: Parameters<typeof has>) {
  has(...of)
  const view = site()
  await screen.findByRole('heading', { name: /What is right\?/ })
  return view
}
const press = async (name: string | RegExp, place: HTMLElement = document.body) => { await act(async () => { const button = within(place).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
const box = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } })
const pick = (group: string, answer: string) => fireEvent.click(within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name: answer }))
const why = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
const sign = () => fireEvent.click(screen.getByRole('checkbox', { name: 'They signed the new slip' }))
const changes = () => within(screen.getByRole('list', { name: 'What changes' })).getAllByRole('listitem').map(row => row.textContent)
const focused = () => document.activeElement?.textContent
const described = () => document.getElementById(document.activeElement?.getAttribute('aria-describedby') ?? '')?.textContent
const DONE = 'The details of L-000121 are corrected'
/** One letter of the name put right, as far as the last button. */
async function spelling() {
  type('Full name', 'Ada Exemple (fictional)')
  await press('Continue')
  why('It was typed wrongly')
}

beforeEach(() => {
  startStaffSessionGeneration()
  session.facility = fakeFacility(ALL); kept = []; says = {}
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const mock of Object.values(api)) mock.mockReset()
  api.labWalkInRequest.mockImplementation(async () => atServer)
  api.correctLabWalkIn.mockImplementation(serve)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('the details in their boxes, and back', () => {
  const CASES: ReadonlyArray<readonly [string, Details, Partial<WalkInRequest['request']>]> = [
    ['an adult with a phone', {}, {}],
    ['an age, and somebody else to call', { dateOfBirth: null, age: { value: 42, unit: 'years' }, secondContact: { name: 'Uche Example', phone: '+2348061230000' } }, {}],
    ['a number of another country', { phone: '+442079460958' }, {}],
    ['a landline', { phone: '+23412345678' }, {}],
    ['no phone', { phone: null, noPhoneReason: 'No phone', secondContact: { name: 'Uche Example', phone: '+2348061230000' } }, {}],
    ['a child with an adult', { dateOfBirth: '2020-03-01', guardian: { name: 'Bola Example', relation: 'mother' } }, {}],
    ['a baby', { dateOfBirth: null, age: { value: 5, unit: 'days' }, guardian: { name: 'Bola Example', relation: 'mother' } }, {}],
    ['a child alone, with a doctor’s paper', { dateOfBirth: '2011-03-01', guardian: null, noAdultReason: 'Came from school' }, { outside: DOCTOR }],
    ['a doctor who may be told, and who collects it', { tellDoctor: true, collector: { name: 'Chidi Example', relation: 'brother' } }, { outside: DOCTOR }],
  ]
  it.each(CASES)('sends what didn’t change as it was: %s', (_who, details, request) => {
    has(details, request)
    const { name, phone, sex, dateOfBirth = null, age = null, secondContact = null, guardian = null, collector = null, noPhoneReason = null, noAdultReason = null, tellDoctor = null, doctorPhone = null } = atServer.details
    const draft = draftOf(atServer)
    expect(correctionOf(draft, 3, false, 'why')).toEqual({ expectedVersion: 3, patient: { name, sex, dateOfBirth, age, phone, noPhoneReason, secondContact }, guardian, noAdultReason, doctorPhone, tellDoctor, collector, slipSigned: false, reason: 'why' })
    expect([changesOf(draft, draft), signsAgain(draft, draft), newPhone(draft, draft)]).toEqual([[], false, false])
  })

  it('makes up nothing that the server didn’t say', () => {
    atServer = walkInRequest({ dateOfBirth: '1984-06-02' }, undefined, { outside: DOCTOR })
    expect(draftOf(atServer)).toMatchObject({ sex: '', tellDoctor: '', collect: '' })
  })

  it('asks for a new signature where somebody else answers, or more people may hear of it, and not for less', () => {
    has({ collector: { name: 'Chidi Example', relation: 'brother' }, tellDoctor: false }, { outside: DOCTOR })
    const was = draftOf(atServer)
    expect([{ tellDoctor: 'yes' }, { collector: 'Ngozi Example' }, { born: '2015-01-01', adult: 'Bola Example', adultIs: 'mother' }, { born: '2015-01-01', noAdult: true, noAdultReason: 'Came from school' },
      { collect: 'no' }, { collectorIs: 'uncle' }, { name: 'Ada Other' }, { phone: '0803 765 4321' }].map(patch => signsAgain(was, { ...was, ...patch } as typeof was))).toEqual([true, true, true, true, false, false, false, false])
    expect(newPhone(was, { ...was, phone: '0803 765 4321' })).toBe(true)
    has({ dateOfBirth: '2015-01-01', guardian: { name: 'Bola Example', relation: 'mother' } })
    const child = draftOf(atServer)
    expect([{ adult: 'Chidi Example' }, { adultIs: 'aunt' }].map(patch => signsAgain(child, { ...child, ...patch }))).toEqual([true, false])
  })

  it('says it where the child is 18 by now: the adult goes, and the patient signs', () => {
    has({ dateOfBirth: '2008-12-30', guardian: { name: 'Bola Example', relation: 'mother' } })
    const draft = draftOf(atServer)
    expect([changesOf(draft, draft), signsAgain(draft, draft)]).toEqual([[{ what: 'Adult', first: null, now: 'Bola Example (mother)', next: 'None' }], true])
  })

  it('puts only what was changed here on what somebody else saved', () => {
    has()
    const was = draftOf(atServer), now = { ...was, name: 'Ada Other', phone: '0803 765 4321' }
    expect(onto(now, was, { ...was, name: 'Ada Mine', sex: 'male' })).toEqual({ ...was, phone: '0803 765 4321', name: 'Ada Mine', sex: 'male' })
  })
})

describe('what was changed here, on what is saved by then', () => {
  const on = (now: Details, here: Partial<Draft>, was: Details = {}, tried: Partial<Draft>[] = []) => {
    has(was, { outside: DOCTOR }); const before = draftOf(atServer)
    has({ ...was, ...now }, { outside: DOCTOR }); const next = draftOf(atServer)
    const kept = onto(next, before, { ...before, ...here }, tried.map(of => ({ ...before, ...of })))
    return changesOf(next, kept).map(({ what, now: is, next: will }) => [what, is, will])
  }
  const UCHE = { name: 'Uche Example', phone: '+2348061230000' }, BOLA = { name: 'Bola Example', phone: '+2348061239999' }

  it.each<readonly [string, ReturnType<typeof on>, ReturnType<typeof on>]>([
    ['a date of birth, where an age was saved', on({ dateOfBirth: null, age: { value: 42, unit: 'years' } }, { born: '1984-06-12' }), [['Date of birth or age', '42 years', '12 Jun 1984']]],
    ['an age, where another date was saved', on({ dateOfBirth: '1984-06-12' }, { by: 'age', age: '41' }), [['Date of birth or age', '12 Jun 1984', '41 years']]],
    ['a phone, where none was saved', on({ phone: null, noPhoneReason: 'Lost it', secondContact: UCHE }, { phone: '0803 765 4321' }), [['Phone', 'None: Lost it', '0803 765 4321']]],
    ['who may collect it, where nobody may by now', on({ collector: null }, { collector: 'Chidi Example' }, { collector: { name: 'Chid Example', relation: 'brother' } }), [['May collect the paper', 'Nobody', 'Chidi Example (brother)']]],
    ['somebody else to call, whole, and never with another one’s number', on({ secondContact: BOLA }, { second: 'Uchenna Example' }, { secondContact: UCHE }),
      [['Somebody else to call', 'Bola Example, 0806 123 9999', 'Uchenna Example, 0806 123 0000']]],
    ['an adult, whole', on({ guardian: { name: 'Uche Example', relation: 'father' } }, { adult: 'Bolanle Example' }, { dateOfBirth: '2020-03-01', guardian: { name: 'Bola Example', relation: 'mother' } }),
      [['Adult', 'Uche Example (father)', 'Bolanle Example (mother)']]],
  ])('keeps %s', (_what, left, expected) => { expect(left).toEqual(expected) })

  it('leaves what was typed and put aside again, and what wasn’t touched, as it is saved by now', () => {
    expect(on({ dateOfBirth: '1984-06-12', phone: '+2348061230000' }, { age: '42', unit: 'months' })).toEqual([])
  })

  it('puts back what an earlier try of theirs saved, and nothing that somebody else did', () => {
    expect(on({ name: 'Wrong Name' }, {}, {}, [{ name: 'Wrong Name' }])).toEqual([['Name', 'Wrong Name', ADA]])
    expect(on({ name: 'Ada Other' }, {}, {}, [{ name: 'Wrong Name' }])).toEqual([])
  })
})

describe('Correct the details', () => {
  it('is opened from the request, and leads back there', async () => {
    has(); site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    let answer: (came: WalkInRequest) => void = () => {}
    api.labWalkInRequest.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Correct the details' })) })
    expect([where(), focused(), screen.queryByLabelText('Full name')]).toEqual([DETAILS, 'Correct the details', null])
    await act(async () => { answer(atServer) })
    expect([focused(), document.activeElement?.id, screen.queryByText('Do you agree to these tests?')]).toEqual(['Correct the details', 'lab-details-title', null])
    await spelling(); await press('Save')
    await waitFor(() => expect(focused()).toBe(DONE))
    await act(async () => { fireEvent.click(screen.getAllByRole('link', { name: 'Back to the request' }).at(-1)!) })
    expect([where(), focused()]).toEqual([ONE, 'Request L-000121'])
    expect(document.body.textContent).toContain('Ada Exemple (fictional)')
  })

  it('shows what changes, with what was typed first, and sends all of it with the version it was read at', async () => {
    await open({}, {}, { detailsVersion: 4, firstTyped: { name: 'Ad Example', sex: 'female', dateOfBirth: '1984-06-03' } })
    expect([box('Full name').value, box('Phone').value, box('Date of birth').value]).toEqual([ADA, '0803 123 4567', '1984-06-02'])
    type('Full name', ' Ada  Exemple '); type('Date of birth', '1984-06-12')
    await press('Continue')
    expect([focused(), changes()]).toEqual(['What changes', [`NameFirst typedAd ExampleNow${ADA}NewAda Exemple`, 'Date of birth or ageFirst typed3 Jun 1984Now2 Jun 1984New12 Jun 1984']])
    expect(screen.queryByRole('checkbox', { name: 'They signed the new slip' })).toBeNull()
    why('It was typed wrongly')
    await press('Save')
    expect(kept.map(({ body }) => body)).toEqual([{ expectedVersion: 4, patient: { name: 'Ada Exemple', sex: 'female', dateOfBirth: '1984-06-12', age: null, phone: '+2348031234567', noPhoneReason: null, secondContact: null },
      guardian: null, noAdultReason: null, doctorPhone: null, tellDoctor: null, collector: null, slipSigned: false, reason: 'It was typed wrongly' }])
    await waitFor(() => expect(focused()).toBe(DONE))
    expect([screen.queryAllByRole('alert'), sessionStorage.length]).toEqual([[], 0])
  })

  it('doesn’t repeat what was typed first where it is what it says now', async () => {
    await open({}, {}, { firstTyped: { name: ADA, sex: 'male', dateOfBirth: null, age: { value: 42, unit: 'years' } } })
    type('Full name', 'Ada Exemple'); type('Date of birth', '1984-06-12'); await press('Continue')
    expect(changes()).toEqual([`NameNow${ADA}NewAda Exemple`, 'Date of birth or ageFirst typed42 yearsNow2 Jun 1984New12 Jun 1984'])
  })

  it('corrects the number of the doctor on the paper, which may be left out', async () => {
    await open({}, { outside: DOCTOR })
    expect(box('Phone of Dr Demo Outside (optional)').value).toBe('0802 111 2233')
    type('Phone of Dr Demo Outside (optional)', '0802'); await press('Continue')
    expect([document.activeElement === box('Phone of Dr Demo Outside (optional)'), described()]).toEqual([true, 'Type a phone number, like 0803 123 4567, or leave it empty.'])
    type('Phone of Dr Demo Outside (optional)', ''); await press('Continue')
    expect(changes()).toEqual(['Doctor’s phoneNow0802 111 2233NewNone'])
    why('It was typed wrongly'); await press('Save')
    expect(kept.map(({ body }) => [body.doctorPhone, body.tellDoctor])).toEqual([[null, false]])
    // Taken away, it stays away, though the paper still has it; and the request says so.
    await act(async () => { fireEvent.click(screen.getAllByRole('link', { name: 'Back to the request' }).at(-1)!) })
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    expect(document.body.textContent).toContain('Doctor’s phoneNone')
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Correct the details' })) })
    await screen.findByRole('heading', { name: /What is right\?/ })
    expect(box('Phone of Dr Demo Outside (optional)').value).toBe('')
    await spelling(); await press('Save')
    expect(kept.map(({ body }) => body.doctorPhone)).toEqual([null, null])
  })

  it('says what changes, in the other way of saying it, where a child who came alone is 18 by now', async () => {
    await open({ dateOfBirth: '2008-12-31', guardian: null, noAdultReason: 'Came from school' }, { outside: DOCTOR })
    await spelling()
    expect(changes()).toEqual([`NameNow${ADA}NewAda Exemple (fictional)`, 'AdultNowNone: Came from schoolNewNone'])
  })

  it('has it looked at again where a child turns 18 before it is saved', async () => {
    vi.setSystemTime(Date.parse('2027-01-01T22:59:00.000Z'))
    await open({ dateOfBirth: '2009-01-02', guardian: { name: 'Bola Example', relation: 'mother' } })
    type('Phone of the adult or the child', '0803 765 4321'); await spelling(); sign()
    vi.setSystemTime(Date.parse('2027-01-01T23:01:00.000Z'))
    await press('Save')
    expect([focused(), kept]).toEqual([expect.stringContaining('It is a new day, and their age with it. Look at what changes now, then save again.'), []])
    expect(changes()).toEqual([`NameNow${ADA}NewAda Exemple (fictional)`, 'PhoneNow0803 123 4567New0803 765 4321', 'AdultNowBola Example (mother)NewNone'])
    await press('Save')
    expect(described()).toBe('Ask for a new signed slip first.')
  })

  it('doesn’t go on where nothing is changed, and shows what is wrong with what is', async () => {
    await open()
    await press('Continue')
    expect(screen.getByText('Nothing is changed yet.').getAttribute('role')).toBe('status')
    type('Full name', ''); type('Phone', '0803')
    expect(screen.queryByText('Nothing is changed yet.')).toBeNull()
    await press('Continue')
    expect([document.activeElement === box('Full name'), described()]).toEqual([true, 'Type their name, as for the label.'])
    type('Full name', ADA)
    await press('Continue')
    expect([document.activeElement === box('Phone'), described()]).toEqual([true, 'Type a phone number, like 0803 123 4567. The laboratory calls it about the result.'])
  })

  it('asks what isn’t known, and never says what it was', async () => {
    await open({ sex: null, collector: undefined }, { outside: DOCTOR })
    pick('Sex', 'Female'); pick('May we tell Dr Demo Outside about the result?', 'No')
    await press('Continue')
    expect(described()).toBe('Ask, then press Yes or No.')
    pick('May somebody else collect the result on paper?', 'No')
    await press('Continue')
    expect(changes()).toEqual(['SexNowNot knownNewFemale', 'May collect the paperNowNot knownNewNobody'])
  })

  it('needs a reason, in words where it is another one', async () => {
    await open()
    type('Full name', 'Ada Exemple'); await press('Continue'); await press('Save')
    expect([(document.activeElement as HTMLInputElement).type, described()]).toEqual(['radio', 'Choose why.'])
    why('Another reason'); await press('Save')
    expect([document.activeElement === box('What is the reason?'), described()]).toEqual([true, 'Write why.'])
    type('What is the reason?', '  Married   since '); await press('Save')
    expect(kept.map(({ body }) => body.reason)).toEqual(['Married since'])
  })

  it('says when an age was said, and how old they are today, until another is typed', async () => {
    const said = { dateOfBirth: null, age: { value: 42, unit: 'years', saidOn: '2025-11-03' }, ageNow: { value: 43, unit: 'years' } } as const
    await open(said)
    const hint = () => document.getElementById(box('Age in years').getAttribute('aria-describedby') ?? '')?.textContent
    expect([box('Age in years').value, hint(), /No Health ID\s·\s43 years/.test(document.body.textContent ?? '')]).toEqual(['42', 'As said on 3 Nov 2025. Today: 43 years.', true])
    let slip = ''
    vi.spyOn(window, 'print').mockImplementation(() => { slip = document.querySelector('[data-lab-print="request"]')?.textContent ?? '' })
    type('Phone', '0803 999 0000'); await press('Continue'); await press('Print the new slip')
    expect([slip.includes('43 years'), slip.includes('42 years')]).toEqual([true, false])
    await press('Back'); type('Age in years', '44')
    expect(hint()).toBeUndefined()
  })

  it.each([
    ['born on a known day', { dateOfBirth: '2020-03-01' }],
    ['older than they said then', { dateOfBirth: null, age: { value: 16, unit: 'years', saidOn: '2025-11-03' }, ageNow: { value: 17, unit: 'years' } }],
  ] as const)('has the adult sign for a child, %s', async (_who, details) => {
    await open({ ...details, guardian: { name: 'Bola Example', relation: 'Mother' } })
    let slip = ''
    vi.spyOn(window, 'print').mockImplementation(() => { slip = document.querySelector('[data-lab-print="request"]')?.textContent ?? '' })
    type('Phone of the adult or the child', '0803 999 0000'); await press('Continue'); await press('Print the new slip')
    expect(slip).toContain('Signature or thumbprint of Bola Example')
  })

  it('has who was a child then, and is 18 by now, sign for themselves, and shows the age of today once it is saved', async () => {
    await open({ dateOfBirth: null, age: { value: 17, unit: 'years', saidOn: '2025-11-03' }, ageNow: { value: 18, unit: 'years' }, guardian: { name: 'Bola Example', relation: 'Mother' } })
    let slip = ''
    vi.spyOn(window, 'print').mockImplementation(() => { slip = document.querySelector('[data-lab-print="request"]')?.textContent ?? '' })
    type('Phone of the adult or the child', '0803 999 0000'); await press('Continue'); await press('Print the new slip')
    expect([slip.includes(`Signature or thumbprint of ${ADA}`), slip.includes('Bola Example')]).toEqual([true, false])
    why('They gave a new phone number'); await press('Save')
    expect(document.activeElement?.textContent).toContain('are corrected')
    expect([/No Health ID\s·\s18 years/.test(document.body.textContent ?? ''), document.body.textContent?.includes('17 years')]).toEqual([true, false])
  })

  it('has a new slip signed where the doctor may be told now, and says who signs what', async () => {
    await open({}, { outside: DOCTOR }, { tests: [FBC, MALARIA, walkInTest('w-3', { testName: 'Widal test', ended: { at: 'x' } })] })
    pick('May we tell Dr Demo Outside about the result?', 'Yes'); await press('Continue')
    why('They changed what they agreed to'); await press('Save')
    expect([(document.activeElement as HTMLInputElement).type, described(), kept]).toEqual(['checkbox', 'Ask for a new signed slip first.', []])
    let slip = ''
    vi.spyOn(window, 'print').mockImplementation(() => { slip = document.querySelector('[data-lab-print="request"]')?.textContent ?? '' })
    await press('Print the new slip')
    for (const words of ['L-000121', 'You may tell Dr Demo Outside about the resultYes', 'Corrected. This slip takes the place of the one signed before.', 'Full blood count, Malaria parasite test', `Signature or thumbprint of ${ADA}`]) expect(slip).toContain(words)
    expect(slip).not.toContain('Widal test')
    sign(); await press('Save')
    expect(kept.map(({ body }) => [body.tellDoctor, body.slipSigned])).toEqual([[true, true]])
  })

  it('takes the signature back when something is changed after it', async () => {
    await open()
    type('Phone', '0803 765 4321'); await press('Continue'); sign(); await press('Back')
    expect(document.activeElement).toBe(box('Full name'))
    type('Full name', 'Ada Exemple'); await press('Continue')
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'They signed the new slip' }).checked).toBe(false)
  })

  it('takes a new number unsigned, and says what that means', async () => {
    await open(); says = { fileSentAt: '2027-01-01T08:45:00.000Z' }
    type('Phone', '0803 765 4321'); await press('Continue')
    expect(changes()).toEqual(['PhoneNow0803 123 4567New0803 765 4321'])
    why('They gave a new phone number'); await press('Save')
    await waitFor(() => expect(focused()).toBe(DONE))
    expect(kept.map(({ body }) => [body.patient.phone, body.slipSigned])).toEqual([['+2348037654321', false]])
    const text = document.body.textContent!
    for (const words of ['They haven’t signed for the new number yet.', 'A result was shared as a file on 1 Jan 2027, 09:45, before the phone number was changed.']) expect(text).toContain(words)
  })

  it('says which results are checked again, and what isn’t for this age', async () => {
    await open(); says = { checkAgain: ['w-2'], notForAge: ['w-1', 'w-2'], reprintNeeded: true }
    type('Date of birth', '2012-06-02'); type('Adult’s name', 'Bola Example'); type('Who they are to the child', 'Mother')
    await press('Continue')
    expect(changes()).toEqual(['Date of birth or ageNow2 Jun 1984New2 Jun 2012', 'AdultNowNoneNewBola Example (Mother)'])
    why('It was typed wrongly'); sign(); await press('Save')
    await waitFor(() => expect(focused()).toBe(DONE))
    const text = document.body.textContent!
    expect(text).toContain('born 2 Jun 2012')
    expect(text).not.toContain('once more')
    for (const words of ['Not for this age: Malaria parasite testDon’t tell anybody the result. Ask the clinical lead.', 'Not for this age: Full blood countCancel it on the request.', 'Print it again']) expect(text).toContain(words)
  })

  it('has one order for each test: never both not to tell it and to check it for handing over', async () => {
    await open()
    // The result of the blood count was entered after this page was opened.
    says = { checkAgain: ['w-1', 'w-2'], notForAge: ['w-1'] }
    await spelling(); await press('Save')
    expect(screen.getByText('Not for this age: Full blood count').parentElement!.textContent).toContain('Don’t tell anybody the result.')
    expect(screen.getByText('Check again: Malaria parasite test')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Cancel it on the request.')
  })

  it('doesn’t show its own details as the last ones where they were corrected once more before the answer came', async () => {
    await open(); await spelling()
    says = { version: 3 }
    await press('Save')
    await waitFor(() => expect(focused()).toBe(DONE))
    expect(document.body.textContent).toContain('They were corrected once more since then. The request shows what they say now.')
    expect(document.body.textContent).not.toContain('Ada Exemple')
  })

  it('takes no second press while it saves, nor a change to what was sent', async () => {
    await open()
    let answer: (came: DetailsCorrected) => void = () => {}
    api.correctLabWalkIn.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    type('Phone', '0803 765 4321'); await press('Continue'); why('They gave a new phone number'); await press('Save'); await press('Saving…')
    sign()
    expect([api.correctLabWalkIn.mock.calls.length, screen.getByRole<HTMLInputElement>('checkbox', { name: 'They signed the new slip' }).checked, screen.getByRole<HTMLButtonElement>('button', { name: 'Back' }).disabled]).toEqual([1, false, true])
    await act(async () => { answer({ version: 2, checkAgain: [], notForAge: [], reprintNeeded: false, fileSentAt: null }) })
    expect(focused()).toBe(DONE)
  })
})

describe('where it isn’t saved', () => {
  it('sends the same press again after a lost answer, and asks before they leave', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
    await press('Save')
    expect(document.body.textContent).toContain('We don’t know yet if this was saved')
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Back to the request' })) })
    expect([where(), within(screen.getByRole('dialog')).getByRole('heading').textContent]).toEqual([DETAILS, 'Leave this page?'])
    await press('Cancel', screen.getByRole('dialog'))
    await press('Save')
    await waitFor(() => expect(focused()).toBe(DONE))
    const [first, second] = api.correctLabWalkIn.mock.calls
    expect([kept.length, second]).toEqual([1, first])
  })

  it('says so where an earlier try was saved after all, and something else is sent now', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
    await press('Save')
    why('They changed what they agreed to'); await press('Save')
    await waitFor(() => expect(focused()).toBe(DONE))
    expect([kept.length, document.body.textContent?.includes('They say so already')]).toEqual([1, true])
  })

  it('says what is to be done after an earlier try was saved, and that the signature may not be known', async () => {
    const file = { id: 'h-1', at: '2027-01-01T08:50:00.000Z', recordedAt: '2027-01-01T08:50:00.000Z', typedLater: false, by: 'Lab Staff', form: 'file' as const, to: 'patient' as const,
      way: 'whatsapp' as const, sentTo: 'number_on_request' as const, testNames: ['Malaria parasite test'], wrongAddress: null }
    await open({}, {}, { handOvers: [file] })
    type('Phone', '0803 765 4321'); await press('Continue'); why('They gave a new phone number')
    api.correctLabWalkIn.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
    await press('Save')
    atServer = { ...atServer, tests: [{ ...FBC, notForAge: true }, { ...MALARIA, checkAgain: true }] }
    sign(); await press('Save')
    await waitFor(() => expect(focused()).toBe(DONE))
    expect(kept.map(({ body }) => body.slipSigned)).toEqual([false])
    for (const words of ['This page can’t see whether they signed for the new number.', 'Not for this age: Full blood count', 'Check again: Malaria parasite test', 'What was printed before may still show the old details',
      'If that was before the phone number was changed, and it went to a wrong number, write that down']) expect(document.body.textContent).toContain(words)
  })

  it('asks after no file where only a paper was handed over, or its wrong address is written down already', async () => {
    const one = { id: 'h-1', at: '2027-01-01T08:50:00.000Z', recordedAt: '2027-01-01T08:50:00.000Z', typedLater: false, by: 'Lab Staff', form: 'paper' as const, to: 'patient' as const,
      way: null, sentTo: null, testNames: ['Malaria parasite test'], wrongAddress: null }
    await open({}, {}, { handOvers: [one, { ...one, id: 'h-2', form: 'file', way: 'whatsapp', sentTo: 'other_address', wrongAddress: { at: one.at, by: 'Lab Staff' } }] })
    type('Phone', '0803 765 4321'); await press('Continue'); why('They gave a new phone number')
    atServer = { ...atServer, detailsVersion: 2, details: { ...atServer.details, phone: '+2348037654321' } }
    await press('Save')
    await waitFor(() => expect(focused()).toBe(DONE))
    expect(document.body.textContent).not.toContain('wrong number')
  })

  it('doesn’t call it corrected where somebody else saved another date of birth meanwhile', async () => {
    await open()
    type('Date of birth', '1984-06-12'); await press('Continue'); why('It was typed wrongly')
    atServer = { ...atServer, detailsVersion: 2, details: { ...atServer.details, dateOfBirth: null, age: { value: 42, unit: 'years' } } }
    await press('Save')
    await waitFor(() => expect(focused()).toContain('Look at what changes now, then save again.'))
    expect(changes()).toEqual(['Date of birth or ageNow42 yearsNew12 Jun 1984'])
    await press('Save')
    expect(kept.map(({ body }) => [body.patient.dateOfBirth, body.patient.age])).toEqual([['1984-06-12', null]])
  })

  it('doesn’t call the adult corrected where the patient is of age by now, and offers nobody back who wasn’t changed here', async () => {
    const BOLA = { name: 'Bola Example', relation: 'mother' }
    await open({ dateOfBirth: '2015-06-02', guardian: BOLA })
    type('Adult’s name', 'Bola Exemple'); await press('Continue'); why('It was typed wrongly'); sign()
    atServer = { ...atServer, detailsVersion: 2, details: { ...atServer.details, dateOfBirth: '1995-06-02', guardian: null } }
    await press('Save')
    await waitFor(() => expect(focused()).toContain('These details were changed a moment ago. Look at them again.'))
    expect([document.body.textContent?.includes('are corrected'), kept, document.activeElement?.closest('form') === box('Full name').closest('form')]).toEqual([false, [], true])
  })

  it('keeps an adult who is saved by now, where the patient was of age when this was opened', () => {
    has({ dateOfBirth: '2008-12-30', guardian: { name: 'Bola Example', relation: 'mother' } })
    const was = draftOf(atServer)
    has({ dateOfBirth: '2012-12-30', guardian: { name: 'Chidi Example', relation: 'uncle' } })
    const now = draftOf(atServer)
    expect(changesOf(now, onto(now, was, { ...was, name: 'Ada Exemple' })).map(({ what }) => what)).toEqual(['Name'])
  })

  it('knows an adult who was corrected, also where the patient is of age by now', () => {
    has({ dateOfBirth: '2015-06-02', guardian: { name: 'Bola Example', relation: 'mother' } })
    const was = draftOf(atServer), draft = { ...was, adult: 'Bola Exemple' }
    has({ dateOfBirth: '1995-06-02', guardian: { name: 'Bola Exemple', relation: 'mother' } })
    expect(saysSo(draftOf(atServer), was, draft)).toBe(true)
  })

  it('keeps Save on the screen where the words above it push it down', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(lost())
    const into = vi.fn(); const button = screen.getByRole('button', { name: 'Save' })
    Object.assign(button, { scrollIntoView: into }); button.focus()
    await press('Save')
    expect([document.activeElement === button, into.mock.calls]).toEqual([true, [[{ block: 'nearest' }]]])
  })

  it('puts back what a try saved whose answer never came', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
    await press('Save')
    await press('Back'); type('Full name', ADA)
    expect(document.body.textContent).toContain('Press Continue to look at the request again.')
    await press('Continue')
    await waitFor(() => expect(focused()).toContain('Look at what changes now, then save again.'))
    expect(changes()).toEqual([`NameNowAda Exemple (fictional)New${ADA}`])
    await press('Save')
    expect(kept.map(({ body }) => body.patient.name)).toEqual(['Ada Exemple (fictional)', ADA])
  })

  it.each([['another reason', 'They gave a new phone number'], ['the same press', 'It was typed wrongly']])('keeps the doubt where the request can’t be read after a conflict either: %s', async (_what, second) => {
    await open(); await spelling()
    api.correctLabWalkIn.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
    await press('Save')
    why(second); api.correctLabWalkIn.mockRejectedValueOnce(refusal(412, 'VERSION_CONFLICT')); api.labWalkInRequest.mockRejectedValueOnce(lost())
    await press('Save')
    await waitFor(() => expect(document.body.textContent).toContain('We don’t know yet if this was savedThese details were changed a moment ago. They couldn’t be loaded again. Press Save again: it can’t be saved twice.'))
    await press('Back'); type('Full name', ADA); await press('Continue')
    await waitFor(() => expect(focused()).toContain('Look at what changes now, then save again.'))
    expect(changes()).toEqual([`NameNowAda Exemple (fictional)New${ADA}`])
  })

  it('reads the request where all is put back after a lost answer, and says how it stands', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(lost())
    await press('Save'); await press('Back'); type('Full name', ADA)
    api.labWalkInRequest.mockRejectedValueOnce(lost())
    await press('Continue')
    await waitFor(() => expect(document.body.textContent).toContain('The request couldn’t be loaded again.'))
    expect(document.body.textContent).toContain('We don’t know yet if this was saved')
    const reads = api.labWalkInRequest.mock.calls.length
    let answer: (came: WalkInRequest) => void = () => {}
    api.labWalkInRequest.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    await press('Continue'); await press('Continue')
    expect(api.labWalkInRequest.mock.calls.length).toBe(reads + 1)
    await act(async () => { answer(atServer) })
    // The try may still be on its way: it isn't called unsaved, and leaving asks first.
    await waitFor(() => expect(document.body.textContent).toContain('We don’t know yet if this was savedThe request still says what it said before. Press Continue to look at the request again.'))
    expect(document.body.textContent).not.toContain('Nothing is changed yet.')
    await act(async () => { fireEvent.click(screen.getAllByRole('link', { name: 'Back to the request' })[0]!) })
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Leave this page?' })).getByRole('button', { name: 'Cancel' }))
    // Somebody else's correction meanwhile is shown, and isn't called theirs.
    await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(lost())
    await press('Save'); await press('Back'); type('Full name', ADA)
    atServer = { ...atServer, detailsVersion: 2, details: { ...atServer.details, phone: '+2348037654321' } }
    await press('Continue')
    await waitFor(() => expect(focused()).toContain('These details were changed a moment ago. Look at them again.'))
    expect([box('Phone').value, kept]).toEqual(['0803 765 4321', []])
  })

  it('takes a new press for a new try where the server had other details under the same one', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(refusal(409, 'IDEMPOTENCY_CONFLICT'))
    await press('Save')
    expect(focused()).toContain('An earlier try was already saved with other details. Look at the request before you save it again.')
    await press('Save')
    expect(new Set(api.correctLabWalkIn.mock.calls.map(asked => asked[3] as string)).size).toBe(2)
  })

  it('says that the phone numbers can’t be read now, and keeps the same try for the next press', async () => {
    await open(); await spelling()
    // Said before the server looks for the key: nothing was saved, so the same press can be made again under it.
    api.correctLabWalkIn.mockRejectedValueOnce(refusal(409, 'WALK_IN_PHONES_UNREADABLE'))
    await press('Save')
    expect(focused()).toContain('Phone numbers can’t be read now, so nothing was saved. Try again in a moment.')
    await press('Save')
    expect(new Set(api.correctLabWalkIn.mock.calls.map(asked => asked[3] as string)).size).toBe(1)
  })

  it('leaves the doubt standing where the press before it was lost', async () => {
    await open(); await spelling()
    // Said before the server looks for the key, so it says nothing of what became of the press whose answer was lost.
    api.correctLabWalkIn.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await press('Save')
    expect(document.body.textContent).toContain('We don’t know yet if this was saved')
    api.correctLabWalkIn.mockRejectedValueOnce(refusal(409, 'WALK_IN_PHONES_UNREADABLE'))
    await press('Save')
    expect(document.body.textContent).toContain('We don’t know yet if this was saved')
    expect(document.body.textContent).toContain('Phone numbers can’t be read now, so nothing was saved. Try again in a moment.')
  })

  it.each([
    ['an adult', refusal(422, 'GUARDIAN_NEEDED'), 'They are under 18 today, so an adult is needed. Check the date of birth, and the date on this device.'],
    ['an age', refusal(400, 'VALIDATION_FAILED', ['patient.age']), ''],
  ])('says it where the page has no box for what is asked: %s', async (_what, refused, words) => {
    await open(); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(refused)
    await press('Save')
    expect([document.activeElement?.closest('form')?.textContent?.includes('What changes'), focused() !== '', focused()?.includes(words)]).toEqual([true, true, true])
  })

  it('puts it on what somebody else saved meanwhile, and has it looked at again', async () => {
    await open(); await spelling()
    atServer = { ...atServer, detailsVersion: 2, details: { ...atServer.details, phone: '+2348037654321' } }
    await press('Save')
    await waitFor(() => expect(focused()).toContain('These details were changed a moment ago. Look at what changes now, then save again.'))
    expect(document.activeElement!.compareDocumentPosition(screen.getByRole('heading', { name: 'What changes' }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect([changes(), kept]).toEqual([[`NameNow${ADA}NewAda Exemple (fictional)`], []])
    await press('Save')
    expect(kept.map(({ body }) => [body.expectedVersion, body.patient.name, body.patient.phone])).toEqual([[2, 'Ada Exemple (fictional)', '+2348037654321']])
  })

  it('takes back the signature, and the doubt about an earlier try, once somebody else’s details are there', async () => {
    await open()
    type('Phone', '0803 765 4321'); await press('Continue'); why('They gave a new phone number'); sign()
    api.correctLabWalkIn.mockRejectedValueOnce(lost())
    await press('Save')
    expect(document.body.textContent).toContain('We don’t know yet if this was saved')
    // Also where it was another number that they tried to save first.
    await press('Back'); type('Phone', '0803 765 4322'); await press('Continue'); sign()
    atServer = { ...atServer, detailsVersion: 2, details: { ...atServer.details, name: 'Ada Other' } }
    await press('Save')
    await waitFor(() => expect(focused()).toContain('Look at what changes now, then save again.'))
    expect([document.body.textContent?.includes('We don’t know yet'), screen.getByRole<HTMLInputElement>('checkbox', { name: 'They signed the new slip' }).checked]).toEqual([false, false])
  })

  it('doesn’t take for its own what a colleague saved later, though it is the same as an earlier try', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(lost())
    await press('Save')
    why('They gave a new phone number')
    atServer = { ...atServer, detailsVersion: 2, details: { ...atServer.details, doctorPhone: null, secondContact: { name: 'Uche Example', phone: '+2348061230000' } } }
    await press('Save')
    await waitFor(() => expect(focused()).toContain('Look at what changes now, then save again.'))
    await press('Back'); type('Full name', ADA); type('Phone', '0809 876 5432'); await press('Continue'); why('They gave a new phone number')
    atServer = { ...atServer, detailsVersion: 3, details: { ...atServer.details, name: 'Ada Exemple (fictional)' } }
    await press('Save')
    await waitFor(() => expect(focused()).toContain('Look at what changes now, then save again.'))
    expect(changes()).toEqual([expect.stringMatching(/^Phone/)])
  })

  it('goes on trying where what somebody else saved can’t be read', async () => {
    await open(); await spelling()
    atServer = { ...atServer, detailsVersion: 2 }
    api.labWalkInRequest.mockRejectedValueOnce(lost())
    await press('Save')
    await waitFor(() => expect(focused()).toContain('They couldn’t be loaded again. Press Save to try once more.'))
    await press('Save')
    await waitFor(() => expect(focused()).toContain('Look at what changes now'))
    await press('Save')
    expect(kept).toHaveLength(1)
  })

  it('stays in doubt where the next answer says nothing of it', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(429, 'RATE_LIMITED'))
    await press('Save'); await press('Save')
    expect(document.body.textContent).toContain('We don’t know yet if this was saved')
    await press('Save')
    expect(new Set(api.correctLabWalkIn.mock.calls.map(asked => asked[3] as string)).size).toBe(1)
  })

  it('says that it looks like somebody else, and saves nothing', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(refusal(409, 'USE_WRONG_PERSON'))
    await press('Save')
    expect([focused(), kept]).toEqual([expect.stringContaining('This looks like another person, so it can’t be changed here.'), []])
    expect(screen.getByText('Ask a colleague in the laboratory who can.')).toBeTruthy()
  })

  it('leads to where the whole request is ended, from the start and where it looks like somebody else', async () => {
    session.facility = fakeFacility([...ALL, 'lab.result.entered-in-error'])
    await open()
    const ways = () => screen.queryAllByRole('link', { name: 'Wrong person' }).map(link => link.getAttribute('href'))
    expect(ways()).toEqual(['/provider/laboratory/requests/lr-1/wrong-person'])
    await spelling()
    expect(ways()).toEqual([])
    api.correctLabWalkIn.mockRejectedValueOnce(refusal(409, 'USE_WRONG_PERSON')).mockRejectedValueOnce(refusal(403, 'FORBIDDEN'))
    await press('Save')
    expect(ways()).toEqual(['/provider/laboratory/requests/lr-1/wrong-person'])
    await press('Save')
    expect(ways()).toEqual([])
  })

  it('asks for the slip where only the server knows that one is needed', async () => {
    await open(); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(refusal(422, 'SLIP_NEEDED'))
    await press('Save')
    expect([(document.activeElement as HTMLInputElement).type, described()]).toEqual(['checkbox', 'Ask for a new signed slip first.'])
    sign(); await press('Save')
    expect(kept.map(({ body }) => body.slipSigned)).toEqual([true])
  })

  it.each([
    ['the adult', refusal(422, 'GUARDIAN_NEEDED'), 'Adult’s name', 'Under 18: who is the adult?'],
    ['the box it names', refusal(400, 'VALIDATION_FAILED', ['patient.phone']), 'Phone of the adult or the child', 'This wasn’t accepted. Check it.'],
  ])('goes back to %s', async (_what, refused, label, words) => {
    await open({ dateOfBirth: '2015-01-01', guardian: { name: 'Bola Example', relation: 'mother' } }); await spelling()
    api.correctLabWalkIn.mockRejectedValueOnce(refused)
    await press('Save')
    await waitFor(() => expect(document.activeElement).toBe(box(label)))
    expect(described()).toBe(words)
  })

  it('shows on the request what may be corrected', async () => {
    has({ dateOfBirth: '2011-03-01', guardian: null, noAdultReason: 'Came from school', tellDoctor: true }, { outside: DOCTOR })
    const view = site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    for (const words of ['No adultCame from school', 'May tell the doctorYes']) expect(document.body.textContent).toContain(words)
    view.unmount(); has({ tellDoctor: false }, { outside: DOCTOR }); site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    expect(document.body.textContent).toContain('May tell the doctorNo')
  })

  it('isn’t offered to a role that takes no requests, and reads nothing for it', async () => {
    session.facility = fakeFacility(['lab.work-item.read'])
    has()
    const view = site(ONE)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    expect(screen.queryByRole('link', { name: 'Correct the details' })).toBeNull()
    view.unmount(); api.labWalkInRequest.mockClear()
    site()
    expect([screen.getByText('You can’t correct requests here') !== null, api.labWalkInRequest.mock.calls]).toEqual([true, []])
  })
})
