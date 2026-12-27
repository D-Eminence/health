/** A System health snapshot (GET /admin/operations/health), as identity-api sends it: fictional figures. */
export const HEALTH = {
  generatedAt: '2026-12-03T09:00:00.000Z',
  alarms: { state: 'ok', data: { firingCount: 1, okCount: 41, firing: [{ name: 'hid-staging-appointment-reminder-sweep-heartbeat', group: 'jobs', since: '2026-12-03T08:25:00.000Z' }] } },
  services: { state: 'ok', data: { items: [{ name: 'identity-api', running: 2, desired: 2 }, { name: 'ocr-worker', running: 0, desired: 1 }] } },
  errors: { state: 'ok', data: { windowHours: 24, byService: [{ service: 'ehr-api', serverErrors: 3 }], gatewayErrorRatePct: 0.02 } },
  messages: { state: 'ok', data: { failed24h: 2, byCode: [{ code: 'PATIENT_RECIPIENT_LOOKUP_FAILED', count: 2 }] } },
  abnormalities: { state: 'ok', data: { windowHours: 24, total: 8, byCode: [{ code: 'NIN_CHECK_FAILED', count: 5 },
    { code: 'NOTIFICATION_WORKLOAD_TOKEN_UNAVAILABLE', count: 2 }, { code: 'UNSPECIFIED', count: 1 }] } },
  events: { state: 'ok', data: { pending: 4, retrying: 1, failedTerminal: 0 } },
  jobs: { state: 'ok', data: { items: [{ name: 'appointment-reminder-sweep', lastCompletedAt: '2026-12-03T08:19:00.000Z', state: 'late' },
    { name: 'consultation-draft-sweep', lastCompletedAt: '2026-12-03T08:55:00.000Z', state: 'ok' },
    { name: 'verification-quota-prune', lastCompletedAt: '2026-12-03T08:10:00.000Z', state: 'ok' },
    { name: 'outreach-retention-sweep', lastCompletedAt: null, state: 'off' }] } },
  database: { state: 'ok', data: { cpuPct: 14.2, freeStorageGiB: 71.5, connections: 38 } },
  backups: { state: 'ok', data: { lastJobAt: '2026-12-03T02:00:00.000Z', lastState: 'COMPLETED' } },
  documentScanning: { state: 'ok', data: { pending: 0, threatsFound: 0, needsPerson: 1 } },
  release: { state: 'ok', data: { backend: { releaseId: 'r-20261202-1', status: 'deployed', at: '2026-12-02T13:00:00.000Z' }, website: { releaseId: 'w-1', status: 'rolled_back', at: '2026-12-02T15:00:00.000Z' } } },
  securityScan: { state: 'ok', data: { status: 'clean', generatedAt: '2026-12-03T01:05:00.000Z', scannedCount: 12, notScannedCount: 0,
    grypeDbBuilt: '2026-12-02T00:00:00.000Z', approvalsExpireAt: '2027-03-12', findingsHigh: 0, findingsCritical: 0 } },
  cost: { state: 'unavailable', reason: 'NOT_CONFIGURED' },
}

/**
 * The security scan findings (GET /admin/operations/security-findings), as identity-api sends them: fictional ids,
 * packages and versions, and the rows deliberately not in the page's order.
 */
export const FINDINGS = {
  state: 'ok',
  data: {
    generatedAt: '2026-12-03T01:05:00.000Z', status: 'findings', stale: false, grypeDbBuilt: '2026-12-02T00:00:00.000Z', approvalsExpireAt: '2027-03-12',
    counts: { scanned: 13, notScanned: 1, high: 2, critical: 1 },
    services: [{ service: 'gateway', scanned: true, notScannedCode: null, revision: 'abcdef012345' },
      { service: 'ehr-api', scanned: true, notScannedCode: null, revision: null },
      { service: 'workload-token-agent', scanned: false, notScannedCode: 'ECR_PULL_REFUSED', revision: null }],
    findings: [
      { service: 'gateway', id: 'CVE-0000-0002', severity: 'High', package: 'example-tls', packageType: 'deb', installed: '1.0.0-1',
        fixedIn: [], fixState: 'not-fixed', reasonCode: 'NOT_ASSESSED', advisoryUrl: 'https://nvd.nist.gov/vuln/detail/CVE-0000-0002' },
      { service: 'ehr-api', id: 'GHSA-2222-3333-4444', severity: 'High', package: 'example-parser', packageType: 'npm', installed: '2.0.0',
        fixedIn: ['2.0.1'], fixState: 'fixed', reasonCode: 'ASSESSMENT_EXPIRED', advisoryUrl: null },
      { service: 'gateway', id: 'CVE-0000-0001', severity: 'Critical', package: 'example-zlib', packageType: 'deb', installed: '1.2.3-1',
        fixedIn: ['1.2.3-2', '1.2.4'], fixState: 'fixed', reasonCode: 'CRITICAL_NOT_ADMITTED', advisoryUrl: 'https://github.com/advisories/GHSA-2222-3333-4444' },
    ],
    truncated: false, totalFindings: 3,
  },
}

/**
 * A finding on a Debian image, numbered as Debian numbers security releases: + and ~ in the versions and the package
 * name. Fictional id and package.
 */
export const DEBIAN_FINDING = {
  service: 'identity-api', id: 'CVE-0000-0004', severity: 'Critical', package: 'example-libstdc++6', packageType: 'deb',
  installed: '2.41-12+deb13u1', fixedIn: ['2.41-12+deb13u2', '1.0~rc2'], fixState: 'fixed', reasonCode: 'CRITICAL_NOT_ADMITTED',
  advisoryUrl: null,
}
