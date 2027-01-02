import { formatDate, formatPhone } from '@hid/ui/display'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Download, Printer, Share2 } from 'lucide-react'
import { Alert, Button, FilterTabs } from '../../../kasuwa/ui'
import { receiptFor, SLIP_PAPER, startPrint } from '../../../print/printPaper'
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
export interface SoldFrom extends Directions { readonly item: Pick<CatalogueItem, 'id' | 'kind' | 'name' | 'strength' | 'packSize' | 'prescriptionOnly'>; readonly unit: string | null }

export interface ListedMedicine {
  readonly id: string; readonly name: string
  /** How many, in words (howMany). */
  readonly count: string
  readonly prescriptionOnly: boolean
  readonly directions: ReturnType<typeof typedDirections>
}

/** The words staff type for what stock is counted in: one of it, and several. Any other word is left as it was typed. */
const UNITS = new Map(['tablet', 'caplet', 'capsule', 'lozenge', 'sachet', 'strip', 'blister', 'pack', 'packet', 'box', 'carton', 'bottle', 'jar', 'tin', 'tube', 'vial', 'ampoule',
  'syringe', 'pen', 'inhaler', 'patch', 'suppository', 'pessary', 'piece', 'bag', 'dose', 'unit'].map(one => [one, one.endsWith('y') ? `${one.slice(0, -1)}ies` : /(?:x|ch)$/.test(one) ? `${one}es` : `${one}s`]))
const ONE_OF = new Map([...UNITS].flatMap(([one, several]) => [[one, one], [several, one]]))
/**
 * How many of a medicine were sold. A sale counts what one price is for, the price list's pack: "2 × Strip of 10". Stock can be
 * counted in something else ("capsules"), and then nobody can tell here which of the two staff counted in: the number alone
 * is said, as a wrong amount on a paper that goes home is worse than none. With no pack it is the stock's unit: "1 (capsule)".
 */
export function howMany(quantity: number, pack: string | null | undefined, unit: string | null): string {
  const priced = pack?.trim(), counted = unit?.trim() ?? '', one = ONE_OF.get(counted.toLowerCase()) ?? counted
  if (!priced) return counted ? `${quantity} (${quantity === 1 ? one : UNITS.get(one) ?? counted})` : String(quantity)
  // What the pack is: "strip" of "Strip of 10", "bottle" of "60 ml bottle". "100 tablets" is a number of them, and no pack.
  const is = /^\d+ \S+$/.test(priced) ? '' : priced.toLowerCase().split(' of ')[0]!.split(/\s+/).pop()
  return !counted || is === one.toLowerCase() ? `${quantity} × ${priced}` : String(quantity)
}

/** A drug on the price list, prescription-only or not: what directions and the Medicine list are for. */
export const isMedicine = (item: Pick<CatalogueItem, 'kind'>) => item.kind === 'drug'

/**
 * The medicines a sale holds: the bill's own lines, less any taken off it and what isn't a medicine, each with the strength
 * and the directions of the basket it was made from. A line the basket never had is listed as the bill names it.
 */
export function medicinesSold(sale: Bill, basket: readonly SoldFrom[]): ListedMedicine[] {
  return sale.lines.filter(line => !line.cancelled).flatMap(line => {
    const from = basket.find(entry => entry.item.id === line.catalogueItemId)
    if (!isMedicine({ kind: line.kind ?? from?.item.kind ?? 'drug' })) return []
    return [{ id: line.id, name: from ? [from.item.name, from.item.strength].filter(Boolean).join(' ') : line.name, count: howMany(line.quantity, from?.item.packSize, from?.unit ?? null),
      prescriptionOnly: from?.item.prescriptionOnly ?? false, directions: typedDirections(from) }]
  })
}
export const hasDirections = (medicines: readonly ListedMedicine[]) => medicines.some(medicine => medicine.directions.length > 0)

/** Asked before the next sale, or before the page is left, while the Medicine list was neither printed, shared nor saved. */
export const DIRECTIONS_ONLY_HERE = 'The directions you typed are only on this page. Health ID does not save them. Print or share the Medicine list first.'

/**
 * The Medicine list, as it prints: no price, no customer's name and no Health ID. The date is the sale's, in Nigeria. The
 * prescription is one for the whole sale, asked for by what needs one: where anything else is listed, it says what it was for.
 */
