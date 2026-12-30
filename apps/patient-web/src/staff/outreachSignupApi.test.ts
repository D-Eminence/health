import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test' }) }))
afterEach(() => {
  vi.unstubAllGlobals(); vi.resetModules()
  document.cookie = 'hid_access_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
})

async function signedInStaffApi() {
  const { setStaffSessionReady } = await import('./session')
  setStaffSessionReady(true)
  return import('./api')
}

interface Recorded { url: URL; headers: Headers; method: string; body: unknown }

function recordFetch(body: unknown, status = 200) {
  const requests: Recorded[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init: RequestInit) => {
    requests.push({ url: new URL(String(url)), headers: new Headers(init.headers), method: String(init.method),
      body: init.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' } })
  }))
  return requests
}

/** Open sign-up on outreach. (owner decisions of 11 November 2026): the requests, as identity-api and outreach-api take them. */
describe('open sign-up on outreach.: the organiser sign-up', () => {
  it('asks whether sign-up is open, then sends details, the code and the terms with the password, each once', async () => {
    const requests = recordFetch({ open: true, termsVersion: '2026-11-01' })
    const { outreachOrganiserApi } = await import('./api')
    await outreachOrganiserApi.availability()
    await outreachOrganiserApi.start({ organiserName: 'Funke Ade', email: 'funke@example.test', phone: '08012345678',
      groupName: 'Ajegunle Health Volunteers', kind: 'group', turnstileToken: 'token-1' })
    await outreachOrganiserApi.verify('c0de0000-0000-4000-8000-000000000001', '123456')
    await outreachOrganiserApi.activate({ termsVersion: '2026-11-01', password: 'a long fictional passphrase' })
    expect(requests.map(request => `${request.method} ${request.url.pathname}`)).toEqual([
      'GET /api/v1/identity/outreach-organisers/availability',
      'POST /api/v1/identity/outreach-organisers',
      'POST /api/v1/identity/outreach-organisers/verify-email',
      'POST /api/v1/identity/outreach-organisers/activate',
    ])
    expect(requests[1]!.body).toEqual({ organiserName: 'Funke Ade', email: 'funke@example.test', phone: '08012345678',
      groupName: 'Ajegunle Health Volunteers', kind: 'group', turnstileToken: 'token-1', turnstileAction: 'outreach-organiser-signup' })
    expect(requests[2]!.body).toEqual({ challengeId: 'c0de0000-0000-4000-8000-000000000001', code: '123456' })
    expect(requests[3]!.body).toEqual({ termsVersion: '2026-11-01', acceptTerms: true, password: 'a long fictional passphrase' })
  })

  it('does not send a closed sign-up again by itself (423)', async () => {
    const requests = recordFetch({ status: 423, code: 'OUTREACH_ORGANISER_SIGNUP_UNAVAILABLE', detail: 'closed' }, 423)
    const { outreachOrganiserApi } = await import('./api')
    await expect(outreachOrganiserApi.start({ organiserName: 'Funke Ade', email: 'funke@example.test', phone: '08012345678',
      groupName: 'Ajegunle Health Volunteers', kind: 'group' })).rejects.toMatchObject({ status: 423, code: 'OUTREACH_ORGANISER_SIGNUP_UNAVAILABLE' })
    expect(requests).toHaveLength(1)
  })
})

/** Accepting an invitation, on a page outside the workspace: no session of it is ever ready there. */
describe('open sign-up on outreach.: accepting an invitation, outside the workspace', () => {
  const proof = { invitationId: 'b1000000-0000-4000-8000-000000000001', token: 'A'.repeat(43) }
  const accepted = { accepted: true, facilityId: 'f-1', membershipId: 'm-1', roleCode: 'outreach_volunteer' }
  /** Answers each request in turn, by path. */
  function answerFetch(answers: ReadonlyArray<readonly [string, number, unknown]>) {
    const sent: Recorded[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init: RequestInit) => {
      const [path, status, body] = answers[sent.length] ?? ['', 500, {}]
      sent.push({ url: new URL(String(url)), headers: new Headers(init.headers), method: String(init.method),
        body: init.body ? JSON.parse(String(init.body)) : undefined })
      expect(new URL(String(url)).pathname).toBe(path)
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' } })
    }))
    return sent
  }
  const SIGNED_IN = '/api/v1/identity/outreach-invitations/signed-in/accept'
  const REFRESH = '/api/v1/auth/refresh'
  const ended = { status: 401, code: 'AUTHENTICATION_REQUIRED', detail: 'x' }

  it('sends a login’s email and password with the link and the security check, once, and never repeats a refusal', async () => {
    const requests = recordFetch(ended, 401)
    const { outreachOrganiserApi } = await import('./api')
    await expect(outreachOrganiserApi.acceptInvitationWithLogin(proof, 'nurse@example.test', 'their own password', 'token-1'))
      .rejects.toMatchObject({ status: 401, code: 'AUTHENTICATION_REQUIRED' })
    expect(requests.map(request => `${request.method} ${request.url.pathname}`)).toEqual(['POST /api/v1/identity/outreach-invitations/accept/with-login'])
    expect(requests[0]!.headers.get('x-facility-id')).toBeNull()
    expect(requests[0]!.body).toEqual({ ...proof, email: 'nurse@example.test', password: 'their own password', turnstileAction: 'outreach-invitation', turnstileToken: 'token-1' })
  })

  it('accepts as the login signed in on this browser, without waiting for a workspace', async () => {
    document.cookie = 'hid_access_csrf=csrf-1'
    const requests = answerFetch([[SIGNED_IN, 200, accepted]])
    const { staffApi } = await import('./api')
    await expect(staffApi.acceptOutreachInvitationSignedIn(proof)).resolves.toEqual(accepted)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.body).toEqual(proof)
    expect(requests[0]!.headers.get('x-csrf-token')).toBe('csrf-1')
  })

  it('restores a session that only needed renewing, and asks again once', async () => {
    const requests = answerFetch([[SIGNED_IN, 401, ended], [REFRESH, 200, { actor: { id: 'a-1', facilities: [] } }], [SIGNED_IN, 200, accepted]])
    const { staffApi } = await import('./api')
    await expect(staffApi.acceptOutreachInvitationSignedIn(proof)).resolves.toEqual(accepted)
    expect(requests).toHaveLength(3)
  })

  it('answers 401 once the refused refresh has cleared an ended session', async () => {
    const requests = answerFetch([[SIGNED_IN, 401, ended], [REFRESH, 401, ended]])
    const { staffApi } = await import('./api')
    await expect(staffApi.acceptOutreachInvitationSignedIn(proof)).rejects.toMatchObject({ status: 401 })
    expect(requests).toHaveLength(2)
  })
})

