import { useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { holdBack, holdPage } from '../../../browserBack'
import type { LeaveGuard } from '../outreach/outreachHistory'

/** The router's own count of the page's entries in the browser's history, on each entry it made. */
function entryNumber(): number | null {
  const count = (window.history.state as { idx?: unknown } | null)?.idx
  return typeof count === 'number' ? count : null
}

/**
 * Holds the ways to another page while `held`: a press on a link (the side menu, a page's own back arrow), a phone's Menu, which
 * takes the page's place (kasuwa/AppShell.tsx), a button of the top bar that opens a page (`leaveFor`), and the browser's Back. `guard` is asked each time, as in Outreach (LeaveGuard):
 * it goes on now, after a question, or never. A link opened in another tab is let be, and so is Back while it only closes a
 * drawer over the page. Back has moved already when it is heard: the page is put back before the router hears of it, so nothing
 * on it is lost.
 */
export function useAskBeforeLeaving(held: boolean, guard: LeaveGuard) {
  const navigate = useNavigate()
  const { pathname, search, key } = useLocation()
  const asks = useRef(guard)
  /** Told to go: the next press or Back is that one. */
  const going = useRef(false)
  /** Putting the page back after a Back: the router isn't told of that either. */
  const puttingBack = useRef(false)
  useLayoutEffect(() => { asks.current = guard })
  // Before the screen shows what is left, as what is asked there: a press finds it.
  useLayoutEffect(() => {
    if (!held) return undefined
    // A Back that was let go while nothing held the page any more wasn't heard here: what is typed since is asked about anew.
    going.current = false
    const samePage = (at: { readonly pathname: string; readonly search: string; readonly hash: string }) => at.pathname === pathname && at.search === search && at.hash !== '#menu'
    const entry = entryNumber()
    const onClick = (event: MouseEvent) => {
      if (going.current || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const pressed = event.target instanceof Element ? event.target.closest<HTMLAnchorElement | HTMLButtonElement>('a[href], button[data-hid-menu-button]') : null
      if (!pressed) return
      const link = pressed instanceof HTMLAnchorElement ? pressed : null
      if (link && ((link.target && link.target !== '_self') || link.hasAttribute('download') || !/^https?:$/.test(link.protocol))) return
      const here = link?.origin === window.location.origin
      if (link && here && samePage(link)) return
      event.preventDefault(); event.stopPropagation()
      asks.current(() => {
        // What was pressed, with all it does; or the link's address, where it has gone from the page meanwhile.
        going.current = true
        if (pressed.isConnected) pressed.click()
        else if (link && here) navigate(`${link.pathname}${link.search}${link.hash}`)
        else if (link) window.location.assign(link.href)
        going.current = false
      })
    }
    const onBack = (event: PopStateEvent) => {
      const now = entryNumber()
      if (going.current) { going.current = false; return }
      if (puttingBack.current && now === entry) { puttingBack.current = false; event.stopImmediatePropagation(); return }
      if (entry === null || now === null || now === entry || samePage(window.location)) return
      event.stopImmediatePropagation()
      puttingBack.current = true
      window.history.go(entry - now)
      asks.current(() => { going.current = true; window.history.go(now - entry) })
    }
    document.addEventListener('click', onClick, true)
    const letGo = [holdBack(onBack), holdPage(go => asks.current(go))]
    return () => { document.removeEventListener('click', onClick, true); for (const stop of letGo) stop() }
  }, [held, pathname, search, key, navigate])
}
