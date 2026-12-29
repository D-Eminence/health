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
 * - A phone too full for two releases keeps the old one alone, with the files it is known to use (FILES): the rest is given
 *   back (giveBack), and a new one is tried again each time Outreach is opened with signal. The pages open here are told
 *   (tellPages); nothing is written for that.
 *   Whether there is room is asked with one real write before anything of another release is kept (room, RELEASE_ROOM).
 * - Whatever a write fails with, the file that failed goes and the room is given back (keepWhole). A copy that is empty or
 *   cut short counts as missing (whole): it is never handed to a page, and is fetched again.
 * - Until this worker is in place, what is kept stays the one before's to answer with (onItsWay), and it writes nothing.
 * - A build file (/assets/<name>.<hash>.<ext>): the copy kept, else the network, kept once it answers. A hashed name
 *   never changes content, so a kept copy is never stale.
 * - Anything else (the API, other files, other sites, anything but GET): not touched; the browser does as it always did.
 *
 * The cache's name carries a version: a worker with another version deletes the old cache as it starts. It takes over
 * at once (skipWaiting, clients.claim): what it serves is either the network's own answer or a file named by its hash,
 * so an open page is never handed anything that does not match it. A worker from before 29 December 2026 keeps nothing of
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
/** What is written, and taken away at once, to know whether there is room (room). */
const ROOM_PATH = `${SHELL_PATH}?room`
/** The room asked for before the page kept is written anew: many times what that takes. */
const SMALL_ROOM = 300 * 1024
/** For another release beside the one kept, 6 MB: about 4 MB, and the rest for what is typed with no signal. */
const RELEASE_ROOM = 20 * SMALL_ROOM
/** What a browser may write for a moment to take one file away: on a full phone only what gives more back goes (giveBack). */
const DELETE_TAKES = 40 * 1024
/** How often, and how long apart, the page kept is put back where another could not take its place (keepPage). */
const BACK_TRIES = 5
const BACK_AGAIN_MS = 500
/** How long a page's word that nothing waits on this phone to be sent holds; it says so itself as soon as something does. */
const NOTHING_WAITS_MS = 10 * 60 * 1000
/** How long a page opened waits for the network before the page kept is used; none on the EHR's site (see above). */
const NAVIGATION_TIMEOUT_MS = ON_EHR ? null : 4000
/** The same while a new release waits, or could without being noted (newerMayWait): a phone on slow signal only gets it if the network is let answer. */
const NEXT_TIMEOUT_MS = 8000
/** A file kept less than this long before a new app page arrives may still be used by a page just opened: kept. */
const PRUNE_MARGIN_MS = 10 * 60 * 1000
const KEPT_AT = 'x-hid-kept-at'
/** How many bytes a copy has when it is whole. */
const LENGTH = 'x-hid-length'
/** On the page kept: when Outreach was last opened with that release. On the EHR's site it is protected this long after. */
const OPENED_AT = 'x-hid-opened-at'
const OPENED_FOR_MS = 14 * 24 * 60 * 60 * 1000
/** How long after that it is noted again: the page kept isn't written at every opening. */
const OPENED_AGAIN_MS = 24 * 60 * 60 * 1000
/** On the page kept, once Outreach has opened with it: the build files its release uses. */
const FILES = 'x-hid-files'
/** What `whole` answers, where that matters, for a copy that is there but can't be read just now. */
const UNREAD = 'unread'
/** The page Outreach opens with no signal (scripts/check-launch-build.mjs finds it in the build). */
const NO_SIGNAL_PAGE = /^\/assets\/OfflineOutreach\.[A-Za-z0-9_-]{8}\.js$/
/** The same page of the release kept, whichever way its build named files. */
const ITS_NO_SIGNAL_PAGE = /^\/assets\/OfflineOutreach[-.]/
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
  return [...(text || '').matchAll(/\s(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]).filter(path => isHashedAsset(ownUrl(path)))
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
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms) })

