import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chart } from '../../../ehr-blue/clinical/parts/chart'

/**
 * A prescription printed with the patient's allergies under the real session (staff/App.tsx, staff/api.ts): in Safari the
 * paper's own tab puts the page out of view, which locks it, and a page out of view sends nothing. Every person and value
 * here is fictional.
 */
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
const paperPdf = vi.hoisted(() => vi.fn<(root: Element) => Promise<Blob>>())
vi.mock('../../../print/paperPdf', () => ({ paperPdf }))

const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15'
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const HOSPITAL = { id: 'facility-1', membershipId: 'membership-1', organizationId: 'org-1', name: 'Demo Hospital', roles: ['clinician'],
  permissions: ['ehr.note.read', 'ehr.prescription.read'], isPrimary: true }
const chart = { facilityId: 'facility-1', patientId: 'patient-1', purpose: 'direct-care', can: () => true } as unknown as Chart
const PENICILLIN = { recorded: [{ id: 'al-1', substance: 'Penicillin', category: 'medicine', reaction: 'Anaphylaxis', severity: 'severe', status: 'active', rowVersion: 1,
  createdAt: '2026-10-01T08:00:00.000Z' }], patientReported: { allergies: null, updatedAt: null } }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const session = () => json({ actor: { kind: 'staff', id: 'staff-1', email: 'ada@example.test', displayName: 'Ada Clinician', roles: ['clinician'], permissions: [],
  facilities: [HOSPITAL], facility: HOSPITAL }, expiresAt: '2026-12-31T12:00:00.000Z', facilitySelection: 'selected' })
const lapsed = () => new Response(JSON.stringify({ type: 'about:blank', title: 'x', status: 401, code: 'AUTHENTICATION_REQUIRED', detail: 'x' }),
  { status: 401, headers: { 'Content-Type': 'application/problem+json' } })

const ALLERGIES = 'GET /api/v1/ehr/patients/patient-1/allergies'
/** What was sent, and the answers still to come for the allergies. */
let sent: string[]
let allergies: Array<() => Response>
let hold: Promise<void> | null
let answerWith: typeof fetch
class TabChannel extends EventTarget {
  constructor(readonly name: string) { super() }
  postMessage() { /* no other tab hears this one */ }
  close() { /* nothing to close */ }
}

