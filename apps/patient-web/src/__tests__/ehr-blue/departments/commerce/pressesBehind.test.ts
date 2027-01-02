import { afterEach, expect, it, vi } from 'vitest'
import { ignorePressesBehind } from '../../../../ehr-blue/departments/commerce/pressesBehind'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const press = () => {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
  document.body.dispatchEvent(event)
  return event.defaultPrevented
}

it('holds presses for half a second, then lets them through', () => {
  vi.useFakeTimers()
  ignorePressesBehind()
  expect(press()).toBe(true)
  vi.advanceTimersByTime(500)
  expect(press()).toBe(false)
})

it('ends quietly where the page it was for is gone', () => {
  vi.useFakeTimers()
  ignorePressesBehind()
  vi.stubGlobal('removeEventListener', undefined)
  expect(() => vi.advanceTimersByTime(500)).not.toThrow()
  expect(press()).toBe(false)
})
