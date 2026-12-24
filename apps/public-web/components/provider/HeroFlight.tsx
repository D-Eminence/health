'use client'

import { useEffect, useRef } from 'react'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { PROVIDER_HERO, PROVIDER_MONITOR } from '@/content/provider'
import { ROUTES } from '@/content/site'
import Image from 'next/image'
import { Mesh } from './Scenes'

/**
 * The providers hero (owner, 2026-12-23), in Health ID colours on white: the promise, two actions,
 * and our real dashboard in its blue mesh panel that, as the visitor scrolls, shrinks, tilts and flies down into a desktop
 * monitor at the side of the next section, then scrolls on with it as one object.
 *
 * One dashboard element is used throughout. It is laid out once at 1380 × 862.5 and placed with a
 * single matrix3d: its four corners travel from the hero's slot to the four measured corners of the
 * monitor's screen. Progress comes straight from the scroll position (so it reverses), only
 * transform and opacity change, and everything is measured again on resize. With reduced motion
 * the dashboard is shown already inside the monitor.
 */

const W = 1380
const H = 862.5
/** How far the visitor scrolls for the whole flight, in pixels. */
const FLIGHT = 1200
const FLIGHT_PHONE = 760
/** Size along the flight (owner's brief): 100% → 77% → 58% → 40% → 31%; corners move by the matching share. */
const SIZE_STOPS: readonly [number, number][] = [[0, 1], [1 / 3, 0.77], [0.5, 0.58], [2 / 3, 0.4], [1, 0.31]]

type Point = readonly [number, number]

function sizeAt(p: number) {
  for (let i = 1; i < SIZE_STOPS.length; i++) {
    const [p1, s1] = SIZE_STOPS[i]!
    const [p0, s0] = SIZE_STOPS[i - 1]!
    if (p <= p1) return s0 + ((p - p0) / (p1 - p0)) * (s1 - s0)
  }
  return SIZE_STOPS[SIZE_STOPS.length - 1]![1]
}

/** The projective map that sends the unit square to four points (Heckbert's square-to-quad). */
function squareToQuad([x0, y0]: Point, [x1, y1]: Point, [x2, y2]: Point, [x3, y3]: Point) {
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3
  let g = 0, h = 0
  if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) {
    const det = dx1 * dy2 - dx2 * dy1
    g = (sx * dy2 - dx2 * sy) / det
    h = (dx1 * sy - sx * dy1) / det
  }
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1] as const
}

/** matrix3d that puts a W × H element (origin top left) onto the quad tl, tr, br, bl. */
function quadMatrix(tl: Point, tr: Point, br: Point, bl: Point) {
  const [a, b, c, d, e, f, g, h, i] = squareToQuad(tl, tr, br, bl)
  // Scale the unit square up to the element's own size first.
  const m = [a / W, d / W, 0, g / W, b / H, e / H, 0, h / H, 0, 0, 1, 0, c, f, 0, i]
  return `matrix3d(${m.map(v => +v.toFixed(8)).join(',')})`
}

const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
const clamp = (v: number) => Math.min(1, Math.max(0, v))

