// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

const ENTRY = '/assets/index.AbCdEf12.js'
const STYLE = '/assets/index.GhIjKl34.css'
/** The page Outreach opens with no signal: no release takes another's place without it. */
const CHUNK = '/assets/OfflineOutreach.MnOpQr56.js'
const ROOT = /<div id="root">[^]*?<\/div>/.exec(readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8'))![0]
/** The app's page as it is built; one from before 29 December 2026, whose files are named Name-hash, as it was then. */
const shellHtml = (entry = ENTRY, style = STYLE) => '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
  + `<script type="module" crossorigin src="${entry}"></script><link rel="stylesheet" crossorigin href="${style}"></head>`
  + `<body>${/-\w{8}\.js$/.test(entry) ? '<div id="root"></div>' : ROOT}</body></html>`
const NEXT = '/provider/outreach?next'
const css = () => basic(new Response('body{}', { headers: { 'content-type': 'text/css' } }))
const ROOM = '/provider/outreach?room'
const [KB, MB] = [1024, 1024 * 1024]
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
/** A build file of 200 KB: most of the room a release takes is in files of that size and more. */
const CODE = 'export {}'.padEnd(200 * 1024)
const js = (body = CODE) => basic(new Response(body, { headers: { 'content-type': 'text/javascript' } }))

class FakeCache {
  readonly entries = new Map<string, Response>()
  /** How many entries this phone's storage has room for (what is written only to ask for room is not one: see `bytes`). */
  room = Infinity
  /** How many bytes it has room for in all, and what a browser does with a write that doesn't fit. */
  bytes = Infinity
  full: { readonly says?: Error; readonly leaves?: 'an empty copy' | 'half a copy' | 'its room taken, unlisted' } = { says: new DOMException('Quota exceeded.', 'QuotaExceededError') }
  /** How many more writes under a path find the phone full. */
  readonly refused = new Map<string, number>()
  readonly sizes = new Map<string, number>()
  /** Whether a write that fails leaves the copy before it, as some browsers do. */
  keepsOld = false
  /** What is there but can't be read just now, and whether nothing at all can be. */
  readonly unreadable = new Set<string>()
  shut = false
  /** Every write asked for, by path, and the most ever written at once under each. */
  readonly asked: string[] = []
  readonly written = new Map<string, number>()
  /** Each call takes a turn of the event loop, as a browser's does. */
  slow = false
  private step() { return this.slow ? new Promise<void>(resolve => { setImmediate(resolve) }) : undefined }
  // Keyed by path and query, as one site's cache is (a run on the EHR's site keeps its own origin's addresses).
  private key(request: string | { url: string }) {
    const url = new URL(typeof request === 'string' ? request : request.url, ORIGIN)
    return `${ORIGIN}${url.pathname}${url.search}`
  }
  /** What was handed out: some browsers give a deleted file's room back only once nobody has its body open. */
  private readonly handed: Array<{ readonly key: string; readonly copy: Response }> = []
  open() { return [...new Set(this.handed.filter(({ copy }) => copy.body && !copy.bodyUsed).map(({ key }) => key.slice(ORIGIN.length)))].sort() }
  async match(request: string | { url: string }) {
    await this.step()
    if (this.shut) throw new DOMException('Unexpected internal error.', 'UnknownError')
    const key = this.key(request)
    const copy = this.entries.get(key)?.clone()
    if (copy && this.unreadable.has(key.slice(ORIGIN.length))) return Object.defineProperty(copy, 'arrayBuffer', { value: async () => { throw new TypeError('Failed to fetch') } })
    if (copy) this.handed.push({ key, copy })
    return copy
  }
  async put(request: string | { url: string }, response: Response) {
    await this.step()
    const key = this.key(request)
    this.asked.push(key.slice(ORIGIN.length))
    if (!this.entries.has(key) && !key.includes('?room') && this.entries.size >= this.room) throw new DOMException('Quota exceeded.', 'QuotaExceededError')
    if (this.bytes !== Infinity) {
      const body = await response.clone().arrayBuffer()
      this.written.set(key.slice(ORIGIN.length), Math.max(this.written.get(key.slice(ORIGIN.length)) ?? 0, body.byteLength))
      const [before, itsSize] = [this.entries.get(key), this.sizes.get(key)]
      // The copy before it goes first, as browsers do.
      await this.delete(key)
      const refused = this.refused.get(key.slice(ORIGIN.length)) ?? 0
      this.refused.set(key.slice(ORIGIN.length), refused - 1)
      if (refused > 0 || body.byteLength > this.left()) {
        if (before && this.keepsOld) { this.entries.set(key, before); this.sizes.set(key, itsSize ?? 0); throw this.full.says }
        const { says, leaves } = this.full
        if (leaves === 'its room taken, unlisted') this.sizes.set(key, Math.min(body.byteLength, this.left()))
        else if (leaves) this.entries.set(key, new Response(leaves === 'an empty copy' ? '' : body.slice(0, Math.floor(body.byteLength / 2)), { headers: response.headers }))
        if (says) throw says
        return
      }
      this.sizes.set(key, body.byteLength)
    }
    this.entries.set(key, response)
  }
  left() { return this.bytes - [...this.sizes.values()].reduce((sum, size) => sum + size, 0) }
  async delete(request: string | { url: string }) {
    await this.step()
    const key = this.key(request)
    if (this.entries.has(key) && this.open().includes(key.slice(ORIGIN.length))) this.sizes.set(`${key} deleted, still open`, this.sizes.get(key) ?? 0)
    this.sizes.delete(key)
    return this.entries.delete(key)
  }
  async keys() { await this.step(); return [...this.entries.keys()].map(url => ({ url })) }
  paths() { return [...this.entries.keys()].map(url => url.slice(ORIGIN.length)).sort() }
}

interface Run {
  readonly listeners: Map<string, (event: Record<string, unknown>) => void>
  readonly network: ReturnType<typeof vi.fn>
  readonly caches: Map<string, FakeCache>
  readonly self: { skipWaiting: ReturnType<typeof vi.fn>; clients: { claim: ReturnType<typeof vi.fn>; matchAll: ReturnType<typeof vi.fn> }; registration: { installing: unknown; waiting: unknown; active: unknown }; navigator?: { locks: { query: () => Promise<{ held: Array<{ name: string }> }> } } }
  /** What the worker said to the pages open here, and what it answered the page that spoke to it. */
  readonly said: unknown[]
  readonly told: unknown[]
  readonly timers: Array<{ ms: number; fire: () => void }>
  readonly cache: () => FakeCache
  readonly context: Record<string, unknown>
}

/** sw.js run on `hostname`, with the network answering each path from `answers` (in order), else a network failure. */
function worker(answers: Record<string, Answer[]> = {}, hostname = new URL(ORIGIN).hostname, existing: Record<string, FakeCache> = {}): Run {
  const listeners = new Map<string, (event: Record<string, unknown>) => void>()
  const caches = new Map<string, FakeCache>(Object.entries(existing))
  const timers: Run['timers'] = []
  const said: unknown[] = []
  const told: unknown[] = []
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
    // In place, unless a test starts it (lifecycle).
    registration: { showNotification: vi.fn(), installing: null as unknown, waiting: null as unknown, active: {} as unknown },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => [{ postMessage: (message: unknown) => { said.push(message) } }]), openWindow: vi.fn() },
  }
  const sandbox: Record<string, unknown> = {
    self, URL, Response, TextEncoder, Uint8Array, crypto, AbortController, fetch: network,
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
  // A page has said that nothing waits on this phone to be sent, unless a test says otherwise.
  if (offlineShellSite(hostname)) runInContext('nothingWaitsSince = Infinity', context)
  return { listeners, network, caches, self, said, told, timers, context, cache: () => { if (!caches.has('hid-outreach-shell-v1')) caches.set('hid-outreach-shell-v1', new FakeCache()); return caches.get('hid-outreach-shell-v1')! } }
}

/** Fires a fetch event; `answer` is what the page gets (undefined when the worker leaves it to the browser). */
function request(run: Run, path: string, { mode = 'cors', method = 'GET', origin = ORIGIN, page = '' } = {}) {
  const waits: Promise<unknown>[] = []
  let answer: Promise<Response> | undefined
  const event = {
    request: { url: new URL(path, origin).href, method, mode },
    clientId: page,
    // As a browser does: what the page is handed is being read by then, so the worker can't copy it any more.
    respondWith: (response: Promise<Response>) => { answer = response.then(given => Object.defineProperty(given, 'clone', { value: () => { throw new TypeError('Response body is already used') } })) },
    waitUntil: (work: Promise<unknown>) => { waits.push(work) },
  }
  run.listeners.get('fetch')?.(event)
  const settled = async () => { for (let i = 0; i < 5; i += 1) await Promise.allSettled(waits) }
  return { answer, settled }
}

/**
 * The worker's start, and its taking over. With something kept on the phone, the worker before it is in place until then,
 * unless `first`: then this is the first one there.
 */
async function lifecycle(run: Run, type: 'install' | 'activate', first = !run.caches.get('hid-outreach-shell-v1')?.entries.size) {
  const { registration } = run.self
  if (type === 'install') Object.assign(registration, { installing: {}, waiting: null, active: first ? null : {} })
  else Object.assign(registration, { installing: null, waiting: null, active: {} })
  const waits: Promise<unknown>[] = []
  let done = false
  run.listeners.get(type)?.({ waitUntil: (work: Promise<unknown>) => { waits.push(work) } })
  const all = Promise.all(waits).finally(() => { done = true })
  // As it starts, the worker waits a little before it asks for room: over at once here.
  while (!done) {
    await Promise.race([all.catch(() => undefined), new Promise(resolve => { setImmediate(resolve) })])
    if (type === 'install') for (const timer of run.timers.splice(0)) timer.fire()
  }
  if (type === 'install') registration.installing = null
  await all
  if (type === 'install') registration.waiting = {}
}

/** What the page sends the worker (src/outreachShell.ts). */
async function message(run: Run, data: unknown, from = `${ORIGIN}/provider/outreach`, page = '') {
  const waits: Promise<unknown>[] = []
  let done = false
  run.listeners.get('message')?.({ data, source: { url: from, id: page, postMessage: (answer: unknown) => { run.told.push(answer) } }, waitUntil: (work: Promise<unknown>) => { waits.push(work) } })
  const all = Promise.all(waits).finally(() => { done = true })
  // What it waits for before it tries again is over at once here.
  while (!done) {
    await Promise.race([all.catch(() => undefined), new Promise(resolve => { setImmediate(resolve) })])
    if (!run.self.registration.installing) for (const timer of run.timers.splice(0)) timer.fire()
  }
  await all
}

/** The files the old app page names, kept with it: a page kept without them can't open. */
async function oldFiles(run: Run) {
  for (const path of ['/assets/index-OldOld12.js', STYLE]) await run.cache().put(path, js('old'))
}

