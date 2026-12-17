import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import {
  DEMO_HOSPITAL, REAL_FACILITY, REQUESTS, SESSION, facility, homeHeading, json, openStaffApp, serve, sessionAt, withFramePages,
} from './blueHarness'

/**
 * QA item 17 (hid-system #433): Identity marks each facility of the session `sealed: 'demo' | 'qa' | null`, and the staff
 * frame adds " · Test facility" after the name of a 'qa' one, wherever it names the facility: the facility switcher, the
 * header, the switcher's list and Choose workspace. Read from the served field alone: a facility with `sealed: null`, or
 * none (an Identity before #433), shows nothing new, and a demo facility keeps " · Demo facility". Every account and
 * facility here is fictional.
 */
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
beforeEach(() => { withFramePages() })
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetModules() })

const many = <T,>(answer: T, count = 8): T[] => Array.from({ length: count }, () => answer)
const OTHER_FACILITY = 'f0000000-0000-4000-8000-000000000002'
type Sealed = 'demo' | 'qa' | null | undefined

/** A facility as #433 serves it, with `sealed` left out when it is undefined (an Identity before #433). */
function at(id: string, name: string, sealed: Sealed, roles: readonly string[] = ['doctor']) {
  return { ...facility(id, name, ['identity.consent.write'], roles), ...(sealed === undefined ? {} : { sealed }) }
}

async function openHome(current: ReturnType<typeof at>, facilities: ReturnType<typeof at>[] = [current]) {
  serve({ [SESSION]: [sessionAt(current, facilities)], [REQUESTS]: many(() => json([])) })
  await openStaffApp('/provider')
  await screen.findByRole('heading', { level: 1, name: homeHeading() })
}

describe('the facility the session is at', () => {
  it('adds " · Test facility" for sealed "qa", in the switcher and the header', async () => {
    await openHome(at(REAL_FACILITY, 'QA Hospital (fictional)', 'qa'))
    expect(screen.getAllByText('Doctor · Test facility').length).toBeGreaterThan(0)
    expect(within(screen.getByRole('banner')).getByText('QA Hospital (fictional) · Test facility')).toBeDefined()
    expect(screen.queryByText(/Demo facility/)).toBeNull()
  })

  it.each([['null', null], ['left out', undefined]] as const)('adds nothing when sealed is %s', async (_, sealed) => {
    await openHome(at(REAL_FACILITY, 'Riverside Teaching Hospital (fictional)', sealed))
    expect(screen.getAllByText('Doctor').length).toBeGreaterThan(0)
    expect(within(screen.getByRole('banner')).getByText('Riverside Teaching Hospital (fictional)')).toBeDefined()
    expect(document.body.textContent).not.toMatch(/Test facility/)
  })

  it('keeps " · Demo facility" for sealed "demo", and says nothing of a test facility', async () => {
    await openHome(at(DEMO_HOSPITAL, 'Demo Hospital', 'demo'))
    expect(screen.getAllByText('Doctor · Demo facility').length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toMatch(/Test facility/)
  })
})

describe('the facilities to switch to', () => {
  it('names only the "qa" one as a test facility in the switcher\'s list', async () => {
    const real = at(REAL_FACILITY, 'Riverside Teaching Hospital (fictional)', null)
    const qa = at(OTHER_FACILITY, 'QA Laboratory (fictional)', 'qa', ['lab_scientist'])
    await openHome(real, [real, qa])
    fireEvent.click(screen.getByRole('button', { name: /^Riverside Teaching Hospital \(fictional\)/ }))
    expect(screen.getByRole('button', { name: 'QA Laboratory (fictional) · Test facility' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Riverside Teaching Hospital (fictional)' })).toBeDefined()
  })

  it('names only the "qa" one as a test facility on Choose workspace', async () => {
    const real = at(REAL_FACILITY, 'Riverside Teaching Hospital (fictional)', undefined)
    const qa = at(OTHER_FACILITY, 'QA Laboratory (fictional)', 'qa', ['lab_scientist'])
    await openHome(real, [real, qa])
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', { name: 'Choose workspace' }))
    await screen.findByRole('heading', { level: 1, name: 'Switch facility' })
    expect(screen.getByRole('radio', { name: /^QA Laboratory \(fictional\) · Test facility/ })).toBeDefined()
    const riverside = screen.getByRole('radio', { name: /^Riverside Teaching Hospital \(fictional\)/ }).closest('label') as HTMLElement
    expect(riverside.textContent).not.toMatch(/Test facility/)
  })
})

describe('the workspace for facilities not on the blue EHR', () => {
  it('names the "qa" facility as a test facility in "Working at", and the real one as before', async () => {
    vi.doMock('../../../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: false }))
    const real = at(REAL_FACILITY, 'Riverside Teaching Hospital (fictional)', null)
    const qa = at(OTHER_FACILITY, 'QA Laboratory (fictional)', 'qa', ['lab_scientist'])
    serve({ [SESSION]: [sessionAt(real, [real, qa])], [REQUESTS]: many(() => json([])) })
    await openStaffApp('/provider')
    const select = await screen.findByLabelText('Working at')
    const options = within(select).getAllByRole('option').map(option => option.textContent)
    expect(options).toEqual(['Riverside Teaching Hospital (fictional)', 'QA Laboratory (fictional) · Test facility'])
  })

  it('names only the "qa" one as a test facility in "Where are you working?"', async () => {
    vi.doMock('../../../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: false }))
    const real = at(REAL_FACILITY, 'Riverside Teaching Hospital (fictional)', null)
    const qa = at(OTHER_FACILITY, 'QA Laboratory (fictional)', 'qa', ['lab_scientist'])
    serve({ [SESSION]: [sessionAt(real, [real, qa], 'default')], [REQUESTS]: many(() => json([])) })
    await openStaffApp('/provider')
    await screen.findByRole('heading', { level: 1, name: 'Where are you working?' })
    expect(screen.getByRole('radio', { name: 'QA Laboratory (fictional) · Test facility' })).toBeDefined()
    expect(screen.getByRole('radio', { name: 'Riverside Teaching Hospital (fictional)' })).toBeDefined()
  })
})
