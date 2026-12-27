'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * An email address with a small "Copy" badge beside it (owner, 2026-12-18): one
 * tap copies the address and the badge reads "Copied" for a moment. The address
 * itself stays a mailto link. Where the browser refuses the clipboard, the
 * badge says so instead of pretending.
 */
export function CopyEmail({ email, className }: { email: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(email)
      setState('copied')
    } catch {
      setState('failed')
    }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), 1800)
  }

  return (
    <span className={`copy-email${className ? ` ${className}` : ''}`}>
      <a href={`mailto:${email}`} className="copy-email-address">{email}</a>
      <button
        type="button"
        onClick={copy}
        className="copy-email-badge"
        data-state={state}
        aria-label={`Copy ${email}`}
      >
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}
      </button>
      <span className="sr-only" aria-live="polite">{state === 'copied' ? 'Email address copied' : ''}</span>
    </span>
  )
}
