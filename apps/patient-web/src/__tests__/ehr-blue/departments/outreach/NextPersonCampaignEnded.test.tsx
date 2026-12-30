import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, renderDept } from '../harness'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { forgetLastReadChecks, HealthChecks, NOT_ALL_SENT, REFER_TODAY, SEE_CLINICIAN } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { forgetOutreachServed, noteCampaignEnded, noteOutreachRegistrations } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memorySensitiveStore, setOutreachSensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

/*
 * "Next person" once the campaign has ended (30 December 2026): what the save came to is said beside Save, a warning is still
 * held before the next person, and the new registration says that nobody else can go in that campaign and what to do.
 * Fictional data only.
 */

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(session.permissions,
      { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Demo Health Volunteers', roles: ['outreach_volunteer'] })),
  }
})
const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), createOutreachCase: vi.fn(),
  outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(), outreachInvitations: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(),
  createUnverifiedOutreachHealthId: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const REFUSED = 'This campaign has ended, so the saved result was not changed. What you typed is still on this phone. Tell your organiser today.'
const REFUSED_PAGE = 'This campaign has ended, so the saved result was not changed. Tell your organiser today.'
const ACCESS_ENDED = 'Your access to this group has ended. What is saved on this phone is not sent yet. Ask the organiser for a new invitation: after you accept it, it is sent by itself. After 14 days it can be deleted from this phone. Then it is gone.'
const LAST_ENDED = 'The last person’s campaign has ended, so nobody else can be registered in it.'
const CAMPAIGN = { id: 'campaign-1', name: 'Demo health week', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', rowVersion: 2 }
const SECOND = { ...CAMPAIGN, id: 'campaign-2', name: 'Demo health day' }
const NULLS = {
  bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
  glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
  seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
}
const ended = (details: Record<string, string>) => new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_ENDED', details })

/** Health ID, where a saved reading can't be changed once `over`. */
const health = { over: false, cases: [] as Record<string, unknown>[], checks: new Map<string, Record<string, unknown>>() }
let confirm: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  vi.clearAllMocks()
  forgetOutreachServed()
  noteOutreachRegistrations([{ hasScreening: false } as never])
  forgetLastReadChecks()
  forgetOutreachTab()
  sessionStorage.clear()
  localStorage.clear()
  setOutreachQueueStore({ ...memoryQueueStore(), durable: true })
  setOutreachChecksStore({ ...memoryChecksStore(), durable: true })
  setOutreachSensitiveStore({ ...memorySensitiveStore(), durable: true })
  Object.assign(health, { over: false, cases: [], checks: new Map() })
  session.permissions = ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write']
  api.outreachCampaigns.mockResolvedValue([CAMPAIGN])
  api.outreachCases.mockImplementation(async () => [...health.cases])
  api.outreachCasesPage.mockImplementation(async () => ({ items: [...health.cases], nextCursor: null }))
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockImplementation(async (_facility: string, campaignId: string) => [{ id: `m-${campaignId}`, campaignId, membershipId: 'membership-demo-1', role: 'member', createdAt: '2026-11-01T00:00:00.000Z' }])
  api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'member', people: [] })
  api.outreachInvitations.mockResolvedValue({ members: [], invitations: [] })
  api.createOutreachCase.mockImplementation(async (_facility: string, input: Record<string, unknown>) => {
    const id = `case-${health.cases.length + 1}`
    const { consent: _consent, ...rest } = input
    const created = { ...rest, id, status: 'identity_resolution_pending', temporaryPatientId: `tmp_${id}`, createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1 }
    health.cases = [created, ...health.cases]
    return created
  })
  api.outreachScreening.mockImplementation(async (_facility: string, caseId: string) => ({ screening: health.checks.get(caseId) ?? null, offers: { fields: [], sensitiveTests: ['hiv'] } }))
  api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string, input: Record<string, unknown>, { version }: { version?: number }) => {
    const held = health.checks.get(caseId)
    if (held && version !== held.version) throw new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' })
    const changed = Object.keys(input).find(key => held && held[key] !== null && JSON.stringify(held[key]) !== JSON.stringify(input[key]))
    if (health.over && changed) throw ended({ field: changed })
    const row = { ...NULLS, ...input, caseId, version: Number(held?.version ?? 0) + 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' }
    health.checks.set(caseId, row)
    return { screening: row }
  })
  api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null, offers: { sensitiveTests: ['hiv'] } })
  confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
})
afterEach(() => { confirm.mockRestore(); setOutreachChecksStore(null); setOutreachSensitiveStore(null); clockBack() })

