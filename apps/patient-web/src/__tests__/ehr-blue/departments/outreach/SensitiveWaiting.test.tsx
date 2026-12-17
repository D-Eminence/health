import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../../staff/api', () => ({ staffApi: {} }))
import { renderDept } from '../harness'
import { OutreachQueuePanel } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import type { PendingSensitiveTests } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import type { OutreachSensitiveTestInput } from '../../../../staff/api'

/*
 * "Saved on this device" lists sensitive results kept on the phone only as waiting: counted only in the list with no
 * names, and beside a name "More results waiting to send" with no count; never which tests, their results, the tester or
 * where the person was referred. Fictional data only.
 */

const row = (test: OutreachSensitiveTestInput['test'], result: OutreachSensitiveTestInput['result']): OutreachSensitiveTestInput => ({
  test, result, consented: true, consentMethod: 'self', guardianName: null, hivPretestCounselled: test === 'hiv' ? true : null, repeatedAfterInvalid: false,
  resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo ART clinic', testerName: 'Demo Tester', counsellorName: 'Demo Counsellor',
  testerTrained: true, consentNoticeVersion: 'v1',
})
const kept = (target: PendingSensitiveTests['target'], tests: OutreachSensitiveTestInput[]): PendingSensitiveTests => ({
  entryId: `e-${JSON.stringify(target)}`, accountId: 'staff-demo-1', facilityId: 'f-1', target, tests, idempotencyKey: 'k', baseVersion: null, base: {},
  attempted: false, savedAt: '2026-12-17T10:00:00.000Z', keptAt: '2026-12-17T10:00:00.000Z', state: 'waiting',
})

describe('sensitive results waiting on the phone', () => {
  it('are listed as waiting, counted only where no name is shown, and never their values', () => {
    renderDept(<OutreachQueuePanel durable syncing={false} onSync={() => undefined} onDiscard={() => undefined}
      entries={[{ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', accountId: 'staff-demo-1', facilityId: 'f-1', savedAt: '2026-12-17T09:00:00.000Z',
        state: 'waiting', input: { fullName: 'Ada Bello', sex: 'female', ageYears: 30 } }]}
      sensitive={[kept({ caseId: 'case-1' }, [row('hiv', 'reactive'), row('genotype', 'SS')]),
        kept({ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' }, [row('pregnancy', 'positive')])]} />)
    const panel = screen.getByRole('region', { name: 'Saved on this device' })
    // The clinical lead's words (sign-off, 17 Dec 2026): "Sensitive results waiting to send: N", no values; counted only
    // in the list with no names. Under a registration's name (final check of #399): "More results waiting to send", no count.
    expect(within(panel).getByText('Sensitive results waiting to send: 2')).toBeTruthy()
    expect(within(panel).queryByText('Sensitive results waiting to send: 1')).toBeNull()
    const registration = within(panel).getByText('Ada Bello').closest('li')!
    expect(within(registration).getByText('More results waiting to send')).toBeTruthy()
    expect(registration.textContent).not.toMatch(/sensitive|send: \d/i)
    expect(panel.textContent).not.toMatch(/hiv|reactive|genotype|SS\b|pregnan|positive|Demo Tester|Demo Counsellor|trained|Demo ART clinic/i)
    expect(within(panel).getByRole('button', { name: 'Send now' })).toBeTruthy()
  })
})
