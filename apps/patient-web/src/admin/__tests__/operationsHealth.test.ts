import { describe, expect, it } from 'vitest'
import { parseActivity, parseOperationsHealth, publicPagePath } from '../api'
import { HEALTH } from './healthFixtures'

/** The System health snapshot and the activity additions keep their contract's fields only, and never read a gap as zero. */
describe('parseOperationsHealth', () => {
  it('reads every section of the contract', () => {
    const health = parseOperationsHealth(HEALTH)
    expect(health.generatedAt).toBe(HEALTH.generatedAt)
    expect(health.alarms).toEqual(HEALTH.alarms)
    expect(health.services).toEqual(HEALTH.services)
    expect(health.abnormalities).toEqual(HEALTH.abnormalities)
    expect(health.jobs).toEqual(HEALTH.jobs)
    expect(health.documentScanning).toEqual(HEALTH.documentScanning)
    expect(health.securityScan).toEqual(HEALTH.securityScan)
    expect(health.release).toEqual(HEALTH.release)
    expect(health.cost).toEqual({ state: 'unavailable', reason: 'NOT_CONFIGURED' })
  })

  it('reads a section that is missing or not its shape as unavailable, never as zero, and leaves the others', () => {
    const health = parseOperationsHealth({ ...HEALTH, alarms: { state: 'ok', data: { firingCount: '3' } }, events: undefined,
      jobs: { state: 'ok', data: { items: 'none' } }, securityScan: { state: 'ok', data: { status: 'ok' } } })
    expect(health.alarms).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    expect(health.events).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    expect(health.jobs).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    expect(health.securityScan).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    expect(health.services.state).toBe('ok')
  })

  it('keeps nothing beyond the contract: no extra field, no free-text reason, no correlation id', () => {
    const health = parseOperationsHealth({ ...HEALTH,
      messages: { state: 'ok', data: { failed24h: 1, byCode: [{ code: 'OTP_SEND_FAILED', count: 1, correlationId: 'hid_web_x', recipient: 'ada@example.com' },
        { code: 'free text with ada@example.com', count: 1 }] } },
      database: { state: 'unavailable', reason: 'AccessDenied: arn:aws:iam::123456789012:role/x' } })
    expect(health.messages).toEqual({ state: 'ok', data: { failed24h: 1, byCode: [{ code: 'OTP_SEND_FAILED', count: 1 }] } })
    expect(health.database).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    expect(JSON.stringify(health)).not.toMatch(/ada@example|hid_web_x|arn:aws/)
  })

  it('reads failure codes of up to 80 characters, as identity-api keeps them, and leaves out anything else', () => {
    const longest = `A${'B'.repeat(79)}`
    const rows = [{ code: longest, count: 2 }, { code: `${longest}C`, count: 1 }, { code: 'A', count: 1 }, { code: 'otp_send_failed', count: 1 }]
    const health = parseOperationsHealth({ ...HEALTH,
      messages: { state: 'ok', data: { failed24h: 5, byCode: rows } },
      abnormalities: { state: 'ok', data: { windowHours: 24, total: 5, byCode: rows } } })
    expect(health.messages).toEqual({ state: 'ok', data: { failed24h: 5, byCode: [{ code: longest, count: 2 }] } })
    expect(health.abnormalities).toEqual({ state: 'ok', data: { windowHours: 24, total: 5, byCode: [{ code: longest, count: 2 }] } })
  })

  it('reads abnormalities that are missing or not their shape as unavailable, never as zero', () => {
    expect(parseOperationsHealth({ ...HEALTH, abnormalities: undefined }).abnormalities).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    expect(parseOperationsHealth({ ...HEALTH, abnormalities: { state: 'ok', data: { windowHours: 24, byCode: [] } } }).abnormalities)
      .toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    expect(parseOperationsHealth({ ...HEALTH, abnormalities: { state: 'unavailable', reason: 'AWS_ACCESS_DENIED' } }).abnormalities)
      .toEqual({ state: 'unavailable', reason: 'AWS_ACCESS_DENIED' })
  })

  it('keeps document scanning when only the pending count is not known, and still refuses a figure that is not a count', () => {
    expect(parseOperationsHealth({ ...HEALTH, documentScanning: { state: 'ok', data: { pending: null, threatsFound: 1, needsPerson: 2 } } }).documentScanning)
      .toEqual({ state: 'ok', data: { pending: null, threatsFound: 1, needsPerson: 2 } })
    for (const data of [{ pending: -1, threatsFound: 0, needsPerson: 0 }, { pending: 0, threatsFound: null, needsPerson: 0 }, { threatsFound: 0, needsPerson: 0 }]) {
      expect(parseOperationsHealth({ ...HEALTH, documentScanning: { state: 'ok', data } }).documentScanning)
        .toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    }
  })

  it('reads a scheduled job that is switched off, and refuses a state outside the contract', () => {
    const health = parseOperationsHealth({ ...HEALTH, jobs: { state: 'ok', data: { items: [
      { name: 'appointment-reminder-sweep', lastCompletedAt: null, state: 'off' }, { name: 'patient-lifecycle-sweep', lastCompletedAt: null, state: 'not_monitored' }] } } })
    expect(health.jobs).toEqual({ state: 'ok', data: { items: [{ name: 'appointment-reminder-sweep', lastCompletedAt: null, state: 'off' }] } })
  })

  it('refuses an answer that is not an object at all', () => {
    for (const value of [null, 'ok', [], 5]) expect(() => parseOperationsHealth(value)).toThrow()
  })
})

