import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The billing client against hid-system BILL-1 (claude/sprint-billing-backend): healthcare-operations on every billing
 * request, the facility in its header and never a Health ID in an address, BILL-1's answer shapes taken as the pages
 * read them, each refusal in BILL-1's words (never "permission"), and served.ts learning from each answer whether
 * billing answers at a facility. Every facility, bill and person here is fictional.
 */
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ name: 'local', apiBaseUrl: 'https://gateway.test' }) }))

const FACILITY = 'a0000000-0000-4000-8000-000000000001'
const BILL = 'b0000000-0000-4000-8000-000000000002'

beforeEach(() => vi.resetModules())
afterEach(() => vi.unstubAllGlobals())

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const problem = (code: string, status: number, detail = 'server words') => answer({ type: 'about:blank', title: code, status, detail, code }, status)

async function client(...responses: Response[]) {
  const fetch = vi.fn()
  for (const response of responses) fetch.mockResolvedValueOnce(response)
  vi.stubGlobal('fetch', fetch)
  const { setStaffSessionReady } = await import('../../../../staff/session')
  setStaffSessionReady(true)
  const api = await import('../../../../ehr-blue/departments/commerce/api')
  const served = await import('../../../../ehr-blue/departments/commerce/served')
  return { fetch, ...api, ...served }
}

