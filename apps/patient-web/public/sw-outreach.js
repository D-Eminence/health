/*
 * Health ID Outreach's offline app shell, added to the push worker (sw.js) on Outreach's own sites and on the hospital
 * EHR's sites (owner, 14 December 2026: "yes make hospital EHR open offline too"), and nowhere else. A volunteer on weak
 * signal who reloads, or opens Outreach with no signal, still gets the app, which then opens in "No signal" mode
 * (ehr-blue/departments/outreach/OfflineOutreach.tsx). On the EHR's site the page registers it only for a hospital
 * outreach team member (Outreach.tsx), and the app opens Outreach alone with no signal: nothing clinical is kept here.
 *
 * What it keeps, in one cache (SHELL_CACHE): the app's page (the build's index.html, under SHELL_PATH) and the build's
 * own content-hashed files under /assets/ (code, styles, fonts, images). Nothing else: never an /api/ answer, never
 * another site's page, never a page that is not the app's page, never what a person typed. Registrations waiting to be
 * sent stay where they always were (offlineQueue.ts), not here.
 *
 * - A page opened (a navigation): the network first, as before. On Outreach's site its answer is used whenever it comes
 *   within NAVIGATION_TIMEOUT_MS; only when there is no answer by then, or no connection at all, the last app page kept
 *   is used, and without one the browser's own page shows, as before. On the EHR's site (EHR_HOSTS) there is no time
 *   limit: the network's answer is always used, however slow, and the page kept only when there is no connection at
 *   all, so the EHR with any signal is exactly the release the network serves. A new release's page waits beside the one
 *   kept (NEXT_PATH) and takes its place once that release has opened as far as Outreach with every file it loaded kept
 *   (the page says so, src/outreachShell.ts); the files only the old one used are then deleted. Until then the old
 *   release still opens with no signal: a new one whose files never arrived would be a blank screen. On the EHR's site
 *   that holds only where Outreach was opened in the last OPENED_FOR_MS; anywhere else there the newest release is the
 *   one kept as soon as the files its page names are, so nobody is handed an old EHR.
 * - A phone too full for two releases keeps the old one alone: what the new one had filled is given back at once, for the
 *   registrations and results waiting to be sent, and it is tried again a little later (FULL_PATH, RETRY_MS).
 * - A build file (/assets/<name>-<hash>.<ext>): the copy kept, else the network, kept once it answers. A hashed name
 *   never changes content, so a kept copy is never stale.
 * - Anything else (the API, other files, other sites, anything but GET): not touched; the browser does as it always did.
 *
 * The cache's name carries a version: a worker with another version deletes the old cache as it starts. It takes over
 * at once (skipWaiting, clients.claim): what it serves is either the network's own answer or a file named by its hash,
 * so an open page is never handed anything that does not match it. scripts/check-launch-build.mjs checks the build's
 * copy of this file; outreachShellWorker.test.ts runs it.
 */
const SHELL_CACHE = 'hid-outreach-shell-v1'
const SHELL_CACHE_PREFIX = 'hid-outreach-shell-'
/** The hospital EHR's sites, as sw.js and src/productHostname.ts name them. */
const EHR_HOSTS = Object.freeze(['ehr.healthidentitydirectory.com', 'ehr.staging.healthidentitydirectory.com'])
const ON_EHR = EHR_HOSTS.includes(self.location.hostname)
/** Where the app's page is kept, and where it is asked for when the worker starts: the site's own workspace page. */
const SHELL_PATH = ON_EHR ? '/provider/clinical' : '/provider/outreach'
/** Where a new release's page waits until it can take that one's place. */
const NEXT_PATH = `${SHELL_PATH}?next`
/** Kept while the phone is too full for another release: nothing more is kept until RETRY_MS after it. */
const FULL_PATH = `${SHELL_PATH}?full`
const RETRY_MS = 10 * 60 * 1000
/** How long a page opened waits for the network before the page kept is used; none on the EHR's site (see above). */
const NAVIGATION_TIMEOUT_MS = ON_EHR ? null : 4000
/** The same while a new release waits: a phone on slow signal only gets it if the network is let answer. */
const NEXT_TIMEOUT_MS = 8000
/** A file kept less than this long before a new app page arrives may still be used by a page just opened: kept. */
const PRUNE_MARGIN_MS = 10 * 60 * 1000
const KEPT_AT = 'x-hid-kept-at'
/** On the page kept: when Outreach was last opened with that release. On the EHR's site it is protected this long after. */
const OPENED_AT = 'x-hid-opened-at'
const OPENED_FOR_MS = 14 * 24 * 60 * 60 * 1000
/** The build's content-hashed files, as scripts/check-launch-build.mjs names them. */
const HASHED_ASSET = /^\/assets\/[A-Za-z0-9][A-Za-z0-9_.-]*-[A-Za-z0-9_-]{8,}\.(?:js|css|png|svg|webp|jpe?g|gif|ico|woff2?)$/
/** The site's front page: a landing page or a move to the workspace, never the app's page, so never kept. */
const FRONT_PAGES = Object.freeze(['/', '/index.html'])
/** At most this many files are kept from one message from the page. */
const MESSAGE_LIMIT = 300

