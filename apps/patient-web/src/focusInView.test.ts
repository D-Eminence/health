import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepFocusInView } from './focusInView'

describe('the focus comes into view', () => {
  const order: string[] = []
  const focused = vi.fn(function (this: HTMLElement, options?: FocusOptions) { order.push(`focus ${this.id}${options ? ` ${JSON.stringify(options)}` : ''}`); own.call(this) })
  const own = HTMLElement.prototype.focus
  let stop: () => void
  beforeEach(() => {
    order.length = 0
    document.body.innerHTML = '<h1 id="title" tabindex="-1">Saved</h1>'
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, get: () => { order.push('layout'); return 900 } })
    HTMLElement.prototype.focus = focused
    stop = keepFocusInView(window)
  })
  afterEach(() => {
    stop()
    HTMLElement.prototype.focus = own
    Reflect.deleteProperty(document.documentElement, 'scrollHeight')
    document.body.innerHTML = ''
  })
  const title = () => document.getElementById('title')!

  it('settles the new layout before the focus moves, never after', () => {
    title().focus()
    expect(order).toEqual(['layout', 'focus title'])
  })

  it('hands on what the call asked for', () => {
    title().focus({ focusVisible: true } as FocusOptions)
    expect(order).toEqual(['layout', 'focus title {"focusVisible":true}'])
  })

  it('leaves a call alone that asks for no scrolling', () => {
    title().focus({ preventScroll: true })
    expect(order).toEqual(['focus title {"preventScroll":true}'])
  })

  describe('once it has moved', () => {
    const intoView = vi.fn()
    const at = (top: number, height: number) => { title().getBoundingClientRect = () => new DOMRect(0, top, 300, height) }
    beforeEach(() => { intoView.mockClear(); title().scrollIntoView = intoView })

    it.each([['above', -514, 30], ['just above', -30, 30], ['below', 900, 30], ['just below', window.innerHeight, 30]])('brings what is still %s the screen to its middle', (_where, top, height) => {
      intoView.mockImplementation(() => order.push('into view'))
      at(top, height); title().focus()
      expect(order).toEqual(['layout', 'focus title', 'into view'])
      expect(intoView).toHaveBeenCalledWith({ block: 'center' })
    })

    it.each([['in view', 300, 30], ['partly in view at the top', -29, 30], ['partly in view at the bottom', window.innerHeight - 1, 30], ['not shown', -514, 0]])('leaves the screen where it is for what is %s', (_what, top, height) => {
      at(top, height); title().focus()
      expect(intoView).not.toHaveBeenCalled()
    })

    it('leaves the screen where it is for what has the focus already: the person may have scrolled on since', () => {
      at(300, 30); title().focus()
      at(-514, 30); title().focus()
      expect(intoView).not.toHaveBeenCalled()
      title().blur(); title().focus()
      expect(intoView).toHaveBeenCalledTimes(1)
    })

    it('leaves the screen where it is for what doesn’t take the focus', () => {
      title().removeAttribute('tabindex'); at(-514, 30); title().focus()
      expect([intoView.mock.calls.length, document.activeElement]).toEqual([0, document.body])
    })

    it('leaves the screen where it is where the call asks for that', () => {
      at(-514, 30); title().focus({ preventScroll: true })
      expect(intoView).not.toHaveBeenCalled()
    })
  })

  it('stops when asked', () => {
    stop()
    title().focus()
    expect(order).toEqual(['focus title'])
    expect(HTMLElement.prototype.focus).toBe(focused)
  })

  it('main.tsx starts it before the first page is drawn', () => {
    const main = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'main.tsx'), 'utf8')
    expect(main.indexOf('keepFocusInView(window)')).toBeGreaterThan(0)
    expect(main.indexOf('keepFocusInView(window)')).toBeLessThan(main.indexOf('createRoot(container'))
  })
})
