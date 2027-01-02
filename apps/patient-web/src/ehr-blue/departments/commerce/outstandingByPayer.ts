import { lagosDay } from '../../../staff/orderRoutes'
import { healthIdEnding, type OutstandingBill, type OutstandingPatient } from './api'
import { otherPayer, payerOf } from './payer'

/**
 * Outstanding, by who pays (the clinical lead, 29 December 2026, point 7): "Patients who owe" lists only the bills the
 * patient pays, because a patient listed as owing what a hospital or an HMO owes may be asked for it, or stay away from
 * care because of it. The others stand apart under the facility's or the HMO's name.
 */
export interface OwingRow {
  readonly key: string
  /** The patient, facility or HMO, or what the bills are that name no patient. */
  readonly name: string
  /** The bills of this row name no patient: counter sales, or those of referrals that have closed. */
  readonly nobody?: 'sales' | 'closed'
  readonly detail: string | null
  readonly bills: readonly OutstandingBill[]
  readonly dueKobo: number
  readonly oldestDays: number
}

type Owing = OutstandingPatient & { bills: OutstandingBill[]; dueKobo: number; oldestDays: number }
/** The entries that still owe: one whose last bill was paid while the server was reading comes without its bills. */
export const stillOwing = (entries: readonly OutstandingPatient[]): Owing[] =>
  entries.filter((entry): entry is Owing => Boolean(entry.bills?.length) && entry.dueKobo !== null && entry.oldestDays !== null)

const NOBODY = { sales: 'Counter sales', closed: 'Closed referrals' } as const
/**
 * One entry of the list as rows. The bills that name no patient come as one entry: counter sales, and the bills of referrals
 * that have closed (0186). Those are still owed and can't be made again, so they are never called counter sales.
 */
export function rowsOf(entry: Owing, index: number, now = new Date()): OwingRow[] {
  const row = (bills: readonly OutstandingBill[]) => ({ bills, ...(bills.length === entry.bills.length ? { dueKobo: entry.dueKobo, oldestDays: entry.oldestDays } : { dueKobo: sumOf(bills), oldestDays: oldestOf(bills, now) }) })
  if (entry.patient) return [{ key: entry.patient.patientId ?? `patient-${index}`, name: entry.patient.displayName, detail: healthIdEnding(entry.patient), ...row(entry.bills) }]
  return (['sales', 'closed'] as const).flatMap(nobody => {
    const bills = entry.bills.filter(bill => (bill.patientWithheld === true) === (nobody === 'closed'))
    return bills.length > 0 ? [{ key: nobody, nobody, name: NOBODY[nobody], detail: null, ...row(bills) }] : []
  })
}

/** Lagos days from the day a bill was made to today, as the server counts `oldestDays`. */
function daysSince(createdAt: string, now: Date): number {
  const [from, to] = [lagosDay(createdAt), lagosDay(now)]
  return from && to ? Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)) : 0
}
const sumOf = (bills: readonly OutstandingBill[]) => bills.reduce((sum, bill) => sum + bill.dueKobo, 0)
const oldestOf = (bills: readonly OutstandingBill[], now: Date) => bills.reduce((most, bill) => Math.max(most, daysSince(bill.createdAt, now)), 0)

/**
 * Each patient and each bill once, as read last: the pages are read one after another, so one can come again on a later
 * page when the bills changed meanwhile. A patient's entry holds all their open bills, so the later one takes its place; and
 * so does the one entry of the bills that name no patient, which the server never splits over pages.
 */
function onceEach(owing: readonly Owing[]): Owing[] {
  const read = new Set<string>()
  const bills = new Set<string>()
  return [...owing].reverse().flatMap(entry => {
    // One named without an id can't be told from another, so it stays.
    const whose = entry.patient ? entry.patient.patientId : 'nobody'
    if (whose && read.has(whose)) return []
    if (whose) read.add(whose)
    const left = entry.bills.filter(bill => !bills.has(bill.billId) && Boolean(bills.add(bill.billId)))
    return left.length === 0 ? [] : [left.length === entry.bills.length ? entry : { ...entry, bills: left, dueKobo: sumOf(left), oldestDays: oldestOf(left, new Date()) }]
  }).reverse()
}

/** The rows of both lists; null where the answer doesn't say who pays every bill: the list then stays as it was before. */
export function byPayer(owing: readonly Owing[], now = new Date()): { patients: OwingRow[]; others: OwingRow[] } | null {
  if (owing.length === 0 || !owing.every(entry => entry.bills.every(bill => payerOf(bill)))) return null
  const patients: OwingRow[] = []
  const others = new Map<string, { name: string; detail: string; bills: OutstandingBill[] }>()
  onceEach(owing).forEach((entry, index) => {
    const own = entry.bills.filter(bill => otherPayer(bill) === null)
    if (own.length > 0) patients.push(...rowsOf(own.length === entry.bills.length ? entry : { ...entry, bills: own, dueKobo: sumOf(own), oldestDays: oldestOf(own, now) }, index, now))
    for (const bill of entry.bills) {
      const name = otherPayer(bill)
      if (name === null) continue
      const payer = payerOf(bill)!
      const key = `${payer.kind}:${payer.kind === 'hmo' ? payer.hmo!.id : payer.facility!.id}`
      const row = others.get(key) ?? { name, detail: payer.kind === 'hmo' ? 'HMO' : 'Facility that referred the test', bills: [] }
      row.bills.push(bill)
      others.set(key, row)
    }
  })
  return { patients, others: [...others].map(([key, row]) => ({ key, ...row, dueKobo: sumOf(row.bills), oldestDays: oldestOf(row.bills, now) }))
    .sort((a, b) => b.oldestDays - a.oldestDays || a.name.localeCompare(b.name)) }
}
