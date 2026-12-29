/** Who holds the browser's Back just now (ehr-blue/departments/parts/askBeforeLeaving.ts). */
let held: ((event: PopStateEvent) => void) | null = null

/**
 * Hears the browser's Back and Forward before the router does. Called before the router starts (main.tsx): browsers tell a page's
 * listeners in the order they were added, also those added for the capture phase.
 */
export function listenForBack(target: Window): void {
  target.addEventListener('popstate', event => held?.(event))
}

/** Who is asked first before the page is left just now, by a button that opens another one (askBeforeLeaving.ts). */
let asked: ((go: () => void) => void) | null = null

/** For a button or a key that opens another page (Help, All guides, Search, a notification): `go` opens it, at once or after the page's own question. */
export function leaveFor(go: () => void): void {
  if (asked) asked(go)
  else go()
}

/** `ask` is asked before each such leave until the returned function is called. */
export function holdPage(ask: (go: () => void) => void): () => void {
  asked = ask
  return () => { if (asked === ask) asked = null }
}

/** `heard` is told of each Back and Forward until the returned function is called. It can keep it from the router (stopImmediatePropagation). */
export function holdBack(heard: (event: PopStateEvent) => void): () => void {
  held = heard
  return () => { if (held === heard) held = null }
}
