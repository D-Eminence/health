import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import {
  forgetLastReadChecks, HealthChecks, keptExceptText, REFER_TODAY, savedExceptText, SCREENING_QUEUED, SCREENING_SAVED, SEE_CLINICIAN, UNSAVED_CHANGES,
} from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'

/*
 * Health checks on a phone, round 2 (outreach phone review, 17 Dec 2026): what a save came to beside Save, and focus on
 * the first part a save left out (M4); each prompt in the group of its reading, naming it, describing its fields and
 * giving them a warning border (M5); Save pinned at the foot of a phone's screen with "Unsaved changes" (M6); names typed
 * as names. jsdom lays nothing out: where CSS does the work, its rules are read. Fictional data only.
 */
// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })

const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const CASE_ID = 'case-1'
const session = vi.hoisted(() => ({ permissions: ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write'] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(session.permissions,
      { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Ajegunle Health Volunteers', roles: ['outreach_volunteer'] })),
  }
})
const api = vi.hoisted(() => ({ outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const NULLS = {
  bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
  glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
  seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
}
const ADDED_FIELDS = ['respiratoryRate', 'spo2Percent', 'haemoglobinGDl', 'haemoglobinMeterLimit', 'pcvPercent', 'urineProtein', 'urineGlucose',
  'cholesterolValue', 'cholesterolUnit', 'cholesterolMeterLimit', 'glucoseMeterLimit']
const saved = (version: number, values: Record<string, unknown>) => ({ ...NULLS, ...values, caseId: CASE_ID, version,
  recordedAt: '2026-12-17T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-17T09:30:00.000Z' })

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(resolve(here, '../../../../ehr-blue/departments/departments.css'), 'utf8')
const indexCss = readFileSync(resolve(here, '../../../../index.css'), 'utf8')
const source = readFileSync(resolve(here, '../../../../ehr-blue/departments/outreach/HealthChecks.tsx'), 'utf8')

const scrolled = vi.fn()
beforeEach(() => {
  forgetOutreachServed()
  forgetLastReadChecks()
  vi.clearAllMocks()
  setOutreachQueueStore(memoryQueueStore())
  setOutreachChecksStore(memoryChecksStore())
  api.outreachScreening.mockResolvedValue({ screening: null })
  api.outreachSensitiveTests.mockResolvedValue({ tests: [] })
  sessionStorage.clear()
  localStorage.clear()
  // jsdom has no scrollIntoView: a part left out is brought to the middle of the screen with it.
  Element.prototype.scrollIntoView = scrolled
})
afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

async function press(button: HTMLElement) {
  await act(async () => { fireEvent.click(button) })
}
const region = () => screen.getByRole('region', { name: 'Health checks' })
const box = (name: RegExp | string) => within(region()).getByRole('textbox', { name }) as HTMLInputElement
const type = (name: RegExp | string, value: string) => fireEvent.change(box(name), { target: { value } })
const combo = (name: RegExp | string) => within(region()).getByRole('combobox', { name }) as HTMLSelectElement
const choose = (name: RegExp | string, value: string) => fireEvent.change(combo(name), { target: { value } })
const saveButton = () => within(region()).getByRole('button', { name: 'Save health checks' })
/** The bar Save is in. */
const bar = () => saveButton().closest('[data-form-actions]') as HTMLElement
/** The ids an element is described by. */
const describedBy = (element: HTMLElement) => (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)

function renderChecks(extra: Partial<Parameters<typeof HealthChecks>[0]> = {}) {
  return renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite {...extra} />)
}

describe('M4: what a save came to, beside Save', () => {
  it('says “Health checks saved.” in the bar Save is in, and only there', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 72 }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '72')
    await press(saveButton())
    expect(await within(bar()).findByText(SCREENING_SAVED)).toBeTruthy()
    expect(within(region()).getAllByText(SCREENING_SAVED)).toHaveLength(1)
    // Said as it comes: in a status region mounted before the save, beside Save.
    expect(within(bar()).getByText(SCREENING_SAVED).closest('[role="status"]')).not.toBeNull()
    // Typing again takes it away.
    type(/^Pulse/, '74')
    expect(within(region()).queryByText(SCREENING_SAVED)).toBeNull()
  })

  it('on a partial save, says how many were left out and focuses the first, brought to the middle of the screen', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { bpSystolic: 120, bpDiastolic: 80 }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '72')
    type(/top number/, '120')
    choose(/^Unit/, 'mmol/L')
    type(/^Reading/, '5.6')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    // One blood pressure number is not saved on its own; the rest is (a blood sugar with its unit chosen: none is
    // preselected, hid-system#258, 17 Dec 2026).
    const text = savedExceptText(['blood pressure'])
    expect(text).toBe('Health checks saved, except blood pressure. 1 part was left out. Finish what is marked in red, or empty it, then save again.')
    expect(await within(bar()).findByText(text)).toBeTruthy()
    // The part left out, at the box still to fill: the bottom number.
    await waitFor(() => expect(document.activeElement).toBe(box(/bottom number/)))
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' })
    expect(scrolled.mock.contexts.at(-1)).toBe(box(/bottom number/))
    expect(savedExceptText(['pulse', 'blood sugar'])).toBe('Health checks saved, except pulse and blood sugar. 2 parts were left out. Finish what is marked in red, or empty it, then save again.')
    expect(savedExceptText(['blood sugar'])).toBe('Health checks saved, except blood sugar. 1 part was left out. Finish what is marked in red, or empty it, then save again.')
  })

  it('with no signal at an outreach group, says what is kept on this device and what was left out, beside Save, and focuses it', async () => {
    // A store that outlives a reload, as IndexedDB does.
    setOutreachChecksStore({ ...memoryChecksStore(), durable: true })
    api.outreachScreening.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderChecks({ keepOffline: true, personName: 'Kemi Balogun' })
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '72')
    type(/top number/, '120')
    await press(saveButton())
    const text = `${SCREENING_QUEUED} ${keptExceptText(['blood pressure'])}`
    expect(keptExceptText(['blood sugar'])).toBe('1 part was left out: blood sugar. Finish what is marked in red, or empty it, then save again.')
    expect(await within(bar()).findByText(text)).toBeTruthy()
    // The field marked in red: the blood pressure number still to type.
    await waitFor(() => expect(document.activeElement).toBe(box(/bottom number/)))
    expect(within(region()).getByText('Enter both blood pressure numbers, or neither.')).toBeTruthy()
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })
})

