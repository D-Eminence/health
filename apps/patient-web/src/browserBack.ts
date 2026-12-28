/** Who holds the browser's Back just now (ehr-blue/departments/parts/askBeforeLeaving.ts). */
let held: ((event: PopStateEvent) => void) | null = null

/**
 * Hears the browser's Back and Forward before the router does. Called before the router starts (main.tsx): browsers tell a page's
 * listeners in the order they were added, also those added for the capture phase.
 */
export function listenForBack(target: Window): void {
  target.addEventListener('popstate', event => held?.(event))
}

/** `heard` is told of each Back and Forward until the returned function is called. It can keep it from the router (stopImmediatePropagation). */
export function holdBack(heard: (event: PopStateEvent) => void): () => void {
  held = heard
  return () => { if (held === heard) held = null }
}
