'use client'

import { useEffect } from 'react'

/**
 * As the next facility panel slides up over the one held at the top, the covered one settles back:
 * a little smaller and dimmer, by how far it is covered. Wide screens only; nothing with reduced motion.
 * Reads positions on scroll and writes only transform and filter.
 */
export function StackSettle({ selector }: { selector: string }) {
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 1024px)')
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let raf = 0
    const paint = () => {
      raf = 0
      const screens = Array.from(document.querySelectorAll<HTMLElement>(selector))
      screens.forEach((screen, index) => {
        const panel = screen.firstElementChild as HTMLElement | null
        if (!panel) return
        const next = screens[index + 1]
        if (!next || !wide.matches || reduced.matches) { panel.style.transform = ''; panel.style.filter = ''; return }
        const here = screen.getBoundingClientRect()
        const covered = Math.min(1, Math.max(0, 1 - (next.getBoundingClientRect().top - here.top) / here.height))
        panel.style.transform = covered > 0 ? `scale(${(1 - covered * 0.07).toFixed(4)})` : ''
        panel.style.filter = covered > 0 ? `brightness(${(1 - covered * 0.18).toFixed(3)})` : ''
      })
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(paint) }
    schedule()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    return () => { window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); if (raf) cancelAnimationFrame(raf) }
  }, [selector])
  return null
}
