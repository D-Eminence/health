import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepFocusUncovered } from './focusUncovered'

/* jsdom lays nothing out: each thing has its place written on it (data-top, data-height), on a screen 800 px high, and what
   scrolls (the page, or what has data-scrolls) moves everything in it that isn't held. */

const SCREEN = 800
let scrolled = 0
let stop: () => void

const isHeld = (element: Element) => element.matches('[data-scrolls]') || element.closest('[data-held],[data-scrolls]')?.matches('[data-held]') === true
const place = (element: Element) => {
  const own = element.closest<HTMLElement>('[data-top]')
  const top = Number(own?.dataset.top ?? 0) - (isHeld(element) ? 0 : scrolled), height = Number(own?.dataset.height ?? 0)
  return { top, height, bottom: top + height, left: 10, right: 310, width: 300, x: 10, y: top, toJSON: () => '' } satisfies DOMRect
}
const at = (x: number, y: number) => x < 0 || x >= innerWidth || y < 0 || y >= SCREEN ? null : Array.from(document.querySelectorAll('[data-top]')).reverse()
  .sort((one, other) => Number(other.closest('[data-held]') !== null) - Number(one.closest('[data-held]') !== null))
  .find(element => { const { top, bottom } = place(element); return y >= top && y < bottom }) ?? document.documentElement

const BOX = '<textarea data-top="TOP" data-height="HEIGHT"></textarea>'
const put = (html: string, top: number, height = 50) => {
  document.body.innerHTML = html.replace('TOP', String(top)).replace('HEIGHT', String(height))
  return document.querySelector<HTMLElement>('textarea, select, input, [tabindex], button[data-top]')!
}
/** A page with the patient's name held at the top (0 to 100) and Save held at the foot (700 to 800). */
const page = (top: number, height = 50, what = BOX, bars = { head: 100, foot: 700 }) => put(`
  <section data-held style="position: sticky" data-top="0" data-height="${bars.head}"><p>Patient One</p></section>
  ${what}
  <div data-held style="position: fixed" data-top="${bars.foot}" data-height="${SCREEN - bars.foot}"><button type="button">Save</button></div>`, top, height)
/** A drawer: its title to 450, and its own body from there to 750. */
const drawer = (top: number, name = '') => put(`<div style="position: fixed"><h2 data-held data-top="100" data-height="350">Record vitals</h2>
  <div data-scrolls style="overflow-y: auto" data-top="450" data-height="300">${name}${BOX}</div></div>`, top)

const focus = (element: HTMLElement) => { element.focus(); vi.advanceTimersByTime(400) }
const again = (element: HTMLElement) => { element.blur(); focus(element) }
const key = (on: EventTarget = document) => on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
const press = (pointerType: 'touch' | 'mouse', on: EventTarget = document) => on.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  scrolled = 0
  vi.stubGlobal('innerHeight', SCREEN)
  vi.stubGlobal('innerWidth', 320)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return place(this) })
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return this.matches('[data-scrolls],[data-cuts]') ? 2000 : 0 })
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => scrolled)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: at })
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: document.documentElement })
  // At once, or the next look would find it on its way; and only what there is to scroll.
  const scroll = (to: (top: number) => number) => function (this: Element, how: ScrollToOptions) {
    if (how.behavior === 'instant' && this === (document.querySelector('[data-scrolls]') ?? document.documentElement)) scrolled = to(how.top ?? 0)
  }
  Object.defineProperty(Element.prototype, 'scrollBy', { configurable: true, value: scroll(top => scrolled + top) })
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, value: scroll(top => top) })
  stop = keepFocusUncovered(window)
  key()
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

  it.each([[-0.6], [750.6]])('lets a part of a pixel be (at %d)', top => {
    focus(page(top, 50, undefined, { head: 0, foot: SCREEN }))
    expect(scrolled).toBe(0)
  })

  it.each([[690], [30]])('shows the beginning of a box that is taller than the room between the bars, at the first look (at %i)', top => {
    const box = page(top, 640); box.focus(); vi.advanceTimersByTime(40)
    expect(place(box).top).toBe(108)
  })

  it('comes out from under two bars at once, also when it begins above the screen', () => {
    const box = page(-100, 350, `<section data-held style="position: sticky" data-top="100" data-height="80">Visit</section>${BOX}`); box.focus(); vi.advanceTimersByTime(40)
    expect(place(box).top).toBe(188)
  })

  it('looks once more, for a browser that scrolls a moment after the focus', () => {
    const box = page(300); box.focus(); vi.advanceTimersByTime(100); scrolled = -420; vi.advanceTimersByTime(100)
    expect(place(box).bottom).toBe(692)
  })

  it('finds the bar over a control that is wider than the screen', () => {
    vi.stubGlobal('innerWidth', 100)
    const box = page(720); focus(box)
    expect(place(box).bottom).toBe(692)
  })

  // A part that only cuts off what sticks out is no scroller: the page has to move, or the box stays under the bar.
  it('takes a part that only cuts off what sticks out for no scroller', () => {
    const box = put(`
      <section data-held style="position: sticky" data-top="0" data-height="100"><p>Patient One</p></section>
      <div data-cuts style="overflow-y: hidden" data-top="60" data-height="760">${BOX}</div>
      <div data-held style="position: fixed" data-top="700" data-height="100"><button type="button">Save</button></div>`, 720)
    focus(box)
    expect([place(box).bottom, scrolled]).toEqual([692, 78])
  })

  it('lets a region taller than the screen be', () => {
    focus(page(60, 2000, '<div tabindex="-1" data-top="TOP" data-height="HEIGHT"></div>'))
    expect(scrolled).toBe(0)
  })

  it('takes what is held inside the control itself for no bar', () => {
    focus(page(150, 300, '<div tabindex="0" data-top="TOP" data-height="HEIGHT"><p data-held style="position: sticky" data-top="150" data-height="40">Name</p></div>'))
    expect(scrolled).toBe(0)
  })

  it.each([[-200], [900]])('leaves a box that was scrolled away where it is (at %i)', top => {
    focus(page(top))
    expect(scrolled).toBe(0)
  })

  it('doesn\u2019t move the page for a button in the bar itself, which wouldn\u2019t move with it', () => {
    page(300); const save = document.querySelector('button')!
    focus(save)
    expect(scrolled).toBe(0)
    save.dataset.top = '770'; save.dataset.height = '50'; again(save)
    expect(scrolled).toBe(0)
  })

  it('moves a box in a part of the page that can be held, and isn\u2019t now', () => {
    const box = page(720, 50, `<aside style="position: sticky">${BOX}</aside>`); focus(box)
    expect(place(box).bottom).toBe(692)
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
})