describe('parseActivity', () => {
  const BASE = { days: 30, generatedAt: '2026-12-03T09:00:00Z', people: {}, care: {}, migrateAsk: {}, daily: [], recentSignups: [], recentUploads: [] }

  it('keeps the existing answer as it is, and adds the new series and the website visits when they are their shape', () => {
    const read = parseActivity({ ...BASE,
      registrationsCompleted: { total: 4, byDay: [{ day: '2026-12-01', count: 4 }] },
      appointmentsBooked: { total: 'many', byDay: [] },
      activeAccounts: { daily: [{ day: '2026-12-01', count: 9 }, { day: 'yesterday', count: 1 }] },
      webVisits: { state: 'ok', data: { visits: 10, pageViews: 25, byDay: [{ day: '2026-12-01', visits: 10, pageViews: 25 }],
        countries: [{ country: 'NG', visits: 9 }, { country: 'Nigeria', visits: 1 }],
        topPages: [{ path: '/', pageViews: 12 }, { path: '/verify/123e4567-e89b-12d3-a456-426614174000', pageViews: 3 },
          { path: '/verify/9f86d081884c7d659a2feaa0c55ad015', pageViews: 2 }, { path: '/blog/setting-up-your-facility?ref=x', pageViews: 4 }],
        referrers: [{ host: 'Google.com', visits: 3 }, { host: 'https://evil.example/path', visits: 1 }], directVisits: 5 } },
    })
    expect(read.people).toEqual({})
    expect(read.registrationsCompleted).toEqual({ total: 4, byDay: [{ day: '2026-12-01', count: 4 }] })
    expect(read.appointmentsBooked).toBeUndefined()
    expect(read.activeAccounts).toEqual({ daily: [{ day: '2026-12-01', count: 9 }] })
    expect(read.webVisits).toEqual({ state: 'ok', data: { visits: 10, pageViews: 25, byDay: [{ day: '2026-12-01', visits: 10, pageViews: 25 }],
      countries: [{ country: 'NG', visits: 9 }],
      topPages: [{ path: '/', pageViews: 12 }, { path: '/verify/:id', pageViews: 5 }, { path: '/blog/setting-up-your-facility', pageViews: 4 }],
      referrers: [{ host: 'google.com', visits: 3 }], directVisits: 5 } })
  })

  it('reads website visits without the direct visits count as unreadable, never as zero', () => {
    const data = { visits: 10, pageViews: 25, byDay: [], countries: [], topPages: [], referrers: [] }
    expect(parseActivity({ ...BASE, webVisits: { state: 'ok', data } }).webVisits).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    expect(parseActivity({ ...BASE, webVisits: { state: 'ok', data: { ...data, directVisits: 0 } } }).webVisits)
      .toEqual({ state: 'ok', data: { ...data, directVisits: 0 } })
  })

  it('reads a care or Migrate figure the backend cannot measure as null (not measured), never as zero', () => {
    const read = parseActivity({ ...BASE,
      care: { healthRecords: null, visits: 486, labRequests: '12', prescriptions: -1, emergencyAccess: 31, outreachSignups: 58 },
      migrateAsk: { pagesRead: 1140, questionsAnswered: null, answersWithSourcesPct: null } })
    expect(read.care).toEqual({ healthRecords: null, visits: 486, labRequests: null, prescriptions: null, emergencyAccess: 31, outreachSignups: 58 })
    expect(read.migrateAsk).toEqual({ pagesRead: 1140, recordsMoved: null, questionsAnswered: null, answersWithSourcesPct: null })
  })

  it('reads website visits that are not available, and an answer without the additions as before', () => {
    expect(parseActivity({ ...BASE, webVisits: { state: 'unavailable', reason: 'NOT_CONFIGURED' } }).webVisits)
      .toEqual({ state: 'unavailable', reason: 'NOT_CONFIGURED' })
    const before = parseActivity(BASE)
    expect(Object.keys(before).sort()).toEqual(Object.keys(BASE).sort())
  })
})

describe('publicPagePath', () => {
  it('shows every id-like segment as :id, and keeps readable page names', () => {
    expect(publicPagePath('/card/123e4567-e89b-12d3-a456-426614174000')).toBe('/card/:id')
    expect(publicPagePath('/invite/aGVsbG8td29ybGQtdG9rZW4tMTIz')).toBe('/invite/:id')
    expect(publicPagePath('/invite/Ab3dEf-Gh5jKl-Mn7pQr-St9vWx')).toBe('/invite/:id')
    expect(publicPagePath('/order/HID-1234567')).toBe('/order/:id')
    expect(publicPagePath('/reset/abc%40example.com')).toBe('/reset/:id')
    expect(publicPagePath('/blog/how-to-register-your-clinic-in-lagos')).toBe('/blog/how-to-register-your-clinic-in-lagos')
    expect(publicPagePath('/pricing?plan=x#top')).toBe('/pricing')
    expect(publicPagePath('/')).toBe('/')
    expect(publicPagePath('https://evil.example/')).toBeNull()
  })
})
