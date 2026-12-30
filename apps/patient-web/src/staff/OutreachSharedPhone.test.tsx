import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { PendingHealthChecks, PendingRegistration } from '../ehr-blue/departments/outreach/offlineQueue'
import type { PendingSensitiveTests } from '../ehr-blue/departments/outreach/sensitiveQueue'

/*
 * One phone, two people. What the first one saved without signal waits on it. The next person signs in in another tab, and
 * the first one's tab wakes up. Nothing of the first one's may leave as the next person: Health ID would keep it as theirs,
 * or refuse it for good. Fictional data only.
 */
vi.mock('../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: false }))
vi.mock('./env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('./clinicianApplicationApi', () => ({ clinicianApplicationApi: { availability: () => Promise.resolve({ open: false }) } }))
class TabChannel extends EventTarget {
  constructor(readonly name: string) { super() }
  postMessage() { /* a tab that slept hears no other */ }
  close() { /* nothing open */ }
}
const DAY = 24 * 60 * 60 * 1000
const cookie = (value: string) => { document.cookie = `hid_access_csrf=${value}; path=/` }
beforeEach(() => { vi.stubGlobal('BroadcastChannel', TabChannel); sessionStorage.clear(); localStorage.clear(); cookie('first') })
afterEach(async () => {
  cleanup()
  const queue = await import('../ehr-blue/departments/outreach/offlineQueue')
  const sensitive = await import('../ehr-blue/departments/outreach/sensitiveQueue')
  queue.setOutreachQueueStore(null); queue.setOutreachChecksStore(null); sensitive.setOutreachSensitiveStore(null)
  document.cookie = 'hid_access_csrf=; path=/; max-age=0'
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); localStorage.clear()
})

const PERMISSIONS = ['outreach.registration.read', 'outreach.registration.write', 'outreach.sensitive-test.read', 'outreach.sensitive-test.write']
const HOSPITAL = { id: 'facility-1', membershipId: 'member-1', organizationId: 'org-1', name: 'Demo General', roles: ['clinician'], permissions: ['identity.patient.read'], isPrimary: true }
const GROUP = { id: '0e7c0000-0000-4000-8000-000000000001', membershipId: 'member-2', organizationId: 'org-2', name: 'Demo Health Volunteers', roles: ['outreach_volunteer'], permissions: PERMISSIONS, isPrimary: false }
type Facility = typeof HOSPITAL
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', Date: new Date().toUTCString(), ...headers } })
const problem = (status: number, code: string) => json({ status, code, detail: 'x' }, status)

/** A sign-in the browser holds. */
type SignIn = { readonly id: string; readonly kind?: 'patient'; readonly facilities: readonly Facility[] }
const FIRST: SignIn = { id: 'staff-1', facilities: [GROUP, HOSPITAL] }
const sessionOf = ({ id, kind = 'staff' as never, facilities }: SignIn, csrf?: string) => json({
  actor: { kind, id, email: 'demo@example.test', displayName: 'Demo Volunteer', roles: [], permissions: [], facilities, facility: facilities[0] },
  expiresAt: '2027-11-14T18:00:00.000Z', facilitySelection: 'selected' }, 200, csrf ? { 'X-CSRF-Token': csrf } : {})

/** Health ID, as it answers the sign-in the browser holds when a request leaves. */
function serve() {
  const world = {
    held: FIRST as SignIn | null, signal: false, accessOver: false,
    /** Every request about the person, or the team, that left, and as whom. */
    left: [] as { readonly as: string | null; readonly what: 'read' | 'write' }[],
    asked: [] as string[],
    onAsked: undefined as (() => void) | undefined,
    /** Set: the answers about the session stay on their way until each is let through. */
    onTheWay: undefined as (() => void)[] | undefined,
    lost: false,
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(url))
    const { held } = world
    if (pathname === '/api/v1/auth/session' || pathname === '/api/v1/auth/refresh') {
      world.asked.push(pathname.slice('/api/v1/auth/'.length))
      if (world.lost) throw new TypeError('Failed to fetch')
      const renew = pathname.endsWith('refresh')
      if (!held || (world.accessOver && !renew)) return problem(renew ? 403 : 401, renew ? 'CSRF_VALIDATION_FAILED' : 'AUTHENTICATION_REQUIRED')
      if (renew) { world.accessOver = false; cookie('renewed') }
      const answer = sessionOf(held, renew ? 'renewed' : undefined)
      world.onAsked?.()
      const { onTheWay } = world
      if (onTheWay) await new Promise<void>(resolve => { onTheWay.push(resolve) })
      return answer
    }
    if (/^\/api\/v1\/(outreach|identity\/outreach-)/.test(pathname)) {
      const write = init?.method !== 'GET'
      if (write || pathname.includes('case-1')) {
        if (!world.signal) throw new TypeError('Failed to fetch')
        world.left.push({ as: held?.id ?? null, what: write ? 'write' : 'read' })
      }
      if (!held || world.accessOver) return problem(401, 'AUTHENTICATION_REQUIRED')
      if (held.kind === 'patient') return problem(403, 'PATIENT_SCOPE_DENIED')
      // A write names the sign-in it was made for: the token must be that of the cookies it came with.
      if (write && new Headers(init?.headers).get('X-CSRF-Token') !== /hid_access_csrf=([^;]*)/.exec(document.cookie)?.[1]) return problem(403, 'CSRF_VALIDATION_FAILED')
      if (!held.facilities.some(facility => facility.id === GROUP.id)) return problem(403, 'FACILITY_ACCESS_DENIED')
      if (pathname.endsWith('/screening')) return write ? json({ version: 1, ...(JSON.parse(String(init?.body)) as object) }) : json({ screening: null })
      if (pathname.endsWith('/sensitive-tests')) return write ? json({ version: 1, tests: (JSON.parse(String(init?.body)) as { tests: unknown }).tests }) : json({ sensitiveTests: null })
      if (write) return json({ id: 'case-new', state: 'open' })
    }
    return json([])
  }))
  return world
}

