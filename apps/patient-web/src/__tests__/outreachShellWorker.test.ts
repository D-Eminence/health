// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { offlineShellAtStart, offlineShellHere, offlineShellSite } from '../productHostname'

/**
 * Outreach's offline app shell (public/sw-outreach.js), which the portal's worker (public/sw.js) adds on Health ID
 * Outreach's own sites only. Both files run here as a browser runs them, in a sandbox holding only what a worker
 * reaches: a fake Cache API, a fake network and timers the test moves on. What it must do: a page opened is the
 * network's own answer whenever it comes in time (online is unchanged), else the app page kept; a build file is the
 * copy kept, else the network's; an /api/ answer, another site's request or any other file is never touched or kept; a
 * new release waits beside the one kept until it has opened with every file it loaded kept, then takes its place and the
 * old files go; an old cache goes as a new worker starts.
 */
const pushScript = readFileSync(fileURLToPath(new URL('../../public/sw.js', import.meta.url)), 'utf8')
const shellScript = readFileSync(fileURLToPath(new URL('../../public/sw-outreach.js', import.meta.url)), 'utf8')
const ORIGIN = 'https://outreach.healthidentitydirectory.com'

const ENTRY = '/assets/index-AbCdEf12.js'
const STYLE = '/assets/index-GhIjKl34.css'
const CHUNK = '/assets/Outreach-MnOpQr56.js'
const shellHtml = (entry = ENTRY, style = STYLE) => '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
  + `<script type="module" crossorigin src="${entry}"></script><link rel="stylesheet" crossorigin href="${style}"></head>`
  + '<body><div id="root"></div></body></html>'
const NEXT = '/provider/outreach?next'
const FULL = '/provider/outreach?full'
const css = () => basic(new Response('body{}', { headers: { 'content-type': 'text/css' } }))
const LANDING = '<!doctype html><html><body><main><h1>Health ID Outreach</h1></main></body></html>'

type Answer = Response | Promise<Response> | Error

/** A response as a browser hands a worker one from its own site: type 'basic', kept through clone(). */
function basic(response: Response): Response {
  const clone = response.clone.bind(response)
  Object.defineProperty(response, 'type', { value: 'basic' })
  Object.defineProperty(response, 'clone', { value: () => basic(clone()), configurable: true })
  return response
}
const html = (body: string, status = 200) => basic(new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } }))
const js = (body = 'export {}') => basic(new Response(body, { headers: { 'content-type': 'text/javascript' } }))

class FakeCache {
  readonly entries = new Map<string, Response>()
  /** How many entries this phone's storage has room for. */
  room = Infinity
  /** Each call takes a turn of the event loop, as a browser's does. */
  slow = false
  private step() { return this.slow ? new Promise<void>(resolve => { setImmediate(resolve) }) : undefined }
  // Keyed by path and query, as one site's cache is (a run on the EHR's site keeps its own origin's addresses).
  private key(request: string | { url: string }) {
    const url = new URL(typeof request === 'string' ? request : request.url, ORIGIN)
    return `${ORIGIN}${url.pathname}${url.search}`
  }
  async match(request: string | { url: string }) { await this.step(); return this.entries.get(this.key(request))?.clone() }
  async put(request: string | { url: string }, response: Response) {
    await this.step()
    if (!this.entries.has(this.key(request)) && this.entries.size >= this.room) throw new DOMException('Quota exceeded.', 'QuotaExceededError')
    this.entries.set(this.key(request), response)
  }
  async delete(request: string | { url: string }) { await this.step(); return this.entries.delete(this.key(request)) }
  async keys() { await this.step(); return [...this.entries.keys()].map(url => ({ url })) }
  paths() { return [...this.entries.keys()].map(url => url.slice(ORIGIN.length)).sort() }
}

interface Run {
  readonly listeners: Map<string, (event: Record<string, unknown>) => void>
  readonly network: ReturnType<typeof vi.fn>
  readonly caches: Map<string, FakeCache>
  readonly self: { skipWaiting: ReturnType<typeof vi.fn>; clients: { claim: ReturnType<typeof vi.fn> } }
  readonly timers: Array<{ ms: number; fire: () => void }>
  readonly cache: () => FakeCache
  readonly context: Record<string, unknown>
}

/** sw.js run on `hostname`, with the network answering each path from `answers` (in order), else a network failure. */
function worker(answers: Record<string, Answer[]> = {}, hostname = new URL(ORIGIN).hostname, existing: Record<string, FakeCache> = {}): Run {
  const listeners = new Map<string, (event: Record<string, unknown>) => void>()
  const caches = new Map<string, FakeCache>(Object.entries(existing))
  const timers: Run['timers'] = []
  const site = `https://${hostname}`
  const network = vi.fn(async (input: string | { url: string }) => {
    const url = new URL(typeof input === 'string' ? input : input.url, site)
    const next = url.origin === site ? answers[url.pathname]?.shift() : undefined
    if (next === undefined || next instanceof Error) throw next ?? new TypeError('Failed to fetch')
    return next
  })
  const self = {
    addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => { listeners.set(type, listener) },
    location: { origin: `https://${hostname}`, hostname },
    registration: { showNotification: vi.fn() },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => []), openWindow: vi.fn() },
  }
  const sandbox: Record<string, unknown> = {
    self, URL, Response, fetch: network,
    setTimeout: (fire: () => void, ms: number) => { timers.push({ ms, fire }); return timers.length },
    clearTimeout: () => undefined,
    caches: {
      open: vi.fn(async (name: string) => { if (!caches.has(name)) caches.set(name, new FakeCache()); return caches.get(name)! }),
      keys: vi.fn(async () => [...caches.keys()]),
      delete: vi.fn(async (name: string) => caches.delete(name)),
    },
  }
  const context = createContext(sandbox)
  sandbox.importScripts = vi.fn((path: string) => {
    expect(path).toBe('/sw-outreach.js')
    runInContext(shellScript, context)
  })
  runInContext(pushScript, context)
  return { listeners, network, caches, self, timers, context, cache: () => { if (!caches.has('hid-outreach-shell-v1')) caches.set('hid-outreach-shell-v1', new FakeCache()); return caches.get('hid-outreach-shell-v1')! } }
}

