import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import type { FacilitySettings } from '../../../../staff/api'
import { FacilityProfile } from '../../../../ehr-blue/departments/facility/FacilityProfile'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'

/**
 * One-person lab on the Facility profile (owner decision 33.3, hid-system 0187): the facility administrator reads the
 * switch and turns it on or off with a typed reason of 10 to 500 characters, confirmed. Offered only to holders of
 * organization.manage, and only where Identity answers the read: a 404 (an image before 0187) shows nothing.
 */
const session = vi.hoisted(() => ({ facility: undefined as unknown }))
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility as FakeFacility | undefined) }
})
const api = vi.hoisted(() => ({ facilitySettings: vi.fn(), setOnePersonLab: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const EXPLAINED = 'When it’s on, the scientist who entered a result can check it themselves, with a reason. Every self-check is recorded.'
const ADMIN = ['organization.manage', 'workforce.manage', 'audit.read']
const off = { onePersonLab: { enabled: false, changedAt: null, changedByName: null, reason: null } }
const on = { onePersonLab: { enabled: true, changedAt: '2026-11-03T10:00:00.000Z', changedByName: 'Ada Admin', reason: 'Only one scientist works here' } }
const problem = (status: number, code: string) => new HidApiError(status, 'Service words that are never shown', { code })

const section = () => screen.getByRole('heading', { level: 2, name: 'One-person lab' }).closest('section') as HTMLElement

async function opened() {
  renderDept(<FacilityProfile />)
  await screen.findByRole('heading', { level: 2, name: 'One-person lab' })
  return section()
}

/** Opens the reason form, types `reason` and asks to change it. */
async function ask(card: HTMLElement, turn: 'Turn on' | 'Turn off', reason: string) {
  fireEvent.click(within(card).getByRole('button', { name: turn }))
  const form = within(card).getByRole('form', { name: `${turn} one-person lab` })
  fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: reason } })
  fireEvent.click(within(form).getByRole('button', { name: turn }))
  return form
}

beforeEach(() => {
  vi.clearAllMocks()
  session.facility = fakeFacility(ADMIN, { id: DEMO_LABORATORY_ID, name: 'Demo Laboratory', roles: ['org_admin'] })
})
afterEach(() => { vi.unstubAllEnvs() })

