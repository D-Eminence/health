import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaperItem } from '../../../../ehr-blue/departments/migrate/paperReading'
import { paperReading } from './paperReadingPayload'

// Today's workspace at every facility: its page at /provider asks for nothing these tests don't answer.
vi.mock('../../../../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: false }))

/**
 * "Open the file" when the tab it opens hides the portal, as browsers do: the real staff App with its real lock, the real
 * session, API module and HTTP client run, and only the network and the new tab are replaced. Fictional data only.
 */
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))

const FACILITY = 'facility-1'
const DOCUMENT = 'd0000000-0000-4000-8000-000000000001'
const SESSION = 'GET /api/v1/auth/session'
const REFRESH = 'POST /api/v1/auth/refresh'
const LINK = `GET /api/v1/ehr/documents/${DOCUMENT}/download`
const DOCUMENTS = 'GET /api/v1/ehr/documents'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const refused = (status: number, code: string) => json({ type: 'about:blank', title: code, status, code, detail: code }, status)
const ended = () => refused(401, 'AUTHENTICATION_REQUIRED')
const facility = { id: FACILITY, membershipId: 'member-1', organizationId: 'org-1', name: 'Demo Hospital', roles: ['clinician'],
  permissions: ['identity.patient.read', 'ehr.document.read'], isPrimary: true }
const staffSession = (id = 'staff-1') => json({ actor: { kind: 'staff', id, email: 'ada@example.test', displayName: 'Ada Fictional', roles: ['clinician'],
  permissions: [], facilities: [facility], facility }, expiresAt: '2026-12-30T12:00:00.000Z' })
const SIGNED = 'https://documents.example.test/scan?X-Amz-Signature=abc&response-content-type=application%2Fpdf'
const link = () => json({ url: SIGNED, expiresInSeconds: 60 })

type Answer = () => Response | Promise<Response>
function serve(routes: Record<string, Answer[]>) {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn((url: string | URL, init: RequestInit) => {
    const route = `${String(init.method)} ${new URL(String(url)).pathname}`
    calls.push(route)
    const next = routes[route]?.shift()
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      void Promise.resolve(next ? next() : refused(418, 'UNEXPECTED_REQUEST')).then(resolve, reject)
    })
  }))
  return calls
}
function deferred() {
  let answer: (response: Response) => void = () => {}
  const promise = new Promise<Response>(resolve => { answer = resolve })
  return { asked: () => promise, answer: (response: Response) => act(async () => { answer(response); await promise }) }
}

/** The portal's other tabs: a change one of them announces. */
class TabChannel extends EventTarget {
  static open = new Set<TabChannel>()
  constructor(readonly name: string) { super(); TabChannel.open.add(this) }
  postMessage() {}
  close() { TabChannel.open.delete(this) }
}
const fromAnotherTab = () => act(() => { for (const channel of TabChannel.open) channel.dispatchEvent(new MessageEvent('message', { data: 'changed' })) })

let visibility: DocumentVisibilityState = 'visible'
function become(next: DocumentVisibilityState) {
  visibility = next
  if (next === 'hidden') window.dispatchEvent(new FocusEvent('blur'))
  document.dispatchEvent(new Event('visibilitychange'))
}
const hide = () => act(() => become('hidden'))
const show = () => act(() => become('visible'))

function newTab() {
  const tab = { closed: false, opener: {} as unknown, document: document.implementation.createHTMLDocument(''),
    location: { replace: vi.fn() }, close: vi.fn(() => { tab.closed = true }) }
  return tab
}

beforeEach(() => {
  visibility = 'visible'
  TabChannel.open.clear()
  vi.stubGlobal('BroadcastChannel', TabChannel)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => visibility === 'hidden')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules() })

const item = paperReading().items[0] as unknown as PaperItem

