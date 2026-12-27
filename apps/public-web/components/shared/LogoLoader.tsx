import type { ReactNode } from 'react'

/**
 * Our loading state (owner, 2026-12-19): the Health ID mark drawing itself in, left to right,
 * then breathing while the next page opens. Nothing else shows; the label is read to screen
 * readers. With reduced motion the mark simply shows. `children` is an optional fallback link,
 * kept for screen readers and the keyboard, and shown to everyone only when scripts are off.
 */
export function LogoLoader({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <main id="main" className="logo-loader">
      <div role="status" aria-live="polite" className="logo-loader-inner">
        <span className="logo-loader-mark" aria-hidden="true">
          <img src="/brand/logo-icon.png" alt="" width={179} height={176} className="logo-loader-ghost" />
          <img src="/brand/logo-icon.png" alt="" width={179} height={176} className="logo-loader-ink" />
        </span>
        {/* Only the logo shows (owner, 2026-12-19); the words are for screen readers. */}
        <span className="sr-only">{label}</span>
      </div>
      {/* The way forward stays in the page for screen readers and the keyboard (it shows when focused),
          and shows for everyone when scripts are off, since then nothing would move on. */}
      {children ? <p className="logo-loader-fallback">{children}</p> : null}
      {children ? <noscript><style>{'.logo-loader-fallback{position:static;width:auto;height:auto;clip:auto;overflow:visible}'}</style></noscript> : null}
    </main>
  )
}
