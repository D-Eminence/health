import { describe, expect, it } from 'vitest'
import { parseSecurityScan } from '../api'

/** The security scan's answer keeps its state and two times only: never a finding, a CVE or an image digest. */
describe('parseSecurityScan', () => {
  it('reads the monitor\'s states, in its own words and ours', () => {
    const times = { lastCheckInAt: '2026-12-02T01:05:00.000Z', nextCheckInAt: '2026-12-03T01:00:00.000Z' }
    expect(['ok', 'error', 'failed', 'missed', 'in_progress', 'running', 'timeout', 'timed_out'].map(state => parseSecurityScan({ state, ...times }).state))
      .toEqual(['ok', 'failed', 'failed', 'missed', 'running', 'running', 'timed_out', 'timed_out'])
  })

  it('reads a monitor environment\'s own statuses too: a missed check-in is missed, never a read that failed', () => {
    const times = { lastCheckInAt: null, nextCheckInAt: null }
    expect(['missed_checkin', 'disabled', 'active', 'unknown'].map(state => parseSecurityScan({ state, ...times }).state))
      .toEqual(['missed', 'paused', 'not_known', 'not_known'])
  })

  it('keeps nothing but the state and the two times', () => {
    const read = parseSecurityScan({ state: 'error', lastCheckInAt: '2026-12-02T01:05:00.000Z', nextCheckInAt: null,
      findings: [{ id: 'CVE-2026-0001', image: 'sha256:abc' }], digest: 'sha256:abc', log: 'trivy output' })
    expect(read).toEqual({ state: 'failed', lastCheckInAt: '2026-12-02T01:05:00.000Z', nextCheckInAt: null })
  })

  it('reads a time that is not one as unknown, and refuses an answer with no known state', () => {
    expect(parseSecurityScan({ state: 'ok', lastCheckInAt: 'yesterday', nextCheckInAt: 5 })).toEqual({ state: 'ok', lastCheckInAt: null, nextCheckInAt: null })
    for (const value of [null, 'ok', {}, { state: 'broken' }, { state: 'OK' }, { state: '__proto__' }]) expect(() => parseSecurityScan(value)).toThrow()
  })
})
