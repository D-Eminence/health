import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { DEMO_HOSPITAL, REQUESTS, SESSION, facility, json, openStaffApp, serve, sessionAt, where, withFramePages } from './blueHarness'

/*
 * A page with something unfinished is asked before a button or a key of the top bar opens another one (browserBack.ts, leaveFor),
 * as it is before a link does (departments/parts/askBeforeLeaving.ts), with its own question over the whole frame.
 */
const build = vi.hoisted(() => ({ chat: false }))
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null,
  supportChatEnabled: build.chat, supportContact: build.chat ? 'mailto:support@healthidentitydirectory.com' : null }) }))
beforeEach(() => { build.chat = false })
vi.setConfig({ testTimeout: 40_000 })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules() })

const AT = '/provider/laboratory'
/** The frame, on a page that asks while `held`, with a real question. */
async function open(held: boolean, chat = false) {
  build.chat = chat
  const { useAskBeforeLeaving } = await import('../../../ehr-blue/departments/parts/askBeforeLeaving')
  const { ConfirmSheet } = await import('../../../kasuwa/parts')
  function Unfinished() {
    const [going, setGoing] = useState<{ go: () => void } | null>(null)
    useAskBeforeLeaving(held, go => setGoing({ go }))
    return <>
      <h1>Unfinished page</h1>
      <ConfirmSheet open={going !== null} onClose={() => setGoing(null)} title="Leave this page?" subject="What is typed here" effect="It is not saved."
        confirmLabel="Leave this page" onConfirm={() => { setGoing(null); going?.go() }} />
    </>
  }
  withFramePages(() => [{ path: 'laboratory', group: 'Diagnostics', label: 'Laboratory', status: 'live', element: <Unfinished /> }])
  const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', ['identity.consent.write', 'lab.work-item.read'], ['clinician'])
  serve({ [SESSION]: [sessionAt(demo, [demo])], [REQUESTS]: [() => json([{ accessRequestId: 'r1', status: 'pending' }]), () => json([{ accessRequestId: 'r1', status: 'pending' }])] })
  await openStaffApp(AT)
  // The first test loads the whole app.
  await screen.findByRole('heading', { name: 'Unfinished page' }, { timeout: 25_000 })
}

/** Pressed as a person does: a press gives a button the focus. */
const press = (element: HTMLElement) => { element.focus(); fireEvent.click(element) }
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const search = (words: string) => {
  press(button(/^Search/))
  const box = screen.getByRole('searchbox', { name: 'Health ID or page' })
  fireEvent.change(box, { target: { value: words } })
  fireEvent.submit((box as HTMLInputElement).form!)
}
/** The facility menu's Help, not the top bar's. */
const menuHelp = () => {
  const [bar] = screen.getAllByRole('button', { name: 'Help' })
  press(button(/^Demo Hospital/))
  press(screen.getAllByRole('button', { name: 'Help' }).find(one => one !== bar)!)
}
const question = () => screen.queryAllByRole('dialog', { name: 'Leave this page?' })

/** Each way: where it goes, how it is pressed, and what has the focus again after Cancel. */
const WAYS: ReadonlyArray<readonly [way: string, to: string, go: () => Promise<void> | void, focus: string | RegExp, chat: boolean]> = [
  ['Help', '/provider/help', () => press(button('Help')), 'Help', false],
  ['the facility menu’s Help', '/provider/help', () => { menuHelp() }, 'Help', false],
  ['All guides', '/provider/help', () => { press(button('Guide')); press(button('All guides')) }, 'Guide', false],
  ['the support chat’s guides', '/provider/help', async () => {
    menuHelp()
    press(await screen.findByRole('button', { name: /^Guides for your role/ }))
  }, /^Guides for your role/, true],
  ['Enter in Search', '/provider/requests', () => search('Access requests'), 'Health ID or page', false],
  ['a notification', '/provider/requests', async () => {
    press(button(/^Notifications/))
    press((await within(screen.getByRole('dialog', { name: 'Notifications' })).findByText('1 access request waiting')).closest('button')!)
  }, /^Notifications/, false],
  ['the demo note’s What’s left', '/provider/whats-left', () => { press(button('Demo')); press(button('See what’s left')) }, 'Demo', false],
]

describe('a page that asks before it is left', () => {
  it.each(WAYS)('%s: asked once, stays until it is told to go, and then the other one opens', async (_way, to, go, _focus, chat) => {
    await open(true, chat)
    await go()
    expect(question()).toHaveLength(1)
    expect(where()).toBe(AT)
    press(button('Leave this page'))
    await waitFor(() => expect(where()).toBe(to))
    expect(question()).toEqual([])
  })

  it.each(WAYS)('%s: after Cancel the focus is on what was pressed, or on what opened it', async (_way, _to, go, focus, chat) => {
    await open(true, chat)
    await go()
    press(within(question()[0]!).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(question()).toEqual([]))
    expect(where()).toBe(AT)
    expect(screen.getAllByRole(focus === 'Health ID or page' ? 'searchbox' : 'button', { name: focus })).toContain(document.activeElement)
  })

  it.each(WAYS)('%s: opens it at once where no page asks', async (_way, to, go, _focus, chat) => {
    await open(false, chat)
    await go()
    await waitFor(() => expect(where()).toBe(to))
    expect(question()).toEqual([])
  })

  it('Enter in Search for the page that is open already asks nothing, as a press on it does', async () => {
    await open(true)
    search('Laboratory')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull())
    expect(question()).toEqual([])
    expect(screen.getByRole('heading', { name: 'Unfinished page' })).toBeTruthy()
  })
})
