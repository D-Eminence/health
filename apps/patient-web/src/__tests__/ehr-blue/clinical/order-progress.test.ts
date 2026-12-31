import { describe, expect, it } from 'vitest'
import {
  PHARMACY_WITHDRAWN, PROGRESS_UNAVAILABLE, SENT_ELSEWHERE, askedBeside, cancelNotTold, labHasNoCopy, labHoldsThisVersion, labNeedsAttention, labNeedsNewRequest,
  ownProgressText, progressDetail, progressTime,
} from '../../../ehr-blue/clinical/consult/orders/progress'
import { labHandoffOutcome } from '../../../ehr-blue/clinical/consult/orders/words'
import { ENCOUNTER_ID, PATIENT_ID } from './harness'

/**
 * ORD-3 (live contract, hid-system 4c843270): each prescription and lab request's `ownProgress`, in the contract's
 * screen words, with times in West Africa Time. Everything is fictional.
 */

/** 23 Nov 2026, 12:00 in Lagos (11:00 UTC): "today" for these words. */
const NOW = new Date('2026-11-23T11:00:00.000Z')
/** 10:40, 10:52, 11:05 and 09:30 in Lagos on that day (UTC+1). */
const AT_1040 = '2026-11-23T09:40:00.000Z'
const AT_1052 = '2026-11-23T09:52:00.000Z'
const AT_1105 = '2026-11-23T10:05:00.000Z'
const AT_0930 = '2026-11-23T08:30:00.000Z'

const order = (fields: Record<string, unknown>) => ({ id: 'rx-1', patientId: PATIENT_ID, encounterId: ENCOUNTER_ID, createdAt: AT_0930, ...fields })
const rx = (ownProgress: unknown, fields: Record<string, unknown> = {}) => ownProgressText('pharmacy', order({ status: 'active', ownProgress, ...fields }), NOW)
const lab = (ownProgress: unknown, fields: Record<string, unknown> = {}) => ownProgressText('laboratory', order({ status: 'active', ownProgress, ...fields }), NOW)
const pharmacy = (status: string, times: Record<string, unknown> = {}) => ({ status, receivedAt: null, dispensedAt: null, reversedAt: null, ...times })
const laboratory = (status: string, times: Record<string, unknown> = {}) => ({ status, receivedAt: null, collectedAt: null, lastResultAt: null, ...times })

describe('a prescription’s own pharmacy progress (ORD-3)', () => {
  it.each([
    ['received', pharmacy('received', { receivedAt: AT_1040 }), 'Received 10:40'],
    ['dispensed', pharmacy('dispensed', { receivedAt: AT_1040, dispensedAt: AT_1105 }), 'Dispensed 11:05'],
    ['dispensing_reversed', pharmacy('dispensing_reversed', { receivedAt: AT_1040, dispensedAt: AT_1052, reversedAt: AT_1105 }), 'Dispensing reversed 11:05'],
    ['withdrawn', pharmacy('withdrawn', { receivedAt: AT_1040 }), PHARMACY_WITHDRAWN],
    ['sent_elsewhere with no route', pharmacy('sent_elsewhere', { receivedAt: AT_1040 }), SENT_ELSEWHERE],
    ['unknown', pharmacy('unknown'), PROGRESS_UNAVAILABLE],
  ])('says %s in the contract’s words', (_name, progress, words) => {
    expect(rx(progress)).toBe(words)
  })

  it('names the pharmacy a prescription sent elsewhere went to, from its own route', () => {
    const orderRoute = { id: 'route-1', effectiveState: 'accepted', receivingFacility: { id: 'f-1', name: 'Demo Pharmacy', available: true } }
    expect(rx(pharmacy('sent_elsewhere', { receivedAt: AT_1040 }), { orderRoute })).toBe('Sent to Demo Pharmacy by the prescribing team')
    // A route with no name says the contract's fallback.
    expect(rx(pharmacy('sent_elsewhere'), { orderRoute: { ...orderRoute, receivingFacility: { id: 'f-1', name: ' ', available: true } } })).toBe(SENT_ELSEWHERE)
  })

  it('says nothing for not_received: a draft never sent, or no work in this pharmacy', () => {
    expect(rx(pharmacy('not_received'), { status: 'draft' })).toBeNull()
    expect(rx(pharmacy('not_received'))).toBeNull()
  })

  it('says "Accepted 10:52" (ORD-4) only when its time is there, and otherwise what the pharmacy having it says', () => {
    expect(rx({ ...pharmacy('accepted', { receivedAt: AT_1040 }), acceptedAt: AT_1052 })).toBe('Accepted 10:52')
    // ORD-4's planned "Before this ships": never "Accepted" without a pharmacist's acceptance time.
    expect(rx(pharmacy('accepted', { receivedAt: AT_1040 }))).toBe('Received 10:40')
    expect(rx({ ...pharmacy('accepted'), acceptedAt: 'not a time' })).toBe('Received')
  })

  it('names no pharmacist: ownProgress carries none, and a name sent anyway is not said', () => {
    expect(rx({ ...pharmacy('dispensed', { dispensedAt: AT_1105 }), dispensedBy: 'Pharmacist One' })).toBe('Dispensed 11:05')
  })
})

