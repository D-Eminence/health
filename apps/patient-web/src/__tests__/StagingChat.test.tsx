import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { StagingChatConversation, type StagingChatConversationApi } from '../routes/StagingChat'
import { SessionContext, createTestSessionValue, useSession } from '../session'
import { SupportChat } from '@hid/ui'

/**
 * The staging branches' record chat screen (routes/StagingChat.tsx), which the hospital chat renders: its
 * behaviours, kept as they were. The patient's own chat is routes/Chat.tsx (Chat.test.tsx). The wrapper below
 * is the patient-session gate the screen had when it served patients.
 */
function PatientChat() {
  const { state, api } = useSession()
  if (state.status !== 'authenticated' || state.principal.kind !== 'patient') return null
  return <StagingChatConversation key={state.principal.subjectId} api={api as unknown as StagingChatConversationApi} />
}

const patient = { kind: 'patient', subjectId: 'patient-a', appRole: 'patient', assuranceLevel: 'aal1' } as const
const ready = { status: 'ready' as const, answer: 'A released note says example [1].', sources: [
  { number: 1, noteId: 'note-a', title: '<b>Plain title</b>', revisionNo: 2, signedAt: '2026-10-07T10:00:00Z' },
] }
const apiFor = (chat: ReturnType<typeof vi.fn>) => ({ chat, chatHistory: vi.fn().mockResolvedValue({ exchanges: [], retentionDays: 30, limit: 10 }), clearChatHistory: vi.fn().mockResolvedValue({ cleared: true }) }) as unknown as StagingChatConversationApi
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
it('does not mount patient chat for an authenticated staff context', () => {
  const staff = { kind: 'staff', subjectId: 'staff-a', appRole: 'clinician', assuranceLevel: 'aal1',
    staffRole: 'doctor', organizationId: 'synthetic-organization' } as const
  const chat = vi.fn()
  render(<SessionContext.Provider value={createTestSessionValue(staff, apiFor(chat) as never)}><PatientChat /></SessionContext.Provider>)
  expect(screen.queryByLabelText('Your question')).toBeNull()
  expect(chat).not.toHaveBeenCalled()
})
it('renders patient citations as text and discards content on account change or logout', async () => {
  const chat = vi.fn().mockResolvedValue(ready)
  const api = apiFor(chat)
  const view = render(<SessionContext.Provider value={createTestSessionValue(patient, api as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: ' notes? ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  expect(await screen.findByText(ready.answer)).toBeTruthy()
  expect(screen.getByText(/Plain title/).querySelector('b')).toBeNull()
  expect(chat.mock.calls[0]?.[0]).toBe('notes?')
  view.rerender(<SessionContext.Provider value={createTestSessionValue({ ...patient, subjectId: 'patient-b' }, api as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  expect(screen.queryByText(ready.answer)).toBeNull()
  view.rerender(<SessionContext.Provider value={createTestSessionValue(null, api as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  expect(screen.queryByLabelText('Your question')).toBeNull()
})
it('cancels inflight generation on unmount and prevents concurrent sends', async () => {
  const chat = vi.fn((_question: string, _options: { signal: AbortSignal }) => new Promise(() => {}))
  const view = render(<SessionContext.Provider value={createTestSessionValue(patient, apiFor(chat) as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  expect(chat).toHaveBeenCalledTimes(1)
  const signal = chat.mock.calls[0]?.[1]?.signal as AbortSignal
  view.unmount(); expect(signal.aborted).toBe(true)
})
it('restores server history after signing out and signing back in without browser storage', async () => {
  const chat = vi.fn()
  const api = apiFor(chat)
  const saved = { exchanges: [{ id: '11111111-1111-4111-8111-111111111111', question: 'Previous question', reply: ready, createdAt: new Date().toISOString() }], retentionDays: 30, limit: 10 }
  vi.mocked(api.chatHistory).mockResolvedValue(saved)
  const browserWrite = vi.spyOn(Storage.prototype, 'setItem')
  const view = render(<SessionContext.Provider value={createTestSessionValue(patient, api as never)}><PatientChat /></SessionContext.Provider>)
  expect(await screen.findByText('Previous question')).toBeTruthy()
  view.rerender(<SessionContext.Provider value={createTestSessionValue(null, api as never)}><PatientChat /></SessionContext.Provider>)
  expect(screen.queryByText('Previous question')).toBeNull()
  view.rerender(<SessionContext.Provider value={createTestSessionValue(patient, api as never)}><PatientChat /></SessionContext.Provider>)
  expect(await screen.findByText('Previous question')).toBeTruthy()
  expect(api.chatHistory).toHaveBeenCalledTimes(2)
  expect(browserWrite).not.toHaveBeenCalled()
  browserWrite.mockRestore()
})
it('blocks sends while history loads and ignores a late history reply after account change', async () => {
  const api = apiFor(vi.fn())
  let resolve!: (value: Awaited<ReturnType<typeof api.chatHistory>>) => void
  vi.mocked(api.chatHistory).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const view = render(<SessionContext.Provider value={createTestSessionValue(patient, api as never)}><PatientChat /></SessionContext.Provider>)
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Wait' } })
  fireEvent.keyDown(screen.getByLabelText('Your question'), { key: 'Enter' })
  expect(api.chat).not.toHaveBeenCalled()
  view.rerender(<SessionContext.Provider value={createTestSessionValue({ ...patient, subjectId: 'patient-b' }, api as never)}><PatientChat /></SessionContext.Provider>)
  resolve({ exchanges: [{ id: '11111111-1111-4111-8111-111111111111', question: 'Another patient private question', reply: ready, createdAt: new Date().toISOString() }], retentionDays: 30, limit: 10 })
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  expect(screen.queryByText('Another patient private question')).toBeNull()
})
it('keeps history visible and reports failure if deletion is not confirmed', async () => {
  const api = apiFor(vi.fn())
  vi.mocked(api.chatHistory).mockResolvedValue({ exchanges: [{ id: '11111111-1111-4111-8111-111111111111', question: 'Saved question', reply: ready, createdAt: new Date().toISOString() }], retentionDays: 30, limit: 10 })
  vi.mocked(api.clearChatHistory).mockRejectedValue(new Error('network unavailable'))
  render(<SessionContext.Provider value={createTestSessionValue(patient, api as never)}><PatientChat /></SessionContext.Provider>)
  expect(await screen.findByText('Saved question')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this conversation?' })).getByRole('button', { name: 'Delete' }))
  expect((await screen.findByRole('alert')).textContent).toContain('could not be deleted')
  expect(screen.getByText('Saved question')).toBeTruthy()
})
it('suggestions prepare a question for explicit sending and focus the composer', async () => {
  const chat = vi.fn()
  render(<SessionContext.Provider value={createTestSessionValue(patient, apiFor(chat) as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: /Summarise my history/ }))
  const input = screen.getByLabelText('Your question') as HTMLTextAreaElement
  expect(input.value).toBe('Summarise my medical history and important recent recorded events.')
  expect(document.activeElement).toBe(input)
  expect(chat).not.toHaveBeenCalled()
})
it('shows the sent question immediately and keeps a new draft while a reply is pending', async () => {
  let resolve!: (value: typeof ready) => void
  const chat = vi.fn(() => new Promise<typeof ready>(done => { resolve = done }))
  render(<SessionContext.Provider value={createTestSessionValue(patient, apiFor(chat) as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  const input = screen.getByLabelText('Your question') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'My first question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  expect(screen.getByRole('log').textContent).toContain('My first question')
  expect(screen.getByRole('status').textContent).toContain('Reading your authorized records')
  expect(input.value).toBe('')
  fireEvent.change(input, { target: { value: 'My next question' } })
  resolve(ready)
  expect(await screen.findByText(ready.answer)).toBeTruthy()
  expect(input.value).toBe('My next question')
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByText(/Revision 2 · Signed/)).toBeTruthy()
})
it('new conversation cancels old work and ignores late replies without unlocking a new send', async () => {
  const pending: Array<(value: typeof ready) => void> = []
  const chat = vi.fn((_question: string, _options: { signal: AbortSignal }) => new Promise<typeof ready>(done => pending.push(done)))
  render(<SessionContext.Provider value={createTestSessionValue(patient, apiFor(chat) as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  const input = screen.getByLabelText('Your question') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'Old question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this conversation?' })).getByRole('button', { name: 'Delete' }))
  expect(chat.mock.calls[0]?.[1].signal.aborted).toBe(true)
  await waitFor(() => expect(screen.queryByText('Old question')).toBeNull())
  expect(input.value).toBe('')
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value: 'New question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  pending[0]?.({ ...ready, answer: 'Late old reply' })
  await waitFor(() => expect(screen.queryByText('Late old reply')).toBeNull())
  expect((screen.getByRole('button', { name: 'Send question' }) as HTMLButtonElement).disabled).toBe(true)
  pending[1]?.(ready)
  expect(await screen.findByText(ready.answer)).toBeTruthy()
  expect(screen.getByRole('log').textContent).toContain('New question')
})
it('Enter sends, Shift+Enter keeps multiline editing, and oversized questions do not send', async () => {
  const chat = vi.fn().mockResolvedValue(ready)
  render(<SessionContext.Provider value={createTestSessionValue(patient, apiFor(chat) as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  const input = screen.getByLabelText('Your question')
  fireEvent.change(input, { target: { value: 'A question' } })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(chat).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(await screen.findByText(ready.answer)).toBeTruthy()
  expect(chat).toHaveBeenCalledTimes(1)
  fireEvent.change(input, { target: { value: 'x'.repeat(501) } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(chat).toHaveBeenCalledTimes(1)
})
it.each([
  [401, 'UNAUTHENTICATED', 'Your session ended. Please sign in again.'],
  [403, 'FORBIDDEN', 'You do not have access to patient record chat.'],
  [409, 'CHAT_SOURCES_CHANGED', 'Your records changed. Please ask your question again.'],
  [429, 'PATIENT_CHAT_RATE_LIMITED', 'Please wait before asking another question.'],
  [503, 'PATIENT_CHAT_DISABLED', 'Record chat is not available.'],
  [503, 'PATIENT_CHAT_UNAVAILABLE', 'Record chat could not answer just now. Please try again in a minute. If it keeps happening, try again later.'],
  [503, 'UPSTREAM_UNAVAILABLE', 'Record chat could not answer just now. Please try again in a minute. If it keeps happening, try again later.'],
  [500, 'SOMETHING_ELSE', 'Record chat is unavailable. Please try later.'],
  [0, 'REQUEST_TIMEOUT', 'The reply took too long. Please try later.'],
])('shows safe patient error %s without retrying', async (status, code, message) => {
  const chat = vi.fn().mockRejectedValue(new HidApiError(status, 'Private provider detail', { code }))
  render(<SessionContext.Provider value={createTestSessionValue(patient, apiFor(chat) as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(chat).toHaveBeenCalledTimes(1)
})
it.each(['preparing', 'ready'])('shows %s empty-source answers without inventing citations', async status => {
  const chat = vi.fn().mockResolvedValue({ status, answer: 'No released clinical notes.', sources: [] })
  render(<SessionContext.Provider value={createTestSessionValue(patient, apiFor(chat) as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  expect(await screen.findByText('No released clinical notes.')).toBeTruthy()
  expect(screen.queryByText('Sources')).toBeNull()
})
it('support reuses a session, renders plain text, resets and restores launcher focus', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111'
  const send = vi.fn().mockResolvedValue({ sessionId, messages: ['<img src=x onerror=alert(1)>'] })
  render(<SupportChat contact="mailto:support@healthidentitydirectory.com" send={send} />)
  const launcher = screen.getByRole('button', { name: 'Support chat' }); fireEvent.click(launcher)
  const input = screen.getByLabelText('Your question')
  expect(document.activeElement).toBe(input)
  for (let i = 0; i < 2; i++) {
    fireEvent.change(input, { target: { value: 'Help' } }); fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false))
  }
  expect(send.mock.calls[1]?.[1]).toBe(sessionId)
  expect(screen.getByRole('log').querySelector('img')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Start new chat' }))
  expect(screen.queryByText('<img src=x onerror=alert(1)>')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Close' })); expect(document.activeElement).toBe(launcher)
})
it('support offers the approved fallback on rate limit without resending', async () => {
  const send = vi.fn().mockRejectedValue(new HidApiError(429, 'Limit'))
  render(<SupportChat contact="mailto:support@healthidentitydirectory.com" send={send} />)
  fireEvent.click(screen.getByRole('button', { name: 'Support chat' }))
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Help' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Please wait')
  expect(screen.getByRole('link', { name: 'Email support' }).getAttribute('href')).toBe('mailto:support@healthidentitydirectory.com')
  expect(send).toHaveBeenCalledTimes(1)
})

it('allows an explicit new conversation after saved-history loading fails, then enables Send',async()=>{
 const chat=vi.fn().mockResolvedValue({status:'ready',answer:'A new conversation.',sources:[]})
 const api=apiFor(chat);api.chatHistory=vi.fn().mockRejectedValue(new Error('source service unavailable'))
 render(<SessionContext.Provider value={createTestSessionValue(patient,api as never)}><PatientChat /></SessionContext.Provider>)
 await screen.findByText('Your saved conversation could not be loaded. Please try again.')
 fireEvent.click(screen.getByRole('button',{name:'New conversation'}))
 fireEvent.click(within(screen.getByRole('dialog',{name:'Delete this conversation?'})).getByRole('button',{name:'Delete'}))
 await waitFor(()=>expect(screen.queryByText('Your saved conversation could not be loaded. Please try again.')).toBeNull())
 fireEvent.change(screen.getByLabelText('Your question'),{target:{value:'What can you do?'}})
 await waitFor(()=>expect((screen.getByRole('button',{name:'Send question'}) as HTMLButtonElement).disabled).toBe(false))
})
// Where each source's facts came from (the owner's decision 25), in the screen's own words: to the patient "You added
// this", "Recorded by a health worker" or "From a scanned paper record", to a clinician the same about the patient; a
// source the service gave no origin for shows as before.
const typed = (number: number, title: string, origin?: string) => ({ number, kind: 'note', id: `2222222${number}-2222-4222-8222-222222222222`,
  version: '1', title, recordedAt: '2026-10-01T10:00:00Z', effectiveAt: null, provenance: 'Clinical note', quality: 'signed', ...(origin ? { origin } : {}) })
const sourced = { status: 'ready' as const, answer: 'Here is what your records say [1] [2] [3] [4] [5].', sources: [
  typed(1, 'Malaria test you added', 'patient'), typed(2, 'Clinic visit', 'health_worker'), typed(3, 'Old discharge letter', 'scanned_paper'),
  typed(4, 'Your profile', 'health_id_profile'), typed(5, 'Older note'),
] }
async function ask(view: () => void) {
  view()
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Where is this from?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  await screen.findByText(sourced.answer)
}
const sourceRow = (title: string) => screen.getByText(title).closest('li') as HTMLElement
it('says to the patient where each source came from', async () => {
  await ask(() => render(<SessionContext.Provider value={createTestSessionValue(patient, apiFor(vi.fn().mockResolvedValue(sourced)) as never)}><PatientChat /></SessionContext.Provider>))
  expect(sourceRow('Malaria test you added').textContent).toContain('You added this')
  expect(sourceRow('Clinic visit').textContent).toContain('Recorded by a health worker')
  expect(sourceRow('Old discharge letter').textContent).toContain('From a scanned paper record')
  expect(sourceRow('Your profile').textContent).toContain('From your Health ID profile')
  expect(sourceRow('Older note').querySelector('.record-chat-source-origin')).toBeNull()
})
it('says to a clinician where each source came from, about the patient', async () => {
  const api = { ...apiFor(vi.fn().mockResolvedValue(sourced)), chatSource: vi.fn() } as unknown as StagingChatConversationApi
  await ask(() => render(<StagingChatConversation api={api} staff={{ patientName: 'Synthetic A', hid: 'HID-AAAAAA', facilityName: 'Synthetic hospital' }} />))
  expect(sourceRow('Malaria test you added').textContent).toContain('Added by the patient')
  expect(sourceRow('Malaria test you added').textContent).not.toContain('You added this')
  expect(sourceRow('Clinic visit').textContent).toContain('Recorded by a health worker')
  expect(sourceRow('Your profile').textContent).toContain('From the patient’s Health ID profile')
})

it('names an allergy in the chart as one among the references, and tells a clinician that every answer ends with them', async () => {
  const cited = (kind: string) => ({ number: kind === 'allergy' ? 1 : 2, kind, id: '11111111-1111-4111-8111-111111111111', version: '1', title: kind === 'allergy' ? 'Penicillin' : 'Old profile',
    recordedAt: '2026-10-07T10:00:00Z', effectiveAt: null, provenance: 'Recorded by clinician', quality: 'active', origin: 'health_worker' })
  const api = apiFor(vi.fn().mockResolvedValue({ status: 'ready', answer: 'An allergy to penicillin is recorded [1].', sources: [cited('allergy'), cited('health_profile')] }))
  render(<StagingChatConversation api={api} staff={{ patientName: 'Ada Example', hid: 'HID-AB12CD', facilityName: 'Demo Hospital' }} />)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  fireEvent.click(screen.getByText('Which records can I ask about?'))
  expect(screen.getByText('Under an answer from the record Health ID writes the allergies saved in the chart. Ask the patient as well.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Any allergies?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  const line = async (title: string) => (await screen.findByText(title)).closest('li')!.textContent
  expect(await line('Penicillin')).toBe('[1]PenicillinRecorded by a health workerAllergy in the chart · Recorded by clinician · active · 7 Oct 2026View source record')
  expect(await line('Old profile')).toBe('[2]Old profileRecorded by a health workerRecorded by clinician · active · 7 Oct 2026View source record')
})
it('formats answers with the shared renderer, cleans dashes and explains missing documents plainly, for patient and staff', async () => {
  const answer = '## First diagnosis\nThe earliest diagnosis is **anaemia** \u2014 recorded 2025\u20132026.\n- Seen at a clinic'
  for (const staff of [undefined, { patientName: 'Synthetic Patient', hid: 'HID-AAAAAA', facilityName: 'Synthetic Hospital' }]) {
    const chat = vi.fn().mockResolvedValue({ status: 'ready', answer, sources: [],
      coverage: { complete: false, unavailable: ['Lab results \u2014 not released.'], pendingDocuments: 1, recordCount: 3, selectedCount: 2 } })
    const view = render(<StagingChatConversation api={apiFor(chat)} staff={staff} />)
    await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
    fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'First diagnosis \u2014 please' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
    expect(await screen.findByRole('heading', { level: 3, name: 'First diagnosis' })).toBeTruthy()
    expect(screen.getByText('anaemia').tagName).toBe('STRONG')
    expect(screen.getByText('Seen at a clinic').tagName).toBe('LI')
    // The person's own words are shown as typed; only the assistant's text is cleaned.
    expect(screen.getByText('First diagnosis \u2014 please')).toBeTruthy()
    const log = screen.getByRole('log').querySelector('.record-chat-reply')?.textContent ?? ''
    expect(log).not.toMatch(/[\u2013\u2014]/)
    expect(log).toContain('recorded 2025 to 2026.')
    expect(log).toContain('This answer may be incomplete. 1 document was left out because it is still being processed, could not be opened, or was not included. Lab results, not released.')
    view.unmount()
  }
})

it('shows source titles and source details without long dashes', async () => {
  const dashed = { status: 'ready' as const, answer: 'Here is what your records say [1].', sources: [typed(1, 'FBC \u2014 21 Sep', 'health_worker')] }
  const chatSource = vi.fn().mockResolvedValue({ version: '1', fields: { result: 'Low \u2013 see note', range: '12\u201316' } })
  const api = { ...apiFor(vi.fn().mockResolvedValue(dashed)), chatSource } as unknown as StagingChatConversationApi
  render(<StagingChatConversation api={api} />)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Where is this from?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  await screen.findByText(dashed.answer)
  fireEvent.click(sourceRow('FBC, 21 Sep').querySelector('button') as HTMLButtonElement)
  expect(await screen.findByText('Low, see note')).toBeTruthy()
  expect(screen.getByText('12 to 16')).toBeTruthy()
  expect(screen.getByRole('log').textContent).not.toMatch(/[\u2013\u2014]/)
})

it('RN-16: offers no deletion while there is nothing saved, and asks before deleting a saved conversation', async () => {
  const api = apiFor(vi.fn())
  render(<SessionContext.Provider value={createTestSessionValue(patient, api as never)}><PatientChat /></SessionContext.Provider>)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  expect((screen.getByRole('button', { name: 'New conversation' }) as HTMLButtonElement).disabled).toBe(true)
})

it('RN-16: deletes a saved conversation only after Delete, and Cancel keeps it with focus back on New conversation', async () => {
  const api = apiFor(vi.fn())
  vi.mocked(api.chatHistory).mockResolvedValue({ exchanges: [{ id: '11111111-1111-4111-8111-111111111111', question: 'Saved question', reply: ready, createdAt: new Date().toISOString() }], retentionDays: 30, limit: 10 })
  render(<SessionContext.Provider value={createTestSessionValue(patient, api as never)}><PatientChat /></SessionContext.Provider>)
  expect(await screen.findByText('Saved question')).toBeTruthy()
  const start = screen.getByRole('button', { name: 'New conversation' })
  start.focus()
  fireEvent.click(start)
  const ask = screen.getByRole('dialog', { name: 'Delete this conversation?' })
  expect(ask.textContent).toContain('can’t be undone')
  expect(api.clearChatHistory).not.toHaveBeenCalled()
  fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(start)
  expect(screen.getByText('Saved question')).toBeTruthy()
  fireEvent.click(start)
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this conversation?' })).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(screen.queryByText('Saved question')).toBeNull())
  expect(api.clearChatHistory).toHaveBeenCalledTimes(1)
})
it('takes an answer off the page once a record behind it is no longer available, and never sends it back', async () => {
  const source = { number: 1, kind: 'lab_result', id: '22222222-2222-4222-8222-222222222222', version: '1', title: 'Haemoglobin', recordedAt: '2026-10-01T10:00:00Z',
    effectiveAt: null, provenance: 'Released laboratory result', quality: 'verified and released' }
  const chat = vi.fn().mockResolvedValueOnce({ status: 'ready', answer: 'Haemoglobin was 11.2 g/dL [1].', sources: [source] }).mockResolvedValue(ready)
  const chatSource = vi.fn().mockRejectedValue(new HidApiError(404, 'Gone', { code: 'CHAT_SOURCE_UNAVAILABLE' }))
  const api = { ...apiFor(chat), chatSource } as unknown as StagingChatConversationApi
  render(<StagingChatConversation api={api} staff={{ patientName: 'Ada Example', hid: 'HID-AB12CD', facilityName: 'Demo Hospital' }} />)
  await waitFor(() => expect(screen.queryByText(/Loading your saved conversation/)).toBeNull())
  const input = screen.getByLabelText('Your question') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'Last haemoglobin?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  fireEvent.click(await screen.findByRole('button', { name: 'View source record' }))
  expect((await screen.findByRole('alert')).textContent).toBe('A record behind this answer is no longer available, so the answer is no longer shown. Ask your question again.')
  expect(document.body.textContent).not.toContain('11.2')
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('Last haemoglobin?')
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
  await screen.findByText(ready.answer)
  expect(chat.mock.calls.map(call => call[0])).toEqual(['Last haemoglobin?', 'Last haemoglobin?'])
  expect(JSON.stringify(chat.mock.calls)).not.toContain('11.2')
})
describe('once a source is gone, the other answers', () => {
  const lab = { number: 1, kind: 'lab_result', id: '22222222-2222-4222-8222-222222222222', version: '1', title: 'Haemoglobin', recordedAt: '2026-10-01T10:00:00Z',
    effectiveAt: null, provenance: 'Released laboratory result', quality: 'verified and released' }
  const visit = { ...lab, kind: 'document', id: '33333333-3333-4333-8333-333333333333', title: 'Discharge letter' }
  const first = { question: 'Last haemoglobin?', reply: { status: 'ready', answer: 'Haemoglobin was 11.2 g/dL [1].', sources: [lab] } }
  const followUp = { question: 'Is that low?', reply: { status: 'ready', answer: 'A haemoglobin of 11.2 g/dL is a little low.', sources: [] } }
  const other = { question: 'Where was the patient seen?', reply: { status: 'ready', answer: 'At the clinic [1].', sources: [visit] } }
  const saved = (...exchanges: object[]) => ({ exchanges, retentionDays: 30, limit: 10 })
  const GONE = 'A record behind this answer is no longer available, so the answer is no longer shown. Ask your question again.'
  /** The saved conversation open, then the first answer's source opened after the laboratory withdrew it. */
  async function openGone(after: () => Promise<unknown>, ...exchanges: object[]) {
    const chatHistory = vi.fn().mockResolvedValueOnce(saved(...exchanges)).mockImplementationOnce(after)
    const api = { ...apiFor(vi.fn()), chatHistory, chatSource: vi.fn().mockRejectedValue(new HidApiError(404, 'Gone', { code: 'CHAT_SOURCE_UNAVAILABLE' })) }
    render(<StagingChatConversation api={api as unknown as StagingChatConversationApi} staff={{ patientName: 'Ada Example', hid: 'HID-AB12CD', facilityName: 'Demo Hospital' }} />)
    await screen.findByText('Haemoglobin was 11.2 g/dL [1].')
    fireEvent.click(screen.getAllByRole('button', { name: 'View source record' })[exchanges.indexOf(first) === 0 ? 0 : 1]!)
    await screen.findAllByText(GONE)
    return chatHistory
  }

  it('go where the service no longer gives them, also one that names no source of its own', async () => {
    let answers = (_value: unknown) => {}
    const chatHistory = await openGone(() => new Promise(resolve => { answers = resolve }), first, followUp, other)
    // At once, before the service has answered; what isn't known yet isn't called gone.
    expect(document.body.textContent).not.toContain('11.2')
    expect(screen.getAllByText(GONE)).toHaveLength(1)
    expect(screen.getAllByText('Checking this answer again…')).toHaveLength(2)
    answers(saved(other))
    expect(await screen.findByText('At the clinic [1].')).toBeTruthy()
    expect(screen.getAllByText(GONE)).toHaveLength(2)
    expect(document.body.textContent).not.toContain('11.2')
    expect(screen.getByText('Is that low?')).toBeTruthy()
    expect(chatHistory).toHaveBeenCalledTimes(2)
  })
  it('go too where they came before it, and the service no longer gives them', async () => {
    await openGone(async () => saved(), other, first)
    await waitFor(() => expect(screen.getAllByText(GONE)).toHaveLength(2))
    expect(document.body.textContent).not.toContain('At the clinic')
  })
  it('stay away where the conversation can’t be read again, if they came after it', async () => {
    await openGone(async () => { throw new HidApiError(503, 'Down', { code: 'CHAT_HISTORY_SOURCE_UNAVAILABLE' }) }, other, first, followUp)
    expect(await screen.findByText('This answer could not be checked again, so it is no longer shown. Ask your question again.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('11.2')
    expect(screen.getByText('At the clinic [1].')).toBeTruthy()
  })
})