describe('a billing request', () => {
  it('runs for healthcare operations at the facility, with an Idempotency-Key on every write', async () => {
    const { fetch, commerce } = await client(answer({ items: [], nextPage: null, page: 1 }), answer({ id: BILL, version: 6 }))
    await commerce.bills(FACILITY, { source: 'visit', q: 'B-000412' })
    await commerce.voidPayment(FACILITY, BILL, 'c0000000-0000-4000-8000-000000000003', 'Refund: returned', 5, 'key-0000000000000001')
    const [readUrl, read] = fetch.mock.calls[0]!
    expect(new URL(String(readUrl)).search).toBe('?source=visit&q=B-000412')
    expect(new Headers(read.headers).get('X-Purpose-Of-Use')).toBe('healthcare-operations')
    expect(new Headers(read.headers).get('X-Facility-ID')).toBe(FACILITY)
    const [, write] = fetch.mock.calls[1]!
    expect(new Headers(write.headers).get('Idempotency-Key')).toBe('key-0000000000000001')
    expect(JSON.parse(String(write.body))).toEqual({ reason: 'Refund: returned', expectedVersion: 5 })
  })

  it('sends the till a payment is cancelled at with a day per till, and none otherwise', async () => {
    const { fetch, commerce } = await client(answer({ id: BILL, version: 6 }), answer({ id: BILL, version: 7 }))
    await commerce.voidPayment(FACILITY, BILL, 'c0000000-0000-4000-8000-000000000003', 'Refund: returned', 5, 'key-0000000000000002', 'd0000000-0000-4000-8000-000000000004')
    await commerce.voidPayment(FACILITY, BILL, 'c0000000-0000-4000-8000-000000000003', 'Recorded twice', 6, 'key-0000000000000003', null)
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({ reason: 'Refund: returned', expectedVersion: 5, tillId: 'd0000000-0000-4000-8000-000000000004' })
    expect(JSON.parse(String(fetch.mock.calls[1]![1].body))).toEqual({ reason: 'Recorded twice', expectedVersion: 6 })
  })

  it('never sends a search shaped like a Health ID or an 11-digit NIN, and says why in BILL-1’s words', async () => {
    const { fetch, commerce } = await client()
    // As the database refuses (0163 commercial.search_text): with "HID-", 11 digits or more, or a word of 6 Health ID
    // characters mixing letters and digits (a Health ID typed without its "HID-").
    for (const q of ['HID-ZDEMAAA2', 'hid-zdemaaa2', '123 4567 8901', 'ZDEM2A', 'zdem2a', 'ada 2bcz7k', 'Ada (ZDEM2A)']) {
      const bills = await commerce.bills(FACILITY, { q })
      expect(bills).toEqual({ ok: false, error: 'Search by bill number, receipt number or name. Do not type a Health ID or NIN here.',
        code: 'BILLING_SEARCH_TEXT_NOT_ALLOWED', status: 400 })
      // The price list and stock are searched by name only: their own words, never "bill number".
      for (const items of [await commerce.catalogueItems(FACILITY, { q }), await commerce.stock(FACILITY, { q })]) {
        expect(items).toEqual({ ok: false, error: 'Search by the item’s name. Do not type a Health ID or NIN here.',
          code: 'BILLING_SEARCH_TEXT_NOT_ALLOWED', status: 400 })
      }
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends what the database takes: bill and receipt numbers, names, and words that are not a Health ID', async () => {
    const { searchTextRefused } = await client()
    // 6 characters of letters only or digits only, or with a letter outside the Health ID alphabet (I, O) or a 0 or 1.
    for (const q of ['B-000412', 'R-2026-000123', 'Ada Test', 'Amoxicillin 500', 'ZDEMAA', '222345', 'ZDEM1A', 'ZDEMO2', 'ZDEM2AB', '1234567890']) {
      expect(searchTextRefused(q)).toBe(false)
    }
  })

  it('says a search the server refused in the price list’s and stock’s own words', async () => {
    const { commerce } = await client(problem('BILLING_SEARCH_TEXT_NOT_ALLOWED', 400), problem('BILLING_SEARCH_TEXT_NOT_ALLOWED', 400),
      problem('BILLING_SEARCH_TEXT_NOT_ALLOWED', 400))
    expect(await commerce.catalogueItems(FACILITY, { q: 'Ada' })).toMatchObject({ ok: false, error: 'Search by the item’s name. Do not type a Health ID or NIN here.' })
    expect(await commerce.stock(FACILITY, { q: 'Ada' })).toMatchObject({ ok: false, error: 'Search by the item’s name. Do not type a Health ID or NIN here.' })
    expect(await commerce.bills(FACILITY, { q: 'Ada' })).toMatchObject({ ok: false,
      error: 'Search by bill number, receipt number or name. Do not type a Health ID or NIN here.' })
  })

  it('takes the price list’s `more` and the day’s `{ shift }` as the pages read them, and a receipt of stock’s `items`', async () => {
    const day = { id: 'day-1', scope: 'facility', totals: [], version: 1 }
    const { commerce } = await client(
      answer({ items: [{ id: 'item-1' }], page: 2, pageSize: 50, more: true }),
      answer({ shift: day, scope: 'facility' }),
      answer({ shift: null, scope: 'cashier' }),
      answer({ items: [{ catalogueItemId: 'cat-1' }] }, 201))
    expect(await commerce.catalogueItems(FACILITY, { page: 2 })).toEqual({ ok: true, data: { items: [{ id: 'item-1' }], nextPage: 3 } })
    expect(await commerce.currentShift(FACILITY)).toEqual({ ok: true, data: day })
    expect(await commerce.currentShift(FACILITY)).toEqual({ ok: true, data: null })
    expect(await commerce.receiveStock(FACILITY, { lines: [] })).toEqual({ ok: true, data: { lines: [{ catalogueItemId: 'cat-1' }] } })
  })

  it('reads 404 BILLING_NOT_AVAILABLE as not switched on, and a missing bill as a missing bill', async () => {
    const { commerce } = await client(problem('BILLING_NOT_AVAILABLE', 404), problem('BILL_NOT_FOUND', 404))
    expect(await commerce.bill(FACILITY, BILL)).toEqual({ ok: false, notAvailable: true })
    expect(await commerce.bill(FACILITY, BILL)).toMatchObject({ ok: false, error: 'This was not found at this facility.', code: 'BILL_NOT_FOUND' })
  })

  it('says each refusal in BILL-1’s words, and a role’s refusal without "permission"', async () => {
    const { commerce } = await client(problem('OVERPAYMENT', 409), problem('SECOND_PERSON_REQUIRED', 403), problem('FORBIDDEN', 403),
      problem('VERSION_CONFLICT', 412), problem('OUT_OF_STOCK', 409), problem('VALIDATION_FAILED', 400))
    const words = []
    for (let index = 0; index < 6; index += 1) {
      const result = await commerce.recordPayment(FACILITY, BILL, { method: 'cash', amountKobo: 100 })
      if (!result.ok && !result.notAvailable) words.push(result.error)
    }
    expect(words).toEqual(['That is more than is due. Enter the amount due or less.',
      'Another member of staff must do this, not the person who recorded the payment.',
      'Your role here does not include this. Ask a billing officer or administrator.',
      'Someone else changed this. Reload it and try again.', 'Not enough in stock.',
      // The server does not always name the field: no "highlighted fields".
      'This wasn’t accepted, and nothing was changed. Check anything you typed here, then try again.'])
    expect(words.join(' ')).not.toMatch(/permission/i)
  })

  it('tells a service that can’t answer from a lost connection, and a key already used from both', async () => {
    const { commerce } = await client(problem('BILLING_UNAVAILABLE', 503), problem('INTERNAL_ERROR', 500), problem('IDEMPOTENCY_KEY_REUSED', 409))
    const words = []
    for (let index = 0; index < 3; index += 1) {
      const result = await commerce.recordPayment(FACILITY, BILL, { method: 'cash', amountKobo: 100 })
      if (!result.ok && !result.notAvailable) words.push(result.error)
    }
    const busy = 'Health ID couldn’t do this just now. Wait a minute, then try again.'
    expect(words).toEqual([busy, busy, 'An earlier try was already saved with other details. Check what was saved before you send it again.'])
  })

  it('knows which answers leave it open if a write was saved', async () => {
    const { isLostAnswer } = await import('../../../../ehr-blue/departments/commerce/api')
    const no = (status?: number) => ({ ok: false as const, error: 'x', ...(status === undefined ? {} : { status }) })
    expect([no(), no(0), no(408), no(500), no(502), no(503)].map(isLostAnswer)).toEqual([true, true, true, true, true, true])
    expect([no(400), no(403), no(409), no(412), { ok: false as const, notAvailable: true as const }, { ok: true as const, data: 1 }].map(isLostAnswer))
      .toEqual([false, false, false, false, false, false])
  })
})

describe('a waiver or HMO cover for one bill line (item 8)', () => {
  const LINE = 'a7777777-7777-4777-8777-777777777771'
  const line = (patch: object = {}) => ({ id: LINE, catalogueItemId: null, name: 'Consultation', quantity: 1, unitKobo: 500000, totalKobo: 500000, ...patch })
  const billWith = (patch: object = {}) => ({ id: BILL, number: 'B-000412', source: 'visit', status: 'part_paid', patient: null, totalKobo: 500000,
    paidKobo: 0, dueKobo: 300000, createdAt: '2026-11-26T08:10:00.000Z', version: 6, lines: [line({ hmoCoveredKobo: 200000, waivedKobo: 0 })],
    payments: [{ id: 'pay-1', method: 'waiver', amountKobo: 0, receivedBy: 'Patient One', receivedAt: '2026-11-26T08:20:00.000Z', voided: false, billLineId: LINE }],
    hmoCovers: [{ id: 'cover-1', billLineId: LINE, hmoId: 'h-1', hmoName: 'Demo HMO', amountKobo: 200000, approvalCode: 'AX-221', status: 'pending_claim',
      recordedBy: 'Patient One', recordedAt: '2026-11-26T08:25:00.000Z' }], ...patch })

  it('sends the line with the waiver or HMO cover', async () => {
    const { fetch, commerce } = await client(answer(billWith()))
    await commerce.recordPayment(FACILITY, BILL, { method: 'hmo', amountKobo: 100000, reference: 'AX-221', hmoId: 'h-1', billLineId: LINE, expectedVersion: 5 })
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({ method: 'hmo', amountKobo: 100000, reference: 'AX-221', hmoId: 'h-1', billLineId: LINE, expectedVersion: 5 })
  })

  it('reads each line’s cover and waivers, and each payment’s and cover’s line', async () => {
    const { commerce } = await client(answer(billWith()))
    const read = await commerce.bill(FACILITY, BILL)
    if (!read.ok) throw new Error('not read')
    expect(read.data.lines[0]).toMatchObject({ hmoCoveredKobo: 200000, waivedKobo: 0 })
    expect(read.data.payments[0]!.billLineId).toBe(LINE)
    expect(read.data.hmoCovers![0]!.billLineId).toBe(LINE)
  })

  it('takes a bill from a backend without them as nothing covered or waived, and no line', async () => {
    const { commerce } = await client(answer(billWith({ lines: [line()], payments: [{ id: 'pay-1', method: 'cash', amountKobo: 100, receivedBy: 'Patient One',
      receivedAt: '2026-11-26T08:20:00.000Z', voided: false }], hmoCovers: [{ id: 'cover-1', hmoId: 'h-1', hmoName: 'Demo HMO', amountKobo: 1, approvalCode: 'AX',
      status: 'pending_claim', recordedBy: 'Patient One', recordedAt: '2026-11-26T08:25:00.000Z' }] })),
    answer({ items: [billWith({ lines: [line({ hmoCoveredKobo: null, waivedKobo: null })] })], nextPage: null }))
    const read = await commerce.bill(FACILITY, BILL)
    if (!read.ok) throw new Error('not read')
    expect(read.data.lines[0]).toMatchObject({ hmoCoveredKobo: 0, waivedKobo: 0 })
    expect(read.data.payments[0]!.billLineId).toBeNull()
    expect(read.data.hmoCovers![0]!.billLineId).toBeNull()
    const list = await commerce.bills(FACILITY)
    if (!list.ok) throw new Error('not read')
    expect(list.data.items[0]!.lines[0]).toMatchObject({ hmoCoveredKobo: 0, waivedKobo: 0 })
  })

  it('refuses a bill whose cover, waivers or line come in the wrong shape, rather than guess what is left', async () => {
    const wrong = [
      billWith({ lines: [line({ hmoCoveredKobo: '200000' })] }),
      billWith({ lines: [line({ waivedKobo: -1 })] }),
      billWith({ lines: [line({ waivedKobo: 1.5 })] }),
      billWith({ payments: [{ id: 'pay-1', method: 'waiver', amountKobo: 1, receivedBy: 'Patient One', receivedAt: '2026-11-26T08:20:00.000Z', voided: false, billLineId: 7 }] }),
      billWith({ hmoCovers: [{ id: 'cover-1', billLineId: { id: LINE }, hmoId: 'h-1', hmoName: 'Demo HMO', amountKobo: 1, approvalCode: 'AX', status: 'pending_claim',
        recordedBy: 'Patient One', recordedAt: '2026-11-26T08:25:00.000Z' }] }),
    ]
    const { commerce, BILL_UNREADABLE } = await client(...wrong.map(bill => answer(bill)), answer({ items: [wrong[0]], nextPage: null }), answer(wrong[1]))
    for (let index = 0; index < wrong.length; index += 1) {
      expect(await commerce.bill(FACILITY, BILL)).toEqual({ ok: false, error: BILL_UNREADABLE, code: 'INVALID_RESPONSE', status: 502 })
    }
    expect(await commerce.bills(FACILITY)).toMatchObject({ ok: false, error: BILL_UNREADABLE })
    // A payment the server recorded and answered in a shape the page can't read is never shown as a bill.
    expect(await commerce.recordPayment(FACILITY, BILL, { method: 'cash', amountKobo: 100 })).toMatchObject({ ok: false, error: BILL_UNREADABLE })
  })

  it('works out what is left on a line: its total less its cover and waivers, never below nothing', async () => {
    const { lineLeftKobo, lineHoldsCover } = await client()
    expect(lineLeftKobo({ totalKobo: 500000, hmoCoveredKobo: 200000, waivedKobo: 50000 })).toBe(250000)
    expect(lineLeftKobo({ totalKobo: 500000 })).toBe(500000)
    expect(lineLeftKobo({ totalKobo: 500000, hmoCoveredKobo: 600000, waivedKobo: 0 })).toBe(0)
    expect(lineHoldsCover({ hmoCoveredKobo: 0, waivedKobo: 1 })).toBe(true)
    expect(lineHoldsCover({})).toBe(false)
  })

  it('says each refusal about the line in its own words', async () => {
    const { commerce } = await client(
      answer({ type: 'about:blank', title: 'VALIDATION_FAILED', status: 400, code: 'VALIDATION_FAILED', field: 'billLineId', detail: 'Check the highlighted fields.' }, 400),
      problem('BILL_NOT_FOUND', 404), problem('OVERPAYMENT', 409),
      answer({ type: 'about:blank', title: 'VALIDATION_FAILED', status: 400, code: 'VALIDATION_FAILED', field: 'hmoId', detail: 'Check the highlighted fields.' }, 400),
      problem('BILL_NOT_FOUND', 404), problem('OVERPAYMENT', 409))
    const hmo = { method: 'hmo' as const, amountKobo: 100000, reference: 'AX-221', hmoId: 'h-1', billLineId: LINE }
    expect(await commerce.recordPayment(FACILITY, BILL, hmo)).toMatchObject({ ok: false, error: 'Choose the line this is for.', code: 'VALIDATION_FAILED', field: 'billLineId' })
    expect(await commerce.recordPayment(FACILITY, BILL, hmo)).toMatchObject({ ok: false, code: 'BILL_NOT_FOUND',
      error: 'That line is no longer on this bill. The bill has been read again: choose the line again.' })
    expect(await commerce.recordPayment(FACILITY, BILL, hmo)).toMatchObject({ ok: false, code: 'OVERPAYMENT',
      // The server says OVERPAYMENT for the bill's due as well as for the line, so the words name both.
      error: 'That is more than is left on this line or due on the bill. The bill has been read again: check what is left.' })
    // Another field, and a payment without a line: the general words.
    expect(await commerce.recordPayment(FACILITY, BILL, hmo)).toMatchObject({ ok: false, error: 'This wasn’t accepted, and nothing was changed. Check anything you typed here, then try again.', field: 'hmoId' })
    expect(await commerce.recordPayment(FACILITY, BILL, { method: 'cash', amountKobo: 100 })).toMatchObject({ ok: false, error: 'This was not found at this facility.' })
    expect(await commerce.recordPayment(FACILITY, BILL, { method: 'cash', amountKobo: 100 })).toMatchObject({ ok: false,
      error: 'That is more than is due. Enter the amount due or less.' })
  })
})

describe('whether billing answers at a facility', () => {
  it('opens the billing pages after an answer, and keeps them shut after a 404 or a gateway’s own refusal', async () => {
    const { commerce, pointOfCareOpen, billingServed } = await client(problem('BILLING_NOT_AVAILABLE', 404), problem('UNEXPECTED', 418),
      answer({ date: '2026-11-26', billedKobo: 0, collectedKobo: 0, waivedKobo: 0, hmoCoveredKobo: 0, outstandingKobo: 0, billCount: 0 }),
      problem('BILLING_NOT_AVAILABLE', 404))
    await commerce.billSummary(FACILITY)
    expect(billingServed(FACILITY)).toBe(false)
    await commerce.billSummary(FACILITY)
    expect(billingServed(FACILITY)).toBe(false)
    await commerce.billSummary(FACILITY)
    expect(pointOfCareOpen(FACILITY)).toBe(true)
    // Once it has answered, it stays open for the page's life.
    await commerce.billSummary(FACILITY)
    expect(pointOfCareOpen(FACILITY)).toBe(true)
  })

  it('learns from a refusal in BILL-1’s own words, but not from the lab’s proposed routes', async () => {
    const { commerce, billingServed } = await client(problem('LAB_WALK_IN_X', 409), problem('BILLING_NOT_ALLOWED', 403))
    await commerce.labWalkIn(FACILITY, { patient: { name: 'Test', ageYears: 30, sex: 'female', phone: '+2348000000000' }, tests: [], priority: 'routine' })
    expect(billingServed(FACILITY)).toBe(null)
    await commerce.outstanding(FACILITY)
    expect(billingServed(FACILITY)).toBe(true)
  })

  it('learns nothing from the gateway’s 503 UPSTREAM_UNAVAILABLE, and keeps such a failure quiet until billing has answered', async () => {
    // The production gateway answers every 502, 503 and 504 as its own 503 UPSTREAM_UNAVAILABLE: billing's 503
    // BILLING_UNAVAILABLE (a database without 0162-0167) arrives renamed. A read is tried three times.
    const gateway = () => problem('UPSTREAM_UNAVAILABLE', 503, 'A required platform service is temporarily unavailable.')
    const { commerce, billingServed, pointOfCareOpen, quietUntilBillingServed, learnBillingServed } = await client(gateway(), gateway(), gateway())
    const renamed = await commerce.billSummary(FACILITY)
    expect(renamed).toMatchObject({ ok: false, status: 503, code: 'UPSTREAM_UNAVAILABLE' })
    expect(billingServed(FACILITY)).toBe(null)
    expect(pointOfCareOpen(FACILITY)).toBe(false)
    const failure = (status: number, code: string) => ({ status, code })
    for (const quiet of [renamed as { status?: number; code?: string }, failure(500, 'INTERNAL_ERROR'), failure(502, 'BAD_GATEWAY'),
      failure(504, 'GATEWAY_TIMEOUT'), failure(0, 'NETWORK_ERROR'), failure(408, 'REQUEST_TIMEOUT'), {}]) {
      expect(quietUntilBillingServed(FACILITY, quiet)).toBe(true)
    }
    // A refusal in words is an answer of its own: said as it is.
    expect(quietUntilBillingServed(FACILITY, failure(409, 'OVERPAYMENT'))).toBe(false)
    expect(quietUntilBillingServed(FACILITY, failure(403, 'BILLING_NOT_ALLOWED'))).toBe(false)
    // Once billing has answered at the facility, a failure is said, in plain words with Try again.
    learnBillingServed(FACILITY, true)
    expect(quietUntilBillingServed(FACILITY, renamed as { status?: number; code?: string })).toBe(false)
    expect(quietUntilBillingServed(FACILITY, failure(0, 'NETWORK_ERROR'))).toBe(false)
    // Another facility has not answered: quiet there still.
    expect(quietUntilBillingServed('98d00002-0000-4000-8000-000000000001', renamed as { status?: number; code?: string })).toBe(true)
  })

  it('reports no 503 or 501 at all: a server failure is counted by the backend and AWS, never by the browser', async () => {
    // The frame asks on every page load while billing is off (a database without 0162): its renamed 503 is the answer.
    const gateway = () => problem('UPSTREAM_UNAVAILABLE', 503, 'A required platform service is temporarily unavailable.')
    const summary = answer({ date: '2026-11-26', billedKobo: 0, collectedKobo: 0, waivedKobo: 0, hmoCoveredKobo: 0, outstandingKobo: 0, billCount: 0 })
    const { commerce } = await client(gateway(), gateway(), gateway(), problem('NOT_IMPLEMENTED', 501), summary, gateway(), gateway(), gateway())
    // The reporter the module just loaded reports through (the modules are fresh for each test).
    const { listenForReports } = await import('../../../reports')
    const reports = listenForReports()
    try {
      // Two renamed 503s (the read's retries included, and its 501) around an answer: none of them is reported.
      const outcomes = []
      for (let index = 0; index < 3; index += 1) outcomes.push(await commerce.billSummary(FACILITY))
      expect(outcomes.map(outcome => outcome.ok)).toEqual([false, true, false])
      expect(reports.tags()).toEqual([])
      // A contract that moved (a 4xx billing never answers) is still heard of, by the probe's code.
      const moved = await client(problem('METHOD_NOT_ALLOWED', 405))
      const late = listenForReports()
      await moved.commerce.billSummary(FACILITY)
      expect(late.codes()).toEqual(['BILLING_PROBE_FAILED'])
      late.stop()
    } finally {
      reports.stop()
    }
  })

  it('always opens at the four demo facilities, and keeps the lab’s walk-ins and queued prescriptions there only', async () => {
    const { pointOfCareOpen, labCounterOpen, walkInQueueOpen, learnBillingServed } = await client()
    expect(pointOfCareOpen('98d00002-0000-4000-8000-000000000001')).toBe(true)
    expect(pointOfCareOpen(FACILITY)).toBe(false)
    learnBillingServed(FACILITY, true)
    expect(pointOfCareOpen(FACILITY)).toBe(true)
    expect(labCounterOpen(FACILITY)).toBe(false)
    expect(walkInQueueOpen(FACILITY)).toBe(false)
    expect(labCounterOpen('98d00002-0000-4000-8000-000000000002')).toBe(true)
  })
})

describe('Lagos days and times', () => {
  it('leaves dates and times to @hid/ui/display (P2-4): the billing client has no formatter of its own', async () => {
    const api = await client() as Record<string, unknown>
    expect(api.lagosDay).toBeUndefined()
    expect(api.lagosTime).toBeUndefined()
  })
})

describe('who pays a bill (0183)', () => {
  it('sends the payer with the version read and the key given', async () => {
    const { fetch, commerce } = await client(answer({ id: BILL, version: 6 }))
    await commerce.setPayer(FACILITY, BILL, { kind: 'hmo', hmoId: 'e0000000-0000-4000-8000-000000000005', reference: 'AUTH-77' }, 5, 'key-0000000000000004')
    const [url, sent] = fetch.mock.calls[0]!
    expect(new URL(String(url)).pathname).toBe(`/api/v1/commercial/bills/${BILL}/payer`)
    expect(new Headers(sent.headers).get('Idempotency-Key')).toBe('key-0000000000000004')
    expect(new Headers(sent.headers).get('X-Purpose-Of-Use')).toBe('healthcare-operations')
    expect(JSON.parse(String(sent.body))).toEqual({ kind: 'hmo', hmoId: 'e0000000-0000-4000-8000-000000000005', reference: 'AUTH-77', expectedVersion: 5 })
  })

  it('takes the 404 of a server without the route for that alone, not for billing switched off', async () => {
    const { commerce, billingServed } = await client(problem('API_ROUTE_NOT_FOUND', 404))
    expect(await commerce.setPayer(FACILITY, BILL, { kind: 'patient' }, 5)).toEqual({ ok: false, notAvailable: true })
    expect(billingServed(FACILITY)).toBeNull()
  })

  it.each([
    ['HMO_NOT_FOUND', 404, 'This HMO is not in use here. Choose one of the HMOs in Payment setup.'],
    ['PAYER_LOCKED', 409, 'A payment or a waiver was recorded on this bill, so who pays it can’t change now.'],
    ['PAYER_NOT_REFERRED', 409, 'The referring facility can’t pay this bill: no test it referred is on it, or two facilities referred tests on it. Ask a billing officer who pays before you take any money.'],
    ['PAYER_DIFFERS', 409, 'This patient’s visit already has a bill, and someone else pays it. A bill has only one payer. Ask a billing officer before you change it.'],
    ['REFERRAL_CLOSED', 409, 'The referral for this test has closed, so it can’t be billed here now.'],
    ['WORK_ITEM_ALREADY_BILLED', 409, 'This test is already on a bill. Open that bill instead.'],
  ])('says %s in plain words', async (code, status, words) => {
    const { commerce, billingServed } = await client(problem(code, status))
    expect(await commerce.setPayer(FACILITY, BILL, { kind: 'patient' }, 5)).toMatchObject({ ok: false, code, status, error: words })
    expect(billingServed(FACILITY)).toBe(true)
  })
})

it('learns from each bill whether tests referred here are billed (0184): a missing key is an older server', async () => {
  const bill = { id: BILL, version: 6, lines: [], payments: [] }
  const { commerce } = await client(answer({ ...bill, referral: null }), answer(bill), answer({ items: [{ ...bill, referral: { open: true, patientWithheld: false } }], nextPage: null }))
  const { useReferredBilling } = await import('../../../../ehr-blue/departments/commerce/referredBilling')
  const { renderHook, act } = await import('@testing-library/react')
  const { result } = renderHook(() => useReferredBilling())
  expect(result.current).toBeNull()
  await act(async () => { await commerce.bill(FACILITY, BILL) })
  expect(result.current).toBe(true)
  await act(async () => { await commerce.bill(FACILITY, BILL) })
  expect(result.current).toBe(false)
  await act(async () => { await commerce.bills(FACILITY) })
  expect(result.current).toBe(true)
})
