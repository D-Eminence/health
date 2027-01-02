import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { partsOf, PARTS, saveFollowUps, typedInto, unsavedIn, type ByTest, type FollowUpSave, type Parts } from '../../../../ehr-blue/departments/outreach/followUpSave'
import type { OutreachSensitiveTest, OutreachSensitiveTestCode, OutreachSensitiveTestInput, OutreachSensitiveTests } from '../../../../staff/api'

/*
 * What is sent for a follow-up typed on the "Follow-up needed" page, and what is not (Lane D's check of 28 December 2026,
 * point 1): only what this person typed, laid over what Health ID holds by then. A referral or a name a colleague has
 * cleared or corrected since stays as they left it. Fictional data only.
 */

vi.mock('../../../../staff/api', () => ({ staffApi: {} }))

const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
const TOO_SLOW = new HidApiError(408, 'x', { code: 'REQUEST_TIMEOUT' })
const BUSY = new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' })
const refused = (status: number, code: string, details?: Record<string, unknown>) => new HidApiError(status, 'x', { code, ...(details ? { details } : {}) })

const row = (test: OutreachSensitiveTestCode, values: Partial<OutreachSensitiveTest> = {}): OutreachSensitiveTest => ({
  test, result: 'reactive', consented: true, consentMethod: 'guardian', guardianName: 'Demo Guardian', hivPretestCounselled: test === 'hiv' ? true : null,
  repeatedAfterInvalid: false, resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: 'Demo Tester', counsellorName: 'Demo Counsellor',
  testerTrained: false, consentNoticeVersion: 'sensitive-2026-12-17', version: 1, recordedAt: '2026-12-17T09:40:00.000Z', recordedByMembershipId: 'membership-demo-2',
  updatedAt: '2026-12-17T09:40:00.000Z', followUpNeeded: true, followUpMissing: ['resultGivenInPerson', 'posttestCounselled', 'referredTo'], ...values,
})

/**
 * Health ID for one person: takes a save only on the version it holds, and answers what it holds then. Each result has a
 * version of its own, that rises only when that result is changed (48.8).
 */
function healthId(...first: OutreachSensitiveTest[]) {
  let version = 1
  const rows = new Map(first.map(entry => [entry.test, entry]))
  const now = (): OutreachSensitiveTests => ({ caseId: 'case-1', version, tests: [...rows.values()].map(entry => ({ ...entry })) }) as OutreachSensitiveTests
  const change = (test: OutreachSensitiveTestCode, values: Partial<OutreachSensitiveTest>) => { const was = rows.get(test)!; rows.set(test, { ...was, ...values, version: was.version! + 1 }) }
  const store = (tests: readonly OutreachSensitiveTestInput[], on: number | null) => {
    if (on !== version) throw refused(412, 'VERSION_CONFLICT')
    for (const test of tests) change(test.test, test)
    version += 1
    return now()
  }
  const saves: { tests: readonly OutreachSensitiveTestInput[]; version: number | null; key: string }[] = []
  const answers: ((tests: readonly OutreachSensitiveTestInput[], on: number | null) => OutreachSensitiveTests)[] = []
  let offered: string[] | undefined = first.map(entry => entry.test)
  const read = vi.fn(async (): Promise<{ sensitiveTests: OutreachSensitiveTests | null; offers?: { sensitiveTests?: string[] } }> => ({ sensitiveTests: now(), offers: { sensitiveTests: offered } }))
  const put = vi.fn(async (tests: readonly OutreachSensitiveTestInput[], write: { idempotencyKey: string; version: number | null }) => {
    saves.push({ tests, version: write.version, key: write.idempotencyKey })
    return { sensitiveTests: (answers.shift() ?? store)(tests, write.version) }
  })
  return {
    now, read, put, saves, store,
    offer: (codes: string[]) => { offered = codes },
    /** The next saves: refused, or stored and the answer lost, or lost on the way there; or what happens first, and then the save. */
    next: (...how: (HidApiError | 'stored, answer lost' | 'taken' | (() => void))[]) => {
      for (const one of how) answers.push((tests, on) => {
        if (typeof one === 'function') one()
        if (one === 'taken' || typeof one === 'function') return store(tests, on)
        if (one === 'stored, answer lost') { store(tests, on); throw NO_SIGNAL }
        throw one
      })
    },
    /** The next save gets no answer, and reaches Health ID only once `arrive` is called: taken then, if nobody has saved since. */
    late: () => {
      let arrive: () => void = () => undefined
      answers.push((tests, on) => { arrive = () => { if (on === version) store(tests, on) }; throw TOO_SLOW })
      return () => arrive()
    },
    colleague: (test: OutreachSensitiveTestCode, values: Partial<OutreachSensitiveTest>) => { change(test, values); version += 1 },
    holds: (test: OutreachSensitiveTestCode) => rows.get(test)!,
    version: () => version,
  }
}
type HealthId = ReturnType<typeof healthId>

