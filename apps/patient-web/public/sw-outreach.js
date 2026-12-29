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
 * - While something waits on the phone to be sent, no other release is kept beside one that opens: what waits has the room.
 *   The page says when nothing does (keepShell).
 * - A phone too full for two releases keeps the old one alone, with the files it is known to use (FILES): all the rest is
 *   given back at once, and a new one is tried again each time Outreach is opened with signal and nothing waits (FULL_PATH).
 *   Whether there is room is asked with a real write before anything of another release is kept (room, RELEASE_ROOM).
 * - Whatever a write fails with, the file that failed goes and the room is given back (keepWhole). A copy that is empty or
 *   cut short counts as missing (whole): it is never handed to a page, and is fetched again.
 * - This worker is put in place only where there is room for it (install): else the one before it stays.
 * - A build file (/assets/<name>.<hash>.<ext>): the copy kept, else the network, kept once it answers. A hashed name
 *   never changes content, so a kept copy is never stale.
 * - Anything else (the API, other files, other sites, anything but GET): not touched; the browser does as it always did.
 *
 * The cache's name carries a version: a worker with another version deletes the old cache as it starts. It takes over
 * at once (skipWaiting, clients.claim): what it serves is either the network's own answer or a file named by its hash,
 * so an open page is never handed anything that does not match it. A worker from before 28 December 2026 keeps nothing of
 * a build whose files are named as this one's are: it leaves the release it has alone until this worker is in place
 * (vite.config.ts). sw.js names this file's content, so both change together. scripts/check-launch-build.mjs checks the
 * build's copy of this file; outreachShellWorker.test.ts runs it.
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
/** Kept while the phone is too full for another release: nothing more is kept until there is room. The page says so. */
const FULL_PATH = `${SHELL_PATH}?full`
/** What is written, and taken away at once, to know whether there is room (room): in pieces, so none is short of room for long. */
const ROOM_PATHS = Object.freeze(Array.from({ length: 20 }, (_, at) => `${SHELL_PATH}?room=${at}`))
const PIECE = 300 * 1024
/** The pieces that must fit. For this worker: both its files, many times over. */
const WORKER_ROOM = 1
/** For another release beside the one kept, 6 MB: about 4 MB, and the rest for what is typed with no signal. */
const RELEASE_ROOM = ROOM_PATHS.length
/** How long after a new worker starts it looks for room for itself, and, if it could give any back, looks once more. */
const ROOM_FIRST_MS = 3000
const ROOM_AGAIN_MS = 1000
/** How long a page's word that nothing waits on this phone to be sent holds; it says so itself as soon as something does. */
const NOTHING_WAITS_MS = 10 * 60 * 1000
/** How long a page opened waits for the network before the page kept is used; none on the EHR's site (see above). */
const NAVIGATION_TIMEOUT_MS = ON_EHR ? null : 4000
/** The same while a new release waits: a phone on slow signal only gets it if the network is let answer. */
const NEXT_TIMEOUT_MS = 8000
/** A file kept less than this long before a new app page arrives may still be used by a page just opened: kept. */
const PRUNE_MARGIN_MS = 10 * 60 * 1000
const KEPT_AT = 'x-hid-kept-at'
/** How many bytes a copy has when it is whole. */
const LENGTH = 'x-hid-length'
/** On the page kept: when Outreach was last opened with that release. On the EHR's site it is protected this long after. */
const OPENED_AT = 'x-hid-opened-at'
const OPENED_FOR_MS = 14 * 24 * 60 * 60 * 1000
/** On the page kept, once Outreach has opened with it: the build files its release uses. */
const FILES = 'x-hid-files'
/** The build's content-hashed files, as scripts/check-launch-build.mjs names them, or as earlier builds did (Name-hash). */
const HASHED_ASSET = /^\/assets\/[A-Za-z0-9][A-Za-z0-9_.-]*[-.][A-Za-z0-9_-]{8,}\.(?:js|css|png|svg|webp|jpe?g|gif|ico|woff2?)$/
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
  return /<div id="root">(?:<!--[^<>]*-->)?<\/div>/.test(text) && /<script type="module"[^>]*\ssrc="\/assets\//.test(text) ? text : null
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
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
  return new Response(bytes, { headers: { 'content-type': type, [KEPT_AT]: String(Date.now()), [LENGTH]: String(bytes.byteLength), ...more } })
}

