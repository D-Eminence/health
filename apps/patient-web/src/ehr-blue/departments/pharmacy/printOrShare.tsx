import { formatDate, formatPhone } from '@hid/ui/display'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Download, Printer, Share2 } from 'lucide-react'
import { Alert, Button, FilterTabs } from '../../../kasuwa/ui'
import { printReceipt, receiptFor, SLIP_PAPER } from '../../../print/printPaper'
import { canSharePdf, paperFile, shareFile, type ShareOutcome } from '../../../print/sharePaper'
import type { Bill, CatalogueItem, ReceiptData } from '../commerce/api'
import { PrintHeader } from '../../frame/PrintHeader'
import type { OutsideDraft } from './walkIn'
import '../commerce/commerce.css'

/*
 * After a sale: the receipt, or a Medicine list (what was sold and how to take it, no prices), to print or to share from
 * this device (print/sharePaper.ts). The directions typed at the counter are kept nowhere else yet, so the Medicine list is
 * their only copy and the page says so before the next sale.
 */

/** How one medicine is taken, as typed at the counter: every part of it optional. */
export interface Directions { readonly dose: string; readonly frequency: string; readonly more: string }
export const NO_DIRECTIONS: Directions = { dose: '', frequency: '', more: '' }
/** What each part is called in the basket, and on the Medicine list the customer reads. */
export const DIRECTION_WORDS = { dose: 'How much each time', frequency: 'How often', more: 'Anything else' } as const
const ON_LIST = { ...DIRECTION_WORDS, more: 'Also' } as const
const PARTS = ['dose', 'frequency', 'more'] as const

/** The directions that were typed, in the order they are read. */
export function typedDirections(directions: Directions | undefined): { part: keyof Directions; text: string }[] {
  return directions ? PARTS.map(part => ({ part, text: directions[part].trim() })).filter(({ text }) => text !== '') : []
}

/** A basket's line, as far as the Medicine list reads it. */
export interface SoldFrom extends Directions { readonly item: Pick<CatalogueItem, 'id' | 'kind' | 'name' | 'strength' | 'packSize'>; readonly unit: string | null }

export interface ListedMedicine {
  readonly id: string; readonly name: string; readonly quantity: number
  /** What it is counted in: the stock's own unit where stock is counted ("capsule"), else the price list's pack ("Strip of 10"). */
  readonly unit: string | null
  readonly directions: ReturnType<typeof typedDirections>
}

/**
 * The medicines a sale holds: the bill's own lines, less any taken off it and what isn't a medicine, each with the strength
 * and the directions of the basket it was made from. A line the basket never had is listed as the bill names it.
 */
export function medicinesSold(sale: Bill, basket: readonly SoldFrom[]): ListedMedicine[] {
  return sale.lines.filter(line => !line.cancelled).flatMap(line => {
    const from = basket.find(entry => entry.item.id === line.catalogueItemId)
    if ((line.kind ?? from?.item.kind ?? 'drug') !== 'drug') return []
    return [{ id: line.id, name: from ? [from.item.name, from.item.strength].filter(Boolean).join(' ') : line.name, quantity: line.quantity,
      unit: from?.unit || from?.item.packSize || null, directions: typedDirections(from) }]
  })
}
export const hasDirections = (medicines: readonly ListedMedicine[]) => medicines.some(medicine => medicine.directions.length > 0)

/** Asked before the next sale, or before the page is left, while the Medicine list was neither printed nor shared. */
export const DIRECTIONS_ONLY_HERE = 'The directions you typed are only on this page. Health ID does not save them. Print or share the Medicine list first.'

/** The Medicine list, as it prints: no price, no customer's name and no Health ID. The date is the sale's, in Nigeria. */
export function MedicineList({ sale, medicines, prescription, facility }: {
  readonly sale: Bill; readonly medicines: readonly ListedMedicine[]
  readonly prescription: Pick<OutsideDraft, 'prescriberName' | 'facilityName' | 'writtenOn'> | null
  readonly facility: { readonly name?: string | null; readonly address?: string | null; readonly phone?: string | null }
}) {
  const from = prescription ? [
    { word: 'Prescriber', text: prescription.prescriberName.trim() },
    { word: 'Hospital or clinic', text: prescription.facilityName.trim() },
    { word: 'Prescription date', text: formatDate(prescription.writtenOn) },
  ].filter(({ text }) => text !== '') : []
  return <section data-receipt-print="medicine-list" aria-label="Medicine list" className="flex flex-col gap-4 rounded-xl bg-surface p-5 ring-1 ring-line">
    <header className="flex flex-col items-center gap-1 text-center">
      <PrintHeader facility={facility.name ?? null} printOnly stacked />
      {facility.name ? <p className="m-0 text-title-3 text-ink print:hidden">{facility.name}</p> : null}
      {facility.address ? <p className="m-0 text-caption text-ink-3">{facility.address}</p> : null}
      {facility.phone ? <p className="m-0 text-caption text-ink-3">{formatPhone(facility.phone)}</p> : null}
      <p className="m-0 mt-2 text-title-2 text-ink">Medicine list</p>
      <p className="m-0 text-caption text-ink-3">{formatDate(sale.handedOverAt ?? sale.createdAt)} · Bill {sale.number}</p>
    </header>
    <ol className="m-0 flex list-none flex-col gap-3 border-t border-line p-0 pt-3">
      {medicines.map(medicine => <li key={medicine.id} className="break-inside-avoid text-sm [overflow-wrap:anywhere]">
        <p className="m-0 text-[15px] font-semibold text-ink">{medicine.name}</p>
        <p className="m-0 text-ink-2">How many: <span className="font-medium text-ink tabular">{medicine.quantity}{medicine.unit ? ` (${medicine.unit})` : ''}</span></p>
        {medicine.directions.length === 0 ? <p className="m-0 text-ink-2">The pharmacy wrote no directions.</p>
          : medicine.directions.map(({ part, text }) => <p key={part} className="m-0 text-ink-2">{ON_LIST[part]}: <span className="font-medium text-ink">{text}</span></p>)}
      </li>)}
    </ol>
    {from.length ? <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-line pt-3 text-[13px]">
      {from.map(({ word, text }) => <div key={word} className="contents"><dt className="text-ink-3">{word}</dt>
        <dd className="m-0 min-w-0 text-right text-ink [overflow-wrap:anywhere]">{text}</dd></div>)}
    </dl> : null}
    <p className="m-0 border-t border-line pt-3 text-center text-[11px] text-ink-3">Made with Health ID</p>
  </section>
}

