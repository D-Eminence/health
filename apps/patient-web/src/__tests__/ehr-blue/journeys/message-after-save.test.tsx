import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { consultationLabel } from '../../../plainLabels'
import { backToTestSite, onSite } from '../../sites/siteHarness'
import { ENCOUNTER_ID, fakeHealthId, LAKESIDE, NORTHSIDE, OTHER_PATIENT, PATIENT, PEOPLE, RIVERSIDE, SAME_MEDICINE, type Person } from './fakeHealthId'

/**
 * What a save says must reach the page of the order it saved, through the whole app: the frame builds a page anew at each
 * address, so a test that opens the order pages without the frame does not see a message lost on the way. Every message a
 * prescription's or lab request's save leaves is here, warnings first of all: a request that is saved and active but that
 * the laboratory does not have reads "Ordered". Every person, facility, patient and value is fictional.
 */
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../../staff/clinicianApplicationApi', () => ({ clinicianApplicationApi: { availability: () => Promise.resolve({ open: false }) } }))
vi.mock('../../../openSite', () => ({ openSite: vi.fn() }))

class TabChannel extends EventTarget { postMessage() {} close() {} }
beforeEach(() => {
  addresses.length = 0
  vi.stubGlobal('BroadcastChannel', TabChannel)
  vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
})
afterEach(() => { backToTestSite(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetModules() })

/** The first wait loads the real app's lazy pages cold. */
const COLD = { timeout: 25_000 }
const SLOW = { timeout: 120_000 }
/** The hospital's own laboratory as the pages name it (orders.ts ownDepartment). Nothing of the app is imported before fetch is faked. */
const LABORATORY = `${RIVERSIDE.name} laboratory`
const NOT_RECEIVED = `Not received by ${LABORATORY} yet`
const VISIT = consultationLabel({ startedAt: '2026-11-03T08:00:00.000Z' })

const addresses: string[] = []
let go: ReturnType<typeof useNavigate>
function Address() {
  const location = useLocation()
  go = useNavigate()
  useEffect(() => { addresses.push(location.pathname + location.search + location.hash) }, [location])
  return null
}
const address = () => addresses.at(-1) ?? ''

async function openApp(health: ReturnType<typeof fakeHealthId>, person: Person) {
  cleanup()
  health.as(person)
  onSite('ehr.healthidentitydirectory.com', '/provider/patients')
  const { App } = await import('../../../App')
  render(<MemoryRouter initialEntries={['/provider/patients']}><Address /><App /></MemoryRouter>)
}
async function findPatient(patient: { hid: string; name: string }) {
  fireEvent.change(await screen.findByRole('textbox', { name: 'Health ID' }, COLD), { target: { value: patient.hid } })
  fireEvent.click(screen.getByRole('button', { name: 'Find' }))
  expect(await screen.findByRole('heading', { level: 1, name: patient.name })).toBeTruthy()
  // The heading is there a moment before the address is.
  await waitFor(() => expect(address()).toBe('/provider/patients/open'))
}
async function openVisit() {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${VISIT}`) }))
  expect(await screen.findByRole('heading', { level: 1, name: VISIT })).toBeTruthy()
}
/** The doctor opens the patient's consultation of today. */
async function atVisit(health: ReturnType<typeof fakeHealthId>, person: Person = PEOPLE.bello) {
  await openApp(health, person)
  await findPatient(PATIENT)
  await openVisit()
}
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}\\s*\\*?$`))

