import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test' }) }))
// The staff client binds fetch when its module loads, so each test loads it afresh.
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

/*
 * What "Follow-up needed" asks and reads (hid-system#447), through the real staff client with only the network stubbed (on
 * example.test). Fictional data only.
 */
async function staffClient(answers: Array<{ body?: unknown; status?: number }>) {
  const sent: Array<{ url: URL; method: string; headers: Headers; cache?: RequestCache }> = []
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init: RequestInit) => {
    sent.push({ url: new URL(String(url)), method: String(init.method), headers: new Headers(init.headers), cache: init.cache })
    const { body, status = 200 } = answers.shift() ?? { status: 500, body: {} }
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' } })
  }))
  const { setStaffSessionReady } = await import('../../../../staff/session')
  setStaffSessionReady(true)
  const { staffApi } = await import('../../../../staff/api')
  return { sent, staffApi }
}

const FACILITY = 'facility-demo-hospital'
const CAMPAIGN = 'a0000000-0000-4000-8000-0000000000c1'
const waiting = { caseId: 'case-1', fullName: 'Patient One', ageYears: 34, phone: null, campaignId: CAMPAIGN, waitingSince: '2026-12-17T09:40:00.000Z', missing: ['referredTo'] }

describe('“Follow-up needed” on the wire', () => {
  it('asks for everyone, one campaign’s, or the next page, at the working facility', async () => {
    const { sent, staffApi } = await staffClient([{ body: { items: [waiting], total: 2, nextCursor: 'cursor-2' } }, { body: { items: [], total: 0 } }])
    expect(await staffApi.outreachFollowUps(FACILITY)).toEqual({ items: [waiting], total: 2, nextCursor: 'cursor-2' })
    await staffApi.outreachFollowUps(FACILITY, { campaignId: CAMPAIGN, limit: 20, before: 'cursor-2' })
    expect(sent.map(request => [request.method, request.url.pathname, Object.fromEntries(request.url.searchParams)])).toEqual([
      ['GET', '/api/v1/outreach/sensitive-follow-ups', {}],
      ['GET', '/api/v1/outreach/sensitive-follow-ups', { campaignId: CAMPAIGN, limit: '20', before: 'cursor-2' }],
    ])
    expect(sent[0]!.headers.get('X-Facility-ID')).toBe(FACILITY)
  })

  it.each([503, 500])('is asked once when Outreach answers %i: trying again is left to the person', async status => {
    const { sent, staffApi } = await staffClient([{ status, body: { status, code: 'UPSTREAM_UNAVAILABLE' } }, { body: { items: [], total: 0 } }])
    await expect(staffApi.outreachFollowUps(FACILITY)).rejects.toMatchObject({ status })
    expect(sent).toHaveLength(1)
  })

  it('refuses an answer that is not the list, rather than say no one is waiting', async () => {
    for (const body of [{}, { items: null, total: 0 }, { items: [null], total: 1 }, [waiting]]) {
      const { staffApi } = await staffClient([{ body }])
      await expect(staffApi.outreachFollowUps(FACILITY)).rejects.toThrow(/shape/)
      vi.unstubAllGlobals(); vi.resetModules()
    }
  })
})