/** The real portal, open and unlocked, with one item's real button beside it; pressing it opens `tab`. */
async function openPortal(routes: Record<string, Answer[]>) {
  const calls = serve({ ...routes, [SESSION]: [() => staffSession(), ...(routes[SESSION] ?? [])] })
  const { App } = await import('../../../../staff/App')
  const area = await import('../../../../ehr-blue/departments/migrate/pageArea')
  const { staffApi } = await import('../../../../staff/api')
  function Item() {
    const { open } = area.usePageView(FACILITY, DOCUMENT, false)
    return <ItemArea open={open} />
  }
  const ItemArea = ({ open }: { readonly open: (page: number) => Promise<string> }) =>
    <area.ItemPageArea item={item} handwritten={false} view={null} nameId="item" canOpen onOpen={open} />
  render(<MemoryRouter initialEntries={['/provider']}><Item /><Routes><Route path="/provider/*" element={<App />} /></Routes></MemoryRouter>)
  await screen.findByRole('navigation')
  const tab = newTab()
  const opened = vi.fn(() => tab)
  vi.stubGlobal('open', opened)
  const button = () => screen.getByRole('button', { name: 'Open the file' })
  return { calls, tab, opened, area, staffApi, button, press: () => act(async () => { fireEvent.click(button()) }),
    links: () => calls.filter(call => call === LINK).length }
}

