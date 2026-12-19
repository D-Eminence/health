import type { ReactNode } from 'react'

/**
 * Our loading state (owner, 2026-12-19): the Health ID mark drawing itself in, left to right,
 * then breathing while the next page opens. Nothing else shows; the label is read to screen
 * readers. With reduced motion the mark simply shows. `children` is an optional fallback link,
 * shown only when scripts are off.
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
      {/* With scripts off nothing would move on, so only then is the way forward shown. */}
      {children ? <noscript><p className="logo-loader-fallback logo-loader-fallback--static">{children}</p></noscript> : null}
    </main>
  )
}
