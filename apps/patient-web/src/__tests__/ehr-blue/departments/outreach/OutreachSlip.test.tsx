import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import type * as PrintPaper from '../../../../print/printPaper'
import type { PrintJob } from '../../../../print/printPaper'
import { renderDept } from '../harness'
import { OutreachCaseView } from '../../../../ehr-blue/departments/outreach/OutreachCaseView'
import { forgetUnservedHealthIdWays, MADE_BEFORE } from '../../../../ehr-blue/departments/outreach/CreateHealthId'
import {
  CHECKS_RECORDED, eventDateText, FORGOT_PASSWORD, GET_HEALTH_ID_LATER, GET_HEALTH_ID_LATER_MINOR, KEEP_SLIP, KEEP_SLIP_MINOR, NONE_HERE_MINOR, OutreachSlip,
} from '../../../../ehr-blue/departments/outreach/OutreachSlip'

/*
 * The slip a person takes home from an outreach: group, campaign, event date, who, when registered, their Health ID
 * when they have one, and the claim code only straight after "No email" made it here (or, for 15 minutes, after
 * a reload of that tab). Never a health value, and the claim code is never shown on screen again. Fictional data only.
 */

const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(['outreach.registration.read', 'outreach.registration.write'],
    { id: GROUP_ID, name: 'Demo Outreach Group', roles: ['outreach_volunteer'] })) }
})
const api = vi.hoisted(() => ({ createUnverifiedOutreachHealthId: vi.fn(), outreachScreening: vi.fn(), startOutreachHealthId: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

/** A print whose end the test decides; else it is the page's own. */
const started = vi.hoisted((): { print: null | (() => Pick<PrintJob, 'run'>) } => ({ print: null }))
vi.mock('../../../../print/printPaper', async importOriginal => {
  const real = await importOriginal<typeof PrintPaper>()
  return { ...real, startPrint: (...given: Parameters<typeof real.startPrint>) => started.print ? started.print() : real.startPrint(...given) }
})

const CAMPAIGN = { id: 'campaign-1', name: 'Demo screening day', status: 'active', services: ['registration'],
  startsAt: '2026-11-14T07:00:00.000Z', endsAt: '2026-11-14T15:00:00.000Z', rowVersion: 1 }
const ITEM = { id: 'case-1', campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName: 'Kemi Balogun', ageYears: 30, sex: 'female',
  createdAt: '2026-11-14T08:30:00.000Z', rowVersion: 1, healthId: null, hasScreening: true }
/** A screening as Outreach answers it: none of it may reach the slip. */
const SCREENING = { screening: { version: 1, systolicMmHg: 182, diastolicMmHg: 117, glucose: 14.2, glucoseUnit: 'mmol/L', weightKg: 61, heightCm: 158 } }

let setItem: ReturnType<typeof vi.spyOn>
let print: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  print = vi.fn()
  started.print = null
  vi.stubGlobal('print', print)
  api.outreachScreening.mockResolvedValue(SCREENING)
  sessionStorage.clear()
  forgetUnservedHealthIdWays()
  setItem = vi.spyOn(Storage.prototype, 'setItem')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  // Nothing is kept in the browser but a claim code just made, for this tab and 15 minutes (tabMemory.ts).
  expect(setItem.mock.calls.filter(([key]: unknown[]) => !String(key).startsWith('hid-outreach:claim:'))).toEqual([])
  expect(JSON.stringify({ ...localStorage })).not.toContain('K7Q-4MZ')
})

const slip = () => document.querySelector<HTMLElement>('[data-outreach-slip]')

async function press(button: HTMLElement) {
  await act(async () => { fireEvent.click(button) })
}

function renderCase(item: Record<string, unknown> = ITEM) {
  return renderDept(<OutreachCaseView facilityId={GROUP_ID} item={item as never} campaign={CAMPAIGN} canLink={false} canWrite group created={false}
    listError="" onBack={() => undefined} onChanged={async () => undefined} onFocusHeading={() => undefined} />)
}

describe('the outreach slip', () => {
  it('says who, where and when, with their Health ID, and no health values', () => {
    render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={{ ...ITEM, healthId: 'HID-ABC123' } as never} healthId="HID-ABC123" />)
    const text = document.body.textContent ?? ''
    for (const words of ['Demo Outreach Group', 'Demo screening day', 'Event date14 Nov 2026', 'Kemi Balogun', '30 years · Female',
      'HID-ABC123', CHECKS_RECORDED]) expect(text).toContain(words)
    expect(text).toMatch(/Registered14 Nov 2026, \d{2}:30/)
    expect(text).not.toContain(GET_HEALTH_ID_LATER)
    expect(text).not.toContain('Claim code')
    expect(text).not.toContain(KEEP_SLIP)
  })

  it('says where to get a Health ID later when they have none, and nothing of health checks when none were recorded', () => {
    render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={{ ...ITEM, hasScreening: false } as never} healthId={null} />)
    const text = document.body.textContent ?? ''
    expect(text).toContain(GET_HEALTH_ID_LATER)
    // No web address on the paper, not even a bare domain (owner, 23 Nov 2026).
    expect(text).not.toMatch(/https?:|www\.|healthidentitydirectory|\.com\b/i)
    expect(text).not.toMatch(/HID-/)
    expect(text).not.toContain(CHECKS_RECORDED)
    expect(text).not.toContain('Claim code')
  })

  it.each([0, 17])('at %i, says it is the child’s Health ID and where to show it, never a claim code', ageYears => {
    expect(KEEP_SLIP_MINOR).toBe('Keep this slip. This is the child’s Health ID. Show it at any hospital that uses Health ID.')
    // An adult's code, their age corrected since: it is not printed while they are under 18.
    const { container } = render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={{ ...ITEM, ageYears } as never} healthId="HID-UNVER1" claimCode="K7Q-4MZ" claimExpiresAt="2027-05-14T12:00:00.000Z" />)
    expect(container.textContent).toContain('HID-UNVER1')
    expect(container.textContent).toContain(KEEP_SLIP_MINOR)
    expect(container.textContent).not.toMatch(/K7Q-4MZ|code/i)
    // No web address on the paper (owner, 23 Nov 2026).
    expect(container.textContent).not.toMatch(/https?:|www\.|\.com\b/i)
  })

  it('at 18 with a Health ID and no code, says nothing of a child or a code', () => {
    const { container } = render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={{ ...ITEM, ageYears: 18 } as never} healthId="HID-UNVER1" />)
    expect(container.textContent).toContain('HID-UNVER1')
    expect(container.textContent).not.toMatch(/child|code/i)
  })

  it('without one, says a parent or guardian can ask for it at this outreach for anyone under 18 (17), and the person themselves later at 18', () => {
    expect(GET_HEALTH_ID_LATER_MINOR).toBe('A parent or guardian can ask for a Health ID for them at this outreach.')
    const minor = render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={{ ...ITEM, ageYears: 17 } as never} healthId={null} />)
    expect(minor.container.textContent).toContain(GET_HEALTH_ID_LATER_MINOR)
    expect(minor.container.textContent).not.toContain(GET_HEALTH_ID_LATER)
    minor.unmount()
    const none = render(<OutreachSlip groupName="Demo Hospital" campaign={CAMPAIGN} item={{ ...ITEM, ageYears: 17 } as never} healthId={null} noneForMinor />)
    expect(none.container.textContent).toContain(NONE_HERE_MINOR)
    expect(none.container.textContent).not.toContain(GET_HEALTH_ID_LATER_MINOR)
    none.unmount()
    const adult = render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={{ ...ITEM, ageYears: 18 } as never} healthId={null} />)
    expect(adult.container.textContent).toContain(GET_HEALTH_ID_LATER)
    expect(adult.container.textContent).not.toContain(GET_HEALTH_ID_LATER_MINOR)
  })

  it('prints the claim code only when it is passed in', () => {
    render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={ITEM as never} healthId="HID-UNVER1" claimCode="K7Q-4MZ" />)
    const text = document.body.textContent ?? ''
    expect(text).toContain('Claim code')
    expect(text).toContain('K7Q-4MZ')
    expect(text).toContain(KEEP_SLIP)
  })

  it('says how to start using a Health ID made by email: "Forgot password" with the email they gave', () => {
    expect(FORGOT_PASSWORD).toBe('To start using your Health ID, open the Health ID app, tap “Forgot password?” and use the email you gave today.')
    render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={ITEM as never} healthId="HID-ZDEMAA" byEmail />)
    expect(document.body.textContent).toContain(FORGOT_PASSWORD)
  })

  it('says nothing of "Forgot password" for a Health ID not made by email', () => {
    render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={ITEM as never} healthId="HID-UNVER1" claimCode="K7Q-4MZ" />)
    expect(document.body.textContent).not.toContain(FORGOT_PASSWORD)
  })

  it('says until when the claim code works, from claimExpiresAt', () => {
    render(<OutreachSlip groupName="Demo Outreach Group" campaign={CAMPAIGN} item={ITEM as never} healthId="HID-UNVER1" claimCode="K7Q-4MZ"
      claimExpiresAt="2027-05-14T12:00:00.000Z" />)
    expect(document.body.textContent).toContain('Keep this slip. You’ll need your Health ID and this code to start using it. The code works until 14 May 2027.')
  })

  it('writes an event over more than one day as its first and last day', () => {
    expect(eventDateText({ startsAt: '2026-11-14T07:00:00.000Z', endsAt: '2026-11-15T15:00:00.000Z' })).toBe('14 Nov 2026 to 15 Nov 2026')
    expect(eventDateText({ startsAt: '2026-11-14T07:00:00.000Z', endsAt: null })).toBe('14 Nov 2026')
    expect(eventDateText(undefined)).toBe('')
  })
})