export function HeroFlight() {
  const stage = useRef<HTMLDivElement | null>(null)
  const slot = useRef<HTMLDivElement | null>(null)
  const board = useRef<HTMLDivElement | null>(null)
  const screen = useRef<HTMLDivElement | null>(null)
  const frame = useRef<HTMLDivElement | null>(null)
  const copy = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const root = stage.current, hole = slot.current, el = board.current, glass = screen.current, monitor = frame.current, text = copy.current
    if (!root || !hole || !el || !glass || !monitor || !text) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let start: Point[] = [], end: Point[] = [], flight = FLIGHT, raf = 0, cut = 0

    const measure = () => {
      const base = root.getBoundingClientRect()
      const at = (x: number, y: number): Point => [x - base.left, y - base.top]
      const s = hole.getBoundingClientRect()
      start = [at(s.left, s.top), at(s.right, s.top), at(s.right, s.bottom), at(s.left, s.bottom)]
      // At the start the dashboard is cut by the mesh panel's foot, as it always was; in its own pixels.
      const panel = hole.parentElement!.getBoundingClientRect()
      cut = Math.max(0, (s.bottom - panel.bottom) / (s.width / W))
      // The screen's corners, as projected by its 3D tilt: one marker sits in each corner.
      end = Array.from(glass.querySelectorAll<HTMLElement>('[data-corner]')).map(marker => {
        const r = marker.getBoundingClientRect()
        return at(r.left + r.width / 2, r.top + r.height / 2)
      })
      // The flight ends as the monitor's screen reaches the middle of the window, about 1200px on a laptop;
      // kept between a phone's shorter run and a little over the brief's length on tall screens.
      const screenMiddle = (end[0]![1] + end[2]![1]) / 2 + base.top + window.scrollY
      const fit = screenMiddle - window.innerHeight / 2
      flight = Math.min(FLIGHT * 1.25, Math.max(window.innerWidth < 768 ? FLIGHT_PHONE * 0.6 : FLIGHT * 0.6, fit))
    }

    const paint = () => {
      raf = 0
      if (start.length !== 4 || end.length !== 4) return
      // The hero opens the page, so the flight runs over the first pixels of scrolling.
      const scrolled = window.scrollY
      const p = reduced.matches ? 1 : clamp(scrolled / flight)
      // Corners travel by the share that gives the brief's size at this point of the flight.
      const t = (1 - sizeAt(p)) / (1 - SIZE_STOPS[SIZE_STOPS.length - 1]![1])
      const ease = t * t * (3 - 2 * t) * 0.35 + t * 0.65
      const q = [0, 1, 2, 3].map(i => lerp(start[i]!, end[i]!, ease)) as [Point, Point, Point, Point]
      el.style.transform = quadMatrix(...q)
      // The cut opens over the first part of the flight, so the dashboard lifts whole out of its panel.
      const open = 1 - clamp(p / 0.14)
      el.style.clipPath = open > 0 ? `inset(0 0 ${(cut * open).toFixed(1)}px 0)` : 'none'
      // The monitor gathers round it from two thirds of the way (800 → 960 px), the words from 800 to 1200 px.
      monitor.style.opacity = String(clamp((p - 2 / 3) / (0.8 - 2 / 3)))
      text.style.setProperty('--reveal', String(clamp((p - 2 / 3) / (1 / 3))))
      el.dataset.landed = p >= 1 ? 'true' : 'false'
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(paint) }
    const remeasure = () => { measure(); schedule() }

    remeasure()
    const fonts = document.fonts?.ready.then(remeasure)
    void fonts
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', remeasure)
    reduced.addEventListener?.('change', remeasure)
    const observer = new ResizeObserver(remeasure)
    observer.observe(root)
    return () => {
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', remeasure)
      reduced.removeEventListener?.('change', remeasure)
      observer.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  return (
    <div ref={stage} className="fly-stage">
      <section className="fly-hero" aria-labelledby="hero-title">
        <div className="fly-hero-copy">
          <h1 id="hero-title" className="fly-title">{PROVIDER_HERO.headline} <span className="text-metal">{PROVIDER_HERO.headlineAccent}</span></h1>
          <p className="fly-lede">{PROVIDER_HERO.lede}</p>
          <div className="button-pair">
            <HeroDemoButton href="#demo" variant="secondary">{PROVIDER_HERO.secondary}</HeroDemoButton>
            <HeroDemoButton href={ROUTES.providerApplication}>{PROVIDER_HERO.primary}</HeroDemoButton>
          </div>
        </div>
        {/* The blue mesh panel the dashboard has always sat in (owner, 2026-12-23); the dashboard starts at its top,
            cut by the panel's foot, and lifts out of it as the page scrolls. */}
        <Mesh variant={1} className="fly-mesh">
          <div ref={slot} className="fly-slot" aria-hidden="true" />
        </Mesh>
      </section>

      <section className="fly-landing" aria-labelledby="landing-title">
        <div ref={copy} className="fly-landing-grid">
          <div className="fly-landing-copy">
            <h2 id="landing-title" className="fly-landing-title">{PROVIDER_MONITOR.title}</h2>
            <p className="fly-landing-text">{PROVIDER_MONITOR.text}</p>
            <a className="fly-landing-link" href="#products">{PROVIDER_MONITOR.link}</a>
          </div>
          {/* A Studio Display on a shelf (owner's mockup, 2026-12-24), set to the side. The four markers sit on the
              photo's screen corners, so the dashboard lands exactly in the glass. */}
          <div ref={frame} className="fly-monitor">
            <Image src="/brand/studio-display.webp" alt="" width={1600} height={1108} sizes="(max-width: 1023px) 100vw, 60vw" className="fly-monitor-photo" />
            <div ref={screen} className="fly-screen" aria-hidden="true">
              <i data-corner="tl" /><i data-corner="tr" /><i data-corner="br" /><i data-corner="bl" />
            </div>
          </div>
        </div>
      </section>

      {/* Our real dashboard: the EHR home of the demo hospital (sample data). */}
      <div ref={board} className="fly-board">
        <Image src="/brand/snippets/dash-home.webp" alt="The Health ID EHR home for a demo hospital: lab tests, prescriptions to dispense and work that needs attention, sample data" width={2160} height={1350} sizes="1380px" priority className="fly-board-image" />
      </div>
    </div>
  )
}
