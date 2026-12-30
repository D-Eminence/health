import { createContext, useContext, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '../../../kasuwa/ui'
import { DeptPage } from '../parts/DeptPage'
import { sexText } from './outreachParts'

/** "46 years · Female", beside the name of the person whose page it is. */
export function personAbout(person: { readonly ageYears?: number | null; readonly sex?: string | null }): string {
  return [person.ageYears == null ? 'Age not recorded' : person.ageYears === 0 ? 'Under 1 year' : `${person.ageYears} ${person.ageYears === 1 ? 'year' : 'years'}`,
    sexText({ sex: person.sex ?? undefined } as Parameters<typeof sexText>[0])].join(' · ')
}

/**
 * How far down the page's own bars reach while it scrolls: the workspace's header, or the No-signal line. What is pinned
 * under them starts there. Measured, as the No-signal line is one line or two and the header is on phones only.
 */
function useUnderTheBars(): number {
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const measure = () => setHeight(Math.max(0, ...[...document.querySelectorAll<HTMLElement>('[data-hid-app-header], .staff-no-signal')]
      .filter(bar => getComputedStyle(bar).position === 'sticky').map(bar => bar.offsetHeight)))
    measure()
    window.addEventListener('resize', measure)
    // The No-signal line comes and goes with the signal, and changes the page's height as it does.
    const page = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    page?.observe(document.body)
    return () => {
      window.removeEventListener('resize', measure)
      page?.disconnect()
    }
  }, [])
  return height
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
  const under = useUnderTheBars()
  const [foot, setFoot] = useState<HTMLElement | null>(null)
  return (
    <div className={onNext ? 'hid-ehr-dept-outreach-person' : undefined} style={{ '--outreach-person-top': `${under}px` } as CSSProperties}>
      <DeptPage title={name} description={onNext ? about : undefined} secondaryActions={onNext ? undefined : actions} onBack={onBack} backLabel={backLabel} backUnavailable={held}
        primaryAction={onNext ? <Button size="lg" className="hid-ehr-dept-outreach-unavailable" aria-disabled={held || undefined} onClick={onNext}>Next person</Button> : undefined}>
        {onNext ? <PersonFoot.Provider value={foot}>{children}</PersonFoot.Provider> : children}
        {onNext ? <div ref={setFoot} className="contents" /> : null}
      </DeptPage>
    </div>
  )
}