const press = async (button: HTMLElement) => { aSecondLater(); await act(async () => { fireEvent.click(button) }); await act(async () => { await new Promise(done => { setTimeout(done, 60) }) }) }
const fill = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } })
const region = (name = 'Health checks') => screen.getByRole('region', { name })
const field = (name: RegExp | string, section?: string) => within(region(section)).getByLabelText(name) as HTMLInputElement
const both = () => document.querySelector('[data-next-person]') as HTMLElement
const save = () => screen.getByRole('button', { name: 'Save health checks' })
/** What is said beside Save, by the alert's own words: a warning. */
const foot = () => document.querySelector('[data-save-result]')?.textContent
const rowButton = (name: string) => within(within(region()).getByRole('group', { name })).getAllByRole('button').find(button => button.hasAttribute('aria-expanded'))!
const holdText = () => screen.queryByRole('group', { name: 'Before the next person' })?.textContent ?? ''
const times = (words: string, text = document.body.textContent ?? '') => text.split(words).length - 1
const newForm = () => screen.findByRole('heading', { level: 1, name: 'New registration' })
const register = async (name: string) => {
  await screen.findByRole('option', { name: 'Demo health week' })
  fill(screen.getByRole('textbox', { name: /Full name/ }), name)
  fill(screen.getByRole('spinbutton', { name: /Age in years/ }), '30')
  fill(screen.getByRole('combobox', { name: /Campaign/ }), 'campaign-1')
  await press(screen.getByRole('button', { name: 'Save registration' }))
  await screen.findByRole('heading', { level: 1, name })
  await screen.findByRole('button', { name: 'Save health checks' })
}
async function firstPerson() {
  renderDept(<Outreach />)
  await press(await screen.findByRole('button', { name: 'New registration' }))
  await register('Kemi Balogun')
}

describe('“Next person” from someone whose campaign has ended', () => {
  /** Their pulse saved while it ran, and a pressure and another pulse typed after its end. */
  async function refusedAfterTheEnd() {
    await firstPerson()
    fill(field(/^Pulse/), '72')
    await press(save())
    health.over = true
    fill(field(/^Pulse/), '80')
    fill(field(/top number/), '200')
    fill(field(/bottom number/), '125')
    await press(both())
  }

  it('stays with the words beside Save, holds the warning and what wasn’t taken, then says what to do on the new form', async () => {
    await refusedAfterTheEnd()
    expect(foot()).toBe(`Warning: ${REFUSED}`)
    expect(times(REFUSED)).toBe(1)
    expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 72, bpSystolic: 200 })
    await press(both())
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    expect(holdText()).toContain(NOT_ALL_SENT)
    await press(both())
    await newForm()
    expect(screen.getByText('Not everything recorded for Kemi Balogun is in Health ID. Go back to see why.')).toBeTruthy()
    expect(screen.getByText(`${LAST_ENDED} Ask your organiser to open a new one, then go back to the list and press Refresh.`)).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'Demo health week' })).toBeNull()
    // Something typed already: the way back to the list says to write it down first.
    fill(screen.getByRole('textbox', { name: /Full name/ }), 'Bola')
    expect(screen.getByText(`${LAST_ENDED} Write down what you have typed first. Ask your organiser to open a new one, then go back to the list and press Refresh.`)).toBeTruthy()
    fill(screen.getByRole('textbox', { name: /Full name/ }), '')
    expect(screen.queryByText(/Write down what you have typed first/)).toBeNull()
    // Both ways out are there: back to them, where what wasn't taken is still told, and the list.
    expect(screen.getByRole('button', { name: 'Back to list' })).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Go back to Kemi Balogun' }))
    await screen.findByRole('heading', { level: 1, name: 'Kemi Balogun' })
    await waitFor(() => expect(within(region()).getByRole('list', { name: 'What you typed, not saved' }).textContent).toContain('80'))
  })

  it('offers the other running campaign, and never the ended one', async () => {
    api.outreachCampaigns.mockResolvedValue([CAMPAIGN, SECOND])
    await refusedAfterTheEnd()
    await press(both())
    await press(both())
    await newForm()
    expect(screen.getByText(`${LAST_ENDED} Check the campaign below before you save.`)).toBeTruthy()
    expect(screen.getAllByRole('option').map(option => option.textContent)).toContain('Demo health day')
    expect(screen.queryByRole('option', { name: 'Demo health week' })).toBeNull()
  })

  it('says nothing of it while the campaign runs', async () => {
    await firstPerson()
    await press(both())
    await newForm()
    expect(document.body.textContent).not.toContain(LAST_ENDED)
    expect(await screen.findByRole('option', { name: 'Demo health week' })).toBeTruthy()
  })
})

