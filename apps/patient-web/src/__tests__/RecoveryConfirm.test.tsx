import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import { Recovery } from '../routes/Recovery'
import { enterCode } from './codeBoxes'
import { described } from './portalHarness'

/**
 * hid-1.0's reset asked for the new password twice (PatientAuth.tsx 523-526, 774-777). Since the review of 2026-10-31
 * it is typed once, with Show to check it, and no second field to match. Nothing is sent until it is at least 8
 * characters; the field says why, and takes focus.
 */
const api = vi.hoisted(() => ({ recoveryStart: vi.fn(), recoveryVerify: vi.fn(), recoveryComplete: vi.fn() }))
vi.mock('../session', () => ({ useSession: () => ({ api }) }))
vi.mock('../Turnstile', () => ({
  Turnstile: ({ onTokenChange }: { onTokenChange: (token: string | null) => void }) =>
    <button type="button" onClick={() => onTokenChange('turnstile-token')}>Complete check</button>,
}))
afterEach(() => { vi.clearAllMocks() })

async function toPassword() {
  api.recoveryStart.mockResolvedValue({ accepted: true, challengeId: 'challenge-1', resendAfterSeconds: 60 })
  api.recoveryVerify.mockResolvedValue({ verified: true, challengeId: 'challenge-1', verificationToken: 'token-1' })
  render(<MemoryRouter><Recovery /></MemoryRouter>)
  fireEvent.change(screen.getByLabelText('Email, phone or Health ID'), { target: { value: 'ada@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Complete check' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send code' })) })
  await enterCode(await screen.findByLabelText('Code'), '123456')
  return screen.findByLabelText('New password') as Promise<HTMLInputElement>
}
const reset = () => screen.getByRole('button', { name: 'Reset password' }) as HTMLButtonElement
const SHORT = 'Use at least 8 characters.'

describe('the new password, typed once', () => {
  it('sends nothing while it is shorter than 8 characters, says why under the field, and moves focus to it', async () => {
    const password = await toPassword()
    fireEvent.change(password, { target: { value: '7 chars' } })
    reset().focus()
    await act(async () => { fireEvent.click(reset()) })
    expect(api.recoveryComplete).not.toHaveBeenCalled()
    expect(password.getAttribute('aria-invalid')).toBe('true')
    expect(described(password)).toContain(SHORT)
    expect(document.activeElement).toBe(password)
    // Read with the box the focus went to, not a second time.
    expect(screen.queryByRole('alert')).toBeNull()

    api.recoveryComplete.mockResolvedValue({ completed: true })
    fireEvent.change(password, { target: { value: '8 chars.' } })
    expect(screen.queryByText(SHORT)).toBeNull()
    expect(password.getAttribute('aria-invalid')).toBeNull()
    await act(async () => { fireEvent.click(reset()) })
    expect(api.recoveryComplete).toHaveBeenCalledTimes(1)
    expect(api.recoveryComplete).toHaveBeenCalledWith('challenge-1', 'token-1', '8 chars.')
    expect(await screen.findByRole('heading', { name: 'Your password is reset.' })).toBeTruthy()
  })

  // No rule about capitals, digits or signs: a plain phrase is sent as typed. Only Identity knows the very common ones.
  it.each([
    ['a very common password', 'PASSWORD_TOO_COMMON', 'This password is too easy to guess. Choose another one.'],
    ['a password of 9 characters that can’t be taken just now', 'VALIDATION_FAILED', 'This password couldn’t be taken right now. Try a longer one, with 12 characters or more, or try again later.'],
  ])('says %s at the field, and sends another one with the same verified code', async (_what, code, words) => {
    const password = await toPassword()
    api.recoveryComplete.mockRejectedValueOnce(new HidApiError(400, 'x', { code })).mockResolvedValueOnce({ completed: true })
    fireEvent.change(password, { target: { value: 'password1' } })
    await act(async () => { fireEvent.click(reset()) })
    expect(described(password)).toContain(words)
    expect(password.getAttribute('aria-invalid')).toBe('true')
    expect((password as HTMLInputElement).value).toBe('password1')
    fireEvent.change(password, { target: { value: 'yellow kettle by the window' } })
    await act(async () => { fireEvent.click(reset()) })
    expect(api.recoveryComplete).toHaveBeenLastCalledWith('challenge-1', 'token-1', 'yellow kettle by the window')
    expect(await screen.findByRole('heading', { name: 'Your password is reset.' })).toBeTruthy()
  })

  it('sends nothing when Enter is pressed with a short password either', async () => {
    const password = await toPassword()
    fireEvent.change(password, { target: { value: 'short' } })
    password.focus()
    await act(async () => { fireEvent.submit(password.closest('form')!) })
    expect(api.recoveryComplete).not.toHaveBeenCalled()
    // The focus stays where it was, so the words under the box must speak for themselves.
    expect(screen.getByRole('alert').textContent).toBe(SHORT)
  })

  it('says that the next one is too short, no longer why the last one was refused', async () => {
    const password = await toPassword()
    api.recoveryComplete.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'PASSWORD_TOO_COMMON' }))
    fireEvent.change(password, { target: { value: 'password1' } })
    password.focus()
    await act(async () => { fireEvent.submit(password.closest('form')!) })
    expect(screen.getByRole('alert').textContent).toBe('This password is too easy to guess. Choose another one.')
    fireEvent.change(password, { target: { value: 'xy' } })
    await act(async () => { fireEvent.submit(password.closest('form')!) })
    expect(screen.getByRole('alert').textContent).toBe(SHORT)
    expect(described(password)).toContain(SHORT)
    expect(described(password)).not.toContain('too easy to guess')
    expect(api.recoveryComplete).toHaveBeenCalledTimes(1)
  })

  // The server counts an emoji as one character, where JavaScript's length gives 2: it would refuse four of them.
  it('counts an emoji as one character, as the server does', async () => {
    const password = await toPassword()
    fireEvent.change(password, { target: { value: '😀'.repeat(4) } })
    await act(async () => { fireEvent.click(reset()) })
    expect(api.recoveryComplete).not.toHaveBeenCalled()
    expect(described(password)).toContain(SHORT)
    api.recoveryComplete.mockResolvedValue({ completed: true })
    fireEvent.change(password, { target: { value: '😀'.repeat(8) } })
    await act(async () => { fireEvent.click(reset()) })
    expect(api.recoveryComplete).toHaveBeenCalledWith('challenge-1', 'token-1', '😀'.repeat(8))
  })

  it('sends nothing past 256 characters, and says so under the field', async () => {
    const password = await toPassword()
    fireEvent.change(password, { target: { value: 'x'.repeat(257) } })
    await act(async () => { fireEvent.click(reset()) })
    expect(api.recoveryComplete).not.toHaveBeenCalled()
    expect(password.getAttribute('aria-invalid')).toBe('true')
    expect(described(password)).toContain('Use at most 256 characters.')
    fireEvent.change(password, { target: { value: 'x'.repeat(256) } })
    expect(screen.queryByText('Use at most 256 characters.')).toBeNull()
    expect(password.getAttribute('aria-invalid')).toBeNull()
  })

  it('asks for it once: there is no second field to match', async () => {
    await toPassword()
    expect(screen.queryByLabelText('Confirm new password')).toBeNull()
    expect(screen.queryByText('Passwords do not match.')).toBeNull()
  })

  it('names the field\'s Show toggle for its own field, and it shows what was typed', async () => {
    const password = await toPassword()
    fireEvent.change(password, { target: { value: 'a-long-new-password' } })
    const toggle = screen.getByRole('button', { name: 'Show new password' })
    expect(toggle.getAttribute('aria-controls')).toBe(password.id)
    fireEvent.click(toggle)
    expect(password.type).toBe('text')
    expect(password.value).toBe('a-long-new-password')
  })
})
