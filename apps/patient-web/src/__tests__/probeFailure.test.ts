import { afterEach, describe, expect, it } from 'vitest'
import { HidApiError } from '@hid/http'
import { learnFrom as learnAppointments } from '../ehr-blue/departments/appointments/appointmentRules'
import { learnFrom as learnEdBoard } from '../ehr-blue/departments/emergency/edRules'
import { reportProbeFailure } from '../probeFailure'
import { listenForReports } from './reports'

/**
 * A served probe (learn*Served) reports an answer it cannot learn from by its fixed code and the status only: anything
 * but a 404 or a 503 that says the feature is switched off, a cancelled request, no answer (API_NETWORK's) or a 401.
 */

let reports: ReturnType<typeof listenForReports> | null = null
afterEach(() => { reports?.stop(); reports = null })

describe('reportProbeFailure', () => {
  it('reports a 5xx, a 403, a 400 and an answer that is not the contract\'s, by its code and status only', () => {
    reports = listenForReports()
    reportProbeFailure('BILLING_PROBE_FAILED', new HidApiError(500, 'x', { detail: 'ada@example.com' }))
    reportProbeFailure('SHARE_PROBE_FAILED', new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    reportProbeFailure('WEB_PUSH_PROBE_FAILED', new HidApiError(400, 'x'))
    reportProbeFailure('READING_QUALITY_PROBE_FAILED', new TypeError('Cannot read properties of undefined'))
    reportProbeFailure('APPOINTMENTS_PROBE_FAILED', new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }))
    expect(reports.tags().map(({ code, status }) => [code, status])).toEqual([
      ['BILLING_PROBE_FAILED', '500'], ['SHARE_PROBE_FAILED', '403'], ['WEB_PUSH_PROBE_FAILED', '400'],
      ['READING_QUALITY_PROBE_FAILED', undefined], ['APPOINTMENTS_PROBE_FAILED', '503'],
    ])
    expect(reports.sent()).not.toContain('ada@example.com')
    expect(reports.sent()).not.toContain('Cannot read')
  })

  it('reports no "not served" answer, no cancellation, no missing answer and no ended session', () => {
    reports = listenForReports()
    for (const caught of [
      new HidApiError(404, 'x'),
      new HidApiError(503, 'x', { code: 'FEATURE_NOT_AVAILABLE' }),
      new HidApiError(503, 'x', { code: 'APPOINTMENTS_NOT_AVAILABLE' }),
      new HidApiError(503, 'x', { code: 'ED_BOARD_NOT_AVAILABLE' }),
      new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }),
      new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }),
      new HidApiError(401, 'x'),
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
    expect(reports.codes()).toEqual(['APPOINTMENTS_PROBE_FAILED'])
  })

  it('the emergency board: reports a failure that is not an API answer', () => {
    reports = listenForReports()
    learnEdBoard(new HidApiError(503, 'x', { code: 'ED_BOARD_NOT_AVAILABLE' }))
    learnEdBoard(new TypeError('x'))
    expect(reports.codes()).toEqual(['ED_BOARD_PROBE_FAILED'])
  })
})
