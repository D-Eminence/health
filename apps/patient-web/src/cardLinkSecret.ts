/**
 * The secret of a link in one of the card emails (BACKEND-NEEDS.md §2): /card#<the card's> or /card/stop#<the stop's>. It
 * stands after #, which a browser never sends to a server, and it is taken out of the address bar before the router, or
 * anything else on the page, can read it: so it is in no entry of this tab's history, no Referer and no report. It is held
 * here, in this page's memory alone, never in the browser's storage and never passed to another tab, and the page sends it
 * only in the body of a POST (cardReceiverApi.ts).
 */
let held: string | null = null

/** Whether an address is one of the two pages whose link carries a secret. */
export const isCardLinkPath = (pathname: string) => /^\/card(?:\/stop)?\/?$/i.test(pathname)

/** Takes the secret out of the address bar, if it holds one now: at the start (main.tsx), and when a link is followed again in the same tab. */
export function takeCardLinkSecret(): void {
  const { hash, pathname, search } = window.location
  if (!hash) return
  if (hash.length > 1) held = hash.slice(1)
  window.history.replaceState(window.history.state, '', pathname + search)
}

/** The secret taken, or null: none came with the address, or the page is done with it. */
export const cardLinkSecret = (): string | null => held

/** Nothing on the page needs it any more: its code was right, or its link opens nothing. */
export function forgetCardLinkSecret(): void { held = null }
