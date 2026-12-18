import type { CSSProperties } from 'react'

/**
 * Characters that appear one at a time, starting at `start` seconds after the scene
 * enters view, `speed` seconds apart. Returns the time the last one lands, so the
 * next beat of a scene can follow it.
 */
export function typedEnd(text: string, start: number, speed: number) {
  return start + text.length * speed
}

export function Typed({ text, start, speed = 0.07, className }: { text: string; start: number; speed?: number; className?: string }) {
  return (
    <span className={`typed${className ? ` ${className}` : ''}`} aria-label={text}>
      {[...text].map((character, index) => (
        <span key={index} aria-hidden="true" className="t-ch" style={{ '--td': `${start + index * speed}s` } as CSSProperties}>{character}</span>
      ))}
    </span>
  )
}
