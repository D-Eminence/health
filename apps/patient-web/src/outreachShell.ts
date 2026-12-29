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
 * pushDevice.ts it is allowed the worker API (eslint.config.js). It sends the worker nothing but the names of the
 * build's own files this page has loaded, so they are kept too, and whether anything waits here to be sent; nothing about
 * a person, a session or a Health ID answer.
 */

/** The worker's cache (public/sw-outreach.js). This page keeps nothing in it. */
const SHELL_CACHE = 'hid-outreach-shell-v1'

/** The build files (/assets/...) this page has loaded so far, by path. */
export function loadedAssets(): string[] {
  const entries = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
    ? performance.getEntriesByType('resource') : []
  const paths = new Set<string>()
  for (const entry of entries) {
    try {
      const url = new URL(entry.name)
      if (url.origin === window.location.origin && url.pathname.startsWith('/assets/') && !url.search) paths.add(url.pathname)
    } catch { /* not an address */ }
  }
  return [...paths]
}

// This page has opened as far as Outreach, its "No signal" page loaded too: its release can be the one opened with no signal.
let opened: true | undefined
// Whether nothing at all waits on this phone to be sent, once this page has looked and is sending nothing: only then may
// another release be kept.
let clear: boolean | undefined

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
 * The same, once the Outreach page and its "No signal" page have loaded: only then may this release take the place of the one
 * kept. `nothingWaits`: said once this page is sending nothing (useWhatWaitsTold).
 */
export function keepOpenedApp(nothingWaits?: boolean): Promise<void> {
  opened = true
  // That something waits is said once: a worker that finds this phone unable to open with no signal asks for room then, only once.
  const said = nothingWaits === false && clear !== undefined
  clear = nothingWaits ?? clear
  return said ? Promise.resolve() : keepLoadedAssets()
}

/** Something waits on this phone to be sent. */
export function somethingWaits(): Promise<void> {
  if (clear) clear = false
  return tell({ clear: false })
}

// What the worker last said to this page of that, if it has.
let full: boolean | undefined

/**
 * Whether the worker found this device too full to keep a new release, or any, for opening with no signal: it says so to
 * the pages open, and leaves a note in its cache, where there is room for one, until there is room
 * (public/sw-outreach.js FULL_PATH). Never throws.
 */
export async function phoneFull(): Promise<boolean> {
  if (full !== undefined) return full
  try {
    const cache = await caches.open(SHELL_CACHE)
    return (await cache.keys()).some(request => new URL(request.url).search === '?full')
  } catch { return false }
}

/**
 * Registers /sw.js at scope '/' (as pushDevice.ts does) and, once it is active, names the files this page loaded before
 * it took over. Whether the worker is active (the EHR's Outreach page says it opens with no signal only then). Never
 * throws: without a worker the app works online only, as before.
 */
export async function startOutreachShell(): Promise<boolean> {
  try {
    if (!window.isSecureContext || !('serviceWorker' in navigator)) return false
    // A worker that takes this page over (a new one, or the first) hears of all it has loaded by then, and what waits: on
    // its way it changed nothing.
    navigator.serviceWorker.addEventListener('controllerchange', () => { void keepLoadedAssets() })
    navigator.serviceWorker.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      const said = data as { type?: unknown; full?: unknown } | null
      if (said?.type === 'hid-outreach-full' && typeof said.full === 'boolean') full = said.full
    })
    // The worker's path is written here, and in pushDevice.ts, only: the launch build check sees what each chunk registers.
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    registration.addEventListener('updatefound', () => { void keepLoadedAssets() })
    await navigator.serviceWorker.ready
    await keepLoadedAssets()
    return true
  } catch { return false /* no worker: online only, as before */ }
}