/**
 * Whether this worker is still on its way, or another one is: until that is in place, the one before it answers with what is
 * kept, so nothing kept is changed for a page's word. A phone's first worker has none before it.
 */
function onItsWay() {
  const { installing, waiting, active } = self.registration
  return Boolean(active && (installing || waiting))
}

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
  const copy = await cache.match(path).catch(() => undefined)
  if (copy && copy.body) copy.body.cancel().catch(() => undefined) /* not waited for: it may never answer */
  return copy
}

/**
 * The copy kept under `path`, when it is whole; else null. An empty or cut one counts as missing. Of a copy kept before its
 * length was (LENGTH), only an empty one can be told. `unread`: what to answer for one that is there but can't be read just now.
 */
async function whole(cache, path, unread = null) {
  try {
    const copy = await cache.match(path)
    if (!copy) return null
    const body = await copy.arrayBuffer()
    return body.byteLength > 0 && body.byteLength >= timeOf(copy, LENGTH) ? new Response(body, { headers: copy.headers }) : null
  } catch { return unread }
}

/**
 * Keeps `copy` under `path` whole, or fails. Browsers call a full phone by many names, and one may say nothing. What is there
 * after that goes only if it is empty or cut: some browsers leave the copy before it.
 */
async function keepWhole(cache, path, copy) {
  const written = await cache.put(path, copy).then(() => true, () => false)
  const there = await whole(cache, path, UNREAD)
  if (written && there && there !== UNREAD) return
  if (!there) await cache.delete(path).catch(() => undefined)
  throw new Error(`${path} could not be kept`)
}

/** Only what is there: deleting takes room too, for a moment. */
async function clearRoom(cache) {
  if (await noted(cache, ROOM_PATH)) await cache.delete(ROOM_PATH).catch(() => undefined)
}

let swept = false
/** At a worker's first event, whatever the signal: what one before it wrote only to ask for room, and was stopped, goes. */
function sweep(event) {
  if (swept) return
  swept = true
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => inTurn(() => clearRoom(cache))).catch(() => undefined))
}

/** Random bytes, as some browsers keep equal ones in next to nothing. */
function filler(size) {
  const bytes = new Uint8Array(size)
  for (let at = 0; at < size; at += 65536) crypto.getRandomValues(bytes.subarray(at, at + 65536))
  return kept(bytes, 'application/octet-stream')
}

/**
 * Whether the phone has this much room, asked with one real write: no browser says beforehand how much a phone has
 * (navigator.storage.estimate is how much a site may use). One write that is refused takes nothing, on any browser; every one
 * that is accepted, and every one taken away, makes some browsers write more beside it. So it is asked as seldom as can be:
 * once in an opening for a release, and for the files of the page that brought this worker where they are fetched
 * (fillBrowser). Where what was written can't be taken away again, there is none.
 */
async function room(cache, size) {
  const there = await keepWhole(cache, ROOM_PATH, filler(size)).then(() => true, () => false)
  await clearRoom(cache)
  return there && !await noted(cache, ROOM_PATH)
}

/** The app's page the network last gave. */
let given = ''
/** The one of another release that is being kept: it was allowed to be (keepShell), and nothing has failed since. */
let making = ''
/** When a page last said that nothing waits on this phone to be sent; 0 when something does, or none has said. */
let nothingWaitsSince = 0
const nothingWaits = () => Date.now() - nothingWaitsSince < NOTHING_WAITS_MS
/** The build files this worker has handed each page: the browser's own list of what a page loaded may be cut short. */
const handed = new Map()

/** Whether the phone was found too full since Outreach was last opened: it is asked once in an opening. */
let full = false
/** Says so to the pages open here. Nothing is written for it: a full phone has no room for that. */
function tellPages(now) {
  full = now
  return say({ type: 'hid-outreach-full', full })
}