/** The app's page as it is kept; `files`: those its release uses, once Outreach has opened with it; `at`: kept since (now, when left out). */
function page(text, files, at) {
  return kept(text, 'text/html; charset=utf-8', { ...(files ? { [OPENED_AT]: String(Date.now()), [FILES]: files.join(' ') } : {}), ...(at ? { [KEPT_AT]: at } : {}) })
}

/** The build files the page kept is known to use; none until Outreach has opened with it. */
function filesOf(copy) {
  return ((copy && copy.headers.get(FILES)) || '').split(' ').filter(Boolean)
}

const pathOf = request => new URL(request.url).pathname

let last = Promise.resolve()
/** One at a time: what is kept or taken away here is never judged on what another step is just changing. Never for the network. */
function inTurn(work) {
  const turn = last.then(work)
  last = turn.catch(() => undefined)
  return turn
}

/** When a copy was kept (or, with `header`, what that says); 0 for none. */
function timeOf(copy, header) {
  return Number(copy && copy.headers.get(header || KEPT_AT)) || 0
}

/**
 * What is kept under `path`, for its headers only: its body is closed. Some browsers give a deleted file's room back only
 * once nobody has its body open, so nothing here is left open: a copy is closed (this) or read to its end (whole).
 */
async function noted(cache, path) {
  const copy = await cache.match(path)
  if (copy && copy.body) copy.body.cancel().catch(() => undefined) /* not waited for: it may never answer */
  return copy
}

/**
 * The copy kept under `path`, when it is whole; else null. An empty or cut one counts as missing. Of a copy kept before its
 * length was (LENGTH), only an empty one can be told.
 */
async function whole(cache, path) {
  const copy = await cache.match(path)
  if (!copy) return null
  const body = await copy.arrayBuffer().catch(() => null)
  return body && body.byteLength > 0 && body.byteLength >= timeOf(copy, LENGTH) ? new Response(body, { headers: copy.headers }) : null
}

/** Keeps `copy` under `path` whole, or not at all. Browsers call a full phone by many names, and one may say nothing. */
async function keepWhole(cache, path, copy) {
  try {
    await cache.put(path, copy)
    if (await whole(cache, path)) return
  } catch { /* taken away below */ }
  await cache.delete(path).catch(() => undefined)
  throw new Error(`${path} could not be kept`)
}

const clearRoom = cache => Promise.all(ROOM_PATHS.map(path => cache.delete(path).catch(() => undefined)))

/**
 * Whether the phone has room for as many `pieces` more. Only a real write tells: what a browser says of its storage
 * (navigator.storage.estimate) is how much a site may use, not what the phone has left. Random bytes, as some browsers
 * keep equal ones in next to nothing.
 */
async function room(cache, pieces) {
  let there = true
  for (const path of ROOM_PATHS.slice(0, pieces)) {
    const bytes = new Uint8Array(PIECE)
    for (let at = 0; at < PIECE; at += 65536) crypto.getRandomValues(bytes.subarray(at, at + 65536))
    there = await keepWhole(cache, path, kept(bytes, 'application/octet-stream')).then(() => true, () => false)
    if (!there) break
  }
  await clearRoom(cache)
  return there
}

/** The app's page the network last gave. */
let given = ''
/** The one of another release that is being kept: it was allowed to be (keepShell), and nothing has failed since. */
let making = ''
/** When a page last said that nothing waits on this phone to be sent; 0 when something does, or none has said. */
let nothingWaitsSince = 0
const nothingWaits = () => Date.now() - nothingWaitsSince < NOTHING_WAITS_MS

/**
 * When the first file of another release than the one kept (`copy`, whose page is `text`) was kept; Infinity when that isn't
 * known. A worker before this one kept such files, some without noting that the release came: they are dated by those only
 * its page names, kept since the one kept was last opened.
 */
async function firstOfAnother(cache, copy, text) {
  const its = new Set(namedAssets(text))
  const named = namedAssets(await keptText(cache, NEXT_PATH) || given).filter(path => !its.has(path))
  const times = await Promise.all(named.map(async path => timeOf(await noted(cache, path))))
  return Math.min(...times.filter(at => at > timeOf(copy)))
}

/**
 * The phone is full: gives back all but the release kept, and keeps no more for now. What a phone types with no signal
 * needs that room more. Until Outreach has opened with the release kept, its files are those kept before another came: before
 * the first known to be that one's, else before the margin in which the worker before this one may have kept some of them.
 * With no other known to have come, all here is the kept one's own. A page kept that can't open (opening) goes with the rest.
 * Not `full`, only what is known to be another release's goes: what was kept since its first file. Whether anything went.
 */
