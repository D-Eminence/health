import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '../../kasuwa/interactive'
import { ConfirmSheet } from '../../kasuwa/parts'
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
