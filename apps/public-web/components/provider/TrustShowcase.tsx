'use client'

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

/**
 * The four controls, each with its own live scene (owner, 2026-12-19). The list moves from one
 * control to the next after its scene has played once; pressing, hovering or focusing a control
 * shows its scene at once and pauses the round while the pointer or focus is there. Off screen
 * it waits; with reduced motion it never moves on by itself.
 */
export function TrustShowcase({ items }: {
  items: readonly { title: string; text: string; scene: ReactNode; seconds: number }[]
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  const stage = useRef<HTMLDivElement | null>(null)
  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)
  const [visible, setVisible] = useState(false)
  const [reduced, setReduced] = useState(false)

  useEffect(() => {
    setReduced(window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    const node = ref.current
    if (!node || !('IntersectionObserver' in window)) { setVisible(true); return }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { threshold: 0.3 })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  // On a phone the scene sits above the list: after a tap, bring it into view if it has scrolled away.
  const choose = (index: number) => {
    setActive(index)
    const node = stage.current
    if (!node || window.innerWidth >= 1024) return
    const box = node.getBoundingClientRect()
    if (box.top < 60 || box.bottom > window.innerHeight) {
      node.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
    }
  }

  const seconds = items[active]?.seconds ?? 6
  useEffect(() => {
    if (!visible || paused || reduced) return
    const timer = window.setTimeout(() => setActive(index => (index + 1) % items.length), seconds * 1000)
    return () => window.clearTimeout(timer)
  }, [active, visible, paused, reduced, seconds, items.length])

  return (
    <div ref={ref} className="product-steps-grid trust-showcase">
      <div ref={stage} className="product-block product-steps-scene trust-stage" key={active}>{items[active]?.scene}</div>
      <ol className="product-step-list" onMouseLeave={() => setPaused(false)}>
        {items.map((item, index) => {
          const on = index === active
          return (
            <li key={item.title} className="product-step trust-step" data-active={on || undefined}>
              <button type="button" className="trust-step-button" aria-pressed={on}
                onClick={() => choose(index)} onMouseEnter={() => { setActive(index); setPaused(true) }}
                onFocus={() => { setActive(index); setPaused(true) }} onBlur={() => setPaused(false)}>
                <span className="product-step-n" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                <span><span className="product-step-title">{item.title}</span><span className="product-step-body">{item.text}</span></span>
              </button>
              {on && !reduced ? <span className="trust-progress" aria-hidden="true" style={{ '--d': `${item.seconds}s`, animationPlayState: paused || !visible ? 'paused' : 'running' } as CSSProperties} /> : null}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