/** The last three are read at Health ID before they are sent: what it answers that read is said about them too. */
const KINDS = ['a registration', 'health checks', 'sensitive results',
  'health checks typed with nothing read', 'health checks changed after a save without an answer', 'sensitive results typed with nothing read'] as const
type Kind = (typeof KINDS)[number]

/** The first person's tab, with one entry of theirs `days` old that had no signal to go. */
async function openAsFirst(kind: Kind, days: number) {
  const queue = await import('../ehr-blue/departments/outreach/offlineQueue')
  const sensitive = await import('../ehr-blue/departments/outreach/sensitiveQueue')
  const { formOfInput, keptForm } = await import('../ehr-blue/departments/outreach/screening')
  const [registrations, checks, results] = [queue.memoryQueueStore(), queue.memoryChecksStore(), sensitive.memorySensitiveStore()]
  const savedAt = new Date(Date.now() - days * DAY).toISOString()
  const whose = { accountId: 'staff-1', facilityId: GROUP.id, savedAt, state: 'waiting' as const }
  if (kind === 'a registration') {
    await registrations.put({ ...whose, localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', input: { fullName: 'Demo Person', sex: 'female', ageYears: 30 } } as PendingRegistration)
  } else if (kind.startsWith('health checks')) {
    const input = { bpSystolic: 128, bpDiastolic: 82 } as unknown as PendingHealthChecks['input']
    const saved = { bpSystolic: 182, bpDiastolic: 82 } as unknown as PendingHealthChecks['input']
    await checks.change(() => ({ result: undefined, put: [{ ...whose, entryId: 'h-1', target: { caseId: 'case-1' }, personName: 'Demo Person', input, idempotencyKey: 'h-key-1',
      baseVersion: kind.endsWith('nothing read') ? 'unknown' : null, base: null, form: keptForm(formOfInput(input)), attempted: false,
      ...(kind.endsWith('without an answer') ? { previous: { input: saved, idempotencyKey: 'h-key-0', version: null } } : {}) }] }))
  } else {
    await results.change(() => ({ result: undefined, put: [{ ...whose, entryId: 'e-1', target: { caseId: 'case-1' }, idempotencyKey: 'key-1', baseVersion: kind.endsWith('nothing read') ? 'unknown' : null, base: {}, attempted: false, keptAt: savedAt,
      tests: [{ test: 'syphilis', result: 'non_reactive', consented: true, consentMethod: 'verbal', guardianName: null, hivPretestCounselled: null, repeatedAfterInvalid: false, resultGivenInPerson: true,
        posttestCounselled: true, referredTo: null, testerName: 'Demo Tester', counsellorName: null, consentNoticeVersion: null }] } as unknown as PendingSensitiveTests] }))
  }
  queue.setOutreachQueueStore(registrations); queue.setOutreachChecksStore(checks); sensitive.setOutreachSensitiveStore(results)
  const { App } = await import('./App')
  render(<MemoryRouter initialEntries={['/provider']}><Routes><Route path="/provider/*" element={<App />} /></Routes></MemoryRouter>)
  await screen.findByRole('button', { name: 'Sign out' })
  await tick()
  const kept = async () => (await Promise.all([registrations.list(), checks.list(), results.list()])).flat().map(entry => ('refusal' in entry && entry.refusal ? `${entry.state}: refused` : entry.state))
  const send = async () => { await act(async () => { await queue.sendWaitingOutreachEntriesFor('staff-1') }); await tick() }
  return { kept, send, queue, registrations }
}
const tick = (ms = 60) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })

