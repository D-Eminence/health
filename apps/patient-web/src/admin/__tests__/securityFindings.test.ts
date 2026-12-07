import { describe, expect, it } from 'vitest'
import { parseSecurityFindings } from '../api'
import { findingReason } from '../SystemHealth'
import { DEBIAN_FINDING, FINDINGS } from './healthFixtures'

type Row = (typeof FINDINGS.data.findings)[number]
const withRows = (rows: unknown[], data: Record<string, unknown> = {}) => ({ state: 'ok', data: { ...FINDINGS.data, findings: rows, ...data } })
const row = (change: Partial<Record<keyof Row, unknown>> & Record<string, unknown>) => ({ ...FINDINGS.data.findings[0]!, ...change })

/** The security scan findings keep their contract's fields only, and any row that is not one hides the whole list. */
describe('parseSecurityFindings', () => {
  it('reads the report of the contract as it is', () => {
    expect(parseSecurityFindings(FINDINGS)).toEqual(FINDINGS)
  })

  it('keeps nothing beyond the contract', () => {
    const parsed = parseSecurityFindings({ state: 'ok', data: { ...FINDINGS.data, schema: 'hid.daily-image-rescan-findings/v1', runId: '1',
      digestPrefix: '0123456789ab', services: [{ ...FINDINGS.data.services[0]!, digestPrefix: '0123456789ab', rawHighCritical: 3 }],
      findings: [row({ purl: 'pkg:deb/example', namespace: 'example:distro', imageUri: 'example.test/image@sha256:00' })] } })
    expect(parsed).toEqual({ state: 'ok', data: { ...FINDINGS.data, services: [FINDINGS.data.services[0]], findings: [FINDINGS.data.findings[0]] } })
    expect(JSON.stringify(parsed)).not.toMatch(/schema|runId|digestPrefix|rawHighCritical|purl|namespace|imageUri|sha256/)
  })

  it('reads the whole list as unreadable when one row has a severity, weakness id or service that is not one', () => {
    for (const bad of [row({ severity: 'Medium' }), row({ severity: undefined }), row({ id: 'not an id' }), row({ id: 'arn:aws:s3:::x' }),
      row({ service: 'Gateway Service' }), row({ service: null }), 'CVE-0000-0003']) {
      expect(parseSecurityFindings(withRows([FINDINGS.data.findings[1], bad]))).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    }
  })

  it('reads an answer that is not the contract’s shape as unreadable, never as an empty list', () => {
    for (const value of [null, 'findings', [], { state: 'ok' }, { state: 'ok', data: { ...FINDINGS.data, findings: undefined } },
      { state: 'ok', data: { ...FINDINGS.data, status: 'missed' } }, { state: 'ok', data: { ...FINDINGS.data, counts: { high: 1 } } },
      { state: 'ok', data: { ...FINDINGS.data, generatedAt: 'yesterday' } }, { state: 'ok', data: { ...FINDINGS.data, stale: 'no' } },
      { state: 'ok', data: { ...FINDINGS.data, services: [{ service: 'gateway' }] } }]) {
      expect(parseSecurityFindings(value)).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    }
  })

  it('keeps a fixed reason for an unavailable list, and nothing else', () => {
    expect(parseSecurityFindings({ state: 'unavailable', reason: 'NOT_FOUND' })).toEqual({ state: 'unavailable', reason: 'NOT_FOUND' })
    expect(parseSecurityFindings({ state: 'unavailable', reason: 'NoSuchKey: arn:aws:s3:::example-bucket/reports/latest.json' }))
      .toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
  })

  it('links an advisory only on a known https site', () => {
    const link = (advisoryUrl: unknown) => {
      const parsed = parseSecurityFindings(withRows([row({ advisoryUrl })]))
      return parsed.state === 'ok' ? parsed.data.findings[0]!.advisoryUrl : 'unreadable'
    }
    expect(link('https://nvd.nist.gov/vuln/detail/CVE-0000-0002')).toBe('https://nvd.nist.gov/vuln/detail/CVE-0000-0002')
    expect(link('https://osv.dev/vulnerability/CVE-0000-0002')).toBe('https://osv.dev/vulnerability/CVE-0000-0002')
    for (const url of ['http://nvd.nist.gov/vuln/detail/CVE-0000-0002', 'https://example.test/CVE-0000-0002', 'https://github.com/example/repo',
      'javascript:alert(1)', 'https://user:pass@nvd.nist.gov/', 'https://nvd.nist.gov:8443/', 'https://nvd.nist.gov.example.test/', 'not a url', 42]) {
      expect(link(url)).toBeNull()
    }
  })

  it('drops text that names an AWS resource, and keeps fixed-in versions that are plain text', () => {
    const parsed = parseSecurityFindings(withRows([row({ package: 'arn:aws:s3:::hid-production-rescan-reports-x/reports/latest.json',
      installed: 's3://example-bucket/report.md', fixedIn: ['1.0.0-2', 'arn:aws:kms:eu-west-1:000000000000:key/x', 'line\nbreak', 7, '1.0.1'] })]))
    expect(parsed.state).toBe('ok')
    const finding = parsed.state === 'ok' ? parsed.data.findings[0]! : null
    expect(finding).toMatchObject({ package: null, installed: null, fixedIn: ['1.0.0-2', '1.0.1'] })
    expect(JSON.stringify(parsed)).not.toMatch(/arn:|rescan-reports|s3:\/\//)
  })

  it('keeps Debian package names and versions, with their + and ~, as they are', () => {
    const parsed = parseSecurityFindings(withRows([DEBIAN_FINDING, row({ installed: '3.0.11-1~deb12u2', fixedIn: ['3.0.11-1~deb12u3', '>=1.2 <2.0', '^1.2.4'] })]))
    expect(parsed.state).toBe('ok')
    const [debian, other] = parsed.state === 'ok' ? parsed.data.findings : []
    expect(debian).toEqual(DEBIAN_FINDING)
    expect(other).toMatchObject({ installed: '3.0.11-1~deb12u2', fixedIn: ['3.0.11-1~deb12u3', '>=1.2 <2.0', '^1.2.4'] })
  })

  it('drops a package or version with control or bidirectional formatting characters, or that is empty or too long', () => {
    const read = (change: Record<string, unknown>) => {
      const parsed = parseSecurityFindings(withRows([row(change)]))
      return parsed.state === 'ok' ? parsed.data.findings[0] : null
    }
    for (const bad of ['', ' 1.0', '1.0\u0000', '1.0\u007f', '1.0\u0085', '1.0\u200e', '1.0\u202e', '1.0\u2066']) {
      expect(read({ package: bad, installed: bad, fixedIn: [bad, '1.0.1'] })).toMatchObject({ package: null, installed: null, fixedIn: ['1.0.1'] })
    }
    expect(read({ package: 'x'.repeat(215), installed: '1'.repeat(129), fixedIn: ['1'.repeat(129)] })).toMatchObject({ package: null, installed: null, fixedIn: [] })
  })

  it('reads the whole list as unreadable when a service is not one the daily rescan judges', () => {
    for (const service of ['hid-production-rescan-reports-123-eu-west-1', 'example-api', 'notifications-api']) {
      expect(parseSecurityFindings(withRows([row({ service })]))).toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
      expect(parseSecurityFindings(withRows(FINDINGS.data.findings, { services: [{ ...FINDINGS.data.services[0]!, service }] })))
        .toEqual({ state: 'unavailable', reason: 'UNREADABLE' })
    }
    for (const service of ['database-migration', 'workload-token-agent', 'support-api']) {
      expect(parseSecurityFindings(withRows([row({ service })])).state).toBe('ok')
    }
  })

  it('keeps an unknown reason only as a code, which the page says in general words', () => {
    const reason = (reasonCode: unknown) => {
      const parsed = parseSecurityFindings(withRows([row({ reasonCode })]))
      return parsed.state === 'ok' ? parsed.data.findings[0]!.reasonCode : 'unreadable'
    }
    expect(reason('SOMETHING_NEW')).toBe('SOMETHING_NEW')
    expect(reason('the assessment VEX was not applied to this match')).toBe('UNKNOWN')
    expect(reason(undefined)).toBe('UNKNOWN')
    expect(findingReason('SOMETHING_NEW')).toBe('Not covered by a review.')
    expect(findingReason('UNKNOWN')).toBe('Not covered by a review.')
    expect(findingReason('CRITICAL_NOT_ADMITTED')).toBe('Critical weaknesses are never accepted.')
    expect(findingReason('VEX_REFUSED')).toBe('The review could not be applied.')
  })

  it('reads a fix state it does not know as unknown', () => {
    const parsed = parseSecurityFindings(withRows([row({ fixState: 'maybe' })]))
    expect(parsed.state === 'ok' ? parsed.data.findings[0]!.fixState : null).toBe('unknown')
  })
})