/** Fires a fetch event; `answer` is what the page gets (undefined when the worker leaves it to the browser). */
function request(run: Run, path: string, { mode = 'cors', method = 'GET', origin = ORIGIN } = {}) {
  const waits: Promise<unknown>[] = []
  let answer: Promise<Response> | undefined
  const event = {
    request: { url: new URL(path, origin).href, method, mode },
    // As a browser does: what the page is handed is being read by then, so the worker can't copy it any more.
    respondWith: (response: Promise<Response>) => { answer = response.then(given => Object.defineProperty(given, 'clone', { value: () => { throw new TypeError('Response body is already used') } })) },
    waitUntil: (work: Promise<unknown>) => { waits.push(work) },
  }
  run.listeners.get('fetch')?.(event)
  const settled = async () => { for (let i = 0; i < 5; i += 1) await Promise.allSettled(waits) }
  return { answer, settled }
}

async function lifecycle(run: Run, type: 'install' | 'activate') {
  const waits: Promise<unknown>[] = []
  run.listeners.get(type)?.({ waitUntil: (work: Promise<unknown>) => { waits.push(work) } })
  await Promise.all(waits)
}

/** What the page sends the worker (src/outreachShell.ts). */
async function message(run: Run, data: unknown, from = `${ORIGIN}/provider/outreach`) {
  const waits: Promise<unknown>[] = []
  run.listeners.get('message')?.({ data, source: { url: from }, waitUntil: (work: Promise<unknown>) => { waits.push(work) } })
  await Promise.all(waits)
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }

