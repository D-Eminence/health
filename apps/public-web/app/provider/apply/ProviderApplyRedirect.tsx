'use client'

import { useEffect } from 'react'
import { useSearchParams } from 'next/navigation'
import { productSignUpHref } from '@/content/site'
import { isApplicationProduct } from '@/lib/provider-application'
import { LogoLoader } from '@/components/shared/LogoLoader'

/**
 * Facility setup lives on each product's own site (owner, 2026-11-02: each product its own sign-up), where enrollment
 * keeps its session from the CAC check through to the administrator's password and where Identity accepts its security
 * check: a laboratory on Health ID Laboratory's, a pharmacy on Health ID Pharmacy's, a hospital on Health ID EHR's or
 * Health ID Migrate's. Every "Set up your facility" link on the public site lands here and is sent on to the chosen
 * product's site, keeping the product so its form opens with it; with none, to Health ID EHR's.
 *
 * The site is a static export (no server renders a request), so the query is read in the browser and the visitor is
 * sent on from there.
 */
/** How long the logo has to draw itself in before the visitor is sent on. */
export const REVEAL_MS = 1200

export function ProviderApplyRedirect() {
  const product = useSearchParams().get('product')
  const target = productSignUpHref(product !== null && isApplicationProduct(product) ? product : null)
  // Let the logo finish drawing itself in (about a second) before moving on, so the hand-over
  // feels smooth rather than a flash (owner, 2026-12-19). With reduced motion there is nothing to
  // wait for, so it moves on at once.
  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (reduced) { window.location.replace(target); return }
    const timer = window.setTimeout(() => window.location.replace(target), REVEAL_MS)
    return () => window.clearTimeout(timer)
  }, [target])
  return <LogoLoader label="Opening facility setup…"><a href={target}>Continue to facility setup</a></LogoLoader>
}
