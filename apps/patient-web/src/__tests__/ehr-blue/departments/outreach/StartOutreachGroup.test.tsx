import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import { StartOutreachGroup } from '../../../../ehr-blue/departments/outreach/StartOutreachGroup'

/*
 * "Start an outreach group" (owner decision 5 of 11 November 2026): a hospital worker's login starts its own outreach
 * group, becomes its organiser and keeps its hospital roles, then opens the new group. Fictional data only.
 */
const staff = vi.hoisted(() => ({ selectFacility: vi.fn(), refresh: vi.fn(), products: undefined as readonly string[] | undefined }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => {
    const context = staffContext(fakeFacility(['ehr.encounter.read'], { name: 'Demo Hospital', roles: ['doctor'] }))
    // actor.products as Identity sends it from Q97 on; none from an Identity before it.
    const actor = { ...context.state.session.actor, ...(staff.products ? { products: staff.products } : {}) }
    return { ...context, state: { ...context.state, session: { ...context.state.session, actor } },
      selectFacility: staff.selectFacility, refresh: staff.refresh }
  } }
})
const api = vi.hoisted(() => ({ outreachGroupAvailability: vi.fn(), startOutreachGroup: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const NEW_GROUP = '0e7c0000-0000-4000-8000-000000000003'

beforeEach(() => {
  vi.clearAllMocks()
  staff.products = undefined
  api.outreachGroupAvailability.mockResolvedValue({ open: true, termsVersion: '2026-11-01' })
  api.startOutreachGroup.mockResolvedValue({ started: true, organizationId: 'org-3', facilityId: NEW_GROUP, membershipId: 'm-3', organiserStatus: 'active',
    label: 'Unverified organiser' })
  staff.refresh.mockResolvedValue(undefined)
  staff.selectFacility.mockResolvedValue(true)
})

afterEach(() => { vi.unstubAllGlobals() })

function open() {
  return render(<MemoryRouter initialEntries={['/provider/start-outreach-group']}><Routes>
    <Route path="/provider/start-outreach-group" element={<StartOutreachGroup />} />
    <Route path="/provider/outreach" element={<h1>Outreach</h1>} />
  </Routes></MemoryRouter>)
}
async function press(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}

describe('Start an outreach group', () => {
  it('starts the group with the same login, accepting the terms, then opens it', async () => {
    open()
    fireEvent.change(await screen.findByRole('textbox', { name: /Group name/ }), { target: { value: 'Yaba Health Volunteers' } })
    fireEvent.change(screen.getByRole('textbox', { name: /Phone number/ }), { target: { value: '08012345678' } })
    await press('Start my outreach group')
    expect(screen.getByText('Tick the box to accept the organiser terms.')).toBeTruthy()
    expect(api.startOutreachGroup).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: /accept the organiser terms/ }))
    await press('Start my outreach group')
    expect(api.startOutreachGroup).toHaveBeenCalledWith({ groupName: 'Yaba Health Volunteers', kind: 'group', phone: '08012345678',
      termsVersion: '2026-11-14', acceptTerms: true })
    await waitFor(() => expect(staff.selectFacility).toHaveBeenCalledWith(NEW_GROUP))
    expect(await screen.findByRole('heading', { level: 1, name: 'Outreach' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/limit|₦|price/i)
  })

  async function startWith(refusal: HidApiError) {
    api.startOutreachGroup.mockRejectedValue(refusal)
    open()
    fireEvent.change(await screen.findByRole('textbox', { name: /Group name/ }), { target: { value: 'Yaba Health Volunteers' } })
    fireEvent.change(screen.getByRole('textbox', { name: /Phone number/ }), { target: { value: '08012345678' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /accept the organiser terms/ }))
    await press('Start my outreach group')
  }

  it('asks for a reload when the terms changed (409 OUTREACH_ORGANISER_TERMS_REQUIRED), not to tick the box again', async () => {
    await startWith(new HidApiError(409, 'x', { code: 'OUTREACH_ORGANISER_TERMS_REQUIRED' }))
    expect(await screen.findByText('The organiser terms have changed. Reload the page to read the new terms.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('Tick the box')
  })

  it('tells a patient’s login it can’t run a group, not to try again later', async () => {
    await startWith(new HidApiError(409, 'x', { code: 'OUTREACH_ORGANISER_PATIENT_LOGIN' }))
    expect(await screen.findByText('This email is a patient’s Health ID login. It can’t run or help an outreach group yet. Use a different email.')).toBeTruthy()
  })

  // QA inventory, class A: hid-system 0123 G8q refuses a test login's group named other than "QA ..." with 400
  // OUTREACH_ORGANISER_SIGNUP_INVALID, as it does a malformed detail.
  it('says a refused detail (400 OUTREACH_ORGANISER_SIGNUP_INVALID) in this form’s own words, with no code', async () => {
    await startWith(new HidApiError(400, 'x', { code: 'OUTREACH_ORGANISER_SIGNUP_INVALID' }))
    expect(await screen.findByText('Some of these details can’t be used. Check the group name, phone number and CAC or IT '
      + 'number, then try again.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/OUTREACH_|Please try again/)
  })

  it('says under the group name how a test login’s group is named', async () => {
    open()
    const name = await screen.findByRole('textbox', { name: /Group name/ })
    const hint = document.getElementById(name.getAttribute('aria-describedby')?.split(' ')[0] ?? '')
    expect(hint?.textContent).toBe('As people will know you, for example “Ajegunle Health Volunteers”. Not your hospital’s name. '
      + 'With a Health ID test login, start the name with “QA ”, for example “QA Ajegunle Health Volunteers”.')
  })

  it('says when the login already runs a group, in plain words', async () => {
    api.startOutreachGroup.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_ORGANISER_ALREADY_RUNNING' }))
    open()
    fireEvent.change(await screen.findByRole('textbox', { name: /Group name/ }), { target: { value: 'Yaba Health Volunteers' } })
    fireEvent.change(screen.getByRole('textbox', { name: /Phone number/ }), { target: { value: '08012345678' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /accept the organiser terms/ }))
    await press('Start my outreach group')
    expect(await screen.findByText('Your login already runs an outreach group. Switch to it from Switch facility.')).toBeTruthy()
  })

  it('shows no form and sends nothing when Identity accepts newer terms than this page shows', async () => {
    api.outreachGroupAvailability.mockResolvedValue({ open: true, termsVersion: '2026-12-01' })
    open()
    expect(await screen.findByText('The organiser terms have changed. Reload the page to read the new terms.')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Start my outreach group' })).toBeNull()
    expect(api.startOutreachGroup).not.toHaveBeenCalled()
  })

  it('offers nothing to send while it is not open', async () => {
    api.outreachGroupAvailability.mockResolvedValue({ open: false })
    open()
    expect(await screen.findByText('Signing up to run outreach isn’t open at the moment. Please try again later.')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  // Q88 (17 Nov 2026): ehr.'s session keeps only the facilities that fit the EHR, so a group started there could never
  // be opened there (its organiser membership fits outreach. alone). The page points to Health ID Outreach instead.
  it.each(['ehr.healthidentitydirectory.com', 'lab.staging.healthidentitydirectory.com'])(
    'on %s offers no form, sends nothing, and points to Health ID Outreach', async (hostname) => {
      vi.stubGlobal('location', { ...window.location, hostname })
      open()
      const link = await screen.findByRole('link', { name: 'Go to Health ID Outreach' })
      expect(link.getAttribute('href')).toBe(`https://outreach.${hostname.replace(/^[a-z]+\./, '')}/provider/start-outreach-group`)
      expect(screen.getByText(/Sign in there with the same login to start yours/)).toBeTruthy()
      expect(document.body.textContent).not.toContain('Switch facility')
      expect(screen.queryByRole('textbox')).toBeNull()
      expect(api.outreachGroupAvailability).not.toHaveBeenCalled()
      expect(api.startOutreachGroup).not.toHaveBeenCalled()
      expect(staff.selectFacility).not.toHaveBeenCalled()
    })

  // Q97: each staff site for its own job. A doctor's login is refused on Health ID Outreach, so nothing links there; the
  // same login can still start its own group (decision 5): the form runs on Health ID EHR, and the group opens on Outreach.
  it('on ehr., for a login that cannot open Health ID Outreach, runs the form there and points to Outreach once started', async () => {
    staff.products = ['ehr', 'migrate']
    // The session read again after the start lists Health ID Outreach, the new group's site.
    staff.refresh.mockImplementation(async () => { staff.products = ['ehr', 'migrate', 'outreach'] })
    vi.stubGlobal('location', { ...window.location, hostname: 'ehr.healthidentitydirectory.com' })
    open()
    fireEvent.change(await screen.findByRole('textbox', { name: /Group name/ }), { target: { value: 'Yaba Health Volunteers' } })
    expect(screen.getByText(/the group runs on Health ID Outreach/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Switch facility')
    expect(api.outreachGroupAvailability).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByRole('textbox', { name: /Phone number/ }), { target: { value: '08012345678' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /accept the organiser terms/ }))
    await press('Start my outreach group')
    expect(api.startOutreachGroup).toHaveBeenCalledTimes(1)
    expect(staff.refresh).toHaveBeenCalledTimes(1)
    // The group's membership fits Health ID Outreach only: it is not chosen here.
    expect(staff.selectFacility).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: 'Your outreach group is ready' })).toBeTruthy()
    expect(screen.getByText(/Sign in there with this\s+same login to open Yaba Health Volunteers/)).toBeTruthy()
    const link = screen.getByRole('link', { name: 'Go to Health ID Outreach' })
    expect(link.getAttribute('href')).toBe('https://outreach.healthidentitydirectory.com/')
    expect(document.body.textContent).not.toContain('Switch facility')
    expect(document.body.textContent).not.toMatch(/unverified/i)
  })

  it('on lab., for a login that cannot open Health ID Outreach, says so and links nowhere', async () => {
    staff.products = ['lab']
    vi.stubGlobal('location', { ...window.location, hostname: 'lab.healthidentitydirectory.com' })
    open()
    expect(await screen.findByText(/this login isn’t set up for Health ID Outreach/)).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
    expect(document.body.textContent).not.toMatch(/unverified/i)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(api.outreachGroupAvailability).not.toHaveBeenCalled()
    expect(api.startOutreachGroup).not.toHaveBeenCalled()
  })

  it('on ehr., for a login that can open Health ID Outreach, still points there', async () => {
    staff.products = ['ehr', 'lab', 'pharmacy', 'migrate', 'outreach']
    vi.stubGlobal('location', { ...window.location, hostname: 'ehr.healthidentitydirectory.com' })
    open()
    const link = await screen.findByRole('link', { name: 'Go to Health ID Outreach' })
    expect(link.getAttribute('href')).toBe('https://outreach.healthidentitydirectory.com/provider/start-outreach-group')
  })

  it('on outreach. runs the form as before', async () => {
    vi.stubGlobal('location', { ...window.location, hostname: 'outreach.healthidentitydirectory.com' })
    open()
    expect(await screen.findByRole('textbox', { name: /Group name/ })).toBeTruthy()
    expect(api.outreachGroupAvailability).toHaveBeenCalledTimes(1)
  })
})
