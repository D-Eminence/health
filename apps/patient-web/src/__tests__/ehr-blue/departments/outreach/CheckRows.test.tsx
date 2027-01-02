import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, firstSecondOver, renderDept } from '../harness'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { ALSO_SAVED, CARRIED_LEFT_OUT, forgetLastReadChecks, HealthChecks, leaveHealthChecks, NEXT_TAP_AFTER_MS, NOT_ALL_SENT, REFER_TODAY, SCREENING_KEPT, SEE_CLINICIAN, UNSAVED_CHANGES } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { checksSaved, personRegistered, takeCarriedChecks } from '../../../../ehr-blue/departments/outreach/nextPerson'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { groupOfField, groupSummary, medicineRow, screeningForm } from '../../../../ehr-blue/departments/outreach/screening'
import { memorySensitiveStore, setOutreachSensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { SENSITIVE_HINTS, SENSITIVE_SAVED } from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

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
  await firstSecondOver()
}
const SENSITIVE = 'Sensitive tests'
const HIV = 'HIV rapid test'

describe('the rows of the health checks', () => {
  it('are all closed at first, each saying “Not done”, and open one at a time by their button', async () => {
    await open()
    const rows = within(region()).getAllByRole('group').map(group => within(group).queryAllByRole('button').find(button => button.hasAttribute('aria-expanded'))).filter(Boolean) as HTMLElement[]
    expect(rows.length).toBeGreaterThanOrEqual(7)
    for (const button of rows) {
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(button.textContent).toContain('Not done')
      expect(document.getElementById(button.getAttribute('aria-controls')!)?.hidden).toBe(true)
    }
    await press(row('Vital signs').button)
    expect(row('Vital signs').button.getAttribute('aria-expanded')).toBe('true')
    expect(within(row('Vital signs').group).getByRole('textbox', { name: /^Pulse/ })).toBeTruthy()
    await press(row('Hearing').button)
    expect(row('Hearing').button.getAttribute('aria-expanded')).toBe('true')
    expect(row('Vital signs').button.getAttribute('aria-expanded')).toBe('false')
    await press(row('Hearing').button)
    expect(row('Hearing').button.getAttribute('aria-expanded')).toBe('false')
  })

  it('closing one never loses what is typed: the row says it, and it is there when opened again', async () => {
    await open()
    await press(row('Vital signs').button)
    type(/top number/, '124')
    type(/bottom number/, '78')
    type(/^Pulse/, '72')
    await press(row('Vital signs').button)
    expect(row('Vital signs').button.textContent).toContain('BP 124/78 mmHg · Pulse 72 a minute')
    await press(row('Vital signs').button)
    expect(field(/^Pulse/).value).toBe('72')
  })

  it('every warning stays in sight with its own words while its row is closed, flag and refer today alike', async () => {
    await open()
    await press(row('Vital signs').button)
    type(/top number/, '192')
    type(/bottom number/, '124')
    await press(row('Blood sugar').button)
    type(/^Unit/, 'mmol/L')
    type(/^Reading/, '21')
    await press(row('Hearing').button)
    for (const [name, title, text] of [['Vital signs', SEE_CLINICIAN, FINDING_TEXT.bloodPressure], ['Blood sugar', REFER_TODAY, FINDING_TEXT.glucoseHigh]] as const) {
      const { group, button } = row(name)
      expect(button.getAttribute('aria-expanded')).toBe('false')
      for (const words of [title, text]) {
        const shown = within(group).getByText(words)
        // Shown, and not part of the button, which keeps its own short name.
        expect(shown.closest('[hidden]')).toBeNull()
        expect(shown.closest('button')).toBeNull()
      }
    }
  })

  it('Save on a field refused in a closed row opens it and takes focus there', async () => {
    await open()
    await press(row('Vital signs').button)
    type(/^Pulse/, '7200')
    await press(row('Vital signs').button)
    await press(within(region()).getByRole('button', { name: 'Save health checks' }))
    expect(row('Vital signs').button.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(field(/^Pulse/)))
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it('a medicine added is the first box of the open row, up to ten with name and dose', async () => {
    await open()
    await press(row('Medicines given').button)
    const add = () => within(region()).queryByRole('button', { name: 'Add a medicine' })
    for (let index = 0; index < 10; index += 1) await press(add()!)
    expect(within(region()).getAllByRole('textbox', { name: /^Dose of medicine/ })).toHaveLength(10)
    expect(add()).toBeNull()
  })
})

describe('what a closed row says', () => {
  it('is the values in a few words, or nothing', () => {
    const form = { ...screeningForm(null), bpSystolic: '124', temperatureC: '36.8', glucoseValue: '5.6', glucoseUnit: 'mmol/L' as const, haemoglobinMeterLimit: 'below' as const,
      referred: 'yes' as const, referredTo: 'General Hospital', medicines: [medicineRow('Paracetamol', '500 mg'), medicineRow('Vitamin C', '')] }
    expect(groupSummary('vitals', form)).toBe('BP 124/? mmHg · 36.8 °C')
    expect(groupSummary('glucose', form)).toBe('5.6 mmol/L')
    expect(groupSummary('blood-count', form)).toBe('Haemoglobin LO on the meter')
    expect(groupSummary('medicines', form)).toBe('Paracetamol, 500 mg · Vitamin C')
    expect(groupSummary('referral', form)).toBe('Referred to General Hospital')
    expect(groupSummary('malaria', form)).toBe('')
    // A reading is never without its unit; whether it was before or after food is no reading.
    expect(groupSummary('vitals', { ...screeningForm(null), pulseBpm: '72', respiratoryRate: '16', spo2Percent: '98', weightKg: '64' }))
      .toBe('Pulse 72 a minute · Breathing 16 a minute · Oxygen 98 % · 64 kg')
    expect(groupSummary('glucose', { ...screeningForm(null), glucoseValue: '5.6' })).toBe('5.6 (no unit chosen)')
    expect(groupSummary('glucose', { ...screeningForm(null), glucoseTiming: 'fasting' })).toBe('')
  })
  it('every field of the form is in a group', () => {
    for (const key of Object.keys(screeningForm(null)).filter(name => !name.startsWith('bp'))) {
      if (['pulseBpm', 'respiratoryRate', 'spo2Percent', 'temperatureC', 'weightKg', 'heightCm'].includes(key)) continue
      expect([key, groupOfField(key)]).not.toEqual([key, 'vitals'])
    }
    expect(groupOfField('medicine-1-dose')).toBe('medicines')
  })
})

describe('a row opens by itself', () => {
  const expanded = (name: string) => row(name).button.getAttribute('aria-expanded')

  it('stays open while a value in it is half there or can’t be right, whichever row is opened next', async () => {
    await open()
    await press(row('Vital signs').button)
    type(/top number/, '124')
    await press(row('Hearing').button)
    expect(expanded('Vital signs')).toBe('true')
    expect(expanded('Hearing')).toBe('true')
    // Closed by its own button, it says so.
    await press(row('Vital signs').button)
    expect(row('Vital signs').button.textContent).toContain('Check this')
    await press(row('Vital signs').button)
    type(/bottom number/, '78')
    await press(row('Consultation').button)
    expect(expanded('Vital signs')).toBe('false')
    expect(row('Vital signs').button.textContent).not.toContain('Check this')
  })

  it('every row with a refused value opens on Save, not the first alone', async () => {
    await open()
    type(/^Pulse/, '7200')
    type(/^Reading/, '5.6')
    expect([expanded('Vital signs'), expanded('Blood sugar')]).toEqual(['false', 'false'])
    await press(within(region()).getByRole('button', { name: 'Save health checks' }))
    expect([expanded('Vital signs'), expanded('Blood sugar'), expanded('Hearing')]).toEqual(['true', 'true', 'false'])
  })

  it('opens where someone else changed it meanwhile, with what they saved', async () => {
    await open()
    await press(row('Hearing').button)
    type(/Left ear/, 'pass')
    const theirs = { caseId: 'case-1', version: 1, pulseBpm: 80, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-other', updatedAt: '2026-12-29T09:30:00.000Z' }
    api.outreachScreening.mockResolvedValue({ screening: theirs, offers: { fields: [], sensitiveTests: [] } })
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
    await press(within(region()).getByRole('button', { name: 'Save health checks' }))
    await waitFor(() => expect(expanded('Vital signs')).toBe('true'))
    expect(field(/^Pulse/).value).toBe('80')
    expect(expanded('Blood sugar')).toBe('false')
  })
})

describe('warnings of a closed row', () => {
  it('“Refer today” comes before “a clinician should see”', async () => {
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: ['respiratoryRate'], sensitiveTests: [] } })
    await open()
    // Breathing that needs care today, typed after a blood pressure a clinician should see.
    type(/top number/, '192')
    type(/bottom number/, '124')
    type(/^Breathing/, '40')
    const said = within(row('Vital signs').group).getAllByText(new RegExp(`^(${REFER_TODAY}|${SEE_CLINICIAN})$`)).map(words => words.textContent)
    expect(said).toContain(SEE_CLINICIAN)
    expect(said[0]).toBe(REFER_TODAY)
    expect(row('Vital signs').button.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('“Save and next person” with something to do for this person today', () => {
  const held = () => document.querySelector('[data-before-next]') as HTMLElement | null
  const primary = () => document.querySelector('[data-next-person]') as HTMLElement
  const high = () => { type(/^Unit/, 'mmol/L'); type(/^Reading/, '21') }
  const later = () => new Promise(done => { setTimeout(done, NEXT_TAP_AFTER_MS + 50) })

  it('saves at once, stays with “Refer today” in full, and goes on the next tap', async () => {
    await open()
    high()
    await press(primary())
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    expect(go).not.toHaveBeenCalled()
    expect(held()!.textContent).toContain(REFER_TODAY)
    expect(held()!.textContent).toContain(FINDING_TEXT.glucoseHigh)
    expect(primary().textContent).toBe('Next person')
    await waitFor(() => expect(document.activeElement).toBe(held()))
    // The second of two quick taps is not the volunteer's answer to it.
    await press(primary())
    expect(go).not.toHaveBeenCalled()
    await later()
    await press(primary())
    expect(go).toHaveBeenCalledTimes(1)
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Save and next person', async () => { await press(primary()) }],
    ['Next person', async () => { await act(async () => { next.ref.current!() }) }],
  ])('blood pressure 200/125, which a clinician has to see, keeps “%s” on the person too', async (_name, tap) => {
    await open()
    type(/^Blood pressure, top/, '200')
    type(/^Blood pressure, bottom/, '125')
    await tap()
    await waitFor(() => expect(held()).not.toBeNull())
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ bpSystolic: 200, bpDiastolic: 125 })
    expect(go).not.toHaveBeenCalled()
    expect(held()!.textContent).toContain(SEE_CLINICIAN)
    expect(held()!.textContent).toContain(FINDING_TEXT.bloodPressure)
    expect(held()!.textContent).not.toContain(REFER_TODAY)
    expect(primary().textContent).toBe('Next person')
    await later()
    await tap()
    expect(go).toHaveBeenCalledTimes(1)
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
  })

  it('says every warning of both levels, “Refer today” first', async () => {
    await open()
    type(/^Blood pressure, top/, '200')
    type(/^Blood pressure, bottom/, '125')
    high()
    await press(primary())
    const words = held()!.textContent!
    for (const text of [REFER_TODAY, FINDING_TEXT.glucoseHigh, SEE_CLINICIAN, FINDING_TEXT.bloodPressure]) expect(words).toContain(text)
    expect(words.indexOf(REFER_TODAY)).toBeLessThan(words.indexOf(SEE_CLINICIAN))
    expect(go).not.toHaveBeenCalled()
  })

  it('without a warning it moves on by itself', async () => {
    await open()
    type(/^Blood pressure, top/, '120')
    type(/^Blood pressure, bottom/, '80')
    await press(primary())
    expect(go).toHaveBeenCalledTimes(1)
    expect(held()).toBeNull()
  })

  describe('by the result of a sensitive test', () => {
    const PREGNANCY = 'Urine pregnancy test'
    const GENOTYPE = 'Genotype'
    beforeEach(() => {
      const offers = { sensitiveTests: ['hiv', 'pregnancy', 'genotype'] }
      api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [], ...offers } })
      api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null, offers })
    })
    const box = (test: string) => within(region(SENSITIVE)).getByRole('combobox', { name: new RegExp(`^${test}.* result$`), hidden: true })
    it.each([
      [HIV, 'reactive', SENSITIVE_HINTS.hivReactive], [PREGNANCY, 'positive', SENSITIVE_HINTS.pregnancyPositive], [HIV, 'invalid', SENSITIVE_HINTS.invalid],
      [GENOTYPE, 'SS', SENSITIVE_HINTS.genotypeDisease], [GENOTYPE, 'SC', SENSITIVE_HINTS.genotypeDisease], [GENOTYPE, 'CC', SENSITIVE_HINTS.genotypeHbC],
    ])('%s %s: saved at once, and it stays with what to do in full', async (test, result, hint) => {
      await open(true)
      fireEvent.change(box(test), { target: { value: result } })
      await press(primary())
      await waitFor(() => expect(held()).not.toBeNull())
      expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
      expect(go).not.toHaveBeenCalled()
      expect(held()!.textContent).toContain(hint)
      await later()
      await press(primary())
      expect(go).toHaveBeenCalledTimes(1)
      expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    })
    it.each([
      ['a child under 2 with a reactive HIV test', 1, 'female', [[HIV, 'reactive']], HIV, SENSITIVE_HINTS.hivInfant],
      ['a reactive syphilis test in pregnancy', 30, 'female', [['Syphilis rapid test', 'reactive'], [PREGNANCY, 'positive']], 'Syphilis rapid test', SENSITIVE_HINTS.syphilisPregnant],
    ] as const)('%s asks for today: red, after "Refer today" and before the other warnings', async (_who, ageYears, sex, results, title, hint) => {
      const offers = { sensitiveTests: ['hiv', 'pregnancy', 'syphilis'] }
      api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [], ...offers } })
      api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null, offers })
      renderDept(<HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={ageYears} sex={sex} next={next} keepOffline keepSensitive accountId="staff-demo-1" />)
      await waitFor(() => expect(row(HIV, SENSITIVE)).toBeTruthy())
      type(/^Temperature/, '38.6')
      for (const [test, result] of results) fireEvent.change(box(test), { target: { value: result } })
      aSecondLater()
      await press(within(region()).getByRole('button', { name: 'Save health checks' }))
      await waitFor(() => expect(held()).not.toBeNull())
      expect(go).not.toHaveBeenCalled()
      const alerts = [...held()!.children] as HTMLElement[]
      const at = alerts.findIndex(alert => alert.textContent!.includes(title))
      expect(alerts[at]!.textContent).toContain(hint)
      const yellow = alerts.findIndex(alert => alert.textContent!.includes(SEE_CLINICIAN))
      expect(yellow).toBeGreaterThan(at)
      expect(alerts[at]!.textContent).toMatch(/^Error/)
      expect(alerts[yellow]!.textContent).toMatch(/^Warning/)
      await later()
      await press(within(region()).getByRole('button', { name: /^(Save and next|Next) person$/ }))
      expect(go).toHaveBeenCalledTimes(1)
    })
    it.each([[HIV, 'non_reactive'], [PREGNANCY, 'negative'], [GENOTYPE, 'AA'], [GENOTYPE, 'AS']])('%s %s: it moves on by itself', async (test, result) => {
      await open(true)
      fireEvent.change(box(test), { target: { value: result } })
      await press(primary())
      await waitFor(() => expect(go).toHaveBeenCalledTimes(1))
      expect(held()).toBeNull()
    })
  })

  it('Save with results still on their way: nothing can be typed until they are saved, and then the warnings are said', async () => {
    await open(true)
    let land = () => {}
    const answer = api.saveOutreachSensitiveTests.getMockImplementation()!
    api.saveOutreachSensitiveTests.mockImplementationOnce(async (...args: unknown[]) => { await new Promise<void>(resolve => { land = resolve }); return answer(...args) })
    type(/^Blood pressure, top/, '200')
    type(/^Blood pressure, bottom/, '125')
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await press(within(region()).getByRole('button', { name: 'Save health checks' }))
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    expect((field(/^Pulse/) as HTMLInputElement).readOnly).toBe(true)
    expect(held()).toBeNull()
    await act(async () => { land() })
    await waitFor(() => expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure))
    expect(held()!.textContent).toContain(SENSITIVE_HINTS.hivReactive)
    expect((field(/^Pulse/) as HTMLInputElement).readOnly).toBe(false)
    expect(go).not.toHaveBeenCalled()
  })

  it('left during a slow save, it does nothing on the page of the person opened since, nor to the results typed there', async () => {
    await open(true)
    let land = () => {}
    const answer = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementationOnce(async (...args: unknown[]) => { await new Promise<void>(resolve => { land = resolve }); return answer(...args) })
    type(/^Pulse/, '72')
    await press(primary())
    cleanup()
    const other = { ref: { current: null as (() => void) | null }, held: false, go: vi.fn() }
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId="case-2" canWrite ageYears={51} sex="male" next={other} keepOffline keepSensitive accountId="staff-demo-1" />)
    await waitFor(() => expect(row(HIV, SENSITIVE)).toBeTruthy())
    type(/^Pulse/, '66')
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await act(async () => { land() })
    expect(go).not.toHaveBeenCalled()
    expect(other.go).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    expect(field(`${HIV} result`, SENSITIVE).value).toBe('reactive')
    expect(field(/^Pulse/).value).toBe('66')
  })

  it('kept on the phone and not readable there now, they are never said to be saved', async () => {
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    await open()
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    type(/^Pulse/, '72')
    await press(within(region()).getByRole('button', { name: 'Save health checks' }))
    vi.spyOn(store, 'list').mockRejectedValue(new Error('not readable'))
    await act(async () => { next.ref.current!() })
    await waitFor(() => expect(go).toHaveBeenCalledWith('device', {}))
  })

  it('does so from the button at the top, and with no signal once it is kept on the phone', async () => {
    await open()
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    high()
    await act(async () => { next.ref.current!() })
    await waitFor(() => expect(held()?.textContent).toContain(FINDING_TEXT.glucoseHigh))
    expect(go).not.toHaveBeenCalled()
    await later()
    await act(async () => { next.ref.current!() })
    expect(go).toHaveBeenCalledWith('device', {})
  })

  it('a reactive result does so too, with what to do in full; one that is not goes straight on', async () => {
    await open(true)
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await press(primary())
    await waitFor(() => expect(held()).not.toBeNull())
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(go).not.toHaveBeenCalled()
    expect(held()!.textContent).toContain(HIV)
    expect(held()!.textContent).toContain(SENSITIVE_HINTS.confirm.slice(0, 30))
    // Something typed again: it is no longer said beside Save, and the next save says it again.
    type(/^Pulse/, '72')
    expect(held()).toBeNull()
    expect(primary().textContent).toBe('Save and next person')
    await press(primary())
    await waitFor(() => expect(held()).not.toBeNull())
    expect(go).not.toHaveBeenCalled()
  })

  it('is said where the health checks couldn’t be loaded too: something kept that can’t be sent', async () => {
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    await open()
    api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
    type(/^Pulse/, '72')
    await press(within(region()).getByRole('button', { name: 'Save health checks' }))
    await waitFor(async () => expect(await store.list()).toHaveLength(1))
    cleanup()
    // Sent since from another page, and not accepted.
    await store.change(all => ({ put: all.map(entry => ({ ...entry, state: 'refused' as const, refusal: 'Not accepted, demo' })), result: undefined }))
    api.outreachScreening.mockRejectedValue(new HidApiError(403, 'x', { code: 'FORBIDDEN' }))
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={40} sex="female" next={next} keepOffline keepSensitive accountId="staff-demo-1" />)
    await screen.findByRole('button', { name: 'Try again' })
    aSecondLater()
    await act(async () => { next.ref.current!() })
    await waitFor(() => expect(held()?.textContent).toContain(NOT_ALL_SENT))
    expect(held()!.textContent).toContain('Not accepted, demo')
    expect(held()!.closest('[data-foot-bar]')).toBeNull()
    expect(go).not.toHaveBeenCalled()
    await later()
    await act(async () => { next.ref.current!() })
    expect(go).toHaveBeenCalledWith('stuck', {})
  })

  it('what was recorded another day holds nobody who has typed nothing', async () => {
    api.outreachScreening.mockResolvedValue({ screening: { caseId: 'case-1', version: 1, glucoseValue: 21, glucoseUnit: 'mmol/L', recordedAt: '2026-12-28T09:30:00.000Z',
      recordedByMembershipId: 'membership-other', updatedAt: '2026-12-28T09:30:00.000Z' }, offers: { fields: [], sensitiveTests: [] } })
    await open()
    await press(primary())
    expect(go).toHaveBeenCalledTimes(1)
  })
})