describe('opening the file while the tab it opens hides the portal', () => {
  it('opens it as soon as its link arrives, without waiting for the portal to be seen again', async () => {
    const answer = deferred()
    const { tab, press } = await openPortal({ [LINK]: [answer.asked] })
    await press()
    hide()
    await answer.answer(link())
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(`${SIGNED}#page=1`))
    expect(visibility).toBe('hidden')
    expect(tab.close).not.toHaveBeenCalled()
    show()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens it in a browser that hides the portal within the press, before the link is asked for', async () => {
    const { tab, opened, press } = await openPortal({ [LINK]: [link] })
    opened.mockImplementation(() => { become('hidden'); return tab })
    await press()
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(`${SIGNED}#page=1`))
  })

  it('opens it when the sign-in has to be refreshed first (a 401), still hidden', async () => {
    const answer = deferred()
    const { calls, tab, press } = await openPortal({ [LINK]: [answer.asked, link], [REFRESH]: [() => staffSession()], [SESSION]: [ended] })
    await press()
    hide()
    await answer.answer(ended())
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(`${SIGNED}#page=1`))
    expect(calls).toContain(REFRESH)
  })

  it('closes the tab on a server error, still hidden, with the reason under the button', async () => {
    const answer = deferred()
    const failed = () => refused(500, 'INTERNAL_ERROR')
    const { tab, press, button } = await openPortal({ [LINK]: [answer.asked, failed, failed, failed] })
    await press()
    hide()
    await answer.answer(failed())
    await waitFor(() => expect(tab.close).toHaveBeenCalled(), { timeout: 5_000 })
    expect(tab.location.replace).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).not.toBe('')
    expect(button().getAttribute('aria-busy')).toBeNull()
  })

  it('closes the tab after the time limit, and a link that comes later opens nothing', async () => {
    const answer = deferred()
    const { tab, area, press } = await openPortal({ [LINK]: [answer.asked, answer.asked, answer.asked] })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await press()
    hide()
    await act(async () => { await vi.advanceTimersByTimeAsync(area.OPEN_WAIT_MS - 1) })
    expect(tab.close).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(tab.close).toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe(area.OPEN_LATE_WORDS)
    // Even a browser slow to close it: the late link is not used.
    tab.closed = false
    await answer.answer(link())
    show()
    expect(tab.location.replace).not.toHaveBeenCalled()
  })

  it('never opens it for a session that ended meanwhile: the link waits while the session is in doubt, then the tab closes', async () => {
    const answer = deferred(), asked = deferred()
    const { tab, press } = await openPortal({ [LINK]: [answer.asked], [SESSION]: [asked.asked], [REFRESH]: [ended] })
    await press()
    hide()
    fromAnotherTab()
    await answer.answer(link())
    expect(tab.location.replace).not.toHaveBeenCalled()
    await asked.answer(ended())
    await waitFor(() => expect(tab.close).toHaveBeenCalled())
    expect(tab.location.replace).not.toHaveBeenCalled()
  })

  it('never opens it for another account signed in meanwhile', async () => {
    const answer = deferred()
    const { tab, press } = await openPortal({ [LINK]: [answer.asked], [SESSION]: [() => staffSession('staff-2'), () => staffSession('staff-2')], [REFRESH]: [() => staffSession('staff-2')] })
    await press()
    hide()
    fromAnotherTab()
    await answer.answer(link())
    await waitFor(() => expect(tab.close).toHaveBeenCalled())
    expect(tab.location.replace).not.toHaveBeenCalled()
  })

  it('lets nothing else through the lock: any other request still waits until the portal is seen', async () => {
    const { calls, tab, staffApi, press } = await openPortal({ [LINK]: [link, link], [DOCUMENTS]: [() => json({ items: [] })] })
    hide()
    const other = staffApi.documents(FACILITY, 'patient-1', 'encounter-1')
    const page = staffApi.documentDownload(FACILITY, DOCUMENT, { view: 'page' })
    await press()
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalled())
    expect(calls.filter(call => call === DOCUMENTS)).toHaveLength(0)
    expect(calls.filter(call => call === LINK)).toHaveLength(1)
    show()
    await act(async () => { await Promise.allSettled([other, page]) })
    expect(calls.filter(call => call === DOCUMENTS)).toHaveLength(1)
    expect(calls.filter(call => call === LINK)).toHaveLength(2)
  })

  it('does not open it once the person is found to have left that facility while the link was on its way', async () => {
    const answer = deferred()
    const elsewhere = () => json({ actor: { kind: 'staff', id: 'staff-1', email: 'ada@example.test', displayName: 'Ada Fictional', roles: ['clinician'],
      permissions: [], facilities: [{ ...facility, id: 'facility-2' }], facility: { ...facility, id: 'facility-2' } }, expiresAt: '2026-12-30T12:00:00.000Z' })
    const { calls, tab, press } = await openPortal({ [LINK]: [answer.asked], [SESSION]: [elsewhere] })
    await press()
    hide()
    fromAnotherTab()
    await waitFor(() => expect(calls.filter(call => call === SESSION)).toHaveLength(2))
    await answer.answer(link())
    await waitFor(() => expect(tab.close).toHaveBeenCalled())
    expect(tab.location.replace).not.toHaveBeenCalled()
  })

  it.each([
    ['the person closed the waiting tab', (tab: ReturnType<typeof newTab>) => { tab.closed = true }],
    ['the portal’s page was left', () => { window.dispatchEvent(new Event('pagehide')) }],
  ])('asks for no other link once %s, and is ready for another press', async (_, go) => {
    const answer = deferred()
    const { tab, area, press, button, links } = await openPortal({ [LINK]: [answer.asked, link] })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    await press()
    hide()
    act(() => go(tab))
    await act(async () => { await vi.advanceTimersByTimeAsync(area.TAB_CHECK_MS) })
    expect(button().getAttribute('aria-busy')).toBeNull()
    await answer.answer(refused(500, 'INTERNAL_ERROR'))
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(links()).toBe(1)
    expect(tab.location.replace).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([['mouse or touch', 1, 2], ['keyboard', 0, 0]])('opens one tab for a double press by %s, even when the link comes back at once', async (_, first, second) => {
    const { opened, button, links } = await openPortal({ [LINK]: [link, link, link] })
    const pressAt = async (time: number, detail: number) => {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail })
      Object.defineProperty(click, 'timeStamp', { value: time })
      await act(async () => { fireEvent(button(), click) })
      await waitFor(() => expect(button().getAttribute('aria-busy')).toBeNull())
    }
    await pressAt(1_000, first)
    await pressAt(1_200, second)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(links()).toBe(1)
    // A press of its own, later, opens it again.
    await pressAt(4_000, first)
    expect(opened).toHaveBeenCalledTimes(2)
  })
})