describe('in a drawer', () => {
  it.each([['under its title', 430, 458], ['past its end', 720, 692], ['scrolled away, above it', 300, 300]])('scrolls the drawer\u2019s own body for a box %s', (_, top, then) => {
    const box = drawer(top); focus(box)
    expect(place(box).top).toBe(then)
  })

  it('takes the name under a tall title for the bar at the top, low as it is on the screen', () => {
    const box = drawer(500, '<section data-held style="position: sticky" data-top="450" data-height="100">Patient One</section>'); focus(box)
    expect(place(box).top).toBe(558)
  })
})

describe('after a tap or a click', () => {
  it.each([
    ['textarea', BOX, true], ['select', '<select data-top="TOP" data-height="HEIGHT"></select>', true],
    ['tick box', '<input type="checkbox" data-top="TOP" data-height="HEIGHT">', false], ['radio', '<input type="radio" data-top="TOP" data-height="HEIGHT">', false],
    ['button', '<button type="button" data-top="TOP" data-height="HEIGHT">Choose</button>', false],
  ])('a tapped %s: moved only when it is a box to type in or choose from', (_, what, moved) => {
    const control = page(720, 50, what)
    press('touch', control); focus(control)
    expect(scrolled !== 0).toBe(moved)
  })

  it('a key moves everything again, also one that the control keeps to itself', () => {
    const button = page(720, 50, '<button type="button" data-top="TOP" data-height="HEIGHT">Choose</button>')
    for (const kind of ['pointerdown', 'keydown']) button.addEventListener(kind, event => event.stopPropagation())
    press('touch', button); focus(button)
    expect(scrolled).toBe(0)
    key(button); again(button)
    expect(place(button).bottom).toBe(692)
  })

  it('a box stays under the mouse that is pressed in it, and moves when its label was clicked or Tab comes back to it', () => {
    const box = page(680, 50, `<label>History ${BOX}</label>`)
    press('mouse', box); focus(box)
    expect(scrolled).toBe(0)
    key(); again(box)
    expect(place(box).bottom).toBe(692)
    scrolled = 0; press('mouse', box.parentElement!); again(box)
    expect(place(box).bottom).toBe(692)
  })
})

it('nothing moves when somebody comes back to the window, and everything does from then on', () => {
  const told = (box: HTMLElement) => { box.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); vi.advanceTimersByTime(400) }
  const box = page(300); focus(box)
  // They read on, leave, and come back: the browser tells of the same focus again.
  scrolled = -380; window.dispatchEvent(new Event('blur')); told(box)
  expect(place(box).top).toBe(680)
  told(box)
  expect(place(box).bottom).toBe(692)
  // A browser that doesn't tell of it: the next key or tap is the person's own.
  for (const act of [() => key(), () => press('touch', box)]) {
    scrolled = -380; window.dispatchEvent(new Event('blur')); act(); told(box)
    expect(place(box).bottom).toBe(692)
  }
})

it('main.tsx starts it before the first page is drawn', () => {
  const main = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'main.tsx'), 'utf8')
  expect(main.indexOf('keepFocusUncovered(window)')).toBeGreaterThan(0)
  expect(main.indexOf('keepFocusUncovered(window)')).toBeLessThan(main.indexOf('createRoot(container'))
})