async function say(message) {
  const open = await self.clients.matchAll({ includeUncontrolled: true }).catch(() => [])
  for (const page of open) page.postMessage(message)
}

/**
 * When the first file of the release that waits was kept, beside the one kept (`copy`, whose page is `text`); Infinity when
 * none is known. The worker before this one kept some before it noted that the release came: they are dated by those only its
 * page names, kept since the one kept was last opened.
 */
async function firstOfAnother(cache, copy, text) {
  const its = new Set(namedAssets(text))
  const named = namedAssets(await keptText(cache, NEXT_PATH)).filter(path => !its.has(path))
  const times = await Promise.all(named.map(async path => timeOf(await noted(cache, path))))
  return Math.min(...times.filter(at => at > timeOf(copy)))
}

/**
 * The phone is full: gives back all but the release kept, and keeps no more for now. What a phone types with no signal
 * needs that room more. Until Outreach has opened with the release kept, its files are those kept before another came: before
 * the first known to be that one's, else before the margin in which the worker before this one may have kept some of them.
 * With no other known to have come, all here is the kept one's own. A page kept that can't open goes with the rest, but only
 * when a file of it is really missing: where something can't be read just now, it stays for the next time.
 * Taking a file away needs room itself (DELETE_TAKES): the largest goes first, and only while what has come back pays for the
 * next. What is empty or small stays then: it counts as missing (whole), or goes once another release has its place.
 * Not `short`, only what is known to be another release's goes: what was kept since its first file. Whether anything went.
 */
async function giveBack(cache, short = true) {
  making = ''
  if (short) await tellPages(true)
  const page = await whole(cache, SHELL_PATH, UNREAD)
  if (page === UNREAD) return false
  const text = page ? await page.clone().text() : ''
  const copy = page && await allKept(cache, namedAssets(text), UNREAD) ? page : null
  const listed = filesOf(copy)
  let since = 0
  if (!short) since = await firstOfAnother(cache, copy, copy ? text : '')
  else if (copy && !listed.length) {
    const next = await noted(cache, NEXT_PATH)
    const came = timeOf(next)
    const first = await firstOfAnother(cache, copy, text)
    since = !next ? Infinity : first < came ? first : timeOf(copy) < came - PRUNE_MARGIN_MS ? came - PRUNE_MARGIN_MS : came
  }
  const its = new Set(copy ? [...listed, ...namedAssets(text), SHELL_PATH] : [])
  await clearRoom(cache)
  const others = []
  for (const request of await cache.keys()) {
    const path = pathOf(request) + new URL(request.url).search
    if (its.has(path) || (path !== NEXT_PATH && path !== SHELL_PATH && timeOf(await noted(cache, request)) < since)) continue
    const there = await whole(cache, request)
    others.push({ path, size: there ? (await there.arrayBuffer()).byteLength : 0 })
  }
  let [went, back] = [false, 0]
  // A page goes once what gives most has gone, and before what is small: never left alone without its files.
  const order = ({ path, size }) => (path === NEXT_PATH || path === SHELL_PATH ? DELETE_TAKES : size)
  for (const { path, size } of others.sort((a, b) => order(b) - order(a))) {
    back += size - DELETE_TAKES
    if (back < 0) break
    went = await cache.delete(path).catch(() => false) || went
  }
  return went
}

/**
 * Whether a build file may be kept now. `its`: it is of the release kept, which has the room another gave back. Those of
 * another release only once that one is being kept (keepShell). Which release is open isn't known to a worker the browser has
 * started again since: then only what the page kept is known to use.
 */
async function mayKeep(cache, path, its) {
  if (its) return true
  if (full) return false
  if (given && given === making) return true
  const copy = await whole(cache, SHELL_PATH)
  const text = copy ? await copy.text() : ''
  return given ? given === text : [...filesOf(copy), ...namedAssets(text)].includes(path)
}

