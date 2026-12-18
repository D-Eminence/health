import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import { Enrollment } from '../routes/Enrollment'

/**
 * The NIN route on a busy network: Identity's 429 ENROLLMENT_RATE_LIMITED (sign-ups, NIN starts and codes sent per
 * network address over 15 minutes) is said in plain words, and a second press while a request is running sends
 * nothing, so it spends nothing of the network's count.
 */
const api = vi.hoisted(() => ({
  enrollmentCurrent: vi.fn(), googleOnboarding: vi.fn(), enrollmentStart: vi.fn(), enrollmentContact: vi.fn(),
  enrollmentVerify: vi.fn(), enrollmentActivate: vi.fn(), enrollmentAvailability: vi.fn(),
}))
vi.mock('../session', () => ({
  useSession: () => ({ api, state: { status: 'anonymous', principal: null }, acceptGoogleSession: vi.fn() }),
}))
vi.mock('../Turnstile', () => ({
  Turnstile: ({ onTokenChange }: { onTokenChange: (token: string | null) => void }) =>
    <button type="button" onClick={() => onTokenChange('turnstile-token')}>Complete check</button>,
}))

const BUSY_NETWORK = 'Lots of people are signing up on this network. Switch to your mobile data and try again, or wait 15 minutes.'
const limited = () => new HidApiError(429, 'Too many enrollment requests; try again later', { code: 'ENROLLMENT_RATE_LIMITED' })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  api.enrollmentCurrent.mockRejectedValue(new HidApiError(404, 'No enrollment'))
  api.googleOnboarding.mockRejectedValue(new HidApiError(404, 'No Google onboarding'))
  api.enrollmentAvailability.mockResolvedValue({ open: true })
})

async function typeNin() {
  render(<MemoryRouter><Enrollment /></MemoryRouter>)
  fireEvent.change(await screen.findByLabelText('National Identification Number (NIN)'), { target: { value: '12345678901' } })
  fireEvent.click(screen.getByRole('button', { name: 'Complete check' }))
}
/** Two presses before the page redraws: the second reaches the handler the first one did. */
async function doublePress(name: string) {
  const button = screen.getByRole('button', { name })
  await act(async () => { fireEvent.click(button); fireEvent.click(button) })
}

describe('the NIN route on a busy network', () => {
  it('says to switch to mobile data or wait 15 minutes when the NIN start is refused for this network', async () => {
    api.enrollmentStart.mockRejectedValue(limited())
    await typeNin()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })) })

    expect((await screen.findByRole('alert')).textContent).toContain(BUSY_NETWORK)
    expect(document.body.textContent).not.toContain('ENROLLMENT_RATE_LIMITED')
  })

  it('says the same when a code is asked for on a busy network', async () => {
    api.enrollmentStart.mockResolvedValue({ stage: 'contact' })
    api.enrollmentContact.mockRejectedValue(limited())
    await typeNin()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })) })
    fireEvent.change(await screen.findByLabelText('Phone number'), { target: { value: '+2348000000000' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send code' })) })

    await waitFor(() => expect(document.body.textContent).toContain(BUSY_NETWORK))
  })

  it('starts once for a double press of Continue', async () => {
    const answer = deferred<unknown>()
    api.enrollmentStart.mockReturnValue(answer.promise)
    await typeNin()

    await doublePress('Continue')
    expect(api.enrollmentStart).toHaveBeenCalledTimes(1)
    await act(async () => { answer.resolve({ stage: 'contact' }) })
    expect(await screen.findByLabelText('Phone number')).toBeTruthy()
    expect(api.enrollmentStart).toHaveBeenCalledTimes(1)
  })

  it('sends one code for a double press of Send code', async () => {
    const answer = deferred<unknown>()
    api.enrollmentStart.mockResolvedValue({ stage: 'contact' })
    api.enrollmentContact.mockReturnValue(answer.promise)
    await typeNin()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })) })
    fireEvent.change(await screen.findByLabelText('Phone number'), { target: { value: '+2348000000000' } })

    await doublePress('Send code')
    expect(api.enrollmentContact).toHaveBeenCalledTimes(1)
    await act(async () => { answer.resolve({ challengeId: 'challenge-1' }) })
    expect(await screen.findByLabelText('Code')).toBeTruthy()
    expect(api.enrollmentContact).toHaveBeenCalledTimes(1)
  })
})
