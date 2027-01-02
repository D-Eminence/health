import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepFocusUncovered } from './focusUncovered'

/* jsdom lays nothing out: each thing has its place written on it (data-top, data-height), on a screen 800 px high, and what
   scrolls moves everything that isn't held. */

const SCREEN = 800
let scrolled = 0
let stop: () => void

const place = (element: Element) => {
  const held = element.closest('[data-held]')
  const own = element.closest<HTMLElement>('[data-top]')
  const top = Number(own?.dataset.top ?? 0) - (held ? 0 : scrolled), height = Number(own?.dataset.height ?? 0)
  return { top, height, bottom: top + height, left: 10, right: 310, width: 300, x: 10, y: top, toJSON: () => '' } satisfies DOMRect
}
const at = (x: number, y: number) => Array.from(document.querySelectorAll('[data-top]')).reverse()
  .sort((one, other) => Number(other.closest('[data-held]') !== null) - Number(one.closest('[data-held]') !== null))
  .find(element => { const { top, bottom } = place(element); return y >= top && y < bottom }) ?? document.documentElement

/** A page with the patient's name held at the top (0 to 100) and Save held at the foot (700 to 800). */
const page = (top: number, height = 50, what = '<textarea data-top="TOP" data-height="HEIGHT"></textarea>', bars = { head: 100, foot: 700 }) => {
  document.body.innerHTML = `
    <section data-held style="position: sticky" data-top="0" data-height="${bars.head}"><p>Patient One</p></section>
    ${what.replace('TOP', String(top)).replace('HEIGHT', String(height))}
    <div data-held style="position: sticky" data-top="${bars.foot}" data-height="${SCREEN - bars.foot}"><button type="button">Save</button></div>`
  return document.querySelector<HTMLElement>('textarea, [data-top]:not([data-held])')!
}
const focus = (element: HTMLElement) => { element.focus(); vi.advanceTimersByTime(400) }
const press = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
const tap = () => document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  scrolled = 0
  vi.stubGlobal('innerHeight', SCREEN)
  vi.stubGlobal('innerWidth', 320)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return place(this) })
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: at })
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: document.documentElement })
  Object.defineProperty(Element.prototype, 'scrollBy', { configurable: true, value: vi.fn((how: ScrollToOptions) => { scrolled += how.top ?? 0 }) })
  stop = keepFocusUncovered(window)
  press()
})
afterEach(() => { stop(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = '' })

describe('what has the keyboard isn\u2019t left under a held bar', () => {
  it('comes up from under the bar at the foot, with a little room', () => {
    const box = page(720); focus(box)
    expect(place(box).bottom).toBe(692)
  })

  it('comes down from under the bar at the top', () => {
    const box = page(30); focus(box)
    expect(place(box).top).toBe(108)
  })

  it.each([[300], [108], [642]])('stays where it is when all of it is seen (at %i)', top => {
    focus(page(top))
    expect(scrolled).toBe(0)
  })

  it('shows all of a box that is only half under the bar', () => {
    const box = page(680); focus(box)
    expect(place(box).bottom).toBe(692)
  })

  it('shows all of a box that goes past the end of the screen where no bar is held', () => {
    const box = page(740, 90, undefined, { head: 0, foot: SCREEN }); focus(box)
    expect(place(box).bottom).toBe(792)
  })

  it('shows the beginning of a box that is taller than the room between the bars', () => {
    const box = page(690, 640); focus(box)
    expect(place(box).top).toBe(108)
  })

  it('lets a region taller than the screen be', () => {
    focus(page(60, 2000, '<div tabindex="-1" data-top="TOP" data-height="HEIGHT"></div>'))
    expect(scrolled).toBe(0)
  })

  it('lets what is inside the bar be', () => {
    page(300); focus(document.querySelector<HTMLElement>('button')!)
    expect(scrolled).toBe(0)
  })

  it('lets a message be that goes by itself', () => {
    const box = page(720)
    document.querySelectorAll('[data-held]')[1]!.setAttribute('data-notice', ''); focus(box)
    expect(scrolled).toBe(0)
  })

  it('does nothing once the keyboard has gone on', () => {
    const box = page(720); box.focus(); box.blur(); vi.advanceTimersByTime(400)
    expect(scrolled).toBe(0)
  })

  it('after a tap, moves a box to type in, and never what was tapped otherwise', () => {
    tap(); const box = page(720); focus(box)
    expect(place(box).bottom).toBe(692)
    scrolled = 0
    tap(); focus(page(720, 50, '<button type="button" data-top="TOP" data-height="HEIGHT">Choose</button>'))
    expect(scrolled).toBe(0)
  })
})