/** Keeps a build file the network gave, unless it is not one (an error, a redirect, or a page in its place) or may not be. */
async function keepAsset(cache, path, response, its) {
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) return
  const type = response.headers.get('content-type') || ''
  if (!type || /^text\/html\b/i.test(type)) return
  const body = await response.arrayBuffer()
  if (!body.byteLength) return
  await inTurn(async () => {
    if (!await mayKeep(cache, path, its)) return
    // One that is whole stays; one that can't be read just now is written anew only where there is room for that.
    const there = await whole(cache, path, UNREAD)
    if (there && (there !== UNREAD || !await room(cache, RELEASE_ROOM))) return
    try {
      await keepWhole(cache, path, kept(body, type))
    } catch (caught) {
      await giveBack(cache)
      throw caught
    }
  })
}

/**
 * Keeps `next` as the app's page, or fails with the one before it in its place: there is never none, as which files are kept
 * is judged by it. Nothing is tried where there is no room (SMALL_ROOM); and as some browsers take the one before away first,
 * and give its room back only a little later, it is put back in more than one try.
 */
async function keepPage(cache, next) {
  const before = await whole(cache, SHELL_PATH)
  const body = before ? await before.clone().arrayBuffer() : null
  if (await noted(cache, SHELL_PATH) && !await room(cache, SMALL_ROOM)) throw new Error('No room for another page')
  try {
    await keepWhole(cache, SHELL_PATH, next)
  } catch (caught) {
    for (let tries = 0; before && tries < BACK_TRIES && !await whole(cache, SHELL_PATH, UNREAD); tries += 1) {
      if (tries) await wait(BACK_AGAIN_MS)
      await cache.put(SHELL_PATH, new Response(body.slice(0), { headers: before.headers })).catch(() => undefined)
    }
    throw caught
  }
}

/**
 * Asks for a build file not kept yet, and keeps it: the copy the browser already has will do, as its name never changes
 * content. `its`: of the release kept, whose files are read to their end as they are handed out (answerAsset), so not here.
 * Never throws.
 */
async function keepFromNetwork(cache, path, its) {
  try {
    if (!await mayKeep(cache, path, its) || await (its ? noted : whole)(cache, path)) return
    await keepAsset(cache, path, await fetch(path, { credentials: 'same-origin', cache: 'force-cache' }), its)
  } catch { /* no signal: kept the next time it loads */ }
}

/**
 * The page `text` takes the place of the one kept, and the build files it doesn't use go, unless kept just now (a page just
 * opened may use them) or since it came: the browser's list of what a page loaded may be cut short. `used`: those it is known
 * to use; `opened`: Outreach has opened with it, so its "No signal" page is one of them, or it goes on waiting.
 */
async function takePlace(cache, text, used, opened) {
  if (opened && (onItsWay() || !used.some(path => NO_SIGNAL_PAGE.test(path)))) return
  const there = Boolean(await noted(cache, SHELL_PATH))
  // With none kept yet, all that is here is this one's: its page came late, on weak signal.
  const before = there ? Math.min(Date.now() - PRUNE_MARGIN_MS, timeOf(await noted(cache, NEXT_PATH)) || Infinity) : 0
  const old = []
  const its = new Set(used)
  for (const request of await cache.keys()) {
    const path = pathOf(request)
    if (path === SHELL_PATH || its.has(path)) continue
    if (timeOf(await noted(cache, request)) >= before) its.add(path)
    else old.push(request)
  }
  try {
    await keepPage(cache, page(text, opened ? [...its] : null))
  } catch (caught) {
    // Were the page before it lost after all, its files stay: it comes back at the next opening with signal (keepShell).
    if (!there || await noted(cache, SHELL_PATH)) await giveBack(cache)
    throw caught
  }
  making = ''
  await Promise.all([NEXT_PATH, ...old].map(one => cache.delete(one)))
}

async function keptText(cache, where) {
  const copy = await whole(cache, where)
  return copy ? copy.text() : null
}