async function confirmPatient(button: string) {
  const sheet = await screen.findByRole('dialog', { name: 'Confirm the patient' })
  await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: button })) })
}
async function fillLabRequest() {
  fireEvent.click(await screen.findByRole('button', { name: 'New lab request' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Add lab requests' })).toBeTruthy()
  for (const [label, value] of [['Test code system', 'LOINC'], ['Test code', '718-7'], ['Test display', 'Haemoglobin']] as const) {
    fireEvent.change(field(label), { target: { value } })
  }
}
async function saveLabRequest(handling: 'active' | 'draft') {
  await fillLabRequest()
  fireEvent.change(field('Request handling'), { target: { value: handling } })
  fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
  await confirmPatient(handling === 'active' ? 'Send lab request' : 'Save draft')
  return orderPage('laboratory', 'Haemoglobin')
}
async function chooseLakeside() {
  await fillLabRequest()
  await waitFor(() => expect([...(field('Request handling') as HTMLSelectElement).options].map(option => option.value)).toContain('route'))
  fireEvent.change(field('Request handling'), { target: { value: 'route' } })
  fireEvent.change(screen.getByLabelText(/^Search for the laboratory/), { target: { value: 'Lakeside' } })
  fireEvent.click(within(screen.getByRole('group', { name: 'Laboratory' })).getByRole('button', { name: 'Search' }))
  fireEvent.click(await screen.findByRole('radio', { name: /^Lakeside Diagnostics \(fictional\)/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /^I confirm that .* sends this test request to Lakeside Diagnostics \(fictional\)\.$/ }))
}
async function sendLabRequestElsewhere() {
  await chooseLakeside()
  fireEvent.click(screen.getByRole('button', { name: `Create and send to ${LAKESIDE.name}` }))
  await confirmPatient('Send lab request')
  return orderPage('laboratory', 'Haemoglobin')
}

/** The saved order's own page, at its own address, read. */
async function orderPage(kind: string, title: string) {
  expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy()
  expect(address()).toMatch(new RegExp(`^/provider/clinical/${ENCOUNTER_ID}/orders/${kind}/[^/]+$`))
  expect(await screen.findByText('Saved record')).toBeTruthy()
  return address()
}
/** A warning on the page (an alert), by how it starts. */
const warned = (start: string) => screen.queryAllByRole('alert').some(alert => alert.textContent?.includes(start))

const REFUSED = 'Lab request saved and active in the EHR, but Lab refused it, so the Laboratory does not have it. Do not create it again: once that is resolved, use Send to Lab on the request.'
const NOT_CONFIRMED = 'Lab request saved and active in the EHR, but Lab did not confirm it, so the Laboratory may not have it. Do not create it again: to send it again, use Send to Lab on the request.'

describe('what a save says reaches the order it saved, through the whole frame', () => {
  it('a lab request the laboratory took: sent, with nothing left to do', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    await atVisit(health)
    await saveLabRequest('active')
    expect(within(screen.getByText(`Lab request created and sent to ${LABORATORY}.`).closest('[role="status"]') as HTMLElement).getByText(/created and sent/)).toBeTruthy()
    expect(health.work()).toHaveLength(1)
    // What the save said about the laboratory reached the page too: it offers no second send.
    expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
    expect(document.body.textContent).not.toContain('Not received by')
  })

  it('a lab request kept as a draft: saved, and nothing said about the laboratory', SLOW, async () => {
    await atVisit(fakeHealthId({ sendsOpenWork: true }))
    await saveLabRequest('draft')
    expect(screen.getByText('Clinical record saved.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Not received by')
  })

  it.each([
    ['refuses', REFUSED],
    ['does not confirm', NOT_CONFIRMED],
    ['finds it changed', 'Lab request created in the EHR, but it changed again before Lab accepted it: check the request, and if it is still needed, use Send to Lab on the request.'],
  ] as const)('a lab request the laboratory %s: the warning, and for good that the laboratory has no copy', SLOW, async (answer, warning) => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers(answer)
    await atVisit(health)
    await saveLabRequest('active')
    expect(screen.getByText('Ordered')).toBeTruthy()
    expect(warned(warning)).toBe(true)
    expect(screen.getByText(`${NOT_RECEIVED}. Press Send to Lab, or contact the laboratory.`)).toBeTruthy()
    expect(health.work()).toHaveLength(0)

    // Opened again from the consultation, the save's own words are gone; that the laboratory has no copy is not.
    await act(async () => { go(`/provider/clinical/${ENCOUNTER_ID}`) })
    const orders = await screen.findByRole('list', { name: 'Orders from this consultation' })
    const row = (await within(orders).findByRole('link', { name: /^Laboratory · Haemoglobin/ })).closest('li')!
    expect(within(row).getByText(NOT_RECEIVED)).toBeTruthy()
    fireEvent.click(within(row).getByRole('link', { name: /^Laboratory · Haemoglobin/ }))
    await orderPage('laboratory', 'Haemoglobin')
    expect(warned('Lab request')).toBe(false)
    expect(screen.getByText(`${NOT_RECEIVED}. Press Send to Lab, or contact the laboratory.`)).toBeTruthy()

    // Sent now: the line goes at once, here and in the consultation's list.
    fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' }).at(-1)!) })
    expect(await screen.findByText('Lab accepted this lab request at its current version.')).toBeTruthy()
    expect(document.querySelector('.hid-route-drawer')?.textContent ?? document.body.textContent).not.toContain('Not received by')
    await act(async () => { go(`/provider/clinical/${ENCOUNTER_ID}`) })
    await waitFor(() => expect(document.body.textContent).toMatch(/Sent to Riverside Teaching Hospital \(fictional\) laboratory at/))
    expect(document.body.textContent).not.toContain('Not received by')
  })

  it('a lab request the laboratory took without confirming it: the answer names no request, so the warning stays, and nothing contradicts it', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('takes it but does not confirm')
    await atVisit(health)
    await saveLabRequest('active')
    expect(health.work()).toHaveLength(1)
    // The page opened is the newest request for the same test, which could be an older one.
    expect(screen.getByRole('alert').textContent).toBe('Lab request saved and active in the EHR, but Lab did not confirm it. Do not create it again: to send it again, use Send to Lab on the request.')
    expect(document.body.textContent).toMatch(new RegExp(`Laboratory progressSent to ${LABORATORY.replace(/[()]/g, '\\$&')} at `))
    for (const wrong of ['may not have it', 'has this request', 'Not received by']) expect(document.body.textContent).not.toContain(wrong)
  })

  it('a lab request sent to another laboratory: where it waits', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    await atVisit(health)
    await sendLabRequestElsewhere()
    expect(screen.getByText(`Lab request created and sent to ${LAKESIDE.name}. It waits there until ${LAKESIDE.name} accepts it, and ${PATIENT.name} is told in the Health ID app.`)).toBeTruthy()
    expect(health.routes()).toHaveLength(1)
    // It went to Lakeside, so this hospital's own laboratory having no copy is as it should be: not said.
    expect(document.body.textContent).not.toContain('Not received by')
  })

  it('a send another laboratory did not answer: what is saved, and what to do in a minute', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.sendAnswers('does not answer')
    await atVisit(health)
    await sendLabRequestElsewhere()
    expect(screen.getByText('Draft')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(`Saved as a draft. Health ID couldn’t confirm whether it reached ${LAKESIDE.name}. Open this request again in a minute. If it still says Draft, send it again.`)
  })

  it('a send that went without an answer: that it was sent, never that it is a draft', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.sendAnswers('sends it but does not answer')
    await atVisit(health)
    await sendLabRequestElsewhere()
    expect(screen.getByText('Ordered')).toBeTruthy()
    expect(screen.getByText(`Lab request created and sent to ${LAKESIDE.name}.`).closest('[role="status"]')).not.toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).not.toContain('Saved as a draft')
  })

  it('a send another laboratory could not take: that it was saved and not sent, and why', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.sendAnswers('refuses')
    await atVisit(health)
    await sendLabRequestElsewhere()
    expect(warned(`${LAKESIDE.name} has too many orders waiting to be accepted.`)).toBe(true)
    expect(health.routes()).toHaveLength(0)
  })

  const fillPrescription = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'New prescription' }))
    fireEvent.change(await screen.findByLabelText(/^Medication\s*\*?$/), { target: { value: 'Amoxicillin' } })
    fireEvent.change(field('Frequency'), { target: { value: 'Three times daily' } })
    fireEvent.change(field('Instructions'), { target: { value: 'After food (fictional)' } })
  }
  const savePrescription = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient('Save prescription')
    await orderPage('pharmacy', 'Amoxicillin')
    return (await screen.findByText('Clinical record saved.')).closest('[role="status"]')!
  }

  it('a prescription: saved, and what the save’s own check found of the same medicine', SLOW, async () => {
    await atVisit(fakeHealthId({ sendsOpenWork: true }), PEOPLE.dada)
    await fillPrescription()
    expect((await savePrescription()).textContent).toBe('Clinical record saved.')

    // The same medicine again: said above Save, and by the page the save opens.
    await act(async () => { go(`/provider/clinical/${ENCOUNTER_ID}`) })
    await fillPrescription()
    fireEvent.blur(field('Medication'))
    expect(await screen.findByText(SAME_MEDICINE)).toBeTruthy()
    expect((await savePrescription()).textContent).toBe(`Clinical record saved.${SAME_MEDICINE}`)
  })
})

