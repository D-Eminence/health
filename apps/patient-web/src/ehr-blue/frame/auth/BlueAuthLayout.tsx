import type { ReactNode, Ref } from 'react'
import { Link } from 'react-router-dom'
import { AuthLayout, type AuthStep } from '../../../AuthLayout'
import { PRODUCTS, productOf, type Product } from '../product'
import {
  providerEnrollmentHref, resolveStaffProductHostname, STAFF_SIGN_IN_PATH, staffInvitationHref, staffRecoveryHref, staffSignInHref,
} from '../../../productHostname'

/**
 * The Hospital EHR's sign-in, recovery and invitation pages, in the redesign's auth look: the shared AuthLayout (the
 * same shell as every other sign-in), with the EHR's own row of ways in. `hid-ehr-blue-auth` marks the pages as the
 * EHR's (shown once the clinic switch is on, README.md); it adds no styles of its own.
 */
export interface BlueAuthLayoutProps {
  readonly title: ReactNode
  readonly titleId: string
  readonly lede?: ReactNode
  /** 'p' while a step below has the page's h1 (the authenticator steps). */
  readonly titleAs?: 'h1' | 'p'
  readonly titleRef?: Ref<HTMLHeadingElement & HTMLParagraphElement>
  /** The row of other ways in under the form. */
  readonly links?: boolean
  /** The steps above the title, as app.'s password reset shows them (AuthLayout). */
  readonly steps?: readonly AuthStep[]
  readonly stepsLabel?: string
  /** The one link in the top bar (AuthLayout): the sign-in's "Set up your facility", as on the classic page. */
  readonly headerLink?: { readonly href: string; readonly label: string }
  readonly children: ReactNode
}

export function BlueAuthLayout({ title, titleId, lede, titleAs = 'h1', titleRef, links = true, steps, stepsLabel, headerLink, children }: BlueAuthLayoutProps) {
  return (
    <div className="hid-ehr-blue-auth contents">
      <AuthLayout trust={false} brandTo={authHrefs().signIn} brandLabel="Health ID provider sign in" title={title} titleId={titleId}
        titleAs={titleAs} titleRef={titleRef} titleFocusable={titleAs === 'h1'} lede={lede} steps={steps} stepsLabel={stepsLabel}
        headerLink={headerLink && (/^https?:\/\//.test(headerLink.href) ? headerLink : { to: headerLink.href, label: headerLink.label })}>
        {children}
        {links ? <BlueAuthLinks /> : null}
      </AuthLayout>
    </div>
  )
}

/** Our plain body copy and quiet hints inside the auth panel. */
/** The product's name for a tab title on the staff pages before sign-in: the Hospital EHR on ehr., each product's own elsewhere. */
export function siteName(product: Product = productOf(window.location.hostname, [])): string {
  return product === 'ehr' ? 'Health ID Hospital EHR' : `Health ID ${PRODUCTS[product].name}`
}

export const NOTE = 'm-0 text-sm text-ink-2'
export const HINT = 'm-0 text-[0.8125rem] text-ink-3'
/** A text link with a 44px target, 48px on a touch screen. */
export const LINK = 'inline-flex min-h-11 items-center font-medium text-brand-ink pointer-coarse:min-h-12'

/** A page of this portal, or of another Health ID site where this host's rules send the person (productHostname.ts). */
export function SiteLink({ href, className, children }: { readonly href: string; readonly className?: string; readonly children: ReactNode }) {
  return /^https?:\/\//.test(href)
    ? <a className={className} href={href}>{children}</a>
    : <Link className={className} to={href}>{children}</Link>
}

/**
 * Where each way in is for this host (productHostname.ts): on each product site, its own pages, so someone who opens
 * lab.'s sign-in registers, recovers access and accepts an invitation on lab.; from the production patient portal or an
 * admin site, the EHR site's.
 */
export function authHrefs(hostname = window.location.hostname) {
  return {
    register: providerEnrollmentHref(hostname),
    signIn: staffSignInHref(hostname) ?? STAFF_SIGN_IN_PATH,
    recover: staffRecoveryHref(hostname),
    invitation: staffInvitationHref(hostname),
  }
}

/** What registering is called on this site: the laboratory's or the pharmacy's on its own site, a hospital's elsewhere. */
export function registerLabel(hostname = window.location.hostname): string {
  const product = resolveStaffProductHostname(hostname)?.key
  return product === 'lab' ? 'Register a laboratory' : product === 'pharmacy' ? 'Register a pharmacy'
    : product === 'outreach' ? 'Start running outreach' : 'Register a hospital'
}

/** The other ways in: Register a hospital (a laboratory, a pharmacy) · Sign in · Recover access · Accept invitation. */
export function BlueAuthLinks() {
  const hrefs = authHrefs()
  return (
    <nav className="flex flex-wrap gap-x-5 text-[0.8125rem]" aria-label="Other ways in">
      <SiteLink className={LINK} href={hrefs.register}>{registerLabel()}</SiteLink>
      <SiteLink className={LINK} href={hrefs.signIn}>Sign in</SiteLink>
      <SiteLink className={LINK} href={hrefs.recover}>Recover access</SiteLink>
      <SiteLink className={LINK} href={hrefs.invitation}>Accept invitation</SiteLink>
    </nav>
  )
}