describe('Print slip on a registration', () => {
  it('prints the slip alone from the case view, without a Health ID, and without any health value read for the page', async () => {
    renderCase()
    await press(screen.getByRole('button', { name: 'Print slip' }))
    expect(print).toHaveBeenCalledTimes(1)
    const paper = slip()!
    expect(paper.parentElement).toBe(document.body)
    expect(paper.getAttribute('aria-hidden')).toBe('true')
    expect(paper.textContent).toContain('Kemi Balogun')
    expect(paper.textContent).toContain(GET_HEALTH_ID_LATER)
    expect(paper.textContent).toContain(CHECKS_RECORDED)
    for (const value of ['182', '117', '14.2', 'mmol', '61', '158']) expect(paper.textContent).not.toContain(value)
  })

  it('prints the Health ID a registration carries', async () => {
    renderCase({ ...ITEM, healthId: 'HID-ABC123', healthIdCreatedByOutreach: true })
    await press(screen.getAllByRole('button', { name: 'Print slip' })[0]!)
    expect(slip()!.textContent).toContain('HID-ABC123')
    expect(slip()!.textContent).not.toContain('Claim code')
  })

  it('prints the claim code right after "No email", from the claim-code display, and on the slip only after a reload', async () => {
    api.createUnverifiedOutreachHealthId.mockResolvedValue({ healthId: 'HID-UNVER1', claimCode: 'K7Q-4MZ', registration: { ...ITEM, healthId: 'HID-UNVER1' } })
    const view = renderCase()
    const region = screen.getByRole('region', { name: 'Create Health ID' })
    await press(within(region).getByRole('checkbox', { name: /They want a Health ID/ }))
    await press(within(region).getByRole('radio', { name: /^No email/ }))
    await press(within(region).getByRole('button', { name: 'Create Health ID' }))
    expect(await within(region).findByText('K7Q-4MZ')).toBeTruthy()
    await press(within(region).getByRole('button', { name: 'Print slip' }))
    expect(print).toHaveBeenCalledTimes(1)
    expect(slip()!.textContent).toContain('HID-UNVER1')
    expect(slip()!.textContent).toContain('K7Q-4MZ')
    expect(slip()!.textContent).toContain(KEEP_SLIP)
    // The page's own Print slip prints the same while the view is open.
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
    expect(slip()).toBeNull()
    await press(screen.getAllByRole('button', { name: 'Print slip' })[0]!)
    expect(slip()!.textContent).toContain('K7Q-4MZ')
    // Kept for this tab only, never in localStorage or the address.
    expect(Object.keys(sessionStorage).filter(key => sessionStorage.getItem(key)?.includes('K7Q-4MZ')))
      .toEqual([`hid-outreach:claim:staff-demo-1:${GROUP_ID}:case-1`])
    expect(window.location.href).not.toContain('K7Q-4MZ')

    // A reload before it was written down (the list read again names the Health ID): the screen says it was made and
    // never shows the claim code again, and the slip still prints it.
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
    view.unmount()
    renderCase({ ...ITEM, healthId: 'HID-UNVER1' })
    const again = screen.getByRole('region', { name: 'Create Health ID' })
    expect(again.textContent).toContain(MADE_BEFORE)
    expect(again.textContent).not.toContain('K7Q-4MZ')
    expect(again.textContent).not.toContain('Claim code')
    await press(within(again).getByRole('button', { name: 'Print slip' }))
    expect(slip()!.textContent).toContain('HID-UNVER1')
    expect(slip()!.textContent).toContain('K7Q-4MZ')

    // After 15 minutes it is deleted, and the slip prints the Health ID alone.
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
    const later = Date.now() + 15 * 60 * 1000 + 1000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await press(within(again).getByRole('button', { name: 'Print slip' }))
    expect(slip()!.textContent).toContain('HID-UNVER1')
    expect(slip()!.textContent).not.toContain('K7Q-4MZ')
    expect(slip()!.textContent).not.toContain('Claim code')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('K7Q-4MZ')
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
  })

  it.each([
    ['made by email at outreach (0119)', { healthIdCreatedByOutreach: true }, true],
    ['made by email, as 0120 says', { healthIdCreatedByOutreach: true, healthIdStatus: 'verified' }, true],
    ['made with no email (0120)', { healthIdCreatedByOutreach: true, healthIdStatus: 'unclaimed' }, false],
    ['their own, linked', { healthIdCreatedByOutreach: false }, false],
  ])('prints the "Forgot password" line for a Health ID %s: %s', async (_name, fields, shown) => {
    renderCase({ ...ITEM, healthId: 'HID-ABC123', ...fields })
    await press(screen.getAllByRole('button', { name: 'Print slip' })[0]!)
    expect(slip()!.textContent?.includes(FORGOT_PASSWORD)).toBe(shown)
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
  })

  it('never prints a claim code kept for another Health ID or another account', async () => {
    sessionStorage.setItem(`hid-outreach:claim:someone-else:${GROUP_ID}:case-1`, JSON.stringify({ healthId: 'HID-UNVER1', claimCode: 'K7Q-4MZ', until: Date.now() + 60_000 }))
    renderCase({ ...ITEM, healthId: 'HID-UNVER1' })
    await press(within(screen.getByRole('region', { name: 'Create Health ID' })).getByRole('button', { name: 'Print slip' }))
    expect(slip()!.textContent).not.toContain('K7Q-4MZ')
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
  })

  it('still prints when the screening route is not served', async () => {
    api.outreachScreening.mockRejectedValue(new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }))
    renderCase({ ...ITEM, hasScreening: false })
    await press(screen.getByRole('button', { name: 'Print slip' }))
    expect(slip()!.textContent).not.toContain(CHECKS_RECORDED)
  })
})