describe('the sensitive tests', () => {
  it('are closed rows that never say a result, only whether there is one; what to do about it stays in sight', async () => {
    await open(true)
    const hiv = () => row(HIV, SENSITIVE)
    expect(hiv().button.textContent).toContain('Not done')
    await press(hiv().button)
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await press(hiv().button)
    expect(hiv().button.getAttribute('aria-expanded')).toBe('false')
    expect(hiv().button.textContent).toContain('Not saved yet')
    expect(hiv().button.textContent).not.toMatch(/reactive/i)
    expect(within(hiv().group).getByText(new RegExp(SENSITIVE_HINTS.confirm.slice(0, 30))).closest('[hidden]')).toBeNull()
    // No warning to act on: nothing of the result while it is closed.
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    const shown = [...hiv().group.children].filter(child => !(child as HTMLElement).hidden && child.tagName !== 'LEGEND').map(child => child.textContent).join(' ')
    expect(shown).not.toMatch(/reactive|negative/i)
  })

  it('“Next person” saves the health checks and the results typed, then goes', async () => {
    await open(true)
    await press(row('Vital signs').button)
    type(/^Pulse/, '72')
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await act(async () => { next.ref.current!() })
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(go).toHaveBeenCalledWith('saved', {})
    expect(confirm).not.toHaveBeenCalled()
  })

  it('results alone are saved by it too, and by Save, which stays', async () => {
    await open(true)
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await press(within(region()).getByRole('button', { name: 'Save and next person' }))
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1))
    type('Hepatitis B rapid test (HBsAg) result', 'non_reactive', SENSITIVE)
    await press(within(region()).getByRole('button', { name: 'Save health checks' }))
    await waitFor(() => expect(within(region()).getByText(SENSITIVE_SAVED)).toBeTruthy())
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2)
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    expect(go).toHaveBeenCalledTimes(1)
    // Both typed: Save saves both.
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await press(row('Vital signs').button)
    type(/^Pulse/, '72')
    await press(within(region()).getByRole('button', { name: 'Save health checks' }))
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(3))
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
  })

  it('while the results are being saved the health checks are read only, so nothing typed is left behind', async () => {
    await open(true)
    let land = () => {}
    const answer = api.saveOutreachSensitiveTests.getMockImplementation()!
    api.saveOutreachSensitiveTests.mockImplementationOnce(async (...args: unknown[]) => { await new Promise<void>(resolve => { land = resolve }); return answer(...args) })
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await press(row('Vital signs').button)
    expect(field(/^Pulse/).readOnly).toBe(false)
    await press(within(region()).getByRole('button', { name: 'Save and next person' }))
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    expect(field(/^Pulse/).readOnly).toBe(true)
    await act(async () => { land() })
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1))
    // Not gone after all (a claim code to note down): it can be typed in again.
    await waitFor(() => expect(field(/^Pulse/).readOnly).toBe(false))
  })

  it('results refused keep the page on the person, the row open, with what is typed', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await act(async () => { next.ref.current!() })
    await waitFor(() => expect(within(region(SENSITIVE)).getAllByRole('alert').length).toBeGreaterThan(0))
    expect(go).not.toHaveBeenCalled()
    expect(field(`${HIV} result`, SENSITIVE).value).toBe('non_reactive')
  })

  it('a name typed with no result is never lost: it stays and says so', async () => {
    await open(true)
    type(/^Tested by/, 'Ada Demo', SENSITIVE)
    await act(async () => { next.ref.current!() })
    expect(go).not.toHaveBeenCalled()
    expect(field(/^Tested by/, SENSITIVE).value).toBe('Ada Demo')
  })

  it('a pregnancy test positive today, with syphilis reactive from before: she is to be treated today, said before the next person', async () => {
    const offers = { sensitiveTests: ['syphilis', 'pregnancy'] }
    const before = { test: 'syphilis', result: 'reactive', version: 1, recordedAt: '2026-12-01T09:30:00.000Z', updatedAt: '2026-12-01T09:30:00.000Z', recordedByMembershipId: 'membership-other' }
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [], ...offers } })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: { caseId: 'case-1', version: 1, tests: [before] }, offers })
    api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string, tests: Record<string, unknown>[]) => ({ sensitiveTests: { caseId, version: 2,
      tests: [before, ...tests.map(test => ({ ...test, version: 1, recordedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }))] }, offers }))
    await open()
    await waitFor(() => expect(row('Syphilis rapid test', SENSITIVE).button.textContent).toContain('Recorded'))
    type('Urine pregnancy test result', 'positive', SENSITIVE)
    await act(async () => { next.ref.current!() })
    await waitFor(() => expect(screen.getByRole('group', { name: 'Before the next person' }).textContent).toContain(SENSITIVE_HINTS.syphilisPregnant))
    expect(go).not.toHaveBeenCalled()
  })

  it('with no signal, kept on the phone counts as saved', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
    api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await act(async () => { next.ref.current!() })
    await waitFor(() => expect(go).toHaveBeenCalledWith('device', {}))
  })

})

