import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { DEMO_HOSPITAL, REQUESTS, SESSION, facility, json, openStaffApp, serve, sessionAt, where, withFramePages } from './blueHarness'

/*
 * A page with something unfinished is asked before a button or a key of the top bar opens another one (browserBack.ts, leaveFor),
 * as it is before a link does (departments/parts/askBeforeLeaving.ts).
 */
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
beforeEach(() => { withFramePages() })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules() })

const AT = '/provider/laboratory'
/** The frame, on a page that asks: `asked` holds each way out until it is called. */
async function open() {
  const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', ['identity.consent.write', 'lab.work-item.read'], ['clinician'])
  serve({ [SESSION]: [sessionAt(demo, [demo])], [REQUESTS]: [() => json([{ accessRequestId: 'r1', status: 'pending' }]), () => json([{ accessRequestId: 'r1', status: 'pending' }])] })
  await openStaffApp(AT)
  await screen.findByRole('navigation', { name: 'Main navigation' })
  // The app was loaded afresh, and this with it.
  const { holdPage } = await import('../../../browserBack')
  const asked: (() => void)[] = []
  return { asked, letGo: holdPage(go => { asked.push(go) }) }
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

const WAYS: ReadonlyArray<readonly [string, string, () => Promise<void> | void]> = [
  ['Help', '/provider/help', () => press('Help')],
  ['the facility menu’s Help', '/provider/help', () => { press(/^Demo Hospital/); fireEvent.click(screen.getAllByRole('button', { name: 'Help' }).slice(-1)[0]!) }],
  ['All guides', '/provider/help', () => { press('Guide'); press('All guides') }],
  ['Enter in Search', '/provider/requests', () => {
    press(/^Search/)
    const box = screen.getByRole('searchbox', { name: 'Health ID or page' })
    fireEvent.change(box, { target: { value: 'Access requests' } })
    fireEvent.submit((box as HTMLInputElement).form!)
  }],
  ['a notification', '/provider/requests', async () => { press(/^Notifications/); fireEvent.click(await within(screen.getByRole('dialog', { name: 'Notifications' })).findByText('1 access request waiting')) }],
]

describe('a page that asks before it is left', () => {
  it.each(WAYS)('%s: the page is asked, stays until it says so, and then the other one opens', async (_way, to, go) => {
    const { asked } = await open()
    await go()
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(where()).toBe(AT)
    asked[0]!()
    await waitFor(() => expect(where()).toBe(to))
    expect(asked).toHaveLength(1)
  })

  it.each(WAYS)('%s: opens it at once where no page asks', async (_way, to, go) => {
    const { asked, letGo } = await open()
    letGo()
    await go()
    await waitFor(() => expect(where()).toBe(to))
    expect(asked).toEqual([])
  })
})