describe('what someone saved on a phone that somebody else signed in on', () => {
  const NEXT = [
    ['somebody of the same group', { id: 'staff-2', facilities: [GROUP] }],
    ['somebody who works elsewhere', { id: 'staff-2', facilities: [HOSPITAL] }],
    ['a patient', { id: 'patient-1', kind: 'patient', facilities: [] }],
    ['nobody', null],
  ] as const satisfies readonly (readonly [string, SignIn | null])[]
  const AGES = [['a day old', 1], ['past its 14 days', 15]] as const

  describe.each(NEXT)('while the browser holds the sign-in of %s', (_who, next) => {
    it.each(KINDS.flatMap(kind => AGES.map(([age, days]) => [kind, age, days] as const)))('%s, %s, never leaves as them: it waits', async (kind, _age, days) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const world = serve()
      const { kept, send, queue } = await openAsFirst(kind, 1)
      vi.setSystemTime(Date.now() + (days - 1) * DAY)
      expect(await kept()).toEqual(['waiting'])
      world.held = next; world.signal = true; cookie('next')
      await send()
      expect(world.left).toEqual([])
      expect(await kept()).toEqual(['waiting'])
      expect(await screen.findByText('Your session has ended')).toBeTruthy()
      // Nor by a later round, which waits for their own sign-in.
      act(() => { void queue.sendWaitingOutreachEntriesFor('staff-1') })
      await tick()
      expect(world.left).toEqual([])
      expect(await kept()).toEqual(['waiting'])
    })
  })

  it.each(KINDS)('%s goes once they are signed in themselves, after one question', async kind => {
    const world = serve()
    const { kept, send } = await openAsFirst(kind, 1)
    // Their own sign-in, renewed by another tab of theirs: a new mark, the same person.
    world.signal = true; cookie('renewed elsewhere')
    const before = world.asked.length
    await send()
    expect(world.left.filter(({ what }) => what === 'write')).toEqual([{ as: 'staff-1', what: 'write' }])
    expect(world.left.every(({ as }) => as === 'staff-1')).toBe(true)
    expect(await kept()).toEqual([])
    expect(world.asked.slice(before)).toEqual(['session'])
  })

  it('asks nothing while the sign-in is the one it knows', async () => {
    const world = serve()
    const { kept, send } = await openAsFirst('a registration', 1)
    world.signal = true
    const before = world.asked.length
    await send()
    expect(world.left).toEqual([{ as: 'staff-1', what: 'write' }])
    expect(await kept()).toEqual([])
    expect(world.asked.slice(before)).toEqual([])
  })

  it.each(['health checks typed with nothing read', 'sensitive results typed with nothing read'] as const)('%s wait when the next person signs in as they are read', async kind => {
    const world = serve()
    const { kept, send } = await openAsFirst(kind, 1)
    world.signal = true
    const Plain = globalThis.Headers
    let between: (() => void) | undefined = () => { world.held = { id: 'staff-2', facilities: [HOSPITAL] }; cookie('next') }
    vi.stubGlobal('Headers', class extends Plain { constructor(init?: HeadersInit) { super(init); const now = between; between = undefined; now?.() } })
    await send()
    expect(world.left).toEqual([{ as: 'staff-2', what: 'read' }])
    expect(await kept()).toEqual(['waiting'])
  })

  it('waits for a connection, and says nothing of a session, when the question gets no answer', async () => {
    const world = serve()
    const { kept, send } = await openAsFirst('a registration', 1)
    world.signal = true; world.lost = true; cookie('renewed elsewhere')
    await send()
    expect(world.left).toEqual([])
    expect(await kept()).toEqual(['waiting'])
    expect(screen.queryByText('Your session has ended')).toBeNull()
    world.lost = false
    await send()
    expect(world.left).toEqual([{ as: 'staff-1', what: 'write' }])
    expect(await kept()).toEqual([])
  })

  it('is asked about again when the sign-in changes as the question is answered', async () => {
    const world = serve()
    const { kept, send } = await openAsFirst('a registration', 1)
    world.signal = true; cookie('renewed elsewhere')
    // The answer is the first person's; the next one signs in before it arrives.
    world.onAsked = () => { world.onAsked = undefined; world.held = { id: 'staff-2', facilities: [GROUP] }; cookie('next') }
    await send()
    expect(world.left).toEqual([])
    expect(await kept()).toEqual(['waiting'])
  })

  it('is never sent again as the next person after a renewal: their sign-in came in while it was on its way', async () => {
    const world = serve()
    const { kept, send } = await openAsFirst('a registration', 1)
    world.signal = true; world.accessOver = true
    world.onAsked = () => { world.onAsked = undefined; world.held = { id: 'staff-2', facilities: [GROUP] }; cookie('next') }
    await send()
    expect(world.left).toEqual([{ as: 'staff-1', what: 'write' }])
    expect(await kept()).toEqual(['waiting'])
  })

  it('asks once for many of them', async () => {
    const world = serve()
    const { kept, send, registrations } = await openAsFirst('a registration', 1)
    const [first] = await registrations.list()
    for (let more = 2; more <= 12; more++) await registrations.put({ ...first!, localCommandId: `cmd-${more}`, temporaryPatientId: `tmp-${more}` })
    world.signal = true; cookie('renewed elsewhere')
    const before = world.asked.length
    await send()
    expect(world.left).toHaveLength(12)
    expect(await kept()).toEqual([])
    expect(world.asked.slice(before)).toEqual(['session'])
  })

  it('is not sent on a guess while the sign-in keeps changing, and goes at the next round', async () => {
    const world = serve()
    const { kept, send } = await openAsFirst('a registration', 1)
    world.signal = true; cookie('change 0')
    let changes = 0
    // At every question, and at every renewal after three of them.
    world.onAsked = () => { if (++changes <= 12) cookie(`change ${changes}`) }
    await send()
    expect(world.left).toEqual([])
    expect(world.asked.filter(asked => asked === 'refresh')).toHaveLength(3)
    expect(await kept()).toEqual(['waiting'])
    expect(screen.queryByText('Your session has ended')).toBeNull()
    await send()
    expect(world.left).toEqual([{ as: 'staff-1', what: 'write' }])
    expect(await kept()).toEqual([])
  })

  it('goes as its author\'s once a renewal says whose the sign-in is that changed at every question', async () => {
    const world = serve()
    const { kept, send } = await openAsFirst('a registration', 1)
    world.signal = true; cookie('change 0')
    const before = world.asked.length
    let changes = 0
    world.onAsked = () => { if (++changes <= 3) cookie(`change ${changes}`) }
    await send()
    expect(world.asked.slice(before)).toEqual(['session', 'session', 'session', 'refresh'])
    expect(world.left).toEqual([{ as: 'staff-1', what: 'write' }])
    expect(await kept()).toEqual([])
  })

  it('stays, unsent, when the answer shows that they are no longer in the group', async () => {
    const world = serve()
    const { kept, send } = await openAsFirst('a registration', 1)
    world.signal = true; world.held = { id: 'staff-1', facilities: [HOSPITAL] }; cookie('renewed elsewhere')
    await send()
    expect(world.left).toEqual([])
    expect(await kept()).toEqual(['waiting'])
  })

  it.each([['a day old', 1], ['past its 14 days', 15]] as const)('is not taken for refused, %s, when Health ID says that the sign-in is a patient’s', async (_age, days) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const world = serve()
    const { kept, send } = await openAsFirst('a registration', 1)
    vi.setSystemTime(Date.now() + (days - 1) * DAY)
    // The mark is the one known: nothing is asked first.
    world.signal = true; world.held = { id: 'patient-1', kind: 'patient', facilities: [] }
    await send()
    expect(world.left).toEqual([{ as: 'patient-1', what: 'write' }])
    expect(await kept()).toEqual(['waiting'])
  })
})

