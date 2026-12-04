import { afterEach, describe, expect, it } from 'vitest'
import { HidApiError } from '@hid/http'
import { learnFrom as learnAppointments } from '../ehr-blue/departments/appointments/appointmentRules'
import { learnFrom as learnEdBoard } from '../ehr-blue/departments/emergency/edRules'
import { reportProbeFailure } from '../probeFailure'
import { listenForReports } from './reports'

/**
 * A served probe (learn*Served) reports a failure only the browser sees, by its fixed code and the status only: no
 * answer, a timeout, an answer that could not be read, or a 4xx that is not an ordinary refusal. Never an ordinary
 * refusal (400, 401, 403, 404, 409, 429), a cancelled request, or a server failure (5xx), which the backend and AWS count.
 */

let reports: ReturnType<typeof listenForReports> | null = null
afterEach(() => { reports?.stop(); reports = null })

describe('reportProbeFailure', () => {
  it('reports an answer that is not the contract\'s and an unexpected 4xx, by its code and status only', () => {
    reports = listenForReports()
    reportProbeFailure('BILLING_PROBE_FAILED', new HidApiError(502, 'x', { code: 'INVALID_RESPONSE', detail: 'ada@example.com' }))
    reportProbeFailure('SHARE_PROBE_FAILED', new HidApiError(405, 'x', { code: 'METHOD_NOT_ALLOWED' }))
    reportProbeFailure('WEB_PUSH_PROBE_FAILED', new HidApiError(410, 'x'))
    reportProbeFailure('READING_QUALITY_PROBE_FAILED', new TypeError('Cannot read properties of undefined'))
    expect(reports.tags().map(({ code, status }) => [code, status])).toEqual([
      ['BILLING_PROBE_FAILED', '502'], ['SHARE_PROBE_FAILED', '405'], ['WEB_PUSH_PROBE_FAILED', '410'],
      ['READING_QUALITY_PROBE_FAILED', undefined],
    ])
    expect(reports.sent()).not.toContain('ada@example.com')
    expect(reports.sent()).not.toContain('Cannot read')
  })

  it('reports no answer and a timeout, which only the browser sees, by the status only', () => {
    reports = listenForReports()
    reportProbeFailure('BILLING_PROBE_FAILED', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    reportProbeFailure('SHARE_PROBE_FAILED', new HidApiError(408, 'x', { code: 'REQUEST_TIMEOUT' }))
    expect(reports.tags().map(({ code, status }) => [code, status])).toEqual([['BILLING_PROBE_FAILED', '0'], ['SHARE_PROBE_FAILED', '408']])
  })

  it('reports no "not served" answer, no ordinary refusal, no cancellation, and no server failure', () => {
    reports = listenForReports()
    for (const caught of [
      new HidApiError(404, 'x'),
      new HidApiError(503, 'x', { code: 'FEATURE_NOT_AVAILABLE' }),
      new HidApiError(503, 'x', { code: 'APPOINTMENTS_NOT_AVAILABLE' }),
      // The production gateway's name for every upstream 503, switched-off features included.
      new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }),
      new HidApiError(500, 'x', { code: 'INTERNAL_ERROR' }),
      new HidApiError(502, 'x', { code: 'BAD_GATEWAY' }),
      new HidApiError(504, 'x', { code: 'GATEWAY_TIMEOUT' }),
      new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }),
      new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }),
      new HidApiError(401, 'x'),
      new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }),
      new HidApiError(409, 'x', { code: 'REQUEST_IN_PROGRESS' }),
      new HidApiError(429, 'x'),
      new DOMException('Aborted', 'AbortError'),
    ]) reportProbeFailure('BILLING_PROBE_FAILED', caught)
    expect(reports.codes()).toEqual([])
  })
})

describe('the probes', () => {
  it('appointments: report only what says nothing either way', () => {
    reports = listenForReports()
    learnAppointments()
    learnAppointments(new HidApiError(503, 'x', { code: 'APPOINTMENTS_NOT_AVAILABLE' }))
    learnAppointments(new HidApiError(500, 'x', { code: 'INTERNAL_ERROR' }))
    // A write's ordinary refusals, which learnFrom hears too, are never a probe failure.
    learnAppointments(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    learnAppointments(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    learnAppointments(new HidApiError(429, 'x'))
    learnAppointments(new HidApiError(502, 'x', { code: 'INVALID_RESPONSE' }))
    expect(reports.codes()).toEqual(['APPOINTMENTS_PROBE_FAILED'])
  })

  it('the emergency board: reports a failure that is not an API answer', () => {
    reports = listenForReports()
    learnEdBoard(new HidApiError(503, 'x', { code: 'ED_BOARD_NOT_AVAILABLE' }))
    learnEdBoard(new TypeError('x'))
    expect(reports.codes()).toEqual(['ED_BOARD_PROBE_FAILED'])
  })
})
