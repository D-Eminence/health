import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * The page's side of Outreach's offline app shell (src/outreachShell.ts): on Outreach's own site, main.tsx registers
 * the portal's worker as the app starts, with the same scope and settings as "Notifications on this device", and names
 * to it the build files this page has loaded. Nothing else goes to the worker. It never throws.
 */
const posted: unknown[] = []
/** What it asked the worker to fetch for the browser, apart. */
const asked: Record<string, unknown>[] = []
const found = vi.fn<(type: string, listener: () => void) => void>()
function stubWorker({ register = vi.fn(async () => ({ addEventListener: found })) } = {}) {
  const active = { postMessage: vi.fn((message: unknown) => { if ((message as { type: string }).type === 'hid-outreach-fill') asked.push(message as Record<string, unknown>); else posted.push(message) }) }
  const container = {
    register,
    ready: Promise.resolve({ active }),
    getRegistration: vi.fn(async () => ({ active })),
    addEventListener: vi.fn<(type: string, listener: (event?: unknown) => void) => void>(),
  }
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container })
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
    { name: `${window.location.origin}/assets/index.AbCdEf12.js` },
    { name: `${window.location.origin}/assets/Outreach.MnOpQr56.js` },
    { name: `${window.location.origin}/api/v1/auth/session` },
    { name: `${window.location.origin}/assets/x-AbCdEf12.js?v=1` },
    { name: 'https://cdn.example.test/assets/other-AbCdEf12.js' },
  ] as unknown as PerformanceEntryList)
  return { container, active }
}

afterEach(() => {
  posted.length = 0
  asked.length = 0
  found.mockReset()
  Reflect.deleteProperty(navigator, 'serviceWorker')
  Reflect.deleteProperty(window, 'isSecureContext')
  vi.restoreAllMocks()
})