/** The page: what it shows, and what is typed on it. */
function page(on: Pick<HealthId, 'now' | 'read' | 'put'>, ended = false, own = false) {
  let shown = on.now()
  let offered: readonly string[] | undefined
  let typed: ByTest = {}
  const type = (test: OutreachSensitiveTestCode, values: Partial<Parts>) => {
    const entry = shown.tests.find(other => other.test === test)!
    for (const [part, value] of Object.entries(values)) typed = { ...typed, [test]: typedInto(typed[test], entry, part as keyof Parts, value as never) }
  }
  const save = async (): Promise<FollowUpSave> => {
    const result = await saveFollowUps({ typed, saved: shown, offered, ended, own: () => own, read: on.read, put: on.put })
    typed = result.typed
    if (result.saved) shown = result.saved
    offered = result.offered
    return result
  }
  return { type, save, typed: () => typed, unsaved: () => unsavedIn(typed), shown: () => shown }
}

let health: HealthId
beforeEach(() => { health = healthId(row('syphilis')) })

describe('what is sent', () => {
  it('is only what was typed: every other field goes back as Health ID holds it, and nothing it only answers', async () => {
    const here = page(health)
    here.type('syphilis', { resultGivenInPerson: true, referredTo: ' Demo  clinic ' })
    const result = await here.save()
    expect(health.saves).toHaveLength(1)
    expect(health.saves[0]).toMatchObject({ version: 1 })
    expect(health.saves[0]!.tests).toEqual([{
      test: 'syphilis', result: 'reactive', consented: true, consentMethod: 'guardian', guardianName: 'Demo Guardian', hivPretestCounselled: null, repeatedAfterInvalid: false,
      resultGivenInPerson: true, posttestCounselled: null, referredTo: 'Demo clinic', testerName: 'Demo Tester', counsellorName: 'Demo Counsellor', testerTrained: false,
      consentNoticeVersion: 'sensitive-2026-12-17',
    }])
    expect(result).toMatchObject({ recorded: ['syphilis'], asks: {}, stop: null, together: false })
    expect(here.unsaved()).toEqual([])
  })

  it('is only the tests typed for, on the version read', async () => {
    health = healthId(row('hiv'), row('syphilis'))
    const here = page(health)
    here.type('hiv', { posttestCounselled: true })
    await here.save()
    expect(health.saves[0]!.tests.map(({ test }) => test)).toEqual(['hiv'])
  })

  it('is nothing at all where nothing was changed, or it was put back as it was', async () => {
    const here = page(health)
    expect(await here.save()).toMatchObject({ recorded: [], stop: null })
    here.type('syphilis', { posttestCounselled: true })
    here.type('syphilis', { posttestCounselled: false, referredTo: '  ' })
    expect(here.unsaved()).toEqual([])
    await here.save()
    expect(health.saves).toEqual([])
    expect(health.read).not.toHaveBeenCalled()
  })
})