describe('M4: focus stays clear of a taller bar', () => {
  /** The rule's selector inside :root:has(…), for the result beside Save. */
  const RESULT = "[data-form-actions='sticky'] [data-save-result]:not(:empty)"

  it('keeps more room at the foot of the screen while the bar says what a save came to', async () => {
    const portrait = /@media \(max-width: 639px\) \{\n {2}:root:has\(\[data-form-actions='sticky'\]\) \{ scroll-padding-bottom[\s\S]*?\n\}/.exec(indexCss)?.[0] ?? ''
    expect(portrait).toContain(`:root:has(${RESULT}) { scroll-padding-bottom: calc(276px + env(safe-area-inset-bottom)); }`)
    const side = /@media \(pointer: coarse\) and \(max-height: 500px\) and \(min-width: 560px\) \{\n {2}:root \{ scroll-padding-top[\s\S]*?\n\}/.exec(indexCss)?.[0] ?? ''
    expect(side).toContain(`:root:has(${RESULT}) { scroll-padding-bottom: calc(164px + env(safe-area-inset-bottom)); }`)

    // The rule holds only while there is a result beside Save.
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 72 }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    expect(document.querySelector(RESULT)).toBeNull()
    type(/^Pulse/, '72')
    await press(saveButton())
    await within(bar()).findByText(SCREENING_SAVED)
    expect(document.querySelector(RESULT)?.textContent).toContain(SCREENING_SAVED)
    type(/^Pulse/, '74')
    expect(document.querySelector(RESULT)).toBeNull()
  })
})

describe('M5: a prompt sits in the group of its reading', () => {
  it('names the reading, describes its fields, and gives them a warning border, in their group only', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/top number/, '182')
    type(/bottom number/, '117')
    const vitals = within(region()).getByRole('group', { name: 'Vital signs' })
    const note = within(vitals).getByText(FINDING_TEXT.bloodPressure).closest('[data-intent]') as HTMLElement
    expect(within(note).getByText(SEE_CLINICIAN)).toBeTruthy()
    expect(note.textContent).toMatch(/Blood pressure/)
    expect(within(within(region()).getByRole('group', { name: 'Blood sugar' })).queryByText(SEE_CLINICIAN)).toBeNull()
    for (const name of [/top number/, /bottom number/]) {
      expect(describedBy(box(name))).toContain(note.id)
      // Its hint still describes it too.
      expect(describedBy(box(name)).some(id => id.endsWith('-hint'))).toBe(true)
      expect(box(name).getAttribute('data-warning')).toBe('flag')
    }
    expect(box(/^Pulse/).hasAttribute('data-warning')).toBe(false)
    expect(describedBy(box(/^Pulse/))).not.toContain(note.id)
    // A usual reading again: the prompt, the description and the border go.
    type(/top number/, '124')
    type(/bottom number/, '78')
    expect(within(region()).queryByText(SEE_CLINICIAN)).toBeNull()
    expect(box(/top number/).hasAttribute('data-warning')).toBe(false)
    expect(describedBy(box(/top number/)).every(id => id.endsWith('-hint'))).toBe(true)
  })

  it('puts a blood sugar’s prompt with the blood sugar, and a meter’s LO with the meter’s choice, at the referral level', async () => {
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: ADDED_FIELDS } })
    renderChecks()
    await waitFor(() => expect(combo(/Blood sugar meter showed LO or HI/)).toBeTruthy())
    type(/^Reading/, '3.5')
    choose(/^Unit/, 'mmol/L')
    const sugar = within(region()).getByRole('group', { name: 'Blood sugar' })
    const flag = within(sugar).getByText(FINDING_TEXT.glucose).closest('[data-intent]') as HTMLElement
    expect(within(flag).getByText(SEE_CLINICIAN)).toBeTruthy()
    expect(describedBy(box(/^Reading/))).toContain(flag.id)
    expect(within(within(region()).getByRole('group', { name: 'Vital signs' })).queryByText(SEE_CLINICIAN)).toBeNull()
    type(/^Reading/, '')
    choose(/Blood sugar meter showed LO or HI/, 'below')
    const refer = within(sugar).getByText(FINDING_TEXT.glucoseMeterLow).closest('[data-intent]') as HTMLElement
    expect(within(refer).getByText(REFER_TODAY)).toBeTruthy()
    expect(describedBy(combo(/Blood sugar meter showed LO or HI/))).toContain(refer.id)
    expect(combo(/Blood sugar meter showed LO or HI/).getAttribute('data-warning')).toBe('refer')
    expect(box(/^Reading/).hasAttribute('data-warning')).toBe(false)
  })

  it('puts urine and breathing prompts in their own groups', async () => {
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: ADDED_FIELDS } })
    renderChecks({ ageYears: 30, sex: 'male' })
    await waitFor(() => expect(box(/Breathing rate/)).toBeTruthy())
    type(/Breathing rate/, '30')
    choose(/Urine protein/, 'plus1')
    expect(within(within(region()).getByRole('group', { name: 'Vital signs' })).getByText(FINDING_TEXT.breathingRefer)).toBeTruthy()
    const urine = within(region()).getByRole('group', { name: 'Urine test (dipstick)' })
    const note = within(urine).getByText(FINDING_TEXT.urineProtein).closest('[data-intent]') as HTMLElement
    expect(describedBy(combo(/Urine protein/))).toContain(note.id)
    expect(combo(/Urine protein/).getAttribute('data-warning')).toBe('flag')
    expect(box(/Breathing rate/).getAttribute('data-warning')).toBe('refer')
  })

  it('describes both blood pressure boxes with a possible pre-eclampsia, which names the blood pressure', async () => {
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: ADDED_FIELDS } })
    renderChecks({ ageYears: 25, sex: 'female' })
    await waitFor(() => expect(combo(/Urine protein/)).toBeTruthy())
    type(/top number/, '140')
    type(/bottom number/, '85')
    choose(/Urine protein/, 'plus1')
    const urine = within(region()).getByRole('group', { name: 'Urine test (dipstick)' })
    const note = within(urine).getByText(FINDING_TEXT.preEclampsia).closest('[data-intent]') as HTMLElement
    expect(within(note).getByText(REFER_TODAY)).toBeTruthy()
    for (const control of [combo(/Urine protein/), box(/top number/), box(/bottom number/)]) {
      expect(describedBy(control)).toContain(note.id)
      expect(control.getAttribute('data-warning')).toBe('refer')
    }
    // No protein in the urine: the prompt goes, and with it the boxes' description by it.
    choose(/Urine protein/, '')
    expect(within(urine).queryByText(FINDING_TEXT.preEclampsia)).toBeNull()
    expect(describedBy(box(/top number/))).not.toContain(note.id)
    expect(describedBy(box(/bottom number/))).not.toContain(note.id)
  })

  it('has a warning border that a red note wins over, twice a control’s border so it is not colour alone', () => {
    expect(css).toMatch(/\.hid-ehr \.hid-ehr-control\[data-warning\]:not\(\[aria-invalid='true'\]\)\s*\{[^}]*border-color:\s*var\(--ehr-warning-600\);[^}]*box-shadow:\s*inset 0 0 0 1px var\(--ehr-warning-600\)/)
    // The place for a group's prompts takes no room while there are none (no gap under the group on a wide screen).
    expect(source).toMatch(/<div aria-live="polite" className="flex flex-col gap-3 empty:-mt-3">\{warnings\}<\/div>/)
  })
})