describe('One-person lab on the Facility profile', () => {
  it('shows nothing and reads nothing without organization.manage', () => {
    session.facility = fakeFacility(['lab.work-item.read'], { id: DEMO_LABORATORY_ID, name: 'Demo Laboratory' })
    renderDept(<FacilityProfile />)
    expect(screen.queryByRole('heading', { name: 'One-person lab' })).toBeNull()
    expect(api.facilitySettings).not.toHaveBeenCalled()
  })

  it('shows nothing when Identity has no such read (404, an image before 0187)', async () => {
    api.facilitySettings.mockRejectedValue(problem(404, 'API_ROUTE_NOT_FOUND'))
    renderDept(<FacilityProfile />)
    await waitFor(() => expect(api.facilitySettings).toHaveBeenCalledWith(DEMO_LABORATORY_ID))
    await act(async () => {})
    expect(screen.queryByRole('heading', { name: 'One-person lab' })).toBeNull()
    expect(document.body.textContent).not.toContain('API_ROUTE_NOT_FOUND')
  })

  it.each([
    ['no such setting', {}], ['nothing in it', { onePersonLab: {} }], ['an empty one', { onePersonLab: null }], ['nothing at all', null],
  ])('shows nothing when Identity answers with %s', async (_, answer) => {
    api.facilitySettings.mockResolvedValue(answer)
    renderDept(<FacilityProfile />)
    await waitFor(() => expect(api.facilitySettings).toHaveBeenCalled())
    await act(async () => {})
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'One-person lab' })).toBeNull()
  })

  it.each([
    ['the service is down', problem(503, 'UPSTREAM_UNAVAILABLE'), 'The one-person lab setting could not be loaded. Try again later.'],
    ['there is no connection', problem(0, 'NETWORK_ERROR'), 'Couldn’t reach Health ID. Check the connection and try again.'],
  ])('says it could not be loaded when %s, and not whether it is on', async (_, refusal, said) => {
    api.facilitySettings.mockRejectedValue(refusal)
    const card = await opened()
    expect(within(card).getByRole('alert').textContent).toBe(said)
    expect(card.textContent).not.toMatch(/One-person lab: |Turn o/)
  })

  it('says it is off and has never been changed, with what it does', async () => {
    api.facilitySettings.mockResolvedValue(off)
    const card = await opened()
    expect(within(card).getByText('One-person lab: Off')).toBeTruthy()
    expect(within(card).getByText(EXPLAINED)).toBeTruthy()
    expect(within(card).getByText('Never changed. It is off until the facility administrator turns it on.')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Turn on' })).toBeTruthy()
  })

  it('says it is on, who changed it, when and why', async () => {
    api.facilitySettings.mockResolvedValue(on)
    const card = await opened()
    expect(within(card).getByText('One-person lab: On')).toBeTruthy()
    expect(within(card).getByText(/ by Ada Admin$/)).toBeTruthy()
    expect(within(card).getByText('Only one scientist works here')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Turn off' })).toBeTruthy()
  })

  it('needs a reason of 10 to 500 characters, then a confirm, before it turns it on', async () => {
    api.facilitySettings.mockResolvedValueOnce(off).mockResolvedValue(on)
    api.setOnePersonLab.mockResolvedValue({ enabled: true, changedAt: '2026-11-03T10:00:00.000Z', settingId: 'setting-1' })
    const card = await opened()
    const form = await ask(card, 'Turn on', '  short  ')
    const reason = within(form).getByRole('textbox', { name: 'Reason' })
    await waitFor(() => expect(reason.getAttribute('aria-invalid')).toBe('true'))
    expect(within(form).getByText('Enter a reason of 10 to 500 characters.')).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    fireEvent.change(reason, { target: { value: ' Only one scientist works here ' } })
    expect(within(form).getByText('29 of 500 characters; at least 10.')).toBeTruthy()
    fireEvent.click(within(form).getByRole('button', { name: 'Turn on' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn on one-person lab?' })
    expect(api.setOnePersonLab).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' })) })
    expect(api.setOnePersonLab).toHaveBeenCalledWith(DEMO_LABORATORY_ID, true, 'Only one scientist works here')
    expect(await within(section()).findByText('One-person lab is now on.')).toBeTruthy()
    expect(await within(section()).findByText('One-person lab: On')).toBeTruthy()
    expect(api.facilitySettings).toHaveBeenCalledTimes(2)
  })

  it('turns it off the same way', async () => {
    api.facilitySettings.mockResolvedValue(on)
    api.setOnePersonLab.mockResolvedValue({ enabled: false, changedAt: '2026-11-03T11:00:00.000Z', settingId: 'setting-2' })
    const card = await opened()
    await ask(card, 'Turn off', 'A second scientist has joined')
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn off one-person lab?' })
    // Results that wait for release change hands with it, corrections among them: said before it is done.
    expect(document.getElementById(dialog.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Every lab result will again need a second person to check it. '
      + 'A result already checked by the person who entered it, and not released, will then need someone else to release it. '
      + 'Clinicians keep reading the earlier value of a result until its correction is released, so release waiting corrections first. '
      + 'Your reason is recorded with the change.')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' })) })
    expect(api.setOnePersonLab).toHaveBeenCalledWith(DEMO_LABORATORY_ID, false, 'A second scientist has joined')
    expect(await within(section()).findByText('One-person lab is now off.')).toBeTruthy()
  })

  it.each([
    ['PERMISSION_DENIED', 403, 'Only the facility administrator can change this.'],
    ['FACILITY_SETTING_PERMISSION_DENIED', 403, 'Only the facility administrator can change this.'],
    ['FACILITY_SETTING_UNCHANGED', 409, 'One-person lab is already set that way.'],
    ['FACILITY_SETTINGS_UNAVAILABLE', 503, 'Facility settings are unavailable; try again later.'],
    ['FACILITY_SETTING_INVALID', 400, 'The setting could not be read; try again.'],
    ['SOMETHING_ELSE', 422, 'One-person lab could not be changed. Try again.'],
  ])('says a refused switch (%s) in plain words', async (code, status, said) => {
    api.facilitySettings.mockResolvedValue(off)
    api.setOnePersonLab.mockRejectedValue(problem(status, code))
    const card = await opened()
    await ask(card, 'Turn on', 'Only one scientist works here')
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn on one-person lab?' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' })) })
    expect(await within(section()).findByRole('alert')).toHaveProperty('textContent', said)
    expect(document.body.textContent).not.toContain('Service words that are never shown')
    expect(document.body.textContent).not.toContain(code)
  })

  it.each([
    ['VALIDATION_FAILED', 'Check the reason (10 to 500 characters) and try again.'],
    ['FACILITY_SETTING_REASON_INVALID', 'Enter a reason of 10 to 500 characters.'],
  ])('says a refused reason (%s) at the reason', async (code, said) => {
    api.facilitySettings.mockResolvedValue(off)
    api.setOnePersonLab.mockRejectedValue(problem(400, code))
    const card = await opened()
    const form = await ask(card, 'Turn on', 'Only one scientist works here')
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn on one-person lab?' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' })) })
    const reason = within(form).getByRole('textbox', { name: 'Reason' })
    await waitFor(() => expect(reason.getAttribute('aria-invalid')).toBe('true'))
    expect(within(form).getByText(said)).toBeTruthy()
    expect(document.body.textContent).not.toContain(code)
  })

  it('says a refused read in plain words, and reads again on Try again', async () => {
    api.facilitySettings.mockRejectedValueOnce(problem(503, 'FACILITY_SETTINGS_UNAVAILABLE')).mockResolvedValue(off)
    const card = await opened()
    expect(within(card).getByRole('alert').textContent).toBe('Facility settings are unavailable; try again later.')
    const again = within(card).getByRole('button', { name: 'Try again' })
    again.focus()
    fireEvent.click(again)
    // The section is the switch once read; its heading stays where it was.
    expect(await screen.findByText('One-person lab: Off')).toBeTruthy()
    // The focus goes on to what can be done there, and isn't lost with Try again.
    await waitFor(() => expect(document.activeElement).toBe(within(section()).getByRole('button', { name: 'Turn on' })))
    expect(within(section()).queryByRole('alert')).toBeNull()
    expect(api.facilitySettings).toHaveBeenCalledTimes(2)
  })

  describe('a change with no clear answer', () => {
    const READING = 'Health ID did not confirm the change. Reading the setting again…'
    const UNKNOWN = 'Health ID did not confirm the change, so it isn’t known whether one-person lab is on or off.'
    const REASON = 'Only one scientist works here'
    async function turnOn(refusal: unknown) {
      api.facilitySettings.mockResolvedValueOnce(off)
      api.setOnePersonLab.mockRejectedValueOnce(refusal)
      const card = await opened()
      await ask(card, 'Turn on', REASON)
      const dialog = await screen.findByRole('alertdialog', { name: 'Turn on one-person lab?' })
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' })) })
      return card
    }

    it('says neither that it worked nor that it failed while the setting is read again, then what it is', async () => {
      let answer: (value: unknown) => void = () => undefined
      api.facilitySettings.mockResolvedValueOnce(off).mockReturnValue(new Promise(resolve => { answer = resolve }))
      api.setOnePersonLab.mockRejectedValueOnce(problem(0, 'NETWORK_ERROR'))
      const card = await opened()
      await ask(card, 'Turn on', REASON)
      const dialog = await screen.findByRole('alertdialog', { name: 'Turn on one-person lab?' })
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' })) })
      expect(within(card).getByText(READING)).toBeTruthy()
      expect(within(card).queryByRole('alert')).toBeNull()
      expect(card.textContent).not.toMatch(/One-person lab: O|could not be changed|is now/)
      // Not sent twice while it isn't known.
      fireEvent.click(within(card).getByRole('button', { name: 'Turn on' }))
      expect(screen.queryByRole('alertdialog')).toBeNull()
      await act(async () => { answer(on) })
      expect(within(section()).getByText('One-person lab is now on.')).toBeTruthy()
      expect(within(section()).getByText('One-person lab: On')).toBeTruthy()
      expect(within(section()).queryByText(READING)).toBeNull()
      // The form that asked to turn it on is gone, and none opens by itself to turn it off.
      expect(within(section()).queryByRole('form')).toBeNull()
      expect(api.setOnePersonLab).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['no connection', problem(0, 'NETWORK_ERROR')], ['a server error', problem(500, 'INTERNAL_ERROR')], ['an answer that can’t be read', new TypeError('x')],
    ])('says it is still off once it reads so (%s), with the reason kept for the next press', async (_, refusal) => {
      api.facilitySettings.mockResolvedValue(off)
      const card = await turnOn(refusal)
      expect((await within(card).findByRole('alert')).textContent).toBe('Health ID did not confirm the change, and one-person lab is still off. Try again.')
      expect(within(card).getByText('One-person lab: Off')).toBeTruthy()
      expect((within(card).getByRole('textbox', { name: 'Reason' }) as HTMLTextAreaElement).value).toBe(REASON)
      expect(api.facilitySettings).toHaveBeenCalledTimes(2)
      api.setOnePersonLab.mockResolvedValue({ enabled: true, changedAt: '2026-11-03T10:00:00.000Z', settingId: 'setting-1' })
      api.facilitySettings.mockResolvedValue(on)
      fireEvent.click(within(card).getByRole('button', { name: 'Turn on' }))
      const dialog = await screen.findByRole('alertdialog', { name: 'Turn on one-person lab?' })
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' })) })
      expect(await within(section()).findByText('One-person lab is now on.')).toBeTruthy()
      expect(within(section()).queryByRole('alert')).toBeNull()
    })

    it('says that it isn’t known when the setting can’t be read again, until it is', async () => {
      api.facilitySettings.mockResolvedValueOnce(off).mockRejectedValueOnce(problem(503, 'UPSTREAM_UNAVAILABLE'))
      api.setOnePersonLab.mockRejectedValueOnce(problem(503, 'UPSTREAM_UNAVAILABLE'))
      const card = await opened()
      await ask(card, 'Turn on', REASON)
      const dialog = await screen.findByRole('alertdialog', { name: 'Turn on one-person lab?' })
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' })) })
      expect((await within(card).findByRole('alert')).textContent).toBe(UNKNOWN)
      expect(card.textContent).not.toMatch(/One-person lab: O|still o|is now/)
      expect(within(card).queryByRole('button', { name: /^Turn/ })).toBeNull()
      let answer!: (value: FacilitySettings) => void
      api.facilitySettings.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
      const again = within(card).getByRole('button', { name: 'Try again' })
      again.focus()
      await act(async () => { fireEvent.click(again) })
      // While it reads the button stays, busy and with the focus, and a second press does nothing.
      expect(document.activeElement).toBe(within(section()).getByRole('button', { name: 'Try again' }))
      expect(again.getAttribute('aria-busy')).toBe('true')
      expect(within(section()).getByText(READING)).toBeTruthy()
      const reads = api.facilitySettings.mock.calls.length
      fireEvent.click(again)
      expect(api.facilitySettings).toHaveBeenCalledTimes(reads)
      await act(async () => { answer(on) })
      expect(await within(section()).findByText('One-person lab: On')).toBeTruthy()
      expect(document.activeElement).toBe(within(section()).getByRole('button', { name: 'Turn off' }))
      expect(within(section()).getByText('One-person lab is now on.')).toBeTruthy()
      expect(within(section()).queryByText(UNKNOWN)).toBeNull()
    })
  })

  it('does not show the setting as it was when it can’t be read after a change that was saved', async () => {
    api.facilitySettings.mockResolvedValueOnce(off).mockRejectedValue(problem(503, 'UPSTREAM_UNAVAILABLE'))
    api.setOnePersonLab.mockResolvedValue({ enabled: true, changedAt: '2026-11-03T10:00:00.000Z', settingId: 'setting-1' })
    const card = await opened()
    await ask(card, 'Turn on', 'Only one scientist works here')
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn on one-person lab?' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' })) })
    expect(await within(card).findByText('One-person lab is now on.')).toBeTruthy()
    expect((await within(card).findByRole('alert')).textContent).toBe('The one-person lab setting could not be loaded. Try again later.')
    expect(within(card).queryByText('One-person lab: Off')).toBeNull()
    // Read again and refused again, Try again keeps the focus.
    const again = within(card).getByRole('button', { name: 'Try again' })
    again.focus()
    await act(async () => { fireEvent.click(again) })
    expect(document.activeElement).toBe(within(section()).getByRole('button', { name: 'Try again' }))
    expect(within(section()).getByRole('alert')).toBeTruthy()
  })
})