describe('when a colleague saved meanwhile', () => {
  it('a referral and a name they CORRECTED stay as they left them', async () => {
    health = healthId(row('syphilis', { resultGivenInPerson: true, referredTo: 'Old clinic' }))
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    health.colleague('syphilis', { referredTo: 'Right clinic', counsellorName: 'Corrected Counsellor', testerName: 'Corrected Tester', guardianName: 'Corrected Guardian' })
    const result = await here.save()
    expect(health.holds('syphilis')).toMatchObject({ posttestCounselled: true, referredTo: 'Right clinic', counsellorName: 'Corrected Counsellor', testerName: 'Corrected Tester', guardianName: 'Corrected Guardian' })
    expect(result).toMatchObject({ recorded: ['syphilis'], together: true, asks: {} })
  })

  it('a referral and a name they CLEARED stay cleared', async () => {
    health = healthId(row('syphilis', { resultGivenInPerson: true, referredTo: 'Wrong clinic' }))
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    health.colleague('syphilis', { referredTo: null, counsellorName: null, testerName: null })
    await here.save()
    expect(health.saves).toHaveLength(2)
    expect(health.holds('syphilis')).toMatchObject({ posttestCounselled: true, referredTo: null, counsellorName: null, testerName: null })
  })

  it('a tick they took back stays taken back', async () => {
    health = healthId(row('syphilis', { resultGivenInPerson: true }))
    const here = page(health)
    here.type('syphilis', { referredTo: 'Demo clinic' })
    health.colleague('syphilis', { resultGivenInPerson: false })
    await here.save()
    expect(health.holds('syphilis')).toMatchObject({ resultGivenInPerson: false, referredTo: 'Demo clinic' })
  })

  it.each([['corrected', 'Their clinic'], ['cleared', null]])('a referral typed here where theirs was %s is not sent: it asks once, and the rest is saved', async (_how, theirs) => {
    health = healthId(row('syphilis', { referredTo: 'Old clinic' }))
    const here = page(health)
    here.type('syphilis', { referredTo: 'Our clinic', posttestCounselled: true })
    health.colleague('syphilis', { referredTo: theirs })
    const result = await here.save()
    expect(health.holds('syphilis')).toMatchObject({ posttestCounselled: true, referredTo: theirs })
    expect(result.asks).toEqual({ syphilis: { referredTo: { there: theirs ?? '', other: true } } })
    expect(result.recorded).toEqual(['syphilis'])
    expect(here.unsaved()).toEqual(['syphilis'])
    // Seen, and saved again: this one goes.
    const again = await here.save()
    expect(health.holds('syphilis').referredTo).toBe('Our clinic')
    expect(again).toMatchObject({ recorded: ['syphilis'], asks: {} })
    expect(here.unsaved()).toEqual([])
  })

  it('asks again where they have changed it once more since it asked', async () => {
    const here = page(health)
    here.type('syphilis', { referredTo: 'Our clinic' })
    health.colleague('syphilis', { referredTo: 'First clinic' })
    expect((await here.save()).asks).toEqual({ syphilis: { referredTo: { there: 'First clinic', other: true } } })
    health.colleague('syphilis', { referredTo: 'Second clinic' })
    expect((await here.save()).asks).toEqual({ syphilis: { referredTo: { there: 'Second clinic', other: true } } })
    expect(health.holds('syphilis').referredTo).toBe('Second clinic')
  })

  it('sends one typed after seeing theirs without asking', async () => {
    const here = page(health)
    here.type('syphilis', { referredTo: 'Our clinic' })
    health.colleague('syphilis', { referredTo: 'Their clinic' })
    await here.save()
    here.type('syphilis', { referredTo: 'A third clinic' })
    expect((await here.save()).asks).toEqual({})
    expect(health.holds('syphilis').referredTo).toBe('A third clinic')
  })

  it('never clears a referral they have just written: only emptying the old one was typed here', async () => {
    health = healthId(row('syphilis', { referredTo: 'Old clinic' }))
    const here = page(health)
    here.type('syphilis', { referredTo: '', posttestCounselled: true })
    health.colleague('syphilis', { referredTo: 'Right clinic' })
    const result = await here.save()
    expect(health.holds('syphilis')).toMatchObject({ referredTo: 'Right clinic', posttestCounselled: true })
    expect(result).toMatchObject({ uncleared: ['syphilis'], asks: {} })
    expect(here.unsaved()).toEqual([])
  })

  it('says it is recorded, and sends nothing, where they have recorded the same', async () => {
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true, referredTo: 'Demo clinic' })
    health.colleague('syphilis', { posttestCounselled: true, referredTo: 'Demo clinic' })
    const result = await here.save()
    expect(health.saves).toHaveLength(1)
    expect(result).toMatchObject({ recorded: ['syphilis'], together: true, stop: null })
    expect(here.unsaved()).toEqual([])
  })

  it.each([
    ['changed', () => health.colleague('syphilis', { result: 'non_reactive' })],
    ['withdrew', () => health.colleague('syphilis', { result: 'not_done' })],
  ])('never sends the follow-up of a result they %s, and saves the others', async (_how, change) => {
    health = healthId(row('syphilis'), row('hiv'))
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    here.type('hiv', { posttestCounselled: true })
    change()
    const result = await here.save()
    expect(health.saves.slice(1).flatMap(({ tests }) => tests.map(({ test }) => test))).toEqual(['hiv'])
    expect(health.holds('syphilis').posttestCounselled).toBeNull()
    expect(result).toMatchObject({ changed: ['syphilis'], recorded: ['hiv'] })
    expect(here.unsaved()).toEqual([])
  })

  describe('more than once during one press', () => {
    beforeEach(() => { health = healthId(row('hiv'), row('syphilis')) })
    /** Two people save first, one before each try. */
    const during = (first: Partial<OutreachSensitiveTest>, then: Partial<OutreachSensitiveTest>) =>
      health.next(() => health.colleague('hiv', first), () => health.colleague('hiv', then))

    it('never says a referral is saved that one recorded too and another has changed: it asks', async () => {
      const here = page(health)
      here.type('hiv', { referredTo: 'Demo clinic' })
      here.type('syphilis', { posttestCounselled: true })
      during({ referredTo: 'Demo clinic' }, { referredTo: 'Right clinic' })
      const result = await here.save()
      expect(health.holds('hiv').referredTo).toBe('Right clinic')
      expect(result).toMatchObject({ recorded: ['syphilis'], asks: { hiv: { referredTo: { there: 'Right clinic', other: true } } } })
      expect(here.unsaved()).toEqual(['hiv'])
      await here.save()
      expect(health.holds('hiv').referredTo).toBe('Demo clinic')
    })

    it('asks nothing about a referral that another has made the same since', async () => {
      const here = page(health)
      here.type('hiv', { referredTo: 'Demo clinic', posttestCounselled: true })
      during({ referredTo: 'Right clinic' }, { referredTo: 'Demo clinic' })
      // The tick is still to be saved: its question is not the referral's.
      health.next(NO_SIGNAL)
      expect(await here.save()).toMatchObject({ recorded: ['hiv'], asks: {}, stop: { kind: 'unsure', why: 'signal' } })
      expect(here.unsaved()).toEqual(['hiv'])
    })

    it('asks with what is there at the end', async () => {
      const here = page(health)
      here.type('hiv', { referredTo: 'Demo clinic', posttestCounselled: true })
      during({ referredTo: 'Wrong clinic' }, { referredTo: null })
      expect((await here.save()).asks).toEqual({ hiv: { referredTo: { there: '', other: true } } })
    })

    it('says a referral wasn’t cleared only while there is one', async () => {
      health = healthId(row('hiv', { referredTo: 'Old clinic' }), row('syphilis'))
      const here = page(health)
      here.type('hiv', { referredTo: '' })
      here.type('syphilis', { posttestCounselled: true })
      during({ referredTo: 'Right clinic' }, { referredTo: null })
      expect(await here.save()).toMatchObject({ uncleared: [], recorded: ['syphilis'], asks: {} })
    })
  })

  it('gives up after three tries, with everything still typed', async () => {
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    health.next(...Array.from({ length: 5 }, () => refused(412, 'VERSION_CONFLICT')))
    expect((await here.save()).stop).toEqual({ kind: 'crowded' })
    expect(health.saves).toHaveLength(3)
    expect(new Set(health.saves.map(({ key }) => key)).size).toBe(3)
    expect(here.unsaved()).toEqual(['syphilis'])
  })
})

