'use client'

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { AUDIENCE_CHOOSER, AUDIENCES } from '@/content/site'

/**
 * The first-visit chooser (owner, 2026-12-27). On a visitor's first visit to the home address a screen fixed to the
 * window asks who they are: patients in the top half, providers in the bottom half, nothing to scroll. When they pick
 * one, its illustration and words glide up and shrink into their place in the audience bar at the top of the page,
 * so the eye follows the choice to where it lives, while the rest of the screen fades away.
 *
 * Whether to show it is decided before the first paint by CHOOSER_SCRIPT (in the layout's head), so it never flashes.
 * Nothing is stored in the browser (the site keeps no browser storage): a visit is someone arriving at the home address
 * from outside the site (a search, a link, a typed address). Moving around the site, including back to the home
 * address, never shows it again. Without JavaScript it never shows and the page works as before.
 */

/**
 * Runs in <head> before paint: marks <html data-chooser> when a visit starts at the main website's home address.
 * The same pages are also the front pages of each product's own site (ehr., lab., pharmacy., migrate., outreach.) and of
 * the patient app (app., staging.), served there by the edge at "/": the chooser never shows on those hosts, and a visitor
 * coming from any Health ID address is moving around the site, not starting a visit (owner, 2026-12-29).
 */
export const CHOOSER_SCRIPT = `try{var h=location.hostname,d='healthidentitydirectory.com',ours=function(x){return x===d||x.slice(-d.length-1)==='.'+d},main=!ours(h)||h===d||h.indexOf('www.')===0;if(main&&location.pathname==='/'){var r=document.referrer,own=false;try{var rh=r?new URL(r).hostname:'';own=!!rh&&(rh===h||ours(rh))}catch(e){}if(!own){document.documentElement.setAttribute('data-chooser','')}}}catch(e){}`

type Id = (typeof AUDIENCES)[number]['id']
const EASE = 'cubic-bezier(.22,.8,.22,1)'
const GLIDE_MS = 900

function close() {
  document.documentElement.removeAttribute('data-chooser')
  document.getElementById('site-root')?.removeAttribute('inert')
}

/** Waits until the audience bar's link for `id` is on the page and current, up to two seconds. */
function barLink(id: Id): Promise<HTMLElement | null> {
  return new Promise(resolve => {
    const started = performance.now()
    const look = () => {
      const link = document.querySelector<HTMLElement>(`.health-audience-link[data-audience="${id}"][data-current="true"]`)
      if (link) resolve(link)
      else if (performance.now() - started > 2000) resolve(null)
      else requestAnimationFrame(look)
    }
    look()
  })
}

/** The transform that moves and scales `from` onto `to`, both measured on screen. */
function onto(from: DOMRect, to: DOMRect, by: 'width' | 'height') {
  const scale = by === 'width' ? to.width / from.width : to.height / from.height
  const x = to.left + to.width / 2 - (from.left + from.width / 2)
  const y = to.top + to.height / 2 - (from.top + from.height / 2)
  return `translate(${x}px, ${y}px) scale(${scale})`
}

export function AudienceChooser() {
  const router = useRouter()
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<Id | null>(null)
  const root = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!document.documentElement.hasAttribute('data-chooser')) return
    setOpen(true)
    document.getElementById('site-root')?.setAttribute('inert', '')
    root.current?.focus({ preventScroll: true })
  }, [])

  // Leaving the home address another way (Back, a link) closes it.
  useEffect(() => { if (open && !picked && pathname !== '/') { close(); setOpen(false) } }, [open, picked, pathname])

  async function choose(event: MouseEvent<HTMLAnchorElement>, id: Id, href: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    if (picked) return
    setPicked(id)
    window.scrollTo(0, 0)
    if (id !== 'provider') router.push(href)
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const link = await barLink(id)
    const half = root.current?.querySelector<HTMLElement>(`[data-half="${id}"]`)
    const art = half?.querySelector<HTMLElement>('[data-glide="art"]')
    const words = half?.querySelector<HTMLElement>('[data-glide="words"]')
    const targetArt = link?.querySelector<HTMLElement>('.health-audience-art')
    const targetWords = link?.querySelector<HTMLElement>('[data-audience-words]')
    if (reduce || !root.current || !art || !words || !link || !targetArt || !targetWords) {
      close(); setOpen(false); return
    }
    // The bar's own copy waits, hidden, while the moving one lands on it.
    link.style.visibility = 'hidden'
    const timing = { duration: GLIDE_MS, easing: EASE, fill: 'forwards' as const }
    const motions = [
      art.animate([{ transform: 'none' }, { transform: onto(art.getBoundingClientRect(), targetArt.getBoundingClientRect(), 'width') }], timing),
      words.animate([{ transform: 'none' }, { transform: onto(words.getBoundingClientRect(), targetWords.getBoundingClientRect(), 'height') }], timing),
    ]
    root.current.querySelector<HTMLElement>('[data-chooser-ground]')?.animate([{ opacity: 1 }, { opacity: 0 }],
      { duration: GLIDE_MS * .8, delay: GLIDE_MS * .15, easing: 'ease-out', fill: 'forwards' })
    root.current.querySelectorAll<HTMLElement>('[data-fade]').forEach(element =>
      element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-out', fill: 'forwards' }))
    await Promise.all(motions.map(motion => motion.finished.catch(() => undefined)))
    link.style.visibility = ''
    close()
    setOpen(false)
  }

  return <div ref={root} tabIndex={-1} className="audience-chooser" role="dialog" aria-modal="true" aria-labelledby="audience-chooser-title"
    data-picked={picked ?? undefined}>
    <div className="audience-chooser-ground" data-chooser-ground aria-hidden="true" />
    <h1 id="audience-chooser-title" className="sr-only">{AUDIENCE_CHOOSER.title}</h1>
    {AUDIENCES.map(audience => {
      const fades = picked !== null && picked !== audience.id
      return <a key={audience.id} href={audience.href} className="audience-chooser-half" data-half={audience.id}
        data-fade={fades || undefined} onClick={event => void choose(event, audience.id, audience.href)}>
        <img data-glide="art" className="audience-chooser-art" src={audience.chooserImage} alt="" width={168} height={168} />
        <span className="audience-chooser-text">
          <span data-glide="words" className="audience-chooser-words">{audience.label}</span>
          <span className="audience-chooser-line" data-fade={picked ? true : undefined}>{audience.line}</span>
        </span>
      </a>
    })}
  </div>
}
