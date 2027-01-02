import { formatDateTime } from '@hid/ui/display'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { EmergencyContact } from '../api'
import { EmergencyContactsCard } from '../routes/AccountSafety'
import { described, json, press, problem, renderPortal, shownText, type Handler, type Sent } from './portalHarness'
import { codeBoxesOf, enterCode } from './codeBoxes'

/**
 * The emergency contacts card on the novu-v1 build, against hid-system #109 (services/identity-api/src/patient-safety
 * on staging-novu-ci-20261005): availability first, then the list. Its refusals are 4xx, because Novu's gateway
 * answers every upstream 502, 503 and 504 as 503 UPSTREAM_UNAVAILABLE.
 */
beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1') })
afterEach(() => { vi.unstubAllEnvs() })

const AVAILABILITY = '/identity/me/emergency-contacts/availability'
const LIST = '/identity/me/emergency-contacts'
const ID = 'a0000000-0000-4000-8000-000000000001'
const ID2 = 'a0000000-0000-4000-8000-000000000002'
const OFF = { delivery: false, channels: ['email'] }
const shown = (iso: string) => formatDateTime(iso)
const upstream = () => json({ type: 'about:blank', title: 'Service Unavailable', status: 503, code: 'UPSTREAM_UNAVAILABLE',
  detail: 'A required platform service is temporarily unavailable.', retryable: false }, 503)

const contact = (overrides: Partial<EmergencyContact> = {}): EmergencyContact => ({
  contactId: ID, name: 'Chidi Okafor', relationship: 'sibling', channel: 'email', destinationHint: 'c•••@example.com',
  status: 'unverified', verifiedAt: null, notifyOnEmergencyAccess: true, eligibleForEmergencyNotification: false, version: 1,
  pendingVerification: null, lastNotification: null, ...overrides,
})
const verified = (overrides: Partial<EmergencyContact> = {}) => contact({ status: 'verified', verifiedAt: '2026-10-20T09:00:00Z',
  eligibleForEmergencyNotification: true, ...overrides })

/** What #109 answers now: a command may change it, as Identity would. */
interface Backend { offer: { delivery: boolean; channels: string[] }; listed: EmergencyContact[] }
const on = (listed: EmergencyContact[] = [], channels = ['email']): Backend => ({ offer: { delivery: true, channels }, listed })

function serve(backend: Backend, command: Handler = () => problem(404, 'NOT_FOUND', 'Not served')) {
  return renderPortal(<EmergencyContactsCard />, (path, method, body) => path === AVAILABILITY ? json(backend.offer)
    : path === LIST && method === 'GET' ? json(backend.listed) : command(path, method, body))
}
const reads = (sent: Sent[], path: string) => sent.filter(request => request.method === 'GET' && request.path === path).length
const commands = (sent: Sent[]) => sent.filter(request => request.method === 'POST')
const heading = () => screen.getByRole('heading', { name: 'Emergency contacts' })