function ownUrl(value) {
  let url
  try { url = new URL(value, self.location.origin) } catch { return null }
  return url.origin === self.location.origin ? url : null
}

function isHashedAsset(url) {
  return url !== null && url.search === '' && url.hash === '' && HASHED_ASSET.test(url.pathname)
}

/**
 * What the worker does with a request: 'navigate' (the network first, else the app page kept), 'asset' (the copy
 * kept, else the network), or 'network' (nothing: the browser handles it as before).
 */
function shellRoute(request) {
  if (request.method !== 'GET') return 'network'
  const url = ownUrl(request.url)
  if (!url || url.pathname === '/api' || url.pathname.startsWith('/api/')) return 'network'
  if (request.mode === 'navigate') return 'navigate'
  return isHashedAsset(url) ? 'asset' : 'network'
}

/** The app's page as the network gave it, when it is one: the Vite page with its root and a script from /assets/. */
async function shellText(response) {
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) return null
  if (!/^text\/html\b/i.test(response.headers.get('content-type') || '')) return null
  const text = await response.clone().text()
  return /<div id="root"><\/div>/.test(text) && /<script type="module"[^>]*\ssrc="\/assets\//.test(text) ? text : null
}

/** The build files the app page names itself (its entry script, preloads and styles). */
function namedAssets(text) {
  return [...text.matchAll(/\s(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]).filter(path => isHashedAsset(ownUrl(path)))
}

/** The script that starts the release an app page is of. */
function entryOf(text) {
  return /<script type="module"[^>]*\ssrc="(\/assets\/[^"]+)"/.exec(text || '')?.[1]
}

function kept(body, type, more) {
  return new Response(body, { headers: { 'content-type': type, [KEPT_AT]: String(Date.now()), ...more } })
}

/** The app's page as it is kept; `opened`: Outreach has opened with that release, kept since `at` (now, when left out). */
function page(text, opened, at) {
  return kept(text, 'text/html; charset=utf-8', { ...(opened ? { [OPENED_AT]: String(Date.now()) } : {}), ...(at ? { [KEPT_AT]: at } : {}) })
}

/** When a copy was kept (or, with `header`, what that says); 0 for none. */
function timeOf(copy, header) {
  return Number(copy && copy.headers.get(header || KEPT_AT)) || 0
}

/** Whether the phone was too full for another release in the last RETRY_MS. */
async function tooFull(cache) {
  const since = Date.now() - timeOf(await cache.match(FULL_PATH))
  return since >= 0 && since < RETRY_MS
}

/**
 * The phone is full: gives back what the release that waits (or a first one not whole yet) had filled, and keeps no more
 * for now. What a phone types with no signal needs that room more. The release kept stays whole: its files came before.
 */
async function giveBack(cache) {
  const [whole, next] = [await cache.match(SHELL_PATH), await cache.match(NEXT_PATH)]
  const since = whole ? timeOf(next) || timeOf(await cache.match(FULL_PATH)) || Date.now() : 0
  const named = new Set(whole ? namedAssets(await whole.text()) : [])
  await cache.delete(NEXT_PATH)
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname
    if (path === SHELL_PATH || named.has(path)) continue
    if (timeOf(await cache.match(request)) >= since) await cache.delete(request)
  }
  await cache.put(FULL_PATH, kept('', 'text/plain'))
}

