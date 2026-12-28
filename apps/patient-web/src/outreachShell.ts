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
 * (assets/outreachShell-<hash>.js) that scripts/check-launch-build.mjs finds by name, and no other site loads it. Like
 * pushDevice.ts it is allowed the worker API (eslint.config.js). It sends the worker nothing but the names of the
 * build's own files this page has loaded, so they are kept too; nothing about a person, a session or a Health ID answer.
 */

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
let opened = false

/** Tells the worker which build files this page has loaded, so a reload with no signal finds them. Never throws. */
export async function keepLoadedAssets(): Promise<void> {
  try {
    if (!('serviceWorker' in navigator)) return
    const registration = await navigator.serviceWorker.getRegistration('/')
    registration?.active?.postMessage({ type: 'hid-outreach-keep', assets: loadedAssets(), ...(opened ? { opened } : {}) })
  } catch { /* the app still works online */ }
}

/** The same, once the Outreach page and its "No signal" page have loaded: only then may this release take the place of the one kept. */
export function keepOpenedApp(): Promise<void> {
  opened = true
  return keepLoadedAssets()
}

/**
 * Registers /sw.js at scope '/' (as pushDevice.ts does) and, once it is active, names the files this page loaded before
 * it took over. Whether the worker is active (the EHR's Outreach page says it opens with no signal only then). Never
 * throws: without a worker the app works online only, as before.
 */
export async function startOutreachShell(): Promise<boolean> {
  try {
    if (!window.isSecureContext || !('serviceWorker' in navigator)) return false
    // A worker that takes this page over (a new one, or the first) hears of all it has loaded by then.
    navigator.serviceWorker.addEventListener('controllerchange', () => { void keepLoadedAssets() }, { once: true })
    // The worker's path is written here, and in pushDevice.ts, only: the launch build check sees what each chunk registers.
    await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    await navigator.serviceWorker.ready
    await keepLoadedAssets()
    return true
  } catch { return false /* no worker: online only, as before */ }
}
