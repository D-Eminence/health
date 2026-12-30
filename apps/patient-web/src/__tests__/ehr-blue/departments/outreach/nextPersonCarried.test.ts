import { beforeEach, describe, expect, it } from 'vitest'
import {
  carriedRegistration, checksSaved, forgetCarriedChecks, forgetCarriedRegistration, keepNextPersonFor, NEXT_PERSON_KEEP_MS,
  personRegistered, takeCarriedChecks,
} from '../../../../ehr-blue/departments/outreach/nextPerson'
import { noteRegistrationSent } from '../../../../ehr-blue/departments/outreach/sentRegistrations'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

/*
 * What the next person registered starts with from the last one (nextPerson.ts): in this page's memory only, for one
 * account at one facility, for an hour, and for the one person registered here since. Fictional data only.
 */
const NOW = Date.parse('2026-12-29T09:00:00.000Z')
const CHECKS = { mainComplaint: ' Headache ', medicines: [{ key: 'a', name: 'Paracetamol', dose: '500 mg' }, { key: 'b', name: 'Vitamin C', dose: '' }, { key: 'c', name: ' ', dose: '' }] }
const HELD = { mainComplaint: 'Headache', medicines: [{ name: 'Paracetamol', dose: '500 mg' }, { name: 'Vitamin C', dose: '' }] }
const ADULT = { ageYears: 30, campaignId: 'campaign-1' }
const of = (subject: string, now = NOW, account = 'one', facility = 'group', age: number | null = 30) => takeCarriedChecks(account, facility, subject, age, now)?.value ?? null
const start = () => {
  checksSaved('one', 'group', CHECKS, ADULT, NOW)
  personRegistered('one', 'group', 'case-2', { campaignId: 'campaign-1', area: 'Surulere', language: 'yo' }, NOW)
}

beforeEach(() => { forgetOutreachTab(); sessionStorage.clear(); localStorage.clear() })

describe('what the next person starts with', () => {
  it('is every medicine with its dose, and the complaint, for the person registered since and nobody else', () => {
    checksSaved('one', 'group', CHECKS, ADULT, NOW)
    expect(of('case-2')).toBeNull()
    personRegistered('one', 'group', 'case-2', { campaignId: 'campaign-1', area: 'Surulere', language: 'yo' }, NOW)
    expect(of('case-2')).toEqual(HELD)
    expect(of('case-1')).toBeNull()
    expect(carriedRegistration('one', 'group', NOW)).toEqual({ campaignId: 'campaign-1', area: 'Surulere', language: 'yo' })
    // Once only: opened again, their record never starts with it.
    expect(of('case-2')).toBeNull()
    // The next one registered takes their place, opened or not.
    personRegistered('one', 'group', 'case-2b', { campaignId: 'campaign-1' }, NOW)
    personRegistered('one', 'group', 'case-3', { campaignId: 'campaign-1' }, NOW)
    expect(of('case-2b')).toBeNull()
    expect(of('case-3')).toEqual(HELD)
    // A registration with none of the three leaves nothing for the next one.
    personRegistered('one', 'group', 'case-4', {}, NOW)
    expect(carriedRegistration('one', 'group', NOW)).toBeNull()
  })

  it('comes with its doses from adult to adult only: else the names come and every dose is empty', () => {
    const NAMES = { mainComplaint: 'Headache', medicines: [{ name: 'Paracetamol', dose: '' }, { name: 'Vitamin C', dose: '' }] }
    for (const [from, to, held] of [[30, 30, HELD], [18, 18, HELD], [30, 17, NAMES], [30, 4, NAMES], [30, null, NAMES], [17, 30, NAMES], [null, 30, NAMES], [4, 5, NAMES]] as const) {
      checksSaved('one', 'group', CHECKS, { ageYears: from, campaignId: 'campaign-1' }, NOW)
      personRegistered('one', 'group', 'case-2', { campaignId: 'campaign-1' }, NOW)
      expect([from, to, of('case-2', NOW, 'one', 'group', to)]).toEqual([from, to, held])
    }
  })

  it('stays in its campaign, and in its day', () => {
    checksSaved('one', 'group', CHECKS, ADULT, NOW)
    personRegistered('one', 'group', 'case-2', { campaignId: 'campaign-2' }, NOW)
    expect(of('case-2')).toBeNull()
    personRegistered('one', 'group', 'case-3', { campaignId: 'campaign-1' }, NOW)
    expect(of('case-3')).toBeNull()
    const late = Date.parse('2026-12-29T23:50:00+01:00')
    const midnight = Date.parse('2026-12-30T00:00:00+01:00')
    for (const [at, held] of [[midnight - 1, HELD], [midnight, null]] as const) {
      checksSaved('one', 'group', CHECKS, ADULT, late)
      personRegistered('one', 'group', 'case-2', ADULT, late)
      expect(of('case-2', at)).toEqual(held)
    }
    expect(carriedRegistration('one', 'group', midnight)).toBeNull()
  })

  it('is gone after an hour', () => {
    start()
    expect(of('case-2', NOW + NEXT_PERSON_KEEP_MS - 1)).toEqual(HELD)
    start()
    expect(of('case-2', NOW + NEXT_PERSON_KEEP_MS)).toBeNull()
    expect(carriedRegistration('one', 'group', NOW + NEXT_PERSON_KEEP_MS)).toBeNull()
  })

  it('is gone on sign-out, and for another account or another facility, also once they are left again', () => {
    start()
    forgetOutreachTab()
    expect(of('case-2')).toBeNull()
    start()
    expect(of('case-2', NOW, 'two')).toBeNull()
    expect(of('case-2')).toBeNull()
    start()
    expect(of('case-2', NOW, 'one', 'other')).toBeNull()
    expect(of('case-2')).toBeNull()
    start()
    keepNextPersonFor('one', 'group')
    expect(of('case-2')).toEqual(HELD)
    start()
    keepNextPersonFor('one', 'other')
    expect(of('case-2')).toBeNull()
    expect(carriedRegistration('one', 'group', NOW)).toBeNull()
  })

  it('is gone once a person saved has nothing to carry, and on Remove', () => {
    start()
    checksSaved('one', 'group', { mainComplaint: '', medicines: [] }, ADULT, NOW)
    personRegistered('one', 'group', 'case-3', { area: 'Yaba' }, NOW)
    expect(of('case-3')).toBeNull()
    start()
    forgetCarriedChecks('one', 'group')
    expect(of('case-2')).toBeNull()
    forgetCarriedRegistration('one', 'group')
    expect(carriedRegistration('one', 'group', NOW)).toBeNull()
  })

  it('is forgotten with the one it came from, and stays where it came from someone else', () => {
    checksSaved('one', 'group', CHECKS, { ...ADULT, subject: 'case-1' }, NOW)
    forgetCarriedChecks('one', 'group', 'case-0')
    personRegistered('one', 'group', 'case-2', { campaignId: 'campaign-1' }, NOW)
    expect(of('case-2')).toEqual(HELD)
    // Saved while their registration waited on the phone, and taken off once it was sent.
    checksSaved('one', 'group', CHECKS, { ...ADULT, subject: 'pending-a' }, NOW)
    noteRegistrationSent('a', 'case-3')
    forgetCarriedChecks('one', 'group', 'case-3')
    personRegistered('one', 'group', 'case-4', { campaignId: 'campaign-1' }, NOW)
    expect(of('case-4')).toBeNull()
  })

  it('is never written to the browser', () => {
    start()
    expect(sessionStorage).toHaveLength(0)
    expect(localStorage).toHaveLength(0)
  })
})