async function fillNewContact(destination: string) {
  await press(await screen.findByRole('button', { name: 'Add emergency contact' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Ada Obi' } })
  fireEvent.change(screen.getByRole('textbox', { name: /^(Email address|Phone number)$/ }), { target: { value: destination } })
}

describe('what a contact is told', () => {
  it('says what #109\'s alert carries, and never the first name only', async () => {
    serve(on([contact()]))
    // One short line (the owner's decision of 2026-10-28): who, where and when, and never medical details.
    const copy = (await screen.findByText(/verified contacts are told who, where and when/)).textContent
    expect(copy).toBe('If a health worker opens your records in an emergency, verified contacts are told who, where and when. Never your medical details.')
    expect(screen.queryByText(/first name/)).toBeNull()
  })
})

describe('channels: only those Identity can deliver on now', () => {
  it('asks no channel while only email is on, and adds the contact by email', async () => {
    const backend = on()
    const { sent } = serve(backend, () => { backend.listed = [contact({ name: 'Ada Obi' })]; return json(contact({ name: 'Ada Obi' }), 201) })
    await press(await screen.findByRole('button', { name: 'Add emergency contact' }))
    expect(screen.queryByRole('combobox', { name: 'How should we reach them?' })).toBeNull()
    const field = screen.getByRole('textbox', { name: 'Email address' }) as HTMLInputElement
    expect(field.type).toBe('email')
    expect(described(field)).toBe('')
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Ada Obi' } })
    fireEvent.change(field, { target: { value: ' ada@example.com ' } })
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(await screen.findByText('Contact added. Now send them a code to verify them.')).toBeTruthy()
    expect(commands(sent)).toEqual([{ path: LIST, method: 'POST', body: { name: 'Ada Obi', relationship: 'relative', channel: 'email',
      destination: 'ada@example.com', notifyOnEmergencyAccess: true } }])
  })

  it('asks how to reach them once SMS is on too, in Identity\'s order, and gives the phone format', async () => {
    serve(on([], ['email', 'sms']))
    await press(await screen.findByRole('button', { name: 'Add emergency contact' }))
    const reach = screen.getByRole('combobox', { name: 'How should we reach them?' }) as HTMLSelectElement
    expect([...reach.options].map(option => option.textContent)).toEqual(['Email', 'SMS'])
    expect(reach.value).toBe('email')
    fireEvent.change(reach, { target: { value: 'sms' } })
    const phone = screen.getByRole('textbox', { name: 'Phone number' }) as HTMLInputElement
    expect(phone.type).toBe('tel')
    expect(described(phone)).toBe('Like 0803 123 4567 or +234 803 123 4567.')
  })

  it('reads availability again when a channel is refused on add, and offers only what is left', async () => {
    const backend = on([], ['email', 'sms'])
    const { sent } = serve(backend, () => {
      backend.offer = { delivery: true, channels: ['email'] }
      return problem(400, 'EMERGENCY_CONTACT_CHANNEL_UNAVAILABLE', 'Emergency contacts cannot be reached on this channel yet')
    })
    await press(await screen.findByRole('button', { name: 'Add emergency contact' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'How should we reach them?' }), { target: { value: 'sms' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Ada Obi' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Phone number' }), { target: { value: '0803 123 4567' } })
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(shownText(await screen.findByRole('alert'))).toBe('Contacts can’t be reached by SMS right now. This contact wasn’t added.')
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'How should we reach them?' })).toBeNull())
    expect((screen.getByRole('textbox', { name: 'Email address' }) as HTMLInputElement).value).toBe('')
    expect(reads(sent, AVAILABILITY)).toBe(2)
  })
})

describe('the destination field', () => {
  it.each([
    ['EMERGENCY_CONTACT_DESTINATION_INVALID', 'Enter a valid email address'],
    ['VALIDATION_FAILED', 'One or more request fields are invalid.'],
  ])('needs 5 characters after trimming, and says the add\'s %s at the field', async (code, detail) => {
    let answer!: (response: Response) => void
    serve(on(), () => new Promise<Response>(resolve => { answer = resolve }))
    await fillNewContact(' a@b ')
    const field = screen.getByRole('textbox', { name: 'Email address' }) as HTMLInputElement
    const save = screen.getByRole('button', { name: 'Save contact' }) as HTMLButtonElement
    expect(field.minLength).toBe(5)
    expect(save.disabled).toBe(true)
    fireEvent.change(field, { target: { value: 'ada@example' } })
    expect(save.disabled).toBe(false)
    await press(save)
    // Chromium takes focus off a button as it becomes disabled; jsdom does not (PortalFocus.test.tsx).
    expect(save.disabled).toBe(true)
    save.disabled = false; save.blur(); save.disabled = true
    await act(async () => { answer(problem(400, code, detail)) })
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'))
    // Said under the field itself (launch audit HE-05), read as its description, where focus lands.
    expect(described(field)).toBe('Enter a valid email address.')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'ada@example.com' } })
    expect(field.getAttribute('aria-invalid')).toBeNull()
  })
})

