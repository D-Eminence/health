import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, renderDept } from '../harness'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { forgetLastReadChecks, HealthChecks, NEXT_TAP_AFTER_MS } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memorySensitiveStore, setOutreachSensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { TYPE_AGAIN } from '../../../../ehr-blue/departments/outreach/typedWhileSaving'

/*
 * Health checks and sensitive tests as closed rows (owner, 29 Dec 2026; CheckRow.tsx): one open at a time, what is filled
 * in and every warning in sight while closed, never a sensitive result, and "Next person" saving both sections first.
 * Fictional data only.
 */

vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(['outreach.registration.read', 'outreach.registration.write', 'outreach.sensitive-test.read', 'outreach.sensitive-test.write'],
      { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Demo Hospital Outreach', roles: ['clinician'] })),
  }
})
const api = vi.hoisted(() => ({ outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
const go = vi.fn()
const next = { ref: { current: null as (() => void) | null }, held: false, go }
let confirm: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  forgetOutreachServed()
  forgetLastReadChecks()
  forgetOutreachTab()
  sessionStorage.clear()
  localStorage.clear()
  setOutreachQueueStore({ ...memoryQueueStore(), durable: true })
  setOutreachChecksStore({ ...memoryChecksStore(), durable: true })
  setOutreachSensitiveStore({ ...memorySensitiveStore(), durable: true })
  api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [], sensitiveTests: ['hiv', 'hbsag', 'genotype'] } })
  api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null, offers: { sensitiveTests: ['hiv', 'hbsag', 'genotype'] } })
  api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string, input: Record<string, unknown>) => ({ screening: { ...input, caseId, version: 1,
    recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' } }))
  api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string, tests: Record<string, unknown>[]) => ({ sensitiveTests: { caseId, version: 1,
    tests: tests.map(test => ({ ...test, version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' })) },
  offers: { sensitiveTests: ['hiv', 'hbsag', 'genotype'] } }))
  confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
})
afterEach(() => { confirm.mockRestore(); setOutreachSensitiveStore(null); clockBack() })

const press = async (button: HTMLElement) => { await act(async () => { fireEvent.click(button) }) }
const region = (name = 'Health checks') => screen.getByRole('region', { name })
const row = (name: string, section?: string) => {
  const group = within(region(section)).getByRole('group', { name })
  return { group, button: within(group).getAllByRole('button').find(button => button.hasAttribute('aria-expanded'))! }
}
const field = (name: RegExp | string, section?: string) => within(region(section)).getByLabelText(name) as HTMLInputElement
const type = (name: RegExp | string, value: string, section?: string) => fireEvent.change(field(name, section), { target: { value } })
const open = async (sensitive = false) => {
  renderDept(<HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={40} sex="female" next={next} keepOffline keepSensitive accountId="staff-demo-1" />)
  await within(await screen.findByRole('region', { name: 'Health checks' })).findByRole('button', { name: 'Save health checks' })
  if (sensitive) await waitFor(() => expect(row('HIV rapid test', 'Sensitive tests')).toBeTruthy())
  aSecondLater()
}
const SENSITIVE = 'Sensitive tests'
const HIV = 'HIV rapid test'

const HBSAG = 'Hepatitis B rapid test (HBsAg)'
const foot = () => document.querySelector('[data-save-result]') as HTMLElement
const saveButton = () => within(region()).getByRole('button', { name: 'Save health checks' })
const nextButton = () => document.querySelector('[data-next-person]') as HTMLElement
const settle = () => act(async () => { await new Promise(done => { setTimeout(done, 60) }) })
const tap = async () => { aSecondLater(); await press(nextButton()); await settle() }
const save = async () => { aSecondLater(); await press(saveButton()); await settle() }
const holdText = () => screen.queryByRole('group', { name: 'Before the next person' })?.textContent ?? ''
const OFF = new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'hiv' } })
describe('Test results beside Save, and the way on', () => {
  it('a test switched off meanwhile: once said, the next tap asks, then goes', async () => {
    await open(true)
    const { testSwitchedOff } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
    expect(testSwitchedOff(OFF)).toBe('hiv')
    api.saveOutreachSensitiveTests.mockRejectedValue(OFF)
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await tap()

    confirm.mockReturnValue(true)
    for (let i = 0; i < 4; i += 1) await tap()

    expect(go).toHaveBeenCalled()
  })
  it.each([['on', false], ['switched off meanwhile', true]])('counselling ticked with no result chosen, another result saved: said, and asked before leaving (%s)', async (_what, off) => {
    await open(true)
    api.saveOutreachSensitiveTests.mockImplementation(async (_f: string, caseId: string, tests: { test: string }[]) => (
      { sensitiveTests: { caseId, version: 1, tests: tests.map(test => ({ ...test, version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' })) },
        offers: { sensitiveTests: off ? ['hbsag', 'genotype'] : ['hiv', 'hbsag', 'genotype'] } }))
    await press(row(HIV, SENSITIVE).button)
    await press(field('Pre-test counselling given', SENSITIVE))
    type(`${HBSAG} result`, 'non_reactive', SENSITIVE)
    confirm.mockReturnValue(false)
    await waitFor(async () => { await tap(); expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1) })
    expect(region(SENSITIVE).textContent).toContain('Not saved yet: HIV rapid test.')
    expect(go).not.toHaveBeenCalled()
    await tap()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(go).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    for (let i = 0; i < 3 && !go.mock.calls.length; i += 1) await tap()
    expect(go).toHaveBeenCalled()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
  })
  it('kept on the phone, then refused by itself while the page is open: the foot no longer says it waits to be sent', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL); api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await save()

    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    const { sendSensitiveNow, } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
    const { outreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
    const [entry] = await (await outreachSensitiveStore()).list()
    await act(async () => { await sendSensitiveNow(entry!.entryId) }); await settle()

    expect(row(HIV, SENSITIVE).button.textContent).toContain('Not sent')
    expect(foot().textContent).not.toContain('to be sent')
  })
  it('kept on the phone, then sent by itself', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL)
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await save()
    const before = foot().textContent
    const { sendSensitiveNow, } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
    const { outreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
    const [entry] = await (await outreachSensitiveStore()).list()
    if (entry) await act(async () => { await sendSensitiveNow(entry.entryId) }); await settle()
    expect((await (await outreachSensitiveStore()).list()).length).toBe(0); expect([before, foot().textContent]).toEqual([before, ''])
  })
  it('refused, then saved with the section’s own button: the foot', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await save()

    await press(within(region(SENSITIVE)).getByRole('button', { name: 'Save results' })); await settle()

    expect(foot().textContent).not.toContain('aren’t saved')
    expect(foot().textContent).toBe('')
  })
  it('no signal, half a pressure and a reactive result: said, and the page asks or stays', async () => {
    await open(true)
    for (const one of [api.saveOutreachScreening, api.outreachScreening, api.saveOutreachSensitiveTests, api.outreachSensitiveTests]) one.mockRejectedValue(NO_SIGNAL)
    await press(row('Vital signs').button)
    type(/top number/, '200'); type(/^Pulse/, '72'); type(`${HIV} result`, 'reactive', SENSITIVE)
    await tap()

    await tap()

    await new Promise(done => { setTimeout(done, NEXT_TAP_AFTER_MS + 50) })
    await tap()

    expect(go.mock.calls.length === 0 || confirm.mock.calls.length > 0).toBe(true)
  })
  it('200/125 saved, a result refused, the result emptied: the warning is held', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    type(/top number/, '200'); type(/bottom number/, '125'); type(`${HIV} result`, 'reactive', SENSITIVE)
    await tap(); await tap()
    expect(go).not.toHaveBeenCalled()
    type(`${HIV} result`, '', SENSITIVE)
    await tap()

    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
  })
  it('health checks refused, reactive saved: pressed again, results sent once only', async () => {
    await open(true)
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(403, 'x', { code: 'FORBIDDEN' }))
    type(/^Pulse/, '72'); type(`${HIV} result`, 'reactive', SENSITIVE)
    await tap(); await tap(); await tap()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)

    type(/^Pulse/, '')
    await tap()

    expect(holdText()).toContain('HIV')
  })
  it('health checks clash (someone else first), result typed: both', async () => {
    await open(true)
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
    type(/^Pulse/, '72'); type(`${HIV} result`, 'reactive', SENSITIVE)
    await tap()

    await tap();
    expect(holdText()).toContain('HIV')
  })
  it('a hospital team with no signal: never "Results saved."', async () => {
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={40} sex="female" next={next} accountId="staff-demo-1" />)
    await within(await screen.findByRole('region', { name: 'Health checks' })).findByRole('button', { name: 'Save health checks' })
    await waitFor(() => expect(row('HIV rapid test', 'Sensitive tests')).toBeTruthy())
    type(`${HIV} result`, 'non_reactive', SENSITIVE); await save()
    expect(foot().textContent).toContain('Results saved.')
    for (const one of [api.saveOutreachScreening, api.outreachScreening, api.saveOutreachSensitiveTests, api.outreachSensitiveTests]) one.mockRejectedValue(NO_SIGNAL)
    type(`${HBSAG} result`, 'reactive', SENSITIVE); type(/^Pulse/, '72'); await save()
    expect(foot().textContent).toBe('Warning: The health checks aren’t saved. The test results aren’t saved. See why under Sensitive tests.')
    await tap(); await tap(); expect(go).not.toHaveBeenCalled()
  })
  it('a switched-off test beside one that is on: the other is saved once, the way on asks', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockImplementation(async (_f: string, caseId: string, tests: { test: string }[]) => {
      if (tests.some(({ test }) => test === 'hiv')) throw OFF
      return { sensitiveTests: { caseId, version: 1, tests: tests.map(test => ({ ...test, version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' })) }, offers: { sensitiveTests: ['hbsag', 'genotype'] } }
    })
    type(`${HIV} result`, 'reactive', SENSITIVE); type(`${HBSAG} result`, 'reactive', SENSITIVE)
    await tap(); await tap(); await tap()
    expect(api.saveOutreachSensitiveTests.mock.calls.filter(call => call[2].length === 1 && call[2][0].test === 'hbsag')).toHaveLength(1)
    expect(go).not.toHaveBeenCalled()
    expect(field(`${HIV} result`, SENSITIVE).disabled).toBe(true)
    expect(confirm).toHaveBeenCalled()
  })
  it('a switched-off result said before, then another result typed: that one is saved, and the way on still asks', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(OFF)
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await tap()
    expect(region(SENSITIVE).textContent).toContain('is switched off here right now')
    expect(confirm).not.toHaveBeenCalled()
    type(`${HBSAG} result`, 'non_reactive', SENSITIVE)
    await tap()
    expect(api.saveOutreachSensitiveTests.mock.calls.at(-1)![2]).toMatchObject([{ test: 'hbsag' }])
    expect(confirm).toHaveBeenCalledWith('You have results that aren’t saved. Leave anyway?')
    expect(go).not.toHaveBeenCalled()
  })
  it('a red field emptied, then only a result to save: the words for today are said', async () => {
    await open(true)
    type(/top number/, '200'); type(/bottom number/, '125'); type(/^Pulse/, '7')
    await save()
    expect(document.activeElement).toBe(field(/^Pulse/))
    expect(holdText()).toBe('')
    type(/^Pulse/, ''); type(`${HIV} result`, 'reactive', SENSITIVE)
    await save()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    expect(holdText()).toContain(HIV)
  })
  /** 200/125 saved with a plain Save on a slow line; `meanwhile` is done before the answer. */
  const slowSave = async (meanwhile: () => void) => {
    let answer = () => {}
    const saveNow = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementationOnce(async (...sent: unknown[]) => { await new Promise<void>(done => { answer = done }); return saveNow(...sent) })
    type(/top number/, '200'); type(/bottom number/, '125')
    aSecondLater(); saveButton().focus(); await press(saveButton())
    act(meanwhile)
    await act(async () => { answer() }); await settle()
  }
  it('a name typed while a plain Save sends the health checks: the cursor stays there, and "Next person" stays for the words once', async () => {
    await open(true)
    await slowSave(() => { field(/^Tested by/, SENSITIVE).focus(); type(/^Tested by/, 'Amina', SENSITIVE) })
    expect(document.activeElement).toBe(field(/^Tested by/, SENSITIVE))
    expect(field(/^Tested by/, SENSITIVE).value).toBe('Amina')
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    type(/^Tested by/, 'Amina Bello', SENSITIVE)
    expect(holdText()).toBe('')
    confirm.mockReturnValue(true)
    await tap()
    expect(go).not.toHaveBeenCalled()
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
  })
  it('a result chosen while a plain Save sends the health checks isn’t said with them: it isn’t saved, and the button saves it', async () => {
    await open(true)
    await slowSave(() => type(`${HIV} result`, 'reactive', SENSITIVE))
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    expect(holdText()).not.toContain(HIV)
    expect(nextButton().textContent).toBe('Save and next person')
    await tap()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(go).not.toHaveBeenCalled()
    expect(holdText()).toContain(HIV)
  })
  it('a result typed before the tap is part of the save: nothing can be typed until it is saved too', async () => {
    await open(true)
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await slowSave(() => {
      expect(field(`${HIV} result`, SENSITIVE).disabled).toBe(true)
      expect(field(/^Tested by/, SENSITIVE).readOnly).toBe(true)
    })
    expect(field(`${HIV} result`, SENSITIVE).disabled).toBe(false)
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    expect(holdText()).toContain(HIV)
  })
  it('a name typed while the results are being saved isn’t cut: it is asked for again', async () => {
    await open(true)
    type(`${HIV} result`, 'reactive', SENSITIVE)
    const tester = () => field(/^Tested by/, SENSITIVE)
    await slowSave(() => { tester().focus(); fireEvent.keyDown(tester(), { key: 'A' }) })
    expect(document.activeElement).not.toBe(tester())
    expect(tester().value).toBe('')
    expect(region(SENSITIVE).textContent).toContain(TYPE_AGAIN)
  })
  it('a results field to put right comes first too: nothing over it', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(422, 'x', { code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE', details: { field: 'consentMethod' } }))
    type(/top number/, '200'); type(/bottom number/, '125'); type(`${HIV} result`, 'reactive', SENSITIVE)
    await save()
    expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true')
    expect(region(SENSITIVE).contains(document.activeElement)).toBe(true)
    expect(holdText()).toBe('')
    await tap()
    expect(go).not.toHaveBeenCalled()
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
  })
  const sugar = (value: string) => fireEvent.change(document.querySelector('input[name="glucoseValue"]')!, { target: { value } })
  /** As in a browser: the button pressed has the focus while its save runs. */
  const pressed = async (button: HTMLElement) => { aSecondLater(); button.focus(); await press(button); await settle() }
  it.each([['Save', saveButton, false], ['Save', saveButton, true], ['Save and next person', nextButton, true]])(
    'a list left to choose from takes the focus, though it was locked while the results were saved (%s, result typed first: %s)', async (_name, button, result) => {
      await open(true)
      type(/top number/, '200'); type(/bottom number/, '125'); sugar('6')
      if (result) type(`${HIV} result`, 'reactive', SENSITIVE)
      await pressed(button())
      expect(document.activeElement).toBe(document.querySelector('select[name="glucoseUnit"]'))
      expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true')
      expect(holdText()).toBe('')
      await tap()
      expect(go).not.toHaveBeenCalled()
    })
  it.each([false, true])('typed on in a locked box while a field is left out: the rest of the number doesn’t go into that field either (result typed first: %s)', async result => {
    await open(true)
    type(/^Pulse/, '7')
    if (result) type(`${HIV} result`, 'reactive', SENSITIVE)
    const weight = () => field(/^Weight/)
    await slowSave(() => { weight().focus(); fireEvent.keyDown(weight(), { key: '8' }) })
    expect(field(/^Pulse/).getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement?.matches('input, textarea')).toBe(false)
    expect(weight().value).toBe('')
    expect(region().textContent).toContain(TYPE_AGAIN)
  })
  /** Blood sugar with no unit: the save leaves it out, and the volunteer is in "Tested by" when it ends. */
  const leftOut = async (result: boolean, meanwhile: () => void) => {
    await open(true)
    sugar('25')
    if (result) type(`${HIV} result`, 'reactive', SENSITIVE)
    await slowSave(meanwhile)
  }
  const unit = () => document.querySelector('select[name="glucoseUnit"]') as HTMLSelectElement
  it('a name typed on while the save leaves a list to choose from: the list never takes the cursor, as a letter would choose in it', async () => {
    const tester = () => field(/^Tested by/, SENSITIVE)
    const focused = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      await leftOut(false, () => { tester().focus(); type(/^Tested by/, 'Amina', SENSITIVE); focused.mockClear() })
      expect(unit().getAttribute('aria-invalid')).toBe('true')
      expect(focused.mock.contexts).not.toContain(unit())
      expect(document.activeElement).toBe(tester())
      expect(tester().value).toBe('Amina')
    } finally { focused.mockRestore() }
  })
  it('the same with a result to save, the box locked: neither the list nor the box has the cursor after', async () => {
    const tester = () => field(/^Tested by/, SENSITIVE)
    const focused = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      await leftOut(true, () => { tester().focus(); fireEvent.keyDown(tester(), { key: 'A' }); focused.mockClear() })
      expect(unit().getAttribute('aria-invalid')).toBe('true')
      expect(focused.mock.contexts).not.toContain(unit())
      expect(document.activeElement).toBe(document.body)
      expect(region(SENSITIVE).textContent).toContain(TYPE_AGAIN)
      // Said all the same, and "Next person" stays for it.
      expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
      confirm.mockReturnValue(true)
      await tap()
      expect(go).not.toHaveBeenCalled()
    } finally { focused.mockRestore() }
  })
  it('Enter, then typed on in the same box: the list left to choose from doesn’t take the rest of it', async () => {
    await open(true)
    let answer = () => {}
    const saveNow = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementationOnce(async (...sent: unknown[]) => { await new Promise<void>(done => { answer = done }); return saveNow(...sent) })
    sugar('25'); type(/^Pulse/, '72')
    const pulse = field(/^Pulse/)
    aSecondLater(); pulse.focus()
    await act(async () => { fireEvent.submit(pulse.closest('form')!) })
    fireEvent.keyDown(pulse, { key: '8' })
    await act(async () => { answer() }); await settle()
    expect(unit().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(document.body)
  })
  it('a results field named as missing doesn’t take the cursor from a name being typed', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(422, 'x', { code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE', details: { field: 'consentMethod' } }))
    type(`${HIV} result`, 'reactive', SENSITIVE)
    const tester = () => field(/^Tested by/, SENSITIVE)
    await slowSave(() => { tester().focus(); fireEvent.keyDown(tester(), { key: 'P' }) })
    const agreed = document.querySelector('select[name="consentMethod"]')!
    expect(agreed.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(document.body)
  })
})