describe('a lab request’s own laboratory progress (ORD-3)', () => {
  it.each([
    ['received', laboratory('received', { receivedAt: AT_1040 }), 'Received 10:40'],
    ['sample_collected', laboratory('sample_collected', { receivedAt: AT_0930, collectedAt: AT_0930 }), 'Sample taken 09:30'],
    ['some_results_ready', laboratory('some_results_ready', { collectedAt: AT_0930, lastResultAt: AT_1052 }), 'Some results ready 10:52'],
    ['results_ready', laboratory('results_ready', { collectedAt: AT_0930, lastResultAt: AT_1105 }), 'Results ready 11:05'],
    ['unknown', laboratory('unknown'), PROGRESS_UNAVAILABLE],
  ])('says %s in the contract’s words', (_name, progress, words) => {
    expect(lab(progress)).toBe(words)
  })

  it('says nothing for not_received on a draft', () => {
    expect(lab(laboratory('not_received'), { status: 'draft' })).toBeNull()
    expect(lab(laboratory('not_received'), { status: 'draft', orderRoute: null })).toBeNull()
  })

  it('says an active request the laboratory has no copy of is not received yet, naming the laboratory when given its name', () => {
    expect(lab(laboratory('not_received'), { orderRoute: null })).toBe('Not received by the laboratory yet')
    expect(ownProgressText('laboratory', order({ status: 'active', ownProgress: laboratory('not_received'), orderRoute: null }), NOW, 'Demo Hospital laboratory'))
      .toBe('Not received by Demo Hospital laboratory yet')
  })

  it.each([
    // The EHR leaves the route out when it could not be read, and the chart summary sends none: never taken for "no route".
    ['the answer does not say whether it was sent elsewhere', { status: 'active' }],
    ['it was sent to another laboratory', { status: 'active', orderRoute: { id: 'route-1', effectiveState: 'sent', receivingFacility: { name: 'Demo Laboratory' } } }],
    ['its route cannot be read', { status: 'active', orderRoute: {} }],
    ['it is on hold', { status: 'on_hold', orderRoute: null }],
    ['it is cancelled', { status: 'cancelled', orderRoute: null }],
    ['it is completed', { status: 'completed', orderRoute: null }],
  ])('says nothing for not_received when %s', (_when, fields) => {
    expect(lab(laboratory('not_received'), fields)).toBeNull()
    expect(labHasNoCopy(order({ ownProgress: laboratory('not_received'), ...fields }))).toBe(false)
  })

  const route = (fields: Record<string, unknown>) => ({ id: 'route-1', effectiveState: 'sent', acceptedAt: null, endedKind: null, receivingFacility: { name: 'Demo Laboratory' }, ...fields })

  // The EHR's own rule for a route in force: waiting, accepted or completed, or ever accepted (staff/orderRoutes.ts routedElsewhere).
  it.each([
    ['declined it', { effectiveState: 'declined', endedKind: 'declined' }],
    ['had not accepted it when the patient stopped it', { effectiveState: 'withdrawn', endedKind: 'patient' }],
    ['had not accepted it when it was withdrawn', { effectiveState: 'withdrawn', endedKind: 'clinician' }],
    ['did not accept it in time', { effectiveState: 'expired', endedKind: 'expired' }],
  ])('says not received where another laboratory %s: nobody has the request', (_what, fields) => {
    expect(labHasNoCopy(order({ status: 'active', ownProgress: laboratory('not_received'), orderRoute: route(fields) }))).toBe(true)
    expect(lab(laboratory('not_received'), { orderRoute: route(fields) })).toBe('Not received by the laboratory yet')
  })

  it.each([
    ['is still to accept it', { effectiveState: 'sent' }],
    ['accepted it', { effectiveState: 'accepted', acceptedAt: AT_1040 }],
    ['has answered it', { effectiveState: 'completed', acceptedAt: AT_1040, endedKind: 'results_released' }],
    ['accepted it and ended it', { effectiveState: 'cancelled', acceptedAt: AT_1040, endedKind: 'receiving_unable' }],
    ['accepted it and sent nothing back in time', { effectiveState: 'expired', acceptedAt: AT_1040, endedKind: 'expired' }],
  ])('says nothing for not_received where another laboratory %s', (_what, fields) => {
    expect(labHasNoCopy(order({ status: 'active', ownProgress: laboratory('not_received'), orderRoute: route(fields) }))).toBe(false)
    expect(lab(laboratory('not_received'), { orderRoute: route(fields) })).toBeNull()
  })

  it('keeps "Progress not available right now" when the laboratory could not be asked, and prescriptions as they are', () => {
    expect(lab(laboratory('unknown'), { orderRoute: null })).toBe(PROGRESS_UNAVAILABLE)
    expect(rx(pharmacy('not_received'), { orderRoute: null })).toBeNull()
  })

  it('names this hospital’s laboratory for a request it received, when given its name (QA of 1 Dec, item 5)', () => {
    const named = (progress: unknown) => ownProgressText('laboratory', order({ status: 'active', ownProgress: progress }), NOW, 'Demo Hospital laboratory')
    expect(named(laboratory('received', { receivedAt: AT_1040 }))).toBe('Sent to Demo Hospital laboratory at 10:40')
    expect(named(laboratory('received'))).toBe('Sent to Demo Hospital laboratory')
    // Later steps, and a prescription, keep their own words.
    expect(named(laboratory('sample_collected', { collectedAt: AT_0930 }))).toBe('Sample taken 09:30')
    expect(ownProgressText('pharmacy', order({ status: 'active', ownProgress: pharmacy('received', { receivedAt: AT_1040 }) }), NOW, 'Demo Hospital laboratory'))
      .toBe('Received 10:40')
  })

  it('names the laboratory as a history row’s line too, so History and the Orders card agree', () => {
    const record = order({ status: 'active', ownProgress: laboratory('received') })
    expect(progressDetail('laboratory', record, 'Demo Hospital laboratory')).toEqual(['Sent to Demo Hospital laboratory'])
    expect(progressDetail('laboratory', record)).toEqual(['Received'])
  })
})