describe('starting the offline app shell', () => {
  it('registers /sw.js at scope / as push does, and names only this site\'s build files loaded', async () => {
    const { container } = stubWorker()
    const { startOutreachShell } = await import('../outreachShell')
    await expect(startOutreachShell()).resolves.toBe(true)
    expect(container.register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' })
    expect(posted).toEqual([{ type: 'hid-outreach-keep', assets: ['/assets/index.AbCdEf12.js', '/assets/Outreach.MnOpQr56.js'] }])
    // Every worker that takes the page over, not only the first: what is said to one on its way it only remembers.
    expect(container.addEventListener.mock.calls[0]).toEqual(['controllerchange', expect.any(Function)])
  })

  it('says so once Outreach has opened, and again to a worker that takes the page over after that', async () => {
    const { container } = stubWorker()
    vi.resetModules()
    const { keepOpenedApp, startOutreachShell } = await import('../outreachShell')
    await startOutreachShell()
    await keepOpenedApp()
    const files = ['/assets/index.AbCdEf12.js', '/assets/Outreach.MnOpQr56.js']
    expect(posted).toEqual([{ type: 'hid-outreach-keep', assets: files }, { type: 'hid-outreach-keep', assets: files, opened: true }])
    const takenOver = container.addEventListener.mock.calls[0]![1]
    takenOver()
    await vi.waitFor(() => expect(posted).toHaveLength(3))
    expect(posted[2]).toEqual({ type: 'hid-outreach-keep', assets: files, opened: true })
  })

  it('says at once when something waits here to be sent, and whether nothing does only once the page has looked', async () => {
    const { container } = stubWorker()
    vi.resetModules()
    const { keepOpenedApp, somethingWaits, startOutreachShell } = await import('../outreachShell')
    const files = ['/assets/index.AbCdEf12.js', '/assets/Outreach.MnOpQr56.js']
    await startOutreachShell()
    await somethingWaits()
    await keepOpenedApp()
    // Whether to say it again is known only once a worker takes the page over.
    const again = keepOpenedApp(true)
    await vi.waitFor(() => expect(posted).toHaveLength(4))
    const takenOver = container.addEventListener.mock.calls[0]![1]
    takenOver()
    await vi.waitFor(() => expect(posted).toHaveLength(5))
    expect(await again).toBe(true)
    // Something waits again: said then, and not after every round of sending.
    await somethingWaits()
    await keepOpenedApp(false)
    expect(posted.splice(5)).toEqual([{ type: 'hid-outreach-keep', assets: files, clear: false }])
    await keepOpenedApp(true)
    // Something waits after all that this page doesn't list itself (somebody else's, or it can't be read any more).
    await keepOpenedApp(false)
    await keepOpenedApp(false)
    expect(posted.splice(5)).toEqual([true, false].map(clear => ({ type: 'hid-outreach-keep', assets: files, opened: true, clear })))
    expect(posted.slice(1)).toEqual([{ type: 'hid-outreach-keep', assets: files, clear: false }, { type: 'hid-outreach-keep', assets: files, opened: true },
      { type: 'hid-outreach-keep', assets: files, opened: true, clear: true }, { type: 'hid-outreach-keep', assets: files, opened: true, clear: true }])
  })

  it('asked again for the files, says what waits only where that has changed', async () => {
    stubWorker()
    vi.resetModules()
    const shell = await import('../outreachShell')
    await shell.startOutreachShell(true)
    await shell.keepOpenedApp()
    const kept = () => posted.splice(0).filter(said => (said as { type: string }).type === 'hid-outreach-keep').map(said => (said as { clear?: boolean }).clear)
    kept()
    await shell.keepOpenedApp(true)
    expect(kept()).toEqual([true])
    for (let i = 0; i < 3; i += 1) await shell.keepOpenedApp(true, true)
    expect(kept()).toEqual([])
    await shell.keepOpenedApp(false, true)
    await shell.keepOpenedApp(false, true)
    expect(kept()).toEqual([false])
    await shell.keepOpenedApp(true, true)
    expect(kept()).toEqual([true])
    // Quiet again after something was sent: said anew.
    await shell.keepOpenedApp(true)
    expect(kept()).toEqual([true])
  })

  it('a new worker on its way hears it, never the one before it', async () => {
    const { container, active } = stubWorker()
    vi.resetModules()
    const { keepOpenedApp, startOutreachShell } = await import('../outreachShell')
    await startOutreachShell()
    active.postMessage.mockClear()
    const coming = { postMessage: vi.fn() }
    container.getRegistration.mockResolvedValue({ installing: coming, active } as never)
    const [type, listener] = found.mock.calls[0]!
    expect(type).toBe('updatefound')
    listener()
    await vi.waitFor(() => expect(coming.postMessage).toHaveBeenCalledTimes(1))
    container.getRegistration.mockResolvedValue({ installing: null, waiting: coming, active } as never)
    await keepOpenedApp()
    expect(coming.postMessage).toHaveBeenLastCalledWith({ type: 'hid-outreach-keep', assets: ['/assets/index.AbCdEf12.js', '/assets/Outreach.MnOpQr56.js'], opened: true })
    expect(active.postMessage).not.toHaveBeenCalled()
  })

  it('does nothing, and never throws, where the browser has no worker or refuses it', async () => {
    const { startOutreachShell } = await import('../outreachShell')
    await expect(startOutreachShell()).resolves.toBe(false)
    stubWorker({ register: vi.fn(async () => { throw new TypeError('refused') }) })
    await expect(startOutreachShell()).resolves.toBe(false)
    expect(posted).toEqual([])
  })
})

describe('files loaded before the worker in place took this page over, that the browser may have no copy of', () => {
  const [ENTRY, SMALL, LATER, STYLE] = ['/assets/index.AbCdEf12.js', '/assets/outreachShell.StUvWx90.js', '/assets/Outreach.MnOpQr56.js', '/assets/index.QrStUv12.css']
  async function page({ over = true } = {}) {
    const { container, active } = stubWorker()
    const files: [string, number?][] = [[ENTRY, 859_042], [STYLE, 201_786], [SMALL, 2_100], [LATER, 1_517_973], [ENTRY, 0], [`${LATER}?v=1`, 5]]
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue(files.map(([path, decodedBodySize]) => ({ name: `${window.location.origin}${path}`, decodedBodySize })) as unknown as PerformanceEntryList)
    document.head.innerHTML = `<script src="/other.js"></script><script type="module" src="${ENTRY}"></script>`
    vi.resetModules()
    const shell = await import('../outreachShell')
    await shell.startOutreachShell()
    const fire = (on: string, event?: unknown) => { for (const [type, listener] of container.addEventListener.mock.calls) if (type === on) listener(event) }
    if (over) fire('controllerchange')
    await vi.waitFor(() => expect(posted).toHaveLength(over ? 2 : 1))
    return { shell, container, active, fire, says: (what: Record<string, unknown>) => fire('message', { data: { type: 'hid-outreach-fill', ...what } }) }
  }
  afterEach(() => { document.head.innerHTML = '' })
  const ASKS = { type: 'hid-outreach-fill', assets: [STYLE, LATER, ENTRY, SMALL], sizes: [201_786, 1_517_973, 859_042, 2_100] }

  it.each([['something waits', false], ['nothing does', true]])('are asked for each time this page is sending nothing, what starts the app and the small file last, until the worker says that it is done (%s)', async (_, nothing) => {
    const { shell, says } = await page()
    // Not as it is taken over, nor as it opens.
    await shell.somethingWaits()
    await shell.keepOpenedApp()
    expect(asked).toEqual([])
    expect(await shell.keepOpenedApp(nothing)).toBe(true)
    expect(await shell.keepOpenedApp(nothing)).toBe(true)
    expect(asked).toEqual([ASKS, ASKS])
    says({ done: true })
    expect(await shell.keepOpenedApp(nothing)).toBe(false)
    expect(asked).toHaveLength(2)
  })

  it('are asked for after what this page says of itself: a release that is kept has them all', async () => {
    const { shell, active } = await page()
    active.postMessage.mockClear()
    await shell.keepOpenedApp(true)
    expect(active.postMessage.mock.calls.map(([sent]) => (sent as { type: string }).type)).toEqual(['hid-outreach-keep', 'hid-outreach-fill'])
  })

  it('that nothing waited at first, and something does that was saved since, holds it back no more', async () => {
    const { shell } = await page()
    await shell.keepOpenedApp(true)
    await shell.somethingWaits()
    await shell.keepOpenedApp(false)
    expect(asked).toEqual([ASKS, ASKS])
  })

  it('done once, it is not asked for again: whatever else the page says, and whichever worker takes it over', async () => {
    const { shell, says, fire } = await page()
    await shell.keepOpenedApp(false)
    says({ done: true })
    fire('controllerchange')
    says({ loadedBefore: true })
    await shell.keepOpenedApp()
    await shell.keepOpenedApp(true)
    await shell.keepOpenedApp(false)
    expect(asked).toHaveLength(1)
  })

  it('ten times and no more, where the worker never says that it is done', async () => {
    const { shell } = await page()
    const more = []
    for (let i = 0; i < 12; i += 1) more.push(await shell.keepOpenedApp(false))
    expect(asked).toHaveLength(10)
    expect(more).toEqual(Array.from({ length: 12 }, (_, i) => i < 9))
  })

  it('what is asked while this phone knows that it has no connection isn\'t counted: once there is one, it is asked for as often', async () => {
    const { shell } = await page()
    const connected = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    for (let i = 0; i < 25; i += 1) expect(await shell.keepOpenedApp(false)).toBe(true)
    asked.length = 0
    connected.mockReturnValue(true)
    for (let i = 0; i < 12; i += 1) await shell.keepOpenedApp(false)
    expect(asked).toHaveLength(10)
  })

  it('that there was room is said with it from then on: the browser may have started the worker again', async () => {
    const { shell, says } = await page()
    await shell.keepOpenedApp(false)
    says({ room: true })
    await shell.keepOpenedApp(false)
    expect(asked).toEqual([ASKS, { ...ASKS, room: true }])
  })

  it.each([['taken over before this file had come, hears of it from the worker', 'loadedBefore'], ['taken over only after it had said what waits', 'controllerchange']])('a page %s; without that it asks for nothing', async (_, how) => {
    const { shell, says, fire } = await page({ over: false })
    const again = vi.fn()
    void shell.keepOpenedApp(false).then(again)
    await new Promise(resolve => { setTimeout(resolve, 20) })
    expect([asked, again.mock.calls]).toEqual([[], []])
    if (how === 'loadedBefore') says({ loadedBefore: true })
    else fire('controllerchange')
    // It is to say so again then: nothing else would have it ask.
    await vi.waitFor(() => expect(again).toHaveBeenCalledWith(true))
    expect(asked).toEqual([])
    await shell.keepOpenedApp(false)
    expect(asked).toEqual([ASKS])
  })

  it('a page that starts this only long after it was opened asks in any case, as nothing tells whether it was so', async () => {
    const { shell } = await page({ over: false })
    await shell.startOutreachShell(true)
    await shell.keepOpenedApp(false)
    expect(asked).toEqual([ASKS])
  })

  it('while a newer worker is on its way it is asked for later, of that one', async () => {
    const { shell, container, active } = await page()
    for (const coming of [{ installing: {} }, { waiting: {} }]) {
      container.getRegistration.mockResolvedValue({ active, ...coming } as never)
      expect(await shell.keepOpenedApp(false)).toBe(true)
    }
    expect(asked).toEqual([])
    container.getRegistration.mockResolvedValue({ active })
    for (let i = 0; i < 12; i += 1) await shell.keepOpenedApp(false)
    expect(asked).toHaveLength(10)
  })

  it('where there is no worker any more, never', async () => {
    const { shell, container } = await page()
    container.getRegistration.mockResolvedValue(undefined as never)
    expect(await shell.keepOpenedApp(false)).toBe(false)
  })
})

describe('whether the phone is too full', () => {
  it('is what the worker last said to this page, and nothing is read or written on the phone for it', async () => {
    const { container } = stubWorker()
    vi.stubGlobal('caches', { open: vi.fn(async () => { throw new DOMException('', 'SecurityError') }) })
    vi.resetModules()
    const { phoneFull, startOutreachShell } = await import('../outreachShell')
    expect(await phoneFull()).toBe(false)
    await startOutreachShell()
    const says = (data: unknown) => { for (const [type, listener] of container.addEventListener.mock.calls) if (type === 'message') listener({ data }) }
    says({ type: 'another' })
    says(null)
    says({ type: 'hid-outreach-full', full: 'yes' })
    expect(await phoneFull()).toBe(false)
    says({ type: 'hid-outreach-full', full: true })
    expect(await phoneFull()).toBe(true)
    says({ type: 'hid-outreach-full', full: false })
    expect(await phoneFull()).toBe(false)
    expect(caches.open).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