describe('delivery switched off (409 EMERGENCY_CONTACT_DELIVERY_UNAVAILABLE)', () => {
  it('on add: reads availability again, and lists the contacts with Remove only', async () => {
    const backend = on([verified()])
    const { sent } = serve(backend, () => {
      backend.offer = OFF
      return problem(409, 'EMERGENCY_CONTACT_DELIVERY_UNAVAILABLE', 'Emergency contacts are not yet available')
    })
    await fillNewContact('ada@example.com')
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(shownText(await screen.findByRole('alert'))).toBe('Emergency contacts aren’t available right now. This contact wasn’t added.')
    expect(await screen.findByText('Verified · alerts paused')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add emergency contact' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^Remove/ })).toBeTruthy()
    expect(reads(sent, AVAILABILITY)).toBe(2)
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it('on add with no contacts: says so under the heading, and offers nothing else', async () => {
    const backend = on()
    const { sent } = serve(backend, () => {
      backend.offer = OFF
      return problem(409, 'EMERGENCY_CONTACT_DELIVERY_UNAVAILABLE', 'Emergency contacts are not yet available')
    })
    await fillNewContact('ada@example.com')
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(shownText(await screen.findByRole('alert'))).toBe('Emergency contacts aren’t available right now. This contact wasn’t added.')
    await waitFor(() => expect(reads(sent, LIST)).toBe(2))
    await waitFor(() => expect(screen.queryByText('No emergency contacts yet')).toBeNull())
    expect(screen.queryByRole('button')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it('on send: says the contact stays unverified, and moves to Remove only with alerts paused', async () => {
    const backend = on([contact(), verified({ contactId: ID2, name: 'Ngozi Eze', destinationHint: 'n•••@example.com' })])
    serve(backend, () => {
      backend.offer = OFF
      return problem(409, 'EMERGENCY_CONTACT_DELIVERY_UNAVAILABLE', 'Emergency contact verification is not yet available')
    })
    await press(await screen.findByRole('button', { name: 'Send code to Chidi Okafor, c•••@example.com' }))
    expect(shownText(await screen.findByRole('alert')))
      .toBe('Codes can’t be sent right now. They stay unverified and won’t be told in an emergency.')
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Send code/ })).toBeNull())
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(2)
    expect(screen.getByText('Verified · alerts paused')).toBeTruthy()
    expect(screen.queryByText(/will be told in an emergency/)).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })
})

describe('sending a code', () => {
  it.each([
    ['422 EMERGENCY_CONTACT_VERIFICATION_UNDELIVERABLE', () => problem(422, 'EMERGENCY_CONTACT_VERIFICATION_UNDELIVERABLE',
      'The verification code could not be delivered to this contact'), contact(),
    'The code didn’t reach c•••@example.com. They stay unverified and won’t be told in an emergency. If the email '
      + 'address is wrong, remove this contact and add it again.'],
    ['503 UPSTREAM_UNAVAILABLE', upstream, contact(), 'The code couldn’t be sent. They stay unverified and '
      + 'won’t be told in an emergency. Try again later.'],
  ])('says what %s means, and keeps focus on Send', async (_label, answer, unverified, text) => {
    serve(on([unverified]), answer)
    const send = await screen.findByRole('button', { name: /^Send code/ })
    await press(send)
    expect(shownText(await screen.findByRole('alert'))).toBe(text)
    expect(screen.queryByRole('textbox', { name: /Code from/ })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(send))
  })

  it.each([
    ['accepted', `Code sent to c•••@example.com. Ask Chidi Okafor to read it to you. It works until ${shown('2026-10-24T10:05:00Z')}.`],
    ['unknown', 'We aren’t sure the code reached c•••@example.com. If Chidi Okafor got it, ask them to read it to '
      + `you. It works until ${shown('2026-10-24T10:05:00Z')}.`],
  ])('says when a code delivered as %s expires', async (deliveryOutcome, text) => {
    serve(on([contact()]), () => json({ challengeId: 'b0000000-0000-4000-8000-000000000001', expiresAt: '2026-10-24T10:05:00Z',
      deliveryOutcome }, 202))
    await press(await screen.findByRole('button', { name: /^Send code/ }))
    expect(await screen.findByText(text)).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: /Code from Chidi Okafor/ })))
  })

  it('says a channel switched off since the code was offered, and offers no code on it', async () => {
    const backend = on([contact({ channel: 'sms', destinationHint: '+234•••••567' })], ['email', 'sms'])
    const { sent } = serve(backend, () => {
      backend.offer = { delivery: true, channels: ['email'] }
      return problem(409, 'EMERGENCY_CONTACT_CHANNEL_UNAVAILABLE', 'This contact cannot be reached on its channel yet')
    })
    await press(await screen.findByRole('button', { name: /^Send code/ }))
    expect(shownText(await screen.findByRole('alert')))
      .toBe('Codes can’t be sent by SMS right now. They stay unverified and won’t be told in an emergency.')
    expect(await screen.findByText('Codes can’t be sent by SMS right now.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Send code/ })).toBeNull()
    expect(reads(sent, AVAILABILITY)).toBe(2)
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it.each([
    ['removed elsewhere (404 EMERGENCY_CONTACT_NOT_FOUND)', [] as EmergencyContact[],
      () => problem(404, 'EMERGENCY_CONTACT_NOT_FOUND', 'The emergency contact is unavailable'), 'This contact was removed. The list below is up to date.'],
    ['verified elsewhere (409 EMERGENCY_CONTACT_ALREADY_VERIFIED)', [verified()],
      () => problem(409, 'EMERGENCY_CONTACT_ALREADY_VERIFIED', 'This contact is already verified'), 'This contact is already verified. The list below is up to date.'],
  ])('reads the list again for a contact %s, and closes its code form', async (_label, after, refusal, text) => {
    const backend = on([contact()])
    let sends = 0
    const { sent } = serve(backend, () => {
      if (++sends === 1) return json({ challengeId: 'b0000000-0000-4000-8000-000000000001', expiresAt: '2026-10-24T10:05:00Z',
        deliveryOutcome: 'accepted' }, 202)
      backend.listed = after
      return refusal()
    })
    await press(await screen.findByRole('button', { name: /^Send code/ }))
    expect(await screen.findByRole('textbox', { name: /Code from Chidi Okafor/ })).toBeTruthy()
    // The redesign offers Send code again only once the code form is closed (Cancel): then a new code is asked for.
    await press(screen.getByRole('button', { name: 'Cancel' }))
    await press(screen.getByRole('button', { name: /^Send code/ }))
    expect(shownText(await screen.findByRole('alert'))).toBe(text)
    await waitFor(() => expect(reads(sent, LIST)).toBe(2))
    await waitFor(() => expect(screen.queryByText('Not verified · won’t be told')).toBeNull())
    expect(screen.queryByRole('textbox', { name: /Code from/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Send code/ })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it('drops a pending code that a refused resend has closed', async () => {
    const backend = on([contact({ pendingVerification: { expiresAt: '2026-10-24T10:05:00Z', deliveryOutcome: 'accepted' } })])
    const { sent } = serve(backend, () => {
      // #109 closed the open code ('resend') and the new one ('delivery_failed').
      backend.listed = [contact()]
      return problem(422, 'EMERGENCY_CONTACT_VERIFICATION_UNDELIVERABLE', 'The verification code could not be delivered to this contact')
    })
    expect(await screen.findByText(/A code was sent and works until/)).toBeTruthy()
    const send = screen.getByRole('button', { name: /^Send code/ })
    await press(send)
    expect((await screen.findByRole('alert')).textContent).toContain('The code didn’t reach c•••@example.com.')
    await waitFor(() => expect(screen.queryByText(/A code was sent and works until/)).toBeNull())
    expect(reads(sent, LIST)).toBe(2)
    await waitFor(() => expect(document.activeElement).toBe(send))
  })

  it('says a code is still pending after a reload, and when it expires', async () => {
    serve(on([
      contact({ pendingVerification: { expiresAt: '2026-10-24T10:05:00Z', deliveryOutcome: 'unknown' } }),
      contact({ contactId: ID2, name: 'Ngozi Eze', pendingVerification: { expiresAt: '2026-10-24T10:06:00Z', deliveryOutcome: 'accepted' } }),
    ]))
    const items = await screen.findAllByRole('listitem')
    expect(within(items[0]!).getByText(`A code was sent and works until ${shown('2026-10-24T10:05:00Z')}. We aren’t sure it arrived. `
      + 'To enter a code here, send a new one.')).toBeTruthy()
    expect(within(items[1]!).getByText(`A code was sent and works until ${shown('2026-10-24T10:06:00Z')}. To enter a code here, `
      + 'send a new one.')).toBeTruthy()
  })
})

describe('a contact with notifications off', () => {
  it('is not said to be notified once added or verified', async () => {
    const quiet = { name: 'Ada Obi', notifyOnEmergencyAccess: false }
    const backend = on()
    serve(backend, path => {
      if (path === LIST) { backend.listed = [contact(quiet)]; return json(contact(quiet), 201) }
      if (path.endsWith('/verification')) {
        return json({ challengeId: 'b0000000-0000-4000-8000-000000000001', expiresAt: '2026-10-24T10:05:00Z', deliveryOutcome: 'accepted' }, 202)
      }
      backend.listed = [verified({ ...quiet, eligibleForEmergencyNotification: false, version: 2 })]
      return json({ contactId: ID, status: 'verified' })
    })
    await fillNewContact('ada@example.com')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tell them if my records are opened in an emergency' }))
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(await screen.findByText('Contact added. Alerts are off for this contact, so they won’t be told in an '
      + 'emergency. To change this, verify them and turn alerts on in Edit.')).toBeTruthy()
    await press(await screen.findByRole('button', { name: /^Send code/ }))
    await enterCode(await screen.findByRole('textbox', { name: /Code from Ada Obi/ }), '482913')
    expect(await screen.findByText('Contact verified. Alerts are off for this contact, so they won’t be told in an '
      + 'emergency. To change this, turn alerts on in Edit.')).toBeTruthy()
    expect(await screen.findByText('Verified · alerts off')).toBeTruthy()
    expect(screen.queryByText(/They will be told/)).toBeNull()
  })
})

describe('a wrong code from a contact', () => {
  it('is said in every box of the code, not only in the first', async () => {
    serve(on([contact()]), path => path.endsWith('/verification')
      ? json({ challengeId: 'b0000000-0000-4000-8000-000000000001', expiresAt: '2026-10-24T10:05:00Z', deliveryOutcome: 'accepted' }, 202)
      : problem(403, 'EMERGENCY_CONTACT_CODE_INVALID', 'The code is invalid'))
    await press(await screen.findByRole('button', { name: /^Send code/ }))
    const code = await screen.findByRole('textbox', { name: /Code from Chidi Okafor/ })
    await enterCode(code, '000000')
    await waitFor(() => expect(code.getAttribute('aria-invalid')).toBe('true'))
    for (const box of codeBoxesOf(code)) expect(described(box)).toContain('That code isn’t right. Check it with Chidi Okafor and try again.')
  })
})

describe('a channel switched off since contacts were added on it', () => {
  it('says alerts on it are paused, offers no code on it, and keeps the other channel\'s contacts as they are', async () => {
    serve(on([
      verified({ channel: 'sms', destinationHint: '+234•••••567' }),
      contact({ contactId: ID2, name: 'Ngozi Eze', channel: 'sms', destinationHint: '+234•••••890',
        pendingVerification: { expiresAt: '2026-10-24T10:05:00Z', deliveryOutcome: 'accepted' } }),
      verified({ contactId: 'a0000000-0000-4000-8000-000000000003', name: 'Tunde Bello', destinationHint: 't•••@example.com' }),
    ], ['email']))
    const items = await screen.findAllByRole('listitem')
    // The badge's look: one tone for who won't be told, another for who will (kasuwa Badge, warn and success).
    const status = (item: HTMLElement, text: string) => within(item).getByText(text).className
    const notTold = status(items[0]!, 'Verified · SMS alerts paused')
    expect(status(items[1]!, 'Not verified · won’t be told')).toBe(notTold)
    expect(within(items[1]!).getByText('Codes can’t be sent by SMS right now.')).toBeTruthy()
    expect(within(items[1]!).queryByText(/A code was sent and works until/)).toBeNull()
    expect(status(items[2]!, 'Verified · will be told in an emergency')).not.toBe(notTold)
    expect(screen.queryByRole('button', { name: /^Send code/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Edit/ })).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(3)
  })
})

describe('the last emergency alert', () => {
  it.each([
    // An attempt whose outcome is unknown is retried and may have reached the contact: only 'delivered' is certain.
    ['delivered', 'delivered'], ['failed', 'not confirmed'], ['expired', 'not confirmed within 24 hours'],
    ['pending', 'not confirmed yet'], ['suppressed', 'stopped, because alerts were turned off for this contact'],
  ])('says an alert %s as "%s"', async (status, outcome) => {
    serve(on([verified({ lastNotification: { status, createdAt: '2026-10-23T13:05:00Z' } })]))
    expect(await screen.findByText(`Last emergency alert (${shown('2026-10-23T13:05:00Z')}): ${outcome}`)).toBeTruthy()
  })

  it('says nothing for a contact never alerted', async () => {
    serve(on([verified()]))
    await screen.findByText('Verified · will be told in an emergency')
    expect(screen.queryByText(/Last emergency alert/)).toBeNull()
  })
})

describe('a contact changed elsewhere (409 EMERGENCY_CONTACT_VERSION_CONFLICT)', () => {
  it('reads the list again, closes the edit, says why, and edits again with the current version', async () => {
    const backend = on([verified({ version: 3 })])
    let changedElsewhere = true
    const { sent } = serve(backend, (_path, _method, body) => {
      if (changedElsewhere) {
        changedElsewhere = false
        backend.listed = [verified({ name: 'Chidi O.', version: 4 })]
        return problem(409, 'EMERGENCY_CONTACT_VERSION_CONFLICT', 'This contact changed. Reload and try again.')
      }
      backend.listed = [verified({ name: (body as { name: string }).name, version: 5 })]
      return json(backend.listed[0])
    })
    await press(await screen.findByRole('button', { name: /^Edit/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Chidi Okafor-Eze' } })
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(shownText(await screen.findByRole('alert'))).toBe('This contact was changed somewhere else, so your change wasn’t saved. '
      + 'Check the details below and edit again if needed.')
    expect(await screen.findByText('Chidi O.')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
    expect(reads(sent, LIST)).toBe(2)
    expect(reads(sent, AVAILABILITY)).toBe(1)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Edit/ })))

    await press(screen.getByRole('button', { name: /^Edit/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Chidi Okafor-Eze' } })
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(await screen.findByText('Contact updated.')).toBeTruthy()
    expect(commands(sent).map(request => (request.body as { expectedVersion: number }).expectedVersion)).toEqual([3, 4])
  })
})

describe('an edit the list no longer matches', () => {
  it('reads the list again and closes the edit when the contact was removed elsewhere (404 EMERGENCY_CONTACT_NOT_FOUND)', async () => {
    const backend = on([verified()])
    const { sent } = serve(backend, () => {
      backend.listed = []
      return problem(404, 'EMERGENCY_CONTACT_NOT_FOUND', 'The emergency contact is unavailable')
    })
    await press(await screen.findByRole('button', { name: /^Edit/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Chidi O.' } })
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(shownText(await screen.findByRole('alert'))).toBe('This contact was removed. The list below is up to date.')
    expect(await screen.findByText('No emergency contacts yet')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
    expect(reads(sent, LIST)).toBe(2)
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it('offers no code while an edit is open, and Edit opens a contact verified in this card with its new version', async () => {
    const backend = on([contact()])
    const { sent } = serve(backend, (path, _method, body) => {
      if (path.endsWith('/verification')) {
        return json({ challengeId: 'b0000000-0000-4000-8000-000000000001', expiresAt: '2026-10-24T10:05:00Z', deliveryOutcome: 'accepted' }, 202)
      }
      if (path.endsWith('/verification/confirm')) {
        backend.listed = [verified({ version: 2 })]
        return json({ contactId: ID, status: 'verified' })
      }
      backend.listed = [verified({ name: (body as { name: string }).name, version: 3 })]
      return json(backend.listed[0])
    })
    await press(await screen.findByRole('button', { name: /^Edit/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Chidi O.' } })
    // The redesign offers no code while the edit is open, so a verification cannot change the version under it: the
    // edit is cancelled first, and the code sent then.
    expect(screen.queryByRole('button', { name: /^Send code/ })).toBeNull()
    await press(screen.getByRole('button', { name: 'Cancel' }))
    await press(screen.getByRole('button', { name: /^Send code/ }))
    await enterCode(await screen.findByRole('textbox', { name: /Code from Chidi Okafor/ }), '482913')
    expect(await screen.findByText('Contact verified. They will be told if your records are opened in an emergency.')).toBeTruthy()
    expect(await screen.findByText('Verified · will be told in an emergency')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()

    await press(screen.getByRole('button', { name: /^Edit/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Chidi O.' } })
    await press(screen.getByRole('button', { name: 'Save contact' }))
    expect(await screen.findByText('Contact updated.')).toBeTruthy()
    expect(commands(sent).filter(request => request.path === `${LIST}/${ID}`)
      .map(request => (request.body as { expectedVersion: number }).expectedVersion)).toEqual([2])
  })
})

describe('delivery off with contacts (state B)', () => {
  it('lists them with Remove only, says alerts are paused, and still removes one', async () => {
    const backend: Backend = { offer: OFF, listed: [
      // A code sent just before delivery was switched off: none can be entered or sent now.
      contact({ pendingVerification: { expiresAt: '2026-10-24T10:05:00Z', deliveryOutcome: 'accepted' } }),
      verified({ contactId: ID2, name: 'Ngozi Eze', destinationHint: 'n•••@example.com' }),
      verified({ contactId: 'a0000000-0000-4000-8000-000000000003', name: 'Tunde Bello', destinationHint: 't•••@example.com',
        notifyOnEmergencyAccess: false, eligibleForEmergencyNotification: false }),
    ] }
    const { sent } = serve(backend, path => {
      backend.listed = backend.listed.filter(item => !path.includes(item.contactId))
      return json({ contactId: ID, status: 'deactivated', replayed: false })
    })
    const items = await screen.findAllByRole('listitem')
    expect(within(items[0]!).getByText('Not verified · won’t be told')).toBeTruthy()
    expect(within(items[1]!).getByText('Verified · alerts paused')).toBeTruthy()
    expect(within(items[2]!).getByText('Verified · alerts off')).toBeTruthy()
    expect(screen.getByText('Alerts are paused. For now you can only remove contacts.')).toBeTruthy()
    expect(screen.queryByText(/will be told in an emergency/)).toBeNull()
    expect(screen.queryByText(/A verification code is pending/)).toBeNull()
    for (const name of [/^Send code/, /^Edit/, /^Add emergency contact/]) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(3)

    await press(screen.getByRole('button', { name: 'Remove Chidi Okafor, c•••@example.com' }))
    await press(screen.getByRole('button', { name: 'Yes, remove' }))
    expect(await screen.findByText('Contact removed.')).toBeTruthy()
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2))
    expect(commands(sent).map(request => request.path)).toEqual([`${LIST}/${ID}/deactivate`])
  })
})

describe('a failed read (state D)', () => {
  it('shows today\'s load error when availability fails, reads no list, and Try again reads both', async () => {
    let failed = false
    let answer!: (response: Response) => void
    const { sent } = renderPortal(<EmergencyContactsCard />, path => {
      if (path === AVAILABILITY) {
        if (!failed) { failed = true; return upstream() }
        return new Promise<Response>(resolve => { answer = resolve })
      }
      return json([contact()])
    })
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByRole('alert').textContent).toContain('Health ID isn’t available right now. Please try again in a few minutes.')
    expect(screen.getByRole('alert').textContent).not.toContain('platform service')
    expect(reads(sent, LIST)).toBe(0)
    await press(retry)
    // The card it was on stays while the read runs.
    await waitFor(() => expect(reads(sent, AVAILABILITY)).toBe(2))
    expect(heading()).toBeTruthy()
    expect(screen.getByText('Loading your contacts…')).toBeTruthy()
    await act(async () => { answer(json({ delivery: true, channels: ['email'] })) })
    expect(await screen.findByText('Chidi Okafor')).toBeTruthy()
    expect([reads(sent, AVAILABILITY), reads(sent, LIST)]).toEqual([2, 1])
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it.each([
    ['the routes are not served (404)', () => problem(404, 'NOT_FOUND', `Cannot GET /api/v1${AVAILABILITY}`)],
    ['delivery is off for a patient without contacts', () => json(OFF)],
  ])('says so, and focuses the heading, when Try again finds %s', async (_label, answer) => {
    let failed = false
    renderPortal(<EmergencyContactsCard />, path => {
      if (path === AVAILABILITY) {
        if (!failed) { failed = true; return upstream() }
        return answer()
      }
      return json([])
    })
    await press(await screen.findByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(document.activeElement).toBe(heading()))
    expect(screen.getByText('Emergency contacts aren’t available for your account right now.').closest('[role="status"]')).not.toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('reads only the list again when the list failed', async () => {
    let failed = false
    const { sent } = renderPortal(<EmergencyContactsCard />, path => {
      if (path === AVAILABILITY) return json({ delivery: true, channels: ['email'] })
      if (!failed) { failed = true; return upstream() }
      return json([contact()])
    })
    await press(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Chidi Okafor')).toBeTruthy()
    expect([reads(sent, AVAILABILITY), reads(sent, LIST)]).toEqual([1, 2])
  })
})