async function giveBack(cache, full = true) {
  making = ''
  const copy = await opening(cache)
  const text = copy ? await copy.text() : ''
  const listed = filesOf(copy)
  let since = 0
  if (!full) since = await firstOfAnother(cache, copy, text)
  else if (copy && !listed.length) {
    const next = await noted(cache, NEXT_PATH)
    const came = timeOf(next) || Date.now()
    const first = await firstOfAnother(cache, copy, text)
    const another = Boolean(next) || (given !== '' && given !== text)
    since = first < came ? first : !another ? Infinity : timeOf(copy) < came - PRUNE_MARGIN_MS ? came - PRUNE_MARGIN_MS : came
  }
  const its = new Set([...listed, ...namedAssets(text)])
  const noMore = async () => { if (!await noted(cache, FULL_PATH)) await cache.put(FULL_PATH, kept('', 'text/plain')) }
  await clearRoom(cache)
  let went = (await Promise.all([NEXT_PATH, ...(copy ? [] : [SHELL_PATH])].map(path => cache.delete(path)))).includes(true)
  if (full) await noMore().catch(() => undefined)
  for (const request of await cache.keys()) {
    const path = pathOf(request)
    if (path === SHELL_PATH || its.has(path)) continue
    if (timeOf(await noted(cache, request)) >= since) went = await cache.delete(request) || went
  }
  if (full) await noMore()
  return went
}

/**
 * Whether a build file may be kept now. `its`: it is of the release kept, which has the room another gave back. Those of
 * another release only once that one is being kept (keepShell).
 */
async function mayKeep(cache, its) {
  if (its) return true
  if (await noted(cache, FULL_PATH)) return false
  return ['', making, await keptText(cache, SHELL_PATH)].includes(given)
}

/** Keeps a build file the network gave, unless it is not one (an error, a redirect, or a page in its place) or may not be. */
async function keepAsset(cache, path, response, its) {
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) return
  const type = response.headers.get('content-type') || ''
  if (!type || /^text\/html\b/i.test(type)) return
  const body = await response.arrayBuffer()
  await inTurn(async () => {
    if (!await mayKeep(cache, its)) return
    try {
      await keepWhole(cache, path, kept(body, type))
    } catch (caught) {
      await giveBack(cache)
      throw caught
    }
  })
}

/**
 * Keeps `next` as the app's page. When it can't be, the one before it is put back: there is never none in its place, as
 * which files are kept is judged by it.
 */
async function keepPage(cache, next) {
  const before = await whole(cache, SHELL_PATH)
  const body = before ? await before.clone().arrayBuffer() : null
  try {
    await keepWhole(cache, SHELL_PATH, next)
  } catch (caught) {
    if (before) await keepWhole(cache, SHELL_PATH, new Response(body, { headers: before.headers }))
    await giveBack(cache)
    throw caught
  }
}

/** Asks the network for a build file not kept yet, and keeps it. Never throws. */
async function keepFromNetwork(cache, path, its) {
  try {
    if (await whole(cache, path) || !await mayKeep(cache, its)) return
    await keepAsset(cache, path, await fetch(path, { credentials: 'same-origin' }), its)
  } catch { /* no signal: kept the next time it loads */ }
}

/**
 * The page `text` takes the place of the one kept, and the build files it doesn't use go, unless kept just now (a page just
 * opened may use them) or since it came: the browser's list of what a page loaded stops at its first few hundred. `used`:
 * those it is known to use; `opened`: Outreach has opened with it.
 */
async function takePlace(cache, text, used, opened) {
  // With none kept yet, all that is here is this one's: its page came late, on weak signal.
  const before = await noted(cache, SHELL_PATH) ? Math.min(Date.now() - PRUNE_MARGIN_MS, timeOf(await noted(cache, NEXT_PATH)) || Infinity) : 0
  const old = []
  const its = new Set(used)
  for (const request of await cache.keys()) {
    const path = pathOf(request)
    if (path === SHELL_PATH || its.has(path)) continue
    if (timeOf(await noted(cache, request)) >= before) its.add(path)
    else old.push(request)
  }
  await keepPage(cache, page(text, opened ? [...its] : null))
  making = ''
  await Promise.all([NEXT_PATH, FULL_PATH, ...old].map(one => cache.delete(one)))
}

async function keptText(cache, where) {
  const copy = await whole(cache, where)
  return copy ? copy.text() : null
}

async function allKept(cache, paths) {
  return (await Promise.all([...paths].map(async path => Boolean(await whole(cache, path))))).every(Boolean)
}

