import type { ReactNode } from 'react'

/**
 * Our loading state (owner, 2026-12-19): the Health ID mark drawing itself in, left to right,
 * then breathing while the next page opens, with one short line under it. With reduced motion
 * the mark simply shows. `children` is an optional quiet fallback (a link) that appears after
 * a few seconds, for when the next page is slow or scripts are off.
 */
export function LogoLoader({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <main id="main" className="logo-loader">
      <div role="status" aria-live="polite" className="logo-loader-inner">
        <span className="logo-loader-mark" aria-hidden="true">
          <img src="/brand/logo-icon.png" alt="" width={179} height={176} className="logo-loader-ghost" />
          <img src="/brand/logo-icon.png" alt="" width={179} height={176} className="logo-loader-ink" />
        </span>
        <p className="logo-loader-label">{label}</p>
      </div>
      {children ? <p className="logo-loader-fallback">{children}</p> : null}
    </main>
  )
}
