'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * On phones the facility panels sit side by side and swipe, one at a time with the next
 * one peeking, instead of four full screens of scrolling. Dots show where you are and jump
 * to a panel. From 1024px the rail is a plain column and the dots are hidden.
 */
export function UseRail({ labels, children }: { labels: readonly string[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [active, setActive] = useState(0)

  useEffect(() => {
    const rail = ref.current
    if (!rail) return
    const update = () => {
      const panels = Array.from(rail.children) as HTMLElement[]
      const middle = rail.scrollLeft + rail.clientWidth / 2
      const distance = (panel: HTMLElement) => Math.abs(panel.offsetLeft + panel.offsetWidth / 2 - middle)
      let best = 0
      let bestDistance = Infinity
      panels.forEach((panel, index) => {
        const d = distance(panel)
        if (d < bestDistance) { best = index; bestDistance = d }
      })
      setActive(best)
    }
    rail.addEventListener('scroll', update, { passive: true })
    return () => rail.removeEventListener('scroll', update)
  }, [])

  const go = (index: number) => {
    const rail = ref.current
    const panel = rail?.children[index] as HTMLElement | undefined
    if (!rail || !panel) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    rail.scrollTo({ left: panel.offsetLeft - (rail.clientWidth - panel.offsetWidth) / 2, behavior: reduce ? 'auto' : 'smooth' })
  }

  return (
    <>
      <div ref={ref} className="use-rail">{children}</div>
      <div className="use-dots" role="group" aria-label="Facility panels">
        {labels.map((label, index) => (
          <button key={label} type="button" className="use-dot" aria-label={label} aria-current={index === active ? 'true' : undefined} onClick={() => go(index)} />
        ))}
      </div>
    </>
  )
}