/*
 * A claim code is answered once (0120): nothing on the case view may leave it behind. Back to list and "Register another
 * person" wait while a Health ID is being made, and after a claim code is shown until the slip is printed or the
 * volunteer says it is written down. Fictional data only.
 */
describe('leaving the case view while a Health ID is made', () => {
  const MADE = { healthId: 'HID-UNVER1', claimCode: 'K7Q-4MZ', claimExpiresAt: '2027-05-14T12:00:00.000Z', registration: { ...ITEM, healthId: 'HID-UNVER1' } }
  function renderWithWaysOut() {
    const onBack = vi.fn()
    const onNew = vi.fn()
    renderDept(<OutreachCaseView facilityId={GROUP_ID} item={ITEM as never} campaign={CAMPAIGN} canLink={false} canWrite group created={false}
      listError="" onBack={onBack} onNew={onNew} onChanged={async () => undefined} onFocusHeading={() => undefined} />)
    return { onBack, onNew }
  }
  async function createWithNoEmail() {
    const region = screen.getByRole('region', { name: 'Create Health ID' })
    await press(within(region).getByRole('checkbox', { name: /They want a Health ID/ }))
    await press(within(region).getByRole('radio', { name: /^No email/ }))
    await press(within(region).getByRole('button', { name: 'Create Health ID' }))
    return region
  }
  const backButton = () => screen.getAllByRole('button', { name: 'Back to list' })[0]!

  it('holds Back while creating, and after the claim code is shown until “I’ve written it down”', async () => {
    let answer: (value: unknown) => void = () => undefined
    api.createUnverifiedOutreachHealthId.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const { onBack, onNew } = renderWithWaysOut()
    const region = await createWithNoEmail()
    expect(backButton().getAttribute('aria-disabled')).toBe('true')
    // "Next person" says it is held too, as Back does.
    expect(screen.getByRole('button', { name: 'Next person' }).getAttribute('aria-disabled')).toBe('true')
    await press(backButton())
    await press(screen.getByRole('button', { name: 'Next person' }))
    expect(onBack).not.toHaveBeenCalled()
    expect(onNew).not.toHaveBeenCalled()
    // Closing or reloading the page asks first while the answer is awaited.
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)

    await act(async () => { answer(MADE) })
    expect(await within(region).findByText('K7Q-4MZ')).toBeTruthy()
    await press(backButton())
    await press(screen.getByRole('button', { name: 'Next person' }))
    expect(onBack).not.toHaveBeenCalled()
    expect(onNew).not.toHaveBeenCalled()

    await press(within(region).getByRole('button', { name: 'I’ve written it down' }))
    expect(backButton().getAttribute('aria-disabled')).toBeNull()
    expect(screen.getByRole('button', { name: 'Next person' }).getAttribute('aria-disabled')).toBeNull()
    await press(backButton())
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('says under the button pressed that the slip wasn’t printed, and holds Back for the claim code until it is', async () => {
    api.createUnverifiedOutreachHealthId.mockResolvedValue(MADE)
    const { onBack } = renderWithWaysOut()
    const region = await createWithNoEmail()
    await within(region).findByText('K7Q-4MZ')
    const said = () => screen.queryAllByText('Not printed. Print it again.')
    print.mockImplementation(() => { throw new Error('refused') })
    await press(within(region).getByRole('button', { name: 'Print slip' }))
    expect(said().map(line => region.contains(line))).toEqual([true])
    await press(backButton())
    expect(onBack).not.toHaveBeenCalled()
    expect(within(region).getByRole('button', { name: 'I’ve written it down' })).toBeTruthy()
    // The same from the button at the top of the page, which says it there.
    await press(screen.getAllByRole('button', { name: 'Print slip' })[0]!)
    expect(said().map(line => region.contains(line))).toEqual([false])
    await press(backButton())
    expect(onBack).not.toHaveBeenCalled()
    print.mockImplementation(() => undefined)
    await press(within(region).getByRole('button', { name: 'Print slip' }))
    expect(said()).toEqual([])
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
    await press(backButton())
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  // Two quick presses, each a PDF still being made (an iPhone): only the later one's answer counts.
  it.each([['the same button', 0], ['the one at the top of the page', 1]] as const)('holds Back again for the claim code when two slips, one after the other, weren’t printed: %s', async (_which, above) => {
    api.createUnverifiedOutreachHealthId.mockResolvedValue(MADE)
    const { onBack } = renderWithWaysOut()
    const region = await createWithNoEmail()
    await within(region).findByText('K7Q-4MZ')
    const lost: Array<() => void> = []
    started.print = () => ({ run: (_root, _done, tell) => { lost.push(() => tell?.('refused')); return () => undefined } })
    const under = within(region).getByRole('button', { name: 'Print slip' })
    await press(under)
    await press(above ? screen.getAllByRole('button', { name: 'Print slip' })[0]! : under)
    expect(lost).toHaveLength(2)
    await act(async () => { for (const lose of lost) lose() })
    expect(screen.getAllByText('Not printed. Print it again.')).toHaveLength(1)
    expect(within(region).getByRole('button', { name: 'I’ve written it down' })).toBeTruthy()
    await press(backButton())
    expect(onBack).not.toHaveBeenCalled()
  })

  it('lets Back go once the slip is printed, and the slip says until when the claim code works', async () => {
    api.createUnverifiedOutreachHealthId.mockResolvedValue(MADE)
    const { onBack } = renderWithWaysOut()
    const region = await createWithNoEmail()
    expect(await within(region).findByText('K7Q-4MZ')).toBeTruthy()
    await press(backButton())
    expect(onBack).not.toHaveBeenCalled()
    await press(within(region).getByRole('button', { name: 'Print slip' }))
    expect(slip()!.textContent).toContain('K7Q-4MZ')
    expect(slip()!.textContent).toContain('The code works until 14 May 2027.')
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
    await press(backButton())
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