describe('open sign-up on outreach.: signed in', () => {
  it('starts an outreach group for the signed-in login, with no facility', async () => {
    document.cookie = 'hid_access_csrf=csrf-1'
    const requests = recordFetch({ started: true, organizationId: 'org-1', facilityId: 'f-1', membershipId: 'm-1', organiserStatus: 'active', label: 'Unverified organiser' })
    const { staffApi } = await signedInStaffApi()
    await staffApi.startOutreachGroup({ groupName: 'Ajegunle Health Volunteers', kind: 'group', phone: '08012345678',
      termsVersion: '2026-11-01', acceptTerms: true })
    expect(requests[0]!.url.pathname).toBe('/api/v1/identity/outreach-organisers/for-my-account')
    expect(requests[0]!.method).toBe('POST')
    expect(requests[0]!.headers.get('x-facility-id')).toBeNull()
    expect(requests[0]!.body).toEqual({ groupName: 'Ajegunle Health Volunteers', kind: 'group', phone: '08012345678',
      termsVersion: '2026-11-01', acceptTerms: true })
  })

  it('lists and sends the team’s invitations at the group, with the caller’s Idempotency-Key', async () => {
    document.cookie = 'hid_access_csrf=csrf-1'
    const requests = recordFetch({ invitations: [] })
    const { staffApi } = await signedInStaffApi()
    await staffApi.outreachInvitations('f-1')
    await staffApi.createOutreachInvitation('f-1', { name: 'Bisi Adeyemi', email: 'bisi@example.test' }, 'key-1')
    expect(requests.map(request => `${request.method} ${request.url.pathname}`)).toEqual([
      'GET /api/v1/identity/outreach-invitations', 'POST /api/v1/identity/outreach-invitations'])
    expect(requests.every(request => request.headers.get('x-facility-id') === 'f-1')).toBe(true)
    expect(requests[1]!.headers.get('idempotency-key')).toBe('key-1')
    expect(requests[1]!.body).toEqual({ name: 'Bisi Adeyemi', email: 'bisi@example.test' })
  })

  it('ends a helper’s access at the group once, with an empty body, and never sends it again by itself', async () => {
    document.cookie = 'hid_access_csrf=csrf-1'
    const requests = recordFetch({ status: 503, code: 'SERVICE_UNAVAILABLE', detail: 'x' }, 503)
    const { staffApi } = await signedInStaffApi()
    await expect(staffApi.removeOutreachTeamMember('f-1', 'b2000000-0000-4000-8000-000000000001')).rejects.toMatchObject({ status: 503 })
    expect(requests.map(request => `${request.method} ${request.url.pathname}`))
      .toEqual(['POST /api/v1/identity/outreach-team/b2000000-0000-4000-8000-000000000001/remove'])
    expect(requests[0]!.headers.get('x-facility-id')).toBe('f-1')
    expect(requests[0]!.headers.get('x-csrf-token')).toBe('csrf-1')
    expect(requests[0]!.body).toEqual({})
  })

  it('sends a registration’s consent with it, under the command’s Idempotency-Key', async () => {
    document.cookie = 'hid_access_csrf=csrf-1'
    const requests = recordFetch({ id: 'case-1', status: 'identity_resolution_pending', rowVersion: 1, possibleDuplicate: true })
    const { staffApi } = await signedInStaffApi()
    const command = { localCommandId: 'c0000000-0000-4000-8000-000000000001', temporaryPatientId: 'tmp_c0000000-0000-4000-8000-000000000001' }
    const created = await staffApi.createOutreachCase('f-1', { campaignId: 'campaign-1', fullName: 'Kemi Balogun', sex: 'female', ageYears: 30,
      consent: { textVersion: 'outreach-notice-2026-11-01', language: 'yo', method: 'verbal_read_aloud' } }, command)
    expect(created.possibleDuplicate).toBe(true)
    expect(requests[0]!.headers.get('idempotency-key')).toBe(command.localCommandId)
    expect(requests[0]!.body).toMatchObject({ consent: { textVersion: 'outreach-notice-2026-11-01', language: 'yo', method: 'verbal_read_aloud' },
      ...command })
  })
})
