# Point of care: payments, walk-ins, price list and stock (pharmacy and lab)

Status: **proposed**. The screens are built against the routes below; hid-system does not serve them yet. Every caller
treats a 404 as "not switched on yet" and never fakes a save. Health ID **records** payments; it never moves money. POS
terminals, banks and HMOs stay outside; staff type in their reference.

Money is an integer in kobo (`amountKobo`), currency `NGN`. Times are ISO 8601 UTC. Every POST takes an
`Idempotency-Key` header. Errors use the existing `{ error: { code, message } }` shape. All routes are scoped to the
signed-in staff member's current facility (`X-Facility-Id`, as elsewhere).

## 1. Payment setup (per facility)

`GET /api/v1/commercial/payment-settings` · `PUT /api/v1/commercial/payment-settings` (`billing.settings.manage`)

```ts
type PaymentMethod = 'cash' | 'pos' | 'transfer' | 'hmo' | 'waiver'
type PaymentSettings = {
  wherePaid: 'cashier' | 'counter' | 'both'          // central cashier, at the pharmacy/lab counter, or either
  methods: PaymentMethod[]                           // accepted here; 'waiver' needs billing.payment.waive
  payBefore: { pharmacy: boolean; lab: boolean }     // true: dispense / take the sample only when paid
  allowDeferredFor: ('emergency' | 'inpatient')[]    // serve now, bill follows
  transferAccount?: { bankName: string; accountName: string; accountNumber: string } | null
  hmos: { id: string; name: string }[]               // HMOs/insurers this facility accepts (NHIA, private HMOs)
  receiptFooter?: string | null
  version: number
}
```

## 2. Price list

`GET /api/v1/commercial/catalogue-items?kind=drug|lab_test|other&q=&page=` · `POST /api/v1/commercial/catalogue-items` ·
`PATCH /api/v1/commercial/catalogue-items/:itemId` (`billing.catalogue.manage`; read: `billing.catalogue.read`) ·
image: upload through the existing files service, then `PATCH { imageFileId }`.

```ts
type CatalogueItem = {
  id: string; kind: 'drug' | 'lab_test' | 'other'; name: string
  strength?: string | null; form?: 'tablet' | 'capsule' | 'liquid' | 'injection' | 'cream' | 'inhaler' | 'drops' | 'other' | null
  packSize?: string | null; imageUrl?: string | null       // a signed URL to the drug's picture, or null
  prescriptionOnly: boolean                                // false: can be sold over the counter
  prices: { cashKobo: number; hmo?: { hmoId: string; amountKobo: number }[] }
  active: boolean; version: number
}
```

## 3. Bills and payments

A bill belongs to one patient (or one anonymous over-the-counter sale) and holds lines. A pharmacy or lab work item
carries a summary of its bill so the queue can show "Paid" without another call.

`GET /api/v1/commercial/bills?status=&source=pharmacy|lab&q=&page=` (`billing.bill.read`) ·
`POST /api/v1/commercial/bills` (`billing.bill.create`) · `GET /api/v1/commercial/bills/:billId` ·
`POST /api/v1/commercial/bills/:billId/payments` (`billing.payment.record`) ·
`POST /api/v1/commercial/bills/:billId/payments/:paymentId/void` (`billing.payment.void`, reason required) ·
`GET /api/v1/commercial/bills/:billId/receipt` (a printable receipt: JSON below, the screen prints it) ·
`POST /api/v1/commercial/bills/:billId/defer` (`billing.bill.defer`, reason: emergency | inpatient).

```ts
type BillStatus = 'unpaid' | 'part_paid' | 'paid' | 'deferred' | 'void'
type BillLine = { id: string; catalogueItemId: string | null; name: string; quantity: number; unitKobo: number; totalKobo: number;
  workItemId?: string | null }
type Payment = { id: string; method: PaymentMethod; amountKobo: number; reference?: string | null  // POS RRN, transfer ref, HMO approval code
  hmoId?: string | null; waivedBy?: string | null; reason?: string | null; receivedBy: string; receivedAt: string; voided: boolean }
type Bill = { id: string; number: string /* "B-000412" */; source: 'pharmacy' | 'lab'; status: BillStatus
  patient: { patientId: string | null; displayName: string; healthId?: string | null } | null   // null: anonymous OTC sale
  lines: BillLine[]; totalKobo: number; paidKobo: number; dueKobo: number; payments: Payment[]
  receiptNumber?: string | null; createdAt: string; version: number }
// Added to pharmacy and lab work items (GET work-items, GET work-item):
type WorkItemBill = { billId: string; status: BillStatus; dueKobo: number; receiptNumber?: string | null } | null
// Also added to pharmacy and lab work items made from a walk-in: the outside order (§4), so "Send to doctor" can fill in
// the referring doctor's email.
type WorkItemOutside = OutsideOrder | null   // field name: `outside`
```