describe('M6: Save pinned on a phone, with “Unsaved changes”', () => {
  it('is round 1’s pinned bar, with Save its one child so the bottom menu stays', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    expect(bar().getAttribute('data-form-actions')).toBe('sticky')
    expect(bar().children).toHaveLength(1)
    expect(bar().closest('form')).not.toBeNull()
    // The card clips its corners without being a scroll box on a phone, so the bar stays pinned.
    expect(region().classList.contains('hid-ehr-dept-outreach-checks')).toBe(true)
  })

  it('says “Unsaved changes” beside Save while there is typing not saved, and describes Save with it', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 72 }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    expect(within(region()).queryByText(UNSAVED_CHANGES)).toBeNull()
    expect(saveButton().hasAttribute('aria-describedby')).toBe(false)
    type(/^Pulse/, '72')
    const unsaved = within(bar()).getByText(UNSAVED_CHANGES)
    expect(describedBy(saveButton())).toEqual([unsaved.id])
    expect(unsaved.className).toContain('hid-ehr-dept-outreach-unsaved')
    await press(saveButton())
    expect(await within(bar()).findByText(SCREENING_SAVED)).toBeTruthy()
    expect(within(region()).queryByText(UNSAVED_CHANGES)).toBeNull()
    expect(saveButton().hasAttribute('aria-describedby')).toBe(false)
  })

  it('shows “Unsaved changes” and clips the card only where Save is pinned (as round 1’s bar), never from 640px', () => {
    expect(css).toMatch(/\.hid-ehr \.hid-ehr-dept-outreach-unsaved\s*\{\s*display:\s*none;\s*\}/)
    const phone = /@media \(max-width: 639px\), \(pointer: coarse\) and \(max-height: 500px\) and \(min-width: 560px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    expect(phone).toMatch(/\.hid-ehr \.hid-ehr-dept-outreach-unsaved\s*\{\s*display:\s*inline;\s*\}/)
    expect(phone).toMatch(/\.hid-ehr \.hid-ehr-dept-outreach-checks\s*\{\s*overflow:\s*clip;\s*\}/)
  })
})