describe('a lab request whose sample this hospital’s laboratory rejected', () => {
  const rejected = (times: Record<string, unknown> = {}) => laboratory('received', { receivedAt: AT_1040, sampleRejected: true, sampleRejectedAt: AT_1105, ...times })
  const elsewhere = (effectiveState: string) => ({ id: 'route-1', effectiveState, acceptedAt: null, receivingFacility: { id: 'f-1', name: 'Demo Laboratory', available: true } })

  it('says so with its time instead of the receipt, also where the laboratory’s name is given', () => {
    expect(lab(rejected())).toBe('Sample rejected 11:05')
    expect(lab(rejected({ sampleRejectedAt: null }))).toBe('Sample rejected')
    expect(ownProgressText('laboratory', order({ status: 'active', ownProgress: rejected() }), NOW, 'Demo Hospital laboratory')).toBe('Sample rejected 11:05')
    expect(progressDetail('laboratory', order({ status: 'active', ownProgress: rejected() }), 'Demo Hospital laboratory')).toEqual([expect.stringMatching(/^Sample rejected /)])
  })

  it('needs the prescriber while it is active and with no other laboratory', () => {
    const needs = (fields: Record<string, unknown> = {}) => labNeedsNewRequest(order({ status: 'active', ownProgress: rejected(), ...fields }))
    expect(needs()).toBe(true)
    expect(needs({ orderRoute: null })).toBe(true)
    expect(needs({ orderRoute: elsewhere('declined') })).toBe(true)
    for (const state of ['sent', 'accepted']) expect(needs({ orderRoute: elsewhere(state) })).toBe(false)
    for (const status of ['cancelled', 'completed', 'draft']) expect(needs({ status })).toBe(false)
    expect(labNeedsAttention(order({ status: 'active', ownProgress: rejected() }))).toBe(true)
    expect(labNeedsAttention(order({ status: 'active', ownProgress: laboratory('received') }))).toBe(false)
    expect(labNeedsAttention(order({ status: 'active', ownProgress: laboratory('not_received'), orderRoute: null }))).toBe(true)
  })

  it.each([
    ['says that none was', laboratory('received', { receivedAt: AT_1040, sampleRejected: false, sampleRejectedAt: null }), 'Received 10:40'],
    ['doesn’t say', laboratory('received', { receivedAt: AT_1040 }), 'Received 10:40'],
    ['says it in another way than yes or no', laboratory('received', { receivedAt: AT_1040, sampleRejected: 'yes' }), 'Received 10:40'],
    ['has a result all the same', laboratory('results_ready', { lastResultAt: AT_1052, sampleRejected: true, sampleRejectedAt: AT_1105 }), 'Results ready 10:52'],
  ])('is not said where the answer %s', (_what, ownProgress, words) => {
    expect(lab(ownProgress)).toBe(words)
    expect(labNeedsNewRequest(order({ status: 'active', ownProgress }))).toBe(false)
  })

  it('leaves nobody to tell once the request is cancelled', () => {
    expect(cancelNotTold(order({ status: 'cancelled', ownProgress: rejected() }), 'Demo Hospital laboratory')).toBeNull()
    expect(cancelNotTold(order({ status: 'cancelled', ownProgress: laboratory('received') }), 'Demo Hospital laboratory')).not.toBeNull()
  })
})