/** Whether every one of these files is kept whole. `unread` (UNREAD): one that can't be read just now counts too. */
async function allKept(cache, paths, unread) {
  return (await Promise.all([...paths].map(async path => Boolean(await whole(cache, path, unread))))).every(Boolean)
}

/** Whether the page kept (`copy`) is replaced only by a release that has opened as far as Outreach here. */
function protectedPage(copy) {
  return Boolean(copy) && (!ON_EHR || Math.abs(Date.now() - timeOf(copy, OPENED_AT)) < OPENED_FOR_MS)
}

/**
 * Keeps the app's page the network gave (`text`). With none kept yet, or none to protect, it is kept once every file it names
 * is; another release than the one kept waits beside it (openedShell).
 *
 * Another release is about 4 MB, and it never takes the room of what waits here to be sent: it is kept only where a page has
 * said that nothing does, and where one write shows that there is room for it (room), asked once in an opening. Where the one
 * kept can't open, as Outreach must open with no signal, it is also kept while something waits: when Outreach is open and
 * sending nothing (`quiet`), and only if there is room.
 * Where all its files are here and only its page was lost, that is put back at once.
 * `fetchFiles`: the page didn't get it, so its files are asked for here.
 */
async function keepShell(text, fetchFiles, quiet) {
  given = text
  const cache = await caches.open(SHELL_CACHE)
  const files = namedAssets(text)
  let [guarded, there] = [false, null]
  const more = await inTurn(async () => {
    const answer = await whole(cache, SHELL_PATH, UNREAD)
    // One that can't be read just now is still the one kept: another waits beside it.
    const old = answer === UNREAD ? await noted(cache, SHELL_PATH) : answer
    there = old && old === answer ? await old.clone().text() : null
    if (there === text) {
      making = ''
      if (await noted(cache, NEXT_PATH)) await cache.delete(NEXT_PATH)
      return false
    }
    // Outreach opens with no signal only with the page it has for that, too.
    const copy = old && await allKept(cache, [...namedAssets(there), ...filesOf(old).filter(path => ITS_NO_SIGNAL_PAGE.test(path))], UNREAD) ? old : null
    guarded = protectedPage(copy)
    // Nothing here yet at all, and no worker before this one: a first visit. Any other phone may hold what waits.
    const first = !self.registration.active && (await cache.keys()).length === 0
    const here = !old && !first && await allKept(cache, files)
    if (!first && !here && !nothingWaits() && !(old && !protectedPage(old)) && (copy || !quiet)) return false
    // Said again: it may have been said before the page was there to hear it.
    if (full) { await tellPages(true); return false }
    // The time it first came stays with it: what was kept since is its own (takePlace).
    const next = await keptText(cache, NEXT_PATH)
    const waits = next === text && timeOf(await noted(cache, NEXT_PATH)) >= timeOf(copy)
    if (next && !waits) await giveBack(cache, false)
    if (copy ? !waits || making !== text : !first && !here && !nothingWaits()) {
      if (!await room(cache, RELEASE_ROOM)) { await giveBack(cache); return false }
      await tellPages(false)
    }
    if (copy && !waits) await keepWhole(cache, NEXT_PATH, page(text)).catch(async caught => { await giveBack(cache); throw caught })
    making = text
    return true
  })
  if (there === text && fetchFiles) await Promise.all(files.map(path => keepFromNetwork(cache, path, true)))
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
    const listed = filesOf(copy)
    // Kept by the worker before this one: what waits has the room, and the EHR's site alone goes by when it was opened.
    if (!listed.length && !ON_EHR && !nothingWaits()) return true
    const files = new Set([...listed, ...namedAssets(text), ...paths])
    if (listed.length === 0) {
      // The first time: any kept before another release came is its own too.
      const next = Math.min(timeOf(await noted(cache, NEXT_PATH)) || Infinity, await firstOfAnother(cache, copy, text))
      for (const request of await cache.keys()) {
        if (pathOf(request) !== SHELL_PATH && timeOf(await noted(cache, request)) < next) files.add(pathOf(request))
      }
    } else if (files.size === listed.length && (!ON_EHR || Math.abs(Date.now() - timeOf(copy, OPENED_AT)) < OPENED_AGAIN_MS)) return true
    // Without room for that, it stays as it is.
    await keepPage(cache, page(text, [...files], String(timeOf(copy)))).catch(() => undefined)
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
    // Nothing more to do, unless another release came late.
    if (its && ['', await keptText(cache, SHELL_PATH)].includes(given)) return
    if (!quiet && !nothingWaits()) return
    // What the network gave as this page was opened will do: it may not answer again.
    await (given ? keepShell(given, true, quiet) : keepShellNow(quiet))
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
    const text = await shellText(await fetch(SHELL_PATH, { credentials: 'same-origin', cache: 'no-store' }))
    if (text) await keepShell(text, true, quiet)
  } catch { /* no signal: kept on the next page opened with signal */ }
}