/** Holds every read of the lab requests, or the answer to every create of one (`POST`: it is saved all the same), until let go. */
function slowLab(asked: 'GET' | 'POST') {
  const real = globalThis.fetch
  const waiting: (() => void)[] = []
  let held = false
  vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
    const [input, init] = call
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const slow = held && (init?.method ?? 'GET') === asked && new URL(url, 'https://gateway.example.test').pathname.endsWith('/lab-requests')
    const answer = slow && asked === 'POST' ? await real(...call) : null
    if (slow) await new Promise<void>(resolve => waiting.push(resolve))
    return answer ?? real(...call)
  })
  return { hold() { held = true }, waiting: () => waiting.length, letGo() { held = false; waiting.splice(0).forEach(resolve => resolve()) } }
}
const slowLabReads = () => slowLab('GET')
/** Answers every read of the lab requests that it can't be made now, from `fail` until `mend`. */
function failingLabReads() {
  const real = globalThis.fetch
  let failing = false
  vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
    const [input, init] = call
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!failing || (init?.method ?? 'GET') !== 'GET' || !new URL(url, 'https://gateway.example.test').pathname.endsWith('/lab-requests')) return real(...call)
    return new Response(JSON.stringify({ type: 'about:blank', title: 'Unavailable', status: 503, code: 'UNAVAILABLE' }), { status: 503, headers: { 'content-type': 'application/problem+json' } })
  })
  return { fail() { failing = true }, mend() { failing = false } }
}