describe('what a backend without ORD-3, or a malformed value, leaves on the screen', () => {
  it('says nothing when the backend sends no ownProgress (today’s behaviour)', () => {
    expect(ownProgressText('pharmacy', order({ status: 'active' }), NOW)).toBeNull()
    expect(ownProgressText('laboratory', order({ status: 'active' }), NOW)).toBeNull()
    expect(rx(null)).toBeNull()
    expect(progressDetail('pharmacy', order({ status: 'active' }))).toBeUndefined()
  })

  it.each([
    ['a string', 'dispensed'],
    ['a number', 3],
    ['a list', [pharmacy('dispensed')]],
    ['an object with no status', { receivedAt: AT_1040 }],
    ['a status that is not text', { status: 7 }],
    ['a status it does not know', pharmacy('teleported')],
    ['the other kind’s status', laboratory('results_ready')],
  ])('says progress is not available for %s, and never fails', (_name, progress) => {
    expect(rx(progress)).toBe(PROGRESS_UNAVAILABLE)
  })

  it('reads a pharmacy status on a lab request as not understood', () => {
    expect(lab(pharmacy('dispensed', { dispensedAt: AT_1105 }))).toBe(PROGRESS_UNAVAILABLE)
  })

  it('leaves the time off when it is missing or not a date', () => {
    expect(rx(pharmacy('dispensed'))).toBe('Dispensed')
    expect(rx(pharmacy('dispensed', { dispensedAt: 'yesterday' }))).toBe('Dispensed')
    expect(rx(pharmacy('dispensed', { dispensedAt: 1_700_000_000 }))).toBe('Dispensed')
    expect(lab(laboratory('sample_collected', { collectedAt: '' }))).toBe('Sample taken')
  })
})

describe('progress times', () => {
  it('says a time today in Lagos on the 24-hour clock, and another day with its date, never all in numbers', () => {
    expect(progressTime(AT_1105, NOW)).toBe('11:05')
    // 23:30 UTC on 22 Nov is 00:30 on 23 Nov in Lagos: today there.
    expect(progressTime('2026-11-22T23:30:00.000Z', NOW)).toBe('00:30')
    expect(progressTime('2026-11-21T10:05:00.000Z', NOW)).toBe('21 Nov 2026, 11:05')
    expect(progressTime(null, NOW)).toBe('')
  })
})