describe('a page shortened by the keyboard', () => {
  it('under 500px tall, the bar at the foot of a person’s page is not pinned over the box being typed in', () => {
    // Drawn after the rules that pin it and that keep room for it, so these win.
    const pinned = css.indexOf(":root .hid-ehr .hid-ehr-dept-outreach-person [data-form-actions='sticky'] {")
    const low = /@media \(max-height: 500px\) \{([\s\S]*?)\n\}/.exec(css)
    expect(css.slice(pinned)).toMatch(/^[^}]*position: sticky;/)
    expect(low?.[1]).toMatch(/:root \.hid-ehr \.hid-ehr-dept-outreach-person \[data-form-actions='sticky'\] \{ position: static; \}/)
    expect(low!.index).toBeGreaterThan(css.lastIndexOf('scroll-padding-bottom: calc('))
    expect(low![1]).toMatch(/\[data-from-last-person\][\s\S]*\[data-before-next\][\s\S]*scroll-padding-bottom: 8px/)
  })
})

describe('names typed as names', () => {
  it('has no autocorrect and capital letters for each word in the clinician’s name and a medicine’s name', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    choose(/^Seen by a clinician/, 'yes')
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    for (const name of [/Clinician’s name/, /^Medicine 1/]) {
      expect(box(name).getAttribute('autocorrect')).toBe('off')
      expect(box(name).getAttribute('autocapitalize')).toBe('words')
      // No red spelling underline under a name, as round 1's name boxes.
      expect(box(name).getAttribute('spellcheck')).toBe('false')
    }
    // A dose is not a name.
    expect(box(/Dose of medicine 1/).hasAttribute('autocapitalize')).toBe(false)
  })
})
