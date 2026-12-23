'use client'

import { useEffect, useRef, useState, type CSSProperties, type ElementType, type ReactNode } from 'react'

/**
 * Marks its element `data-inview="true"` (or `data-<attr>`) the first time it
 * scrolls into view, so CSS can play a short, calm entrance once. Motion itself
 * lives in CSS and is switched off there for reduced motion; without
 * IntersectionObserver the element is simply shown.
 */
export function InView({ as: Tag = 'div', id, className, style, children, amount = 0.25, attr = 'inview' }: {
  as?: ElementType
  id?: string
  className?: string
  style?: CSSProperties
  children: ReactNode
  amount?: number
  attr?: string
}) {
  const ref = useRef<HTMLElement | null>(null)
  const [seen, setSeen] = useState(false)

  useEffect(() => {
    const node = ref.current
    if (!node) return
    if (!('IntersectionObserver' in window)) { setSeen(true); return }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setSeen(true)
        observer.disconnect()
      }
    }, { threshold: amount })
    observer.observe(node)
    return () => observer.disconnect()
  }, [amount])

  return <Tag ref={ref} id={id} className={className} style={style} {...{ [`data-${attr}`]: seen }}>{children}</Tag>
}
