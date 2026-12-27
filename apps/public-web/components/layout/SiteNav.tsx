'use client'

import Link from 'next/link'
import Image from 'next/image'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { HugeiconsIcon } from '@hugeicons/react'
import ChevronDownIcon from '@hugeicons/core-free-icons/ChevronDownIcon'
import { EASE_OUT } from '@/lib/ease'
import { SharedLayoutBg } from '@/components/motion/shared-layout-bg'
import { HealthIcon } from '@/components/shared/HealthIcon'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { cx } from '@hid/ui'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { PRODUCTS } from '@/content/products'
import { APP_ENTRY, AUDIENCES, ROUTES, SOLUTION_AUDIENCES } from '@/content/site'
import { findProductPage } from '@/content/product-pages'
import { providerApplicationHref, type ApplicationProductCode } from '@/lib/provider-application'
import { GlobalSearch } from './GlobalSearch'
import { Logo } from './Logo'
export interface NavLinkEntry {
  readonly type: 'link'
  readonly label: string
  readonly href: string
}

export interface NavMenuItem {
  readonly label: string
  readonly href: string
  /** One line under the label. Products carry it; short menus do not. */
  readonly description?: string
  /** Two-letter mark, shown for products. */
  readonly mark?: string
  /** The product's slug, for a product: its link may be another site's front page (ROUTES.product). */
  readonly product?: string
  /** Optional contextual preview used by desktop mega menus. */
  readonly preview?: { readonly src: string; readonly alt: string; readonly caption: string; readonly position?: string }
}

export interface NavMenuEntry {
  readonly type: 'menu'
  readonly label: string
  readonly items: readonly NavMenuItem[]
  /** The "see everything" link at the foot of the menu. */
  readonly all?: { readonly label: string; readonly href: string }
  readonly presentation?: 'menu' | 'mega'
}

export type NavEntry = NavLinkEntry | NavMenuEntry