describe('what a cancelled lab request says of the laboratory that has a copy of it', () => {
  const said = (ownProgress: unknown, name = 'Demo Hospital laboratory') => cancelNotTold(order({ status: 'cancelled', ownProgress }), name)
  const NOT_TOLD = 'Demo Hospital laboratory has this request, and isn’t told that it was cancelled here. Contact the laboratory if the test should not be done.'

  it.each([
    ['has received it', laboratory('received', { receivedAt: AT_0930 }), NOT_TOLD],
    ['has taken the sample', laboratory('sample_collected', { receivedAt: AT_0930, collectedAt: AT_1040 }), NOT_TOLD],
    ['has some of its results ready', laboratory('some_results_ready', { lastResultAt: AT_1105 }),
      'This request was cancelled here, but Demo Hospital laboratory has some results ready. Check them, and contact the laboratory if the rest should not be done.'],
    ['has every result ready', laboratory('results_ready', { lastResultAt: AT_1105 }),
      'This request was cancelled here, but Demo Hospital laboratory did the test and the results are ready. Check them.'],
  ])('goes by the results where the laboratory %s', (_what, ownProgress, words) => {
    expect(said(ownProgress)).toBe(words)
  })

  it.each([
    ['has no copy', laboratory('not_received')],
    ['can’t be asked', laboratory('unknown')],
    ['answers something this page doesn’t know', laboratory('half_ready')],
    ['answers no progress', undefined],
    ['answers something that is no progress', 'results_ready'],
  ])('says nothing where the laboratory %s', (_what, ownProgress) => {
    expect(said(ownProgress)).toBeNull()
  })

  it('names a hospital’s laboratory that has no name of its own at the start of a sentence and inside one', () => {
    expect(said(laboratory('received'), 'this hospital’s laboratory')).toMatch(/^This hospital’s laboratory has this request,/)
    expect(said(laboratory('results_ready'), 'this hospital’s laboratory')).toContain('but this hospital’s laboratory did the test')
  })
})

describe('whether the laboratory holds the lab request as it is now', () => {
  const holds = (ownProgress: unknown, updatedAt: unknown = AT_0930) => labHoldsThisVersion(order({ status: 'active', updatedAt, ownProgress }))
  it.each(['received', 'sample_collected', 'some_results_ready', 'results_ready'])('it does where nothing changed after it received it: %s', status => {
    expect(holds(laboratory(status, { receivedAt: AT_1040 }))).toBe(true)
  })
  it.each([
    ['the request changed after it was received', laboratory('results_ready', { receivedAt: AT_1040 }), AT_1052],
    ['both have the same time', laboratory('received', { receivedAt: AT_1040 }), AT_1040],
    ['the read doesn’t say when it was received', laboratory('results_ready', { lastResultAt: AT_1105 }), AT_0930],
    ['the read doesn’t say when the request last changed', laboratory('received', { receivedAt: AT_1040 }), null],
    ['the laboratory couldn’t be asked', laboratory('unknown'), AT_0930],
    ['the laboratory has no copy', laboratory('not_received'), AT_0930],
    ['the backend says nothing of it', undefined, AT_0930],
  ])('not known, or not so, where %s', (_why, progress, updatedAt) => {
    expect(holds(progress, updatedAt)).toBe(false)
  })
})

describe('what a warning about a lab request asks for, beside the request as read', () => {
  // By what Lab answered: what is left of the warning where the request can't be sent any more.
  it.each([
    ['refused it', { state: 'failed', status: 409, code: 'LAB_TEST_UNKNOWN' }, 'Lab request created in the EHR: its status is saved, but Lab refused it.'],
    ['did not confirm it', { state: 'failed', status: 502, code: '' }, 'Lab request created in the EHR: its status is saved, but Lab did not confirm it, so the Laboratory may not have it.'],
    ['found it changed', { state: 'failed', status: 409, code: 'LAB_ORDER_NOT_CURRENT' }, 'Lab request created in the EHR, but it changed again before Lab accepted it, and Lab may hold that later version: check the request.'],
    ['was not asked', { state: 'not_sent', code: 'LAB_ACCESS_DENIED' }, 'Lab request created in the EHR, not sent to Lab: your role cannot send requests to Lab.'],
  ] as const)('asks for Send to Lab only where the request can still be sent: Lab %s', (_what, handoff, rest) => {
    const elsewhere = { id: 'route-1', effectiveState: 'sent', receivingFacility: { name: 'Demo Laboratory' } }
    for (const canSend of [true, false]) {
      const { text } = labHandoffOutcome(handoff, 'created', canSend)
      expect(text).toContain('use Send to Lab on')
      expect(askedBeside(text, order({ status: 'active', orderRoute: null }))).toBe(text)
      for (const over of [{ status: 'cancelled' }, { status: 'on_hold' }, { status: 'active', orderRoute: elsewhere },
        { status: 'active', orderRoute: null, ownProgress: { status: 'some_results_ready', withdrawn: true } }]) expect(askedBeside(text, order(over))).toBe(rest)
    }
  })
})
