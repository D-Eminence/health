import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApiClient, sessionMark } from '../client'
import { HidApiError } from '../errors'
import { assertSignedStorageUrl, uploadPresignedObject } from '../upload'

afterEach(() => vi.unstubAllGlobals())

function harness(responses: Response[], options: Record<string, unknown> = {}) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return responses.shift() ?? new Response(JSON.stringify({ ok: true }))
  })
  const client = createApiClient({ baseUrl: 'https://api.example.org', clientId: 'patient-web',
    sessionMode: 'cookie', fetchImpl: fetchImpl as unknown as typeof fetch,
    sleep: async () => {}, ...options })
  return { client, calls }
}

describe('hid-system cookie transport', () => {
  it('sends cookie credentials and only CORS-allowed transport headers', async () => {
    const { client, calls } = harness([new Response(JSON.stringify({ actor: { id: 'id' } }))])
    await client.get('/api/v1/auth/session')
    const headers = new Headers(calls[0]?.init.headers)
    expect(calls[0]?.init.credentials).toBe('include')
    expect(calls[0]?.init.cache).toBe('no-store')
    expect(headers.get('X-Correlation-ID')).toMatch(/^hid_web_/)
    expect(headers.has('X-Request-ID')).toBe(false)
    expect(headers.has('X-HID-Client')).toBe(false)
    expect(headers.has('Authorization')).toBe(false)
  })

  // hid-system #39: Identity reads X-HID-Client on these cookie calls only, so a
  // portal refreshes or ends only its own kind of sign-in on the shared cookies. The
  // single sign-on sign-out (ADR-070) runs the same sign-out, with the same check.
  it.each(['/api/v1/auth/refresh', '/api/v1/auth/logout', '/api/v1/auth/sso/logout'])('names the application on POST %s', async path => {
    vi.stubGlobal('document', { cookie: 'hid_access_csrf=csrf-value' })
    const { client, calls } = harness([new Response(null, { status: 204 })])
    await client.post(path)
    const headers = new Headers(calls[0]?.init.headers)
    expect(headers.get('X-HID-Client')).toBe('patient-web')
    // The CSRF token and cookies go as before.
    expect(headers.get('X-CSRF-Token')).toBe('csrf-value')
    expect(calls[0]?.init.credentials).toBe('include')
    expect(headers.has('Authorization')).toBe(false)
  })

  it('sends the token of the session the caller made sure of, not the one a later sign-in set', async () => {
    const page = { cookie: 'hid_access_csrf=theirs' }
    vi.stubGlobal('document', page)
    const { client, calls } = harness(Array.from({ length: 3 }, () => new Response('{}')))
    let checked: string | null = null
    const spec = { beforeAttempt: async () => { checked = 'theirs'; page.cookie = 'hid_access_csrf=next' }, checkedCsrf: () => checked }
    await client.post('/api/v1/outreach/registration-cases', {}, spec)
    // Nothing made sure of: the cookie's, as for every other call. And a read names none.
    await client.post('/api/v1/outreach/registration-cases', {}, { checkedCsrf: () => null })
    await client.get('/api/v1/outreach/registration-cases', spec)
    expect(calls.map(call => new Headers(call.init.headers).get('X-CSRF-Token'))).toEqual(['theirs', 'next', null])
  })

  it('names the application on no other cookie call', async () => {
    vi.stubGlobal('document', { cookie: 'hid_access_csrf=csrf-value' })
    const { client, calls } = harness(Array.from({ length: 8 }, () => new Response('{}')),
      { getDefaultHeaders: () => ({ 'X-HID-Client': 'staff-web' }) })
    await client.get('/api/v1/auth/session')
    await client.get('/api/v1/auth/refresh')
    await client.post('/api/v1/auth/login', {})
    await client.post('/api/v1/auth/facility', { facilityId: 'facility-1' })
    await client.post('/api/v1/auth/admin/refresh')
    await client.post('/api/v1/auth/admin/logout')
    await client.post('/api/v1/auth/refresh/extra')
    await client.post('/api/v1/identity/me/access-pin', { pin: '123456' })
    expect(calls.map(call => new Headers(call.init.headers).has('X-HID-Client'))).toEqual(Array(8).fill(false))
  })

  it('names only its own application, whatever a caller asks', async () => {
    const { client, calls } = harness([new Response(null, { status: 204 })],
      { getDefaultHeaders: () => ({ 'X-HID-Client': 'staff-web' }) })
    await client.request({ method: 'POST', path: '/api/v1/auth/logout', headers: { 'X-HID-Client': 'staff-web' } })
    expect(new Headers(calls[0]?.init.headers).get('X-HID-Client')).toBe('patient-web')
  })

  it('names the application on the refresh made for a protected request, and not on its repeat', async () => {
    vi.stubGlobal('document', { cookie: 'hid_access_csrf=csrf-value' })
    const refreshSession = vi.fn(async () => { await fixture.client.post('/api/v1/auth/refresh') })
    const fixture = harness([
      new Response('{}', { status: 401 }),
      new Response(JSON.stringify({ actor: { kind: 'patient' } })),
      new Response(JSON.stringify({ patientId: 'patient-1' })),
    ], { refreshSession })
    await fixture.client.get('/api/v1/identity/me')
    expect(fixture.calls.map(call => new Headers(call.init.headers).get('X-HID-Client'))).toEqual([null, 'patient-web', null])
  })

  it('does not restore the session or repeat the request when the refresh names the other application', async () => {
    const mismatch = () => new Response(JSON.stringify({ code: 'SESSION_CLIENT_MISMATCH',
      detail: 'This sign-in belongs to the staff application, not patient-web' }),
    { status: 403, headers: { 'Content-Type': 'application/problem+json' } })
    const onUnauthorized = vi.fn()
    const refreshSession = vi.fn(async () => { await fixture.client.post('/api/v1/auth/refresh') })
    const fixture = harness([new Response('{}', { status: 401 }), mismatch()], { refreshSession, onUnauthorized })
    await expect(fixture.client.get('/api/v1/identity/me')).rejects.toMatchObject({ status: 403, code: 'SESSION_CLIENT_MISMATCH' })
    expect(fixture.calls.map(call => new URL(call.url).pathname)).toEqual(['/api/v1/identity/me', '/api/v1/auth/refresh'])
    expect(refreshSession).toHaveBeenCalledTimes(1)
  })

  it('reads CSRF cookie for writes and does not add it to reads', async () => {
    vi.stubGlobal('document', { cookie: 'other=1; hid_access_csrf=csrf-value' })
    const { client, calls } = harness([new Response('{}'), new Response('{}')])
    await client.get('/api/v1/identity/me')
    await client.post('/api/v1/identity/me/access-pin', { pin: '123456' })
    expect(new Headers(calls[0]?.init.headers).has('X-CSRF-Token')).toBe(false)
    expect(new Headers(calls[1]?.init.headers).get('X-CSRF-Token')).toBe('csrf-value')
  })

  it('uses the response CSRF token when no readable cookie is available', async () => {
    const { client, calls } = harness([
      new Response('{}', { headers: { 'X-CSRF-Token': 'bootstrap-csrf' } }),
      new Response('{}'),
    ])
    await client.get('/api/v1/auth/session')
    await client.request({ method: 'DELETE', path: '/api/v1/identity/me/access-pin' })
    expect(new Headers(calls[1]?.init.headers).get('X-CSRF-Token')).toBe('bootstrap-csrf')
  })

  it('restores an expired access cookie once and retries the protected read', async () => {
    vi.stubGlobal('document', { cookie: 'hid_access_csrf=csrf-value' })
    const refreshSession = vi.fn(async () => { await fixture.client.post('/api/v1/auth/refresh') })
    const fixture = harness([
      new Response('{}', { status: 401 }),
      new Response(JSON.stringify({ actor: { kind: 'patient' } }), { headers: { 'X-CSRF-Token': 'rotated' } }),
      new Response(JSON.stringify({ patientId: 'patient-1' })),
    ], { refreshSession })
    await expect(fixture.client.get('/api/v1/identity/me')).resolves.toEqual({ patientId: 'patient-1' })
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(fixture.calls.map(call => new URL(call.url).pathname)).toEqual([
      '/api/v1/identity/me', '/api/v1/auth/refresh', '/api/v1/identity/me',
    ])
    expect(new Headers(fixture.calls[1]?.init.headers).get('X-CSRF-Token')).toBe('csrf-value')
  })

  // hid-system ends the session before a renewal, so a request still on its way when another request renewed the session
  // is refused though the browser holds a live one. Renewing again would end that one too, under the requests sent with it.
  it('says that the session was renewed since a refused request was sent, and that it was not for the one that renews', async () => {
    let csrf = 'first'
    const answers = new Map<string, (() => void)[]>()
    const seen: string[] = []
    const fetchImpl = vi.fn((url: string | URL | Request) => {
      const path = new URL(String(url)).pathname
      const sentWith = csrf
      return new Promise<Response>(resolve => {
        answers.set(path, [...answers.get(path) ?? [], () => {
          seen.push(`${path} ${sentWith}`)
          resolve(sentWith === csrf && csrf !== 'first' ? new Response(JSON.stringify({ path })) : new Response('{}', { status: 401 }))
        }])
      })
    })
    const refreshSession = vi.fn(async ({ renewedSince }: { renewedSince: boolean }) => { if (!renewedSince) csrf = `renewed-${csrf}` })
    const onUnauthorized = vi.fn()
    const client = createApiClient({ baseUrl: 'https://api.example.org', clientId: 'patient-web', sessionMode: 'cookie',
      fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, getCsrfToken: () => csrf, refreshSession, onUnauthorized })
    const answer = async (path: string) => {
      await vi.waitFor(() => expect(answers.get(path)?.length ?? 0).toBeGreaterThan(0))
      answers.get(path)!.shift()!()
    }

    const quick = client.get('/api/v1/quick')
    const slow = client.post('/api/v1/slow', {})
    await answer('/api/v1/quick')
    // The quick request has renewed the session and is on its way again; only now is the slow one refused.
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3))
    await answer('/api/v1/slow')
    await answer('/api/v1/slow')
    await answer('/api/v1/quick')

    await expect(quick).resolves.toEqual({ path: '/api/v1/quick' })
    await expect(slow).resolves.toEqual({ path: '/api/v1/slow' })
    expect(refreshSession.mock.calls).toEqual([[{ renewedSince: false }], [{ renewedSince: true }]])
    expect(seen).toEqual(['/api/v1/quick first', '/api/v1/slow first', '/api/v1/slow renewed-first', '/api/v1/quick renewed-first'])
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('repeats a request at most twice: once for the session renewed meanwhile, once for one it had to renew itself', async () => {
    let csrf = 0
    const refusals: boolean[] = []
    const onUnauthorized = vi.fn()
    // Every attempt is refused, and another window renews the session while each is on its way.
    const fetchImpl = vi.fn(async () => { csrf += 1; return new Response('{}', { status: 401 }) })
    const client = createApiClient({ baseUrl: 'https://api.example.org', clientId: 'patient-web', sessionMode: 'cookie',
      fetchImpl, sleep: async () => {}, getCsrfToken: () => String(csrf), onUnauthorized,
      refreshSession: async ({ renewedSince }) => { refusals.push(renewedSince) } })
    await expect(client.get('/api/v1/identity/me')).rejects.toMatchObject({ status: 401 })
    expect(refusals).toEqual([true])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)

    // Now only the first attempt is overtaken; the session the browser then holds is refused too.
    fetchImpl.mockClear(); refusals.length = 0
    fetchImpl.mockImplementationOnce(async () => { csrf += 1; return new Response('{}', { status: 401 }) })
      .mockImplementation(async () => new Response('{}', { status: 401 }))
    await expect(client.get('/api/v1/identity/me')).rejects.toMatchObject({ status: 401 })
    expect(refusals).toEqual([true, false])
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('tells a caller that judges its own refusal whether the session is still the one it asked with', () => {
    const document = { cookie: 'hid_access_csrf=one' }
    vi.stubGlobal('document', document)
    const asked = sessionMark()
    expect(asked).toBe('one')
    expect(sessionMark()).toBe(asked)
    document.cookie = 'theme=dark; hid_access_csrf=two'
    expect(sessionMark()).not.toBe(asked)
    document.cookie = 'theme=dark'
    expect(sessionMark()).toBeNull()
  })

  it('does not take a sign-out for a renewal: with no CSRF cookie left, the refusal is the session\'s own', async () => {
    const document = { cookie: 'hid_access_csrf=csrf-a' }
    vi.stubGlobal('document', document)
    const refusals: boolean[] = []
    const fetchImpl = vi.fn(async () => { document.cookie = ''; return new Response('{}', { status: 401 }) })
    const client = createApiClient({ baseUrl: 'https://api.example.org', clientId: 'patient-web', sessionMode: 'cookie',
      fetchImpl, sleep: async () => {},
      refreshSession: async ({ renewedSince }) => { refusals.push(renewedSince); throw new HidApiError(401, 'ended', { code: 'AUTHENTICATION_REQUIRED' }) } })
    await expect(client.get('/api/v1/identity/me')).rejects.toMatchObject({ status: 401 })
    expect(refusals).toEqual([false])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('returns a download with its readable headers and still reads a refused download as a problem', async () => {
    const { client, calls } = harness([
      new Response('account_id,email\r\n', { headers: { 'Content-Type': 'text/csv', 'X-HID-Export-Row-Count': '0' } }),
      new Response(JSON.stringify({ code: 'STEP_UP_REQUIRED', detail: 'Confirm', correlationId: 'corr-1' }),
        { status: 403, headers: { 'Content-Type': 'application/problem+json' } }),
    ])
    const download = await client.request<{ blob: Blob; headers: Headers }>({ method: 'POST',
      path: '/api/v1/admin/principals/export', body: { reason: 'Quarterly review' }, responseType: 'download' })
    expect(await download.blob.text()).toBe('account_id,email\r\n')
    expect(download.headers.get('X-HID-Export-Row-Count')).toBe('0')
    expect(new Headers(calls[0]?.init.headers).get('Accept')).toBe('*/*')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ reason: 'Quarterly review' }))
    await expect(client.request({ method: 'POST', path: '/api/v1/admin/principals/export',
      body: { reason: 'Another review' }, responseType: 'download' })).rejects.toMatchObject({ status: 403, code: 'STEP_UP_REQUIRED' })
  })

  it('does not restore the session or resend a code the backend rejected', async () => {
    const refreshSession = vi.fn(async () => undefined)
    const { client, calls } = harness([
      new Response(JSON.stringify({ code: 'MFA_INVALID_CODE', detail: 'The code is not valid' }), { status: 401 }),
      new Response(JSON.stringify({ code: 'AUTHENTICATION_REQUIRED', detail: 'Expired' }), { status: 401 }),
      new Response(JSON.stringify({ stepUpExpiresAt: '2026-10-08T12:05:00.000Z' })),
    ], { refreshSession })
    const keepCodeRejection = (error: { code: string }) => error.code !== 'MFA_INVALID_CODE'
    await expect(client.request({ method: 'POST', path: '/api/v1/admin/mfa/step-up', body: { code: '123456' },
      refreshOnUnauthorized: keepCodeRejection })).rejects.toMatchObject({ status: 401, code: 'MFA_INVALID_CODE' })
    expect(calls).toHaveLength(1)
    expect(refreshSession).not.toHaveBeenCalled()
    // An expired access token is still restored once for the same kind of request.
    await expect(client.request({ method: 'POST', path: '/api/v1/admin/mfa/step-up', body: { code: '654321' },
      refreshOnUnauthorized: keepCodeRejection })).resolves.toEqual({ stepUpExpiresAt: '2026-10-08T12:05:00.000Z' })
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(3)
  })

  it('passes a final 401 to onUnauthorized, except from a call that judges its own', async () => {
    const onUnauthorized = vi.fn()
    const refused = () => new Response(JSON.stringify({ code: 'AUTHENTICATION_REQUIRED', detail: 'Valid authentication is required' }), { status: 401 })
    const { client, calls } = harness([refused(), refused(), refused()], { onUnauthorized })
    await expect(client.request({ method: 'GET', path: '/api/v1/auth/session', reportUnauthorized: false }))
      .rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).not.toHaveBeenCalled()
    // Asked together, a call that judges its 401 and one that does not are not one read.
    await Promise.allSettled([
      client.request({ method: 'GET', path: '/api/v1/auth/session', reportUnauthorized: false }),
      client.get('/api/v1/auth/session'),
    ])
    expect(calls).toHaveLength(3)
    expect(onUnauthorized).toHaveBeenCalledOnce()
  })

  it('preserves domain data envelopes and reads Problem Details', async () => {
    const problem = { type: 'about:blank', title: 'Bad Request', status: 400,
      detail: 'One or more request fields are invalid.', code: 'VALIDATION_FAILED',
      correlationId: 'abc-123', errors: [{ field: 'email', messages: ['invalid'] }] }
    const { client } = harness([
      new Response(JSON.stringify({ data: [{ product_slug: 'ehr' }] })),
      new Response(JSON.stringify(problem), { status: 400,
        headers: { 'Content-Type': 'application/problem+json' } }),
    ])
    await expect(client.get('/api/v1/commercial/pricing')).resolves.toEqual({ data: [{ product_slug: 'ehr' }] })
    await expect(client.post('/api/v1/commercial/demo-requests', {})).rejects.toMatchObject({
      status: 400, code: 'VALIDATION_FAILED', detail: problem.detail,
      message: 'Some details weren’t accepted. Check them and try again.',
      requestId: 'abc-123', details: problem.errors,
    })
  })

  it('redacts patient UUIDs from transport logs', async () => {
    const warn = vi.fn()
    const patientId = '123e4567-e89b-42d3-a456-426614174000'
    const { client } = harness([new Response('{}', { status: 403 })], {
      logger: { debug: vi.fn(), warn, error: vi.fn() },
    })
    await expect(client.get(`/api/v1/ehr/patients/${patientId}/encounters`)).rejects.toMatchObject({ status: 403 })
    expect(JSON.stringify(warn.mock.calls)).not.toContain(patientId)
  })
})