export function MedicineList({ sale, medicines, prescription, facility }: {
  readonly sale: Bill; readonly medicines: readonly ListedMedicine[]
  readonly prescription: Pick<OutsideDraft, 'prescriberName' | 'facilityName' | 'writtenOn'> | null
  readonly facility: { readonly name?: string | null; readonly address?: string | null; readonly phone?: string | null }
}) {
  const prescribed = medicines.filter(medicine => medicine.prescriptionOnly)
  const from = prescription && prescribed.length ? [
    { word: 'Prescription for', text: prescribed.length < medicines.length ? prescribed.map(({ name }) => name).join(', ') : '' },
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
        <p className="m-0 text-[0.9375rem] font-semibold text-ink">{medicine.name}</p>
        <p className="m-0 text-ink-2">How many: <span className="font-medium text-ink tabular">{medicine.count}</span></p>
        {medicine.directions.length === 0 ? <p className="m-0 text-ink-2">The pharmacy wrote no directions.</p>
          : medicine.directions.map(({ part, text }) => <p key={part} className="m-0 text-ink-2">{ON_LIST[part]}: <span className="font-medium text-ink">{text}</span></p>)}
        {/* Only in the PDF, and only where its font lacks a letter of this medicine (print/paperPdf.ts). */}
        <p data-pdf-lost="Letters that couldn’t be printed show as “?”." className="m-0 text-ink-2" />
      </li>)}
    </ol>
    {from.length ? <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-line pt-3 text-[0.8125rem]">
      {from.map(({ word, text }) => <div key={word} className="contents"><dt className="text-ink-3">{word}</dt>
        <dd className="m-0 min-w-0 text-right text-ink [overflow-wrap:anywhere]">{text}</dd></div>)}
    </dl> : null}
    <p className="m-0 border-t border-line pt-3 text-center text-[0.6875rem] text-ink-3">Made with Health ID</p>
  </section>
}

type Paper = 'receipt' | 'medicine-list'

/** What the two buttons say of each paper: the words after them name the button to press again. */
const PRINT_WORD: Readonly<Record<Paper, string>> = { receipt: 'Print receipt', 'medicine-list': 'Print list' }
const SHARE_WORD: Readonly<Record<Paper, string>> = { receipt: 'Share receipt', 'medicine-list': 'Share list' }
const SAVE_WORD = 'Save as PDF'

/** What became of a share, as far as this page can know. What the app did with the file only the person at it can see. */
const SAID: Readonly<Record<ShareOutcome, (button: string) => string>> = {
  shared: () => 'Finish sending it in the app you picked.',
  closed: button => `Nothing was shared. Press ${button} to try again.`,
  open: () => 'The list of apps is open already.',
  'press-again': button => `The PDF is ready. Press ${button} again.`,
  saved: () => 'Look for the PDF in the Downloads on this device. To send it, open WhatsApp or Gmail and attach it there.',
}
/** Both ways on: after a part of the page once failed to load, Safari doesn't ask for it again until the page is opened again. */
const notMade = (paper: Paper, button: string) => `The PDF could not be made. Check your internet and press ${button} again. If that doesn’t work, press ${PRINT_WORD[paper]}.`
const notPrinted = (paper: Paper) => `Not printed. Press ${PRINT_WORD[paper]} again.`

