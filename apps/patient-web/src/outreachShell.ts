/**
 * Outreach with no signal (owner, 13 November 2026): on Health ID Outreach's own sites, the page registers the portal's
 * worker, /sw.js, as it starts (offlineShellAtStart), with the same scope and settings as "Notifications on this device"
 * (pushDevice.ts), so push works there exactly as before. On the hospital EHR's sites (owner, 14 December 2026) the
 * Outreach page registers it, once it has kept the offline facts for a hospital outreach team member (Outreach.tsx).
 * Nobody else's visit registers it, but once registered it stays in that browser profile for everyone who uses it
 * afterwards (nothing unregisters it: it is the push worker's registration too), keeping only the build files. On
 * those sites the worker adds the offline app shell
 * (public/sw-outreach.js): a reload, or opening Outreach, with no signal still gets the app.
 *
 * main.tsx and Outreach.tsx load this with import('./outreachShell'), so it is a chunk of its own
 * (assets/outreachShell.<hash>.js) that scripts/check-launch-build.mjs finds by name, and no other site loads it. Like
 * pushDevice.ts it is allowed the worker API (eslint.config.js). It sends the worker nothing but the names and
 * sizes of the build's own files this page has loaded, so they are kept too, and whether anything waits here to be sent;
 * nothing about a person, a session or a Health ID answer.
 */

/** The build files (/assets/...) this page has loaded so far: each one's path, and its size as the browser gives it (0 where it doesn't). */
function loadedSizes(): Map<string, number> {
  const entries = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
    ? performance.getEntriesByType('resource') : []
  const sizes = new Map<string, number>()
  for (const entry of entries) {
    try {
      const url = new URL(entry.name)
      if (url.origin === window.location.origin && url.pathname.startsWith('/assets/') && !url.search) {
        sizes.set(url.pathname, Math.max(sizes.get(url.pathname) ?? 0, (entry as PerformanceResourceTiming).decodedBodySize || 0))
      }
    } catch { /* not an address */ }
  }
  return sizes
}

/** Those files, by path. */
export function loadedAssets(): string[] {
  return [...loadedSizes().keys()]
}

// This page has opened as far as Outreach, its "No signal" page loaded too: its release can be the one opened with no signal.
let opened: true | undefined
// Whether nothing at all waits on this phone to be sent, once this page has looked and is sending nothing: only then may
// another release be kept.
let clear: boolean | undefined

/** How often a page asks for its files to be fetched once more: at every quiet moment, half a minute apart, so for about five minutes with a connection. */
const ASKS = 10
// How often this page may still ask for that (askToFill); not set: it needn't. What it loaded before the worker in place took it
// over, that worker didn't hand it, and some browsers then have no copy of it. It is remembered here, as the browser stops
// the worker and starts it again when it likes; so is that there was room, which is asked for once.
let asks: number | undefined
let room: true | undefined
let mayAsk: () => void = () => undefined
/** Settled once it may ask: a new worker can take the page over long after it has said what waits. */
const itMay = new Promise<void>(settle => { mayAsk = () => { asks ??= ASKS; settle() } })

async function tell(more: { readonly opened?: true; readonly clear?: boolean }): Promise<void> {
  try {
    if (!('serviceWorker' in navigator)) return
    const registration = await navigator.serviceWorker.getRegistration('/')
    // A new worker on its way hears it, not the one before it: that one may be of another release. It acts on it only once it
    // is in place, and is told again then (startOutreachShell).
    const worker = registration?.installing ?? registration?.waiting ?? registration?.active
    worker?.postMessage({ type: 'hid-outreach-keep', assets: loadedAssets(), ...more })
  } catch { /* the app still works online */ }
}

/** Tells the worker which build files this page has loaded, so a reload with no signal finds them. Never throws. */
export function keepLoadedAssets(): Promise<void> {
  return tell({ ...(opened ? { opened } : {}), ...(clear === undefined ? {} : { clear }) })
}

/**
 * Asks the worker in place to fetch the files this page loaded, for the browser to have (public/sw-outreach.js fillBrowser):
 * the one that starts the app next to last, and the small one that is this file last of all, as that is the first it looks for.
 * Whether to ask again: until the worker has answered that it is done, or enough times. Where this page needn't ask, that is
 * known only once it must.
 */
