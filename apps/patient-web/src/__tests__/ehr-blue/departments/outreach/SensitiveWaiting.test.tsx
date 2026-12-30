import { configure, fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
vi.mock('../../../../staff/api', () => ({ staffApi: {} }))
vi.mock('../../../../staff/App', () => ({}))
import { renderDept } from '../harness'
import { OutreachQueuePanel } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { showKeptResults } from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import type { PendingSensitiveTests } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import type { OutreachSensitiveTestInput } from '../../../../staff/api'

/*
 * "Saved on this device" lists sensitive results kept on the phone only as waiting: counted only in the list with no
 * names, and beside a name "More results waiting to send" with no count; never which tests, their results, the tester or
 * where the person was referred. Under a registration Health ID did not accept they are shown when asked for, as they
 * can't be sent. Fictional data only.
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
    // It still waits, so nothing offers to show or remove them here.
    expect(within(panel).queryByRole('button', { name: /other results/ })).toBeNull()
  })

  it('under a registration that was not accepted: shown when asked for, and asked about before they are removed with it', () => {
    const onDiscard = vi.fn()
    renderDept(<OutreachQueuePanel durable syncing={false} onSync={() => undefined} onDiscard={onDiscard}
      entries={[{ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', accountId: 'staff-demo-1', facilityId: 'f-1', savedAt: '2026-12-17T09:00:00.000Z',
        state: 'refused', refusal: 'This campaign is finished.', input: { fullName: 'Ada Bello', sex: 'female', ageYears: 30 } }]}
      showResults={showKeptResults} sensitive={[kept({ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' }, [row('hiv', 'reactive'), { ...row('pregnancy', 'negative'), consentMethod: 'guardian', guardianName: 'Demo Parent', referredTo: null }])]} />)
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    const panel = screen.getByRole('region', { name: 'Saved on this device' })
    expect(within(panel).getByText('More results: not sent (registration not accepted)')).toBeTruthy()
    expect(panel.textContent).not.toMatch(/hiv|reactive|pregnan|Demo/i)
    press('Show other results')
    expect(within(screen.getByRole('list', { name: 'Other results' })).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'HIV rapid test: Reactive. Pre-test counselling given. Result given to them in person. Post-test counselling given. Referred to Demo ART clinic. Tested by Demo Tester. Tested and counselled by Demo Counsellor. Who agreed: They agreed themselves.',
      'Urine pregnancy test: Negative. Result given to them in person. Post-test counselling given. Tested by Demo Tester. Tested and counselled by Demo Counsellor. Who agreed: Their parent or legal guardian agreed, Demo Parent.',
    ])
    press('Hide other results')
    expect(panel.textContent).not.toMatch(/reactive|Demo/i)
    press('Remove from this device, with their other results')
    expect(onDiscard).not.toHaveBeenCalled()
    expect(within(panel).getByText('Ada Bello’s other results on this device will be deleted too. This can’t be undone. Write them down first if you need them.')).toBeTruthy()
    press('Keep them')
    expect(onDiscard).not.toHaveBeenCalled()
    press('Remove from this device, with their other results')
    press('Yes, remove them')
    expect(onDiscard).toHaveBeenCalledWith('cmd-1')
  })
})