describe('a warning after a save whose order can’t be read', () => {
  it('keeps its own words with "Try again" beside them, whether the next read fails too or works', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('refuses')
    const reads = failingLabReads()
    await atVisit(health)
    await fillLabRequest()
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    reads.fail()
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient('Send lab request')
    const unread = `${REFUSED} The list could not be reloaded; refresh it to see the request.`
    const first = await screen.findByText(unread)
    expect(address()).toMatch(/orders\/laboratory\/[^/]+$/)
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(first.isConnected).toBe(false))
    expect(await screen.findByText(unread)).toBeTruthy()
    reads.mend()
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }))
    await orderPage('laboratory', 'Haemoglobin')
    expect(screen.getByRole('alert').textContent).toBe(REFUSED)
    expect(screen.getByText(`${NOT_RECEIVED}. Press Send to Lab, or contact the laboratory.`)).toBeTruthy()
  })
})

describe('a request the laboratory has no copy of, cancelled', () => {
  const cancelIt = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
    fireEvent.change(field('Reason for change'), { target: { value: 'No longer needed (fictional)' } })
    fireEvent.submit(field('Reason for change').closest('form')!)
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancel request?' })
    expect(within(dialog).getByText('The laboratory doesn’t have this request, so cancelling it here is enough.')).toBeTruthy()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' })) })
  }

  it('is cancelled on its page and in the consultation’s orders, with nothing left to say of the laboratory', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('refuses')
    await atVisit(health)
    await saveLabRequest('active')
    await cancelIt()
    expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
    expect(screen.getByText('Cancelled')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { go(`/provider/clinical/${ENCOUNTER_ID}`) })
    const orders = await screen.findByRole('list', { name: 'Orders from this consultation' })
    const row = (await within(orders).findByRole('link', { name: /^Laboratory · Haemoglobin/ })).closest('li')!
    await waitFor(() => expect(within(row).getByText('Cancelled')).toBeTruthy())
    expect(document.body.textContent).not.toContain('Not received by')
  })

  it('is not cancelled once the laboratory has it: the page says so, and shows where it went', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('refuses')
    await atVisit(health)
    const request = (await saveLabRequest('active')).split('/').at(-1)
    // A colleague sends it meanwhile.
    await fetch(`https://gateway.example.test/api/v1/ehr/patients/${PATIENT.id}/encounters/${ENCOUNTER_ID}/lab-requests/${request}/lab-work-item`, { method: 'POST', body: '{}' })
    expect(health.work()).toHaveLength(1)
    await cancelIt()
    expect((await screen.findByRole('alert')).textContent)
      .toBe(`${LABORATORY} has this request now, so it was not cancelled here. Contact the laboratory if the test should not be done.`)
    expect(screen.getByText('Ordered')).toBeTruthy()
    expect(screen.getByText(new RegExp(`^Sent to ${RIVERSIDE.name.replace(/[()]/g, '\\$&')} laboratory at`))).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Not received by|status updated|cancelling it here is enough/)
  })
})

