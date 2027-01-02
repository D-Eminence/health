import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useNotPrinted } from '../../print/notPrinted'

/** The line beside a Print button that says its paper wasn't printed. */
type Hook = ReturnType<typeof useNotPrinted>
function shown() {
  const hook: { now: Hook } = { now: undefined as unknown as Hook }
  function Page() { hook.now = useNotPrinted(); return <>{hook.now.notPrinted}</> }
  render(<Page />)
  return { tell: (onLost?: () => void) => { let lost!: ReturnType<Hook['tell']>; act(() => { lost = hook.now.tell(onLost) }); return (what: Parameters<typeof lost>[0]) => act(() => { lost(what) }) } }
}
const line = () => screen.getByRole('status')

describe('a paper that wasn’t printed', () => {
  it('is said where the browser refused it, and where its tab was closed before it was ready', () => {
    const { tell } = shown()
    const empty = line()
    expect([empty.textContent, empty.className]).toEqual(['', 'sr-only'])
    tell()('refused')
    expect(line().textContent).toBe('Not printed. Print it again.')
    // The same line, so a screen reader reads out what changed in it; and it stays off the paper.
    expect(line()).toBe(empty)
    expect(line().className).toContain('print:hidden')
    tell()('closed')
    expect(line().textContent).toBe('Not printed: its tab was closed before the paper was ready. Print it again.')
  })

  it('is not said where the page prints itself after all, and goes with the next press', () => {
    const { tell } = shown()
    const onLost = vi.fn()
    tell(onLost)('page')
    expect([line().textContent, onLost.mock.calls.length]).toEqual(['', 0])
    tell(onLost)('refused')
    expect([line().textContent, onLost.mock.calls.length]).toEqual(['Not printed. Print it again.', 1])
    tell()
    expect(line().textContent).toBe('')
  })

  it('is not said of an earlier press once there is a later one', () => {
    const { tell } = shown()
    const onLost = vi.fn()
    const earlier = tell(onLost)
    tell()
    earlier('refused')
    expect([line().textContent, onLost.mock.calls.length]).toEqual(['', 0])
  })
})