/** The worker's start on a phone short of room. What it failed with, if it did. */
const installed = (run: Run): Promise<unknown> => lifecycle(run, 'install').then(() => null, caught => caught as unknown)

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
    await run.cache().put('/provider/outreach', new Response(shellHtml('/assets/index.OldOld12.js'), { headers: { 'content-type': 'text/html' } }))
    for (const path of ['/assets/index.OldOld12.js', STYLE]) await run.cache().put(path, js('old'))
    let answerNetwork: (response: Response) => void = () => undefined
    run.network.mockImplementationOnce(() => new Promise<Response>(resolve => { answerNetwork = resolve }))
    const sent = request(run, '/provider/sign-in', { mode: 'navigate' })
    await vi.waitFor(() => expect(run.timers.map(timer => timer.ms)).toEqual([4000]))
    run.timers[0]!.fire()
    expect(await (await sent.answer)!.text()).toBe(shellHtml('/assets/index.OldOld12.js'))
    answerNetwork(html(shellHtml()))
    await sent.settled()
    expect(await (await run.cache().match('/provider/outreach'))!.text()).toBe(shellHtml('/assets/index.OldOld12.js'))
    expect(await (await run.cache().match(NEXT))!.text()).toBe(shellHtml())
    expect(run.cache().paths()).toEqual(expect.arrayContaining([ENTRY, STYLE]))
    // The next page opened gives the network longer: a phone on slow signal gets the new release then.
    request(run, '/provider/outreach', { mode: 'navigate' })
    await vi.waitFor(() => expect(run.timers.map(timer => timer.ms)).toEqual([4000, 8000]))
  })

  it('online but slow, a new release whose files can\'t be had: the old app page stays kept (no blank page offline)', async () => {
    const run = worker()
    const old = shellHtml('/assets/index.OldOld12.js')
    await run.cache().put('/provider/outreach', new Response(old, { headers: { 'content-type': 'text/html' } }))
    let answerNetwork: (response: Response) => void = () => undefined
    run.network.mockImplementationOnce(() => new Promise<Response>(resolve => { answerNetwork = resolve }))
    const sent = request(run, '/provider/outreach', { mode: 'navigate' })
    await vi.waitFor(() => expect(run.timers).toHaveLength(1))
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
    const run = await openedNew({ [ENTRY]: [js()], [STYLE]: [css()], [CHUNK]: [js()], '/provider/outreach': [html(shellHtml()), html(shellHtml())] })
    await run.cache().delete(NEXT)
    runInContext('given = making = \'\'', run.context as never)
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(await withNoSignal(run)).toEqual({ page: shellHtml(), whole: true })
    expect(await pageKept(run, NEXT)).toBeUndefined()
  })

  it('on a phone too full for both: the old one stays whole, what the new one had filled is given back, and it is tried again later', async () => {
    const files = () => ({ [ENTRY]: [js()], [STYLE]: [css()], [CHUNK]: [js()] })
    const run = await openedNew(files())
    // Room for the page that waits and two of its three files.
    run.cache().room = OLD_FILES.length + 4
    run.cache().bytes = 5 * MB
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([...OLD_FILES, '/provider/outreach'].sort())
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
    expect(run.cache().paths()).toEqual([...OLD_FILES, '/provider/outreach'].sort())
    // Later, with room made on the phone: it takes the old one's place.
    run.cache().room = Infinity
    run.cache().bytes = Infinity
    await again(run).settled()
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([ENTRY, CHUNK, STYLE, '/provider/outreach'].sort())
    expect(await withNoSignal(run)).toEqual({ page: shellHtml(), whole: true })
  })

  /** A kept copy, from `minutes` ago. */
  const from = (minutes: number, body = CODE, type = 'text/javascript') => new Response(body, { headers: { 'content-type': type, 'x-hid-kept-at': String(Date.now() - minutes * 60_000) } })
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
    expect(run.cache().paths()).toEqual([...A].sort())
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
    expect(run.cache().paths()).toEqual([...A].sort())
  })

  it.each([
    ['kept an hour ago', 60],
    ['kept while this phone\'s clock was ahead', -180],
  ])('on a full phone, never loses a file of the release kept: %s', async (_, minutes) => {
    const run = await openedNew({})
    await run.cache().delete(NEXT)
    for (const path of OLD_FILES) await run.cache().put(path, from(minutes))
    run.cache().bytes = 1 * MB
    await message(run, opened(OLD_FILES))
    run.cache().room = run.cache().entries.size
    run.network.mockImplementation(async () => js())
    await request(run, '/assets/Export-OldExp12.js').settled()
    expect(run.cache().paths()).toEqual([...A].sort())
    // And as a new release's file doesn't fit.
    run.cache().room += 1
    await run.cache().put(NEXT, from(0, shellHtml(), 'text/html'))
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([...A, NEXT].sort())
  })

  describe('on a nearly full phone, coming from a worker that noted another release\'s coming, but not a release\'s files', () => {
    const OLD_LATER = '/assets/NoSignal-OldLat12.js'
    /**
     * What that worker left: the old release, a file of it loaded after its page was last opened, and `left` of the new one,
     * kept a minute ago, just before it noted that it came.
     */
    async function fromLive(left: string[]) {
      const run = worker()
      run.network.mockImplementation(async (input: string | { url: string }) => {
        const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
        return path === '/provider/outreach' ? html(shellHtml()) : path === STYLE ? css() : js()
      })
      run.cache().bytes = 100 * MB
      for (const path of OLD_FILES) await run.cache().put(path, from(3 * 24 * 60))
      await run.cache().put('/provider/outreach', from(40, OLD, 'text/html'))
      await run.cache().put(OLD_LATER, from(39))
      for (const path of left) await run.cache().put(path, from(1))
      await run.cache().put(NEXT, from(0, shellHtml(), 'text/html'))
      return run
    }
    /** The phone is nearly full, and the new release is opened. */
    const openedFull = async (run: Run) => { run.cache().bytes = 1 * MB; await message(run, opened([ENTRY, STYLE, CHUNK])) }
    /** The old one whole. The new one's page stays noted beside it where nothing large goes with it: taking that away needs more room than it gives. */
    const WHOLE = [...A, OLD_LATER].sort()

    it.each([
      ['its first script', [ENTRY, CHUNK]], ['its styles', [STYLE, CHUNK]], ['only a small one, its first script and styles being too big', [CHUNK]],
    ])('gives back what was left of the new one too: %s', async (_, left) => {
      const run = await fromLive(left)
      await openedFull(run)
      expect(run.cache().paths()).toEqual(WHOLE)
      run.network.mockRejectedValue(new TypeError('Failed to fetch'))
      expect(await withNoSignal(run)).toEqual({ page: OLD, whole: true })
    })

    it('the same once the old one has been opened again with no signal, and its files noted', async () => {
      const run = await fromLive([ENTRY, CHUNK])
      await message(run, opened([...OLD_FILES, OLD_LATER]))
      await openedFull(run)
      expect(run.cache().paths()).toEqual(WHOLE)
    })

    it('never loses what the old one loaded just before, where the new one\'s first file says when that came', async () => {
      const run = await fromLive([ENTRY, CHUNK])
      await run.cache().put('/assets/Export-OldExp12.js', from(3))
      await openedFull(run)
      expect(run.cache().paths()).toEqual([...WHOLE, '/assets/Export-OldExp12.js'].sort())
    })

    it.each([['its page came with this worker', true], ['the worker before this one kept it', false]])('with no other release, never loses what the one kept loads later, on a first opening long after its page (%s)', async (_, now) => {
      const run = worker(now ? { '/provider/outreach': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] } : {})
      if (now) { await lifecycle(run, 'install'); await lifecycle(run, 'activate') }
      // Signing in took a while: the page and what it names were kept 12 minutes ago.
      for (const [path, body, type] of [[ENTRY, 'new', 'text/javascript'], [STYLE, 'new', 'text/css'], ['/provider/outreach', shellHtml(), 'text/html']] as const) await run.cache().put(path, from(12, body, type))
      run.network.mockImplementation(async (input: string | { url: string }) => {
        const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
        return path === '/provider/outreach' ? html(shellHtml()) : js()
      })
      const own = [CHUNK, '/assets/NoSignal-NewLat12.js', '/assets/Export-NewExp12.js']
      run.cache().room = run.cache().entries.size + own.length
      const lost = () => [...B, ...own].filter(path => !run.cache().paths().includes(path))
      if (!now) await request(run, '/provider/outreach', { mode: 'navigate' }).settled()
      for (const path of [...own, PICTURE]) { const sent = request(run, path); await sent.answer; await sent.settled() }
      expect(lost()).toEqual([])
      await message(run, opened([ENTRY, STYLE, ...own, PICTURE]))
      expect(lost()).toEqual([])
      expect(run.cache().paths()).not.toContain(PICTURE)
    })

    it('a release opened for the first time in the last minutes keeps all of its files', async () => {
      const run = await fromLive([])
      for (const path of [...OLD_FILES, OLD_LATER]) await run.cache().put(path, from(4))
      await run.cache().put('/provider/outreach', from(5, OLD, 'text/html'))
      await openedFull(run)
      expect(run.cache().paths()).toEqual([...WHOLE, NEXT].sort())
    })

    it('never loses the old one\'s own files, though its page doesn\'t name one that the new one\'s page does', async () => {
      const run = await fromLive([])
      // Long kept by the old release, which loads it later than the new one does.
      await run.cache().put(STYLE, from(2 * 24 * 60))
      await run.cache().put('/assets/Export-OldExp12.js', from(24 * 60))
      await openedFull(run)
      expect(run.cache().paths()).toEqual([...WHOLE, NEXT, STYLE, '/assets/Export-OldExp12.js'].sort())
    })

    it('with no note that another came, nothing goes that may be the old one\'s own', async () => {
      const run = await fromLive([])
      await run.cache().delete(NEXT)
      await run.cache().put('/assets/Export-OldExp12.js', from(3))
      await openedFull(run)
      expect(run.cache().paths()).toEqual([...WHOLE, '/assets/Export-OldExp12.js'].sort())
    })
  })

  it('on a full phone, the release kept still keeps its own files in the room the other gave back', async () => {
    const run = await openedNew({})
    await run.cache().delete(NEXT)
    await run.cache().delete(OLD_FILES[2]!)
    run.cache().bytes = 3 * CODE.length
    run.network.mockImplementation(async () => js())
    await message(run, opened(OLD_FILES))
    expect(run.cache().paths()).toEqual([...A].sort())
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
      for (const path of [CHUNK, PICTURE]) await run.cache().put(path, from(30))
      run.cache().slow = true
      const first = message(run, opened([ENTRY, STYLE, CHUNK]))
      for (let i = 0; i < later; i += 1) await new Promise(resolve => { setImmediate(resolve) })
      await message(run, opened([ENTRY, STYLE, CHUNK]))
      await first
      expect([later, run.cache().paths()]).toEqual([later, [...B, PICTURE].sort()])
    }
  })

  it('a first release that doesn\'t fit leaves nothing behind', async () => {
    const run = worker({ '/provider/outreach': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] })
    run.cache().room = 2
    await lifecycle(run, 'install')
    expect(run.cache().paths()).toEqual([])
  })

  it('keeps a file of its own that the page didn\'t name when it took the old one\'s place (the browser\'s list is cut short)', async () => {
    const run = await openedNew({ [ENTRY]: [js()], [STYLE]: [css()] })
    const long = String(Date.now() - 30 * 60 * 1000)
    // The page came half an hour ago, and a file of it just after it.
    await run.cache().put(NEXT, new Response(shellHtml(), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': long } }))
    for (const path of [CHUNK, PICTURE]) await run.cache().put(path, new Response('new', { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': long } }))
    await message(run, opened([ENTRY, STYLE, CHUNK]))
    expect(run.cache().paths()).toEqual([ENTRY, CHUNK, STYLE, PICTURE, '/provider/outreach'].sort())
  })

  it('taken back before it was opened no longer waits', async () => {
    const run = await openedNew({ '/provider/outreach': [html(shellHtml()), html(OLD)] })
    await request(run, '/provider/outreach', { mode: 'navigate' }).settled()
    expect(await pageKept(run)).toBe(OLD)
    expect(await pageKept(run, NEXT)).toBeUndefined()
  })
})

describe('on a full phone, whatever its browser calls that', () => {
  const [OLD_ENTRY, OLD_STYLE] = ['/assets/index-OldOld12.js', '/assets/index-OldCss12.css']
  const OLD = shellHtml(OLD_ENTRY, OLD_STYLE)
  const OLD_KEPT = [OLD_ENTRY, OLD_STYLE, '/provider/outreach']
  const opened = { type: 'hid-outreach-keep', assets: [ENTRY, STYLE, CHUNK], opened: true }
  const file = (size: number) => 'x'.repeat(size)
  /** The network's answers for the new release, 1 MB of it, for as long as they are asked for. */
  const served = (run: Run) => run.network.mockImplementation(async (input: string | { url: string }) => {
    const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
    return path === '/provider/outreach' ? html(shellHtml()) : path === STYLE ? basic(new Response(file(100 * KB), { headers: { 'content-type': 'text/css' } })) : js(file(450 * KB))
  })
  const away = (run: Run) => run.network.mockRejectedValue(new TypeError('Failed to fetch'))
  /** The release before, whole, as the worker before this one kept it an hour ago, with `left` bytes to spare. */
  async function phone(left: number, full: FakeCache['full'] = { says: new TypeError('Failed writing data to the file system'), leaves: 'its room taken, unlisted' }) {
    const run = worker()
    served(run)
    run.cache().bytes = 100 * MB
    run.cache().full = full
    const headers = (type: string) => ({ headers: { 'content-type': type, 'x-hid-kept-at': String(Date.now() - 60 * 60 * 1000) } })
    await run.cache().put('/provider/outreach', new Response(OLD, headers('text/html')))
    for (const path of [OLD_ENTRY, OLD_STYLE]) await run.cache().put(path, new Response(file(500 * KB), headers('text/javascript')))
    run.cache().bytes = 100 * MB - run.cache().left() + left
    return run
  }
  const open = async (run: Run) => { const sent = request(run, '/provider/outreach', { mode: 'navigate' }); await sent.answer; await sent.settled(); await message(run, opened) }
  /** What opens with no signal: the page, and that every file it names comes whole. */
  async function noSignal(run: Run) {
    away(run)
    const page = await (await request(run, '/provider/outreach', { mode: 'navigate' }).answer)!.text()
    for (const [, path] of page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) expect((await (await request(run, path!).answer)!.text()).length).toBeGreaterThan(90 * KB)
    served(run)
    return page
  }

  it.each([8 * MB, 200 * KB, 0])('this worker is put in place with nothing written, asked for or taken away, whatever the room: %i bytes', async left => {
    const run = await phone(left)
    const cache = run.cache()
    cache.asked.length = 0
    const taken = vi.spyOn(cache, 'delete')
    expect(await installed(run)).toBeNull()
    await lifecycle(run, 'activate')
    expect([cache.asked, taken.mock.calls, run.timers]).toEqual([[], [], []])
    expect(cache.paths()).toEqual([...OLD_KEPT].sort())
    expect(await noSignal(run)).toBe(OLD)
  })

  it('gives back what the worker before it left of a release between, once this one is in place', async () => {
    const run = await phone(900 * KB)
    const cache = run.cache()
    const now = (type = 'text/javascript') => ({ headers: { 'content-type': type, 'x-hid-kept-at': String(Date.now()) } })
    const [entry, chunk] = ['/assets/index-BetWeen1.js', '/assets/Outreach-BetWeen1.js']
    await cache.put(entry, new Response(file(450 * KB), now()))
    await cache.put(chunk, new Response(file(390 * KB), now()))
    await cache.put(NEXT, new Response(shellHtml(entry), now('text/html')))
    expect(cache.left()).toBeLessThan(60 * KB)
    expect(await installed(run)).toBeNull()
    await lifecycle(run, 'activate')
    await message(run, opened)
    expect(cache.paths()).toEqual([...OLD_KEPT].sort())
    expect(await noSignal(run)).toBe(OLD)
  })

  it('gives back only what makes room: the largest first, and nothing small or empty on its own, as taking a file away needs room too', async () => {
    const run = await phone(100 * KB)
    const cache = run.cache()
    // Kept at one moment, as files that come together are: none is older than another by a millisecond.
    const at = String(Date.now())
    const now = () => ({ headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': at } })
    const [big, small, empty] = ['/assets/index-BetWeen1.js', '/assets/Outreach-BetWeen1.js', '/assets/Export-BetWeen1.js']
    cache.bytes += 520 * KB
    await cache.put(NEXT, new Response(shellHtml(small), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': String(Date.now()) } }))
    // One of the old one's own, not named by its page: kept before the other came.
    await cache.put('/assets/Export-OldExp12.js', new Response(file(100 * KB), { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': String(Date.now() - 50 * 60_000) } }))
    for (const [path, size] of [[empty, 0], [small, 20 * KB]] as const) await cache.put(path, new Response(file(size), now()))
    const there = cache.paths()
    const taken = vi.spyOn(cache, 'delete')
    await message(run, opened)
    const gone = () => taken.mock.calls.map(([path]) => String(path)).filter(path => !path.includes('?room'))
    expect([cache.paths(), gone()]).toEqual([there, []])
    // Nothing is left open, what stays neither: some browsers give no room back while it is.
    expect(cache.open()).toEqual([])
    await cache.put(big, new Response(file(400 * KB), now()))
    taken.mockClear()
    await request(run, '/provider/outreach', { mode: 'navigate' }).settled()
    expect(cache.paths()).toEqual([...OLD_KEPT, '/assets/Export-OldExp12.js'].sort())
    expect(gone()[0]).toBe(big)
    expect(await noSignal(run)).toBe(OLD)
  })

  it('asks for room once in an opening, with one write, and writes nothing more where it is refused', async () => {
    const run = await phone(3 * MB)
    run.cache().asked.length = 0
    await open(run)
    await message(run, { ...opened, clear: true })
    expect(run.cache().asked).toEqual([ROOM])
    expect(run.cache().written.get(ROOM)).toBe(6000 * KB)
    expect(run.cache().left()).toBe(3 * MB)
    // The next opening asks again.
    await open(run)
    expect(run.cache().asked).toEqual([ROOM, ROOM])
  })

  it('a write asking for room that was cut off (the browser closed) is taken away as the next worker starts', async () => {
    const run = await phone(8 * MB)
    await run.cache().put(ROOM, new Response(file(300 * KB)))
    expect(await installed(run)).toBeNull()
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
  })

  it('and at the next opening', async () => {
    const run = await phone(8 * MB)
    await run.cache().put(ROOM, new Response(file(300 * KB)))
    run.network.mockImplementation(async () => html(OLD))
    await request(run, '/provider/outreach', { mode: 'navigate' }).settled()
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
  })

  it.each<[string, FakeCache['full']]>([
    ['WebKit\'s, whose room stays taken by what it no longer lists', { says: new TypeError('Failed writing data to the file system'), leaves: 'its room taken, unlisted' }],
    ['Firefox\'s, which leaves an empty copy', { says: new DOMException('', 'NS_ERROR_FILE_NO_DEVICE_SPACE'), leaves: 'an empty copy' }],
    ['Chromium\'s', { says: new DOMException('Unexpected internal error.', 'UnknownError') }],
    ['Chromium\'s other one', { says: new DOMException('Entry already exists.', 'InvalidAccessError') }],
    ['none at all, and an empty copy', { leaves: 'an empty copy' }],
    ['none at all, and half a copy', { leaves: 'half a copy' }],
  ])('a new release\'s file that can\'t be kept goes, and the room is given back: %s', async (_, full) => {
    const run = await phone(8 * MB, full)
    // Its page waits: there was room as it came. Then other things filled the phone.
    await request(run, '/provider/outreach', { mode: 'navigate' }).settled()
    expect(run.cache().paths()).toContain(NEXT)
    run.cache().bytes = run.cache().bytes - run.cache().left() + 500 * KB
    await message(run, opened)
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    expect(run.cache().left()).toBeGreaterThanOrEqual(500 * KB)
    expect(await noSignal(run)).toBe(OLD)
  })

  it.each([5 * MB, 1 * MB, 10 * KB, 0])('a new release never fills it: with %i bytes left, as many are left after, and one opening once there is room is enough', async left => {
    const run = await phone(left)
    await open(run)
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    expect(run.cache().left()).toBe(left)
    // Of it, nothing was even tried.
    expect([...run.cache().written.keys()].filter(path => path.startsWith('/assets/') && !OLD_KEPT.includes(path))).toEqual([])
    expect(await noSignal(run)).toBe(OLD)
    run.cache().bytes += 20 * MB
    await open(run)
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, CHUNK, '/provider/outreach'].sort())
    expect(await noSignal(run)).toBe(shellHtml())
  })

  it.each([0, 1, 3, 10, 40])('one opening once there is room is enough for a worker only starting then too, whenever the page names its files (%i steps in)', async steps => {
    const run = await phone(20 * MB)
    run.cache().slow = true
    const install = installed(run)
    for (let at = 0; at < steps; at += 1) await new Promise(resolve => { setImmediate(resolve) })
    await message(run, opened)
    expect(await install).toBeNull()
    await lifecycle(run, 'activate')
    await message(run, opened)
    run.cache().slow = false
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, CHUNK, '/provider/outreach'].sort())
    expect(await noSignal(run)).toBe(shellHtml())
  })

  it.each([['its own files are noted on it', false], ['the new release takes its place', true]])('the page kept is never lost as %s: the one before is put back', async (_, next) => {
    for (const leaves of [undefined, 'an empty copy'] as const) {
      const run = await phone(8 * MB, { says: new TypeError('Failed writing data to the file system'), leaves })
      if (next) await request(run, '/provider/outreach', { mode: 'navigate' }).settled()
      run.cache().refused.set('/provider/outreach', 1)
      await message(run, next ? opened : { ...opened, assets: [OLD_ENTRY, OLD_STYLE] })
      expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
      expect(await noSignal(run)).toBe(OLD)
    }
  })

  it('a release left without a file it can\'t open without makes way for the new one, whatever the room', async () => {
    const run = await phone(8 * MB)
    await run.cache().delete(OLD_ENTRY)
    run.cache().bytes = run.cache().bytes - run.cache().left() + 700 * KB
    await open(run)
    await open(run)
    expect(await noSignal(run)).toBe(shellHtml())
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, CHUNK, '/provider/outreach'].sort())
  })
})

describe('while something waits on the phone to be sent', () => {
  const [OLD_ENTRY, OLD_STYLE] = ['/assets/index-OldOld12.js', '/assets/index-OldCss12.css']
  const OLD = shellHtml(OLD_ENTRY, OLD_STYLE)
  const OLD_KEPT = [OLD_ENTRY, OLD_STYLE, '/provider/outreach']
  const LATER = '/assets/OldLater-OldLat12.js'
  const NEW_KEPT = [ENTRY, STYLE, CHUNK, '/provider/outreach'].sort()
  const opened = { type: 'hid-outreach-keep', assets: [ENTRY, STYLE, CHUNK], opened: true }
  const waits = { ...opened, clear: false }
  const nothing = { ...opened, clear: true }
  const sized = (size: number) => 'x'.repeat(size)
  /** A phone with `left` bytes to spare, the release before on it whole, or without its first script; the new one is served. */
  async function phone({ left = 50 * MB, whole = true } = {}) {
    const run = worker()
    run.network.mockImplementation(async (input: string | { url: string }) => {
      const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
      return path === '/provider/outreach' ? html(shellHtml()) : path === STYLE ? css() : js(sized(450 * KB))
    })
    const cache = run.cache()
    cache.bytes = 100 * MB
    cache.full = { says: new TypeError('Failed writing data to the file system'), leaves: 'its room taken, unlisted' }
    const headers = (type: string) => ({ headers: { 'content-type': type, 'x-hid-kept-at': String(Date.now() - 60 * 60 * 1000) } })
    await cache.put('/provider/outreach', new Response(OLD, headers('text/html')))
    for (const path of whole ? [OLD_ENTRY, OLD_STYLE] : [OLD_STYLE]) await cache.put(path, new Response(sized(500 * KB), headers('text/javascript')))
    cache.bytes = 100 * MB - cache.left() + left
    cache.written.clear()
    // As a worker starts: no page has said anything yet.
    runInContext('nothingWaitsSince = 0', run.context as never)
    return run
  }
  /** Opened with signal: the page, then every file of it. */
  async function open(run: Run) {
    for (const [path, mode] of [['/provider/outreach', 'navigate'], [ENTRY, 'cors'], [STYLE, 'cors'], [CHUNK, 'cors']] as const) { const sent = request(run, path, { mode }); await sent.answer; await sent.settled() }
  }
  const written = (run: Run) => [...run.cache().written.keys()]

  it.each([['with room for it', 50 * MB], ['on a phone nearly full', 1 * MB]])('nothing of another release is written, and no room is asked for, %s', async (_, left) => {
    const run = await phone({ left })
    await open(run)
    await message(run, opened)
    await message(run, waits)
    await message(run, { type: 'hid-outreach-keep', assets: [CHUNK] })
    expect(written(run)).toEqual([])
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    expect(run.cache().left()).toBe(left)
  })

  /**
   * The copies the browser itself has of what it loaded: Health ID's site has it ask about each one at every use, unless
   * it is told that the one it has will do. `site.files`: whether the site's files can be reached at all.
   */
  function browserCopies(run: Run) {
    const site = { files: true }
    const held = new Map<string, () => Response>()
    const answers = run.network.getMockImplementation() as (input: string | { url: string }) => Promise<Response>
    run.network.mockImplementation(async (input: string | { url: string }, init?: { cache?: string }) => {
      const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
      const copy = held.get(path)
      if (copy && init?.cache === 'force-cache') return copy()
      if (!path.startsWith('/assets/')) return answers(input)
      if (!site.files) throw new TypeError('Failed to fetch')
      const answer = await answers(input)
      const body = await answer.clone().text()
      held.set(path, () => basic(new Response(body, { headers: answer.headers })))
      return answer
    })
    return { site, held }
  }

  it.each([['with room for it', 50 * MB], ['on a phone nearly full', 1 * MB]])('opened again where the page comes and its files don’t: they are the copies the browser has, never a blank page, %s', async (_, left) => {
    const run = await phone({ left })
    const { site } = browserCopies(run)
    await open(run)
    await message(run, waits)
    site.files = false
    for (let i = 0; i < 2; i += 1) {
      expect(await (await request(run, '/provider/outreach', { mode: 'navigate' }).answer)!.text()).toBe(shellHtml())
      for (const path of [ENTRY, CHUNK]) expect(await (await request(run, path).answer)!.text()).toBe(sized(450 * KB))
      expect(await (await request(run, STYLE).answer)!.text()).toBe('body{}')
    }
    // Still nothing of it written on the phone, and what was kept is as it was.
    expect(written(run)).toEqual([])
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    expect(await (await run.cache().match('/provider/outreach'))!.text()).toBe(OLD)
  })

  it('a file the browser has no copy of any more comes from the network, as does one it has a page or an error in place of', async () => {
    const run = await phone()
    const { site, held } = browserCopies(run)
    await open(run)
    await message(run, waits)
    held.delete(ENTRY)
    held.set(CHUNK, () => html(shellHtml()))
    held.set(STYLE, () => basic(new Response('no', { status: 404, headers: { 'content-type': 'text/css' } })))
    for (const path of [ENTRY, CHUNK]) expect(await (await request(run, path).answer)!.text()).toBe(sized(450 * KB))
    expect(await (await request(run, STYLE).answer)!.text()).toBe('body{}')
    // With none and no signal, it fails as it did before.
    held.clear()
    site.files = false
    await expect(request(run, ENTRY).answer).rejects.toThrow('Failed to fetch')
  })

  it('on signal so slow that every opening takes over 4 seconds, a phone with the release from before this worker still gets the new page, which says itself what waits', async () => {
    const run = await phone()
    let comes: () => void = () => undefined
    const answers = run.network.getMockImplementation()!
    run.network.mockImplementation(async (input: string | { url: string }) => {
      const answer = await (answers as (input: string | { url: string }) => Promise<Response>)(input)
      if (new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname === '/provider/outreach') await new Promise<void>(resolve => { comes = resolve })
      return answer
    })
    const sent = request(run, '/provider/outreach', { mode: 'navigate' })
    await vi.waitFor(() => expect(run.timers.map(timer => timer.ms)).toEqual([8000]))
    comes()
    expect(await (await sent.answer)!.text()).toBe(shellHtml())
    // One that never answers: the release kept, once that is over.
    run.timers.length = 0
    const hangs = request(run, '/provider/outreach', { mode: 'navigate' })
    await vi.waitFor(() => expect(run.timers).toHaveLength(1))
    run.timers[0]!.fire()
    expect(await (await hangs.answer)!.text()).toBe(OLD)
  })

  it.each([['kept', true], ['missing', false]] as const)('the release kept without its “No signal” page (%s) doesn’t open with no signal: the new one is kept while something waits only then', async (_, there) => {
    const run = await phone()
    const itsPage = '/assets/OfflineOutreach-OldOff12.js'
    const long = String(Date.now() - 60 * 60 * 1000)
    await run.cache().put('/provider/outreach', new Response(OLD, { headers: { 'content-type': 'text/html', 'x-hid-kept-at': long, 'x-hid-files': [OLD_ENTRY, OLD_STYLE, itsPage].join(' ') } }))
    if (there) await run.cache().put(itsPage, new Response(sized(90 * KB), { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': long } }))
    await open(run)
    await message(run, waits)
    expect(await (await run.cache().match('/provider/outreach'))!.text()).toBe(there ? OLD : shellHtml())
    expect(run.cache().paths()).toEqual(there ? [...OLD_KEPT, itsPage].sort() : NEW_KEPT)
  })

  it('without room for the new one, a release kept without its “No signal” page stays as it is', async () => {
    const run = await phone({ left: 1 * MB })
    await run.cache().put('/provider/outreach', new Response(OLD, { headers: { 'content-type': 'text/html', 'x-hid-kept-at': String(Date.now() - 60 * 60 * 1000), 'x-hid-files': [OLD_ENTRY, OLD_STYLE, '/assets/OfflineOutreach-OldOff12.js'].join(' ') } }))
    await open(run)
    await message(run, waits)
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
  })

  it('once all is sent, the page says so, and the new release takes its place in that same opening', async () => {
    const run = await phone()
    await open(run)
    await message(run, waits)
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    await message(run, nothing)
    expect(run.cache().paths()).toEqual(NEW_KEPT)
  })

  it('once all is sent, a phone with no room keeps the old one and nothing else, and says that it is full; the next opening once there is room is enough', async () => {
    const run = await phone({ left: 3 * MB })
    await open(run)
    await message(run, nothing)
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    expect(run.cache().left()).toBe(3 * MB)
    expect(run.said.at(-1)).toEqual({ type: 'hid-outreach-full', full: true })
    // Opened again at once, still with no room: that it is full is said as the page comes, when it may not listen yet, and
    // again once it speaks.
    await open(run)
    run.said.length = 0
    await message(run, nothing)
    expect(run.said).toEqual([{ type: 'hid-outreach-full', full: true }])
    run.cache().bytes += 20 * MB
    await open(run)
    await message(run, waits)
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    await message(run, nothing)
    expect(run.cache().paths()).toEqual(NEW_KEPT)
  })

  it('in the opening that brings this worker, nothing is written until all is sent; then a phone with no room is told so in that same opening, with one write that is refused', async () => {
    const run = await phone({ left: 200 * KB })
    await installed(run)
    await lifecycle(run, 'activate')
    await message(run, opened)
    await message(run, waits)
    expect([written(run), run.said]).toEqual([[], []])
    await message(run, nothing)
    expect(written(run)).toEqual([ROOM])
    expect(run.said).toEqual([{ type: 'hid-outreach-full', full: true }])
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    expect(run.cache().left()).toBe(200 * KB)
    await message(run, nothing)
    expect(run.cache().asked.filter(path => path === ROOM)).toHaveLength(1)
  })

  it('opened with the release the worker before this one kept: nothing is noted on it until nothing waits', async () => {
    const run = await phone()
    run.network.mockRejectedValue(new TypeError('Failed to fetch'))
    const its = { type: 'hid-outreach-keep', assets: [OLD_ENTRY, OLD_STYLE], opened: true }
    for (const said of [its, { ...its, clear: false }]) await message(run, said)
    expect(written(run)).toEqual([])
    await message(run, { ...its, clear: true })
    expect((await run.cache().match('/provider/outreach'))!.headers.get('x-hid-files')).toBe([OLD_ENTRY, OLD_STYLE].join(' '))
  })

  it('saying that something waits again stops it, and the word that nothing does lasts ten minutes', async () => {
    const run = await phone()
    await message(run, { type: 'hid-outreach-keep', assets: [], clear: true })
    await message(run, { type: 'hid-outreach-keep', assets: [], clear: false })
    await open(run)
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    await message(run, { type: 'hid-outreach-keep', assets: [], clear: true })
    runInContext('nothingWaitsSince -= 11 * 60 * 1000', run.context as never)
    await open(run)
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
  })

  it('a worker coming then writes nothing at all', async () => {
    const run = await phone()
    expect(await installed(run)).toBeNull()
    await lifecycle(run, 'activate')
    expect(written(run)).toEqual([])
    expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
  })

  it('what the worker before it kept of another release goes once a page says that something waits, and nothing else does', async () => {
    const run = await phone()
    const there = [...OLD_KEPT, LATER].sort()
    const cache = run.cache()
    const at = (minutes: number) => new Response(sized(200 * KB), { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': String(Date.now() - minutes * 60_000) } })
    await cache.put(LATER, at(3))
    const left = cache.left()
    const [entry, style, chunk] = ['/assets/index-BetWeen1.js', '/assets/index-BetWeen1.css', '/assets/Outreach-BetWeen1.js']
    for (const path of [entry, chunk]) await cache.put(path, at(0))
    await cache.put(NEXT, new Response(shellHtml(entry, style), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': String(Date.now()) } }))
    expect(await installed(run)).toBeNull()
    await lifecycle(run, 'activate')
    await open(run)
    await message(run, waits)
    expect(cache.paths()).toEqual(there)
    expect(cache.left()).toBe(left)
  })

  it('a first visit doesn\'t wait for that', async () => {
    const run = await phone()
    for (const path of run.cache().paths()) await run.cache().delete(path)
    run.timers.push = () => { throw new Error('waited') }
    expect(await installed(run)).toBeNull()
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, '/provider/outreach'].sort())
  })

  it('where the release kept can\'t open, the new one is kept all the same once Outreach is open and sending nothing, if there is room', async () => {
    const run = await phone({ whole: false })
    await open(run)
    await message(run, opened)
    expect(written(run)).toEqual([])
    await message(run, waits)
    expect(run.cache().paths()).toEqual(NEW_KEPT)
  })

  it('the same where the page kept is missing and some files are there: nothing is written as it opens', async () => {
    const run = await phone()
    await run.cache().delete('/provider/outreach')
    await installed(run)
    await lifecycle(run, 'activate')
    await open(run)
    await message(run, { type: 'hid-outreach-keep', assets: [CHUNK] })
    expect(written(run)).toEqual([])
    await message(run, waits)
    expect(run.cache().paths()).toEqual([OLD_ENTRY, ...NEW_KEPT, OLD_STYLE].sort())
  })

  it('and where there is none for it, nothing of it stays', async () => {
    const run = await phone({ whole: false, left: 1 * MB })
    await open(run)
    await message(run, waits)
    expect(run.cache().paths()).toEqual([])
    expect(run.cache().left()).toBeGreaterThanOrEqual(1 * MB)
    // One opening is enough once there is room, though what waits still can't be sent.
    run.cache().bytes += 20 * MB
    await open(run)
    await message(run, waits)
    expect(run.cache().paths()).toEqual(NEW_KEPT)
  })
})

describe('what a page loaded before this worker took over, while something waits on the phone to be sent', () => {
  const EHR = 'https://ehr.healthidentitydirectory.com'
  const [OLD_ENTRY, OLD_STYLE] = ['/assets/index-OldOld12.js', '/assets/index-OldCss12.css']
  const SMALL = '/assets/outreachShell.StUvWx90.js'
  const MORE = ['One', 'Two', 'Three', 'Four', 'Five'].map(name => `/assets/${name}.AbCdEf12.js`)
  // As the page names them: what starts the app next to last, the small file last.
  const LOADED = [STYLE, CHUNK, ...MORE, ENTRY, SMALL]
  const SIZE = 400 * KB
  const KEEP = 'hid-outreach-keep'
  const waits = { type: KEEP, assets: LOADED, opened: true, clear: false }
  const asks = { type: 'hid-outreach-fill', assets: LOADED, sizes: LOADED.map(() => SIZE) }
  const says = (what: Record<string, unknown>) => ({ type: 'hid-outreach-fill', ...what })
  const [BEFORE, THERE, DONE] = [says({ loadedBefore: true }), says({ room: true }), says({ done: true })]
  const FULL = { type: 'hid-outreach-full', full: true }
  const stopped = () => new DOMException('Aborted', 'AbortError')
  type Init = { cache?: string; mode?: string; method?: string; signal?: AbortSignal; priority?: string }

  /**
   * A phone with the release before kept whole and something waiting on it, as a page of the new release is open and has loaded
   * its files past the worker of that time. `keeps`: whether the browser has its own copies of those; `network`: whether it
   * asks the network for one it has none of, though told to answer without it.
   */
  async function phone({ keeps = false, network = true, left = 50 * MB, ehr = false, over = true } = {}) {
    const origin = ehr ? EHR : ORIGIN
    const hostname = new URL(origin).hostname
    const run = worker({}, hostname)
    const shell = ehr ? '/provider/clinical' : '/provider/outreach'
    /** What the site was asked for: files, and questions. `held`: the browser's own copies; `files`: whether files are answered; `hold`: until when each is on its way. */
    const site = { files: true, sent: [] as string[], questions: [] as string[], held: new Set<string>(keeps ? LOADED : []), low: true, most: 0, open: 0, hold: null as Promise<void> | null }
    const answers = async (input: string | { url: string }, init: Init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
      const body = path === STYLE ? css : () => js(`its ${path}`)
      if (init.signal?.aborted) throw stopped()
      if (init.cache === 'only-if-cached') {
        if (init.mode !== 'same-origin') throw new TypeError('only-if-cached is for the same origin only')
        site.questions.push(`${init.method ?? 'GET'} ${path}`)
        if (!site.held.has(path) && !network) throw new TypeError('Failed to fetch')
      }
      if (site.held.has(path) && ['force-cache', 'only-if-cached'].includes(init.cache ?? '')) return body()
      if (path === shell) return html(shellHtml())
      if (!path.startsWith('/assets/')) return js('')
      if (!site.files) throw new TypeError('Failed to fetch')
      site.sent.push(path)
      site.low &&= init.priority === 'low'
      // The browser has a file only once all of it was read.
      const response = body()
      const text = await response.clone().text()
      const read = async () => {
        site.most = Math.max(site.most, site.open += 1)
        try {
          await Promise.race([site.hold ?? flush(), new Promise((_, stop) => { init.signal?.addEventListener('abort', () => stop(stopped())) })])
        } finally { site.open -= 1 }
        site.held.add(path)
        return text
      }
      return Object.defineProperties(response, { text: { value: read }, arrayBuffer: { value: async () => new TextEncoder().encode(await read()).buffer } })
    }
    run.network.mockImplementation(answers)
    const cache = run.cache()
    cache.bytes = 100 * MB
    cache.full = { says: new TypeError('Failed writing data to the file system'), leaves: 'its room taken, unlisted' }
    const at = String(Date.now() - 60 * 60 * 1000)
    const headers = (type: string) => ({ headers: { 'content-type': type, 'x-hid-kept-at': at, 'x-hid-opened-at': at } })
    await cache.put(shell, new Response(shellHtml(OLD_ENTRY, OLD_STYLE), headers('text/html')))
    for (const path of [OLD_ENTRY, OLD_STYLE]) await cache.put(path, new Response('x'.repeat(500 * KB), headers('text/javascript')))
    cache.bytes = 100 * MB - cache.left() + left
    cache.asked.length = 0
    runInContext('nothingWaitsSince = 0', run.context as never)
    if (over) { await installed(run); await lifecycle(run, 'activate') }
    const kept = cache.paths()
    const from = `${origin}${ehr ? '/provider/clinical/outreach' : '/provider/outreach'}`
    return {
      run, site, answers, cache, kept, left,
      room: `${shell}?room`,
      /** The page of that time asks, as it does each time it is sending nothing. */
      asks: (more: Record<string, unknown> = {}, page = 'then') => message(run, { ...asks, ...more }, from, page),
      hears: (data: Record<string, unknown>, page = 'then') => message(run, data, from, page),
      /** A page has the worker answer for a file, and reads it. */
      loads: async (path: string, page: string) => (await request(run, path, { origin, page }).answer)!.text(),
      /** Something is saved from a page open here: the browser sends it, not the worker. */
      save: () => { expect(request(run, '/api/v1/outreach/registration-cases', { method: 'POST', origin }).answer).toBeUndefined() },
      /** The browser has stopped the worker and starts it again: nothing is left of what it remembered. */
      again: () => {
        const next = worker({}, hostname, { 'hid-outreach-shell-v1': cache })
        next.network.mockImplementation((...args: Parameters<typeof answers>) => (run.network as unknown as typeof answers)(...args))
        runInContext('nothingWaitsSince = 0', next.context as never)
        return { run: next, asks: (more: Record<string, unknown> = {}) => message(next, { ...asks, ...more }, from, 'then') }
      },
    }
  }
  type Phone = Awaited<ReturnType<typeof phone>>
  const nothingWritten = ({ cache, kept, left }: Phone) => { expect([cache.paths(), cache.left()]).toEqual([kept, left]) }
  const nothingDone = (at: Phone) => {
    expect([at.site.sent, at.cache.asked, at.run.said, at.run.told]).toEqual([[], [], [], []])
    nothingWritten(at)
  }
  const once = ({ site }: Phone) => { expect([...site.sent].sort()).toEqual([...LOADED].sort()) }
  /** While `site.hold` lasts, four files are on their way. */
  const running = async (at: Phone) => {
    let over: () => void = () => undefined
    at.site.hold = new Promise(resolve => { over = resolve })
    const done = at.asks()
    await vi.waitFor(() => expect(at.site.open).toBe(4))
    return { done, over: () => { over(); at.site.hold = null } }
  }

  it.each([
    ['one that asks the network whatever it is told, on Outreach\'s site', true, false], ['one that asks the network whatever it is told, on the hospital EHR\'s site', true, true],
    ['one that says it has none, on Outreach\'s site', false, false], ['one that says it has none, on the hospital EHR\'s site', false, true],
  ])('a browser without copies of its own gets one of each file, once, and nothing is kept here for it: the next openings on weak signal are whole (%s)', async (_, network, ehr) => {
    const at = await phone({ ehr, network })
    const { run, site, cache } = at
    await at.asks()
    once(at)
    // What starts the app comes after the others, then the small file; few at a time, and after what the page itself asks for.
    expect([site.sent.slice(-2), site.most, site.low]).toEqual([[ENTRY, SMALL], 4, true])
    // One write asked for the room they take, and it is gone.
    expect([cache.asked, cache.written.get(at.room)]).toEqual([[at.room], LOADED.length * SIZE])
    expect([run.told, run.said]).toEqual([[THERE, DONE], []])
    nothingWritten(at)
    site.files = false
    for (const page of ['next', 'the one after']) for (const path of LOADED) expect(await at.loads(path, page)).toBe(path === STYLE ? 'body{}' : `its ${path}`)
    // Asked again, or by another page of that time: not once more.
    site.files = true
    await at.asks()
    await at.asks({}, 'another')
    once(at)
    expect([cache.asked.length, run.told.slice(2)]).toEqual([1, [DONE, DONE]])
  })

  it.each([['Outreach\'s site', false], ['the hospital EHR\'s site', true]])('a browser that has them and says so: nothing is asked of the network and nothing is written, on %s', async (_, ehr) => {
    const at = await phone({ keeps: true, network: false, ehr })
    await at.asks()
    // It is asked for each, the last one first, and before each and at the end for one that no browser has, without its content.
    expect(at.site.questions).toEqual([...[...LOADED].reverse().flatMap(path => ['HEAD /sw.js', `GET ${path}`]), 'HEAD /sw.js'])
    expect([at.site.sent, at.cache.asked, at.run.said, at.run.told]).toEqual([[], [], [], [DONE]])
    nothingWritten(at)
  })

  it.each([
    ['Outreach\'s site', false, false], ['the hospital EHR\'s site', true, false],
    ['the hospital EHR\'s site, though the browser has started the worker again since', true, true],
  ])('a browser that has them, and asks the network whatever it is told: no file is fetched a second time, on %s', async (_, ehr, started) => {
    const at = await phone({ keeps: true, ehr })
    if (started) await at.again().asks()
    else await at.asks()
    // All that went to the network: whether there is a copy of what no browser has, without its content.
    expect([at.site.sent, at.site.questions, at.cache.asked]).toEqual([[], ['HEAD /sw.js'], [at.room]])
    nothingWritten(at)
  })

  it('signal that comes back between two questions is not taken for a copy', async () => {
    const at = await phone()
    let first = true
    at.run.network.mockImplementation(async (path: string, init?: Init) => { if (init?.method === 'HEAD' && first) { first = false; throw new TypeError('Failed to fetch') } return at.answers(path, init) })
    await at.asks()
    once(at)
  })

  it('nor when something is saved before the second question is answered: nothing is said to be done', async () => {
    const at = await phone()
    let questions = 0
    at.run.network.mockImplementation(async (path: string, init?: Init) => {
      // No signal at the first; at the second a save comes first.
      if (init?.method === 'HEAD' && (questions += 1) === 1) throw new TypeError('Failed to fetch')
      if (init?.method === 'HEAD') { at.save(); throw stopped() }
      return at.answers(path, init)
    })
    await at.asks()
    expect([at.site.sent, at.cache.asked, at.run.told]).toEqual([[SMALL], [], []])
  })

  it('room is asked for only once nothing else is being written here', async () => {
    const at = await phone()
    runInContext('inTurn(() => new Promise(resolve => { self.written = resolve }))', at.run.context as never)
    const done = at.asks()
    for (let i = 0; i < 20; i += 1) await flush()
    expect(at.cache.asked).toEqual([])
    runInContext('self.written()', at.run.context as never)
    await done
    expect(at.cache.asked).toEqual([ROOM])
    once(at)
  })

  it('without room, nothing is fetched and nothing is left behind; the pages are told, and it is done for that page', async () => {
    const at = await phone({ left: LOADED.length * SIZE - 1 })
    await at.asks()
    expect([at.site.sent, at.cache.asked, at.run.said, at.run.told]).toEqual([[], [ROOM], [FULL], [DONE]])
    nothingWritten(at)
    // Once nothing waits, room for a release is asked for as ever: the phone may have more by then.
    await at.hears({ ...waits, clear: true })
    await at.hears({ ...waits, clear: true })
    expect([at.site.sent, at.cache.asked, at.run.said]).toEqual([[], [ROOM, ROOM], [FULL, FULL, FULL]])
    nothingWritten(at)
  })

  it('without room as something waited; some is made, and all is sent: the release is kept in the same opening', async () => {
    const at = await phone({ left: 3 * MB })
    await at.asks()
    expect(at.run.said).toEqual([FULL])
    at.cache.bytes += 10 * MB
    await at.hears({ ...waits, clear: true })
    expect(at.cache.paths()).toEqual([...LOADED, '/provider/outreach'].sort())
    expect(at.run.said.at(-1)).toEqual({ ...FULL, full: false })
  })

  it('room for just what they take is enough, and all of it is there again afterwards', async () => {
    const at = await phone({ left: LOADED.length * SIZE })
    await at.asks()
    once(at)
    nothingWritten(at)
  })

  it.each([
    ['doesn\'t say how large they are', { sizes: undefined }], ['says so of some only', { sizes: LOADED.map((_, i) => (i ? SIZE : 0)) }], ['gives no numbers', { assets: [CHUNK], sizes: ['5'] }],
    ['gives a size below nothing', { sizes: LOADED.map((_, i) => (i ? SIZE : -SIZE)) }], ['names a size no release has', { sizes: LOADED.map(() => 1e12) }],
  ])('where the browser %s, as much room is asked for as before a release is kept', async (_, more) => {
    const at = await phone()
    await at.asks(more)
    expect([at.cache.asked, at.cache.written.get(ROOM), at.run.told.at(-1)]).toEqual([[ROOM], 6000 * KB, DONE])
  })

  it('a phone found too full to keep a release has them fetched where there is room for that: they take less', async () => {
    const at = await phone({ left: 5 * MB })
    await at.hears({ ...waits, clear: true })
    expect([at.site.sent, at.cache.asked, at.run.said]).toEqual([[], [ROOM], [FULL]])
    await at.asks()
    once(at)
    expect([at.cache.asked, at.run.told.at(-1)]).toEqual([[ROOM, ROOM], DONE])
    nothingWritten(at)
  })

  it.each([
    ['says what it has, on Outreach\'s site', false, false, false], ['says what it has, on the hospital EHR\'s site', false, true, false],
    ['asks the network whatever it is told, as the page asks with no signal, on Outreach\'s site', true, false, true], ['asks the network whatever it is told, as the page asks with no signal, on the hospital EHR\'s site', true, true, true],
  ])('the last one there without the others, handed out by this worker, which the browser has started again since: they are fetched all the same (a browser that %s)', async (_, network, ehr, lost) => {
    const at = await phone({ network, ehr })
    await at.loads(SMALL, 'then')
    let gone = lost
    at.run.network.mockImplementation(async (path: string | { url: string }, init?: Init) => {
      const name = new URL(typeof path === 'string' ? path : path.url, ORIGIN).pathname
      if (gone && !(at.site.held.has(name) && init?.cache)) throw new TypeError('Failed to fetch')
      return at.answers(path, init)
    })
    const next = at.again()
    if (lost) {
      await next.asks()
      expect(next.run.told).not.toContainEqual(DONE)
      gone = false
    }
    await next.asks()
    once(at)
    expect(next.run.told.at(-1)).toEqual(DONE)
  })

  it('some of them there and some not, whichever: never said to be done without all', async () => {
    for (const missing of LOADED) {
      const at = await phone({ keeps: true, network: false })
      at.site.held.delete(missing)
      await at.asks()
      expect([at.site.sent, at.run.told]).toEqual([[missing], [THERE, DONE]])
    }
  })

  it('a page that could not be told is no reason to stop: the next one that asks is heard', async () => {
    const at = await phone()
    const gone = { url: `${ORIGIN}/provider/outreach`, id: 'gone', postMessage: () => { throw new DOMException('', 'InvalidStateError') } }
    const work: Promise<unknown>[] = []
    at.run.listeners.get('message')!({ data: asks, source: gone, waitUntil: (one: Promise<unknown>) => { work.push(one) } })
    await Promise.all(work)
    await at.asks()
    expect([[...at.site.held].sort(), at.run.told.at(-1)]).toEqual([[...LOADED].sort(), DONE])
  })

  it('a page of the release kept here needs no copies of the browser’s: nothing is fetched', async () => {
    const at = await phone()
    for (const path of LOADED) await at.cache.put(path, js())
    at.cache.asked.length = 0
    await at.asks()
    expect([at.site.sent, at.site.questions, at.cache.asked, at.run.told]).toEqual([[], [], [], [DONE]])
  })

  it('a page is told that it was open before this worker took over; one opened since is not, nor any by a worker that the browser started again', async () => {
    const at = await phone()
    await at.hears({ type: KEEP, assets: LOADED.slice(0, 3) })
    expect(at.run.told).toEqual([BEFORE])
    at.run.told.length = 0
    for (const path of LOADED) await at.loads(path, 'since')
    await at.hears(waits, 'since')
    const next = at.again()
    await message(next.run, waits)
    expect([at.run.told, next.run.told]).toEqual([[], []])
  })

  it('the first worker of a phone tells nobody so', async () => {
    const run = worker({})
    run.network.mockImplementation(async (path: string) => (path.startsWith('/assets/') ? js() : html(shellHtml())))
    await lifecycle(run, 'install')
    await lifecycle(run, 'activate')
    await message(run, waits)
    expect(run.told).toEqual([])
  })

  it('that a page has opened and something waits fetches nothing by itself: only that it asks', async () => {
    const at = await phone()
    await at.hears(waits)
    expect(at.run.told.splice(0)).toEqual([BEFORE])
    nothingDone(at)
  })

  it('where nothing waits, the release is kept here as before, each file fetched once', async () => {
    const at = await phone()
    await at.hears({ ...waits, clear: true })
    once(at)
    expect(at.cache.paths()).toEqual([...LOADED, '/provider/outreach'].sort())
    await at.asks()
    once(at)
    expect(at.run.told).toEqual([BEFORE, DONE])
  })

  it('something saved while the release was being kept: what is not kept then is fetched for the browser once the page asks', async () => {
    const at = await phone()
    let over: () => void = () => undefined
    at.site.hold = new Promise(resolve => { over = resolve })
    const keeping = at.hears({ ...waits, clear: true })
    await vi.waitFor(() => expect(at.site.open).toBeGreaterThan(0))
    const saved = at.hears({ type: KEEP, assets: LOADED, clear: false })
    over()
    at.site.hold = null
    await Promise.all([keeping, saved])
    await at.asks()
    expect([...at.site.held].sort()).toEqual([...LOADED].sort())
  })

  it('only what the page got before this worker was there is fetched, and only that room is asked for; for a page opened with this worker, nothing', async () => {
    const at = await phone()
    for (const path of [SMALL, ...MORE]) await at.loads(path, 'this')
    at.site.sent.length = 0
    await at.asks({}, 'this')
    expect([[...at.site.sent].sort(), at.cache.written.get(ROOM)]).toEqual([[ENTRY, STYLE, CHUNK].sort(), 3 * SIZE])
    const later = await phone()
    for (const path of LOADED) await later.loads(path, 'this')
    later.site.sent.length = 0
    await later.asks({}, 'this')
    expect([later.site.sent, later.site.questions, later.cache.asked, later.run.told]).toEqual([[], [], [], [DONE]])
  })

  it.each([['Outreach\'s site', false], ['the hospital EHR\'s site', true]])('nothing is fetched while a page is sending something, in whatever tab; asked again after that, it is, on %s', async (_, ehr) => {
    const at = await phone({ ehr })
    let held = [{ name: 'something else' }, { name: 'hid-outreach-send:hc:1' }]
    at.run.self.navigator = { locks: { query: async () => ({ held }) } }
    await at.asks()
    expect(at.site.questions).toEqual([])
    nothingDone(at)
    // Any other lock is not one of those.
    held = held.slice(0, 1)
    await at.asks()
    once(at)
  })

  it('a browser that doesn\'t say what is locked is taken as sending nothing', async () => {
    const at = await phone()
    at.run.self.navigator = { locks: { query: async () => { throw new DOMException('Not now', 'InvalidStateError') } } }
    await at.asks()
    once(at)
  })

  it.each([
    ['something saved', '/api/v1/outreach/registration-cases', { method: 'POST' }], ['health checks read before they are saved', '/api/v1/outreach/registration-cases/1/screening', {}],
    ['results read before they are saved', '/api/v1/outreach/registration-cases/1/sensitive-tests', {}], ['a page opened, which asks for the same files itself', '/provider/outreach', { mode: 'navigate' }],
  ])('%s goes first, at once: what is missing follows only when the page asks again', async (_, path, how) => {
    const at = await phone()
    const { run, site, cache } = at
    const { done, over } = await running(at)
    request(run, path, how)
    await vi.waitFor(() => expect(site.open).toBe(0))
    await done
    // Nothing more by itself, and no word that it is done.
    await flush()
    expect([site.sent.length, site.held.size, run.told]).toEqual([4, 0, [THERE]])
    over()
    site.sent.length = 0
    await at.asks()
    once(at)
    // Room was asked for once in all.
    expect([cache.asked, run.told.at(-1)]).toEqual([[ROOM], DONE])
  })

  it('a page opened again as this runs: no file is asked for twice but the few that were on their way', async () => {
    const at = await phone()
    const { done, over } = await running(at)
    const onTheirWay = [...at.site.sent]
    request(at.run, '/provider/outreach', { mode: 'navigate' })
    const files = Promise.all(LOADED.map(path => at.loads(path, 'opened again')))
    over()
    await Promise.all([files, done])
    expect(LOADED.filter(path => at.site.sent.filter(sent => sent === path).length > 1).sort()).toEqual(onTheirWay.sort())
  })

  it('what else a page reads doesn\'t stop it', async () => {
    const at = await phone()
    const { done, over } = await running(at)
    request(at.run, '/api/v1/outreach/registration-cases')
    await flush()
    expect(at.site.open).toBe(4)
    over()
    await done
    once(at)
  })

  it('something saved before the first file is asked for, though the network answers nothing: nothing is fetched and no room is asked for', async () => {
    const at = await phone()
    let asked = false
    at.run.network.mockImplementation((path: string, init?: Init) => {
      if (init?.method !== 'HEAD') return at.answers(path, init)
      asked = true
      return new Promise((_, stop) => { init.signal!.addEventListener('abort', () => stop(stopped())) })
    })
    const done = at.asks()
    await vi.waitFor(() => expect(asked).toBe(true))
    at.save()
    await done
    nothingDone(at)
    at.run.network.mockImplementation(at.answers)
    await at.asks()
    once(at)
  })

  it('a page that saves something again and again: what is fetched whole stays, so it ends', async () => {
    const at = await phone()
    // Something is saved as every sixth file is asked for.
    let [asked, times] = [0, 0]
    at.run.network.mockImplementation(async (path: string, init?: Init) => { if (init?.priority && (asked += 1) % 6 === 0) at.save(); return at.answers(path, init) })
    do { await at.asks(); times += 1 } while (!at.run.told.some(said => (said as { done?: boolean }).done) && times < 30)
    expect(times).toBeLessThan(6)
    expect([...at.site.held].sort()).toEqual([...LOADED].sort())
    expect(at.cache.asked).toEqual([ROOM])
  })

  it.each([['an error', 404, 'text/plain'], ['a page in its place', 200, 'text/html; charset=utf-8']])('a file that comes as %s: all others are fetched but the last two, which mean that all is there', async (_, status, type) => {
    const at = await phone()
    const tries: Init[] = []
    at.run.network.mockImplementation(async (path: string, init: Init = {}) => {
      if (path !== MORE[1]) return at.answers(path, init)
      tries.push(init)
      return new Response('not it', { status, headers: { 'content-type': type } })
    })
    await at.asks()
    // It may be a copy the browser has: so once more, after what the page asks for, and stopped by a save, as the first.
    expect(tries.map(({ cache, priority, signal }) => [cache, priority, Boolean(signal)])).toEqual([['force-cache', 'low', true], [undefined, 'low', true]])
    expect([[...at.site.held].sort(), at.run.told]).toEqual([LOADED.filter(path => ![MORE[1], ENTRY, SMALL].includes(path)).sort(), [THERE]])
    at.run.network.mockImplementation(at.answers)
    at.site.sent.length = 0
    await at.asks()
    expect([at.site.sent, at.run.told.at(-1)]).toEqual([[MORE[1], ENTRY, SMALL], DONE])
  })

  it('signal lost halfway: what starts the app was not fetched, so what opens is the same as before; the rest follows when the page asks again', async () => {
    const at = await phone()
    at.run.network.mockImplementation(async (path: string, init?: Init) => { if (at.site.sent.length >= 5) at.site.files = false; return at.answers(path, init) })
    await at.asks()
    expect([at.site.sent.length, at.site.held.has(ENTRY), at.site.held.has(SMALL), at.run.told]).toEqual([5, false, false, [THERE]])
    nothingWritten(at)
    await expect(request(at.run, ENTRY).answer).rejects.toThrow('Failed to fetch')
    const had = [...at.site.held]
    at.site.sent.length = 0
    at.site.files = true
    at.run.network.mockImplementation(at.answers)
    await at.asks()
    expect([...at.site.sent].sort()).toEqual(LOADED.filter(path => !had.includes(path)).sort())
    expect(at.cache.asked).toEqual([ROOM])
  })

  it.each([['asks the network whatever it is told', true], ['says what it has', false]])('stopped by the browser halfway: the page asks again, and only what is missing is fetched, with no other room asked for (a browser that %s)', async (_, network) => {
    const at = await phone({ network })
    at.run.network.mockImplementation(async (path: string, init?: Init) => { if (at.site.sent.length >= 5) at.site.files = false; return at.answers(path, init) })
    await at.asks()
    const had = [...at.site.held]
    expect(had).toHaveLength(5)
    at.run.network.mockImplementation(at.answers)
    at.site.files = true
    at.site.sent.length = 0
    const next = at.again()
    await next.asks({ room: true })
    expect([...at.site.sent].sort()).toEqual(LOADED.filter(path => !had.includes(path)).sort())
    expect([at.cache.asked, next.run.told.at(-1)]).toEqual([[ROOM], DONE])
  })

  it('two pages of that time: one after the other, and each gets its own files', async () => {
    const at = await phone()
    const { done, over } = await running(at)
    await at.asks({ assets: [...MORE, SMALL], sizes: [] }, 'another')
    expect([at.site.sent.length, at.run.told]).toEqual([4, [THERE]])
    over()
    await done
    once(at)
    const OWN = '/assets/Own.AbCdEf12.js'
    await at.asks({ assets: [OWN, ENTRY, SMALL], sizes: [SIZE, SIZE, SIZE] }, 'another')
    expect(at.site.sent.slice(LOADED.length)).toEqual([OWN])
  })

  it('what a page said just before is done first: a file being kept here is not fetched for the browser too', async () => {
    const at = await phone()
    // The page is of the release kept, one of whose files is missing.
    await at.cache.put('/provider/outreach', new Response(shellHtml(), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': '5', 'x-hid-files': LOADED.join(' ') } }))
    for (const path of LOADED.filter(one => one !== CHUNK)) await at.cache.put(path, js())
    at.cache.asked.length = 0
    let over: () => void = () => undefined
    at.site.hold = new Promise(resolve => { over = resolve })
    const said = at.hears(waits)
    const asked = at.asks()
    await vi.waitFor(() => expect(at.site.open).toBe(1))
    over()
    await Promise.all([said, asked])
    expect([at.site.sent, at.cache.asked.includes(ROOM), at.run.told.at(-1)]).toEqual([[CHUNK], false, DONE])
  })

  it('a worker still on its way does nothing', async () => {
    const at = await phone({ over: false })
    at.run.self.registration.waiting = {}
    await at.asks()
    nothingDone(at)
  })

  it('only a page of this site is heard, and only build files are fetched', async () => {
    const at = await phone()
    await message(at.run, asks, 'https://other.example.test/provider/outreach')
    nothingDone(at)
    await at.asks({ assets: ['/api/v1/auth/session', 'https://other.example.test/assets/x.AbCdEf12.js', CHUNK, 7], sizes: [1, 2, SIZE, 3] })
    expect([at.site.sent, at.cache.written.get(ROOM)]).toEqual([[CHUNK], SIZE])
  })

  it('what an earlier worker wrote to ask for room goes, whatever is asked of this one first', async () => {
    const at = await phone()
    const next = at.again()
    await at.cache.put(ROOM, new Response('x'))
    runInContext('full = true', next.run.context as never)
    await next.asks()
    expect(at.cache.paths()).toEqual(at.kept)
  })

  describe('with the page\'s own side (src/outreachShell.ts), on one clock', () => {
    async function both(options: Parameters<typeof phone>[0] = {}) {
      const at = await phone(options)
      const turn = setImmediate
      vi.useFakeTimers()
      Object.assign(at.run.context, { Date, setTimeout: (fire: () => void, ms: number) => setTimeout(fire, ms), clearTimeout })
      const heard: [string, (event?: unknown) => void][] = []
      const fire = (on: string, event?: unknown) => { for (const [type, listener] of heard) if (type === on) listener(event) }
      const source = { url: `${ORIGIN}/provider/outreach`, id: 'then', postMessage: (data: unknown) => { fire('message', { data }) } }
      const active = { postMessage: (sent: unknown) => { const data = structuredClone(sent); void Promise.resolve().then(() => at.run.listeners.get('message')!({ data, source, waitUntil: () => undefined })) } }
      at.run.self.clients.matchAll = vi.fn(async () => [source])
      vi.stubGlobal('window', { location: { origin: ORIGIN }, isSecureContext: true })
      vi.stubGlobal('document', { querySelector: () => ({ getAttribute: () => ENTRY }) })
      vi.stubGlobal('navigator', { serviceWorker: { register: async () => ({ addEventListener: () => undefined }), ready: Promise.resolve({ active }), getRegistration: async () => ({ active }),
        addEventListener: (type: string, listener: (event?: unknown) => void) => { heard.push([type, listener]) } } })
      vi.stubGlobal('performance', { getEntriesByType: () => LOADED.map(path => ({ name: `${ORIGIN}${path}`, decodedBodySize: SIZE })) })
      const held: { name: string }[] = []
      at.run.self.navigator = { locks: { query: async () => ({ held: [...held] }) } }
      vi.resetModules()
      const shell = await import('../outreachShell')
      await shell.startOutreachShell()
      fire('controllerchange')
      await shell.keepOpenedApp()
      /** Time goes on, half a second at a time: what is read and written meanwhile takes none. */
      const pass = async (seconds: number) => {
        for (let i = 0; i < seconds * 2; i += 1) {
          await vi.advanceTimersByTimeAsync(500)
          for (let j = 0; j < 20; j += 1) await new Promise(resolve => { turn(resolve) })
        }
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      return {
        ...at, shell, pass,
        /** This page is sending nothing: it says so, and again as it is asked to (phoneRoom.tsx useWhatWaitsTold). */
        quiet: (nothing = false) => {
          clearTimeout(timer)
          const say = (again = false) => { void shell.keepOpenedApp(nothing, again).then(more => { if (more) timer = setTimeout(() => say(true), 30_000) }) }
          timer = setTimeout(() => say(), 2_000)
        },
        /** Something is sent, and answered so many seconds later. */
        sends: (seconds: number) => {
          clearTimeout(timer)
          held.push({ name: 'hid-outreach-send:1' })
          at.save()
          setTimeout(() => { held.pop() }, seconds * 1000)
        },
        /** The browser stops the worker and starts it again: nothing is left of what it remembered. */
        restarted: () => { runInContext('Object.assign(earlier, { took: false, files: new Set(), room: false, stop: null }); handed.clear(); full = false; given = making = ""; nothingWaitsSince = 0; hearing = Promise.resolve()', at.run.context as never) },
        /** What a page opened later can't get while the page itself is answered and its files are not. */
        missing: async () => {
          at.site.files = false
          const none: string[] = []
          for (const path of LOADED) await request(at.run, path, { page: 'later' }).answer!.catch(() => { none.push(path) })
          return none
        },
      }
    }
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

    it('nothing waits, there is room, and signal so slow that the release takes 70 seconds: each file is asked of the site once', async () => {
      const at = await both()
      let over: () => void = () => undefined
      at.site.hold = new Promise(resolve => { over = resolve })
      at.quiet(true)
      await at.pass(70)
      over()
      at.site.hold = null
      await at.pass(60)
      expect(LOADED.map(path => at.site.sent.filter(sent => sent === path).length)).toEqual(LOADED.map(() => 1))
    })

    it.each([['', false], [', and the browser has stopped the worker meanwhile', true]])('nothing waits, there is room, and the signal goes for a minute as the release is being kept%s: the next opening on weak signal is whole', async (_, stopped) => {
      const at = await both()
      at.site.files = false
      at.quiet(true)
      await at.pass(60)
      if (stopped) at.restarted()
      at.site.files = true
      await at.pass(60)
      expect(await at.missing()).toEqual([])
    })

    it.each([['3 MB', 3, true], ['5 MB, and the files don\'t come', 5, false]])('nothing waits, %s free, and the browser stops the worker every half minute: room for a release is asked for once', async (_free, left, files) => {
      const at = await both({ left: left * MB })
      at.site.files = files
      at.quiet(true)
      for (let i = 0; i < 12; i += 1) { await at.pass(30); at.restarted() }
      // The second is for the files alone, which a phone with that much room has.
      expect(at.cache.asked.filter(path => path === ROOM)).toHaveLength(2)
    })

    it('something is sent as files are fetched, and answered only after 12 seconds: nothing beside it, then the rest', async () => {
      const at = await both()
      at.site.hold = new Promise(() => undefined)
      at.quiet()
      await at.pass(5)
      expect(at.site.open).toBe(4)
      at.sends(12)
      at.site.hold = null
      // Another tab, which sends nothing, says so meanwhile.
      at.quiet()
      const before = at.site.sent.length
      await at.pass(11)
      expect(at.site.sent.length).toBe(before)
      await at.pass(30)
      expect([await at.missing(), at.cache.asked]).toEqual([[], [ROOM]])
    })

    it('no round of sending at all, as what waits is not this volunteer\'s: signal lost for 40 seconds, then back', async () => {
      const at = await both()
      at.site.files = false
      at.quiet()
      await at.pass(40)
      expect(at.site.held.size).toBe(0)
      at.site.files = true
      await at.pass(30)
      expect([await at.missing(), at.cache.asked]).toEqual([[], [ROOM]])
    })

    it.each([['asks the network whatever it is told', true], ['says what it has', false]])('nothing waits, and there is room for the files and not for a release: the next opening on weak signal is whole (a browser that %s)', async (_, network) => {
      const at = await both({ left: 5 * MB, network })
      at.quiet(true)
      await at.pass(5)
      expect(at.cache.asked).toEqual([ROOM, ROOM])
      await at.pass(120)
      once(at)
      expect([await at.missing(), at.cache.asked, await at.shell.phoneFull()]).toEqual([[], [ROOM, ROOM], true])
      nothingWritten(at)
    })

    it('the same where something waited at first, and is sent as they are fetched', async () => {
      const at = await both({ left: 5 * MB })
      at.site.hold = new Promise(() => undefined)
      at.quiet()
      await at.pass(4)
      expect(at.site.open).toBe(4)
      at.sends(1)
      at.site.hold = null
      await at.pass(1)
      at.quiet(true)
      await at.pass(5)
      expect(await at.missing()).toEqual([])
    })

    it('nothing waits, and there is room for a release: it is kept, and nothing is fetched for the browser beside it', async () => {
      const at = await both()
      at.quiet(true)
      await at.pass(120)
      once(at)
      // Room is asked for before the release is kept, and before its page takes the other's place.
      expect([at.cache.paths(), at.cache.asked.filter(path => path === ROOM)]).toEqual([[...LOADED, '/provider/outreach'].sort(), [ROOM, ROOM]])
    })

    it('no connection for ten minutes, as this phone knows, and what waits is not this volunteer\'s: fetched once there is one', async () => {
      const at = await both()
      at.run.network.mockImplementation(async (path: string, init?: Init) => { if (path === '/sw.js' && !at.site.files) throw new TypeError('Failed to fetch'); return at.answers(path, init) })
      const browser = navigator as unknown as { onLine?: boolean }
      browser.onLine = at.site.files = false
      at.quiet()
      await at.pass(600)
      expect(at.site.held.size).toBe(0)
      browser.onLine = at.site.files = true
      await at.pass(31)
      expect([await at.missing(), at.cache.asked]).toEqual([[], [ROOM]])
    })

    it('nothing waited, so the release was being kept; something is saved and waits: the browser has what was not kept', async () => {
      const at = await both()
      let over: () => void = () => undefined
      at.site.hold = new Promise(resolve => { over = resolve })
      await at.shell.keepOpenedApp(true)
      await at.pass(1)
      expect(at.site.open).toBeGreaterThan(0)
      at.sends(1)
      void at.shell.somethingWaits()
      over()
      at.site.hold = null
      at.quiet()
      await at.pass(5)
      expect(await at.missing()).toEqual([])
    })

    it.each([['done', 50], ['without room', 3]])('%s, that stays so in this opening, however often the browser starts the worker again and whatever is sent and saved since', async (_, left) => {
      const at = await both({ left: left * MB })
      at.quiet()
      await at.pass(5)
      const sent = [...at.site.sent]
      expect(sent).toHaveLength(left === 50 ? LOADED.length : 0)
      for (let i = 0; i < 3; i += 1) {
        at.restarted()
        await at.shell.keepOpenedApp()
        at.sends(1)
        void at.shell.somethingWaits()
        at.quiet()
        await at.pass(65)
      }
      expect([at.site.sent, at.cache.asked]).toEqual([sent, [ROOM]])
    })

    it('what waits can\'t be taken yet, so it is sent every 30 seconds, and each file takes 4 seconds: all is there before the second time', async () => {
      const at = await both()
      at.run.network.mockImplementation(async (path: string, init?: Init) => {
        if (init?.priority && !init.signal!.aborted) {
          await new Promise((resolve, stop) => {
            setTimeout(resolve, 4_000)
            init.signal!.addEventListener('abort', () => stop(stopped()))
          })
        }
        return at.answers(path, init)
      })
      at.quiet()
      await at.pass(5)
      at.sends(1)
      at.quiet()
      await at.pass(27)
      expect(await at.missing()).toEqual([])
    })
  })
})

describe('what opens with no signal is never lost', () => {
  const [OLD_ENTRY, OLD_STYLE] = ['/assets/index.OldOld12.js', '/assets/index.OldCss12.css']
  const OLD_LATER = '/assets/OfflineOutreach.OldLat12.js'
  const OLD = shellHtml(OLD_ENTRY, OLD_STYLE)
  const SHELL = '/provider/outreach'
  const OLD_KEPT = [OLD_ENTRY, OLD_STYLE, OLD_LATER, SHELL].sort()
  const NEW_KEPT = [ENTRY, STYLE, CHUNK, SHELL].sort()
  const says = (assets: readonly string[], more: Record<string, unknown> = {}) => ({ type: 'hid-outreach-keep', assets, ...more })
  const nothing = says([ENTRY, STYLE, CHUNK], { opened: true, clear: true })
  const waits = says([ENTRY, STYLE, CHUNK], { opened: true, clear: false })
  const sized = (size: number) => 'x'.repeat(size)
  const network = (run: Run) => run.network.mockImplementation(async (input: string | { url: string }) => {
    const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
    return path === SHELL ? html(shellHtml()) : path === STYLE ? css() : js(sized(450 * KB))
  })
  const away = (run: Run) => run.network.mockRejectedValue(new TypeError('Failed to fetch'))
  const kept = (body: string, more: Record<string, string> = {}, minutes = 60) => new Response(body, { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': String(Date.now() - minutes * 60_000), 'x-hid-length': String(body.length), ...more } })
  /** A phone with `left` bytes to spare, the release before kept whole and its files noted, as this worker leaves it; the new one is served. */
  async function phone(left = 50 * MB, { keepsOld = false, listed = OLD_KEPT.filter(path => path !== SHELL) } = {}) {
    const run = worker()
    network(run)
    const cache = run.cache()
    cache.bytes = 100 * MB
    cache.full = { says: new DOMException('Unexpected internal error.', 'UnknownError') }
    cache.keepsOld = keepsOld
    await cache.put(SHELL, kept(OLD, { 'content-type': 'text/html', 'x-hid-files': listed.join(' '), 'x-hid-opened-at': String(Date.now() - 60 * 60_000) }))
    for (const path of [OLD_ENTRY, OLD_STYLE, OLD_LATER]) await cache.put(path, kept(sized(400 * KB)))
    cache.bytes = 100 * MB - cache.left() + left
    cache.asked.length = 0
    // As a worker starts: no page has said anything yet.
    runInContext('nothingWaitsSince = 0', run.context as never)
    return run
  }
  const pageKept = async (run: Run) => (await run.cache().match(SHELL))?.text()
  const step = async (times = 200) => { for (let at = 0; at < times; at += 1) await new Promise(resolve => { setImmediate(resolve) }) }
  const open = async (run: Run, path: string = SHELL, page = '') => { const sent = request(run, path, { mode: path === SHELL ? 'navigate' : 'cors', page }); const answer = await sent.answer; await sent.settled(); return answer }

  describe('while this worker is still on its way', () => {
    it('what is kept stays as it is, whatever the page says: the worker in place opens that. Once this one is in place, the new release takes its place in the same opening', async () => {
      const run = await phone()
      const before = [...run.cache().entries]
      expect(await installed(run)).toBeNull()
      await message(run, nothing)
      await step()
      // The browser may be closed at any moment from here.
      expect([...run.cache().entries]).toEqual(before)
      expect(run.cache().asked).toEqual([])
      await lifecycle(run, 'activate')
      await message(run, nothing)
      expect(run.cache().paths()).toEqual(NEW_KEPT)
      expect(await pageKept(run)).toBe(shellHtml())
    })

    it.each([0, 3, 20])('the same where the browser says only a little later (%i steps) that this worker is on its way', async later => {
      const run = await phone()
      run.cache().slow = true
      const said = message(run, nothing)
      await step(later)
      run.self.registration.installing = {}
      await said
      // At most the new one's files wait beside.
      expect(await pageKept(run)).toBe(OLD)
      expect(run.cache().paths()).toEqual(expect.arrayContaining(OLD_KEPT))
    })

    it('the same on the hospital EHR\'s site, where Outreach was never opened', async () => {
      const run = worker({}, 'ehr.healthidentitydirectory.com')
      network(run)
      await run.cache().put('/provider/clinical', kept(OLD, { 'content-type': 'text/html' }))
      for (const path of [OLD_ENTRY, OLD_STYLE]) await run.cache().put(path, kept('old'))
      run.network.mockImplementation(async (input: string | { url: string }) => (String(typeof input === 'string' ? input : input.url).includes('/assets/') ? js() : html(shellHtml())))
      const before = [...run.cache().entries]
      expect(await installed(run)).toBeNull()
      expect([...run.cache().entries]).toEqual(before)
      await lifecycle(run, 'activate')
      await request(run, '/provider/clinical', { mode: 'navigate', origin: 'https://ehr.healthidentitydirectory.com' }).settled()
      expect(run.cache().paths()).toEqual([ENTRY, STYLE, '/provider/clinical'].sort())
    })

    it('the first worker of a phone keeps the app at once, and what the page names: nothing is in place there yet', async () => {
      const run = worker()
      network(run)
      const starts = installed(run)
      await message(run, nothing)
      expect(await starts).toBeNull()
      expect(run.cache().paths()).toEqual(NEW_KEPT)
    })
  })

  describe('the page kept', () => {
    it('is not written again as the same release is opened again', async () => {
      const run = await phone(0)
      run.network.mockImplementation(async () => html(OLD))
      for (let times = 0; times < 3; times += 1) {
        await open(run)
        await message(run, says([OLD_ENTRY, OLD_STYLE, OLD_LATER], { opened: true }))
        await message(run, says([OLD_ENTRY, OLD_STYLE, OLD_LATER], { opened: true, clear: times > 1 }))
      }
      expect(run.cache().asked).toEqual([])
      expect(run.cache().paths()).toEqual(OLD_KEPT)
    })

    it('is left alone where there is no room to note another of its files, on a phone where a write that fails takes the copy before with it', async () => {
      const run = await phone(0)
      const MORE = '/assets/Export.OldExp12.js'
      await message(run, says([OLD_ENTRY, OLD_STYLE, OLD_LATER, MORE], { opened: true }))
      expect(run.cache().asked).not.toContain(SHELL)
      expect(await pageKept(run)).toBe(OLD)
      expect(run.cache().paths()).toEqual(expect.arrayContaining(OLD_KEPT))
    })

    it('is left alone where what was written to ask for room can\'t be taken away again', async () => {
      const run = await phone(330 * KB)
      const [cache, MORE] = [run.cache(), '/assets/Export.OldExp12.js']
      await cache.put(MORE, kept(sized(20 * KB)))
      const taken = cache.delete.bind(cache)
      let stuck = true
      cache.delete = async path => { if (stuck && path === ROOM && cache.entries.has(`${ORIGIN}${ROOM}`)) throw new DOMException('No space left', 'NS_ERROR_FILE_NO_DEVICE_SPACE'); return taken(path) }
      await message(run, says([OLD_ENTRY, OLD_STYLE, OLD_LATER, MORE], { opened: true }))
      expect(cache.asked).toContain(ROOM)
      expect(cache.asked).not.toContain(SHELL)
      expect(await pageKept(run)).toBe(OLD)
      stuck = false
    })

    it.each([['leaves the copy before', true, Infinity], ['takes it away, and has room for it again only a little later', false, 4]])('stays whole where a write of the new one fails, in a browser that then %s', async (_, keepsOld, times) => {
      const run = await phone(50 * MB, { keepsOld })
      run.cache().refused.set(SHELL, times)
      await message(run, nothing)
      expect(await pageKept(run)).toBe(OLD)
      expect(run.cache().paths()).toEqual([...OLD_KEPT].sort())
    })

    it('comes back at the next opening with signal, with no other room asked for, where it is missing and its files are not', async () => {
      const run = await phone(100 * KB)
      await run.cache().delete(SHELL)
      run.network.mockImplementation(async () => html(OLD))
      await open(run)
      expect(run.cache().asked).toEqual([SHELL])
      expect(await pageKept(run)).toBe(OLD)
      expect(run.cache().paths()).toEqual(OLD_KEPT)
    })
  })

  describe('a file that can\'t be read just now is not a missing one', () => {
    it.each([['a file it names', OLD_ENTRY], ['its page', SHELL]])('the release kept stays on a full phone: %s', async (_, path) => {
      const run = await phone(600 * KB)
      run.cache().unreadable.add(path)
      await message(run, nothing)
      expect(run.cache().paths()).toEqual(expect.arrayContaining(OLD_KEPT))
      run.cache().unreadable.clear()
      away(run)
      expect(await (await open(run))!.text()).toBe(OLD)
    })

    it('and makes way for the new one only once that is whole', async () => {
      const run = await phone(20 * MB)
      run.cache().unreadable.add(OLD_ENTRY)
      await message(run, nothing)
      expect(run.cache().paths()).toEqual(NEW_KEPT)
    })
  })

  describe('a worker the browser has started again', () => {
    it.each([['on a phone with room', 20 * MB], ['on a phone nearly full', 1 * MB]])('keeps nothing of another release while something waits, not knowing which one the page is of (%s)', async (_, left) => {
      const run = await phone(left)
      await open(run, '/assets/Export.NewExp12.js')
      await message(run, says([ENTRY, STYLE, CHUNK, '/assets/Export.NewExp12.js']))
      await message(run, waits)
      expect(run.cache().asked).toEqual([])
      expect(run.cache().paths()).toEqual(OLD_KEPT)
      expect(run.cache().left()).toBe(left)
    })

    it('still keeps a file of the release kept', async () => {
      const run = await phone()
      await run.cache().delete(OLD_LATER)
      await open(run, OLD_LATER)
      expect(run.cache().paths()).toEqual(OLD_KEPT)
    })
  })

  describe('a list of loaded files cut short by the browser', () => {
    const cut = says([ENTRY, STYLE], { opened: true, clear: true })
    it('the worker adds what it handed that page itself, and nothing another page got', async () => {
      const run = await phone()
      for (const [path, page] of [[SHELL, 'one'], [ENTRY, 'one'], [STYLE, 'one'], [CHUNK, 'one'], ['/assets/Export.NewExp12.js', 'two']] as const) await open(run, path, page)
      await message(run, cut, undefined, 'one')
      expect(run.cache().paths()).toEqual(NEW_KEPT)
    })

    it.each([['long ago', 60], ['just now', 0]])('a release without its "No signal" page never takes the place of the one kept, whose own was kept %s', async (_, minutes) => {
      const run = await phone()
      await run.cache().put(OLD_LATER, kept(sized(400 * KB), {}, minutes))
      await message(run, cut)
      expect(await pageKept(run)).toBe(OLD)
      expect(run.cache().paths()).toEqual(expect.arrayContaining(OLD_KEPT))
      // The next opening names it.
      await message(run, nothing)
      expect(await pageKept(run)).toBe(shellHtml())
      expect(run.cache().paths()).toEqual(expect.arrayContaining(NEW_KEPT))
    })
  })

  it('a copy that is whole is never written again: two tabs that load the same file at once keep it once', async () => {
    const run = await phone()
    run.network.mockImplementation(async () => js())
    const FILE = '/assets/Export.OldExp12.js'
    await message(run, says([OLD_ENTRY, FILE]))
    run.cache().asked.length = 0
    run.cache().unreadable.add(FILE)
    const sent = request(run, FILE)
    await sent.answer
    run.cache().unreadable.clear()
    await sent.settled()
    expect(run.cache().asked).toEqual([])
  })

  it('a file of the release kept that can\'t be read just now is written anew only where there is room', async () => {
    const run = await phone(1 * MB)
    run.cache().unreadable.add(OLD_ENTRY)
    run.network.mockImplementation(async (input: string | { url: string }) => (String(typeof input === 'string' ? input : input.url).includes('/assets/') ? js(sized(2 * MB)) : html(OLD)))
    await open(run)
    expect((await (await open(run, OLD_ENTRY))!.text()).length).toBe(2 * MB)
    expect(run.cache().asked).not.toContain(OLD_ENTRY)
    run.cache().unreadable.clear()
    expect(run.cache().paths()).toEqual(OLD_KEPT)
    // With room it is, so what is damaged for good heals.
    run.cache().bytes += 50 * MB
    run.cache().unreadable.add(OLD_ENTRY)
    await open(run, OLD_ENTRY)
    expect(run.cache().asked).toContain(OLD_ENTRY)
  })

  it('says to the pages open here that the phone is full, and at the next opening once there is room, that it is not', async () => {
    const run = await phone(0)
    await message(run, nothing)
    expect(run.cache().paths()).toEqual(OLD_KEPT)
    expect(run.said).toEqual([{ type: 'hid-outreach-full', full: true }])
    // Also where nothing can be read or taken away just now.
    run.said.length = 0
    run.cache().unreadable.add(SHELL)
    await open(run)
    await message(run, nothing)
    expect(run.said.at(-1)).toEqual({ type: 'hid-outreach-full', full: true })
    run.cache().unreadable.clear()
    run.cache().bytes += 20 * MB
    await open(run)
    await message(run, nothing)
    expect(run.cache().paths()).toEqual(NEW_KEPT)
    expect(run.said.at(-1)).toEqual({ type: 'hid-outreach-full', full: false })
  })

  describe('on weak signal', () => {
    it('a release whose files the browser already has takes its place without asking the network again', async () => {
      const run = await phone()
      const loaded = new Set<string>()
      let signal = true
      run.network.mockImplementation(async (input: string | { url: string }, options?: { cache?: string }) => {
        const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
        if (!signal && !(options?.cache === 'force-cache' && loaded.has(path))) throw new TypeError('Failed to fetch')
        loaded.add(path)
        return path === SHELL ? html(shellHtml()) : path === STYLE ? css() : js()
      })
      for (const path of [SHELL, ENTRY, STYLE, CHUNK]) await open(run, path, 'one')
      signal = false
      await message(run, nothing, undefined, 'one')
      expect(run.cache().paths()).toEqual(NEW_KEPT)
    })

    it('what came of one stays until the next opening, and goes only once a page says that something waits', async () => {
      const run = await phone()
      run.network.mockImplementation(async (input: string | { url: string }) => {
        const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname
        if (path === CHUNK) throw new TypeError('Failed to fetch')
        return path === SHELL ? html(shellHtml()) : path === STYLE ? css() : js()
      })
      await message(run, nothing)
      const half = [...OLD_KEPT, ENTRY, STYLE, NEXT].sort()
      expect(run.cache().paths()).toEqual(half)
      // The browser starts the worker again: it knows nothing yet.
      runInContext('given = making = \'\'; nothingWaitsSince = 0', run.context as never)
      await open(run)
      await message(run, says([ENTRY, STYLE]))
      expect(run.cache().paths()).toEqual(half)
      await message(run, says([ENTRY, STYLE], { clear: false }))
      expect(run.cache().paths()).toEqual(OLD_KEPT)
    })
  })

  it.each([['a page opened', 'fetch'], ['a page\'s message', 'message']])('what was written only to ask for room goes at a worker\'s first event, with no signal too: %s', async (_, type) => {
    const run = await phone(1 * MB)
    await run.cache().put(ROOM, new Response('x'))
    away(run)
    if (type === 'fetch') await open(run)
    else await message(run, says([]))
    expect(run.cache().paths()).toEqual(OLD_KEPT)
  })

  it('where what is kept can\'t be opened at all, a build file is asked of the network', async () => {
    const run = await phone()
    run.cache().shut = true
    expect((await (await open(run, ENTRY))!.text()).length).toBe(450 * KB)
  })
})

describe('a file kept empty or cut short', () => {
  const left = (body: string, length?: number) => new Response(body, { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': String(Date.now() - 60 * 60 * 1000), ...(length === undefined ? {} : { 'x-hid-length': String(length) }) } })
  it.each([['empty, by a worker before this one', left('')], ['cut short', left('export', 20)]])('%s: the network\'s is handed to the page and kept in its place', async (_, copy) => {
    const run = worker({ [ENTRY]: [js('export const whole = 1')] })
    await run.cache().put('/provider/outreach', new Response(shellHtml()))
    await run.cache().put(ENTRY, copy)
    const first = request(run, ENTRY)
    expect(await (await first.answer)!.text()).toBe('export const whole = 1')
    await first.settled()
    expect(await (await run.cache().match(ENTRY))!.text()).toBe('export const whole = 1')
    // And that one is whole: no more requests.
    expect(await (await request(run, ENTRY).answer)!.text()).toBe('export const whole = 1')
    expect(run.network).toHaveBeenCalledTimes(1)
  })

  it('one kept whole by a worker before this one, its length not kept with it, is used', async () => {
    const run = worker()
    await run.cache().put(ENTRY, left('export const old = 1'))
    expect(await (await request(run, ENTRY).answer)!.text()).toBe('export const old = 1')
  })

  it('never counts as kept as a release takes its place: that release waits until the file is whole', async () => {
    const run = worker({ '/provider/outreach': [html(shellHtml())], [STYLE]: [css()] })
    await run.cache().put(ENTRY, left(''))
    await message(run, { type: 'hid-outreach-keep', assets: [ENTRY, STYLE], opened: true })
    expect(run.cache().paths()).not.toContain('/provider/outreach')
    run.network.mockImplementation(async (input: string | { url: string }) => (String(typeof input === 'string' ? input : input.url).includes('/assets/') ? js() : html(shellHtml())))
    await message(run, { type: 'hid-outreach-keep', assets: [ENTRY, STYLE], opened: true })
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, '/provider/outreach'].sort())
    expect(await (await run.cache().match(ENTRY))!.text()).toBe(CODE)
  })

  it('an app page kept empty is not handed out, and is asked for again', async () => {
    const run = worker()
    await run.cache().put('/provider/outreach', left(''))
    const sent = request(run, '/provider/outreach', { mode: 'navigate' })
    await expect(sent.answer).rejects.toThrow('Failed to fetch')
    await sent.settled()
  })
})

describe('a build file', () => {
  it('is the network\'s the first time, kept, then the copy kept, with no request', async () => {
    const run = worker({ [ENTRY]: [js('export const a = 1')] })
    await run.cache().put('/provider/outreach', new Response(shellHtml()))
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
    const no = () => basic(new Response('no', { status: 404, headers: { 'content-type': 'text/plain' } }))
    // Each is asked for once more: it may have been a copy the browser had.
    const run = worker({ [ENTRY]: [html(shellHtml()), html(shellHtml()), no(), no()] })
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
    const run = ehrWorker({ [ENTRY]: [js()], [STYLE]: [css()], [CHUNK]: [js()] })
    await run.cache().put('/provider/clinical', new Response(shellHtml('/assets/index-OldOld12.js'), { headers: { 'content-type': 'text/html', 'x-hid-opened-at': String(Date.now() - 24 * 60 * 60 * 1000) } }))
    await oldFiles(run)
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
    await message(run, { type: 'hid-outreach-keep', assets: [ENTRY, STYLE, CHUNK], opened: true }, `${EHR}/provider/clinical/outreach`)
    expect(await (await run.cache().match('/provider/clinical'))!.text()).toBe(shellHtml())
    expect(run.cache().paths()).toEqual([ENTRY, STYLE, CHUNK, '/provider/clinical'].sort())
  })

  it.each([['never', undefined], ['last opened over 14 days ago', String(Date.now() - 15 * 24 * 60 * 60 * 1000)]])('where Outreach was %s, the newest release is the one kept: nobody is handed an old EHR', async (_, openedAt) => {
    const run = ehrWorker({ '/provider/patients': [html(shellHtml())], [ENTRY]: [js()], [STYLE]: [css()] })
    // Nobody opens Outreach there, so no page says what waits.
    runInContext('nothingWaitsSince = 0', run.context as never)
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
    const SHARED = CHUNK
    const run = ehrWorker({ '/provider/patients': [html(shellHtml())], [STYLE]: [css(), css()] })
    const long = String(Date.now() - 60 * 60 * 1000)
    await run.cache().put('/provider/clinical', new Response(shellHtml('/assets/index-OldOld12.js'), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': long } }))
    await oldFiles(run)
    await run.cache().put(SHARED, new Response('shared', { headers: { 'content-type': 'text/javascript', 'x-hid-kept-at': long } }))
    let arrives: (response: Response) => void = () => undefined
    run.network.mockImplementationOnce(async () => html(shellHtml())).mockImplementationOnce(() => new Promise<Response>(resolve => { arrives = resolve }))
    const sent = request(run, '/provider/patients', { mode: 'navigate', origin: EHR })
    await vi.waitFor(() => { expect(run.network).toHaveBeenCalledTimes(2) })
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

  it('the same while something waits: that release is the one what waits is opened with', async () => {
    const run = ehrWorker()
    runInContext('nothingWaitsSince = 0', run.context as never)
    await run.cache().put('/provider/clinical', new Response(shellHtml(), { headers: { 'content-type': 'text/html', 'x-hid-kept-at': '5' } }))
    await message(run, { type: 'hid-outreach-keep', assets: [ENTRY, STYLE], opened: true, clear: false }, `${EHR}/provider/clinical/outreach`)
    expect(Number((await run.cache().match('/provider/clinical'))!.headers.get('x-hid-opened-at'))).toBeGreaterThan(Date.now() - 60_000)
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
