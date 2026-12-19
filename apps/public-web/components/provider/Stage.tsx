'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * The inside of a product scene. It plays while the scene is on screen and loops:
 * after `seconds` it fades out, resets every beat (data-inview off, then on) and
 * plays again. It pauses off screen and plays once, then rests, for reduced motion.
 * The stage fills its scene, which has a fixed size, so nothing outside it moves.
 */
export function Stage({ seconds, children }: { seconds: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [fading, setFading] = useState(false)

  useEffect(() => {
    const node = ref.current
    if (!node) return
    if (!('IntersectionObserver' in window)) { setVisible(true); return }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { threshold: 0.35 })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!visible) return
    setPlaying(true)
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const timers: number[] = []
    let frame = 0
    const cycle = () => {
      timers.push(window.setTimeout(() => setFading(true), (seconds - 0.5) * 1000))
      timers.push(window.setTimeout(() => {
        setPlaying(false)
        frame = window.requestAnimationFrame(() => {
          frame = window.requestAnimationFrame(() => { setPlaying(true); setFading(false); cycle() })
        })
      }, seconds * 1000))
    }
    cycle()
    return () => { timers.forEach(window.clearTimeout); window.cancelAnimationFrame(frame); setFading(false) }
  }, [visible, seconds])

  return <div ref={ref} className="stage" data-inview={playing} data-fading={fading || undefined}>{children}</div>
}