/**
 * The paper on the page, with Print and Share over it: a phone shows Print without a scroll, however long the paper is. Share
 * makes the PDF on this device and opens the device's own share list; where the device has none for files the button says
 * "Save as PDF". `receipt` is left out before the sale is paid, when there is only the Medicine list. `onKept` hears that the
 * Medicine list was sent to print, shared or saved.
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
  /** On a phone the bar with "New sale" can lie over the place under the buttons: what came of a press is brought above it. */
  const answer = useRef<HTMLDivElement>(null)
  useEffect(() => { if (said) answer.current?.scrollIntoView?.({ block: 'nearest' }) }, [said])
  const [canShare] = useState(() => canSharePdf())
  const shareWord = canShare ? SHARE_WORD[shown] : SAVE_WORD
  /** The PDF made last, and the words of the paper it is of: pressed again, the same paper is shared at once. */
  const made = useRef<{ of: string; file: File } | null>(null)
  /** Gone with the next sale: a PDF still being made then is never put in front of the next customer. */
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  /** Counts what was pressed or picked: an answer to an earlier press says nothing over a later one. */
  const press = useRef(0)

  const kept = (paper: Paper) => { if (paper === 'medicine-list') onKept() }

  function print(button: Element) {
    const paper = shown
    const mine = press.current += 1
    setSaid(null)
    let lost = false
    startPrint(SLIP_PAPER[paper]).run(receiptFor(button, paper), () => {
      if (gone.current) return
      if (!lost) kept(paper)
      else if (press.current === mine) setSaid({ words: notPrinted(paper), problem: true })
      // 'page': its PDF couldn't be made, so the page prints itself after all.
    }, what => { lost = what !== 'page' })
  }

  async function share(button: Element) {
    if (busy) return
    const root = receiptFor(button, shown)
    if (!root) return
    const paper = shown
    const mine = press.current += 1
    const of = `${paper} ${root.textContent}`
    const ready = made.current?.of === of ? made.current.file : null
    setSaid(null)
    let file = ready
    if (!file) {
      setBusy(true)
      const number = paper === 'receipt' ? receipt?.data?.receiptNumber ?? sale.receiptNumber ?? sale.number : sale.number
      file = await paperFile(root, SLIP_PAPER[paper], `${SLIP_PAPER[paper].kind} ${number}.pdf`).catch(() => null)
      if (gone.current) return
      setBusy(false)
      if (!file) { setSaid({ words: notMade(paper, shareWord), problem: true }); return }
      made.current = { of, file }
    }
    const outcome = await shareFile(file, ready !== null)
    if (gone.current) return
    if (outcome === 'shared' || outcome === 'saved') kept(paper)
    if (press.current === mine) setSaid({ words: SAID[outcome](shareWord), problem: false })
  }

  // What isn't the paper takes no room on it: commerce.css only makes it unseen, and the sheet would run on behind it.
  return <section aria-labelledby={titleId} className="flex flex-col gap-3">
    <h2 id={titleId} className="m-0 text-title-3 text-ink print:hidden">{receipt ? 'Print or share' : 'Print or share the directions'}</h2>
    {receipt && list ? <div className="print:hidden"><FilterTabs<Paper> label="What to print or share" value={shown} onChange={next => { press.current += 1; setPicked(next); setSaid(null) }}
      options={[{ value: 'receipt', label: 'Receipt' }, { value: 'medicine-list', label: 'Medicine list' }]} /></div> : null}
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9.5rem),1fr))] gap-2 print:hidden">
      <Button icon={Printer} onClick={event => print(event.currentTarget)}>{PRINT_WORD[shown]}</Button>
      <Button icon={canShare ? Share2 : Download} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={event => void share(event.currentTarget)}>
        {busy ? 'Making the PDF…' : shareWord}</Button>
    </div>
    <div ref={answer} role="status" aria-live="polite" className="scroll-mb-44 print:hidden">{said ? <p className={`m-0 text-[0.875rem] font-medium ${said.problem ? 'text-danger-ink' : 'text-ink'}`}>{said.words}</p> : null}</div>
    <p className="m-0 text-[0.8125rem] text-ink-2 print:hidden">{canShare ? 'Share opens the apps on this device, like WhatsApp or Gmail. ' : ''}Health ID sends nothing. Check the number or email before you send. Anyone with the file can read it.</p>
    {shown === 'receipt' ? receipt?.paper : list}
  </section>
}

/**
 * Before the next sale: the directions are on the Medicine list and nowhere else. Once it was printed, shared or saved the note
 * stays, as this page can't see whether the printer or the app did its part. `next`: the button that starts the next sale,
 * where the page has one.
 */
export function OnlyCopyNote({ kept, next }: { readonly kept: boolean; readonly next?: string }) {
  return kept
    ? <Alert intent="info" live={false} className="print:hidden" title="Check that you have the Medicine list">Health ID does not save the directions. The list you printed, shared or saved is the only copy.</Alert>
    : <Alert intent="warning" live={false} className="print:hidden" title="This is the only copy of the directions">Health ID does not save them. Print or share the Medicine list before {next ? `“${next}”` : 'you leave this page'}.</Alert>
}