describe('where the offline app shell runs', () => {
  it('names the same hosts as the portal: Outreach\'s own sites and the hospital EHR\'s, and no other', () => {
    const hosts = /OFFLINE_SHELL_HOSTS = Object\.freeze\((\[[^\]]*\])\)/.exec(pushScript)?.[1]
    const listed = JSON.parse((hosts ?? '[]').replace(/'/g, '"')) as string[]
    expect(listed).toEqual(['outreach.healthidentitydirectory.com', 'outreach.staging.healthidentitydirectory.com', 'ehr.healthidentitydirectory.com',
      'ehr.staging.healthidentitydirectory.com'])
    for (const host of listed) expect(offlineShellHere(host)).toBe(true)
    // The shell's own list of the EHR's sites is the same as the portal's.
    const ehrHosts = /EHR_HOSTS = Object\.freeze\((\[[^\]]*\])\)/.exec(shellScript)?.[1]
    expect(JSON.parse((ehrHosts ?? '[]').replace(/'/g, '"'))).toEqual(listed.filter(host => offlineShellSite(host) === 'ehr'))
    for (const host of ['lab.healthidentitydirectory.com', 'pharmacy.healthidentitydirectory.com', 'app.healthidentitydirectory.com',
      'migrate.staging.healthidentitydirectory.com', 'admin.healthidentitydirectory.com', 'localhost']) expect(offlineShellHere(host)).toBe(false)
    // Only Outreach's own site starts it as the page loads; the EHR's from its Outreach page.
    expect(offlineShellAtStart('outreach.healthidentitydirectory.com')).toBe(true)
    expect(offlineShellAtStart('ehr.healthidentitydirectory.com')).toBe(false)
  })

  it('handles no request at all on any other site', () => {
    const run = worker({}, 'lab.healthidentitydirectory.com')
    expect([...run.listeners.keys()].sort()).toEqual(['notificationclick', 'push'])
  })

  it('on Outreach\'s site, listens for the worker\'s start, requests and the page\'s message, besides push', () => {
    const run = worker()
    expect([...run.listeners.keys()].sort()).toEqual(['activate', 'fetch', 'install', 'message', 'notificationclick', 'push'])
  })
})

describe('what it touches', () => {
  const route = (path: string, options: { mode?: string; method?: string; origin?: string } = {}) => {
    const run = worker()
    return (run.context.shellRoute as (request: unknown) => string)({ url: new URL(path, options.origin ?? ORIGIN).href, method: options.method ?? 'GET', mode: options.mode ?? 'cors' })
  }
  it.each([
    ['a page opened', '/provider/outreach', { mode: 'navigate' }, 'navigate'],
    ['the front page opened', '/', { mode: 'navigate' }, 'navigate'],
    ['a build file', ENTRY, {}, 'asset'],
    ['a build font', '/assets/figtree-latin-wght-normal-AbCdEf12.woff2', {}, 'asset'],
    ['an API read', '/api/v1/outreach/registration-cases', {}, 'network'],
    ['an API address opened as a page', '/api/v1/auth/session', { mode: 'navigate' }, 'network'],
    ['a registration sent', '/api/v1/outreach/registration-cases', { method: 'POST' }, 'network'],
    ['a page sent as a form', '/provider/outreach', { mode: 'navigate', method: 'POST' }, 'network'],
    ['another site\'s page', '/provider/outreach', { mode: 'navigate', origin: 'https://ehr.healthidentitydirectory.com' }, 'network'],
    ['another site\'s file', ENTRY, { origin: 'https://cdn.example.test' }, 'network'],
    ['a build file with a query', `${ENTRY}?v=1`, {}, 'network'],
    ['a file not named by its hash', '/assets/index.js', {}, 'network'],
    ['an icon', '/icons/icon-192.png', {}, 'network'],
    ['the worker itself', '/sw.js', {}, 'network'],
    ['the manifest', '/health-id.webmanifest', {}, 'network'],
  ])('%s: %s is %s', (_name, path, options, expected) => {
    expect(route(path, options)).toBe(expected)
  })

  it('leaves an API request to the browser and keeps nothing of it', async () => {
    const run = worker({ '/api/v1/outreach/registration-cases': [js('[]')] })
    const sent = request(run, '/api/v1/outreach/registration-cases')
    expect(sent.answer).toBeUndefined()
    await sent.settled()
    expect(run.network).not.toHaveBeenCalled()
    expect(run.caches.size).toBe(0)
  })
})

describe('a page opened', () => {
  it('online: is the network\'s own answer, unchanged, and the app page is kept from it', async () => {
    const fresh = html(shellHtml())
    const run = worker({ '/provider/outreach': [fresh], [ENTRY]: [js()], [STYLE]: [css()] })
    const sent = request(run, '/provider/outreach', { mode: 'navigate' })
    expect(await sent.answer).toBe(fresh)
    await sent.settled()
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, '/provider/outreach'].sort())
    expect(await (await run.cache().match('/provider/outreach'))!.text()).toBe(shellHtml())
  })

  it('online, but the files it names can\'t be had: nothing is kept (never a page that opens blank with no signal)', async () => {
    const run = worker({ '/provider/outreach': [html(shellHtml())], [ENTRY]: [js()] })
    await request(run, '/provider/outreach', { mode: 'navigate' }).settled()
    expect(run.cache().paths()).toEqual([ENTRY])
  })

  it('online but slow (over 4 seconds): the app page kept, and the network\'s answer waiting beside it with its files', async () => {
    const run = worker({ [ENTRY]: [js()], [STYLE]: [css()] })
    await run.cache().put('/provider/outreach', new Response(shellHtml('/assets/index-OldOld12.js'), { headers: { 'content-type': 'text/html' } }))
    let answerNetwork: (response: Response) => void = () => undefined
    run.network.mockImplementationOnce(() => new Promise<Response>(resolve => { answerNetwork = resolve }))
    const sent = request(run, '/provider/sign-in', { mode: 'navigate' })
    await flush()
    expect(run.timers.map(timer => timer.ms)).toEqual([4000])
    run.timers[0]!.fire()
    expect(await (await sent.answer)!.text()).toBe(shellHtml('/assets/index-OldOld12.js'))
    answerNetwork(html(shellHtml()))
    await sent.settled()
    expect(await (await run.cache().match('/provider/outreach'))!.text()).toBe(shellHtml('/assets/index-OldOld12.js'))
    expect(await (await run.cache().match(NEXT))!.text()).toBe(shellHtml())
    expect(run.cache().paths()).toEqual(expect.arrayContaining([ENTRY, STYLE]))
    // The next page opened gives the network longer: a phone on slow signal gets the new release then.
    request(run, '/provider/outreach', { mode: 'navigate' })
    await flush()
    expect(run.timers.map(timer => timer.ms)).toEqual([4000, 8000])
  })

  it('online but slow, a new release whose files can\'t be had: the old app page stays kept (no blank page offline)', async () => {
    const run = worker()
    const old = shellHtml('/assets/index-OldOld12.js')
    await run.cache().put('/provider/outreach', new Response(old, { headers: { 'content-type': 'text/html' } }))
    let answerNetwork: (response: Response) => void = () => undefined
    run.network.mockImplementationOnce(() => new Promise<Response>(resolve => { answerNetwork = resolve }))
    const sent = request(run, '/provider/outreach', { mode: 'navigate' })
    await flush()
    run.timers[0]!.fire()
    expect(await (await sent.answer)!.text()).toBe(old)
    answerNetwork(html(shellHtml()))
    await sent.settled()
    expect(await (await run.cache().match('/provider/outreach'))!.text()).toBe(old)
  })

  it('with no signal: the app page kept, whatever page of the site was opened', async () => {
    const run = worker()
    await run.cache().put('/provider/outreach', new Response(shellHtml(), { headers: { 'content-type': 'text/html' } }))
    for (const path of ['/provider/outreach', '/', '/provider']) {
      const sent = request(run, path, { mode: 'navigate' })
      expect(await (await sent.answer)!.text()).toBe(shellHtml())
      await sent.settled()
    }
  })

  it('with no signal and nothing kept: the browser\'s own page, as before', async () => {
    const run = worker()
    const sent = request(run, '/provider/outreach', { mode: 'navigate' })
    await expect(sent.answer).rejects.toThrow()
    await sent.settled()
  })

  it('never keeps the front page (a landing page or a move to the workspace), another page, or an error', async () => {
    const run = worker({
      '/': [html(shellHtml())],
      '/provider/outreach': [html(LANDING), html(shellHtml(), 500), basic(Response.redirect(`${ORIGIN}/provider`, 302))],
    })
    for (const path of ['/', '/provider/outreach', '/provider/outreach', '/provider/outreach']) {
      const sent = request(run, path, { mode: 'navigate' })
      await sent.answer?.catch(() => undefined)
      await sent.settled()
    }
    expect(run.cache().paths()).toEqual([])
  })
})

describe('a new release', () => {
  const OLD_ENTRY = '/assets/index-OldOld12.js'
  const OLD = shellHtml(OLD_ENTRY, '/assets/index-OldCss12.css')
  const OLD_FILES = [OLD_ENTRY, '/assets/index-OldCss12.css', '/assets/Outreach-OldChk12.js']
  const opened = (assets: string[]) => ({ type: 'hid-outreach-keep', assets, opened: true })
  const pageKept = async (run: Run, where = '/provider/outreach') => (await run.cache().match(where))?.text()

  /** The old release kept in full an hour ago, and the new one's page just opened from the network. */
  async function openedNew(answers: Record<string, Answer[]>) {
    const run = worker({ '/provider/outreach': [html(shellHtml())], ...answers })
    const long = String(Date.now() - 60 * 60 * 1000)
    await run.cache().put('/provider/outreach', new Response(OLD, { headers: { 'content-type': 'text/html', 'x-hid-kept-at': long } }))
    for (const path of OLD_FILES) await run.cache().put(path, new Response('old', { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': long } }))
    const sent = request(run, '/provider/outreach', { mode: 'navigate' })
    expect(await (await sent.answer)!.text()).toBe(shellHtml())
    await sent.settled()
    return run
  }
  /** What opens with no signal, and whether each file its page names is there. */
  async function withNoSignal(run: Run) {
    const page = await (await request(run, '/provider/outreach', { mode: 'navigate' }).answer)!.text()
    return { page, whole: [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].every(match => run.cache().paths().includes(match[1]!)) }
  }

  it('takes the old one\'s place once Outreach has opened with every file kept, and the files only the old one used go', async () => {
    const run = await openedNew({ [ENTRY]: [js()], [STYLE]: [css()], [CHUNK]: [js()] })
    expect(await pageKept(run)).toBe(OLD)
    expect(await pageKept(run, NEXT)).toBe(shellHtml())
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([ENTRY, CHUNK, STYLE, '/provider/outreach'].sort())
    expect(await withNoSignal(run)).toEqual({ page: shellHtml(), whole: true })
  })

  it('with none kept yet, a page kept late never loses the files of its own that came first', async () => {
    const run = worker({ '/provider/outreach': [html(shellHtml())], [STYLE]: [css()] })
    // The first visit, on weak signal, kept all but one of its files, so no page: Outreach's own code is one of them.
    const before = String(Date.now() - 20 * 60 * 1000)
    for (const path of [ENTRY, CHUNK]) await run.cache().put(path, new Response('new', { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': before } }))
    const page = request(run, '/provider/outreach', { mode: 'navigate' })
    expect(await (await page.answer)!.text()).toBe(shellHtml())
    await page.settled()
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([ENTRY, CHUNK, STYLE, '/provider/outreach'].sort())
    expect(await withNoSignal(run)).toEqual({ page: shellHtml(), whole: true })
  })

  it('whose page came on weak signal without its files: the old one still opens with no signal', async () => {
    const run = await openedNew({})
    expect(await withNoSignal(run)).toEqual({ page: OLD, whole: true })
    expect(run.cache().paths()).toEqual([...OLD_FILES, '/provider/outreach', NEXT].sort())
  })

  it.each([
    ['a file it loaded can\'t be kept', opened([ENTRY, STYLE, CHUNK])],
    ['it hasn\'t opened as far as Outreach', { type: 'hid-outreach-keep', assets: [ENTRY, STYLE] }],
    ['the page opened is the old one\'s', opened(OLD_FILES)],
  ])('waits, and the old one still opens with no signal, while %s', async (_, said) => {
    const run = await openedNew({ [ENTRY]: [js()], [STYLE]: [css()] })
    await message(run, said)
    expect(await withNoSignal(run)).toEqual({ page: OLD, whole: true })
    expect(await pageKept(run, NEXT)).toBe(shellHtml())
  })

  it('opened before this worker took over: its page is asked for, then takes the old one\'s place', async () => {
    const run = await openedNew({ [ENTRY]: [js()], [STYLE]: [css()], '/provider/outreach': [html(shellHtml()), html(shellHtml())] })
    await run.cache().delete(NEXT)
    await message(run, opened([ENTRY, STYLE]))
    expect(await withNoSignal(run)).toEqual({ page: shellHtml(), whole: true })
    expect(await pageKept(run, NEXT)).toBeUndefined()
  })

  it('on a phone too full for both: the old one stays whole, what the new one had filled is given back, and it is tried again later', async () => {
    const files = () => ({ [ENTRY]: [js()], [STYLE]: [css()], [CHUNK]: [js()] })
    const run = await openedNew(files())
    // Room for the page that waits and two of its three files.
    run.cache().room = OLD_FILES.length + 4
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([...OLD_FILES, '/provider/outreach', FULL].sort())
    expect(await withNoSignal(run)).toEqual({ page: OLD, whole: true })
    // Files loaded meanwhile, and the page opened again, don't fill it again.
    const again = (at: Run) => {
      at.network.mockImplementation(async (input: string | { url: string }) => {
        const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
        return path === '/provider/outreach' ? html(shellHtml()) : path === STYLE ? css() : js()
      })
      return request(at, '/provider/outreach', { mode: 'navigate' })
    }
    await again(run).settled()
    await request(run, CHUNK).settled()
    expect(run.cache().paths()).toEqual([...OLD_FILES, '/provider/outreach', FULL].sort())
    // Later, with room made on the phone: it takes the old one's place.
    run.cache().room = Infinity
    await run.cache().put(FULL, new Response('', { headers: { 'x-hid-kept-at': String(Date.now() - 11 * 60 * 1000) } }))
    await again(run).settled()
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([ENTRY, CHUNK, STYLE, '/provider/outreach'].sort())
    expect(await withNoSignal(run)).toEqual({ page: shellHtml(), whole: true })
  })

  /** A kept copy, from `minutes` ago. */
  const from = (minutes: number, body = 'old', type = 'text/javascript') => new Response(body, { headers: { 'content-type': type, 'x-hid-kept-at': String(Date.now() - minutes * 60_000) } })
  const PICTURE = '/assets/map-PiCtUr12.png'
  const [A, B] = [[...OLD_FILES, '/provider/outreach'], [ENTRY, STYLE, CHUNK, '/provider/outreach']]

  it('on a full phone, a file of it still arriving as the room is given back doesn\'t take that room again', async () => {
    const run = await openedNew({ [ENTRY]: [js()], [STYLE]: [css()] })
    run.cache().slow = true
    run.cache().room = OLD_FILES.length + 4
    let arrives: (body: ArrayBuffer) => void = () => undefined
    const body = new Promise<ArrayBuffer>(resolve => { arrives = resolve })
    run.network.mockImplementation(async (input: string | { url: string }) => {
      const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
      if (path !== PICTURE) return path === STYLE ? css() : js()
      return Object.defineProperty(js(), 'arrayBuffer', { value: () => body })
    })
    // The picture's answer has begun when the others no longer fit; the rest of it comes after.
    const said = message(run, opened([PICTURE, ENTRY, STYLE, CHUNK]))
    for (let i = 0; i < 80; i += 1) await new Promise(resolve => { setImmediate(resolve) })
    arrives(new ArrayBuffer(1))
    await said
    expect(run.cache().paths()).toEqual([...A, FULL].sort())
  })

  it('on a full phone, what a release that never took over left goes too, once Outreach has opened with the one kept', async () => {
    const run = await openedNew({})
    await run.cache().delete(NEXT)
    await message(run, opened(OLD_FILES))
    // Kept yesterday of a release replaced since by this one, which doesn't fit beside it.
    await run.cache().put('/assets/index-BetWeen1.js', from(24 * 60))
    await run.cache().put(NEXT, from(5, shellHtml(), 'text/html'))
    run.cache().room = run.cache().entries.size
    run.network.mockImplementation(async (input: string | { url: string }) => (String(typeof input === 'string' ? input : input.url).endsWith(STYLE) ? css() : js()))
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([...A, FULL].sort())
  })

  it.each([
    ['kept long after the phone was last too full', 60],
    ['kept while this phone\'s clock was ahead', -180],
  ])('on a full phone, never loses a file of the release kept: %s', async (_, minutes) => {
    const run = await openedNew({})
    await run.cache().delete(NEXT)
    await run.cache().put(FULL, from(3 * 24 * 60, '', 'text/plain'))
    for (const path of OLD_FILES) await run.cache().put(path, from(minutes))
    await message(run, opened(OLD_FILES))
    run.cache().room = run.cache().entries.size
    run.network.mockImplementation(async () => js())
    await request(run, '/assets/Export-OldExp12.js').settled()
    expect(run.cache().paths()).toEqual([...A, FULL].sort())
    // And as a new release's file doesn't fit.
    await run.cache().delete(FULL)
    await run.cache().put(NEXT, from(0, shellHtml(), 'text/html'))
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([...A, FULL].sort())
  })

  describe('on a nearly full phone, coming from the worker that noted neither a release\'s files nor another\'s coming', () => {
    const OLD_LATER = '/assets/NoSignal-OldLat12.js'
    /** What that worker left: the old release, a file of it loaded after its page was last opened, and `left` of the new one, kept a minute ago. */
    async function fromLive(left: string[], roomFor: number) {
      const run = worker({ '/provider/outreach': [html(shellHtml())] })
      for (const path of OLD_FILES) await run.cache().put(path, from(3 * 24 * 60))
      await run.cache().put('/provider/outreach', from(40, OLD, 'text/html'))
      await run.cache().put(OLD_LATER, from(39))
      for (const path of left) await run.cache().put(path, from(1))
      run.cache().room = run.cache().entries.size + roomFor
      await lifecycle(run, 'install')
      run.network.mockImplementation(async (input: string | { url: string }) => (String(typeof input === 'string' ? input : input.url).endsWith(STYLE) ? css() : js()))
      return run
    }
    const WHOLE = [...A, OLD_LATER, FULL].sort()

    it.each([
      ['its first script', [ENTRY, CHUNK], 1], ['its styles', [STYLE, CHUNK], 1],
      ['its first script, with no room even to note that it came', [ENTRY, CHUNK], 0], ['its styles, with no room even to note that it came', [STYLE, CHUNK], 0],
      ['only a small one, its first script and styles being too big', [CHUNK], 1], ['only a small one, with no room even to note that it came', [CHUNK], 0],
    ])('gives back what was left of the new one too: %s', async (_, left, room) => {
      const run = await fromLive(left, room)
      await message(run, opened([ENTRY, STYLE, CHUNK]))
      expect(run.cache().paths()).toEqual(WHOLE)
      run.network.mockRejectedValue(new TypeError('Failed to fetch'))
      expect(await withNoSignal(run)).toEqual({ page: OLD, whole: true })
    })

    it('the same once the old one has been opened again with no signal, and its files noted', async () => {
      const run = await fromLive([ENTRY, CHUNK], 1)
      await run.cache().delete(FULL)
      run.cache().room = Infinity
      for (const path of [ENTRY, CHUNK]) await run.cache().put(path, from(1))
      await run.cache().put(NEXT, from(0, shellHtml(), 'text/html'))
      await message(run, opened([...OLD_FILES, OLD_LATER]))
      run.cache().room = run.cache().entries.size
      await message(run, opened([ENTRY, STYLE, CHUNK]))
      expect(run.cache().paths()).toEqual(WHOLE)
    })

    it('never loses what the old one loaded just before, where the new one\'s first file says when that came', async () => {
      const run = await fromLive([], 1)
      await run.cache().delete(FULL)
      run.cache().room = Infinity
      await run.cache().put('/assets/Export-OldExp12.js', from(3))
      for (const path of [ENTRY, CHUNK]) await run.cache().put(path, from(1))
      await run.cache().put(NEXT, from(0, shellHtml(), 'text/html'))
      run.cache().room = run.cache().entries.size
      await message(run, opened([ENTRY, STYLE, CHUNK]))
      expect(run.cache().paths()).toEqual([...WHOLE, '/assets/Export-OldExp12.js'].sort())
    })

    it.each([['its page came with this worker', true], ['the worker before this one kept it', false]])('with no other release, never loses what the one kept loads later, on a first opening long after its page (%s)', async (_, now) => {
      const run = worker(now ? { '/provider/outreach': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] } : {})
      if (now) await lifecycle(run, 'install')
      // Signing in took a while: the page and what it names were kept 12 minutes ago.
      for (const [path, body, type] of [[ENTRY, 'new', 'text/javascript'], [STYLE, 'new', 'text/css'], ['/provider/outreach', shellHtml(), 'text/html']] as const) await run.cache().put(path, from(12, body, type))
      run.network.mockImplementation(async (input: string | { url: string }) => {
        const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
        return path === '/provider/outreach' ? html(shellHtml()) : js()
      })
      const own = [CHUNK, '/assets/NoSignal-NewLat12.js', '/assets/Export-NewExp12.js']
      run.cache().room = run.cache().entries.size + own.length
      const lost = () => [...B, ...own].filter(path => !run.cache().paths().includes(path))
      for (const path of [...own, PICTURE]) { const sent = request(run, path); await sent.answer; await sent.settled() }
      expect(lost()).toEqual([])
      await message(run, opened([ENTRY, STYLE, ...own, PICTURE]))
      expect(lost()).toEqual([])
      expect(run.cache().paths()).not.toContain(PICTURE)
    })

    it('a release opened for the first time in the last minutes keeps all of its files', async () => {
      const run = await fromLive([], 1)
      await run.cache().delete(FULL)
      run.cache().room = Infinity
      for (const path of [...OLD_FILES, OLD_LATER]) await run.cache().put(path, from(4))
      await run.cache().put('/provider/outreach', from(5, OLD, 'text/html'))
      await run.cache().put(NEXT, from(0, shellHtml(), 'text/html'))
      run.cache().room = run.cache().entries.size
      await message(run, opened([ENTRY, STYLE, CHUNK]))
      expect(run.cache().paths()).toEqual(WHOLE)
    })

    it('never loses the old one\'s own files, though its page doesn\'t name one that the new one\'s page does', async () => {
      const run = await fromLive([], 1)
      await run.cache().delete(FULL)
      run.cache().room = Infinity
      // Long kept by the old release, which loads it later than the new one does.
      await run.cache().put(STYLE, from(2 * 24 * 60))
      await run.cache().put('/assets/Export-OldExp12.js', from(24 * 60))
      await run.cache().put(NEXT, from(0, shellHtml(), 'text/html'))
      run.cache().room = run.cache().entries.size
      await message(run, opened([ENTRY, STYLE, CHUNK]))
      expect(run.cache().paths()).toEqual([...WHOLE, STYLE, '/assets/Export-OldExp12.js'].sort())
    })
  })

  it('on a full phone, the release kept still keeps its own files in the room the other gave back', async () => {
    const run = await openedNew({})
    await run.cache().delete(NEXT)
    await run.cache().delete(OLD_FILES[2]!)
    await run.cache().put(FULL, from(1, '', 'text/plain'))
    run.network.mockImplementation(async () => js())
    await message(run, opened(OLD_FILES))
    expect(run.cache().paths()).toEqual([...A, FULL].sort())
  })

  it('taking the old one\'s place just as the phone fills up: one of the two is always whole', async () => {
    const ended = new Set<string>()
    for (let later = 0; later < 40; later += 1) {
      const run = await openedNew({})
      for (const path of [ENTRY, STYLE, CHUNK]) await run.cache().put(path, from(0))
      run.cache().slow = true
      run.cache().room = run.cache().entries.size
      run.network.mockImplementation(async () => js())
      const said = message(run, opened([ENTRY, STYLE, CHUNK]))
      for (let i = 0; i < later; i += 1) await new Promise(resolve => { setImmediate(resolve) })
      await request(run, PICTURE).settled()
      await said
      const paths = run.cache().paths()
      const page = await pageKept(run)
      ended.add(page === OLD ? 'old' : 'new')
      expect([later, (page === OLD ? A : B).filter(path => !paths.includes(path))]).toEqual([later, []])
    }
    expect(ended).toEqual(new Set(['old', 'new']))
  })

  it('said to have opened twice at once, with a cut list: keeps the file the list left out', async () => {
    for (let later = 0; later < 40; later += 1) {
      const run = await openedNew({ [ENTRY]: [js()], [STYLE]: [css()] })
      await run.cache().put(NEXT, from(30, shellHtml(), 'text/html'))
      await run.cache().put(CHUNK, from(30))
      run.cache().slow = true
      const first = message(run, opened([ENTRY, STYLE]))
      for (let i = 0; i < later; i += 1) await new Promise(resolve => { setImmediate(resolve) })
      await message(run, opened([ENTRY, STYLE]))
      await first
      expect([later, run.cache().paths()]).toEqual([later, [...B].sort()])
    }
  })

  it('a first release that doesn\'t fit leaves nothing behind', async () => {
    const run = worker({ '/provider/outreach': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] })
    run.cache().room = 1
    await lifecycle(run, 'install')
    expect(run.cache().paths()).toEqual([FULL])
  })

  it('keeps a file of its own that the page didn\'t name when it took the old one\'s place (the browser\'s list is cut short)', async () => {
    const run = await openedNew({ [ENTRY]: [js()], [STYLE]: [css()] })
    const long = String(Date.now() - 30 * 60 * 1000)
    // The page came half an hour ago, and its "No signal" page just after it.
    await run.cache().put(NEXT, new Response(shellHtml(), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': long } }))
    await run.cache().put(CHUNK, new Response('new', { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': long } }))
    await message(run, opened([ENTRY, STYLE]))
    expect(run.cache().paths()).toEqual([ENTRY, CHUNK, STYLE, '/provider/outreach'].sort())
  })

  it('taken back before it was opened no longer waits', async () => {
    const run = await openedNew({ '/provider/outreach': [html(shellHtml()), html(OLD)] })
    await request(run, '/provider/outreach', { mode: 'navigate' }).settled()
    expect(await pageKept(run)).toBe(OLD)
    expect(await pageKept(run, NEXT)).toBeUndefined()
  })
})

describe('a build file', () => {
  it('is the network\'s the first time, kept, then the copy kept, with no request', async () => {
    const run = worker({ [ENTRY]: [js('export const a = 1')] })
    const first = request(run, ENTRY)
    expect(await (await first.answer)!.text()).toBe('export const a = 1')
    await first.settled()
    const second = request(run, ENTRY)
    const copy = (await second.answer)!
    expect(await copy.text()).toBe('export const a = 1')
    expect(copy.headers.get('content-type')).toBe('text/javascript')
    expect(run.network).toHaveBeenCalledTimes(1)
  })

  it('is never kept when the network answers a page in its place (the site\'s fallback) or an error', async () => {
    const run = worker({ [ENTRY]: [html(shellHtml()), basic(new Response('no', { status: 404, headers: { 'content-type': 'text/plain' } }))] })
    for (let i = 0; i < 2; i += 1) {
      const sent = request(run, ENTRY)
      await sent.answer
      await sent.settled()
    }
    expect(run.cache().paths()).toEqual([])
  })
})

describe('as a new worker starts', () => {
  it('takes over at once, keeps the app page and the files it names, and deletes only its own older caches', async () => {
    const other = new FakeCache()
    const run = worker({ '/provider/outreach': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] },
      new URL(ORIGIN).hostname, { 'hid-outreach-shell-v0': new FakeCache(), 'someone-else': other })
    await lifecycle(run, 'install')
    expect(run.self.skipWaiting).toHaveBeenCalledTimes(1)
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, '/provider/outreach'].sort())
    await lifecycle(run, 'activate')
    expect([...run.caches.keys()].sort()).toEqual(['hid-outreach-shell-v1', 'someone-else'])
    expect(run.self.clients.claim).toHaveBeenCalledTimes(1)
  })

  it('starts with no signal without failing, keeping nothing', async () => {
    const run = worker()
    await lifecycle(run, 'install')
    expect(run.cache().paths()).toEqual([])
  })
})

describe('the page\'s message', () => {
  it('keeps the build files it names, and nothing else it names', async () => {
    const run = worker({ '/provider/outreach': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()],
      [CHUNK]: [js()] })
    await message(run, { type: 'hid-outreach-keep', assets: [CHUNK, '/api/v1/auth/session', 'https://cdn.example.test/assets/x-AbCdEf12.js', '/icons/icon-192.png', 42] })
    expect(run.cache().paths()).toEqual([ENTRY, CHUNK, STYLE, '/provider/outreach'].sort())
    expect(run.network.mock.calls.map(([input]) => String(input))).not.toContain('/api/v1/auth/session')
  })

  it('ignores a message from another site or of another kind', async () => {
    const run = worker({ [CHUNK]: [js()] })
    await message(run, { type: 'hid-outreach-keep', assets: [CHUNK] }, 'https://evil.example/')
    await message(run, { type: 'something-else', assets: [CHUNK] })
    expect(run.network).not.toHaveBeenCalled()
  })
})

/*
 * On the hospital EHR's site (owner, 14 December 2026: "yes make hospital EHR open offline too"), for a hospital
 * outreach team member: the same shell, but with signal the EHR is always the network's own answer, however slow; the
 * app page kept (its workspace's, /provider/clinical) is used only when there is no connection at all.
 */
describe('on the hospital EHR\'s site', () => {
  const EHR = 'https://ehr.healthidentitydirectory.com'
  const ehrWorker = (answers: Record<string, Answer[]> = {}) => worker(answers, new URL(EHR).hostname)

  it('listens for the worker\'s start, requests and the page\'s message, besides push', () => {
    expect([...ehrWorker().listeners.keys()].sort()).toEqual(['activate', 'fetch', 'install', 'message', 'notificationclick', 'push'])
  })

  it('as it starts, keeps the EHR\'s own app page and the files it names, and nothing else', async () => {
    const run = ehrWorker({ '/provider/clinical': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] })
    await lifecycle(run, 'install')
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, '/provider/clinical'].sort())
    expect(run.network.mock.calls.map(([input]) => String(input))).not.toContain('/provider/outreach')
  })

  it('online, however slow: the network\'s own answer, never the page kept, and no time limit is set', async () => {
    const run = ehrWorker({ [ENTRY]: [js()], [STYLE]: [css()] })
    await run.cache().put('/provider/clinical', new Response(shellHtml('/assets/index-OldOld12.js'), { headers: { 'content-type': 'text/html', 'x-hid-opened-at': String(Date.now() - 24 * 60 * 60 * 1000) } }))
    let answerNetwork: (response: Response) => void = () => undefined
    run.network.mockImplementationOnce(() => new Promise<Response>(resolve => { answerNetwork = resolve }))
    const sent = request(run, '/provider/clinical/patients', { mode: 'navigate', origin: EHR })
    await flush()
    expect(run.timers).toEqual([])
    const fresh = html(shellHtml())
    answerNetwork(fresh)
    expect(await sent.answer).toBe(fresh)
    await sent.settled()
    // Outreach was opened here yesterday: kept in place of the old one once its Outreach page has opened.
    expect(await (await run.cache().match('/provider/clinical'))!.text()).toBe(shellHtml('/assets/index-OldOld12.js'))
    await message(run, { type: 'hid-outreach-keep', assets: [ENTRY, STYLE], opened: true }, `${EHR}/provider/clinical/outreach`)
    expect(await (await run.cache().match('/provider/clinical'))!.text()).toBe(shellHtml())
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, '/provider/clinical'].sort())
  })

  it.each([['never', undefined], ['last opened over 14 days ago', String(Date.now() - 15 * 24 * 60 * 60 * 1000)]])('where Outreach was %s, the newest release is the one kept: nobody is handed an old EHR', async (_, openedAt) => {
    const run = ehrWorker({ '/provider/patients': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] })
    const long = { 'content-type': 'text/html', 'x-hid-kept-at': String(Date.now() - 60 * 60 * 1000), ...(openedAt ? { 'x-hid-opened-at': openedAt } : {}) }
    await run.cache().put('/provider/clinical', new Response(shellHtml('/assets/index-OldOld12.js'), { headers: long }))
    await run.cache().put('/assets/index-OldOld12.js', new Response('old', { headers: { ...long, 'content-type': 'text/javascript' } }))
    await request(run, '/provider/patients', { mode: 'navigate', origin: EHR }).settled()
    expect(await (await run.cache().match('/provider/clinical'))!.text()).toBe(shellHtml())
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, '/provider/clinical'].sort())
  })

  it('the same on weak signal: the old one stays until the new one\'s own files are kept', async () => {
    const run = ehrWorker({ '/provider/patients': [html(shellHtml())], [ENTRY]: [js()] })
    await run.cache().put('/provider/clinical', new Response(shellHtml('/assets/index-OldOld12.js'), { headers: { 'content-type': 'text/html' } }))
    await request(run, '/provider/patients', { mode: 'navigate', origin: EHR }).settled()
    expect(await (await run.cache().match('/provider/clinical'))!.text()).toBe(shellHtml('/assets/index-OldOld12.js'))
  })

  it('a file that comes long after its page never undoes that Outreach has opened with it since', async () => {
    const SHARED = '/assets/vendor-ShArEd12.js'
    const run = ehrWorker({ '/provider/patients': [html(shellHtml())], [STYLE]: [css(), css()] })
    const long = String(Date.now() - 60 * 60 * 1000)
    await run.cache().put('/provider/clinical', new Response(shellHtml('/assets/index-OldOld12.js'), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': long } }))
    await run.cache().put(SHARED, new Response('shared', { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': long } }))
    let arrives: (response: Response) => void = () => undefined
    run.network.mockImplementationOnce(async () => html(shellHtml())).mockImplementationOnce(() => new Promise<Response>(resolve => { arrives = resolve }))
    const sent = request(run, '/provider/patients', { mode: 'navigate', origin: EHR })
    await flush()
    await run.cache().put(ENTRY, js())
    await message(run, { type: 'hid-outreach-keep', assets: [ENTRY, STYLE, SHARED], opened: true }, `${EHR}/provider/clinical/outreach`)
    const now = async () => (await run.cache().match('/provider/clinical'))!
    expect(Number((await now()).headers.get('x-hid-opened-at'))).toBeGreaterThan(0)
    arrives(js())
    await sent.settled()
    expect(await (await now()).text()).toBe(shellHtml())
    expect(Number((await now()).headers.get('x-hid-opened-at'))).toBeGreaterThan(0)
    expect(run.cache().paths()).toContain(SHARED)
  })

  it('Outreach opened while this device\'s clock was a year ahead: the newest release is still the one kept', async () => {
    const run = ehrWorker({ '/provider/patients': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] })
    const ahead = String(Date.now() + 365 * 24 * 60 * 60 * 1000)
    await run.cache().put('/provider/clinical', new Response(shellHtml('/assets/index-OldOld12.js'), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': '5', 'x-hid-opened-at': ahead } }))
    await request(run, '/provider/patients', { mode: 'navigate', origin: EHR }).settled()
    expect(await (await run.cache().match('/provider/clinical'))!.text()).toBe(shellHtml())
  })

  it('Outreach opened again with the release kept: it is protected from then', async () => {
    const run = ehrWorker()
    await run.cache().put('/provider/clinical', new Response(shellHtml(), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': '5' } }))
    await message(run, { type: 'hid-outreach-keep', assets: [ENTRY, STYLE], opened: true }, `${EHR}/provider/clinical/outreach`)
    const copy = await run.cache().match('/provider/clinical')
    expect([await copy!.text(), copy!.headers.get('x-hid-kept-at')]).toEqual([shellHtml(), '5'])
    expect(Number(copy!.headers.get('x-hid-opened-at'))).toBeGreaterThan(Date.now() - 60_000)
  })

  it('with no signal: the app page kept, whatever EHR page was opened', async () => {
    const run = ehrWorker()
    await run.cache().put('/provider/clinical', new Response(shellHtml(), { headers: { 'content-type': 'text/html' } }))
    for (const path of ['/provider/clinical', '/provider/clinical/patients', '/', '/provider']) {
      const sent = request(run, path, { mode: 'navigate', origin: EHR })
      expect(await (await sent.answer)!.text()).toBe(shellHtml())
      await sent.settled()
    }
  })

  it('with no signal and nothing kept: the browser\'s own page, as before', async () => {
    const run = ehrWorker()
    const sent = request(run, '/provider/clinical', { mode: 'navigate', origin: EHR })
    await expect(sent.answer).rejects.toThrow()
    await sent.settled()
    expect(run.cache().paths()).toEqual([])
  })

  it('leaves every API request, patient reads included, to the browser and keeps nothing of them', async () => {
    const run = ehrWorker({ '/api/v1/ehr/patients/p-1': [js('{}')] })
    for (const [path, options] of [['/api/v1/ehr/patients/p-1', {}], ['/api/v1/ehr/patients/p-1/print', { mode: 'navigate' }],
      ['/api/v1/outreach/registration-cases', { method: 'POST' }]] as const) {
      const sent = request(run, path, { ...options, origin: EHR })
      expect(sent.answer).toBeUndefined()
      await sent.settled()
    }
    expect(run.network).not.toHaveBeenCalled()
    expect(run.caches.size).toBe(0)
  })

  it('never keeps a page that is not the app\'s own (a landing page, an error, a move elsewhere)', async () => {
    const run = ehrWorker({ '/': [html(shellHtml())], '/provider/clinical': [html(LANDING), html(shellHtml(), 500), basic(Response.redirect(`${EHR}/provider/sign-in`, 302))] })
    for (const path of ['/', '/provider/clinical', '/provider/clinical', '/provider/clinical']) {
      const sent = request(run, path, { mode: 'navigate', origin: EHR })
      await sent.answer?.catch(() => undefined)
      await sent.settled()
    }
    expect(run.cache().paths()).toEqual([])
  })
})
