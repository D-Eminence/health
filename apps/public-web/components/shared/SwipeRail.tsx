'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * On phones and tablets a run of screen-sized panels sits side by side and swipes, one at a
 * time with the next one peeking, instead of a screen of scrolling each (owner, 2026-12-19).
 * Dots show where you are and jump to a panel. From 1024px (CSS) the rail is a plain column
 * and the dots are hidden.
 */
export function SwipeRail({ labels, label, className = '', as: Tag = 'div', children }: {
  labels: readonly string[]
  label: string
  className?: string
  as?: 'div' | 'ul'
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement & HTMLUListElement>(null)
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
      <Tag ref={ref} className={`swipe-rail ${className}`}>{children}</Tag>
      <div className="swipe-dots" role="group" aria-label={label}>
        {labels.map((label, index) => (
          <button key={label} type="button" className="swipe-dot" aria-label={label} aria-current={index === active ? 'true' : undefined} onClick={() => go(index)} />
        ))}
      </div>
    </>
  )
}
