import { createLogger } from '@hid/observability'
import { paperTitle, type PaperSize } from './paperPages'
import { printsAddressAnyway } from './printEngine'

/*
 * Printing a paper with no web address on it, in every browser (owner, 23 Nov 2026), without anyone changing a print
 * setting. Chrome, Edge and Firefox print the page itself: its pages have no margin (print.css), so they print no
 * header or footer of their own. Safari, and every browser on an iPhone or iPad, prints its own header and footer
 * whatever a page asks, but never on a PDF (printEngine.ts): there the paper is made into a PDF on this device
 * (paperPdf.ts) and opened in a new tab, in the browser's own PDF viewer, to print from there.
 *
 * The new tab is opened at once, in the click (a browser opens a tab only then), and shows "Getting the paper ready"
 * until the PDF is made; its title is the paper's (the facility and what the paper is), never a patient's name or
 * Health ID, and its address is a blob: address of random letters, made and kept on this device and let go after a
 * few minutes. Where no tab may open, or the PDF cannot be made, the page prints itself after all, with real page
 * margins so every page keeps its margin there too.
 *
 * A PDF on screen stays there after its address is let go, so this page keeps hold of every tab it opened and closes
 * them all when someone signs out or the session ends (closePrintTabs, from staff/App.tsx), and when this page itself
 * goes: the next person at a shared computer never finds a patient's paper left open.
 */

export interface PaperPrint {
  /** The paper the PDF is made on (a page size, or a slip as long as the paper runs). */
  readonly size: PaperSize
  /** What the paper is, in a few words ("Discharge summary"), for its title. */
  readonly kind: string
}

/**
 * What became of a paper instead: its PDF couldn't be made, so the `page` prints itself; its tab was `closed` before it was
 * made; or the browser `refused` to print the page.
 */
export type PdfLost = 'page' | 'closed' | 'refused'

export interface PrintJob {
  /** Whether the paper is made into a PDF in its own tab (Safari): it stays on the page, as it is, until that is made. */
  readonly inTab: boolean
  /**
   * Prints `root`, the paper as it is on the page now; `done` once it no longer needs to be there, which always comes.
   * `tell`: what became of it instead. Returns an undo.
   */
  run(root: Element | null, done: () => void, tell?: (what: PdfLost) => void): () => void
  /** Whether the tab opened for its PDF has been closed. */
  tabClosed?(): boolean
  /** Drops a job that will not be run (the paper could not be made ready): closes its PDF tab, prints nothing. */
  cancel(): void
  /** Lets go of a PDF that is still being made, as what is on it has changed: its tab closes. False where none is. */
  drop?(): boolean
}

const logger = createLogger({ minLevel: 'warn', baseContext: { app: 'patient-web', part: 'print' } })

/** How long the PDF's blob: address lasts once the tab has it. */
const PDF_ADDRESS_MS = 3 * 60 * 1000

/** The tabs this page opened for a paper's PDF, still open as far as it knows. */
const printTabs = new Set<Window>()

/** Closes every tab this page opened for a paper's PDF: at sign-out, when the session ends, and when this page goes. */
export function closePrintTabs(): void {
  for (const tab of printTabs) {
    try { if (!tab.closed) tab.close() } catch { /* already gone */ }
  }
  printTabs.clear()
  for (const listener of [...whenClosed]) listener()
}