describe('when a save gets no answer', () => {
  it('that was stored, says it is recorded: it is never said to have failed, and never sent again', async () => {
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    health.next('stored, answer lost')
    expect(await here.save()).toMatchObject({ recorded: ['syphilis'], stop: null, together: false })
    expect(health.saves).toHaveLength(1)
    expect(here.unsaved()).toEqual([])
  })

  it('that was stored, and could not be looked for: the next save looks first, and sends nothing', async () => {
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true, referredTo: 'Demo clinic' })
    health.next('stored, answer lost')
    health.read.mockRejectedValueOnce(NO_SIGNAL)
    expect((await here.save()).stop).toEqual({ kind: 'unsure', why: 'signal' })
    expect(here.unsaved()).toEqual(['syphilis'])
    expect(await here.save()).toMatchObject({ recorded: ['syphilis'], stop: null, together: false })
    expect(health.saves).toHaveLength(1)
    expect(here.unsaved()).toEqual([])
  })

  const lost = async (here: ReturnType<typeof page>, values: Partial<Parts>, how: HidApiError | 'stored, answer lost'): Promise<void> => {
    here.type('syphilis', values)
    health.next(how)
    health.read.mockRejectedValueOnce(NO_SIGNAL)
    await here.save()
  }

  // The page can't tell one from the other: what Health ID holds, and its versions, are the same.
  it.each([
    ['that was stored', 'stored, answer lost' as const, (): void => undefined],
    ['that never arrived, while a colleague recorded the very same', NO_SIGNAL, (): void => health.colleague('syphilis', { referredTo: 'Demo clinic', posttestCounselled: true })],
  ])('%s, then typed over: it shows what is there and asks once, and never says whose it is', async (_how, how, meanwhile) => {
    const here = page(health)
    await lost(here, { referredTo: 'Demo clinic', posttestCounselled: true }, how)
    meanwhile()
    here.type('syphilis', { referredTo: 'Other clinic', posttestCounselled: false })
    expect(here.unsaved()).toEqual(['syphilis'])
    const result = await here.save()
    expect(health.holds('syphilis')).toMatchObject({ referredTo: 'Demo clinic', posttestCounselled: true })
    expect(result).toMatchObject({ asks: { syphilis: { referredTo: { there: 'Demo clinic', other: false }, posttestCounselled: { there: true, other: false } } }, recorded: [], together: false })
    expect(here.unsaved()).toEqual(['syphilis'])
    expect(await here.save()).toMatchObject({ asks: {}, recorded: ['syphilis'], together: false })
    expect(health.holds('syphilis')).toMatchObject({ referredTo: 'Other clinic', posttestCounselled: false })
  })

  it('counts a tick taken back since as not saved: Health ID may hold it, and it is taken back once that is seen', async () => {
    const here = page(health)
    await lost(here, { posttestCounselled: true }, 'stored, answer lost')
    here.type('syphilis', { posttestCounselled: false })
    expect(here.unsaved()).toEqual(['syphilis'])
    await here.save()
    expect(health.holds('syphilis').posttestCounselled).toBe(true)
    expect(here.unsaved()).toEqual(['syphilis'])
    await here.save()
    expect(health.holds('syphilis').posttestCounselled).toBe(false)
    expect(here.unsaved()).toEqual([])
  })

  it('and its referral was emptied here since: it is cleared only once it was seen', async () => {
    const here = page(health)
    await lost(here, { referredTo: 'Demo clinic' }, 'stored, answer lost')
    here.type('syphilis', { referredTo: '' })
    expect(await here.save()).toMatchObject({ asks: { syphilis: { referredTo: { there: 'Demo clinic', other: false } } }, uncleared: [] })
    expect(health.holds('syphilis').referredTo).toBe('Demo clinic')
    await here.save()
    expect(health.holds('syphilis').referredTo).toBeNull()
  })

  it('and never arrived, asks nothing when others have only saved another test since', async () => {
    health = healthId(row('syphilis'), row('hiv'))
    const here = page(health)
    await lost(here, { referredTo: 'Demo clinic' }, NO_SIGNAL)
    health.colleague('hiv', { resultGivenInPerson: true })
    health.colleague('hiv', { posttestCounselled: true })
    expect(await here.save()).toMatchObject({ asks: {}, recorded: ['syphilis'], together: true })
    expect(health.holds('syphilis').referredTo).toBe('Demo clinic')
  })

  it('and was stored, never calls it someone else’s when others have saved another test since', async () => {
    health = healthId(row('syphilis'), row('hiv'))
    const here = page(health)
    await lost(here, { referredTo: 'Clinic A' }, 'stored, answer lost')
    health.colleague('hiv', { resultGivenInPerson: true })
    here.type('syphilis', { referredTo: 'Clinic B' })
    expect((await here.save()).asks).toEqual({ syphilis: { referredTo: { there: 'Clinic A', other: false } } })
  })

  it('and was put back as it was before, asks where a colleague has written another since: it never just goes', async () => {
    health = healthId(row('syphilis', { referredTo: 'Old clinic' }))
    const here = page(health)
    await lost(here, { referredTo: 'Demo clinic' }, NO_SIGNAL)
    health.colleague('syphilis', { referredTo: 'Right clinic' })
    here.type('syphilis', { referredTo: 'Old clinic' })
    expect((await here.save()).asks).toEqual({ syphilis: { referredTo: { there: 'Right clinic', other: true } } })
  })

  it('and reaches Health ID only after it was looked for: it is known for what it is', async () => {
    const here = page(health)
    here.type('syphilis', { referredTo: 'Demo clinic' })
    const arrive = health.late()
    expect((await here.save()).stop).toEqual({ kind: 'unsure', why: 'slow' })
    arrive()
    expect(health.holds('syphilis').referredTo).toBe('Demo clinic')
    expect(await here.save()).toMatchObject({ recorded: ['syphilis'], together: false, asks: {} })
    expect(health.saves).toHaveLength(1)
  })

  it('and reaches Health ID only after another was typed: that one waits for a look', async () => {
    const here = page(health)
    here.type('syphilis', { referredTo: 'Clinic A' })
    const arrive = health.late()
    await here.save()
    here.type('syphilis', { referredTo: 'Clinic B' })
    // The second is lost as well; the first arrives before it.
    health.next(NO_SIGNAL)
    await here.save()
    arrive()
    expect(await here.save()).toMatchObject({ asks: { syphilis: { referredTo: { there: 'Clinic A', other: false } } }, together: false })
    expect(health.holds('syphilis').referredTo).toBe('Clinic A')
  })

  it.each([
    ['no signal', NO_SIGNAL, 'signal'], ['an answer that took too long', TOO_SLOW, 'slow'], ['a 503', BUSY, 'unavailable'],
  ])('and never arrived (%s), keeps everything typed, says why, and the next save sends it', async (_how, failure, why) => {
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    health.next(failure)
    expect((await here.save()).stop).toEqual({ kind: 'unsure', why })
    expect(here.unsaved()).toEqual(['syphilis'])
    expect(await here.save()).toMatchObject({ recorded: ['syphilis'], stop: null, asks: {} })
    expect(health.holds('syphilis').posttestCounselled).toBe(true)
  })

  // Cleared: as if it had never been stored, so that it was someone else isn't certain. Corrected: nobody here ever sent that one.
  it.each([['cleared', null, false], ['corrected', 'Right clinic', true]])('and a colleague then %s the referral it had stored, theirs stays and it asks', async (_how, theirs, other) => {
    const here = page(health)
    here.type('syphilis', { referredTo: 'Wrong clinic' })
    health.next('stored, answer lost')
    health.read.mockRejectedValueOnce(NO_SIGNAL)
    await here.save()
    health.colleague('syphilis', { referredTo: theirs })
    const result = await here.save()
    expect(health.holds('syphilis').referredTo).toBe(theirs)
    expect(health.saves).toHaveLength(1)
    expect(result).toMatchObject({ asks: { syphilis: { referredTo: { there: theirs ?? '', other } } }, recorded: [] })
    expect(here.unsaved()).toEqual(['syphilis'])
  })

  it('and a colleague then took the tick it had stored back, theirs stays and it asks', async () => {
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    health.next('stored, answer lost')
    health.read.mockRejectedValueOnce(NO_SIGNAL)
    await here.save()
    health.colleague('syphilis', { posttestCounselled: false })
    expect((await here.save()).asks).toEqual({ syphilis: { posttestCounselled: { there: false, other: false } } })
    expect(health.holds('syphilis').posttestCounselled).toBe(false)
    await here.save()
    expect(health.holds('syphilis').posttestCounselled).toBe(true)
  })

  it('and a colleague saved something else after one that never arrived, sends it with no question', async () => {
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    health.next(NO_SIGNAL)
    health.read.mockRejectedValueOnce(NO_SIGNAL)
    await here.save()
    health.colleague('syphilis', { referredTo: 'Their clinic' })
    expect(await here.save()).toMatchObject({ asks: {}, recorded: ['syphilis'], together: true })
    expect(health.holds('syphilis')).toMatchObject({ posttestCounselled: true, referredTo: 'Their clinic' })
  })

  it('sends nothing while what became of it can’t be looked for', async () => {
    const here = page(health)
    here.type('syphilis', { posttestCounselled: true })
    health.next(NO_SIGNAL)
    health.read.mockRejectedValueOnce(NO_SIGNAL)
    await here.save()
    health.read.mockRejectedValueOnce(BUSY)
    expect((await here.save()).stop).toEqual({ kind: 'unsure', why: 'unavailable' })
    expect(health.saves).toHaveLength(1)
  })
})

