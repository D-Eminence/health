import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * The page's side of Outreach's offline app shell (src/outreachShell.ts): on Outreach's own site, main.tsx registers
 * the portal's worker as the app starts, with the same scope and settings as "Notifications on this device", and names
 * to it the build files this page has loaded. Nothing else goes to the worker. It never throws.
 */
const posted: unknown[] = []
const found = vi.fn<(type: string, listener: () => void) => void>()
function stubWorker({ register = vi.fn(async () => ({ addEventListener: found })) } = {}) {
  const active = { postMessage: vi.fn((message: unknown) => { posted.push(message) }) }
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
    await keepOpenedApp(true)
    const takenOver = container.addEventListener.mock.calls[0]![1]
    takenOver()
    await vi.waitFor(() => expect(posted).toHaveLength(5))
    // Something waits again: said then, and not after every round of sending.
    await somethingWaits()
    await keepOpenedApp(false)
    expect(posted.splice(5)).toEqual([{ type: 'hid-outreach-keep', assets: files, clear: false }])
    expect(posted.slice(1)).toEqual([{ type: 'hid-outreach-keep', assets: files, clear: false }, { type: 'hid-outreach-keep', assets: files, opened: true },
      { type: 'hid-outreach-keep', assets: files, opened: true, clear: true }, { type: 'hid-outreach-keep', assets: files, opened: true, clear: true }])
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

describe('whether the phone is too full', () => {
  const cache = (...paths: string[]) => vi.stubGlobal('caches', { open: vi.fn(async () => ({ keys: async () => paths.map(path => ({ url: `${window.location.origin}${path}` })) })) })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each(['/provider/outreach', '/provider/clinical'])('says so while the worker\'s note is there (%s)', async page => {
    const { phoneFull } = await import('../outreachShell')
    cache(page, `${page}?next`, `${page}?full`)
    expect(await phoneFull()).toBe(true)
    cache(page, `${page}?next`)
    expect(await phoneFull()).toBe(false)
  })

  it('takes the worker\'s own word for it: there may be no room for the note', async () => {
    const { container } = stubWorker()
    vi.resetModules()
    const { phoneFull, startOutreachShell } = await import('../outreachShell')
    await startOutreachShell()
    const says = (data: unknown) => { for (const [type, listener] of container.addEventListener.mock.calls) if (type === 'message') listener({ data }) }
    cache('/provider/outreach')
    says({ type: 'another' })
    says(null)
    expect(await phoneFull()).toBe(false)
    says({ type: 'hid-outreach-full', full: true })
    expect(await phoneFull()).toBe(true)
    cache('/provider/outreach', '/provider/outreach?full')
    says({ type: 'hid-outreach-full', full: false })
    expect(await phoneFull()).toBe(false)
  })

  it('says nothing, and never throws, where the browser can\'t say', async () => {
    const { phoneFull } = await import('../outreachShell')
    vi.stubGlobal('caches', { open: async () => { throw new DOMException('', 'SecurityError') } })
    expect(await phoneFull()).toBe(false)
    vi.stubGlobal('caches', undefined)
    expect(await phoneFull()).toBe(false)
  })
})
