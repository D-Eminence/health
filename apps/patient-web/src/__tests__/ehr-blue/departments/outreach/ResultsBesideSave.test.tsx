import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, firstSecondOver, renderDept } from '../harness'
import { HEALTH_ID_TO_CHECK } from '../../../../ehr-blue/departments/outreach/CreateHealthId'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { forgetLastReadChecks, HealthChecks, keptExceptText, leaveHealthChecks, NEXT_TAP_AFTER_MS, NOT_ALL_SENT, SCREENING_QUEUED_MEMBERSHIP_PAGE, SCREENING_QUEUED_SESSION, type NextPerson } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, memoryQueueStore, outreachChecksStore, setOutreachChecksStore, setOutreachQueueStore, type HealthChecksStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memorySensitiveStore, outreachSensitiveStore, setOutreachSensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { SENSITIVE_FAILED, SENSITIVE_KEPT_SESSION } from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import { forgetOutreachTab, giveUpWork } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { OUTREACH_ACCESS_ENDED } from '../../../../staff/outreachAccess'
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
  // An answer meant for one call only, and not asked for, isn't the next test's.
  for (const call of Object.values(api)) call.mockReset()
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
const open = async (sensitive = false, first?: NextPerson['first']) => {
  renderDept(<HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={40} sex="female" next={{ ...next, first }} keepOffline keepSensitive accountId="staff-demo-1" />)
  await within(await screen.findByRole('region', { name: 'Health checks' })).findByRole('button', { name: 'Save health checks' })
  if (sensitive) await waitFor(() => expect(row('HIV rapid test', 'Sensitive tests')).toBeTruthy())
  await firstSecondOver()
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
  it.each([['Save', false], ['Save', true], ['Next person', false], ['Next person', true]])(
    'the sign-in had run out at "%s", with both typed: both are kept on the phone (the page gone meanwhile: %s)', async (button, pageGone) => {
      await open(true)
      const ended = new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' })
      let answer = () => {}
      api.saveOutreachScreening.mockImplementation(async () => { await new Promise<void>(done => { answer = done }); throw ended })
      api.saveOutreachSensitiveTests.mockRejectedValue(ended)
      type(/^Pulse/, '80')
      type(`${HIV} result`, 'reactive', SENSITIVE)
      await (button === 'Save' ? save() : tap())
      if (pageGone) cleanup()
      await act(async () => { answer(); await new Promise(done => { setTimeout(done, 200) }) })
      const { outreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
      const { healthChecksKeptFor } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
      expect((await healthChecksKeptFor('staff-demo-1', GROUP_ID, { caseId: 'case-1' }))?.input.pulseBpm).toBe(80)
      expect((await (await outreachSensitiveStore()).list()).flatMap(entry => entry.tests.map(({ test, result }) => `${test} ${result}`))).toEqual(['hiv reactive'])
      if (pageGone) expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
      // A reactive result: what to do for them today is said first.
      expect(go).not.toHaveBeenCalled()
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
  /** HIV is switched off, and the hepatitis B result can't be saved: `why`. */
  const offAndNot = (why: () => unknown) => api.saveOutreachSensitiveTests.mockImplementation(async (_f: string, _caseId: string, tests: { test: string }[]) => {
    throw tests.some(({ test }) => test === 'hiv') ? OFF : why()
  })
  it.each([
    ['held by this page only', false, () => NO_SIGNAL],
    ['kept on the phone and refused', true, () => new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' })],
    ['kept on the phone, and someone else saved one first', true, null],
  ] as const)('a switched-off result typed, and another %s: said once, then asked, then the way on goes', async (_what, durable, why) => {
    setOutreachSensitiveStore({ ...memorySensitiveStore(), durable })
    await open(true)
    offAndNot(why ?? (() => NO_SIGNAL))
    if (durable) {
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL)
      type(`${HBSAG} result`, 'non_reactive', SENSITIVE)
      await save()
      if (!why) {
        const theirs = { caseId: 'case-1', version: 3, tests: [{ test: 'hbsag', result: 'reactive', version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-2', updatedAt: '2026-12-29T09:30:00.000Z' }] }
        api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: theirs, offers: { sensitiveTests: ['hiv', 'hbsag', 'genotype'] } })
        offAndNot(() => new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_CONFLICT' }))
      }
      const { sendSensitiveNow } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
      const { outreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
      const [entry] = await (await outreachSensitiveStore()).list()
      await act(async () => { await sendSensitiveNow(entry!.entryId) }); await settle()
    } else {
      type(`${HBSAG} result`, 'non_reactive', SENSITIVE)
      await tap()
    }
    type(`${HIV} result`, 'reactive', SENSITIVE)
    for (let i = 0; i < 4 && !confirm.mock.calls.length; i += 1) await tap()
    expect(confirm).toHaveBeenCalled()
    expect(go).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    for (let i = 0; i < 4 && !go.mock.calls.length; i += 1) await tap()
    expect(go).toHaveBeenCalledWith('stuck', expect.anything())
  })
  it.each([['404', () => new HidApiError(404, 'x', { code: 'NOT_FOUND' })], ['403', () => new HidApiError(403, 'x', { code: 'FORBIDDEN' })]])('typed, and the results read again are answered %s: what was typed stays, and leaving asks', async (_code, answer) => {
    api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
    await open(true)
    type(`${HIV} result`, 'reactive', SENSITIVE)
    api.outreachSensitiveTests.mockRejectedValue(answer())
    await act(async () => { window.dispatchEvent(new Event('online')) }); await settle()
    expect(field(`${HIV} result`, SENSITIVE).value).toBe('reactive')
    expect(leaveHealthChecks()).toBe(false)
    expect(confirm).toHaveBeenCalledWith('You have results that aren’t saved. Leave anyway?')
  })
  it.each([['Save', saveButton], ['Save and next person', nextButton]])('while the results are being saved, "%s" shows it', async (_name, button) => {
    await open(true)
    let land = () => {}
    api.saveOutreachSensitiveTests.mockImplementationOnce(async () => { await new Promise<void>(resolve => { land = resolve }); throw NO_SIGNAL })
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    aSecondLater(); await press(button()); await settle()
    const saving = within(region()).getByRole('button', { name: 'Saving…' })
    expect(saving.textContent).toBe('Saving…')
    for (const one of [saving, nextButton()]) { expect(one.getAttribute('aria-disabled')).toBe('true'); expect(one.getAttribute('aria-busy')).toBe('true') }
    await act(async () => { land() }); await settle()
    expect(saveButton().textContent).toBe('Save')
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
  const slowSave = async (meanwhile: () => void, button = saveButton, refused?: HidApiError) => {
    let answer = () => {}
    const saveNow = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementationOnce(async (...sent: unknown[]) => { await new Promise<void>(done => { answer = done }); if (refused) throw refused; return saveNow(...sent) })
    type(/top number/, '200'); type(/bottom number/, '125')
    aSecondLater(); button().focus(); await press(button())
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
  it('the button says "Saving…" until the results are saved too', async () => {
    await open(true)
    type(/^Pulse/, '80')
    type(`${HIV} result`, 'reactive', SENSITIVE)
    let come = () => {}
    const answer = api.saveOutreachSensitiveTests.getMockImplementation()!
    api.saveOutreachSensitiveTests.mockImplementationOnce(async (...all: unknown[]) => { await new Promise<void>(done => { come = done }); return answer(...all) as unknown })
    await save()
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    const button = within(region()).getByRole('button', { name: 'Saving…' })
    expect([button.textContent, button.getAttribute('aria-disabled')]).toEqual(['Saving…', 'true'])
    await act(async () => { come(); await new Promise(done => { setTimeout(done, 60) }) })
    expect(saveButton().getAttribute('aria-disabled')).toBeNull()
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
  const tester = () => field(/^Tested by/, SENSITIVE)
  const weight = () => field(/^Weight/)
  it('a key lost in a locked box, then on to an open one: the open box keeps the cursor and all that is typed in it', async () => {
    await open(true)
    await slowSave(() => { weight().focus(); fireEvent.keyDown(weight(), { key: '6' }); tester().focus(); type(/^Tested by/, 'Musa', SENSITIVE) })
    expect(document.activeElement).toBe(tester())
    expect(tester().value).toBe('Musa')
    expect(region().textContent).toContain(TYPE_AGAIN)
  })
  /** Its name is another one while it saves. */
  const saving = () => document.querySelector('[data-form-actions] button[type="submit"]') as HTMLElement
  const REFUSED = new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' })
  it('why a save was refused doesn’t take the cursor from a box typed in; it is shown and said all the same', async () => {
    await open(true)
    await slowSave(() => { tester().focus(); type(/^Tested by/, 'Musa', SENSITIVE) }, saveButton, REFUSED)
    expect(document.activeElement).toBe(tester())
    expect(region().querySelector('[data-refused] [role="alert"]')?.textContent).toBeTruthy()
  })
  it('it does take it from a volunteer who only waited', async () => {
    await open(true)
    await slowSave(() => {}, saveButton, REFUSED)
    expect(document.activeElement?.id).toMatch(/-error$/)
  })
  it.each([
    ['a tap on a locked list', () => { fireEvent.pointerUp(field(/^Pulse/).closest('form')!.querySelector('select:disabled')!) }],
    ['the arrow keys, to scroll', () => { fireEvent.keyDown(saving(), { key: 'ArrowDown' }) }],
    ['another row opened', () => { fireEvent.click(row(HIV, SENSITIVE).button) }],
  ])('%s while a save ends with a list left to choose from: the list doesn’t take the cursor', async (_what, meanwhile) => {
    const focused = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      await leftOut(false, () => { meanwhile(); focused.mockClear() })
      expect(unit().getAttribute('aria-invalid')).toBe('true')
      expect(focused.mock.contexts).not.toContain(unit())
    } finally { focused.mockRestore() }
  })
  it('Save pressed again meanwhile isn’t going on: the list left to choose from takes the cursor', async () => {
    await leftOut(false, () => { fireEvent.pointerUp(saving()); fireEvent.click(saving()); fireEvent.keyDown(saving(), { key: 'Enter' }) })
    expect(document.activeElement).toBe(unit())
  })
  it('the results saved by Enter in "Tested by" while the health checks are still being sent: Pulse in red doesn’t take the rest of a name', async () => {
    await open(true)
    type(/^Pulse/, '7')
    await slowSave(() => {
      type(`${HIV} result`, 'non_reactive', SENSITIVE)
      tester().focus(); type(/^Tested by/, 'Musa', SENSITIVE)
      fireEvent.submit(tester().closest('form')!)
    })
    expect(field(/^Pulse/).getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(tester())
  })
  it('"Next person" locks the results too from the tap: a name begun then is never stored in part, and the page stays', async () => {
    await open(true)
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await slowSave(() => {
      expect(field(`${HIV} result`, SENSITIVE).disabled).toBe(true)
      expect(tester().readOnly).toBe(true)
      tester().focus(); fireEvent.keyDown(tester(), { key: 'M' })
    }, nextButton)
    expect(api.saveOutreachSensitiveTests.mock.calls.at(-1)![2]).toMatchObject([{ test: 'hiv', testerName: null }])
    expect(go).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
    expect(region(SENSITIVE).textContent).toContain(TYPE_AGAIN)
  })
  it('"Next person" stays for a volunteer who went back to a box, and nothing takes the cursor from it', async () => {
    await open(true)
    await slowSave(() => { weight().focus() }, nextButton)
    expect(go).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(weight())
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    // The words haven't been read yet for certain: it stays for them once.
    await tap()
    expect(go).not.toHaveBeenCalled()
    expect(document.activeElement?.id).toMatch(/-hold$/)
    await tap()
    expect(go).toHaveBeenCalledTimes(1)
  })
  it('a name typed on after its box let go: a space doesn’t scroll the page, until the page is used again', async () => {
    await open(true)
    await slowSave(() => { weight().focus(); fireEvent.keyDown(weight(), { key: '6' }) })
    expect(document.activeElement).toBe(document.body)
    expect(fireEvent.keyDown(document.body, { key: ' ' })).toBe(false)
    expect(fireEvent.keyDown(document.body, { key: 'a' })).toBe(true)
    act(() => { tester().focus() })
    expect(fireEvent.keyDown(tester(), { key: ' ' })).toBe(true)
    act(() => { tester().blur() })
    expect(fireEvent.keyDown(document.body, { key: ' ' })).toBe(true)
  })
  it('the words of a refused save aren’t left over a field in red after the next one', async () => {
    await open(true)
    type(/^Pulse/, '7')
    await slowSave(() => {}, saveButton, REFUSED)
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    await save()
    expect(document.activeElement).toBe(field(/^Pulse/))
    expect(holdText()).toBe('')
  })
  it('the page only made larger meanwhile isn’t going on either', async () => {
    await leftOut(false, () => { fireEvent.keyDown(saving(), { key: 'Control' }); fireEvent.keyDown(saving(), { key: '+', ctrlKey: true }) })
    expect(document.activeElement).toBe(unit())
  })
  describe('a medicine and its dose', () => {
    const dose = () => field(/^Dose of medicine 1/)
    const named = async () => {
      await open(true)
      await press(row('Medicines given').button)
      await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
      type(/^Medicine 1/, 'Demo Tablet')
    }
    it('gone to the dose while it saves: the cursor stays there, and what is typed after it is taken', async () => {
      await named()
      const before = dose()
      await slowSave(() => { dose().focus() })
      expect(dose()).toBe(before)
      expect(document.activeElement).toBe(dose())
      type(/^Dose of medicine 1/, '500 mg')
      await save()
      expect(api.saveOutreachScreening.mock.calls.at(-1)![2].medicinesGiven).toEqual([{ name: 'Demo Tablet', dose: '500 mg' }])
    })
    it.each([['saved', undefined], ['refused', REFUSED]])('a dose typed while it saves (%s): asked for again, and "Next person" stays', async (_what, answer) => {
      await named()
      await slowSave(() => { dose().focus(); fireEvent.keyDown(dose(), { key: '5' }) }, saveButton, answer)
      expect(dose().getAttribute('aria-invalid')).toBe('true')
      expect(region().textContent).toContain(TYPE_AGAIN)
    })
    it('the same with "Save and next person": the page stays', async () => {
      await named()
      await slowSave(() => { dose().focus(); fireEvent.keyDown(dose(), { key: '5' }) }, nextButton)
      expect(go).not.toHaveBeenCalled()
      expect(region().textContent).toContain(TYPE_AGAIN)
    })
  })
  it('only a tester’s name typed, no result: why nothing of it was saved doesn’t take the cursor from a box gone to meanwhile', async () => {
    await open(true)
    type(/^Tested by/, 'Musa', SENSITIVE)
    await slowSave(() => { weight().focus() })
    expect(region(SENSITIVE).textContent).toContain('Choose at least one result')
    expect(document.activeElement).toBe(weight())
  })
  it('a reading replaced by someone else’s ordinary one: its warning beside Save goes', async () => {
    await open(true)
    await slowSave(() => {})
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      .mockImplementationOnce(async (_facility: string, caseId: string, input: Record<string, unknown>) => ({ screening: { ...input, caseId, version: 3,
        recordedAt: '2026-12-29T09:40:00.000Z', recordedByMembershipId: 'membership-demo-2', updatedAt: '2026-12-29T09:40:00.000Z' } }))
    const sent = api.saveOutreachScreening.mock.calls[0]![2]
    api.outreachScreening.mockResolvedValue({ screening: { ...sent, bpSystolic: 128, bpDiastolic: 82, caseId: 'case-1', version: 2,
      recordedAt: '2026-12-29T09:40:00.000Z', recordedByMembershipId: 'membership-demo-2', updatedAt: '2026-12-29T09:40:00.000Z' }, offers: { fields: [], sensitiveTests: ['hiv', 'hbsag', 'genotype'] } })
    await save()
    expect(field(/top number/).value).toBe('128')
    expect(holdText()).toBe('')
  })
  describe('the page goes while a save is on its way', () => {
    const ended = new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' })
    /** `Save`, and the page gone before `answer`. */
    async function goneBefore(answer: () => Promise<unknown>, before = () => {}) {
      let come = () => {}
      api.saveOutreachScreening.mockImplementationOnce(async () => { await new Promise<void>(done => { come = done }); return answer() })
      await save()
      before()
      cleanup()
      await act(async () => { come(); await new Promise(done => { setTimeout(done, 200) }) })
    }
    const keptChecks = async () => (await (await import('../../../../ehr-blue/departments/outreach/offlineQueue')).outreachChecksStore()).list()
    const keptResults = async () => (await (await (await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')).outreachSensitiveStore()).list()).length

    it('half a reading beside finished ones: it comes back once the rest was sent', async () => {
      await open(true)
      type(/top number/, '150'); type(/^Pulse/, '80')
      await goneBefore(async () => { throw ended })
      const { outreachChecksStore } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
      const [entry] = await (await outreachChecksStore()).list()
      expect(entry?.input).toMatchObject({ pulseBpm: 80, bpSystolic: null })
      // Sent by the phone before they are opened again.
      await (await outreachChecksStore()).change(() => ({ remove: [entry!.entryId], result: undefined }))
      api.outreachScreening.mockResolvedValue({ screening: { ...entry!.input, caseId: 'case-1', version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' }, offers: { fields: [], sensitiveTests: ['hiv'] } })
      await open(true)
      expect([field(/top number/).value, field(/^Pulse/).value]).toEqual(['150', '80'])
    })
    it('kept for this page only: what was typed stays in the tab for a reload', async () => {
      setOutreachChecksStore({ ...memoryChecksStore(), durable: false })
      await open(true)
      type(/^Pulse/, '80')
      await goneBefore(async () => { throw ended })
      setOutreachChecksStore({ ...memoryChecksStore(), durable: false })
      await open(true)
      expect(field(/^Pulse/).value).toBe('80')
    })
    it('left by the volunteer, after a sign-in refused once: the results they chose to leave aren’t kept', async () => {
      await open(true)
      api.saveOutreachScreening.mockRejectedValueOnce(ended)
      type(/^Pulse/, '80')
      await save()
      type(/^Pulse/, '88')
      type(`${HIV} result`, 'reactive', SENSITIVE)
      const stored = { pulseBpm: 88, caseId: 'case-1', version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' }
      await goneBefore(async () => ({ screening: stored }))
      expect(await keptResults()).toBe(0)
    })
    it.each([['yes', true, 0], ['no', false, 1]])('"Leave anyway?" answered %s while Save is on its way, and then the sign-in is refused: kept and sent later only if not given up', async (_said, yes, kept) => {
      await open(true)
      type(/^Pulse/, '80')
      type(`${HIV} result`, 'reactive', SENSITIVE)
      await goneBefore(async () => { throw ended }, () => { confirm.mockReturnValue(yes); expect(leaveHealthChecks()).toBe(yes) })
      expect([(await keptChecks()).length, await keptResults()]).toEqual([kept, kept])
    })
    it('left anyway once, then another person’s save meets the end of the sign-in: theirs is kept', async () => {
      await open()
      type(/^Pulse/, '80')
      confirm.mockReturnValue(true)
      expect(leaveHealthChecks()).toBe(true)
      cleanup()
      sessionStorage.clear()
      await open(true)
      type(/^Pulse/, '72')
      type(`${HIV} result`, 'reactive', SENSITIVE)
      await goneBefore(async () => { throw ended })
      expect([(await keptChecks()).map(entry => entry.input.pulseBpm), await keptResults()]).toEqual([[72], 1])
    })
    it('someone else saved first, and the sign-in ends as theirs are read: the result is kept', async () => {
      await open(true)
      type(/^Pulse/, '80')
      type(`${HIV} result`, 'reactive', SENSITIVE)
      let read = () => {}
      api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
      api.outreachScreening.mockImplementationOnce(async () => { await new Promise<void>(done => { read = done }); throw ended })
      await save()
      cleanup()
      await act(async () => { read(); await new Promise(done => { setTimeout(done, 100) }) })
      expect(await keptResults()).toBe(1)
    })
    it('signed out while the phone writes them: this tab keeps nothing of them', async () => {
      const memory = memoryChecksStore()
      const slowly: HealthChecksStore = { ...memory, durable: true, change: async apply => { await new Promise(done => { setTimeout(done, 60) }); return memory.change(apply) } }
      setOutreachChecksStore(slowly)
      await open()
      type(/top number/, '150'); type(/^Pulse/, '80')
      api.saveOutreachScreening.mockRejectedValueOnce(ended)
      aSecondLater()
      await press(saveButton())
      forgetOutreachTab()
      cleanup()
      await act(async () => { await new Promise(done => { setTimeout(done, 150) }) })
      expect(Object.keys(sessionStorage).filter(key => key.includes('health-checks:'))).toEqual([])
    })
    describe('kept for this page only, sent by it, and changed by someone else since', () => {
      const theirs = (values: Record<string, unknown>) => ({ ...Object.fromEntries(['bpSystolic', 'bpDiastolic', 'pulseBpm', 'temperatureC', 'medicinesGiven'].map(key => [key, null])), ...values, caseId: 'case-1', version: 2,
        recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-other', updatedAt: '2026-12-29T09:40:00.000Z' })
      /** Saved with no signal, the page left, the phone sends it, `values` recorded since; opened again. */
      async function sentAndChanged(values: Record<string, unknown>) {
        api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
        await save()
        cleanup()
        const { sendHealthChecksNow } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
        const [entry] = await keptChecks()
        await act(async () => { await sendHealthChecksNow(entry!.entryId) })
        expect(await keptChecks()).toEqual([])
        api.outreachScreening.mockResolvedValue({ screening: theirs(values), offers: { fields: [], sensitiveTests: [] } })
        await open()
      }
      beforeEach(() => { setOutreachChecksStore({ ...memoryChecksStore(), durable: false }) })

      it('theirs is shown, not what was sent; half a reading typed beside it is back, never beside half of theirs', async () => {
        await open()
        type(/top number/, '150'); type(/^Pulse/, '80')
        await sentAndChanged({ pulseBpm: 95, bpSystolic: 130, bpDiastolic: 85 })
        expect([field(/^Pulse/).value, field(/top number/).value, field(/bottom number/).value]).toEqual(['95', '150', ''])
        type(/^Temperature/, '37')
        await save()
        expect(api.saveOutreachScreening.mock.calls.at(-1)?.[2]).toMatchObject({ pulseBpm: 95, bpSystolic: 130, bpDiastolic: 85, temperatureC: 37 })
      })
      it('a dose they corrected is there once', async () => {
        await open()
        await press(row('Medicines given').button)
        await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
        type(/^Medicine 1/, 'Demo Tablet'); type(/^Dose of medicine 1/, '5 mg')
        await sentAndChanged({ medicinesGiven: [{ name: 'Demo Tablet', dose: '10 mg' }] })
        expect([...document.querySelectorAll<HTMLInputElement>('input[id*="-medicine-"]')].map(box => box.value)).toEqual(['Demo Tablet', '10 mg'])
      })
    })
    describe('given up while it was saved', () => {
      const EXISTS = new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' })
      const later = (ms = 150) => act(async () => { await new Promise(done => { setTimeout(done, ms) }) })
      const yes = () => { confirm.mockReturnValue(true); expect(leaveHealthChecks()).toBe(true) }
      const stored = (values: Record<string, unknown>, version = 1) => ({ screening: { ...values, caseId: 'case-1', version, recordedAt: '2026-12-29T09:30:00.000Z',
        recordedByMembershipId: 'membership-demo-2', updatedAt: '2026-12-29T09:30:00.000Z' }, offers: { fields: [], sensitiveTests: ['hiv'] } })
      /** The phone writes slowly: what is done meanwhile comes before it is written. */
      const slowPhone = <S extends { change: (apply: never) => Promise<unknown> }>(memory: S): S => ({ ...memory, durable: true, change: async (apply: never) => { await new Promise(done => { setTimeout(done, 60) }); return memory.change(apply) } })

      it('someone else saved first: theirs stays, before and after it was read', async () => {
        for (const readFirst of [false, true]) {
          api.saveOutreachScreening.mockClear()
          await open()
          type(/^Pulse/, '80')
          let come = () => {}
          const wait = () => new Promise<void>(done => { come = done })
          api.saveOutreachScreening.mockImplementationOnce(async () => { if (!readFirst) await wait(); throw EXISTS })
          if (readFirst) api.outreachScreening.mockImplementationOnce(async () => { await wait(); return stored({ pulseBpm: 110 }) })
          else api.outreachScreening.mockResolvedValueOnce(stored({ pulseBpm: 110 }))
          await save()
          yes()
          cleanup()
          await act(async () => { come() }); await later()
          expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
          sessionStorage.clear()
          forgetLastReadChecks()
        }
      })
      it('saved all the same: opened again, what someone else measured since is shown, not what was typed', async () => {
        await open()
        type(/^Pulse/, '80')
        await goneBefore(async () => stored({ pulseBpm: 80 }), yes)
        forgetLastReadChecks()
        api.outreachScreening.mockResolvedValue(stored({ pulseBpm: 110 }, 2))
        await open()
        expect(field(/^Pulse/).value).toBe('110')
      })
      it('while this phone wrote them: they are taken off again, and what it had before is back', async () => {
        const memory = memoryChecksStore()
        setOutreachChecksStore(slowPhone(memory) as HealthChecksStore)
        await open()
        api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
        type(/^Pulse/, '80')
        await save(); await later()
        type(/^Pulse/, '95')
        aSecondLater()
        await press(saveButton())
        yes()
        cleanup()
        await later(300)
        expect((await memory.list()).map(entry => entry.input.pulseBpm)).toEqual([80])
      })
      it.each([['on its way', false], ['still being written on the phone', true]])('a test result %s is neither kept nor sent after', async (_when, writing) => {
        if (writing) setOutreachSensitiveStore(slowPhone(memorySensitiveStore()) as never)
        await open(true)
        type(`${HIV} result`, 'reactive', SENSITIVE)
        let come = () => {}
        api.saveOutreachSensitiveTests.mockImplementation(async () => { await new Promise<void>(done => { come = done }); throw ended })
        aSecondLater()
        await press(saveButton())
        if (!writing) await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
        yes()
        cleanup()
        await later(200)
        await act(async () => { come() }); await later()
        expect(await keptResults()).toBe(0)
        expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(writing ? 0 : 1)
      })
      it('"Sign out and delete": what the phone kept since the question was asked goes too, and nothing from before it', async () => {
        await open(true)
        api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
        api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
        type(/^Pulse/, '80')
        type(`${HIV} result`, 'reactive', SENSITIVE)
        const before = Date.now()
        await save(); await later()
        expect([(await keptChecks()).length, await keptResults()]).toEqual([1, 1])
        await act(async () => { await giveUpWork(Date.now() + 1000) })
        expect([(await keptChecks()).length, await keptResults()]).toEqual([1, 1])
        await act(async () => { await giveUpWork(before) })
        expect([(await keptChecks()).length, await keptResults()]).toEqual([0, 0])
      })
      it('"Sign out and delete" after two saves: the one before the last isn’t back', async () => {
        await open(true)
        api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
        api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
        api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
        const before = Date.now()
        type(/^Pulse/, '80'); type(`${HIV} result`, 'reactive', SENSITIVE)
        await save(); await later()
        type(/^Pulse/, '84'); type(`${HBSAG} result`, 'reactive', SENSITIVE)
        await save(); await later()
        expect([(await keptChecks())[0]?.input.pulseBpm, (await results()).length]).toEqual([84, 2])
        await act(async () => { await giveUpWork(before) })
        expect([(await keptChecks()).length, await keptResults()]).toEqual([0, 0])
      })

      const results = async () => (await (await (await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')).outreachSensitiveStore()).list()).flatMap(entry => entry.tests.map(({ test, result }) => `${test} ${result}`))
      /** HIV chosen and saved: on its way until what this answers is called. */
      const sending = async (answer: () => unknown = () => { throw NO_SIGNAL }) => {
        type(`${HIV} result`, 'reactive', SENSITIVE)
        let come = () => {}
        api.saveOutreachSensitiveTests.mockImplementationOnce(async () => { await new Promise<void>(done => { come = done }); return answer() })
        aSecondLater()
        await press(saveButton())
        await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
        return async () => { await act(async () => { come() }); await later() }
      }
      it('a test result, and the same person opened again: it is neither shown nor said to be sent, and the one chosen then stays', async () => {
        await open(true)
        const answered = await sending()
        yes()
        cleanup()
        await later()
        expect(await results()).toEqual([])
        await open(true)
        expect(field(`${HIV} result`, SENSITIVE).value).toBe('')
        api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
        type(`${HIV} result`, 'non_reactive', SENSITIVE)
        await save(); await later()
        await answered()
        expect(await results()).toEqual(['hiv non_reactive'])
        expect(region(SENSITIVE).textContent).not.toContain('have been sent')
        expect(foot().textContent).toContain('saved on this phone, to be sent')
      })
      it('a test result someone else recorded otherwise first: theirs stays, before and after it is read', async () => {
        for (const readFirst of [false, true]) {
          api.saveOutreachSensitiveTests.mockClear()
          await open(true)
          const theirs = { sensitiveTests: { caseId: 'case-1', version: 1, tests: [{ test: 'hiv', result: 'non_reactive', version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-2', updatedAt: '2026-12-29T09:30:00.000Z' }] },
            offers: { sensitiveTests: ['hiv', 'hbsag', 'genotype'] } }
          let read = () => {}
          api.outreachSensitiveTests.mockImplementationOnce(async () => { if (readFirst) await new Promise<void>(done => { read = done }); return theirs })
          const answered = await sending(() => { throw new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' }) })
          if (readFirst) await answered()
          yes()
          cleanup()
          if (readFirst) { await act(async () => { read() }); await later() } else await answered()
          expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
          expect(await results()).toEqual([])
        }
      })
      it('a test result this phone had one of already, from another tab: the newest typed stays', async () => {
        await open(true)
        const { changeSensitive, outreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
        await changeSensitive(await outreachSensitiveStore(), { accountId: 'staff-demo-1', facilityId: GROUP_ID, target: { caseId: 'case-1' }, tests: [{ test: 'hiv', result: 'non_reactive' } as never], base: null, baseVersion: null })
        api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null, offers: { sensitiveTests: ['hiv', 'hbsag', 'genotype'] } })
        const answered = await sending()
        yes()
        cleanup()
        await answered()
        expect(await results()).toEqual(['hiv reactive'])
      })
      it('"Sign out and delete": a result another tab saved for the same test since stays, as it was said to be kept', async () => {
        await open(true)
        api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
        type(`${HIV} result`, 'reactive', SENSITIVE)
        const before = Date.now()
        await save(); await later()
        const { changeSensitive, outreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
        await changeSensitive(await outreachSensitiveStore(), { accountId: 'staff-demo-1', facilityId: GROUP_ID, target: { caseId: 'case-1' }, tests: [{ test: 'hiv', result: 'non_reactive' } as never], base: null, baseVersion: null })
        await act(async () => { await giveUpWork(before) })
        expect(await results()).toEqual(['hiv non_reactive'])
      })
      it('saved all the same, answered late: checks kept on this phone since stay there, to be sent', async () => {
        await open()
        api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
        type(/^Pulse/, '80')
        await save(); await later()
        expect((await keptChecks()).map(entry => entry.input.pulseBpm)).toEqual([80])
        type(/^Pulse/, '84')
        let come = () => {}
        api.saveOutreachScreening.mockImplementationOnce(async () => { await new Promise<void>(done => { come = done }); return stored({ pulseBpm: 84 }) })
        aSecondLater()
        await press(saveButton())
        await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
        yes()
        cleanup()
        api.outreachScreening.mockRejectedValue(NO_SIGNAL)
        api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
        await open(); await later()
        type(/^Pulse/, '90')
        await save(); await later()
        expect((await keptChecks()).map(entry => entry.input.pulseBpm)).toEqual([90])
        await act(async () => { come() }); await later()
        expect((await keptChecks()).map(entry => entry.input.pulseBpm)).toEqual([90])
      })
      it('kept while the device’s clock was ahead, then saved once it was put right: they go from the phone, and aren’t sent over what was saved', async () => {
        const memory = memoryChecksStore()
        setOutreachChecksStore({ ...memory, durable: true })
        await open()
        api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
        type(/^Pulse/, '80')
        await save(); await later()
        const ahead = new Date(Date.now() + 180_000).toISOString()
        await memory.change(all => ({ put: all.map(entry => ({ ...entry, savedAt: ahead, keptAt: ahead })), result: undefined }))
        type(/^Pulse/, ''); type(/^Temperature/, '37')
        api.saveOutreachScreening.mockResolvedValueOnce(stored({ temperatureC: 37 }))
        await save(); await later()
        expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2)
        expect(await memory.list()).toEqual([])
      })
      it('still being written as the person is opened again: what was typed is back as not saved, never said to be on this phone', async () => {
        const memory = memoryChecksStore()
        let turn: Promise<unknown> = Promise.resolve()
        // One after the other, as the browser's storage takes them.
        const inTurn = <T,>(work: () => Promise<T>): Promise<T> => { const mine = turn.then(async () => { await new Promise(done => { setTimeout(done, 40) }); return work() }); turn = mine.catch(() => undefined); return mine }
        setOutreachChecksStore({ durable: true, list: () => inTurn(() => memory.list()), change: apply => inTurn(() => memory.change(apply)) } as HealthChecksStore)
        await open()
        api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
        type(/^Pulse/, '80')
        aSecondLater()
        await press(saveButton())
        yes()
        cleanup()
        api.outreachScreening.mockRejectedValue(NO_SIGNAL)
        await open(); await later(300)
        expect(await memory.list()).toEqual([])
        expect(field(/^Pulse/).value).toBe('80')
        expect(region().textContent).not.toContain('These health checks are saved on this device')
        expect(Object.keys(sessionStorage).filter(key => key.includes('health-checks:'))).toHaveLength(1)
      })
      it('"Sign out and delete", and the sign-out failed: the section says why the result still isn’t saved', async () => {
        await open(true)
        const answered = await sending()
        await act(async () => { await giveUpWork(Date.now()) })
        await answered()
        expect(region(SENSITIVE).textContent).toContain(SENSITIVE_FAILED)
        expect(field(`${HIV} result`, SENSITIVE).value).toBe('reactive')
        expect(await results()).toEqual([])
      })
    })
    it('signed out on purpose, the page still there: no result is kept', async () => {
      await open(true)
      type(/^Pulse/, '80')
      type(`${HIV} result`, 'reactive', SENSITIVE)
      let come = () => {}
      api.saveOutreachScreening.mockImplementationOnce(async () => { await new Promise<void>(done => { come = done }); throw new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }) })
      api.saveOutreachSensitiveTests.mockRejectedValue(ended)
      await save()
      act(() => { forgetOutreachTab() })
      await act(async () => { come(); await new Promise(done => { setTimeout(done, 100) }) })
      expect(await keptResults()).toBe(0)
      expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    })
  })
  it('a result that can’t be sent as it is: still said beside Save after another plain Save', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
    type(/^Pulse/, '80')
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await save()
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    const { sendSensitiveNow } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
    const { outreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
    const [entry] = await (await outreachSensitiveStore()).list()
    await act(async () => { await sendSensitiveNow(entry!.entryId) }); await settle()
    await tap()
    expect(holdText()).toContain(NOT_ALL_SENT)
    await save()
    expect(holdText()).toContain(NOT_ALL_SENT)
    expect(go).not.toHaveBeenCalled()
  })
  it('something in red about their Health ID, out of sight: said once before going on', async () => {
    await open(false, HEALTH_ID_TO_CHECK)
    type(/^Pulse/, '80')
    await tap()
    expect(holdText()).toContain(HEALTH_ID_TO_CHECK.title)
    expect(go).not.toHaveBeenCalled()
    await tap()
    expect(go).toHaveBeenCalled()
  })
  it('that put right since: its words go from beside Save, and a warning for today stays', async () => {
    let putRight = () => {}
    function Page() {
      const [first, setFirst] = useState<NextPerson['first']>(HEALTH_ID_TO_CHECK)
      putRight = () => { setFirst(undefined) }
      return <HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={40} sex="female" next={{ ...next, first }} keepOffline keepSensitive accountId="staff-demo-1" />
    }
    renderDept(<Page />)
    await within(await screen.findByRole('region', { name: 'Health checks' })).findByRole('button', { name: 'Save health checks' })
    type(/top number/, '200'); type(/bottom number/, '125')
    await tap()
    expect(holdText()).toContain(HEALTH_ID_TO_CHECK.title)
    act(() => { putRight() })
    await settle()
    expect(holdText()).not.toContain(HEALTH_ID_TO_CHECK.title)
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    await tap()
    expect(go).toHaveBeenCalledTimes(1)
  })
  it('the test results still being saved: "Unsaved changes" isn’t said beside "Saving…"', async () => {
    await open(true)
    type(/^Pulse/, '80')
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    expect(region().textContent).toContain('Unsaved changes')
    let come = () => {}
    api.saveOutreachSensitiveTests.mockImplementationOnce(async () => { await new Promise<void>(done => { come = done }); throw NO_SIGNAL })
    await save()
    expect(within(region()).getByRole('button', { name: 'Saving…' })).toBeTruthy()
    expect(region().textContent).not.toContain('Unsaved changes')
    await act(async () => { come() }); await settle()
  })
  describe('medicines typed in while it saves', () => {
    const add = async () => {
      if (row('Medicines given').button.getAttribute('aria-expanded') !== 'true') await press(row('Medicines given').button)
      await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    }
    it('two doses: typing one again leaves the other asked for', async () => {
      await open(true)
      await add(); type(/^Medicine 1/, 'Demo Tablet')
      await add(); type(/^Medicine 2/, 'Demo Syrup')
      await slowSave(() => { for (const at of [1, 2]) { const box = field(new RegExp(`^Dose of medicine ${at}`)); box.focus(); fireEvent.keyDown(box, { key: '5' }) } })
      type(/^Dose of medicine 2/, '5 ml')
      expect([1, 2].map(at => field(new RegExp(`^Dose of medicine ${at}`)).getAttribute('aria-invalid'))).toEqual(['true', null])
    })
    it('a name in a row still empty: the row stays, and asks for it again', async () => {
      await open(true)
      await add()
      await slowSave(() => { field(/^Medicine 1/).focus(); fireEvent.keyDown(field(/^Medicine 1/), { key: 'P' }) }, nextButton)
      expect(field(/^Medicine 1/).getAttribute('aria-invalid')).toBe('true')
      expect(region().textContent).toContain(TYPE_AGAIN)
      expect(go).not.toHaveBeenCalled()
    })
    it('someone else saved first: the dose is asked for again, in the same row', async () => {
      await open(true)
      await add(); type(/^Medicine 1/, 'Demo Tablet')
      await save()
      api.outreachScreening.mockResolvedValue({ screening: { medicinesGiven: [{ name: 'Demo Tablet', dose: '' }, { name: 'Demo Capsule', dose: '1' }], caseId: 'case-1', version: 2, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-2', updatedAt: '2026-12-29T09:30:00.000Z' }, offers: { fields: [], sensitiveTests: ['hiv'] } })
      await slowSave(() => { const box = field(/^Dose of medicine 1/); box.focus(); fireEvent.keyDown(box, { key: '5' }) }, saveButton, new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      expect([1, 2].map(at => field(new RegExp(`^Medicine ${at}`)).value)).toEqual(['Demo Tablet', 'Demo Capsule'])
      expect(field(/^Dose of medicine 1/).getAttribute('aria-invalid')).toBe('true')
    })
  })
  it('a list in red in another form on the page never takes the cursor', async () => {
    await open(true)
    const other = document.createElement('select')
    other.setAttribute('aria-invalid', 'true')
    document.body.prepend(other)
    try {
      sugar('25')
      await slowSave(() => {})
      expect(document.activeElement).toBe(unit())
    } finally { other.remove() }
  })
})

/** What the phone keeps for them. */
const onPhone = async () => ({ checks: await (await outreachChecksStore()).list(), results: await (await outreachSensitiveStore()).list() })
const MEMBERSHIP_ENDED = new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' })
const SESSION_ENDED = new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' })

describe('health checks and a result saved together, as the answer closes the page', () => {
  /** Both typed and saved; `meanwhile` is what happens on the phone before the health checks are answered `caught`. */
  const saveBoth = async (button: () => HTMLElement, caught: unknown, meanwhile: () => void) => {
    await open(true)
    let answer: (caught: unknown) => void = () => {}
    api.saveOutreachScreening.mockImplementation(() => new Promise((_done, reject) => { answer = reject }))
    api.saveOutreachSensitiveTests.mockRejectedValue(caught)
    type(/^Pulse/, '72'); type(`${HIV} result`, 'reactive', SENSITIVE)
    await press(button())
    meanwhile()
    await act(async () => { answer(caught) }); await settle()
    return onPhone()
  }
  const BUTTONS = [['Save', saveButton], ['Save and next person', nextButton]] as const
  it.each([['their access to the group ended', MEMBERSHIP_ENDED], ['the session ran out', SESSION_ENDED]].flatMap(([why, caught]) => BUTTONS.map(([name, button]) => [name, why, button, caught] as const)))('"%s", %s: both are kept on the phone', async (_name, _why, button, caught) => {
    const { checks, results } = await saveBoth(button, caught, cleanup)
    expect(checks).toMatchObject([{ state: 'waiting', accountId: 'staff-demo-1', input: { pulseBpm: 72 } }])
    expect(results).toMatchObject([{ state: 'waiting', accountId: 'staff-demo-1', tests: [{ test: 'hiv', result: 'reactive' }] }])
    expect(go).not.toHaveBeenCalled()
  })
  it.each([['signed out meanwhile', MEMBERSHIP_ENDED, () => { cleanup(); forgetOutreachTab() }], ['left by the volunteer, and no answer came', NO_SIGNAL, cleanup]] as const)('%s: nothing is kept', async (_what, caught, meanwhile) => {
    expect(await saveBoth(saveButton, caught, meanwhile)).toEqual({ checks: [], results: [] })
  })
  it('their access to the group ended while the sign-out question was open: "Sign out and delete" takes both off the phone', async () => {
    let asked = 0
    const { checks, results } = await saveBoth(saveButton, MEMBERSHIP_ENDED, () => { asked = Date.now(); cleanup() })
    expect([checks.length, results.length]).toEqual([1, 1])
    await act(async () => { await giveUpWork(asked) })
    expect(await onPhone()).toEqual({ checks: [], results: [] })
  })
  it('the session ran out and the page is still open: said, and both are kept', async () => {
    const { checks, results } = await saveBoth(saveButton, SESSION_ENDED, () => {})
    expect(foot().textContent).toContain(SCREENING_QUEUED_SESSION)
    expect(region(SENSITIVE).textContent).toContain(SENSITIVE_KEPT_SESSION)
    expect([checks.length, results.length]).toEqual([1, 1])
  })
  it.each(BUTTONS)('"%s", their access to the group ended and the page is still open: both are kept, and it says so once, never to sign in again', async (_name, button) => {
    const { checks, results } = await saveBoth(button, MEMBERSHIP_ENDED, () => {})
    expect(checks).toMatchObject([{ state: 'waiting', attempted: false, input: { pulseBpm: 72 } }])
    expect(results).toMatchObject([{ state: 'waiting', tests: [{ test: 'hiv', result: 'reactive' }] }])
    expect(foot().textContent!.split(OUTREACH_ACCESS_ENDED)).toHaveLength(2)
    expect(region(SENSITIVE).textContent).toContain(OUTREACH_ACCESS_ENDED)
    expect(document.body.textContent).not.toMatch(/sign in again/i)
    expect([field(/^Pulse/).value, field(`${HIV} result`, SENSITIVE).value]).toEqual(['72', 'reactive'])
    expect(go).not.toHaveBeenCalled()
  })
  it('their access to the group ended, and this browser can’t keep the health checks: it never says that they wait for signal', async () => {
    setOutreachChecksStore({ ...memoryChecksStore(), durable: false })
    await open()
    api.saveOutreachScreening.mockRejectedValue(MEMBERSHIP_ENDED)
    type(/^Pulse/, '130'); await save()
    expect(SCREENING_QUEUED_MEMBERSHIP_PAGE).toMatch(/Write them on paper now and give the paper to your organiser\.$/)
    expect(foot().textContent).toContain(SCREENING_QUEUED_MEMBERSHIP_PAGE)
    // What has to be done for them today stays on the page beside it.
    expect(document.body.textContent).toContain(FINDING_TEXT.pulse)
    expect(foot().textContent).not.toContain('No signal')
  })
  it.each([['their access to the group ended', MEMBERSHIP_ENDED], ['the session ran out', SESSION_ENDED]])('%s as someone else’s save is read, the page gone: both are kept, but not once given up', async (_why, caught) => {
    for (const givenUp of [false, true]) {
      await open(true)
      let read = () => {}
      api.saveOutreachScreening.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
      api.outreachScreening.mockImplementationOnce(async () => { await new Promise<void>(done => { read = done }); throw caught })
      type(/^Pulse/, '72'); type(`${HIV} result`, 'reactive', SENSITIVE); await save()
      if (givenUp) { confirm.mockReturnValue(true); expect(leaveHealthChecks()).toBe(true) }
      cleanup()
      await act(async () => { read() }); await settle()
      const { checks, results } = await onPhone()
      expect([checks.map(({ input }) => input.pulseBpm), results.length]).toEqual(givenUp ? [[], 0] : [[72], 1])
      setOutreachChecksStore({ ...memoryChecksStore(), durable: true }); setOutreachSensitiveStore({ ...memorySensitiveStore(), durable: true })
      sessionStorage.clear()
    }
  })
  it('the session ran out as a lost answer is looked for: the health checks are kept', async () => {
    await open()
    api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
    type(/^Pulse/, '72'); await save()
    api.outreachScreening.mockRejectedValue(SESSION_ENDED)
    type(/^Pulse/, '80'); await save()
    expect((await onPhone()).checks).toMatchObject([{ state: 'waiting', input: { pulseBpm: 80 }, previous: { input: { pulseBpm: 72 } } }])
  })
  it('the session ran out as someone else’s save is read: the health checks are kept', async () => {
    await open()
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
    api.outreachScreening.mockRejectedValue(SESSION_ENDED)
    type(/^Pulse/, '72'); await save()
    expect((await onPhone()).checks).toMatchObject([{ state: 'waiting', baseVersion: null, input: { pulseBpm: 72 } }])
  })
  describe.each([['the session ran out', SESSION_ENDED], ['their access to the group ended', MEMBERSHIP_ENDED]])('%s as someone else’s save is read, with half a blood pressure', (_why, caught) => {
    /** Pulse 72 and the top number alone; `meanwhile` is what happens on the phone before the read of theirs is answered. */
    const saveHalf = async (button: () => HTMLElement, meanwhile = () => {}) => {
      await open()
      let read = () => {}
      api.saveOutreachScreening.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
      api.outreachScreening.mockImplementationOnce(async () => { await new Promise<void>(done => { read = done }); throw caught })
      type(/^Pulse/, '72'); type(/top number/, '120'); await press(button()); await settle()
      meanwhile()
      await act(async () => { read() }); await settle()
      const [entry] = (await onPhone()).checks
      expect(entry).toMatchObject({ state: 'waiting', input: { pulseBpm: 72, bpSystolic: null } })
      return entry!
    }
    it.each(BUTTONS)('"%s", the page still open: it stays, and names the part left out', async (_name, button) => {
      await saveHalf(button)
      expect(foot().textContent).toContain(keptExceptText(['blood pressure']))
      expect([field(/top number/).value, field(/bottom number/).getAttribute('aria-invalid')]).toEqual(['120', 'true'])
      expect(go).not.toHaveBeenCalled()
    })
    it.each(BUTTONS)('"%s", the page gone: the half reading is back once the rest was sent', async (_name, button) => {
      const entry = await saveHalf(button, cleanup)
      // Sent by the phone before they are opened again.
      await (await outreachChecksStore()).change(() => ({ remove: [entry.entryId], result: undefined }))
      api.outreachScreening.mockResolvedValue({ screening: { ...entry.input, caseId: 'case-1', version: 2, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' }, offers: { fields: [] } })
      await open()
      expect([field(/^Pulse/).value, field(/top number/).value]).toEqual(['72', '120'])
    })
  })
})

describe('A field to put right, once it is', () => {
  it.each([
    ['only half a pressure was left out', () => { type(/top number/, '150'); type(/^Pulse/, '72') }, () => type(/top number/, '')],
    ['a pulse was refused', () => type(/^Pulse/, '9999'), () => type(/^Pulse/, '')],
  ])('%s, then taken off: a reactive result saved with Save is said beside it', async (_what, wrong, right) => {
    await open(true)
    wrong(); await save()
    expect(holdText()).toBe('')
    right()
    type(`${HIV} result`, 'reactive', SENSITIVE); await save()
    expect(holdText()).toContain('HIV')
  })
})

it('saved on top of someone else’s with Save: their warning is said beside it at once', async () => {
  await open()
  const theirs = Object.fromEntries(['pulseBpm', 'temperatureC', 'weightKg', 'heightCm', 'glucoseValue', 'malariaRdt', 'mainComplaint', 'outcome', 'medicinesGiven', 'referred'].map(key => [key, null]))
  api.outreachScreening.mockResolvedValue({ screening: { ...theirs, bpSystolic: 200, bpDiastolic: 125, caseId: 'case-1', version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-2', updatedAt: '2026-12-29T09:30:00.000Z' }, offers: { fields: [] } })
  api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
  type(/^Weight/, '64'); await save()
  expect(field(/top number/).value).toBe('200')
  expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
})
