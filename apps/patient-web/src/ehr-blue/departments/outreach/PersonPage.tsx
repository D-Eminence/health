import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '../../../kasuwa/ui'
import { DeptPage } from '../parts/DeptPage'
import { sexText } from './outreachParts'

/** "46 years", or "Under 1 year". */
export function yearsText(age: number): string {
  return age === 0 ? 'Under 1 year' : `${age} ${age === 1 ? 'year' : 'years'}`
}

/** "46 years · Female", beside the name of the person whose page it is. */
export function personAbout(person: { readonly ageYears?: number | null; readonly sex?: string | null }): string {
  return [person.ageYears == null ? 'Age not recorded' : yearsText(person.ageYears),
    sexText({ sex: person.sex ?? undefined } as Parameters<typeof sexText>[0])].join(' · ')
}

/** What stays free for the boxes between what is pinned at the top and the bar at the foot. */
const FREE_FOR_BOXES = 120
/** With the first warning in the bar, room for the line that says there are more (departments.css). */
const MORE_LINE = 40
/** What more there has to be before a bar that went into the page is pinned again. */
const CLEAR_ROOM = 8
/** A window no taller than this (a phone on its side, a keyboard that shortens the page) keeps the bar in the page (departments.css). */
const SHORT_WINDOW = 500

/**
 * What is pinned over the page while it scrolls, measured, as each part is as tall as its words (the No-signal line is one
 * line or two, the header is on phones only, text can be enlarged):
 * - `under`: how far down the workspace's header, or the No-signal line, reaches. What is pinned under them starts there.
 * - `top`: with the person's name under that.
 * - `warnings`: how tall the warnings in the bar at the foot can be, so that the name and FREE_FOR_BOXES stay clear of it.
 * - `inPage`: the bar and its first warning don't fit under those: it stays at the end of the page instead of being pinned.
 * - `more`: the warnings, `said` tall, are taller than the room they have.
 * - `foot`: how much of the screen the bar at the foot takes.
 */
function useBars() {
  const page = useRef<HTMLDivElement | null>(null)
  const [bars, setBars] = useState({ under: 0, top: 0, warnings: 0, inPage: false, said: 0, more: false, foot: 0 })
  useLayoutEffect(() => {
    // Where the bar was put last: it measures a pixel more or less in the page, and would go to and fro by that alone.
    let there = false
    const measure = () => {
      const under = Math.max(0, ...[...document.querySelectorAll<HTMLElement>('[data-hid-app-header], .staff-no-signal')]
        .filter(bar => getComputedStyle(bar).position === 'sticky').map(bar => bar.offsetHeight))
      const top = under + (page.current?.querySelector<HTMLElement>('.hid-ehr-page-heading')?.offsetHeight ?? 0)
      // The page's own height, which a phone's address bar coming and going leaves as it is.
      const height = document.documentElement.clientHeight || window.innerHeight
      const bar = page.current?.querySelector<HTMLElement>('[data-foot-bar]')?.closest<HTMLElement>('[data-form-actions]')
      const hold = bar?.querySelector<HTMLElement>('[data-before-next]')
      const [first, last] = [hold?.firstElementChild, hold?.lastElementChild] as (HTMLElement | null | undefined)[]
      const room = height - top - FREE_FOR_BOXES - ((bar?.offsetHeight ?? 0) - (hold?.offsetHeight ?? 0))
      const least = (first?.offsetHeight ?? 0) + (first === last ? 0 : MORE_LINE)
      const inPage = height <= SHORT_WINDOW || room < least + (there ? CLEAR_ROOM : 0)
      there = inPage
      // Why a save was refused has the focus: as much of it as can be stays clear of the bar, beside the first warning.
      const refused = document.activeElement as HTMLElement | null
      const taller = refused?.matches('[data-refused]') && page.current?.contains(refused) ? Math.max(0, refused.offsetHeight + 16 - FREE_FOR_BOXES) : 0
      const warnings = inPage ? room : Math.max(least, room - taller)
      const said = first && last ? last.offsetTop + last.offsetHeight - first.offsetTop : 0
      const now = { under, top, warnings: Math.max(0, warnings), inPage, said,
        more: said > (inPage ? height - top - 16 : Math.min(warnings, height * 0.6)), foot: inPage ? 0 : bar?.offsetHeight ?? 0 }
      setBars(was => (Object.keys(now) as (keyof typeof now)[]).every(key => was[key] === now[key]) ? was : now)
    }
    measure()
    window.addEventListener('resize', measure)
    // The No-signal line comes and goes with the signal, and the bar at the foot says more or less: the page's height changes too.
    const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    size?.observe(document.body)
    return () => {
      window.removeEventListener('resize', measure)
      size?.disconnect()
    }
  }, [])
  // At the end of the page, what the bar has just said (it has the focus) is brought into view there: from its start, where
  // all of it doesn't fit.
  const { inPage, said, more, foot } = bars
  useLayoutEffect(() => {
    const focused = document.activeElement
    if (inPage && focused?.closest('[data-foot-bar]') && page.current?.contains(focused)) focused.scrollIntoView?.({ block: said && more ? 'start' : 'nearest' })
    // Why a save was refused has the focus, and the bar has just grown over it with the words for today: clear of the bar again.
    else if (said && focused?.matches('[data-refused]') && page.current?.contains(focused)) focused.scrollIntoView?.({ block: 'nearest' })
  }, [inPage, said, more, foot])
  return { page, ...bars }
}

