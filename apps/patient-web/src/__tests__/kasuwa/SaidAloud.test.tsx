import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '../../kasuwa/interactive'
import { ConfirmSheet, PageState, Step } from '../../kasuwa/parts'
import { ToastProvider, useToast } from '../../kasuwa/toast'

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('what a screen reader says as a dialog opens', () => {
  it('is its title, what it acts on, what will happen and how to undo it, before the first button', () => {
    render(<ConfirmSheet open onClose={vi.fn()} title="Cancel the request" subject={<p>Patient One</p>} effect="The two tests are not done." undo="This can’t be undone." confirmLabel="Cancel the request" closeLabel="Keep it" onConfirm={vi.fn()}>
      <label>Why <input /></label>
    </ConfirmSheet>)
    expect(screen.getByRole('dialog', { name: 'Cancel the request', description: 'Patient One The two tests are not done. This can’t be undone.' })).toBeTruthy()
  })

  it('leaves out what isn’t there', () => {
    render(<ConfirmSheet open onClose={vi.fn()} title="Close" effect="The form closes." confirmLabel="Close it" onConfirm={vi.fn()} />)
    expect(screen.getByRole('dialog', { name: 'Close', description: 'The form closes.' })).toBeTruthy()
  })

  it('is the title and the line under it, also where the title is more than words', () => {
    render(<Modal open onClose={vi.fn()} title={<>Enter your <b>PIN</b></>} description="Four to six digits." />)
    expect(screen.getByRole('dialog', { name: 'Enter your PIN', description: 'Four to six digits.' })).toBeTruthy()
  })
})

describe('a notice', () => {
  function Page() { const toast = useToast(); return <button type="button" onClick={() => { toast.error('Couldn’t save. Try again.') }}>Save</button> }
  const press = () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) }

  it('said again is a new one for a screen reader, and still one on the screen', () => {
    render(<ToastProvider><Page /></ToastProvider>)
    press(); const first = screen.getByText('Couldn’t save. Try again.')
    press(); const again = screen.getByText('Couldn’t save. Try again.')
    expect(again).not.toBe(first)
  })

  it('stays while the keyboard is in it', () => {
    vi.useFakeTimers()
    render(<ToastProvider><Page /></ToastProvider>)
    press(); const close = screen.getByRole('button', { name: /Dismiss|Close/ })
    act(() => { close.focus(); vi.advanceTimersByTime(60_000) })
    expect(screen.getByText('Couldn’t save. Try again.')).toBeTruthy()
    act(() => { close.blur(); vi.advanceTimersByTime(60_000) })
    expect(screen.queryByText('Couldn’t save. Try again.')).toBeNull()
  })
})

describe('going offline and back online', () => {
  const go = (to: 'offline' | 'online') => act(() => { window.dispatchEvent(new Event(to)) })

  it('is said, unless the pages say it themselves', () => {
    const { rerender } = render(<ToastProvider>A page</ToastProvider>)
    go('offline')
    expect(screen.getByText('You’re offline')).toBeTruthy()
    go('online')
    expect(screen.queryByText('You’re offline')).toBeNull()
    expect(screen.getByText('Back online')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    rerender(<ToastProvider connection={false}>A page</ToastProvider>)
    go('offline'); go('online')
    expect(screen.queryByText(/offline|online/)).toBeNull()
  })
})

describe('what a search or a tab found', () => {
  const list = (asked: string, words: string | null, patch: Partial<Parameters<typeof PageState>[0]> = {}) =>
    <PageState loading={words === null} error={null} hasData={words !== null} what="the sales" empty={null} found={{ asked, words }} {...patch}><ul /></PageState>
  const line = () => screen.getByRole('status', { hidden: false })
  const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  beforeEach(() => { vi.useFakeTimers() })

  it('is not said as the page opens, nor as the same list is read again', () => {
    const { rerender } = render(list('all:', '3 sales'))
    wait(5000)
    expect(line().textContent).toBe('')
    rerender(list('all:', '4 sales'))
    wait(5000)
    expect(line().textContent).toBe('')
  })

  it('is said once the typing stops and it is read: never for each letter', () => {
    const { rerender } = render(list('all:', '3 sales'))
    const same = line()
    rerender(list('all:a', '2 sales')); wait(300)
    rerender(list('all:ad', null)); wait(2000)
    expect(same.textContent).toBe('')
    rerender(list('all:ad', '1 sale')); wait(500)
    expect(same.textContent).toBe('')
    wait(200)
    expect(line()).toBe(same)
    expect(same.textContent).toBe('1 sale')
    rerender(list('all:ada', '1 sale'))
    expect(same.textContent).toBe('')
    wait(700)
    expect(same.textContent).toBe('1 sale')
  })

  it('says the empty words where nothing was found, and leaves a failure to its own alert', () => {
    const { rerender } = render(list('all:', '3 sales'))
    rerender(list('all:z', '0 sales', { empty: { title: 'No sale matches that' } })); wait(700)
    expect(line().textContent).toBe('No sale matches that')
    rerender(list('all:zz', null, { loading: false, error: 'Check your connection.' })); wait(700)
    expect(line().textContent).toBe('')
    expect(screen.getByRole('alert').textContent).toContain('Check your connection.')
  })

  it('has no line on a list without a search', () => {
    render(list('', null, { found: undefined, loading: false, hasData: true }))
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('a form’s step', () => {
  it('is a heading of the level its page needs: straight under the title, the second', () => {
    render(<><Step n={1} title="Bank">1</Step><Step as="h2" n={2} title="Tills">2</Step></>)
    expect(screen.getByRole('heading', { level: 3, name: 'Bank' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Tills' })).toBeTruthy()
  })
})