function mobileGroupId(baseId: string, label: string): string {
  return `${baseId}-mobile-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
}

function NavChevron({ open }: { readonly open: boolean }) {
  return (
    <HugeiconsIcon
      icon={ChevronDownIcon}
      size={12}
      strokeWidth={1.5}
      aria-hidden
      className={cx(
        'shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
        open && 'rotate-180',
      )}
    />
  )
}

export interface SiteNavProps {
  /** Rendered in order, so a menu can sit between two plain links. */
  readonly entries: readonly NavEntry[]
  readonly signInHref: string
  readonly signInLabel: string
  readonly action: { readonly label: string; readonly href: string }
  readonly audience: 'patient' | 'provider'
}

/**
 * The compact floating navigation.
 *
 * Client-side because each menu and the small-screen drawer are disclosure
 * widgets. Everything it links to is a plain URL, so the nav still works before
 * hydration.
 *
 * Only one menu is open at a time, which is what a pointer expects and what
 * keeps Escape unambiguous.
 */
export function SiteNav({ entries, signInHref, signInLabel, action, audience }: SiteNavProps) {
  const reduce = useReducedMotion()
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [mobileOpenGroup, setMobileOpenGroup] = useState<string | null>(null)
  const [scrolled, setScrolled] = useState(false)
  const megaOpen = entries.some(entry => entry.type === 'menu' && entry.presentation === 'mega' && entry.label === openMenu)
  const menuId = useId()
  const menuButtonId = useId()
  const navigationRef = useRef<HTMLDivElement>(null)
  const mobileMenuTriggerRef = useRef<HTMLButtonElement>(null)
  const desktopMenuTriggerRef = useRef<HTMLButtonElement | null>(null)
  // The trigger Escape returns focus to, once its menu has closed.
  const escapedFromRef = useRef<HTMLButtonElement | null>(null)

  // The navigation stays opaque at every scroll position so its compact
  // controls remain legible without introducing decorative glass effects.
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  // Close either disclosure on an outside press or Escape. Returning focus to
  // the trigger after Escape keeps keyboard navigation predictable.
  useEffect(() => {
    if (openMenu === null && !menuOpen) return

    const onPointerDown = (event: PointerEvent) => {
      if (!navigationRef.current?.contains(event.target as Node)) {
        setOpenMenu(null)
        setMenuOpen(false)
        setMobileOpenGroup(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      // An Escape the search palette above the menu has already taken closes only the palette.
      if (event.key !== 'Escape' || event.defaultPrevented) return

      event.preventDefault()
      escapedFromRef.current = menuOpen ? mobileMenuTriggerRef.current : desktopMenuTriggerRef.current
      setOpenMenu(null)
      setMenuOpen(false)
      setMobileOpenGroup(null)
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen, openMenu])

  // In the commit that closes the menu, not a frame later: the trigger already
  // reads as collapsed, and a check made as soon as it does finds focus on it.
  useLayoutEffect(() => {
    const trigger = escapedFromRef.current
    escapedFromRef.current = null
    trigger?.focus()
  }, [menuOpen, openMenu])

  useEffect(() => {
    if (!menuOpen) return
    const originalOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = originalOverflow }
  }, [menuOpen])

  return (
    <>
    <AudienceBar audience={audience} />
    <div className="health-site-header sticky top-0 z-50 isolate bg-surface px-3 sm:px-5" data-scrolled={scrolled || undefined}>
      <AnimatePresence initial={false}>
        {megaOpen ? <motion.div
          key="desktop-navigation-backdrop"
          aria-hidden="true"
          className="health-navigation-backdrop"
          data-products-open={openMenu === 'Products'}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0 : .2, ease: EASE_OUT }}
        /> : null}
      </AnimatePresence>
      <div ref={navigationRef} className="relative mx-auto w-full max-w-[1180px]">
        <nav
        aria-label="Primary"
        className={cx(
          'relative max-[1120px]:z-50 mx-auto flex w-full max-w-[1180px] items-center gap-4 py-3 sm:py-4',
        )}
      >
        <div className="flex shrink-0 items-center gap-2">
          <Logo />
        </div>

        <div className="ml-auto hidden shrink-0 items-center gap-9 whitespace-nowrap min-[1120px]:flex xl:gap-11">
          {entries.map(entry =>
            entry.type === 'menu' ? (
              entry.presentation === 'mega' ? <MegaNavMenu
                key={entry.label}
                entry={entry}
                open={openMenu === entry.label}
                onToggle={trigger => {
                  desktopMenuTriggerRef.current = trigger
                  setOpenMenu(current => (current === entry.label ? null : entry.label))
                }}
                onClose={() => setOpenMenu(null)}
              /> : <NavMenu
                key={entry.label}
                entry={entry}
                open={openMenu === entry.label}
                onToggle={trigger => {
                  desktopMenuTriggerRef.current = trigger
                  setOpenMenu(current => (current === entry.label ? null : entry.label))
                }}
                onClose={() => setOpenMenu(null)}
              />
            ) : (
              <Link
                key={entry.href}
                href={entry.href}
                className="inline-flex min-h-11 shrink-0 items-center whitespace-nowrap text-sm font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
              >
                {entry.label}
              </Link>
            ),
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2.5 whitespace-nowrap min-[1120px]:ml-10 min-[1120px]:gap-7 xl:ml-12">
          <div className="min-[1120px]:hidden"><GlobalSearch /></div>
          <a
            href={signInHref}
            className="hidden min-h-11 shrink-0 items-center whitespace-nowrap text-sm font-semibold text-ink hover:text-brand focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand min-[1120px]:inline-flex"
          >
            {signInLabel}
          </a>
          <HeroDemoButton href={action.href} size="sm" className="shrink-0 whitespace-nowrap max-[1120px]:!hidden min-[1120px]:inline-flex">
            {action.label}
          </HeroDemoButton>

          <button
            ref={mobileMenuTriggerRef}
            id={menuButtonId}
            type="button"
            aria-expanded={menuOpen}
            aria-controls={menuId}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            onClick={() => {
              setOpenMenu(null)
              setMobileOpenGroup(null)
              setMenuOpen(open => !open)
            }}
            className="grid h-11 w-11 place-items-center rounded-full border border-line text-ink hover:border-brand hover:text-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand min-[1120px]:hidden"
          >
            <HealthIcon name={menuOpen ? 'close' : 'menu'} size={20} />
          </button>
        </div>
        </nav>

        <AnimatePresence initial={false}>
        {menuOpen ? (
          <motion.div
            initial={{ opacity: 0, y: reduce ? 0 : -6, scale: reduce ? 1 : 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.2, ease: EASE_OUT }}
            style={{ transformOrigin: 'top center' }}
            inert={!menuOpen}
            id={menuId}
            role="region"
            aria-labelledby={menuButtonId}
            className="fixed inset-0 z-40 w-full max-w-none overflow-y-auto overscroll-contain rounded-none border-0 bg-white px-6 pb-8 pt-24 shadow-none min-[1120px]:hidden"
          >
          <ul className="mx-auto flex w-full max-w-[720px] flex-col">
            {entries.map(entry =>
              entry.type === 'menu' ? (
              <li key={entry.label} className="border-b border-line" data-open={mobileOpenGroup === entry.label}>
                  <button type="button" aria-expanded={mobileOpenGroup === entry.label} aria-controls={mobileGroupId(menuId, entry.label)} onClick={() => setMobileOpenGroup(current => current === entry.label ? null : entry.label)} className="flex min-h-14 w-full items-center justify-between px-0 py-3 text-left text-[15px] font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand">
                    {entry.label}
                    <NavChevron open={mobileOpenGroup === entry.label} />
                  </button>
                  <div id={mobileGroupId(menuId, entry.label)} aria-hidden={mobileOpenGroup !== entry.label} inert={mobileOpenGroup !== entry.label} className={cx('grid transition-[grid-template-rows,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none', mobileOpenGroup === entry.label ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
                    <div className="overflow-hidden"><div className="border-t border-line">
                      {entry.items.map(item => entry.presentation === 'mega' ? (
                        <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)} className="flex min-h-16 flex-col justify-center border-b border-line px-1 py-3 text-[15px] font-semibold text-ink transition-colors hover:text-brand focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand motion-reduce:transition-none">
                          <span>{item.label}</span>
                          {item.description ? <span className="mt-1 text-[13px]/snug font-normal text-muted">{item.description}</span> : null}
                        </Link>
                      ) : <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)} className="flex min-h-12 flex-col justify-center border-b border-line px-1 py-2 text-[14px] font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand"><span>{item.label}</span>{item.description ? <span className="mt-0.5 text-[12px]/snug font-normal text-faint">{item.description}</span> : null}</Link>)}
                      {entry.all ? <Link href={entry.all.href} onClick={() => setMenuOpen(false)} className="flex min-h-12 items-center px-1 text-[14px] font-semibold text-brand hover:text-brand-dark focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand">{entry.all.label}</Link> : null}
                    </div></div>
                  </div>
                </li>
              ) : (
                <li key={entry.href}>
                  <Link
                    href={entry.href}
                    onClick={() => setMenuOpen(false)}
                    className="flex min-h-14 items-center border-b border-line px-0 py-3 text-[15px] font-semibold text-ink hover:text-brand focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand"
                  >
                    {entry.label}
                  </Link>
                </li>
              ),
            )}
            <li>
              <a
                href={signInHref}
                onClick={() => setMenuOpen(false)}
                className="flex min-h-11 items-center rounded-(--radius-card) px-3 py-2.5 text-[15px] font-medium text-ink hover:bg-surface-tint focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand"
              >
                {signInLabel}
              </a>
            </li>
          </ul>
          <HeroDemoButton
            href={action.href}
            onClick={action.href === '#demo' ? undefined : () => setMenuOpen(false)}
            className="mt-3 min-h-11 w-full"
          >
            {action.label}
          </HeroDemoButton>
          </motion.div>
        ) : null}
        </AnimatePresence>
      </div>
    </div>
    </>
  )
}

/**
 * The audience bar above the navigation: two plain choices, patients and
 * providers (owner, 2026-12-18). On a phone it splits the top of the screen into
 * two equal halves; wider, the two sit side by side at the start of the page.
 * It scrolls away with the page; the navigation below it stays.
 */
function AudienceBar({ audience }: { audience: 'patient' | 'provider' }) {
  const items = AUDIENCES
  return (
    <div className="health-audience-bar border-b border-line bg-surface-sunk sm:px-5">
      {/* Same rails as the navigation bar below, so the first illustration lines up with the logo. */}
      <ul className="mx-auto grid w-full max-w-[1180px] grid-cols-2 sm:flex sm:gap-2">
        {items.map(item => {
          const current = item.id === audience
          return (
            <li key={item.id} className="flex">
              <Link
                href={item.href}
                aria-current={current ? 'page' : undefined}
                data-current={current}
                data-audience={item.id}
                className="health-audience-link"
              >
                {/* The chooser page's illustrations, now in the bar (owner, 2026-12-19); decorative, the label names the link. */}
                <Image src={item.image} alt="" width={28} height={28} className="health-audience-art" aria-hidden="true" />
                <span data-audience-words>{item.label}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function MegaNavMenu({
  entry,
  open,
  onToggle,
  onClose,
}: {
  entry: NavMenuEntry
  open: boolean
  onToggle: (trigger: HTMLButtonElement) => void
  onClose: () => void
}) {
  const [activeHref, setActiveHref] = useState(entry.items[0]?.href ?? '')
  const panelId = useId()
  const reduce = useReducedMotion()
  const active = entry.items.find(item => item.href === activeHref) ?? entry.items[0]

  if (!active) return null

  return (
    // Not positioned itself: the panel hangs from the navigation bar, centred under it, whatever its height above.
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={event => onToggle(event.currentTarget)}
        className="flex min-h-11 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
      >
        {entry.label}
        <NavChevron open={open} />
      </button>

      <AnimatePresence initial={false}>
      {open ? (
        <motion.section
          initial={{ opacity: 0, x: '-50%', y: reduce ? 0 : 6, scale: reduce ? 1 : 0.985 }}
          animate={{ opacity: 1, x: '-50%', y: 0, scale: 1 }}
          exit={{ opacity: 0, y: reduce ? 0 : 4, transition: { duration: 0.12 } }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          inert={!open} id={panelId} aria-label={`${entry.label} destinations`} data-menu-kind={entry.label === 'Products' ? 'products' : 'solutions'} className="health-mega-menu">
          <div className="health-mega-menu-list">
            <SharedLayoutBg as="ul" inset={0} pillClassName="!rounded-[4px] !bg-surface-sunk">
              {entry.items.map(item => {
                const selected = item.href === active.href
                return <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onClose}
                    onMouseEnter={() => setActiveHref(item.href)}
                    onFocus={() => setActiveHref(item.href)}
                    data-active={selected}
                    className="health-mega-menu-row"
                  >
                    <span>
                      <b>{item.label}</b>
                      {item.description ? <small>{item.description}</small> : null}
                    </span>
                  </Link>
                </li>
              })}
            </SharedLayoutBg>
            {entry.all ? <Link href={entry.all.href} onClick={onClose} className="mt-2 inline-flex min-h-10 items-center px-3 text-[13px] font-semibold text-brand hover:text-brand-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">{entry.all.label}</Link> : null}
          </div>
          <div className="health-mega-menu-preview">
            <motion.div key={active.href} className="health-menu-preview-art"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }}
              transition={{ duration: reduce ? 0 : 0.18 }}
            ><DestinationPreview item={active} /></motion.div>
          </div>
        </motion.section>
      ) : null}
      </AnimatePresence>
    </div>
  )
}

function NavMenu({
  entry,
  open,
  onToggle,
  onClose,
}: {
  entry: NavMenuEntry
  open: boolean
  onToggle: (trigger: HTMLButtonElement) => void
  onClose: () => void
}) {
  const panelId = useId()
  const reduce = useReducedMotion()
  const wide = entry.items.some(item => item.description)

  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={event => onToggle(event.currentTarget)}
        className="flex min-h-11 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
      >
        {entry.label}
        <NavChevron open={open} />
      </button>

      <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          initial={{ opacity: 0, y: reduce ? 0 : 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          inert={!open}
          id={panelId}
          className={cx(
            'absolute top-full left-1/2 z-50 mt-4 -translate-x-1/2 rounded-(--radius-popover) border-[0.5px] border-line-strong bg-surface p-2 shadow-[var(--shadow-popover)]',
            wide ? 'w-[420px]' : 'w-[240px]',
          )}
        >
          <ul className="flex flex-col">
            {entry.items.map(item => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={onClose}
                  className="flex items-start gap-3 rounded-(--radius-card) p-3 hover:bg-surface-tint focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand"
                >
                  {item.mark ? (
                    <span
                      aria-hidden="true"
                      className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand-tint font-mono text-[11px] font-semibold text-brand"
                    >
                      {item.mark}
                    </span>
                  ) : null}
                  <span className="flex flex-col gap-0.5">
                    <span className="text-sm font-semibold text-ink">{item.label}</span>
                    {item.description ? (
                      <span className="text-[13px] leading-snug text-muted">{item.description}</span>
                    ) : null}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {entry.all ? (
            <Link
              href={entry.all.href}
              onClick={onClose}
              className="mt-1 flex min-h-11 items-center rounded-(--radius-card) px-3 py-2.5 text-sm font-semibold text-brand hover:bg-surface-tint focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand"
            >
              {entry.all.label}
            </Link>
          ) : null}
        </motion.div>
      ) : null}
      </AnimatePresence>
    </div>
  )
}

const PRODUCT_MENU: NavMenuEntry = {
  type: 'menu',
  label: 'Products',
  presentation: 'mega',
  items: PRODUCTS.map(product => ({
    // The name each product page uses (EHR System, Laboratory System…), so the menu and the page agree.
    label: findProductPage(product.slug)?.name ?? product.name,
    href: ROUTES.product(product.slug),
    get description() { return PRODUCT_PREVIEWS[product.slug]?.description ?? product.summary },
    mark: product.mark,
    product: product.slug,
    get preview() { return (PRODUCT_PREVIEWS[product.slug] ?? PRODUCT_PREVIEWS.identity)!.preview },
  })),
  all: { label: 'View all products', href: ROUTES.products },
}

const SOLUTIONS_MENU: NavMenuEntry = {
  type: 'menu',
  label: "Who it's for",
  presentation: 'mega',
  items: SOLUTION_AUDIENCES.map(audience => ({
    label: audience.label,
    href: ROUTES.solution(audience.id),
    get description() { return SOLUTION_PREVIEWS[audience.id]?.description },
    get preview() { return SOLUTION_PREVIEWS[audience.id]?.preview },
  })),
  all: { label: 'How each setting works', href: ROUTES.solutions },
}

/*
 * The menus' pictures are the real Health ID screens with sample data, on the blue mesh, as on the pages
 * (owner, 2026-12-19). Descriptions say what the page says, in the same words.
 */
const SCREEN = {
  home: { src: '/brand/snippets/dash-home.webp', alt: 'Health ID EHR home for a demo hospital, sample data' },
  lab: { src: '/brand/snippets/dash-lab.webp', alt: 'Health ID lab work list for a demo hospital, sample data' },
  pharmacy: { src: '/brand/snippets/dash-pharm.webp', alt: 'Health ID pharmacy prescriptions for a demo hospital, sample data' },
  outreach: { src: '/brand/snippets/dash-outreach.webp', alt: 'Health ID outreach registrations for a demo campaign, sample data' },
  patient: { src: '/brand/snippets/dash-patient.webp', alt: 'Health ID patient home for a sample patient, sample data' },
} as const

const PRODUCT_PREVIEWS: Record<string, { readonly description?: string; readonly preview: NonNullable<NavMenuItem['preview']> }> = {
  identity: { preview: { ...SCREEN.patient, caption: '' } },
  ehr: { description: 'Every patient\'s record in one place, from the front desk to the doctor.', preview: { ...SCREEN.home, caption: '' } },
  migrate: { description: 'Your paper files, turned into records you can search.', preview: { ...SCREEN.home, caption: '' } },
  laboratory: { description: 'Every sample tracked, every result sent to the right patient.', preview: { ...SCREEN.lab, caption: '' } },
  pharmacy: { description: 'Typed prescriptions, and a record of every medicine you give.', preview: { ...SCREEN.pharmacy, caption: '' } },
  outreach: { description: 'Register people in the field, and link each one to their Health ID.', preview: { ...SCREEN.outreach, caption: '' } },
  api: { description: 'Keep your software, and connect it to Health ID.', preview: { ...SCREEN.home, caption: '' } },
}

const SOLUTION_PREVIEWS: Record<string, { readonly description: string; readonly preview: NonNullable<NavMenuItem['preview']> }> = {
  hospitals: { description: 'One patient record across every department and branch.', preview: { ...SCREEN.home, caption: '' } },
  clinics: { description: 'Start at the front desk and add the lab and pharmacy when you are ready.', preview: { ...SCREEN.home, caption: '' } },
  'diagnostic-centres': { description: "Receive orders, track every sample, and send checked results straight to the patient's record.", preview: { ...SCREEN.lab, caption: '' } },
  pharmacies: { description: 'Typed prescriptions, payment status beside each one, and a dispensing record for every medicine.', preview: { ...SCREEN.pharmacy, caption: '' } },
  'public-health-programmes': { description: 'Register communities in the field and link each person to their Health ID.', preview: { ...SCREEN.outreach, caption: '' } },
}

const _RESOURCES_MENU: NavMenuEntry = {
  type: 'menu',
  label: 'Resources',
  items: [
    { label: 'Documentation', href: ROUTES.documentation },
    { label: 'Security', href: ROUTES.security },
    { label: 'Privacy Policy', href: ROUTES.privacy },
    { label: 'Contact', href: ROUTES.contact },
  ],
  all: { label: 'Explore resources', href: ROUTES.resources },
}

/** Navigation for the provider side of the site. */
export function ProviderNav({ preserveDemoAction = false, applicationProduct, signInHref = APP_ENTRY.staffSignIn, primaryAction }: {
  preserveDemoAction?: boolean
  applicationProduct?: ApplicationProductCode
  /** A product page's own main action (outreach: its organiser sign-up), in place of the demo or facility sign-up. */
  primaryAction?: { readonly label: string; readonly href: string }
  /** Where Sign in goes: a product page's own product site (productSignInHref), else the portal's staff sign-in. */
  signInHref?: string
} = {}) {
  return (
    <SiteNav
      entries={[
        PRODUCT_MENU,
        SOLUTIONS_MENU,
        { type: 'link', label: 'Pricing', href: ROUTES.pricing },
        { type: 'link', label: 'About', href: ROUTES.about },
        { type: 'link', label: 'Blog', href: ROUTES.blog },
        { type: 'link', label: 'Contact', href: ROUTES.contact },
      ]}
      signInHref={signInHref}
      signInLabel="Sign in"
      action={primaryAction ?? (preserveDemoAction
        ? { label: 'Book a demo', href: '#demo' }
        : { label: 'Set up your facility', href: providerApplicationHref(applicationProduct) })}
      audience="provider"
    />
  )
}

/** Navigation for the patient side of the site. */
export function PatientNav() {
  return (
    <SiteNav
      entries={[
        { type: 'link', label: 'How it works', href: ROUTES.howItWorksPatient },
        { type: 'link', label: 'Your control', href: '/patients#control' },
      ]}
      signInHref={APP_ENTRY.patientSignIn}
      signInLabel="Sign in"
      action={{ label: 'Get your Health ID', href: APP_ENTRY.patientSignUp }}
      audience="patient"
    />
  )
}

/** What a menu item is, by this site's own address for it: a product's page, even where its link is another site. */
/** The destination's real screen in a browser frame on the blue mesh, cut by the panel's foot. */
function DestinationPreview({ item }: { item: NavMenuItem }) {
  if (!item.preview) return null
  return (
    <div className="health-menu-screen">
      <div className="health-menu-screen-frame">
        <div className="health-menu-screen-bar" aria-hidden="true"><i /><i /><i /></div>
        <Image src={item.preview.src} alt={item.preview.alt} width={2160} height={1350} sizes="720px" className="health-menu-screen-image" />
      </div>
    </div>
  )
}
