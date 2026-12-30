import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { keepTypedNumbers } from './numberBoxes'

describe('a number box keeps what was typed', () => {
  let stop: () => void
  let number: HTMLInputElement
  let text: HTMLInputElement
  beforeEach(() => {
    document.body.innerHTML = '<input id="n" type="number" value="63"><input id="t" type="text" value="63">'
    number = document.getElementById('n') as HTMLInputElement
    text = document.getElementById('t') as HTMLInputElement
    stop = keepTypedNumbers(window)
  })
  afterEach(() => { stop(); document.body.innerHTML = '' })

  const wheel = (on: Element) => on.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }))
  /** Whether the browser may still do its own thing with the key. */
  const key = (on: Element, name: string) => on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))

  it('the wheel over the box leaves it, and the page still scrolls', () => {
    number.focus()
    expect(wheel(number)).toBe(true)
    expect(document.activeElement).not.toBe(number)
    expect(number.value).toBe('63')
  })

  it('the wheel elsewhere, or over a text box, moves nothing', () => {
    number.focus()
    wheel(document.body)
    expect(document.activeElement).toBe(number)
    text.focus()
    wheel(text)
    expect(document.activeElement).toBe(text)
  })

  it('the up and down keys do nothing in it; every other key, and a text box, work as before', () => {
    expect(key(number, 'ArrowUp')).toBe(false)
    expect(key(number, 'ArrowDown')).toBe(false)
    for (const name of ['ArrowLeft', 'ArrowRight', 'Tab', 'Enter', '7', 'Backspace']) expect(key(number, name)).toBe(true)
    expect(key(text, 'ArrowDown')).toBe(true)
  })

  it('stops when asked', () => {
    stop()
    expect(key(number, 'ArrowDown')).toBe(true)
  })
})