/** The page kept, when it can open: it is whole, and so is every file it names. */
async function opening(cache) {
  const copy = await whole(cache, SHELL_PATH)
  return copy && await allKept(cache, namedAssets(await copy.clone().text())) ? copy : null
}

/** Whether the page kept (`copy`) is replaced only by a release that has opened as far as Outreach here. */
function protectedPage(copy) {
  return Boolean(copy) && (!ON_EHR || Math.abs(Date.now() - timeOf(copy, OPENED_AT)) < OPENED_FOR_MS)
}

/**
 * Keeps the app's page the network gave. With none kept yet, or none to protect, it is kept once every file it names is;
 * another release than the one kept waits beside it (openedShell).
 *
 * Another release is about 4 MB, and it never takes the room of what waits here to be sent: it is kept only where a page has
 * said that nothing does, and where a first write in small steps shows that there is room for it (no browser says beforehand
 * how much a phone has). Where the one kept can't open, as Outreach must open with no signal, it is also kept while something
 * waits: asked for only once in an opening, when Outreach is open and sending nothing (`quiet`), and only if there is room.
 * `fetchFiles`: the page didn't get it, so its files are asked for here.
 */
async function keepShell(response, fetchFiles, quiet) {
  const text = await shellText(response)
  if (!text) return
  given = text
  const cache = await caches.open(SHELL_CACHE)
  const files = namedAssets(text)
  let [guarded, there] = [false, null]
  const more = await inTurn(async () => {
    await clearRoom(cache)
    const copy = await opening(cache)
    guarded = protectedPage(copy)
    const old = await whole(cache, SHELL_PATH)
    there = old ? await old.clone().text() : null
    const full = Boolean(await noted(cache, FULL_PATH))
    // The note of a full phone goes as soon as there is room again, asked for once Outreach is sending nothing, whatever waits.
    const freed = async () => { if (full && (quiet || nothingWaits()) && await room(cache, RELEASE_ROOM)) await cache.delete(FULL_PATH) }
    if (copy && there === text) {
      await cache.delete(NEXT_PATH)
      await freed()
      return false
    }
    // Nothing here yet at all: a first visit. A phone that was too full may have lost its page, and still hold what waits.
    const first = (await cache.keys()).length === 0
    if (!first && !nothingWaits() && !(old && !protectedPage(old)) && (copy || !quiet)) {
      // What is left of another release here goes too.
      if (copy) await giveBack(cache, false)
      await freed()
      return false
    }
    // The time it first came stays with it: what was kept since is its own (takePlace).
    const waits = await keptText(cache, NEXT_PATH) === text && timeOf(await noted(cache, NEXT_PATH)) >= timeOf(copy)
    const ask = copy ? full || !waits : !first && !nothingWaits()
    if (ask && !await room(cache, RELEASE_ROOM)) { await giveBack(cache); return false }
    if (copy && !waits) await keepWhole(cache, NEXT_PATH, page(text)).catch(async caught => { await giveBack(cache); throw caught })
    if (full) await cache.delete(FULL_PATH)
    making = text
    return true
  })
  if (!more) return
  if (!guarded || fetchFiles) await Promise.all(files.map(path => keepFromNetwork(cache, path)))
  if (guarded) return
  await inTurn(async () => {
    // Its files may have come long after it: Outreach may have opened with it by then.
    if (await keptText(cache, SHELL_PATH) === there && await allKept(cache, files)) await takePlace(cache, text, files, false)
  })
}

/** Outreach has opened with the release kept, having loaded `paths`: noted on it, with the files it uses. Whether it had. */
function openedKept(cache, paths) {
  return inTurn(async () => {
    const copy = await whole(cache, SHELL_PATH)
    const text = copy ? await copy.text() : null
    if (!paths.includes(entryOf(text))) return false
    const files = new Set([...filesOf(copy), ...namedAssets(text), ...paths])
    if (filesOf(copy).length === 0) {
      // The first time: any kept before another release came is its own too.
      const next = Math.min(timeOf(await noted(cache, NEXT_PATH)) || Infinity, await firstOfAnother(cache, copy, text))
      for (const request of await cache.keys()) {
        if (pathOf(request) !== SHELL_PATH && timeOf(await noted(cache, request)) < next) files.add(pathOf(request))
      }
    }
    await keepPage(cache, page(text, [...files], String(timeOf(copy))))
    return true
  })
}

/**
 * The page has opened as far as Outreach, "No signal" page included, having loaded `paths`. When that is the release that
 * waits, and every file it names or loaded is kept, it takes the place of the one kept. `quiet`: it is sending nothing.
 */