type Paper = 'receipt' | 'medicine-list'

const SAID: Readonly<Record<ShareOutcome, string>> = {
  shared: 'Finish sending it in the app you picked.',
  closed: 'Nothing was shared. Press Share to try again.',
  'press-again': 'The PDF is ready. Press Share again.',
  saved: 'The PDF is saved on this device. Open WhatsApp or Gmail and attach it there.',
}
const NOT_MADE = 'The PDF could not be made. Check your internet and try again, or press Print.'

/**
 * The paper on the page, with Print and Share under it. Share makes the PDF on this device and opens the device's own share
 * list; where the device has none for files the button says "Save as PDF". `receipt` is left out before the sale is paid, when
 * there is only the Medicine list. `onKept` hears that the Medicine list was sent to print, shared or saved.
 */
export function PrintOrShare({ sale, receipt, list, onKept }: {
  readonly sale: Bill
  readonly receipt?: { readonly paper: ReactNode; readonly data: ReceiptData | null }
  /** The Medicine list, where the sale has a medicine. */
  readonly list: ReactNode | null
  readonly onKept: () => void
}) {
  const titleId = useId()
  const [picked, setPicked] = useState<Paper>(receipt ? 'receipt' : 'medicine-list')
  const shown: Paper = list ? picked : 'receipt'
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ words: string; problem: boolean } | null>(null)
  const [canShare] = useState(() => canSharePdf())
  /** The PDF made last, and the words of the paper it is of: pressed again, the same paper is shared at once. */
  const made = useRef<{ of: string; file: File } | null>(null)
  /** Gone with the next sale: a PDF still being made then is never put in front of the next customer. */
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])

  const kept = (paper: Paper) => { if (paper === 'medicine-list') onKept() }

  function print(button: Element) {
    setSaid(null)
    printReceipt(button, shown)
    kept(shown)
  }

  async function share(button: Element) {
    if (busy) return
    const root = receiptFor(button, shown)
    if (!root) return
    const paper = shown
    const of = `${paper} ${root.textContent}`
    const ready = made.current?.of === of ? made.current.file : null
    setBusy(true); setSaid(null)
    try {
      const number = paper === 'receipt' ? receipt?.data?.receiptNumber ?? sale.receiptNumber ?? sale.number : sale.number
      const file = ready ?? await paperFile(root, SLIP_PAPER[paper], `${SLIP_PAPER[paper].kind} ${number}.pdf`)
      if (gone.current) return
      made.current = { of, file }
      const outcome = await shareFile(file, ready !== null)
      if (gone.current) return
      setSaid({ words: SAID[outcome], problem: false })
      if (outcome === 'shared' || outcome === 'saved') kept(paper)
    } catch {
      if (!gone.current) setSaid({ words: NOT_MADE, problem: true })
    } finally {
      if (!gone.current) setBusy(false)
    }
  }

  return <section aria-labelledby={titleId} className="flex flex-col gap-3">
    <h2 id={titleId} className="m-0 text-title-3 text-ink">{receipt ? 'Print or share' : 'Print or share the directions'}</h2>
    {receipt && list ? <FilterTabs<Paper> label="What to print or share" value={shown} onChange={next => { setPicked(next); setSaid(null) }}
      options={[{ value: 'receipt', label: 'Receipt' }, { value: 'medicine-list', label: 'Medicine list' }]} /> : null}
    {shown === 'receipt' ? receipt?.paper : list}
    <div className="grid grid-cols-2 gap-2">
      <Button icon={Printer} onClick={event => print(event.currentTarget)}>Print</Button>
      <Button icon={canShare ? Share2 : Download} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={event => void share(event.currentTarget)}>
        {busy ? 'Making the PDF…' : canShare ? 'Share' : 'Save as PDF'}</Button>
    </div>
    <div role="status" aria-live="polite">{said ? <p className={`m-0 text-[14px] font-medium ${said.problem ? 'text-danger-ink' : 'text-ink'}`}>{said.words}</p> : null}</div>
    <p className="m-0 text-[13px] text-ink-2">{canShare ? 'Share opens the apps on this device, like WhatsApp or Gmail. ' : ''}Health ID sends nothing. Check the number or email before you send. Anyone with the file can read it.</p>
  </section>
}

/** Before the next sale: the directions are on the Medicine list and nowhere else. It stays once the list is printed or shared. */
export function OnlyCopyNote({ kept, next }: { readonly kept: boolean; readonly next: string }) {
  return <Alert intent={kept ? 'info' : 'warning'} title={kept ? 'Health ID does not save the directions' : `Print or share the Medicine list before “${next}”`}>
    {kept ? 'The copy you printed or shared is the only one.' : 'Health ID does not save the directions you typed. This is the only copy.'}</Alert>
}