/** Leaves the next change of a lab request's status without an answer, whether Health ID carries it out (`done`) or not. */
function silentStatusChange() {
  const real = globalThis.fetch
  let next: { readonly done: boolean } | null = null
  vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
    if (!next || call[1]?.method !== 'PATCH') return real(...call)
    const { done } = next
    next = null
    if (done) await real(...call)
    throw new TypeError('Failed to fetch')
  })
  return { next(done: boolean) { next = { done } } }
}

describe('no answer, on the request’s own page', () => {
  const cancelIt = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
    fireEvent.change(field('Reason for change'), { target: { value: 'No longer needed (fictional)' } })
    fireEvent.submit(field('Reason for change').closest('form')!)
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancel request?' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' })) })
  }
  const GENERAL = /couldn’t reach Health ID|Check your connection/

  it('to a cancellation that went through: the request is read again, and is cancelled', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('refuses')
    const silent = silentStatusChange()
    await atVisit(health)
    await saveLabRequest('active')
    silent.next(true)
    await cancelIt()
    expect((await screen.findByText('This lab request is cancelled.')).closest('[role="status"]')).not.toBeNull()
    expect(screen.getByText('Cancelled')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).not.toMatch(GENERAL)
  })

  it('to a cancellation that did not: the request still stands, and is cancelled from the same form', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('refuses')
    const silent = silentStatusChange()
    await atVisit(health)
    await saveLabRequest('active')
    silent.next(false)
    await cancelIt()
    const words = 'Health ID didn’t confirm the cancellation. This request still stands. Cancel it again if the test should not be done.'
    expect((await screen.findByText(words)).closest('[role="alert"]')).not.toBeNull()
    expect(screen.getByText('Ordered')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(GENERAL)
    fireEvent.submit(field('Reason for change').closest('form')!)
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancel request?' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' })) })
    expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('to a send to another laboratory: where it may have gone, and to open it again before anything else', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    await atVisit(health)
    const saved = await saveLabRequest('draft')
    health.sendAnswers('does not answer')
    fireEvent.click(screen.getByRole('button', { name: 'Send to another laboratory' }))
    fireEvent.change(await screen.findByLabelText(/^Search for the laboratory/), { target: { value: 'Lakeside' } })
    fireEvent.click(within(screen.getByRole('group', { name: 'Laboratory' })).getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('radio', { name: /^Lakeside Diagnostics \(fictional\)/ }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm that/ }))
    await act(async () => { fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm that/ }).closest('form')!) })
    const words = `Health ID did not answer, so this lab request may or may not have been sent to ${LAKESIDE.name}. Open it again in a minute to check, before you send it again.`
    expect((await screen.findByRole('alert')).textContent).toBe(words)
    expect(document.body.textContent).not.toMatch(/Check the list|list was reloaded/)
    // Opened again, the request itself says that it did not go.
    await act(async () => { go(`/provider/clinical/${ENCOUNTER_ID}`) })
    await screen.findByRole('list', { name: 'Orders from this consultation' })
    await act(async () => { go(saved) })
    await orderPage('laboratory', 'Haemoglobin')
    expect(screen.getAllByText('Draft').length).toBeGreaterThan(0)
    expect(screen.queryByText('Ordered')).toBeNull()
    expect(document.body.textContent).not.toContain('may or may not')
  })
})

