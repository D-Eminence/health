/** A System health snapshot (GET /admin/operations/health), as identity-api sends it: fictional figures. */
export const HEALTH = {
  generatedAt: '2026-12-03T09:00:00.000Z',
  alarms: { state: 'ok', data: { firingCount: 1, okCount: 41, firing: [{ name: 'hid-staging-appointment-reminder-sweep-heartbeat', group: 'jobs', since: '2026-12-03T08:25:00.000Z' }] } },
  services: { state: 'ok', data: { items: [{ name: 'identity-api', running: 2, desired: 2 }, { name: 'ocr-worker', running: 0, desired: 1 }] } },
  errors: { state: 'ok', data: { windowHours: 24, byService: [{ service: 'ehr-api', serverErrors: 3 }], gatewayErrorRatePct: 0.02 } },
  messages: { state: 'ok', data: { failed24h: 2, byCode: [{ code: 'PATIENT_RECIPIENT_LOOKUP_FAILED', count: 2 }] } },
  events: { state: 'ok', data: { pending: 4, retrying: 1, failedTerminal: 0 } },
  jobs: { state: 'ok', data: { items: [{ name: 'appointment-reminder-sweep', lastCompletedAt: '2026-12-03T08:19:00.000Z', state: 'late' },
    { name: 'consultation-draft-sweep', lastCompletedAt: '2026-12-03T08:55:00.000Z', state: 'ok' }] } },
  database: { state: 'ok', data: { cpuPct: 14.2, freeStorageGiB: 71.5, connections: 38 } },
  backups: { state: 'ok', data: { lastJobAt: '2026-12-03T02:00:00.000Z', lastState: 'COMPLETED' } },
  documentScanning: { state: 'ok', data: { pending: 0, threatsFound: 0, needsPerson: 1 } },
  release: { state: 'ok', data: { backend: { releaseId: 'r-20261202-1', status: 'deployed', at: '2026-12-02T13:00:00.000Z' }, website: { releaseId: 'w-1', status: 'rolled_back', at: '2026-12-02T15:00:00.000Z' } } },
  securityScan: { state: 'ok', data: { status: 'clean', generatedAt: '2026-12-03T01:05:00.000Z', scannedCount: 12, notScannedCount: 0,
    grypeDbBuilt: '2026-12-02T00:00:00.000Z', approvalsExpireAt: '2027-03-12', findingsHigh: 0, findingsCritical: 0 } },
  cost: { state: 'unavailable', reason: 'NOT_CONFIGURED' },
}