Rules: a payment above `dueKobo` is refused `409 OVERPAYMENT` (cash change is worked out on screen, not stored);
`transfer` is recorded as `pending_check` until a staff member with `billing.payment.confirm` confirms it
(`POST …/payments/:paymentId/confirm`); dispense or sample collection is refused `409 PAYMENT_REQUIRED` when
`payBefore` is on and the bill is neither paid nor deferred.

## 4. Walk-ins and outside orders (work first, Health ID optional)

Owner decision 2026-10-31: no one has to give a Health ID before they are served. The pharmacy sells and the lab
takes samples first; a Health ID can be found at any point, or created afterwards and the sale or request put on it.

`POST /api/v1/pharmacy/walk-in-orders` (`pharmacy.walk-in.create`); the laboratory's routes are below.

```ts
type OutsideOrder = { prescriberName: string; facilityName?: string | null; writtenOn?: string | null
  photoFileId?: string | null; prescriberEmail?: string | null; prescriberPhone?: string | null }

// PHARMACY. The customer is optional. Prescription-only items need `outside` (the doctor's prescription) when there is
// no Health ID; otherwise refuse 422 PRESCRIPTION_REQUIRED.
type WalkInOrder = {
  patient: { kind: 'health_id'; healthId: string } | { kind: 'anonymous'; name?: string | null; phone?: string | null }
  outside?: OutsideOrder | null
  counter?: boolean            // true: a counter sale, handed over at once (not queued as a prescription)
  items: { catalogueItemId: string; quantity: number; dose?: string | null; frequency?: string | null; durationDays?: number | null }[] }

// answers { workItemIds: string[]; bill: Bill }
```

**The laboratory's counter** (`lab.walk-in.create`; the server's part is being built, and every route answers 404 until then).
No Health ID is asked for or taken, and there is no doctor's email and no photo of the paper: a field the server doesn't know
is refused. The types are in `apps/patient-web/src/staff/labWalkIns.ts`.

