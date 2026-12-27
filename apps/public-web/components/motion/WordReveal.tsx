import type { CSSProperties, ElementType } from 'react'
import { InView } from './InView'

type Part = string | { readonly text: string; readonly className?: string }

/**
 * Text that arrives word by word (owner, 2026-12-18): each word fades and lifts
 * into place a moment after the one before, once, when the line scrolls into view.
 * The full text is always in the document for screen readers and search; reduced
 * motion shows it at once.
 */
export function WordReveal({ as = 'p', id, className, parts, step = 0.045, delay = 0 }: {
  as?: ElementType
  id?: string
  className?: string
  parts: readonly Part[]
  step?: number
  delay?: number
}) {
  let index = 0
  return (
    <InView as={as} id={id} className={`word-reveal${className ? ` ${className}` : ''}`} amount={0.3}>
      {parts.map((part, partIndex) => {
        const text = typeof part === 'string' ? part : part.text
        const words = text.split(/(\s+)/)
        const content = words.map((word, wordIndex) => {
          if (/^\s+$/.test(word) || word === '') return word
          const style = { '--wd': `${delay + index * step}s` } as CSSProperties
          index += 1
          return <span key={wordIndex} className="w" style={style}>{word}</span>
        })
        return typeof part === 'string'
          ? <span key={partIndex}>{content}</span>
          : <span key={partIndex} className={part.className}>{content}</span>
      })}
    </InView>
  )
}