describe('what a save says is said once, for that order and that patient', () => {
  it('is not used up by a page left while it was still loading: the order opened from the list says it', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.sendAnswers('refuses')
    const reads = slowLabReads()
    await atVisit(health)
    await chooseLakeside()
    reads.hold()
    fireEvent.click(screen.getByRole('button', { name: `Create and send to ${LAKESIDE.name}` }))
    await confirmPatient('Send lab request')
    await waitFor(() => expect(address()).toMatch(/orders\/laboratory\/[^/]+$/))
    await waitFor(() => expect(reads.waiting()).toBeGreaterThan(0))
    const full = `${LAKESIDE.name} has too many orders waiting to be accepted.`
    expect(warned(full)).toBe(false)
    // Closed before anyone could read it.
    fireEvent.click(screen.getAllByRole('button', { name: /^Close/ })[0]!)
    await waitFor(() => expect(address()).toBe(`/provider/clinical/${ENCOUNTER_ID}`))
    await act(async () => { reads.letGo() })
    const orders = await screen.findByRole('list', { name: 'Orders from this consultation' })
    fireEvent.click(await within(orders).findByRole('link', { name: /^Laboratory · Haemoglobin/ }))
    await orderPage('laboratory', 'Haemoglobin')
    expect(warned(full)).toBe(true)
  })

  it('is not said where it is no longer true: a colleague sent the request before its page was read', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('refuses')
    const reads = slowLabReads()
    await atVisit(health)
    await fillLabRequest()
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    reads.hold()
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient('Send lab request')
    await waitFor(() => expect(address()).toMatch(/orders\/laboratory\/[^/]+$/))
    await waitFor(() => expect(reads.waiting()).toBeGreaterThan(0))
    fireEvent.click(screen.getAllByRole('button', { name: /^Close/ })[0]!)
    await waitFor(() => expect(address()).toBe(`/provider/clinical/${ENCOUNTER_ID}`))
    health.colleagueSendsToLab()
    await act(async () => { reads.letGo() })
    const orders = await screen.findByRole('list', { name: 'Orders from this consultation' })
    fireEvent.click(await within(orders).findByRole('link', { name: /^Laboratory · Haemoglobin/ }))
    await orderPage('laboratory', 'Haemoglobin')
    expect(screen.getByText(`${LABORATORY} has this request.`)).toBeTruthy()
    expect(warned('Lab request saved')).toBe(false)
    expect(document.body.textContent).not.toContain('does not have it')
  })

  it('is not said again with Back, when it may no longer be true: what the laboratory has is read afresh', SLOW, async () => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('refuses')
    await atVisit(health)
    await saveLabRequest('active')
    expect(warned(REFUSED)).toBe(true)
    await act(async () => { go('/provider/requests/new') })
    await waitFor(() => expect(warned(REFUSED)).toBe(false))
    await act(async () => { go(-1) })
    await orderPage('laboratory', 'Haemoglobin')
    expect(warned(REFUSED)).toBe(false)
    expect(screen.getByText(`${NOT_RECEIVED}. Press Send to Lab, or contact the laboratory.`)).toBeTruthy()
  })

  it.each([
    ['another patient', OTHER_PATIENT],
    ['the same patient again', PATIENT],
  ])('is never said once %s is opened, not even at the same address with Back', SLOW, async (_who, next) => {
    const health = fakeHealthId({ sendsOpenWork: true })
    health.labAnswers('refuses')
    await atVisit(health)
    const saved = await saveLabRequest('active')
    expect(warned(REFUSED)).toBe(true)
    await act(async () => { go('/provider/patients') })
    await findPatient(next)
    expect(warned(REFUSED)).toBe(false)
    for (const steps of [-1, -1]) {
      await act(async () => { go(steps) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
      expect(document.body.textContent).not.toContain('Lab refused it')
      if (address() === saved) break
    }
    expect(address()).toBe(saved)
    if (next === PATIENT) await orderPage('laboratory', 'Haemoglobin')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    expect(document.body.textContent).not.toContain('Lab refused it')
  })
})

