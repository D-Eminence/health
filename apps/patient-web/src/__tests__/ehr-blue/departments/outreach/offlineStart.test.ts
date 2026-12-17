import { afterEach, describe, expect, it } from 'vitest'
import {
  clearOutreachSnapshot, clearOutreachSnapshotUnlessFor, forgetOfflineSignOut, offlineCampaigns, OFFLINE_SIGN_OUT_KEY, offlineSignOutPending,
  offlineStartFacilityIds, offlineStartFor, OUTREACH_SNAPSHOT_KEY, outreachSnapshotOf, readOutreachSnapshot, rememberOfflineSignOut, saveOutreachSnapshot,
  SNAPSHOT_MAX_AGE_MS, touchOutreachSnapshot,
} from '../../../../ehr-blue/departments/outreach/offlineStart'

/*
 * The last confirmed session's few facts that open Outreach in "No signal" mode, on Health ID Outreach's own site and
 * (owner, 14 December 2026) the hospital EHR's, for 24 hours: who the volunteer is, their outreach group or hospital and
 * the campaigns they may register into, with their dates. Never a token, an email address or anyone registered.
 * Fictional data only.
 */
const OUTREACH = 'outreach.healthidentitydirectory.com'
const EHR = 'ehr.healthidentitydirectory.com'
const NOW = Date.parse('2026-11-13T20:00:00.000Z')
const campaign = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Campaign ${id}`, status: 'active', services: ['registration'],
  startsAt: '2026-11-14T07:00:00.000Z', endsAt: '2026-11-14T18:00:00.000Z', rowVersion: 3, ...extra })
const facts = (now = NOW) => outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1', facilityName: 'Ilorin Health Volunteers',
  healthChecksServed: true, campaigns: [campaign('c-1'), campaign('c-ended', { endsAt: '2026-11-12T18:00:00.000Z' }), campaign('c-closed', { status: 'closed' }),
    campaign('c-checks', { services: ['screening'] }), campaign('c-open-ended', { endsAt: null })], now })

afterEach(() => { sessionStorage.clear(); localStorage.clear() })

describe('the facts kept', () => {
  it('are only who, where and which campaigns: running or coming registration campaigns, with their dates', () => {
    const snapshot = facts()
    expect(snapshot).toEqual({ version: 1, savedAt: NOW, actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1',
      facilityName: 'Ilorin Health Volunteers', healthChecksServed: true, campaigns: [
        { id: 'c-1', name: 'Campaign c-1', startsAt: '2026-11-14T07:00:00.000Z', endsAt: '2026-11-14T18:00:00.000Z' },
        { id: 'c-open-ended', name: 'Campaign c-open-ended', startsAt: '2026-11-14T07:00:00.000Z', endsAt: null },
      ] })
    expect(JSON.stringify(snapshot)).not.toMatch(/token|email|@|permission|rowVersion/i)
  })

  it('are kept once, in localStorage, on Outreach\'s site, and read back', () => {
    saveOutreachSnapshot(facts(), OUTREACH)
    expect(sessionStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).not.toBeNull()
    expect(readOutreachSnapshot(NOW + 1000, OUTREACH)).toEqual(facts())
    expect(readOutreachSnapshot(NOW + 1000, 'outreach.staging.healthidentitydirectory.com')).toEqual(facts())
  })

  it('keep the health check fields Outreach offered (0222), by name only, so a device that starts with no signal shows them', () => {
    const base = { actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1', facilityName: 'Ilorin Health Volunteers',
      healthChecksServed: true, campaigns: [campaign('c-1')], now: NOW }
    const withFields = outreachSnapshotOf({ ...base, screeningOffers: ['spo2Percent', 'respiratoryRate', 'hiv', 'somethingNew'] })
    // Only fields this page knows, in its own order; never a sensitive test.
    expect(withFields.screeningOffers).toEqual(['respiratoryRate', 'spo2Percent'])
    saveOutreachSnapshot(withFields, OUTREACH)
    expect(readOutreachSnapshot(NOW + 1000, OUTREACH)?.screeningOffers).toEqual(['respiratoryRate', 'spo2Percent'])
    // A session that has read no screening yet keeps the fields kept before for the same volunteer and group.
    saveOutreachSnapshot(outreachSnapshotOf({ ...base, now: NOW + 2000 }), OUTREACH)
    expect(readOutreachSnapshot(NOW + 3000, OUTREACH)?.screeningOffers).toEqual(['respiratoryRate', 'spo2Percent'])
    // Not for another volunteer.
    saveOutreachSnapshot(outreachSnapshotOf({ ...base, actorId: 'staff-demo-2', now: NOW + 4000 }), OUTREACH)
    expect(readOutreachSnapshot(NOW + 5000, OUTREACH)).not.toHaveProperty('screeningOffers')
    // An older copy without them is still read; one with them unreadable is not.
    const older = { ...facts(), screeningOffers: undefined }
    localStorage.setItem(OUTREACH_SNAPSHOT_KEY, JSON.stringify(older))
    expect(readOutreachSnapshot(NOW + 1000, OUTREACH)).toEqual(facts())
    localStorage.setItem(OUTREACH_SNAPSHOT_KEY, JSON.stringify({ ...facts(), screeningOffers: 'respiratoryRate' }))
    expect(readOutreachSnapshot(NOW + 1000, OUTREACH)).toBeNull()
  })

  it('keep the sensitive tests offered by code only (Health ID Outreach’s own site), so "No signal" mode takes their results on the phone', () => {
    const base = { actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1', facilityName: 'Ilorin Health Volunteers',
      healthChecksServed: true, campaigns: [campaign('c-1')], now: NOW }
    const withTests = outreachSnapshotOf({ ...base, sensitiveTests: ['genotype', 'hiv', 'respiratoryRate', 'reactive'] })
    expect(withTests.sensitiveTests).toEqual(['hiv', 'genotype'])
    saveOutreachSnapshot(withTests, OUTREACH)
    expect(readOutreachSnapshot(NOW + 1000, OUTREACH)?.sensitiveTests).toEqual(['hiv', 'genotype'])
    // Not read this session: the earlier copy's stay; an account that may not record them keeps none.
    saveOutreachSnapshot(outreachSnapshotOf({ ...base, now: NOW + 2000 }), OUTREACH)
    expect(readOutreachSnapshot(NOW + 3000, OUTREACH)?.sensitiveTests).toEqual(['hiv', 'genotype'])
    saveOutreachSnapshot(outreachSnapshotOf({ ...base, sensitiveTests: [], now: NOW + 4000 }), OUTREACH)
    expect(readOutreachSnapshot(NOW + 5000, OUTREACH)?.sensitiveTests).toEqual([])
    localStorage.setItem(OUTREACH_SNAPSHOT_KEY, JSON.stringify({ ...facts(), sensitiveTests: 'hiv' }))
    expect(readOutreachSnapshot(NOW + 1000, OUTREACH)).toBeNull()
  })

  it('outlive a closed tab (localStorage alone)', () => {
    saveOutreachSnapshot(facts(), OUTREACH)
    sessionStorage.clear()
    expect(readOutreachSnapshot(NOW + 1000, OUTREACH)?.actorId).toBe('staff-demo-1')
  })

  it.each([EHR, 'ehr.staging.healthidentitydirectory.com'])('are kept once, in localStorage, on the hospital EHR\'s site %s, and read back', hostname => {
    saveOutreachSnapshot(facts(), hostname)
    expect(sessionStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(readOutreachSnapshot(NOW + 1000, hostname)).toEqual(facts())
    clearOutreachSnapshot(hostname)
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  it.each(['lab.healthidentitydirectory.com', 'pharmacy.healthidentitydirectory.com', 'migrate.healthidentitydirectory.com', 'app.healthidentitydirectory.com',
    'admin.healthidentitydirectory.com', 'localhost'])(
    'are never kept or read on %s', hostname => {
      saveOutreachSnapshot(facts(), hostname)
      expect(sessionStorage.length + localStorage.length).toBe(0)
      localStorage.setItem(OUTREACH_SNAPSHOT_KEY, JSON.stringify(facts()))
      expect(readOutreachSnapshot(NOW + 1000, hostname)).toBeNull()
    })

  it('expire after 24 hours, and are then deleted', () => {
    saveOutreachSnapshot(facts(), OUTREACH)
    expect(readOutreachSnapshot(NOW + SNAPSHOT_MAX_AGE_MS - 1, OUTREACH)).not.toBeNull()
    expect(readOutreachSnapshot(NOW + SNAPSHOT_MAX_AGE_MS, OUTREACH)).toBeNull()
    expect(sessionStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  it.each([
    ['not JSON', '{'],
    ['another version', JSON.stringify({ ...facts(), version: 2 })],
    ['no account', JSON.stringify({ ...facts(), actorId: '' })],
    ['a campaign without dates', JSON.stringify({ ...facts(), campaigns: [{ id: 'c', name: 'C' }] })],
    ['from the future', JSON.stringify({ ...facts(), savedAt: NOW + 60 * 60 * 1000 })],
  ])('open nothing when %s', (_name, raw) => {
    localStorage.setItem(OUTREACH_SNAPSHOT_KEY, raw)
    expect(readOutreachSnapshot(NOW, OUTREACH)).toBeNull()
  })

  it('are deleted on a sign-out, and when another account\'s session is confirmed, not the same one\'s', () => {
    saveOutreachSnapshot(facts(), OUTREACH)
    clearOutreachSnapshotUnlessFor('staff-demo-1', undefined, OUTREACH)
    expect(readOutreachSnapshot(NOW, OUTREACH)).not.toBeNull()
    clearOutreachSnapshotUnlessFor('staff-someone-else', undefined, OUTREACH)
    expect(readOutreachSnapshot(NOW, OUTREACH)).toBeNull()
    saveOutreachSnapshot(facts(), OUTREACH)
    clearOutreachSnapshot(OUTREACH)
    expect(sessionStorage.length + localStorage.length).toBe(0)
  })

  it('are one copy for every tab: an older per-tab copy is deleted and never read', () => {
    sessionStorage.setItem(OUTREACH_SNAPSHOT_KEY, JSON.stringify(facts()))
    expect(readOutreachSnapshot(NOW, OUTREACH)).toBeNull()
    expect(sessionStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  it('are deleted when the confirmed session no longer includes their outreach group', () => {
    saveOutreachSnapshot(facts(), OUTREACH)
    clearOutreachSnapshotUnlessFor('staff-demo-1', ['group-1', 'hospital-2'], OUTREACH)
    expect(readOutreachSnapshot(NOW, OUTREACH)).not.toBeNull()
    clearOutreachSnapshotUnlessFor('staff-demo-1', ['hospital-2'], OUTREACH)
    expect(readOutreachSnapshot(NOW, OUTREACH)).toBeNull()
  })

  it('last 24 hours from the last confirmed session, not from when they were first kept', () => {
    saveOutreachSnapshot(facts(), OUTREACH)
    touchOutreachSnapshot('staff-demo-1', NOW + 23 * 60 * 60 * 1000, OUTREACH)
    expect(readOutreachSnapshot(NOW + 25 * 60 * 60 * 1000, OUTREACH)?.actorId).toBe('staff-demo-1')
    touchOutreachSnapshot('staff-someone-else', NOW + 46 * 60 * 60 * 1000, OUTREACH)
    expect(readOutreachSnapshot(NOW + 48 * 60 * 60 * 1000, OUTREACH)).toBeNull()
  })

  it('whose campaigns are not known (a members read has not answered) keep the campaigns kept before, and start their 24 hours again', () => {
    saveOutreachSnapshot(facts(), OUTREACH)
    const later = NOW + 60 * 60 * 1000
    saveOutreachSnapshot(outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1', facilityName: 'Ilorin Health Volunteers',
      healthChecksServed: false, campaigns: null, now: later }), OUTREACH)
    const kept = readOutreachSnapshot(later, OUTREACH)
    expect(kept?.campaigns.map(item => item.id)).toEqual(['c-1', 'c-open-ended'])
    expect(kept?.campaignsUnread).toBeUndefined()
    expect(kept).toMatchObject({ savedAt: later, healthChecksServed: false })
  })

  it('whose campaigns are not known, with no earlier copy for this volunteer at this group, say so: never "in no campaign"', () => {
    const unknown = (actorId: string, facilityId: string) => outreachSnapshotOf({ actorId, displayName: 'Demo Volunteer', facilityId,
      facilityName: 'Ilorin Health Volunteers', healthChecksServed: false, campaigns: null, now: NOW })
    saveOutreachSnapshot(unknown('staff-demo-1', 'group-1'), OUTREACH)
    expect(readOutreachSnapshot(NOW, OUTREACH)).toMatchObject({ campaigns: [], campaignsUnread: true })
    // Another group's (or another account's) campaigns are never borrowed.
    saveOutreachSnapshot(facts(), OUTREACH)
    saveOutreachSnapshot(unknown('staff-demo-1', 'group-2'), OUTREACH)
    expect(readOutreachSnapshot(NOW, OUTREACH)).toMatchObject({ facilityId: 'group-2', campaigns: [], campaignsUnread: true })
    saveOutreachSnapshot(facts(), OUTREACH)
    saveOutreachSnapshot(unknown('staff-someone-else', 'group-1'), OUTREACH)
    expect(readOutreachSnapshot(NOW, OUTREACH)).toMatchObject({ actorId: 'staff-someone-else', campaigns: [], campaignsUnread: true })
    // Once they are all read, the list read replaces the "not known".
    saveOutreachSnapshot(facts(), OUTREACH)
    expect(readOutreachSnapshot(NOW, OUTREACH)?.campaignsUnread).toBeUndefined()
  })

  it('give the registration form its campaigns', () => {
    expect(offlineCampaigns(facts()).map(item => [item.id, item.status, item.services])).toEqual([
      ['c-1', 'active', ['registration']], ['c-open-ended', 'active', ['registration']]])
  })
})

describe('who the facts are kept for', () => {
  const WRITE = 'outreach.registration.write'
  it.each([
    [OUTREACH, { group: true, canWrite: true }, true],
    [OUTREACH, { group: true, canWrite: false }, true],
    [OUTREACH, { group: false, canWrite: true }, false],
    [EHR, { group: false, canWrite: true }, true],
    ['ehr.staging.healthidentitydirectory.com', { group: false, canWrite: true }, true],
    [EHR, { group: false, canWrite: false }, false],
    [EHR, { group: true, canWrite: true }, false],
    ['lab.healthidentitydirectory.com', { group: false, canWrite: true }, false],
    ['app.healthidentitydirectory.com', { group: true, canWrite: true }, false],
    ['localhost', { group: false, canWrite: true }, false],
  ])('on %s, %o: %s', (hostname, membership, kept) => {
    expect(offlineStartFor(membership, hostname)).toBe(kept)
  })

  const membership = (id: string, permissions: string[], roles = ['nurse']) => ({ id, roles, permissions })
  it('on the EHR\'s site, only hospitals where the session may still register people keep their facts', () => {
    const facilities = [membership('hospital-1', ['outreach.registration.read', WRITE]), membership('hospital-2', ['outreach.registration.read']),
      membership('group-1', [WRITE], ['outreach_volunteer'])]
    expect(offlineStartFacilityIds(facilities, EHR)).toEqual(['hospital-1'])
    expect(offlineStartFacilityIds(facilities, OUTREACH)).toEqual(['hospital-1', 'hospital-2', 'group-1'])
    expect(offlineStartFacilityIds(facilities, 'lab.healthidentitydirectory.com')).toEqual([])
  })

  it('on the EHR\'s site, are deleted once the confirmed session no longer may register people at that hospital', () => {
    const hospitalFacts = outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Nurse', facilityId: 'hospital-1', facilityName: 'Ilorin General Hospital',
      healthChecksServed: false, campaigns: [campaign('c-1')], now: NOW })
    saveOutreachSnapshot(hospitalFacts, EHR)
    clearOutreachSnapshotUnlessFor('staff-demo-1', offlineStartFacilityIds([membership('hospital-1', [WRITE])], EHR), EHR)
    expect(readOutreachSnapshot(NOW, EHR)).not.toBeNull()
    clearOutreachSnapshotUnlessFor('staff-demo-1', offlineStartFacilityIds([membership('hospital-1', ['outreach.registration.read'])], EHR), EHR)
    expect(readOutreachSnapshot(NOW, EHR)).toBeNull()
  })
})

describe('a sign-out made in "No signal" mode', () => {
  it('keeps only the account id, until Health ID can be told, on the two sites only', () => {
    rememberOfflineSignOut('staff-demo-1', EHR)
    expect(JSON.parse(localStorage.getItem(OFFLINE_SIGN_OUT_KEY) ?? 'null')).toEqual({ version: 1, actorId: 'staff-demo-1' })
    expect(offlineSignOutPending(EHR)).toBe('staff-demo-1')
    expect(offlineSignOutPending('lab.healthidentitydirectory.com')).toBeNull()
    localStorage.clear()
    rememberOfflineSignOut('staff-demo-1', 'lab.healthidentitydirectory.com')
    expect(localStorage.getItem(OFFLINE_SIGN_OUT_KEY)).toBeNull()
  })

  it('is forgotten for another account\'s session, and kept for the same account\'s until it is ended', () => {
    rememberOfflineSignOut('staff-demo-1', EHR)
    forgetOfflineSignOut('staff-demo-1', EHR)
    expect(offlineSignOutPending(EHR)).toBe('staff-demo-1')
    forgetOfflineSignOut('staff-someone-else', EHR)
    expect(offlineSignOutPending(EHR)).toBeNull()
    rememberOfflineSignOut('staff-demo-1', EHR)
    forgetOfflineSignOut(undefined, EHR)
    expect(localStorage.getItem(OFFLINE_SIGN_OUT_KEY)).toBeNull()
  })
})
