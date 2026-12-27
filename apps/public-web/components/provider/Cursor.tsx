'use client'

import { useEffect, useRef, useState, type CSSProperties } from 'react'

type Point = readonly [number, number]
const START: Point = [0.92, 1.04]

/**
 * A pointer that glides to the real controls it presses. Targets are the elements
 * in the same stage marked data-cur="1" and data-cur="2" (data-cur-x / data-cur-y
 * say where on the element to press, as fractions; default a little right of centre).
 * Positions are measured, not guessed, and measured again when the stage resizes or
 * replays. Times are seconds after the stage starts playing.
 */
export function Cursor({ label = 'You', t, t2, from = START }: { label?: string; t: number; t2?: number; from?: Point }) {
  const ref = useRef<HTMLSpanElement | null>(null)
  const [points, setPoints] = useState<{ x0: number; y0: number; x1: number; y1: number; x2: number; y2: number } | null>(null)

  useEffect(() => {
    const node = ref.current
    const stage = node?.closest<HTMLElement>('.stage')
    if (!node || !stage) return
    const measure = () => {
      const box = stage.getBoundingClientRect()
      const spot = (key: string): Point | null => {
        const target = stage.querySelector<HTMLElement>(`[data-cur="${key}"]`)
        if (!target) return null
        const r = target.getBoundingClientRect()
        const fx = Number(target.dataset.curX ?? 0.62)
        const fy = Number(target.dataset.curY ?? 0.6)
        // the arrow's tip sits 4px in and 2.5px down from the pointer's corner
        return [r.left - box.left + r.width * fx - 4, r.top - box.top + r.height * fy - 2.5]
      }
      const one = spot('1')
      if (!one) return
      const two = spot('2') ?? one
      setPoints({ x0: box.width * from[0], y0: box.height * from[1], x1: one[0], y1: one[1], x2: two[0], y2: two[1] })
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(stage)
    const replay = new MutationObserver(() => { if (stage.dataset.inview === 'true') measure() })
    replay.observe(stage, { attributes: true, attributeFilter: ['data-inview'] })
    return () => { resize.disconnect(); replay.disconnect() }
  }, [from])

  const two = t2 !== undefined
  const place: Record<string, string> = points
    ? { '--x0': `${points.x0}px`, '--y0': `${points.y0}px`, '--x1': `${points.x1}px`, '--y1': `${points.y1}px`, '--x2': `${points.x2}px`, '--y2': `${points.y2}px` }
    : { visibility: 'hidden' }
  const style = {
    ...place,
    '--t0': `${Math.max(0, t - 0.9)}s`, '--t1': `${t - 0.8}s`, '--c1': `${t}s`, '--t2': `${(t2 ?? t) - 0.8}s`, '--c2': `${t2 ?? t}s`,
  } as CSSProperties
  return (
    <span ref={ref} className={`cur${two ? ' cur--two' : ''}`} style={style} aria-hidden="true">
      <span className="cur-press"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2.5 20 12l-7.2 1.6L9.4 21z" fill="#0b1220" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" /></svg></span>
      <span className="scene-tag">{label}</span>
    </span>
  )
}