describe('when Health ID refuses', () => {
  const OFF = refused(409, 'OUTREACH_SENSITIVE_TEST_OFF', { test: 'hiv' })
  beforeEach(() => { health = healthId(row('hiv'), row('syphilis')) })

  it('a test switched off here: the others are saved without it, and it goes once the test is on again', async () => {
    const here = page(health)
    here.type('hiv', { posttestCounselled: true })
    here.type('syphilis', { posttestCounselled: true })
    health.next(OFF)
    const first = await here.save()
    expect(health.saves.map(({ tests }) => tests.map(({ test }) => test))).toEqual([['hiv', 'syphilis'], ['syphilis']])
    expect(health.saves[1]!.key).not.toBe(health.saves[0]!.key)
    expect(first).toMatchObject({ off: ['hiv'], recorded: ['syphilis'], stop: null })
    expect(first.offered).toEqual(['syphilis'])
    expect(here.unsaved()).toEqual(['hiv'])
    // Still off: looked for, never sent.
    health.offer(['syphilis'])
    expect(await here.save()).toMatchObject({ off: ['hiv'], recorded: [] })
    expect(health.saves).toHaveLength(2)
    health.offer(['hiv', 'syphilis'])
    expect(await here.save()).toMatchObject({ off: [], recorded: ['hiv'] })
    expect(health.holds('hiv').posttestCounselled).toBe(true)
  })

  it('a change of something recorded once the campaign has ended: what is recorded shows again, and the rest is saved', async () => {
    health = healthId(row('hiv', { posttestCounselled: true }), row('syphilis'))
    const here = page(health)
    here.type('hiv', { posttestCounselled: false, referredTo: 'Demo clinic' })
    here.type('syphilis', { posttestCounselled: true })
    health.next(refused(409, 'OUTREACH_CAMPAIGN_ENDED', { test: 'hiv', field: 'posttestCounselled' }))
    const result = await here.save()
    expect(result).toMatchObject({ endedNow: true, kept: ['hiv'], stop: null })
    expect([...result.recorded].sort()).toEqual(['hiv', 'syphilis'])
    expect(health.saves).toHaveLength(2)
    expect(health.holds('hiv')).toMatchObject({ posttestCounselled: true, referredTo: 'Demo clinic' })
    expect(here.unsaved()).toEqual([])
  })

  it('in a campaign known to have ended, never asks for what is refused, and fills what is missing', async () => {
    health = healthId(row('hiv', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
    const here = page(health, true)
    here.type('hiv', { resultGivenInPerson: false, posttestCounselled: true, referredTo: '' })
    const result = await here.save()
    expect(health.saves).toHaveLength(1)
    expect(health.holds('hiv')).toMatchObject({ resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo clinic' })
    expect(result).toMatchObject({ kept: ['hiv'], recorded: ['hiv'], endedNow: false })
  })

  it('a refusal at the campaign’s end that names nothing typed here leaves that test out, once', async () => {
    const here = page(health)
    here.type('hiv', { posttestCounselled: true })
    here.type('syphilis', { posttestCounselled: true })
    health.next(refused(409, 'OUTREACH_CAMPAIGN_ENDED', { test: 'hiv', field: 'testerName' }))
    expect(await here.save()).toMatchObject({ kept: ['hiv'], recorded: ['syphilis'] })
    expect(health.saves).toHaveLength(2)
    expect(here.unsaved()).toEqual(['hiv'])
  })

  it.each([
    ['a paused group', refused(423, 'OUTREACH_ORGANISER_SUSPENDED'), { kind: 'paused' }],
    ['a registration that is gone', refused(404, 'OUTREACH_REGISTRATION_NOT_FOUND'), { kind: 'gone', code: 'OUTREACH_REGISTRATION_NOT_FOUND' }],
    ['details that were deleted', refused(409, 'OUTREACH_REGISTRATION_REDACTED'), { kind: 'gone', code: 'OUTREACH_REGISTRATION_REDACTED' }],
    ['a route not there', refused(404, 'NOT_FOUND'), { kind: 'refused', words: null }],
    ['a session that ended', refused(401, 'SESSION_REQUIRED'), { kind: 'refused', words: null }],
  ])('%s: nothing is saved, and everything stays typed', async (_who, refusal, stop) => {
    const here = page(health)
    here.type('hiv', { posttestCounselled: true })
    health.next(refusal)
    expect((await here.save()).stop).toEqual(stop)
    expect(health.saves).toHaveLength(1)
    expect(here.unsaved()).toEqual(['hiv'])
  })

  it('this person’s saves only (403), or their results altogether', async () => {
    const here = page(health)
    here.type('hiv', { posttestCounselled: true })
    health.next(refused(403, 'PERMISSION_DENIED'), refused(403, 'PERMISSION_DENIED'))
    expect((await here.save()).stop).toMatchObject({ kind: 'refused', words: expect.stringContaining('Ask your clinical lead.') })
    health.read.mockRejectedValueOnce(refused(403, 'PERMISSION_DENIED'))
    expect((await here.save()).stop).toEqual({ kind: 'not-allowed' })
  })

  it('says they are gone where Health ID holds no results for them any more', async () => {
    const here = page(health)
    here.type('hiv', { posttestCounselled: true })
    health.next(refused(412, 'VERSION_CONFLICT'))
    health.read.mockResolvedValueOnce({ sensitiveTests: null })
    expect((await here.save()).stop).toEqual({ kind: 'gone', code: 'OUTREACH_REGISTRATION_REDACTED' })
    expect(health.saves).toHaveLength(1)
  })
})

describe('one sent before that arrives between the look and the save of one press', () => {
  it('is asked about, and nothing is said to stay that it has taken the place of', async () => {
    const here = page(health)
    here.type('syphilis', { referredTo: 'Demo clinic' })
    health.colleague('syphilis', { referredTo: 'Clinic Theirs' })
    await here.save()
    health.next(NO_SIGNAL)
    await here.save()
    const [sent] = health.saves.slice(-1)
    here.type('syphilis', { referredTo: '', posttestCounselled: true })
    health.next(() => { health.store(sent!.tests, sent!.version) })
    const result = await here.save()
    expect(result.asks.syphilis?.referredTo).toMatchObject({ there: 'Demo clinic' })
    expect(result.gave).toEqual([])
    expect(health.now().tests[0]).toMatchObject({ referredTo: 'Demo clinic', posttestCounselled: true })
  })
})

describe('in any order of saves, lost answers and colleagues', () => {
  const CODES = ['hiv', 'syphilis'] as const
  const CLINICS = ['', 'Clinic A', 'Clinic B']
  type Places = Record<string, string | boolean>
  /** Numbers that look random, and are the same each time. */
  const dice = (seed: number) => () => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return (seed >>> 16) / 65_536 }

  /** One person's page and their colleagues for a dozen turns: what went wrong, if anything. */
  async function play(order: number, own: boolean): Promise<string[]> {
    const roll = dice(order)
    const pick = <Of,>(of: readonly Of[]): Of => of[Math.floor(roll() * of.length)]!
    const wrong: string[] = []
    const health = healthId(row('hiv'), row('syphilis'))
    const placesOf = (held: OutreachSensitiveTests): Places => Object.fromEntries(held.tests.flatMap(entry => PARTS.map(part => [`${entry.test}.${part}`, partsOf(entry)[part]])))
    const held = () => placesOf(health.now())
    /** Whose each value is that Health ID holds, now and when it last answered this page. */
    let whose: Record<string, 'here' | 'colleague'> = {}
    let known = whose
    /** The versions colleagues' saves made. */
    const theirs: number[] = []
    const change = (who: 'here' | 'colleague', write: () => void, check: (place: string, was: string | boolean) => void = () => undefined) => {
      const was = held()
      write()
      for (const [place, value] of Object.entries(held())) if (value !== was[place]) { check(place, was[place]!); whose = { ...whose, [place]: who } }
    }
    const colleague = () => {
      const [code, part] = [pick(CODES), pick(PARTS)]
      change('colleague', () => health.colleague(code, { [part]: part === 'referredTo' ? pick(CLINICS) || null : !partsOf(health.holds(code))[part] }))
      theirs.push(health.version())
    }
    const shown = held()
    /** What stood in each box itself, with nothing typed there; and every referral sent from here. */
    const boxed = held()
    const fromHere = new Set<string>()
    /** Sent with no answer, and on its way yet: taken when it arrives, if nobody has saved since. */
    const onTheWay: { tests: readonly OutreachSensitiveTestInput[]; on: number | null }[] = []
    const arrive = () => {
      const first = onTheWay.shift()
      if (first && first.on === health.version()) change('here', () => health.store(first.tests, first.on))
    }
    const here = page({
      now: health.now,
      read: vi.fn(async () => {
        if (roll() < 0.3) colleague()
        if (roll() < 0.2) throw NO_SIGNAL
        known = whose
        return { sensitiveTests: health.now() }
      }),
      put: vi.fn(async (tests: readonly OutreachSensitiveTestInput[], write: { version: number | null }) => {
        if (roll() < 0.3) colleague()
        const luck = roll()
        if (luck < 0.2) {
          if (roll() < 0.6) onTheWay.push({ tests, on: write.version })
          for (const test of tests) fromHere.add(`${test.test}.referredTo=${partsOf(test).referredTo}`)
          throw NO_SIGNAL
        }
        const sending = Object.fromEntries(tests.map(test => [`${test.test}.referredTo`, partsOf(test).referredTo]))
        change('here', () => health.store(tests, write.version), (place, was) => {
          if (shown[place] !== was) wrong.push(`order ${order}: wrote over ${place}=${String(was)}, never shown`)
          // Only what stood in the box itself, or was sent from here, goes when the box is emptied.
          if (sending[place] === '' && was && boxed[place] !== was && !fromHere.has(`${place}=${String(was)}`)) wrong.push(`order ${order}: an emptied box cleared ${place}=${String(was)}`)
        })
        for (const [place, value] of Object.entries(sending)) fromHere.add(`${place}=${value}`)
        if (luck < 0.5) throw NO_SIGNAL
        known = whose
        return { sensitiveTests: health.now() }
      }),
    }, false, own)
    /** What the person sees: in each box where nothing is typed, and in the questions. */
    const see = (asks: FollowUpSave['asks']) => {
      for (const [place, value] of Object.entries(placesOf(here.shown()))) {
        const [code, part] = place.split('.') as [OutreachSensitiveTestCode, keyof Parts]
        const ask = asks[code]?.[part]
        if (ask && ask.there !== value) wrong.push(`order ${order}: asks about ${place} with ${String(ask.there)}, not ${String(value)}`)
        if (ask?.other && known[place] !== 'colleague') wrong.push(`order ${order}: says someone else did ${place}`)
        if (ask || !(part in (here.typed()[code]?.now ?? {}))) shown[place] = value
        if (!(part in (here.typed()[code]?.now ?? {}))) boxed[place] = value
      }
    }
    for (let turn = 0; turn < 12; turn += 1) {
      const what = roll()
      if (what < 0.15) colleague()
      else if (what < 0.25) arrive()
      else if (what < 0.55) {
        const [code, part] = [pick(CODES), pick(PARTS)]
        here.type(code, { [part]: part === 'referredTo' ? pick(CLINICS) : roll() < 0.5 })
      } else {
        const [typed, from] = [here.typed(), here.shown().version]
        const result = await here.save()
        see(result.asks)
        if (result.together && !theirs.some(version => version > from && version <= here.shown().version)) wrong.push(`order ${order}: says someone else saved`)
        for (const code of CODES) for (const part of PARTS) {
          const value = typed[code]?.now[part]
          if (value === undefined || value === typed[code]!.seen[part] || part in (here.typed()[code]?.now ?? {}) || result.uncleared.includes(code)) continue
          // Theirs stays, and the page says so.
          if (part === 'referredTo' && result.gave.includes(code)) { if (known[`${code}.${part}`] !== 'colleague') wrong.push(`order ${order}: says a colleague’s ${code}.${part} stays`); continue }
          if (partsOf(here.shown().tests.find(entry => entry.test === code))[part] !== value) wrong.push(`order ${order}: let ${code}.${part} go without a word`)
        }
        // All settled, by what the page says: then nothing on its way can change what was typed here any more.
        if (!result.late && !here.unsaved().length) {
          const before = held()
          for (const { tests, on } of onTheWay) if (on === health.version()) for (const sent of tests) for (const part of PARTS) {
            if (part in (typed[sent.test]?.now ?? {}) && partsOf(sent)[part] !== before[`${sent.test}.${part}`]) wrong.push(`order ${order}: says ${sent.test}.${part} is settled, with one on its way`)
          }
        }
        if (result.late && !here.unsaved().length) wrong.push(`order ${order}: one may still arrive, and the page may be left without a word`)
      }
    }
    return wrong
  }

  it.each([['is known', false], ['can’t be known', true]])('nothing is written over that wasn’t shown, no newer referral goes with an emptied box, nobody is named who did nothing, and nothing typed just goes: whose it is %s', async (_whose, own) => {
    const wrong: string[] = []
    for (let order = 1; order <= 1_000; order += 1) wrong.push(...await play(order, own))
    expect(wrong).toEqual([])
  })
})