async function keptShell() {
  return whole(await caches.open(SHELL_CACHE), SHELL_PATH)
}

/**
 * Whether a release waits beside the one kept; or the one kept is from before 29 December 2026: its page never says that
 * nothing waits to be sent, so a newer one that came too late for this opening couldn't be kept.
 */
async function newerMayWait(cache) {
  return await noted(cache, NEXT_PATH) || /<div id="root"><\/div>/.test(await keptText(cache, SHELL_PATH))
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
  const waiting = await caches.open(SHELL_CACHE).then(newerMayWait).catch(() => null)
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
  full = false
  const front = FRONT_PAGES.includes(new URL(event.request.url).pathname)
  const network = fetch(event.request)
  network.catch(() => undefined)
  // Copied as it comes, before the page is handed it: once it has been, it can't be read again, and nothing was kept.
  const copied = front ? null : network.then(response => response.clone())
  const answer = answerNavigation(network)
  event.respondWith(answer.then(chosen => chosen.response))
  event.waitUntil(Promise.all([copied, answer])
    .then(async ([response, chosen]) => {
      const text = front ? null : await shellText(response)
      if (text) await keepShell(text, !chosen.served)
    })
    .catch(() => undefined))
}

/** Whether a build file's answer is the file: not an error, nor the page the site gives in place of a file it hasn't got. */
const isFile = response => response.ok && !/^text\/html\b/i.test(response.headers.get('content-type') || '')

/**
 * A build file not kept here: the copy the browser has will do, as its name never changes content. Without it each opening
 * asks the site about every file again, and one that doesn't answer leaves the page blank, for as long as nothing of that
 * page's release is kept (something waits to be sent, or the phone is full).
 */
async function fileFromNetwork(request, more) {
  const response = await fetch(request, { ...more, cache: 'force-cache' })
  return isFile(response) ? response : fetch(request, more)
}

/** How many files are fetched for the browser at once. */
const AT_ONCE = 4
/**
 * What pages loaded before this worker took over (`took`: it did, since the browser started it): the files fetched for the
 * browser since then, whether there was room for them, and what stops it while it runs (fillBrowser).
 */
const earlier = { took: false, files: new Set(), room: false, stop: null }

/** Whether a browser that is told to answer without the network has an answer. Some ask the network all the same. */
function answersAlone(path, signal, method) {
  return fetch(path, { method, signal, mode: 'same-origin', cache: 'only-if-cached' })
    .then(async response => { await response.arrayBuffer(); return true }).catch(() => false)
}

/** Whether a page open here is sending something: it holds a lock then (offlineQueue.ts claimSend). */
async function sendsNow() {
  try { return (await self.navigator.locks.query()).held.some(({ name }) => name.startsWith('hid-outreach-send:')) } catch { return false }
}