/** Keeps a build file the network gave, unless it is not one (an error, a redirect, or a page in its place). */
async function keepAsset(cache, path, response) {
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) return
  const type = response.headers.get('content-type') || ''
  if (!type || /^text\/html\b/i.test(type) || await tooFull(cache)) return
  try {
    await cache.put(path, kept(await response.arrayBuffer(), type))
  } catch (caught) {
    if (caught && caught.name === 'QuotaExceededError') await giveBack(cache)
    throw caught
  }
}

/** Asks the network for a build file not kept yet, and keeps it. Never throws. */
async function keepFromNetwork(cache, path) {
  try {
    if (await cache.match(path)) return
    await keepAsset(cache, path, await fetch(path, { credentials: 'same-origin' }))
  } catch { /* no signal: kept the next time it loads */ }
}

/**
 * Deletes the build files the new release didn't use, unless kept just now (a page just opened may use them) or since its
 * page came (`since`): the browser's list of what a page loaded stops at its first few hundred.
 */
async function pruneAssets(cache, used, since) {
  const before = Math.min(Date.now() - PRUNE_MARGIN_MS, since || Infinity)
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname
    if (path === SHELL_PATH || used.has(path)) continue
    const copy = await cache.match(request)
    if (!(timeOf(copy) >= before)) await cache.delete(request)
  }
}

async function keptText(cache, where) {
  const copy = await cache.match(where)
  return copy ? copy.text() : null
}

async function allKept(cache, paths) {
  return (await Promise.all([...paths].map(async path => Boolean(await cache.match(path))))).every(Boolean)
}

/** Whether the page kept (`copy`) is replaced only by a release that has opened as far as Outreach here. */
function protectedPage(copy) {
  return Boolean(copy) && (!ON_EHR || Date.now() - timeOf(copy, OPENED_AT) < OPENED_FOR_MS)
}

/**
 * Keeps the app's page the network gave. With none kept yet, or none to protect, it is kept once every file it names is;
 * another release than the one kept waits beside it (openedShell). `fetchFiles`: the page didn't get it, so its files are
 * asked for here.
 */
async function keepShell(response, fetchFiles) {
  const text = await shellText(response)
  if (!text) return
  const cache = await caches.open(SHELL_CACHE)
  const copy = await cache.match(SHELL_PATH)
  const guarded = protectedPage(copy)
  const keptAt = timeOf(copy)
  const previous = copy ? await copy.text() : null
  if (previous === text) { await cache.delete(NEXT_PATH); return }
  if (await tooFull(cache)) return
  const files = namedAssets(text)
  if (previous !== null) {
    // The time it first came stays with it: what was kept since is its own (giveBack, pruneAssets).
    const next = await cache.match(NEXT_PATH)
    if (!next || timeOf(next) < keptAt || await next.clone().text() !== text) await cache.put(NEXT_PATH, page(text))
  }
  if (!guarded || fetchFiles) await Promise.all(files.map(path => keepFromNetwork(cache, path)))
  if (guarded || !(await allKept(cache, files))) return
  const since = timeOf(await cache.match(NEXT_PATH))
  await cache.put(SHELL_PATH, page(text))
  await Promise.all([cache.delete(NEXT_PATH), cache.delete(FULL_PATH)])
  if (previous !== null) await pruneAssets(cache, new Set(files), since)
}

/**
 * The page has opened as far as Outreach, "No signal" page included, having loaded `paths`. When that is the release that
 * waits, and every file it names or loaded is kept, it takes the place of the one kept.
 */
async function openedShell(cache, paths) {
  const opened = text => paths.includes(entryOf(text))
  let next = await keptText(cache, NEXT_PATH)
  if (!opened(next)) {
    const copy = await cache.match(SHELL_PATH)
    const at = String(timeOf(copy))
    const whole = copy ? await copy.text() : null
    if (opened(whole)) { await cache.put(SHELL_PATH, page(whole, true, at)); return }
    // Opened before this worker took over, or its page couldn't be kept then: asked for now.
    await keepShellNow()
    next = await keptText(cache, NEXT_PATH)
    if (!opened(next)) return
  }
  const used = new Set([...namedAssets(next), ...paths])
  await Promise.all([...used].map(path => keepFromNetwork(cache, path)))
  if (!(await allKept(cache, used))) return
  const since = timeOf(await cache.match(NEXT_PATH))
  await cache.put(SHELL_PATH, page(next, true))
  await Promise.all([cache.delete(NEXT_PATH), cache.delete(FULL_PATH)])
  await pruneAssets(cache, used, since)
}