const whenClosed = new Set<() => void>()
/** Called when nothing more may be printed or stay open (closePrintTabs); returns an undo. */
export function onPrintsClosed(listener: () => void): () => void {
  whenClosed.add(listener)
  return () => { whenClosed.delete(listener) }
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', closePrintTabs)

/** The margin a page keeps when the browser prints the page itself with page margins (a WebKit browser with no tab). */
const PAGE_MARGIN_MM: Readonly<Record<PaperSize, number>> = { A4: 14, A5: 10, A6: 8, slip: 5 }

/** The facility the paper's shared header names (EhrPrintHeader), if it has one. */
export function facilityOf(root: Element | null): string | null {
  return root?.querySelector('[data-print-header] .hid-ehr-print-header-facility')?.textContent?.trim() || null
}

/** How long the browser has to begin after window.print() returned; no time passes while a dialog holds the page still. */
export const PRINT_TAKEN_MS = 3_000

/** What someone does on the page only once no print dialog is in front of it. */
const PRESSES = ['pointerdown', 'keydown', 'click'] as const

/** The page's last print, until it is over. `open`: its dialog may be in front of the page still. */
let printing: { readonly open: () => boolean; readonly end: () => void } | null = null

/**
 * The page prints itself (window.print). The tab's title is the paper's while it prints (a browser offers it as the
 * name of a PDF saved from its dialog). `pageMargins` gives the pages real margins instead of none, and takes the
 * paper's own padding off: for a WebKit browser, whose header and footer no margin can keep off, so that every page,
 * not only the first, keeps its margin.
 *
 * It is over at `afterprint`. A browser that refuses to print sends nothing: with no `beforeprint` either, and the page in
 * view, it is over after PRINT_TAKEN_MS, as refused; out of view, once it is seen again. In view is enough, wherever the
 * cursor is: from the address bar or the find box, the browser's own Print prints what is on the page.
 * On a phone the page runs on behind the dialog, and the paper is drawn from the page as it is then: once begun, it stays
 * until `afterprint` or the next press on the page. So no paper stays to come out with the next one, or with the browser's
 * own Print.
 */
function pagePrint(paper: PaperPrint, pageMargins: boolean): PrintJob {
  return {
    inTab: false,
    run(root, done, tell) {
      // Another's dialog is open: the browser would refuse this one, and that paper stays as it is.
      if (printing?.open()) {
        tell?.('refused')
        done()
        return () => {}
      }
      printing?.end()
      const before = document.title
      const undo: Array<() => void> = []
      let over = false
      let begun = false
      let taken = 0
      const begin = () => { begun = true }
      const stop = () => {
        over = true
        window.clearTimeout(taken)
        window.removeEventListener('beforeprint', begin)
        window.removeEventListener('afterprint', after)
        document.removeEventListener('visibilitychange', back)
        for (const name of PRESSES) window.removeEventListener(name, end, true)
        if (printing === mine) printing = null
        while (undo.length) undo.pop()!()
      }
      const after = () => {
        if (over) return
        stop()
        done()
      }
      // Never said of a WebKit browser: an iPhone's dialog leaves the page in view, and may be slow to begin.
      const refused = () => !begun && !pageMargins && document.visibilityState !== 'hidden'
      const end = () => {
        if (refused()) tell?.('refused')
        after()
      }
      const back = () => { if (refused()) end() }
      const mine = { open: () => begun || document.visibilityState === 'hidden', end }
      document.title = paperTitle(facilityOf(root), paper.kind)
      const title = document.title
      // Not over the title of a page opened meanwhile.
      undo.push(() => { if (document.title === title) document.title = before })
      // The paper asked for, of any on the page (a receipt and a new Health ID's slip can both be there): commerce.css
      // prints it alone.
      if (root) {
        root.setAttribute('data-print-chosen', '')
        undo.push(() => root.removeAttribute('data-print-chosen'))
      }
      if (pageMargins) {
        const margin = PAGE_MARGIN_MM[paper.size]
        const style = document.createElement('style')
        style.dataset.printMargins = ''
        style.textContent = ['', ' clinical-a5', ' clinical-a4', ' outreach-slip']
          .map(name => `@page${name} { margin: ${margin}mm !important; }`).join('\n')
        document.head.appendChild(style)
        undo.push(() => style.remove())
        for (const element of [document.body, root]) {
          if (!(element instanceof HTMLElement)) continue
          const style = element.getAttribute('style')
          element.style.setProperty('padding', '0', 'important')
          undo.push(() => { if (style === null) element.removeAttribute('style'); else element.setAttribute('style', style) })
        }
      }
      printing = mine
      window.addEventListener('beforeprint', begin)
      window.addEventListener('afterprint', after)
      try { window.print() } catch {
        tell?.('refused')
        after()
      }
      if (!over) taken = window.setTimeout(() => {
        back()
        if (over) return
        document.addEventListener('visibilitychange', back)
        for (const name of PRESSES) window.addEventListener(name, end, true)
      }, PRINT_TAKEN_MS)
      return () => { if (!over) stop() }
    },
    cancel() {},
  }
}

/** For a paper that waits for a read: out of view, its page may send nothing until someone is back on it (staff/App.tsx). */
const GO_BACK = 'If nothing opens after a few seconds, go back to the page where you pressed Print.'

/** The new tab's page while the PDF is made: its title, and what is coming. `reading`: the paper isn't on the page yet. */
function showWaiting(tab: Window, title: string, reading = false) {
  try {
    const page = tab.document
    page.title = title
    page.body.replaceChildren(...['Getting the paper ready to print…', ...(reading ? [GO_BACK] : [])].map((words, index) => {
      const line = page.createElement('p')
      line.textContent = words
      line.setAttribute('style', `margin:${index ? 12 : 48}px auto 0;max-width:28rem;padding:0 16px;font:500 17px/1.5 system-ui,-apple-system,sans-serif;color:${index ? '#4b5565' : '#1570ef'};text-align:center`)
      return line
    }))
  } catch {
    // A tab this page may not write to still gets the PDF.
  }
}

/** The PDF in the tab, in the browser's PDF viewer; its address is let go after a few minutes. */
function showPdf(tab: Window, pdf: Blob) {
  const address = URL.createObjectURL(pdf)
  tab.location.replace(address)
  setTimeout(() => URL.revokeObjectURL(address), PDF_ADDRESS_MS)
}

/** The paper as a PDF in `tab`; the page prints itself instead if the PDF cannot be made, where the paper is still on it. */
function pdfPrint(paper: PaperPrint, tab: Window): PrintJob {
  let started = false
  // Ends the paper while its PDF is made, and not once it is shown or the page prints itself.
  let making: (() => void) | null = null
  const close = () => {
    printTabs.delete(tab)
    try { if (!tab.closed) tab.close() } catch { /* already gone */ }
  }
  const tabClosed = () => { try { return tab.closed } catch { return true } }
  return {
    inTab: true,
    tabClosed,
    run(root, done, tell) {
      // Run once: a second run (React's development double effect) would make the PDF twice.
      if (started) return () => {}
      started = true
      if (!root) {
        printTabs.delete(tab)
        tab.close()
        done()
        return () => {}
      }
      const title = paperTitle(facilityOf(root), paper.kind)
      showWaiting(tab, title)
      making = done
      void import('./paperPdf')
        .then(({ paperPdf }) => paperPdf(root, { size: paper.size, title }))
        .then(pdf => {
          if (!making) return
          making = null
          if (tabClosed()) tell?.('closed')
          else showPdf(tab, pdf)
          done()
        })
        .catch((error: unknown) => {
          if (!making) return
          making = null
          logger.warn('A paper could not be made into a PDF; the page prints itself.', { reason: error instanceof Error ? error.name : 'unknown' })
          close()
          // Its page was left meanwhile: the page that is open now isn't this paper.
          if (!root.isConnected) {
            tell?.('refused')
            return done()
          }
          tell?.('page')
          pagePrint(paper, true).run(root, done, tell)
        })
      return () => {}
    },
    cancel() {
      if (started) return
      started = true
      close()
    },
    drop() {
      const done = making
      if (!done) return false
      making = null
      close()
      done()
      return true
    },
  }
}

/**
 * Starts printing a paper. Call it in the click that asks to print (a WebKit browser opens the PDF's tab only then),
 * then `run` the job with the paper once it is on the page, even when the paper is made ready only after the click
 * (a read still loading); `cancel` it if the paper will not be printed after all.
 */
export function startPrint(paper: PaperPrint): PrintJob {
  if (!printsAddressAnyway()) return pagePrint(paper, false)
  let tab: Window | null = null
  try { tab = window.open('', '_blank') } catch { tab = null }
  if (!tab) return pagePrint(paper, true)
  printTabs.add(tab)
  // Said at once: the paper may be ready only after a read, and its facility is named once it is (run).
  showWaiting(tab, paperTitle(null, paper.kind), true)
  try { tab.opener = null } catch { /* the tab keeps no hold on this page either way */ }
  return pdfPrint(paper, tab)
}

/** Prints a paper that is on the page already (a receipt), from the click that asks for it. `tell`: as for a job's `run`. */
export function printPaper(root: Element | null, paper: PaperPrint, tell?: (what: PdfLost) => void): void {
  startPrint(paper).run(root, () => {}, tell)
}

/** Which slip a point-of-care Print button prints: a bill's receipt, the slip for a Health ID just made, or a sale's Medicine list. */
export type ReceiptKind = 'receipt' | 'health-id' | 'medicine-list'

const RECEIPT_SELECTOR: Readonly<Record<ReceiptKind, string>> = {
  receipt: "[data-receipt-print]:not([data-receipt-print='health-id']):not([data-receipt-print='medicine-list'])",
  'health-id': "[data-receipt-print='health-id']",
  'medicine-list': "[data-receipt-print='medicine-list']",
}
/** Each slip as a paper: as long as it runs, and what it is, for its title. */
export const SLIP_PAPER: Readonly<Record<ReceiptKind, PaperPrint>> = {
  receipt: { size: 'slip', kind: 'Receipt' },
  'health-id': { size: 'slip', kind: 'Health ID slip' },
  'medicine-list': { size: 'slip', kind: 'Medicine list' },
}

/** The slip a Print button prints: the last one of its kind in the nearest part of the page that holds one. */
export function receiptFor(from: Element | null, kind: ReceiptKind = 'receipt'): Element | null {
  for (let node = from; node; node = node.parentElement) {
    const found = node.querySelectorAll(RECEIPT_SELECTOR[kind])
    if (found.length) return found[found.length - 1]!
  }
  return null
}

/** Prints the receipt (or a new Health ID's slip, or the Medicine list) nearest the Print button pressed, and only that. */
export function printReceipt(button: Element | null, kind: ReceiptKind = 'receipt', tell?: (what: PdfLost) => void): void {
  printPaper(receiptFor(button, kind), SLIP_PAPER[kind], tell)
}