describe('a request of Outreach, and whose sign-in the browser holds', () => {
  const NEXT: SignIn = { id: 'staff-2', facilities: [GROUP] }
  const input = { fullName: 'Demo Person', sex: 'female', ageYears: 30 } as unknown as PendingRegistration['input']
  /** The staff API as the first person's open page uses it. */
  async function page() {
    const [{ staffApi }, session] = [await import('./api'), await import('./session')]
    session.setStaffSessionActor('staff-1'); session.setStaffSessionFacilities([GROUP.id]); session.setStaffSessionReady(true)
    return { staffApi, save: () => staffApi.createOutreachCase(GROUP.id, input, { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' }) }
  }
  /** Known to be theirs, and online. */
  async function known() {
    const world = serve(); const open = await page()
    await open.staffApi.session()
    world.asked.length = 0; world.signal = true
    return { world, ...open }
  }

  it('takes an answer about the earlier sign-in for that one only: the session asked about again, while the first answer is on its way, is asked about anew', async () => {
    const world = serve(); const { staffApi, save } = await page(); world.signal = true
    const answers: (() => void)[] = []
    world.onTheWay = answers
    const first = staffApi.session()
    await tick(10)
    world.held = NEXT; cookie('next')
    const second = staffApi.session()
    await tick(10)
    expect(answers).toHaveLength(2)
    answers.forEach(answer => answer())
    world.onTheWay = undefined
    expect((await Promise.all([first, second])).map(({ actor }) => actor.id)).toEqual(['staff-1', 'staff-2'])
    await expect(save()).rejects.toMatchObject({ status: 401 })
    expect(world.left).toEqual([])
  })

  it.each([['the next person’s', NEXT, ['session']], ['nobody’s', null, ['session', 'refresh']]] as const)('is stopped, and not tried again, when it is %s', async (_whose, next, asked) => {
    const { world, save } = await known()
    world.held = next; cookie('next')
    await expect(save()).rejects.toMatchObject({ status: 401 })
    expect(world.left).toEqual([])
    expect(world.asked).toEqual(asked)
  })

  it('leaves neither a read, a corrected age nor the team’s changes to the next person', async () => {
    const { world, staffApi } = await known()
    const correct = () => staffApi.correctOutreachAge(GROUP.id, 'case-1', { ageYears: 41, expectedAgeYears: 14 }, 'key-1')
    await correct()
    expect(world.left).toEqual([{ as: 'staff-1', what: 'write' }])
    world.left.length = 0
    world.held = NEXT; cookie('next')
    await expect(correct()).rejects.toMatchObject({ status: 401 })
    await expect(staffApi.outreachScreening(GROUP.id, 'case-1')).rejects.toMatchObject({ status: 401 })
    await expect(staffApi.removeOutreachTeamMember(GROUP.id, 'b2000000-0000-4000-8000-000000000001')).rejects.toMatchObject({ status: 401 })
    expect(world.left).toEqual([])
  })

  it('goes on after a renewal of its own without another question', async () => {
    const { world, save } = await known()
    world.accessOver = true
    await expect(save()).resolves.toMatchObject({ id: 'case-new' })
    await expect(save()).resolves.toMatchObject({ id: 'case-new' })
    expect(world.asked).toEqual(['refresh'])
  })

  it('is refused by Health ID when the next person signs in in the moment between the check and the send', async () => {
    const { world, save } = await known()
    const Plain = globalThis.Headers
    let between: (() => void) | undefined = () => { world.held = NEXT; cookie('next') }
    // The request's headers are made after the check, and read the sign-in's token.
    vi.stubGlobal('Headers', class extends Plain { constructor(init?: HeadersInit) { super(init); const now = between; between = undefined; now?.() } })
    await expect(save()).rejects.toMatchObject({ status: 403, code: 'CSRF_VALIDATION_FAILED' })
  })

  it('takes no refusal of a read for its own when the next person signs in in that moment', async () => {
    const { world, staffApi } = await known()
    const Plain = globalThis.Headers
    let between: (() => void) | undefined = () => { world.held = { id: 'staff-2', facilities: [HOSPITAL] }; cookie('next') }
    vi.stubGlobal('Headers', class extends Plain { constructor(init?: HeadersInit) { super(init); const now = between; between = undefined; now?.() } })
    await expect(staffApi.outreachScreening(GROUP.id, 'case-1')).rejects.toMatchObject({ status: 408, retryable: false })
    expect(world.left).toEqual([{ as: 'staff-2', what: 'read' }])
    // Asked before the next one, which stays here.
    await expect(staffApi.outreachScreening(GROUP.id, 'case-1')).rejects.toMatchObject({ status: 401 })
    expect(world.left).toHaveLength(1)
  })

  it('takes a refusal of a read for its own while the sign-in is the one it knows', async () => {
    const { world, staffApi } = await known()
    world.held = { id: 'staff-1', facilities: [HOSPITAL] }
    await expect(staffApi.outreachScreening(GROUP.id, 'case-1')).rejects.toMatchObject({ status: 403, code: 'FACILITY_ACCESS_DENIED' })
    expect(world.asked).toEqual([])
  })

  it('is sent on a line that takes 12 seconds to say whose the sign-in is', async () => {
    const { world, save } = await known()
    cookie('renewed elsewhere')
    world.onTheWay = []
    vi.useFakeTimers()
    const outcome = save().then(() => 'saved', (error: { status?: number }) => error.status)
    await vi.advanceTimersByTimeAsync(12_000)
    const { onTheWay } = world
    world.onTheWay = undefined
    expect(onTheWay).toHaveLength(1)
    onTheWay[0]!(); await vi.advanceTimersByTimeAsync(50)
    expect(await Promise.race([outcome, Promise.resolve('waiting')])).toBe('saved')
    expect(world.left).toEqual([{ as: 'staff-1', what: 'write' }])
    expect(world.asked).toEqual(['session'])
  })

  describe('while another window holds the turn to renew, and sleeps', () => {
    function sleepingWindow() {
      let wake = () => {}
      const other = new Promise<void>(resolve => { wake = resolve })
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { locks: { request: async (_name: string, options: unknown, task?: (lock: unknown) => unknown) => {
        if (task) return task(null)
        await other
        return (options as (lock: unknown) => unknown)({})
      } } }))
      cookie('renewed elsewhere')
      return () => wake()
    }

    it('goes on, once Health ID says that the sign-in is still theirs', async () => {
      const { world, staffApi, save } = await known()
      sleepingWindow()
      await expect(save()).resolves.toMatchObject({ id: 'case-new' })
      await expect(staffApi.outreachScreening(GROUP.id, 'case-1')).resolves.toMatchObject({ screening: null })
      expect(world.asked).toEqual(['session'])
    })

    it('waits no longer than 20 seconds when the session has to be renewed, a read included, and the next one has the answer', async () => {
      const { world, staffApi, save } = await known()
      const wake = sleepingWindow()
      world.accessOver = true
      vi.useFakeTimers()
      const outcomes = Promise.all([save(), staffApi.outreachScreening(GROUP.id, 'case-1')].map(sent => (sent as Promise<unknown>).then(() => 'answered', (error: { status?: number }) => error.status)))
      await vi.advanceTimersByTimeAsync(19_900)
      expect(await Promise.race([outcomes, Promise.resolve('waiting')])).toBe('waiting')
      await vi.advanceTimersByTimeAsync(200)
      expect(await Promise.race([outcomes, Promise.resolve('waiting')])).toEqual([408, 408])
      expect(world.left).toEqual([])
      wake(); await vi.advanceTimersByTimeAsync(50)
      vi.useRealTimers()
      // Asked again once it has the turn: the other window may have renewed it.
      expect(world.asked).toEqual(['session', 'session', 'refresh'])
      await expect(save()).resolves.toMatchObject({ id: 'case-new' })
      expect(world.asked).toHaveLength(3)
    })
  })
})