/** The app's page and the files it names, asked for as the worker starts, so the first visit already works offline. */
async function keepShellNow() {
  try {
    await keepShell(await fetch(SHELL_PATH, { credentials: 'same-origin', cache: 'no-store' }), true)
  } catch { /* no signal: kept on the next page opened with signal */ }
}

async function keptShell() {
  const cache = await caches.open(SHELL_CACHE)
  return (await cache.match(SHELL_PATH)) || null
}

/**
 * The network's answer when it comes in time; else the app page kept; else the network's answer, whenever it comes. With
 * no time limit (the EHR's site), the network's answer whenever it comes, and the app page kept only when it fails.
 */
async function answerNavigation(network) {
  if (NAVIGATION_TIMEOUT_MS === null) {
    try { return { response: await network, served: true } } catch { /* no connection at all: the page kept, if any */ }
    const copy = await keptShell().catch(() => null)
    return copy ? { response: copy, served: false } : { response: network, served: true }
  }
  const waiting = await caches.open(SHELL_CACHE).then(cache => cache.match(NEXT_PATH)).catch(() => null)
  let timer
  const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), waiting ? NEXT_TIMEOUT_MS : NAVIGATION_TIMEOUT_MS) })
  const first = await Promise.race([network.then(response => ({ response }), () => ({ failed: true })), late])
  clearTimeout(timer)
  if (first && first.response) return { response: first.response, served: true }
  const copy = await keptShell().catch(() => null)
  if (copy) return { response: copy, served: false }
  return { response: network, served: true }
}

function onNavigate(event) {
  const front = FRONT_PAGES.includes(new URL(event.request.url).pathname)
  const network = fetch(event.request)
  network.catch(() => undefined)
  // Copied as it comes, before the page is handed it: once it has been, it can't be read again, and nothing was kept.
  const copied = front ? null : network.then(response => response.clone())
  const answer = answerNavigation(network)
  event.respondWith(answer.then(chosen => chosen.response))
  event.waitUntil(Promise.all([copied, answer])
    .then(([response, chosen]) => (front ? undefined : keepShell(response, !chosen.served)))
    .catch(() => undefined))
}

async function answerAsset(event) {
  const cache = await caches.open(SHELL_CACHE)
  const copy = await cache.match(event.request.url)
  if (copy) return copy
  const response = await fetch(event.request)
  const path = new URL(event.request.url).pathname
  event.waitUntil(keepAsset(cache, path, response.clone()).catch(() => undefined))
  return response
}

self.addEventListener('install', event => {
  self.skipWaiting()
  event.waitUntil(keepShellNow())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith(SHELL_CACHE_PREFIX) && name !== SHELL_CACHE).map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const route = shellRoute(event.request)
  if (route === 'navigate') onNavigate(event)
  else if (route === 'asset') event.respondWith(answerAsset(event))
})

/*
 * The page, once it is open, names the build files it has loaded (src/outreachShell.ts): those it loaded before this
 * worker took over are kept too. `opened`: it has opened as far as Outreach, so its release can be the one kept
 * (openedShell). Only from a page of this site, and only build files: anything else named is ignored.
 */
self.addEventListener('message', event => {
  const source = event.source
  const from = source && typeof source.url === 'string' ? ownUrl(source.url) : null
  const message = event.data
  if (!from || !message || message.type !== 'hid-outreach-keep' || !Array.isArray(message.assets)) return
  const paths = message.assets.slice(0, MESSAGE_LIMIT).filter(value => typeof value === 'string')
    .map(ownUrl).filter(isHashedAsset).map(url => url.pathname)
  event.waitUntil((async () => {
    if (!(await keptShell().catch(() => null))) await keepShellNow()
    const cache = await caches.open(SHELL_CACHE)
    await Promise.all(paths.map(path => keepFromNetwork(cache, path)))
    if (message.opened === true) await openedShell(cache, paths)
  })().catch(() => undefined))
})