async function askToFill(): Promise<boolean> {
  if (asks === undefined) return itMay.then(() => true)
  if (!asks) return false
  const registration = await navigator.serviceWorker.getRegistration('/').catch(() => undefined)
  if (!registration?.active) return false
  // Another one is on its way: that one is asked, once it is in place.
  if (registration.installing || registration.waiting) return true
  const starts = document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]')?.getAttribute('src')
  const place = (path: string) => (path.startsWith('/assets/outreachShell.') ? 2 : path === starts ? 1 : 0)
  const files = [...loadedSizes()].sort(([a], [b]) => place(a) - place(b))
  // With no connection nothing comes, and it costs none: that isn't counted.
  if (navigator.onLine !== false) asks -= 1
  registration.active.postMessage({ type: 'hid-outreach-fill', assets: files.map(([path]) => path), sizes: files.map(([, size]) => size), ...(room ? { room } : {}) })
  return asks > 0
}

/**
 * The same, once the Outreach page and its "No signal" page have loaded: only then may this release take the place of the one
 * kept. `nothingWaits`: said once this page is sending nothing (useWhatWaitsTold), and again half a minute later when it
 * answers so (askToFill): also where nothing does, as a phone with no room for a release may have it for these files. `again`:
 * said by that alone, with nothing sent since.
 */
export async function keepOpenedApp(nothingWaits?: boolean, again = false): Promise<boolean> {
  opened = true
  // That something waits is said once, until nothing does: a worker that finds this phone unable to open with no signal asks
  // for room then, only once. Said again by itself, that nothing does isn't either: the release may still be on its way, and
  // one that the browser has started again since would ask for room anew.
  const said = nothingWaits === clear && (again || nothingWaits === false)
  clear = nothingWaits ?? clear
  if (!said) await keepLoadedAssets()
  return nothingWaits !== undefined && askToFill()
}

/** Something waits on this phone to be sent. */
export function somethingWaits(): Promise<void> {
  if (clear) clear = false
  return tell({ clear: false })
}

// What the worker last said to this page of that.
let full = false

/**
 * Whether the worker found this device too full, since this page was opened, to keep a new release, or any, for opening with
 * no signal. It says so to the pages open (public/sw-outreach.js tellPages); nothing is written on the device for it.
 */
export function phoneFull(): Promise<boolean> {
  return Promise.resolve(full)
}

/**
 * Registers /sw.js at scope '/' (as pushDevice.ts does) and, once it is active, names the files this page loaded before
 * it took over. Whether the worker is active (the EHR's Outreach page says it opens with no signal only then). Never throws:
 * without a worker the app works online only, as before.
 *
 * `late`: on the hospital EHR's site this starts only as Outreach is opened, perhaps long after the page was. A worker may
 * have taken the page over before anything here could hear it, and one the browser has started again since knows nothing of
 * it. So there each page that opens Outreach asks for its files (askToFill), at the same quiet moments, until it is told
 * that it is done: what is kept, the worker handed it, or the browser has, isn't downloaded again.
 */
export async function startOutreachShell(late = false): Promise<boolean> {
  try {
    if (!window.isSecureContext || !('serviceWorker' in navigator)) return false
    // A worker that takes this page over (a new one, or the first) hears of all it has loaded by then, and what waits: on
    // its way it changed nothing.
    navigator.serviceWorker.addEventListener('controllerchange', () => { mayAsk(); void keepLoadedAssets() })
    if (late) mayAsk()
    navigator.serviceWorker.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      const said = data as { type?: unknown; full?: unknown; loadedBefore?: unknown; room?: unknown; done?: unknown } | null
      if (said?.type === 'hid-outreach-full' && typeof said.full === 'boolean') full = said.full
      if (said?.type !== 'hid-outreach-fill') return
      // It took this page over before this file had come: only it knows.
      if (said.loadedBefore) mayAsk()
      if (said.room) room = true
      if (said.done) asks = 0
    })
    // The worker's path is written here, and in pushDevice.ts, only: the launch build check sees what each chunk registers.
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    registration.addEventListener('updatefound', () => { void keepLoadedAssets() })
    await navigator.serviceWorker.ready
    await keepLoadedAssets()
    return true
  } catch { return false /* no worker: online only, as before */ }
}