describe('presigned document upload', () => {
  it('sends raw bytes and required signed headers without cookies', async () => {
    const calls: RequestInit[] = []
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {})
      return new Response(null, { status: 200 })
    })
    const body = new Blob(['clinical bytes'], { type: 'application/pdf' })
    await uploadPresignedObject({ url: 'https://storage.example.org/signed?token=secret', body,
      requiredHeaders: { 'content-type': 'application/pdf', 'x-amz-checksum-sha256': 'checksum' },
      fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(calls[0]?.body).toBe(body)
    expect(calls[0]?.credentials).toBe('omit')
    expect(new Headers(calls[0]?.headers).get('x-amz-checksum-sha256')).toBe('checksum')
  })

  // ehr-api's presigner (AWS SDK 3.1101.0) signs content-length, host and the encryption headers, and moves the
  // checksum and metadata into the query; S3 refuses an x-amz-* header the signature does not cover.
  it('does not send again as a header what the signed link already carries in its query', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return new Response(null, { status: 200 })
    })
    const url = 'https://docs.s3.eu-west-1.amazonaws.com/clinical/key?X-Amz-Algorithm=AWS4-HMAC-SHA256'
      + '&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&x-amz-checksum-sha256=Y2hlY2tzdW0%3D&x-amz-meta-declared-sha256=abc'
      + '&X-Amz-SignedHeaders=content-length%3Bhost%3Bx-amz-server-side-encryption&X-Amz-Signature=sig'
    await uploadPresignedObject({ url, body: new Blob(['scan'], { type: 'image/jpeg' }), fetchImpl: fetchImpl as unknown as typeof fetch,
      requiredHeaders: { 'content-type': 'image/jpeg', 'x-amz-checksum-sha256': 'Y2hlY2tzdW0=',
        'x-amz-meta-declared-sha256': 'abc', 'x-amz-server-side-encryption': 'AES256' } })
    const sent = new Headers(calls[0]?.init.headers)
    expect([...sent.keys()].sort()).toEqual(['content-type', 'x-amz-server-side-encryption'])
    expect(sent.get('x-amz-server-side-encryption')).toBe('AES256')
    // The link itself is sent exactly as signed.
    expect(calls[0]?.url).toBe(url)
  })

  it('refuses plain http to this machine unless the caller allows it (a local environment)', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }))
    await expect(uploadPresignedObject({ url: 'http://localhost:4566/bucket/signed',
      body: new Blob(['data']), requiredHeaders: {}, fetchImpl })).rejects.toMatchObject({ code: 'INVALID_UPLOAD_URL' })
    expect(fetchImpl).not.toHaveBeenCalled()
    await uploadPresignedObject({ url: 'http://localhost:4566/bucket/signed', allowLocalHttp: true,
      body: new Blob(['data']), requiredHeaders: {}, fetchImpl })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('refuses a link that is not a URL as an invalid link, not a TypeError', async () => {
    const fetchImpl = vi.fn()
    await expect(uploadPresignedObject({ url: 'not a url',
      body: new Blob(['data']), requiredHeaders: {}, fetchImpl })).rejects.toMatchObject({ code: 'INVALID_UPLOAD_URL' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses an insecure remote upload URL', async () => {
    const fetchImpl = vi.fn()
    await expect(uploadPresignedObject({ url: 'http://storage.example.org/signed',
      body: new Blob(['data']), requiredHeaders: {}, fetchImpl })).rejects.toMatchObject({
      code: 'INVALID_UPLOAD_URL',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('signed storage links', () => {
  it.each([
    'https://storage.example.org/bucket/key?X-Amz-Signature=abc',
  ])('accepts %s', url => {
    expect(assertSignedStorageUrl(url).href).toBe(url)
  })

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://storage.example.org/1',
    'ftp://storage.example.org/key',
    'http://storage.example.org/key',
    'https://user:secret@storage.example.org/key',
    'not a url',
  ])('refuses %s', url => {
    expect(() => assertSignedStorageUrl(url, { allowLocalHttp: true })).toThrow(HidApiError)
  })

  it.each(['http://localhost:4566/key', 'http://127.0.0.1:9000/key', 'http://[::1]:9000/key'])(
    'accepts plain http to this machine (%s) only when allowed', url => {
      expect(() => assertSignedStorageUrl(url)).toThrow(HidApiError)
      expect(assertSignedStorageUrl(url, { allowLocalHttp: true }).href).toBe(url)
    })

  it('names its refusal with the code and message the caller gives', () => {
    expect(() => assertSignedStorageUrl('javascript:alert(1)', { code: 'INVALID_DOWNLOAD_URL', message: 'Document could not be opened.' }))
      .toThrow(expect.objectContaining({ code: 'INVALID_DOWNLOAD_URL', message: 'Document could not be opened.' }))
  })
})
