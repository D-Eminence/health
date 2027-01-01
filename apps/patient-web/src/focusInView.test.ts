import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepFocusInView } from './focusInView'

describe('the focus comes into view', () => {
  const order: string[] = []
  const focused = vi.fn(function (this: HTMLElement, options?: FocusOptions) { order.push(`focus ${this.id}${options ? ` ${JSON.stringify(options)}` : ''}`) })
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