/** The foot of the person's page: undefined outside one, null until it is drawn. */
const PersonFoot = createContext<HTMLElement | null | undefined>(undefined)
/**
 * The page's own bar (`atFoot`), drawn at the end of the person's page, so that it is pinned to the foot of the screen all
 * the way down it and not only beside its section; anywhere else, where it is written.
 */
export function AtFoot({ atFoot, children }: { readonly atFoot: boolean; readonly children: ReactNode }) {
  const foot = useContext(PersonFoot)
  if (!atFoot || foot === undefined) return <>{children}</>
  return foot ? createPortal(children, foot) : null
}

/**
 * One person's page at an outreach (owner, 29 Dec 2026): their name, age and sex stay at the top of the screen while it
 * scrolls, so it is always clear whose page it is, with the way back and "Next person" beside them (departments.css).
 * Without `onNext` (a membership that registers nobody) the heading is the page's usual one, with `actions` in it.
 */
export function PersonPage({ name, about, onBack, backLabel, held, onNext, actions, children }: {
  readonly name: string
  readonly about: string
  readonly onBack: () => void
  readonly backLabel?: string
  /** The ways out hold just now: they keep focus and say so. Undefined where they never do. */
  readonly held?: boolean
  readonly onNext?: () => void
  readonly actions?: ReactNode
  readonly children: ReactNode
}) {
  const { page, under, top, warnings, inPage, more, foot: footHeight } = useBars()
  const [foot, setFoot] = useState<HTMLElement | null>(null)
  return (
    <div ref={page} className={onNext ? 'hid-ehr-dept-outreach-person' : undefined} data-foot-in-page={(onNext && inPage) || undefined} data-more-warnings={(onNext && more) || undefined}
      style={{ '--outreach-person-top': `${under}px`, '--outreach-person-bars': `${top}px`, '--outreach-warnings': `${warnings}px`,
        '--outreach-foot': `${footHeight}px` } as CSSProperties}>
      <DeptPage title={name} description={onNext ? about : undefined} secondaryActions={onNext ? undefined : actions} onBack={onBack} backLabel={backLabel} backUnavailable={held}
        primaryAction={onNext ? <Button size="lg" className="hid-ehr-dept-outreach-unavailable" aria-disabled={held || undefined} onClick={onNext}>Next person</Button> : undefined}>
        {onNext ? <PersonFoot.Provider value={foot}>{children}</PersonFoot.Provider> : children}
        {onNext ? <div ref={setFoot} className="contents" /> : null}
      </DeptPage>
    </div>
  )
}