describe('health checks and test results are saved each by themselves, and each is said', () => {
  const HBSAG = 'Hepatitis B rapid test (HBsAg)'
  const foot = () => document.querySelector('[data-save-result]') as HTMLElement
  const saveButton = () => within(region()).getByRole('button', { name: 'Save health checks' })
  const buttons = {
    'Save': async () => { await press(saveButton()) },
    'Save and next person': async () => { await press(document.querySelector('[data-next-person]') as HTMLElement) },
    'Next person at the top': async () => { await act(async () => { next.ref.current!() }) },
  }
  const refused = (status: number) => new HidApiError(status, 'x', { code: status === 400 ? 'VALIDATION_FAILED' : 'FORBIDDEN' })

  it.each(Object.entries(buttons))('%s: half a blood pressure never holds back a reactive result, and both are said', async (_name, tap) => {
    await open(true)
    type(/top number/, '130')
    type(/^Pulse/, '72')
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await tap()
    await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toMatchObject([{ test: 'hiv', result: 'reactive' }])
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ pulseBpm: 72, bpSystolic: null })
    await waitFor(() => expect(foot().textContent).toContain('Health checks saved, except blood pressure. 1 part was left out. Finish what is marked in red, or empty it, then save again. Results saved.'))
    expect(foot().querySelector('[data-intent]')!.getAttribute('data-intent')).toBe('warning')
    expect(go).not.toHaveBeenCalled()
    expect(field(/top number/).value).toBe('130')
    // What is left to save is the blood pressure alone.
    leaveHealthChecks()
    expect(confirm).toHaveBeenCalledWith('You have health checks that aren’t saved. Leave anyway?')
  })

  it.each([400, 403, 423].flatMap(status => Object.entries(buttons).map(([name, tap]) => [status, name, tap] as const)))('health checks refused (%s), %s: the result is saved, and the page stays and says both', async (status, _name, tap) => {
    await open(true)
    api.saveOutreachScreening.mockRejectedValue(refused(status))
    type(/^Pulse/, '72')
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await tap()
    await waitFor(() => expect(foot().textContent).toContain('The health checks aren’t saved. Results saved.'))
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(go).not.toHaveBeenCalled()
    expect(field(/^Pulse/).value).toBe('72')
  })

  it('a result refused never undoes what is said of the health checks', async () => {
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValue(refused(400))
    type(/^Pulse/, '72')
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await buttons.Save()
    await waitFor(() => expect(foot().textContent).toContain('Health checks saved. The test results aren’t saved. See why under Sensitive tests.'))
    expect(foot().querySelector('[data-intent]')!.getAttribute('data-intent')).toBe('warning')
    await buttons['Save and next person']()
    expect(go).not.toHaveBeenCalled()
    leaveHealthChecks()
    expect(confirm).toHaveBeenCalledWith('You have results that aren’t saved. Leave anyway?')
  })

  it('both refused: neither is said to be saved, and leaving asks about both', async () => {
    await open(true)
    api.saveOutreachScreening.mockRejectedValue(refused(403))
    api.saveOutreachSensitiveTests.mockRejectedValue(refused(400))
    type(/^Pulse/, '72')
    type(`${HIV} result`, 'reactive', SENSITIVE)
    await buttons['Save and next person']()
    await waitFor(() => expect(foot().textContent).toContain('The health checks aren’t saved. The test results aren’t saved.'))
    expect(go).not.toHaveBeenCalled()
    expect(leaveHealthChecks()).toBe(false)
    expect(confirm).toHaveBeenCalledWith('You have health checks and test results that aren’t saved. Leave anyway?')
  })

  it('“Results saved.” has the green sign, and goes as another is typed; one refused is never said to be saved', async () => {
    await open(true)
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    expect(within(region()).getByText(UNSAVED_CHANGES)).toBeTruthy()
    await buttons.Save()
    await waitFor(() => expect(foot().textContent).toContain('Results saved.'))
    expect(foot().querySelector('[data-intent]')!.getAttribute('data-intent')).toBe('success')
    expect(within(region()).queryByText(UNSAVED_CHANGES)).toBeNull()
    type(`${HBSAG} result`, 'reactive', SENSITIVE)
    expect(foot().textContent).toBe('')
    expect(within(region()).getByText(UNSAVED_CHANGES)).toBeTruthy()
    api.saveOutreachSensitiveTests.mockRejectedValue(refused(400))
    await buttons.Save()
    await waitFor(() => expect(foot().textContent).toContain('The test results aren’t saved.'))
    expect(foot().textContent).not.toContain('Results saved.')
    expect(within(region()).getByText(UNSAVED_CHANGES)).toBeTruthy()
  })

  it('a result kept on the phone and then refused: its closed row says so, never “Recorded”', async () => {
    const store = { ...memorySensitiveStore(), durable: true }
    setOutreachSensitiveStore(store)
    await open(true)
    api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
    api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await buttons.Save()
    await waitFor(async () => expect(await store.list()).toHaveLength(1))
    expect(row(HIV, SENSITIVE).button.textContent).toContain('Recorded')
    cleanup()
    await store.change(all => ({ put: all.map(entry => ({ ...entry, state: 'refused' as const, refusal: 'Not accepted, demo', stopped: { hiv: { refusal: 'Not accepted, demo' } } })), result: undefined }))
    await open(true)
    await waitFor(() => expect(row(HIV, SENSITIVE).button.textContent).toContain('Not sent'))
    expect(row(HIV, SENSITIVE).button.textContent).toContain('Check this')
    expect(row(HIV, SENSITIVE).button.textContent).not.toContain('Recorded')
  })

  it('someone else’s result that came in with this one opens its row', async () => {
    await open(true)
    const at = { version: 1, recordedAt: '2026-12-29T09:30:00.000Z', updatedAt: '2026-12-29T09:30:00.000Z' }
    const theirs = { test: 'hbsag', result: 'reactive', ...at, recordedByMembershipId: 'membership-other' }
    const offers = { sensitiveTests: ['hiv', 'hbsag', 'genotype'] }
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' }))
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: { caseId: 'case-1', version: 1, tests: [theirs] }, offers })
    api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string, tests: Record<string, unknown>[]) => ({ sensitiveTests: { caseId, version: 2,
      tests: [theirs, ...tests.filter(({ test }) => test !== 'hbsag').map(test => ({ ...test, ...at, recordedByMembershipId: 'membership-demo-1' }))] }, offers }))
    type(`${HIV} result`, 'non_reactive', SENSITIVE)
    await buttons['Save and next person']()
    await waitFor(() => expect(row(HBSAG, SENSITIVE).button.getAttribute('aria-expanded')).toBe('true'))
    expect(row(HIV, SENSITIVE).button.getAttribute('aria-expanded')).toBe('false')
    expect(field(`${HBSAG} result`, SENSITIVE).value).toBe('reactive')
    expect(foot().textContent).toContain('Read what is said about the test results under Sensitive tests.')
    expect(go).not.toHaveBeenCalled()
  })
})