describe('medicines and complaint from the last person', () => {
  const withMedicines = async () => {
    await firstPerson()
    fill(field(/Main complaint/), 'Headache')
    await press(rowButton('Medicines given'))
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    fill(within(region()).getByRole('textbox', { name: 'Medicine 1' }), 'Paracetamol')
    await press(both())
    await newForm()
  }
  it('are offered to the next person of a campaign that runs', async () => {
    await withMedicines()
    await register('Bola Adewale')
    expect(field(/Main complaint/).value).toBe('Headache')
    expect(document.querySelector('[data-from-last-person]')?.textContent).toContain('Paracetamol')
  })
  it('never once the campaign has ended', async () => {
    await withMedicines()
    const create = api.createOutreachCase.getMockImplementation()!
    api.createOutreachCase.mockImplementation(async (...given: unknown[]) => { const made = await create(...given); noteCampaignEnded('campaign-1'); return made })
    await register('Bola Adewale')
    expect(field(/Main complaint/).value).toBe('')
    expect(rowButton('Medicines given').textContent).toBe('Medicines givenNot done')
    expect(document.querySelector('[data-from-last-person]')).toBeNull()
  })
})

describe('beside Save, once something has ended', () => {
  const go = vi.fn()
  const next = { ref: { current: null as (() => void) | null }, held: false, go }
  const SENSITIVE = 'Sensitive tests'
  const HIV = 'HIV rapid test result'
  const open = async (phone = true, drawn = HIV) => {
    session.permissions = ['outreach.registration.read', 'outreach.registration.write', 'outreach.sensitive-test.read', 'outreach.sensitive-test.write']
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId="case-1" canWrite ageYears={40} sex="female" next={next} keepOffline={phone} keepSensitive={phone} accountId="staff-demo-1" campaignId="campaign-1" />)
    await screen.findByRole('button', { name: 'Save health checks' })
    await waitFor(() => expect(within(region(SENSITIVE)).getByLabelText(drawn)).toBeTruthy())
  }
  const saved = (values: Record<string, unknown>) => health.checks.set('case-1', { ...NULLS, ...values, caseId: 'case-1', version: 1, recordedAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z' })
  const HELD = { test: 'hiv', result: 'reactive', consented: false, consentMethod: null, guardianName: null, hivPretestCounselled: false, repeatedAfterInvalid: false, resultGivenInPerson: false,
    posttestCounselled: false, referredTo: null, testerName: null, counsellorName: null, consentNoticeVersion: null, version: 1, recordedAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z' }
  const resultHeld = (result = 'reactive') => {
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: { caseId: 'case-1', version: 1, tests: [{ ...HELD, result }] }, offers: { sensitiveTests: ['hiv'] } })
    api.saveOutreachSensitiveTests.mockRejectedValue(ended({ test: 'hiv', field: 'result' }))
  }

  it('their access: the clinical lead’s words once for both sections, read before going on, and all of it kept', async () => {
    const gone = new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' })
    api.saveOutreachScreening.mockRejectedValue(gone)
    api.saveOutreachSensitiveTests.mockRejectedValue(gone)
    await open()
    fill(field(/^Pulse/), '72')
    fill(field(HIV, SENSITIVE), 'non_reactive')
    await press(both())
    expect(foot()).toBe(`Warning: ${ACCESS_ENDED}`)
    expect(go).not.toHaveBeenCalled()
    await press(both())
    expect(go).toHaveBeenCalledWith('device', {})
  })

  it('their access, with test results alone: the same words, never only that they wait to be sent', async () => {
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' }))
    await open()
    fill(field(HIV, SENSITIVE), 'non_reactive')
    await press(save())
    expect(foot()).toBe(`Warning: ${ACCESS_ENDED}`)
  })

  it.each([['on the phone', true, REFUSED], ['on this page only', false, REFUSED_PAGE]])('the campaign, a changed test result %s: said in full', async (_where, phone, words) => {
    resultHeld()
    await open(phone)
    fill(field(HIV, SENSITIVE), 'non_reactive')
    await press(both())
    expect(foot()).toBe(`Warning: ${words}`)
    expect(go).not.toHaveBeenCalled()
  })

  it('the campaign, for both sections at once: said once beside Save', async () => {
    saved({ pulseBpm: 72 })
    health.over = true
    resultHeld()
    await open()
    fill(field(/^Pulse/), '80')
    fill(field(HIV, SENSITIVE), 'non_reactive')
    await press(save())
    expect(foot()).toBe(`Warning: ${REFUSED}`)
  })

  it('typed and not taken, on this page only: going on asks first, and never says that it is saved', async () => {
    saved({ pulseBpm: 72 })
    health.over = true
    await open(false)
    fill(field(/^Pulse/), '80')
    await press(both())
    expect(foot()).toBe(`Warning: ${REFUSED_PAGE}`)
    await press(both())
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(go).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    await press(both())
    expect(go).toHaveBeenCalledWith('stuck', { campaignEnded: true })
  })

  describe.each([['on the phone', true], ['on this page only', false]])('a warning on what was typed and not taken, %s', (_where, phone) => {
    const CONFIRM = 'Needs a confirmation test and referral.'
    const aside = () => region().querySelector('[data-not-taken]')?.textContent ?? ''
    beforeEach(() => { confirm.mockReturnValue(true) })

    it('a very high blood pressure over a saved normal one: beside what wasn’t saved, and before the next person', async () => {
      saved({ bpSystolic: 120, bpDiastolic: 80 })
      health.over = true
      await open(phone)
      fill(field(/top number/), '200')
      fill(field(/bottom number/), '125')
      await press(both())
      expect(field(/top number/).value).toBe('120')
      expect(aside()).toContain('200/125 mmHg')
      expect(aside()).toContain(`${SEE_CLINICIAN}${FINDING_TEXT.bloodPressure}`)
      await press(both())
      expect(holdText()).toContain(`${SEE_CLINICIAN}${FINDING_TEXT.bloodPressure}`)
      expect(go).not.toHaveBeenCalled()
      await press(both())
      expect(go).toHaveBeenCalledWith('stuck', { campaignEnded: true })
    })

    it('one to refer today over a saved one that only asks for a clinician: both are said, the saved one once', async () => {
      saved({ glucoseValue: 12, glucoseUnit: 'mmol/L', pulseBpm: 130 })
      health.over = true
      await open(phone)
      fill(field(/^Reading/), '25')
      await press(both())
      expect(aside()).toContain(FINDING_TEXT.glucoseHigh)
      expect(aside()).not.toContain(FINDING_TEXT.pulse)
      await press(both())
      // Both sugars have a warning: each names its reading, so it is seen which is which.
      expect(aside()).toContain(`${REFER_TODAY}Typed, not saved, 25 mmol/L: ${FINDING_TEXT.glucoseHigh}`)
      expect(holdText()).toContain(`${REFER_TODAY}Typed, not saved, 25 mmol/L: ${FINDING_TEXT.glucoseHigh}`)
      expect(holdText()).toContain(`Saved, 12 mmol/L: ${FINDING_TEXT.glucose}`)
      expect(times(FINDING_TEXT.pulse, holdText())).toBe(1)
    })

    it('a meter’s HI is written as it is, and the more urgent of the two is said first', async () => {
      saved({ glucoseMeterLimit: 'above' })
      health.over = true
      await open(phone)
      fill(field(/meter showed LO or HI/), '')
      fill(field(/^Unit/), 'mmol/L')
      fill(field(/^Reading/), '12')
      await press(both())
      await press(both())
      const [hi, twelve] = [holdText().indexOf('Saved, HI: '), holdText().indexOf('Typed, not saved, 12 mmol/L: ')]
      expect(hi).toBeGreaterThan(-1)
      expect(twelve).toBeGreaterThan(hi)
    })

    it('both blood pressures have a warning: each is named whole', async () => {
      saved({ bpSystolic: 190, bpDiastolic: 125 })
      health.over = true
      await open(phone)
      fill(field(/top number/), '200')
      await press(both())
      await press(both())
      expect(holdText()).toContain(`Saved, 190/125 mmHg: ${FINDING_TEXT.bloodPressure}`)
      expect(holdText()).toContain(`Typed, not saved, 200/125 mmHg: ${FINDING_TEXT.bloodPressure}`)
    })

    it('a normal reading over a saved one: nothing more is said', async () => {
      saved({ pulseBpm: 72 })
      health.over = true
      await open(phone)
      fill(field(/^Pulse/), '80')
      await press(both())
      expect(aside()).toContain('80 beats a minute')
      expect(aside()).not.toContain(SEE_CLINICIAN)
    })

    it('a reactive result over a saved non-reactive one: what to do stays beside it, and is said before the next person', async () => {
      resultHeld('non_reactive')
      await open(phone)
      fill(field(HIV, SENSITIVE), 'reactive')
      await press(both())
      const list = () => within(region(SENSITIVE)).getByRole('list', { name: 'What you typed, not saved' })
      await waitFor(() => expect(list().textContent).toContain('Reactive'))
      expect(list().parentElement?.textContent).toContain(CONFIRM)
      await press(both())
      expect(holdText()).toContain(CONFIRM)
      expect(go).not.toHaveBeenCalled()
      await press(both())
      expect(go).toHaveBeenCalledWith('stuck', { campaignEnded: true })
    })
  })

  it.each([
    ['the campaign', REFUSED, 'stuck', { campaignEnded: true }, () => { health.over = true }],
    ['their access', ACCESS_ENDED, 'device', {}, () => { api.saveOutreachScreening.mockRejectedValue(new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' })) }],
  ] as const)('%s, by a plain Save: the warning is in the box beside it, and "Next person" never goes past it unread', async (_what, words, left, more, end) => {
    saved({ bpSystolic: 120, bpDiastolic: 80 })
    end()
    await open()
    fill(field(/top number/), '200')
    fill(field(/bottom number/), '125')
    await press(save())
    expect(document.body.textContent).toContain(words)
    expect(holdText()).toContain(`${SEE_CLINICIAN}${FINDING_TEXT.bloodPressure}`)
    // The reason had the focus: the box is brought into view once before going on.
    await press(both())
    expect(go).not.toHaveBeenCalled()
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Before the next person' }))
    await press(both())
    expect(go).toHaveBeenCalledWith(left, more)
  })

  it('on the hospital EHR’s site: Save pressed again says once more why a result wasn’t saved', async () => {
    resultHeld('non_reactive')
    await open(false)
    fill(field(HIV, SENSITIVE), 'reactive')
    await press(save())
    expect(foot()).toContain(REFUSED_PAGE)
    await press(save())
    expect(foot()).toContain(REFUSED_PAGE)
  })

  it('opened again another day, both are still said, and held before the next person', async () => {
    saved({ bpSystolic: 120, bpDiastolic: 80 })
    health.over = true
    resultHeld('non_reactive')
    await open()
    fill(field(/top number/), '200')
    fill(field(/bottom number/), '125')
    fill(field(HIV, SENSITIVE), 'reactive')
    await press(both())
    cleanup()
    await open()
    await waitFor(() => expect(region().querySelector('[data-not-taken]')?.textContent).toContain(FINDING_TEXT.bloodPressure))
    await waitFor(() => expect(region(SENSITIVE).textContent).toContain('Needs a confirmation test and referral.'))
    await press(both())
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    expect(holdText()).toContain('Needs a confirmation test and referral.')
    expect(go).not.toHaveBeenCalled()
  })

  it('opened again another day, the saved pressure asks for a clinician too: said all the same, once', async () => {
    saved({ bpSystolic: 200, bpDiastolic: 125 })
    health.over = true
    await open()
    fill(field(/top number/), '210')
    await press(both())
    cleanup()
    await open()
    await waitFor(() => expect(region().querySelector('[data-not-taken]')).toBeTruthy())
    await press(both())
    expect(times(FINDING_TEXT.bloodPressure, holdText())).toBe(1)
  })

  it('something else typed and saved in the same press: what wasn’t taken before is said again before going on', async () => {
    saved({ bpSystolic: 120, bpDiastolic: 80 })
    health.over = true
    await open()
    fill(field(/top number/), '200')
    fill(field(/bottom number/), '125')
    await press(both())
    fill(field(/^Pulse/), '80')
    await press(both())
    expect(holdText()).toContain(FINDING_TEXT.bloodPressure)
    expect(holdText()).toContain(REFUSED)
    await press(both())
    expect(go).toHaveBeenCalledWith('stuck', { campaignEnded: true })
  })

  it('a positive pregnancy test not taken still leads what a reactive syphilis test asks for', async () => {
    const TESTS = ['syphilis', 'pregnancy']
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [], sensitiveTests: TESTS } })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: { caseId: 'case-1', version: 1, tests: [{ ...HELD, test: 'syphilis' }, { ...HELD, test: 'pregnancy', result: 'negative' }] }, offers: { sensitiveTests: TESTS } })
    api.saveOutreachSensitiveTests.mockRejectedValue(ended({ test: 'pregnancy', field: 'result' }))
    await open(true, 'Urine pregnancy test result')
    fill(field('Urine pregnancy test result', SENSITIVE), 'positive')
    await press(both())
    await press(both())
    expect(holdText()).toContain('She is pregnant: treat today')
    expect(holdText()).toContain('Refer for antenatal care.')
  })
})