- `GET /api/v1/lab/walk-in-tests?q=` → `{ items, nextPage, listVersion }`: the tests of this laboratory with their price and its
  rules for them (taken at the counter or not, only with a doctor's paper, the youngest age, result on paper only, the tube).
- `POST /api/v1/lab/walk-in-requests` with an `Idempotency-Key` → `{ request, workItems, bill, slip }`: one request with its
  tests, the person, an adult for a child, the doctor's paper, what they agreed to, and its bill, all saved or nothing. An age
  is a number with its unit (days, months or years). The same key again answers the first request, with `replayed: true`.
- Refused with the tests named in `errors`: `TEST_NOT_AT_COUNTER`, `TEST_NEEDS_REQUEST`, `TEST_NOT_FOR_AGE`. Refused as a whole:
  `CONSENT_NEEDED`, `TESTED_ELSEWHERE`, `GUARDIAN_NEEDED`. The words for each are in `laboratory/walkInAnswer.ts`.
- `GET /api/v1/lab/work-items` marks a walk-in's row with `walkIn`: the request and its number, the tube, and what the row asks for
  (a call, a new sample, to be checked again). The page shows it and works nothing out of its own.
- `GET /api/v1/lab/walk-in-requests/:id` → the request, how to reach the patient, and each test with its tube and its sample.
- `POST /api/v1/lab/walk-in-requests/:id/collect` with an `Idempotency-Key` → `{ tests, lateSample }`: the samples of the tests
  named, all saved or none. Each check of the person is its own field. A question nobody answered is `null` and holds nothing up.
  Refused with the tests named: `SAMPLE_ALREADY_TAKEN`, `SPECIMEN_TYPE_NEEDED`, `TEST_NOT_FOR_AGE`; and `SAMPLE_TIME_NOT_ALLOWED` with the `rule`.
- `POST /api/v1/lab/walk-in-requests/:id/sample-no-good` with an `Idempotency-Key` → `{ takeAgain, sameTube, swapQuestion }`: a
  sample that was taken can't be used. Refused once a result is saved (`RESULT_ENTERED`).
- `GET /api/v1/lab/critical-calls` → `{ items }`: whom the laboratory must still call about a test, in the order to work through,
  each with whom to try, by when, and what to say. Nobody is alarmed by it, and the page says so.
- `POST /api/v1/lab/walk-in-requests/:id/contacts` with an `Idempotency-Key` → `{ calls }`, what is still open on the request: one
  call, try or message, or a call handed on to a colleague. A try doesn't close a call. Only what was asked is sent as done.
- `GET /api/v1/lab/walk-in-requests/:id` also says, for each test, whether its result may be given out on paper and as a file
  (`giveOut`: `null` is yes, else why not) and whether it is talked over in private first; who may collect it; the bill; and what was handed over.
- `POST /api/v1/lab/walk-in-requests/:id/hand-overs` (`lab.result.share`) with an `Idempotency-Key` → `{ handOverId, handedOverAt,
  refusal, content }`: one result as a file, or one or several on one paper. Who took it is written down first, and `content` is what to print: the
  page draws the paper from it alone. The same key again answers the same hand-over, looked at again: `refusal` says why it may not be printed now.
- `POST /api/v1/lab/walk-in-requests/:id/hand-overs/:handOverId/wrong-address` (`lab.result.share`): a file went to a wrong number or address.
- `POST /api/v1/lab/walk-in-requests/search` with `{ q, page }` → `{ items, nextPage }`, newest first: a request by its number, a phone number or
  at least three letters of a name, however old. What is looked for is in the body, never in the address.
- `POST /api/v1/lab/walk-in-requests/:id/cancel` with an `Idempotency-Key` and `{ workItemIds, reason }` → `{ linesTakenOff, linesStay,
  refundDueKobo }`: tests that won't be done. Before its sample a test comes off the bill, also when it was paid; after it, it stays. Refused
  once a result is saved (`RESULT_ENTERED`).
- `POST /api/v1/lab/walk-in-requests/:id/details` (`lab.walk-in.create`) with an `Idempotency-Key`, the `detailsVersion` that is corrected, all
  details as they should be, whether a new slip was signed, and why → the new version, the tests to check again (`checkAgain`), those not done at the
  new age (`notForAge`), and whether the labels and papers must be printed again (`reprintNeeded`). Only for the same person: what looks
  like another person is refused (`USE_WRONG_PERSON`), and so is a correction of what somebody else corrected meanwhile (`VERSION_CONFLICT`).
- In one request `details.age` is the age as it was typed, with `saidOn`, and `details.ageNow` the age today: the pages show `ageNow`, and the
  correction's box has `age`. In the list and the search `age` is the age today.
- `POST /api/v1/lab/walk-in-requests/:id/swap-answers` (`lab.walk-in.create`) with an `Idempotency-Key` and `{ answer, otherRequestIds, reason }`:
  whether a sample of the request could be someone else's. It answers `{ swap }`, as the request stands then. The request says that it is asked with `swap`: `asked` here, or `named` by another
  request. With `yes` the other requests it could belong to are named, and their results are held until it is settled there too. Refused where nobody
  asks (`NOT_ASKED`), and a `yes` on a request that another one named (`USE_WRONG_PERSON`): that one needs a new sample.
- `POST /api/v1/lab/walk-in-requests/:id/wrong-person` (`lab.walk-in.create` and `lab.result.entered-in-error`) with an `Idempotency-Key` and
  `{ reason, criticalAnswers: [{ workItemId, critical }] }`: the whole request was made for somebody else. It ends each test that is open, takes back each
  result, and answers `{ ended, withdrawn, linesStay, refundDueKobo, swapQuestion }`, and `critical`: those taken back that had been marked as needing a
  doctor now. `criticalAnswers` has one answer for each result nobody had
  checked; where one is missing it is refused and named (`CRITICAL_ANSWER_NEEDED`). Refused too where a test has ended already (`WORK_ENDED`). With
  `swapQuestion` the page leads to whose sample it is.
- `GET /api/v1/lab/work-items/:id` opens a test that the work list doesn't go back to.
- `POST /api/v1/lab/results/:id/verify`, for a walk-in's result, takes two more fields: `critical`, the answer to "Does this result need a doctor
  now?", asked each time with nothing chosen before, and the `detailsVersion` of the request that was looked at. Refused without the answer
  (`CRITICAL_ANSWER_NEEDED`), and where the details were corrected since (`DETAILS_CHANGED`). `POST …/withdraw` takes `critical` too, where nobody had
  checked that version. Its other steps can be refused because the sample was replaced (`SAMPLE_REPLACED`) or the test ended (`WORK_ENDED`), and a
  release because sex or age changed (`CHECK_AGAIN`) or the sample may be someone else's (`SWAP_OPEN`). Results of a hospital's orders don't change.
- **An unpaid bill never holds the sample or a result** here: the page offers "Pay later" beside the payment.

**Counter hand-over (pharmacy):** `POST /api/v1/pharmacy/sales/:billId/hand-over` (`pharmacy.dispensing.create`) →
`{ handedOverAt, bill }`. Takes stock from the batch that expires first; 409 `PAYMENT_REQUIRED` / 409 `OUT_OF_STOCK`.
`Bill` gains `handedOverAt?: string | null`.

**Put it on a Health ID afterwards:** `POST /api/v1/commercial/bills/:billId/patient` (`billing.bill.create`)
`{ healthId }` → `Bill`. Moves the sale, and for the lab the request, its work items and results, onto that Health ID.
A new Health ID is made through the existing registration (`nin/resolve` → approve or link → `enroll`).

**Sales list:** `GET /api/v1/commercial/bills` also takes `date=YYYY-MM-DD`. Refund = void the payment with a reason
("Refund: …") through the existing void route.

**Work items made from walk-ins** carry `patient.fullName` (and age, sex) from the details given; `patientId` may be
null. Lab work items also need, for the stage board (Waiting for sample → Testing → Enter results → Check & release →
Done): `walkIn` (the basics plus `clinicalNote`), `request { id, number }`, `executionStatuses[]`, `resultStatuses[]`,
`releasedAt`, and the patient's name, date of birth and sex on this facility's own orders too.

Photos of outside prescriptions: `POST /api/v1/files/order-photos` (multipart, image only, max
10 MB; `pharmacy.walk-in.create`) answers `{ fileId }`, used as `photoFileId`. The same route
with `billing.catalogue.manage` stores price-list pictures (`imageFileId`). 

## 5. Stock (pharmacy)

`GET /api/v1/pharmacy/stock?q=&filter=low|expiring&page=` (`pharmacy.stock.read`) ·
`POST /api/v1/pharmacy/stock/receipts` (goods received; `pharmacy.stock.manage`) ·
`POST /api/v1/pharmacy/stock/adjustments` (damaged, expired, count correction; reason required; `pharmacy.stock.manage`) ·
`GET /api/v1/pharmacy/stock/:catalogueItemId/movements`.

```ts
type StockLine = { catalogueItemId: string; name: string; strength?: string | null; form?: string | null; imageUrl?: string | null
  onHand: number; unit: string; reorderLevel: number
  batches: { batchId: string; batchNumber: string; expiresOn: string; quantity: number }[] }
type StockReceipt = { supplier?: string | null; invoiceNumber?: string | null
  lines: { catalogueItemId: string; batchNumber: string; expiresOn: string; quantity: number; unitCostKobo?: number | null }[] }
type StockAdjustment = { catalogueItemId: string; batchId: string; change: number; reason: 'damaged' | 'expired' | 'count' | 'returned'; note?: string | null }
```

Dispensing takes from the batch that expires first unless the body names `batchId`. A work item carries
`stock: { onHand: number; unit: string } | null` so picking can show "Out of stock". Dispensing more than on hand is
refused `409 OUT_OF_STOCK`.

## 6. A walk-in's result, from the laboratory's own device

Owner decision 2026-12-31: the result goes out as a **file**, with no link and no code. The page makes a PDF of the result on
the laboratory's device and opens that device's own share list, or saves it there. Health ID sends nothing, and no route is
needed (an earlier plan, `result-shares` with a link by email or SMS, was never built and is dropped). Who may share:
`lab.result.share`. On paper only: what may be critical, a patient under 18, and every test that isn't on the page's list of
everyday ones. "Tell the patient it's ready" shares words alone, with no name, test or value.
Under 18, a test that isn't on that list isn't given out at the counter at all: the page sends it to the doctor who asked for it, or
has the clinical lead asked. One that needs a doctor now is still handed over, on paper, unless it is known to be private: then the page leads to
the call about it. Under 18 each paper has one result, and leaves out the medicines, pregnancy and the last period.
Who hears the value on a call is the server's word, `valueFor`, with each call and each test: `them`, `in_person` (sensitive, 18 or
older) or `doctor` (under 18 and known to be private). With `doctor` the patient, the parent or the guardian hears only that it is
urgent and where to go, on the phone and in person; the value goes to the doctor on the paper alone, read back, and a hospital's doctor
who rings may hear the test's name. While `valueFor` is missing the page decides the same under 18 by the test's name, `sensitive` and the
result's own words. The new request says before they agree and pay that such a result goes to the doctor who asked for it.