describe('what a save says is kept for the open patient’s record, for as long as the member is signed in at that facility', () => {
  const FULL = `${LAKESIDE.name} has too many orders waiting to be accepted.`
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
  /** The patient's consultation and its lab request, opened from the lists. */
  const openRequest = async () => {
    await openVisit()
    const orders = await screen.findByRole('list', { name: 'Orders from this consultation' })
    fireEvent.click(await within(orders).findByRole('link', { name: /^Laboratory · Haemoglobin/ }))
    await orderPage('laboratory', 'Haemoglobin')
  }
  /** Saves a request that another laboratory can't take, and leaves its page before anyone could read it. */
  const leaveUnread = async (health: ReturnType<typeof fakeHealthId>, person?: Person) => {
    health.sendAnswers('refuses')
    const reads = slowLabReads()
    await atVisit(health, person)
    await chooseLakeside()
    reads.hold()
    fireEvent.click(screen.getByRole('button', { name: `Create and send to ${LAKESIDE.name}` }))
    await confirmPatient('Send lab request')
    await waitFor(() => expect(address()).toMatch(/orders\/laboratory\/[^/]+$/))
    await waitFor(() => expect(reads.waiting()).toBeGreaterThan(0))
    expect(warned(FULL)).toBe(false)
    return reads
  }
  /** Sends a request to the hospital's laboratory, which refuses it, and keeps the answer waiting. */
  const saveSlowly = async (health: ReturnType<typeof fakeHealthId>, person?: Person) => {
    health.labAnswers('refuses')
    const saves = slowLab('POST')
    await atVisit(health, person)
    await fillLabRequest()
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    saves.hold()
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient('Send lab request')
    await waitFor(() => expect(saves.waiting()).toBe(1))
    return saves
  }
  const findAgain = async (patient: { hid: string; name: string }) => {
    await act(async () => { go('/provider/patients') })
    await findPatient(patient)
  }

  it('closing the patient and opening them again does not lose it, and it is still said once', SLOW, async () => {
    const reads = await leaveUnread(fakeHealthId({ sendsOpenWork: true }))
    await findAgain(OTHER_PATIENT)
    await act(async () => { reads.letGo() })
    expect(document.body.textContent).not.toContain(FULL)
    await findAgain(PATIENT)
    await openRequest()
    expect(warned(FULL)).toBe(true)
    await findAgain(PATIENT)
    await openRequest()
    expect(warned(FULL)).toBe(false)
  })

  it('a save answered while another patient is open moves nobody and says nothing there; the request says it once it is opened', SLOW, async () => {
    const saves = await saveSlowly(fakeHealthId({ sendsOpenWork: true }))
    await findAgain(OTHER_PATIENT)
    const here = address()
    await act(async () => { saves.letGo() })
    await settle()
    expect(address()).toBe(here)
    expect(screen.getByRole('heading', { level: 1, name: OTHER_PATIENT.name })).toBeTruthy()
    expect(document.body.textContent).not.toContain('Lab refused it')
    await findAgain(PATIENT)
    await openRequest()
    expect(warned(REFUSED)).toBe(true)
  })

  it('a save answered while the same patient is open again opens the request, which says it', SLOW, async () => {
    const saves = await saveSlowly(fakeHealthId({ sendsOpenWork: true }))
    await findAgain(PATIENT)
    await act(async () => { saves.letGo() })
    await orderPage('laboratory', 'Haemoglobin')
    expect(warned(REFUSED)).toBe(true)
  })

  const signOut = async (person: Person) => {
    fireEvent.click(screen.getByRole('button', { name: `${person.name}: account` }))
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByLabelText('Password')).toBeTruthy()
  }
  const signIn = async (health: ReturnType<typeof fakeHealthId>, person: Person) => {
    health.as(person)
    fireEvent.change(screen.getByRole('textbox', { name: 'Work email' }), { target: { value: 'demo.clinician@example.test' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fictional passphrase for tests' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('navigation', { name: 'Main navigation' })).toBeTruthy()
  }
  const switchTo = async (from: { name: string }, next: { name: string }) => {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${from.name.replace(/[()]/g, '\\$&')}`) }))
    fireEvent.click(screen.getByRole('button', { name: next.name }))
    fireEvent.click(screen.getByRole('button', { name: 'Switch facility' }))
    await waitFor(() => expect(address()).toBe('/provider'))
    expect(await screen.findByRole('button', { name: new RegExp(`^${next.name.replace(/[()]/g, '\\$&')}`) })).toBeTruthy()
  }
  const COLLEAGUE: Person = { ...PEOPLE.bello, account: 'staff-cole', name: 'Dr Uche Cole (fictional)' }
  const BOTH: Person = { ...PEOPLE.bello, alsoAt: [NORTHSIDE] }

  it.each([
    ['sign-out, for the same member signed in again', PEOPLE.bello, async (health: ReturnType<typeof fakeHealthId>) => { await signOut(PEOPLE.bello); await signIn(health, PEOPLE.bello) }],
    ['a change of account', PEOPLE.bello, async (health: ReturnType<typeof fakeHealthId>) => { await signOut(PEOPLE.bello); await signIn(health, COLLEAGUE) }],
    ['a change of facility, also back at the first one', BOTH, async () => { await switchTo(RIVERSIDE, NORTHSIDE); await switchTo(NORTHSIDE, RIVERSIDE) }],
  ])('is gone after %s, whether the save was answered before or after', SLOW, async (_what, person, change) => {
    const health = fakeHealthId({ sendsOpenWork: true })
    const saves = slowLab('POST')
    // Answered before: its page was left while it was still loading.
    const reads = await leaveUnread(health, person)
    await act(async () => { reads.letGo() })
    // Answered after.
    await findAgain(PATIENT)
    health.labAnswers('refuses')
    await openVisit()
    await fillLabRequest()
    fireEvent.change(field('Test code'), { target: { value: '6690-2' } })
    fireEvent.change(field('Test display'), { target: { value: 'White cells' } })
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    saves.hold()
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient('Send lab request')
    await waitFor(() => expect(saves.waiting()).toBe(1))

    await change(health)
    const here = address()
    await act(async () => { saves.letGo() })
    await settle()
    expect(address()).toBe(here)
    await findAgain(PATIENT)
    await openVisit()
    for (const test of ['Haemoglobin', 'White cells']) {
      const orders = await screen.findByRole('list', { name: 'Orders from this consultation' })
      fireEvent.click(await within(orders).findByRole('link', { name: new RegExp(`^Laboratory · ${test}`) }))
      await orderPage('laboratory', test)
      expect(document.body.textContent).not.toMatch(/too many orders waiting|Lab refused it/)
      await act(async () => { go(`/provider/clinical/${ENCOUNTER_ID}`) })
    }
  })
})
