import type { ReactNode } from 'react'

/**
 * On phones and tablets a run of panels sits side by side and swipes, one whole card on
 * screen at a time, with no dots and no peek of the next card (owner, 2026-12-19). It is
 * plain CSS scroll snapping, so nothing runs while the page scrolls. From 1024px the rail
 * is a plain column. The rail can take focus so the arrow keys scroll it.
 */
export function SwipeRail({ label, className = '', as: Tag = 'div', children }: {
  label: string
  className?: string
  as?: 'div' | 'ul'
  children: ReactNode
}) {
  return <Tag className={`swipe-rail ${className}`} aria-label={label} tabIndex={0}>{children}</Tag>
}