## 7. End of day

The facility picks how the day is closed (owner decision 2026-10-31: all three, chosen in Payment setup):
`PaymentSettings.dayCloseBy: 'facility' | 'cashier' | 'till'` and `PaymentSettings.tills: { id: string; name: string }[]`.

- `facility`: one day for everyone.
- `cashier`: every staff member opens and closes their own day; the totals count the payments they took.
- `till`: the day is opened on a named till (`tillId` in the open body); totals count payments taken on that till.

`GET /api/v1/commercial/shifts/current` (`billing.shift.own`): the facility's open day, the signed-in cashier's, or with
`?tillId=` that till's; null when none is open. · `POST /api/v1/commercial/shifts` (`billing.shift.own`) open,
`{ openingCashKobo, tillId? }` (tillId required in till mode) · `POST /api/v1/commercial/shifts/:shiftId/close`
(`billing.shift.own` for your own day or till; another's needs `billing.shift.manage`) `{ countedCashKobo, note? }` ·
`GET /api/v1/commercial/shifts?date=` or `?status=open` (`billing.shift.manage`: every cashier's or till's day).

```ts
type Shift = { id: string; scope: 'facility' | 'cashier' | 'till'; cashierName?: string | null; tillId?: string | null; tillName?: string | null
  openedBy: string; openedAt: string; closedAt?: string | null; openingCashKobo: number
  totals: { method: PaymentMethod; count: number; amountKobo: number }[]
  expectedCashKobo: number; countedCashKobo?: number | null; differenceKobo?: number | null
  unpaidBills: { count: number; amountKobo: number }; deferredBills: { count: number; amountKobo: number } }
```

A payment records the shift it was taken in (`shiftId`), so totals do not depend on time windows. One open day per
scope: a second open for the same facility, cashier or till is refused `409 SHIFT_ALREADY_OPEN`.

## Permissions (new)

billing.settings.manage, billing.catalogue.read, billing.catalogue.manage, billing.bill.read, billing.bill.create,
billing.bill.defer, billing.payment.record, billing.payment.confirm, billing.payment.void, billing.payment.waive,
billing.shift.own, billing.shift.manage, pharmacy.walk-in.create, pharmacy.stock.read, pharmacy.stock.manage, lab.walk-in.create,
lab.result.share.

## Front-end module (apps/patient-web/src/ehr-blue/departments/commerce/)

- `api.ts`: typed calls for every route above (`commerce.*`), each answering `{ ok, data } | { ok:false, notAvailable:true } | { ok:false, error }`.
- `money.ts`: `naira(kobo)` → "₦12,500.00"; `parseNaira(text)` → kobo | null.
- `BillBadge.tsx`: `<BillBadge bill={WorkItemBill} />` → Paid · Unpaid ₦x · Part paid · Bill follows · Not billed.
- `TakePayment.tsx`: `<TakePayment bill onPaid onClose open />` a Drawer that records cash (with change), POS (RRN),
  transfer (reference, shows the account), HMO (pick HMO + approval code + the bill line it covers) or waiver (reason +
  the bill line it waives), only methods the settings allow; then the receipt. An HMO cover or a waiver is for one live
  line (`billLineId`, owner 26 Nov 2026 item 8): at most what is left on that line (its total less its cover and
  waivers), capped by the bill's due; a waiver waives what is left on its line.
- `Receipt.tsx`: printable receipt (Print uses window.print with a print stylesheet). After a counter sale the page offers it, or a
  Medicine list with the directions and no prices, to print or to share as a PDF (`pharmacy/printOrShare.tsx`).
- `NotSwitchedOn.tsx`: the one honest notice for a 404.
- Pages: Payments (cashier queue of bills), Price list, End of day, Payment setup.