/**
 * While something waits, or where there is no room for a release beside the one kept, nothing of the one just opened is kept
 * here: on weak signal it opens with the browser's own copies (fileFromNetwork). Some browsers keep none of what a page loads past a worker that leaves it to them, as the one
 * before this does with a build it doesn't know. So the files a page loaded before this worker took over (`files`: each
 * one's path and size) are fetched here, and read to their end: then the browser has them. Nothing is kept here for it.
 *
 * The page asks for it, and asks again each time it is sending nothing until `tell` has said that it is done: all is there, or
 * there is no room. A copy that is there costs no network. It isn't done at all where the browser says that it has every one;
 * the last is asked for first, as it is fetched after all others (src/outreachShell.ts askToFill). That a browser asks the
 * network whatever it is told shows with /sw.js, which none has (asked each time, and at the end, as signal may have come back
 * in between). Else only where there is room for them: where there isn't, `tell` says so and the page doesn't ask again. Where
 * a release was being kept and that broke off, what is still missing is fetched too, once that is over (`hearing`). What
 * waits here goes first: nothing is fetched while a page is sending what is kept here, and anything a page sends, or reads to
 * send it, stops it (`stop`), as does a page opened, which asks for the same files. What starts the app comes after the others:
 * until all is there, that release opens as it would have without this.
 */
async function fillBrowser(files, { signal }, foundRoom, tell) {
  const cache = await caches.open(SHELL_CACHE)
  const there = await Promise.all([...files.keys()].map(async path => earlier.files.has(path) || await noted(cache, path)))
  const paths = [...files.keys()].filter((_, at) => !there[at])
  if (!paths.length) return tell({ done: true })
  if (await sendsNow()) return undefined
  const honest = async () => !await answersAlone('/sw.js', signal, 'HEAD')
  let has = true
  for (const path of [...paths].reverse()) has = has && await honest() && await answersAlone(path, signal)
  if (has && await honest() && !signal.aborted) return tell({ done: true })
  if (signal.aborted) return undefined
  if (!foundRoom && !earlier.room) {
    // As much as they are unpacked: they take less, and what is left is enough to send what waits and save another registration.
    // Where the browser doesn't say how large each is, as much as for a release.
    const sizes = paths.map(path => files.get(path))
    const known = sizes.every(size => Number.isInteger(size) && size > 0) && sizes.reduce((sum, size) => sum + size, 0)
    if (!await inTurn(() => room(cache, known && known < 4 * RELEASE_ROOM ? known : RELEASE_ROOM))) {
      // Only said: once nothing waits, room for a release is still asked for, and some may have been made by then.
      await say({ type: 'hid-outreach-full', full: true })
      return tell({ done: true })
    }
    earlier.room = true
  }
  tell({ room: true })
  const fetchWhole = async path => {
    try {
      const response = await fileFromNetwork(path, { priority: 'low', signal })
      await response.arrayBuffer()
      if (!isFile(response)) return false
    } catch { return false }
    earlier.files.add(path)
    return true
  }
  const [others, last] = [paths.slice(0, -2), paths.slice(-2)]
  let all = true
  const some = async () => { while (others.length) all = await fetchWhole(others.shift()) && all }
  await Promise.all(Array.from({ length: AT_ONCE }, some))
  for (const path of last) all = all && await fetchWhole(path)
  return all ? tell({ done: true }) : undefined
}

async function answerAsset(event) {
  const path = pathOf(event.request)
  // Where what is kept can't be opened just now, the network's will do.
  const cache = await caches.open(SHELL_CACHE).catch(() => null)
  const copy = cache && await whole(cache, path)
  const response = copy || await fileFromNetwork(event.request)
  if (event.clientId && response.ok) handed.set(event.clientId, (handed.get(event.clientId) || new Set()).add(path))
  if (cache && !copy) event.waitUntil(keepAsset(cache, path, response.clone()).catch(() => undefined))
  return response
}