async function openedShell(cache, paths, quiet) {
  const waits = async () => { const text = await keptText(cache, NEXT_PATH); return paths.includes(entryOf(text)) ? text : null }
  let next = await waits()
  if (!next || next !== making) {
    const its = await openedKept(cache, paths)
    // Nothing more to do, unless another release came late, or there was no room for one.
    if (its && !await noted(cache, FULL_PATH) && ['', await keptText(cache, SHELL_PATH)].includes(given)) return
    if (!quiet && !nothingWaits()) return
    await keepShellNow(quiet)
    if (its) return
    next = await waits()
    if (next && next !== making) return
    await Promise.all(paths.map(path => keepFromNetwork(cache, path)))
  }
  if (next) {
    const used = [...new Set([...namedAssets(next), ...paths])]
    await Promise.all(used.map(path => keepFromNetwork(cache, path)))
    await inTurn(async () => { if (await waits() === next && await allKept(cache, used)) await takePlace(cache, next, used, true) })
  }
  // Kept already: this message came twice, or nothing was protected there.
  await openedKept(cache, paths)
}

/** The app's page and the files it names, asked for as the worker starts, so the first visit already works offline. */
async function keepShellNow(quiet) {
  try {
    await keepShell(await fetch(SHELL_PATH, { credentials: 'same-origin', cache: 'no-store' }), true, quiet)
  } catch { /* no signal: kept on the next page opened with signal */ }
}

async function keptShell() {
  return whole(await caches.open(SHELL_CACHE), SHELL_PATH)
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
  const waiting = await caches.open(SHELL_CACHE).then(cache => noted(cache, NEXT_PATH)).catch(() => null)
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
  const copy = await whole(cache, event.request.url)
  if (copy) return copy
  const response = await fetch(event.request)
  const path = new URL(event.request.url).pathname
  event.waitUntil(keepAsset(cache, path, response.clone()).catch(() => undefined))
  return response
}

self.addEventListener('install', event => {
  self.skipWaiting()
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE)
    const used = (await cache.keys()).length > 0
    await keepShellNow()
    // The browser stores this worker as this step ends, and one it could not store is never started again. So it is put in
    // place only where there is room for it; else this step fails, the worker before it stays, and the next opening tries again.
    // On a phone used before, not as the page starts and opens what waits to be sent.
    const wait = ms => new Promise(resolve => { setTimeout(resolve, ms) })
    if (used) await wait(ROOM_FIRST_MS)
    if (await inTurn(() => room(cache, WORKER_ROOM))) return
    const went = await inTurn(() => giveBack(cache)).catch(() => false)
    if (went) await wait(ROOM_AGAIN_MS)
    if (!went || !await inTurn(() => room(cache, WORKER_ROOM))) throw new Error('No room for this worker')
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith(SHELL_CACHE_PREFIX) && name !== SHELL_CACHE).map(name => caches.delete(name)))
    // On a full phone, what the worker before this one went on keeping until now goes too.
    const cache = await caches.open(SHELL_CACHE)
    await inTurn(async () => {
      await clearRoom(cache)
      if (await noted(cache, FULL_PATH)) await giveBack(cache)
    }).catch(() => undefined)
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
 * (openedShell). `clear`, said once it is sending nothing: whether nothing at all waits on this phone to be sent. Only from
 * a page of this site, and only build files: anything else named is ignored.
 */
self.addEventListener('message', event => {
  const source = event.source
  const from = source && typeof source.url === 'string' ? ownUrl(source.url) : null
  const message = event.data
  if (!from || !message || message.type !== 'hid-outreach-keep' || !Array.isArray(message.assets)) return
  const paths = message.assets.slice(0, MESSAGE_LIMIT).filter(value => typeof value === 'string')
    .map(ownUrl).filter(isHashedAsset).map(url => url.pathname)
  if (typeof message.clear === 'boolean') nothingWaitsSince = message.clear ? Date.now() : 0
  event.waitUntil((async () => {
    if (!(await keptShell().catch(() => null))) await keepShellNow()
    const cache = await caches.open(SHELL_CACHE)
    const its = paths.includes(entryOf(await keptText(cache, SHELL_PATH)))
    const full = await inTurn(async () => {
      if (its || !await noted(cache, FULL_PATH)) return false
      await giveBack(cache)
      return true
    })
    if (!full) await Promise.all(paths.map(path => keepFromNetwork(cache, path, its)))
    if (message.opened === true) await openedShell(cache, paths, typeof message.clear === 'boolean')
  })().catch(() => undefined))
})