function look(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.resetModules()
  sent = []
  allergies = [() => json(PENICILLIN)]
  hold = null
  answerWith = (async (url: string | URL | Request, init?: RequestInit) => {
    const route = `${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`
    sent.push(route)
    if (route === ALLERGIES) {
      const next = allergies.shift() ?? (() => json(PENICILLIN))
      if (hold) await hold
      return next()
    }
    return route === 'GET /api/v1/auth/session' || route === 'POST /api/v1/auth/refresh' ? session() : json({ code: 'UNEXPECTED_REQUEST', detail: route }, 418)
  }) as typeof fetch
  vi.stubGlobal('BroadcastChannel', TabChannel)
  vi.stubGlobal('fetch', ((...args: Parameters<typeof fetch>) => answerWith(...args)) as typeof fetch)
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:https://ehr.example.test/5d4c3b2a'), revokeObjectURL: vi.fn() }))
  paperPdf.mockReset()
})
afterEach(() => {
  look('visible')
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The page with Print on it, signed in, in this browser. "A part": a part of the paper is being read, until pressed again. */
async function open(userAgent: string) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  const tab = { document: document.implementation.createHTMLDocument(''), location: { replace: vi.fn() }, close: vi.fn(), closed: false, opener: {} as unknown }
  // The new tab comes to the front at once.
  vi.spyOn(window, 'open').mockImplementation(() => { setTimeout(() => look('hidden')); return tab as unknown as Window })
  const [{ StaffProvider }, { usePapers }, { useState }, { PrescriptionPaper }] = await Promise.all([import('../../../staff/App'), import('../../../ehr-blue/clinical/parts/usePapers'),
    import('react'), import('../../../ehr-blue/clinical/parts/clinicalPrint')])
  function Page() {
    const [read, setRead] = useState(true)
    const { press, status, area } = usePapers(chart, 'visit-1', { prescription: !read ? { state: 'reading' } : { state: 'ready', paper: known =>
      <PrescriptionPaper facility="Demo Hospital" patient={{ name: 'Ada Example', hid: 'HID-AB12CD', ageSex: null }} allergies={known} drugs={[]} prescriber={null} printedAt="now" /> } })
    return <>
      <button type="button" onClick={() => { press('prescription') }}>Print</button>
      <button type="button" onClick={() => { setRead(current => !current) }}>A part</button>
      <p data-testid="status">{status}</p>
      {area}
    </>
  }
  render(<MemoryRouter><StaffProvider><Page /></StaffProvider></MemoryRouter>)
  await screen.findByRole('button', { name: 'Print' })
  return tab
}
const button = (name: string) => screen.getByRole('button', { name, hidden: true })
const turns = async () => { for (let turn = 0; turn < 20; turn += 1) await act(async () => { await new Promise(resolve => { setTimeout(resolve) }) }) }

describe('Safari, whose own tab for the paper locks the page', () => {
  const texts: string[] = []
  beforeEach(() => {
    texts.length = 0
    paperPdf.mockImplementation(async root => { texts.push(root.querySelector('[data-paper-allergies]')?.textContent ?? ''); return new Blob(['%PDF-1.3'], { type: 'application/pdf' }) })
  })

  it('names them on a paper that waited for its other parts: they are asked for in the press', async () => {
    const tab = await open(SAFARI)
    fireEvent.click(button('A part'))
    fireEvent.click(button('Print'))
    await turns()
    expect(document.visibilityState).toBe('hidden')
    expect(sent.filter(route => route === ALLERGIES)).toHaveLength(1)
    expect(texts).toEqual([])
    fireEvent.click(button('A part'))
    await waitFor(() => expect(texts).toEqual(['AllergiesPenicillin (severe: Anaphylaxis)']))
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith('blob:https://ehr.example.test/5d4c3b2a'))
  })

  it('names them where the sign-in had to be renewed first: the read goes out again once someone is back on the page', async () => {
    allergies = [lapsed, () => json(PENICILLIN)]
    // The refusal arrives once the tab is in front.
    let answer = () => {}
    hold = new Promise(done => { answer = done })
    const tab = await open(SAFARI)
    fireEvent.click(button('Print'))
    await turns()
    await act(async () => { answer() })
    await turns()
    expect(sent.slice(1)).toEqual([ALLERGIES, 'POST /api/v1/auth/refresh'])
    expect(texts).toEqual([])
    expect(tab.document.body.textContent).toContain('go back to the page where you pressed Print')
    act(() => { look('visible') })
    await waitFor(() => expect(texts).toEqual(['AllergiesPenicillin (severe: Anaphylaxis)']))
    expect(screen.getByTestId('status').textContent).toBe('The paper opens in its own tab.')
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalled())
  })
})

describe('a browser that prints the page itself', () => {
  it('prints nothing over the locked screen of a page out of view, and prints on the return', async () => {
    let answer = () => {}
    hold = new Promise(done => { answer = done })
    const papers: string[] = []
    vi.spyOn(window, 'print').mockImplementation(() => { papers.push(document.querySelector('[data-paper-allergies]')?.textContent ?? '') })
    await open(CHROME)
    fireEvent.click(button('Print'))
    await turns()
    act(() => { look('hidden') })
    await act(async () => { answer() })
    await turns()
    expect(papers).toEqual([])
    act(() => { look('visible') })
    await waitFor(() => expect(papers).toEqual(['AllergiesPenicillin (severe: Anaphylaxis)']))
  })
})