self.addEventListener('install', event => {
  self.skipWaiting()
  sweep(event)
  earlier.took = Boolean(self.registration.active)
  // With another worker in place, the app is kept anew only once this one is (onItsWay), and nothing is written here: bringing
  // a worker takes room itself.
  if (!self.registration.active) event.waitUntil(keepShellNow())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith(SHELL_CACHE_PREFIX) && name !== SHELL_CACHE).map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

/** What stops what is fetched for the browser: a save, a read just before one (offlineQueue.ts), and a page opened. */
const goesFirst = request => request.method !== 'GET' || request.mode === 'navigate' || /\/(screening|sensitive-tests)$/.test(new URL(request.url).pathname)

self.addEventListener('fetch', event => {
  if (earlier.stop && goesFirst(event.request)) earlier.stop.abort()
  const route = shellRoute(event.request)
  if (route !== 'network') sweep(event)
  if (route === 'navigate') onNavigate(event)
  else if (route === 'asset') event.respondWith(answerAsset(event))
})

/** What the pages said last of what they loaded, while it is worked on: what one asks for next comes after it. */
let hearing = Promise.resolve()

/*
 * The page, once it is open, names the build files it has loaded (src/outreachShell.ts): those it loaded before this
 * worker took over are kept too. `opened`: it has opened as far as Outreach, so its release can be the one kept
 * (openedShell). `clear`, said once it is sending nothing: whether nothing at all waits on this phone to be sent.
 * With 'hid-outreach-fill' it asks for those files to be fetched for the browser to have (fillBrowser), and `sizes` says how
 * large each is, `room` that there was room for them. Only from a page of this site, and only build files: anything else
 * named is ignored.
 */
self.addEventListener('message', event => {
  const source = event.source
  const from = source && typeof source.url === 'string' ? ownUrl(source.url) : null
  const message = event.data
  if (!from || !message || !['hid-outreach-keep', 'hid-outreach-fill'].includes(message.type) || !Array.isArray(message.assets)) return
  const paths = message.assets.slice(0, MESSAGE_LIMIT).filter(value => typeof value === 'string')
    .map(ownUrl).filter(isHashedAsset).map(url => url.pathname)
  const got = handed.get(source.id) || new Set()
  const missing = paths.filter(path => !got.has(path))
  const tell = answer => source.postMessage({ type: 'hid-outreach-fill', ...answer })
  if (message.type === 'hid-outreach-fill') {
    // One page at a time: another says it again.
    if (onItsWay() || earlier.stop) return
    sweep(event)
    const sizes = Array.isArray(message.sizes) ? message.sizes : []
    const stop = earlier.stop = new AbortController()
    event.waitUntil(hearing.then(() => fillBrowser(new Map(missing.map(path => [path, sizes[message.assets.indexOf(path)]])), stop, message.room === true, tell))
      .catch(() => undefined).then(() => { earlier.stop = null }))
    return
  }
  if (typeof message.clear === 'boolean') nothingWaitsSince = message.clear ? Date.now() : 0
  if (onItsWay()) return
  sweep(event)
  if (earlier.took && missing.length) tell({ loadedBefore: true })
  const loaded = [...new Set([...paths, ...got])]
  const heard = (async () => {
    const there = await keptShell().catch(() => null)
    // Asked again: a browser may say so only a little after its first message.
    if (onItsWay()) return
    if (!there) await keepShellNow()
    const cache = await caches.open(SHELL_CACHE)
    if (message.clear === false) await inTurn(async () => { if (await noted(cache, NEXT_PATH)) await giveBack(cache, false) })
    const its = loaded.includes(entryOf(await keptText(cache, SHELL_PATH)))
    await Promise.all(loaded.map(path => keepFromNetwork(cache, path, its)))
    if (message.opened === true) await openedShell(cache, loaded, typeof message.clear === 'boolean')
  })().catch(() => undefined)
  hearing = Promise.all([hearing, heard])
  event.waitUntil(heard)
})