describe('what came from the last person, at a hospital’s outreach team (nothing kept on the device)', () => {
  const HELD = { mainComplaint: 'Headache', medicines: [medicineRow('Paracetamol', '500 mg')] }
  const openAfterLast = async () => {
    checksSaved('staff-demo-1', GROUP_ID, HELD, { ageYears: 30 })
    personRegistered('staff-demo-1', GROUP_ID, 'case-1', {})
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={40} sex="female" next={next} />)
    await within(await screen.findByRole('region', { name: 'Health checks' })).findByText(ALSO_SAVED)
    aSecondLater()
  }
  const both = () => within(region()).getByRole('button', { name: 'Save and next person' })

  it('is put in and saved the same way, and what is saved goes on to the next person', async () => {
    await openAfterLast()
    expect(leaveHealthChecks()).toBe(true)
    await press(both())
    await waitFor(() => expect(go).toHaveBeenCalledWith('saved', { medicines: 'Paracetamol, 500 mg' }))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ mainComplaint: 'Headache', medicinesGiven: [{ name: 'Paracetamol', dose: '500 mg' }] })
    personRegistered('staff-demo-1', GROUP_ID, 'case-2', {})
    expect(takeCarriedChecks('staff-demo-1', GROUP_ID, 'case-2', 30)?.value.medicines).toEqual([{ name: 'Paracetamol', dose: '500 mg' }])
  })

  it('a save with it that got no answer stays, asks before leaving, and still never goes on someone else’s checks', async () => {
    await openAfterLast()
    api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
    await press(both())
    expect(go).not.toHaveBeenCalled()
    expect(leaveHealthChecks()).toBe(false)
    expect(within(region()).getByText(ALSO_SAVED)).toBeTruthy()
    // It never arrived, and someone else saved meanwhile.
    const theirs = { caseId: 'case-1', version: 1, pulseBpm: 80, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-other', updatedAt: '2026-12-29T09:30:00.000Z' }
    api.outreachScreening.mockResolvedValue({ screening: theirs, offers: { fields: [], sensitiveTests: [] } })
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
    await press(both())
    expect(await within(region()).findByText(CARRIED_LEFT_OUT)).toBeTruthy()
    expect(go).not.toHaveBeenCalled()
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2)
    expect(row('Medicines given').button.textContent).toContain('Not done')
    expect(row('Vital signs').button.textContent).toContain('Pulse 80')
  })

  /** The page read again while it is open: keeping on the device is switched on (a session read again can do that). */
  const openReadAgain = async () => {
    checksSaved('staff-demo-1', GROUP_ID, HELD, { ageYears: 30 })
    personRegistered('staff-demo-1', GROUP_ID, 'case-1', {})
    const page = (keepOffline: boolean) => <HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={40} sex="female" next={next} keepOffline={keepOffline} accountId="staff-demo-1" />
    let again = () => {}
    function Page() {
      const [keepOffline, setKeepOffline] = useState(false)
      again = () => setKeepOffline(true)
      return page(keepOffline)
    }
    renderDept(<Page />)
    await within(await screen.findByRole('region', { name: 'Health checks' })).findByText(ALSO_SAVED)
    aSecondLater()
    return async () => {
      await act(async () => { again() })
      await waitFor(() => expect(api.outreachScreening).toHaveBeenCalledTimes(2))
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    }
  }

  it('read again with something typed, by any way, it stays as it was, with signal or none', async () => {
    for (const signal of [true, false]) {
      const readAgain = await openReadAgain()
      await press(row('Vital signs').button)
      type(/^Pulse/, '72')
      if (!signal) api.outreachScreening.mockRejectedValue(NO_SIGNAL)
      await readAgain()
      expect(field(/^Pulse/).value).toBe('72')
      expect(within(region()).getByText(ALSO_SAVED).parentElement!.textContent).toContain('Paracetamol, 500 mg. Main complaint: Headache')
      expect(within(region()).queryByText(SCREENING_KEPT)).toBeNull()
      cleanup()
      sessionStorage.clear()
      api.outreachScreening.mockClear()
    }
  })

  it('read again and someone else has recorded checks for them: it is left out, and the page says so', async () => {
    const readAgain = await openReadAgain()
    await press(row('Vital signs').button)
    type(/^Pulse/, '72')
    api.outreachScreening.mockResolvedValue({ screening: { caseId: 'case-1', version: 1, malariaRdt: 'negative', recordedAt: '2026-12-29T09:30:00.000Z',
      recordedByMembershipId: 'membership-other', updatedAt: '2026-12-29T09:30:00.000Z' }, offers: { fields: [], sensitiveTests: [] } })
    await readAgain()
    expect(within(region()).queryByText(ALSO_SAVED)).toBeNull()
    expect(within(region()).getByText(new RegExp(CARRIED_LEFT_OUT))).toBeTruthy()
    expect(field(/^Pulse/).value).toBe('72')
  })
})
