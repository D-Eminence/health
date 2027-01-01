import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/*
 * No web address on printed paper (owner, 23 Nov 2026). A browser prints the page's address, title and date in its own
 * header and footer, inside the page margin; with every page's margin at 0 there is no room for them, and each paper
 * pads itself instead. jsdom computes no print style, so these read the stylesheets.
 */

// A path, not a URL: jsdom replaces the global URL class, which Node's file API refuses.
const here = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => readFileSync(resolve(here, '../..', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const PAPERS = [
  'ehr-blue/clinical/parts/clinicalPrint.css',
  'ehr-blue/departments/outreach/outreachSlip.css',
  'ehr-blue/departments/laboratory/lab.css',
  'ehr-blue/departments/commerce/commerce.css',
  'ehr-blue/departments/appointments/appointments.css',
]

describe('print without a web address', () => {
  it('gives every page no margin, for the whole website', () => {
    expect(read('print.css')).toMatch(/@page\s*\{\s*margin:\s*0;?\s*\}/)
    expect(read('main.tsx')).toMatch(/import '\.\/print\.css'/)
  })

  it('keeps a margin on what prints, as padding repeated on every page', () => {
    const css = read('print.css')
    expect(css).toMatch(/@media print\s*\{[\s\S]*body\s*\{[^}]*padding:\s*\d+mm/)
    expect(css).toMatch(/box-decoration-break:\s*clone/)
  })

  it('gives each paper’s named page no margin either, and pads the paper instead', () => {
    for (const path of PAPERS) {
      const css = read(path)
      for (const [, body] of css.matchAll(/@page\s+[\w-]+\s*\{([^}]*)\}/g)) expect(body, path).toMatch(/margin:\s*0;/)
      expect(css, path).not.toMatch(/@page[^{]*\{[^}]*margin:\s*[1-9]/)
      const paddings = [...css.matchAll(/padding:\s*(\d+)mm\s*!important/g)].map(match => Number(match[1]))
      expect(paddings.length, path).toBeGreaterThan(0)
      expect(Math.min(...paddings), path).toBeGreaterThanOrEqual(2)
    }
  })

  it('never cuts a short word or a result in two on a clinical paper, keeps the medicines with the allergies, and prints one paper at a time', () => {
    const css = read('ehr-blue/clinical/parts/clinicalPrint.css')
    // `anywhere` lets a table squeeze "Haemoglobin" or "125.4" into two lines; `break-word` only a word too long for its line.
    expect(css).not.toMatch(/overflow-wrap:\s*anywhere/)
    expect(css).toMatch(/\.hid-clinical-paper \{[^}]*overflow-wrap:\s*break-word/)
    // The medicines start under the allergies, not on a sheet of their own that names none; a heading stays with its first line.
    expect(css).toMatch(/\.hid-clinical-paper\[data-paper='prescription'\] > section\s*\{\s*break-inside:\s*auto/)
    expect(css).toMatch(/\.hid-clinical-paper h2\s*\{\s*break-after:\s*avoid/)
    // An allergy as long as a sheet starts on the first one too: its line may be cut, and its heading doesn't move on with it.
    expect(css).toMatch(/\[data-paper-allergies\] li\s*\{\s*break-inside:\s*auto;\s*page-break-inside:\s*auto;?\s*\}/)
    expect(css).toMatch(/\[data-paper-allergies\] h2\s*\{\s*break-after:\s*auto;\s*page-break-after:\s*auto;?\s*\}/)
    // Not another paper still on the page, whose browser never said that it had printed.
    expect(css).toMatch(/> \[data-clinical-print\]:not\(\[data-print-chosen\]\)\s*\{\s*display:\s*none !important/)
  })

  it('leaves the app’s own sidebar, top bar and phone tabs off a page printed as it is', () => {
    const shell = read('kasuwa/AppShell.tsx')
    expect(shell).toMatch(/<aside className=\{cx\('[^']*print:hidden!/)
    expect(shell).toMatch(/<header className=\{cx\('[^']*print:hidden/)
    expect(shell).toMatch(/data-hid-bottom-nav className="[^"]*print:hidden/)
  })

  it('prints black ink on white whatever the screen’s theme: the header always, every line in dark theme', () => {
    const css = read('print.css')
    const print = css.slice(css.indexOf('@media print'))
    expect(print).toMatch(/\.hid-ehr\.hid-ehr-print-header,\s*\.hid-ehr\.hid-ehr-print-header \.hid-ehr-print-header-facility\s*\{[^}]*--ehr-ink:\s*#101828;[^}]*color:\s*#000 !important;[^}]*background:\s*transparent !important;/)
    expect(print).toMatch(/:root\[data-theme='dark'\] body \*:not\([^)]*\)\s*\{\s*color:\s*#000 !important;\s*background-color:\s*transparent !important;\s*\}/)
    // The dark theme's near-white ink is what it overrides (index.css), on the same .hid-ehr root the header carries.
    expect(read('index.css')).toMatch(/:root\[data-theme='dark'\] \.hid-ehr[^{]*\{[^}]*--ehr-ink:\s*#f5f5f6/)
  })

  it('prints the Health ID card in its own colours, front and back, straight and without its buttons', () => {
    const css = read('print.css'), print = css.slice(css.indexOf('@media print')), card = read('routes/HealthIdCard.tsx')
    // Light letters on dark blue: in dark theme they stay light, and the blue is printed where the browser would leave it out.
    expect(print).toContain(":root[data-theme='dark'] body *:not(.hid-card-sizes > section, .hid-card-sizes > section *) {")
    expect(print).toMatch(/\.hid-card-sizes > section \{ -webkit-print-color-adjust: exact; print-color-adjust: exact; transform: none; \}/)
    expect(print).toMatch(/\.hid-card-sizes \{ animation: none; \}/)
    // Both sides are a <section> straight in that box.
    expect(card.match(/hid-card-sizes @container[^>]*>\n\s*<section /g)).toHaveLength(2)
    expect(card.match(/print:hidden/g)!.length).toBeGreaterThanOrEqual(3)
  })

  it('shows the paper itself, not only hides the rest (a bare [data-…-print] lost to body:has(…) * and printed blank)', () => {
    for (const [path, name] of [['ehr-blue/departments/laboratory/lab.css', 'lab'], ['ehr-blue/departments/commerce/commerce.css', 'receipt']] as const) {
      const css = read(path)
      expect(css, path).toContain(`body:has([data-${name}-print]) * { visibility: hidden !important; }`)
      expect(css, path).toContain(`body:has([data-${name}-print]) [data-${name}-print], body:has([data-${name}-print]) [data-${name}-print] * { visibility: visible !important; }`)
    }
  })

  it('prints only the receipt or Health ID slip whose Print was pressed', () => {
    expect(read('ehr-blue/departments/commerce/commerce.css'))
      .toContain('body:has([data-receipt-print][data-print-chosen]) [data-receipt-print]:not([data-print-chosen]) { display: none !important; }')
    // The browser's own Print, with both on the page: the receipt, never the slip over it.
    expect(read('ehr-blue/departments/commerce/commerce.css'))
      .toContain("body:has([data-receipt-print='']):not(:has([data-print-chosen])) [data-receipt-print='health-id'] { display: none !important; }")
  })

  it('prints the receipt alone with the browser’s own Print where a Medicine list is there too, and the list alone over a slip', () => {
    const css = read('ehr-blue/departments/commerce/commerce.css').replace(/\s+/g, ' ')
    expect(css).toContain("body:has([data-receipt-print='']):not(:has([data-print-chosen])) [data-receipt-print='medicine-list'],"
      + " body:has([data-receipt-print='medicine-list']):not(:has([data-print-chosen])) [data-receipt-print='health-id'] { display: none !important; }")
    // Words for a PDF that lacks a letter: no empty line on the page or on paper before (print/paperPdf.ts fills it).
    expect(css).toContain('[data-receipt-print] [data-pdf-lost] { display: none; }')
  })

  it('prints a receipt, and a laboratory paper, once, at the top of the first page and with no empty page after it, also from an open dialog', () => {
    for (const [path, name] of [['ehr-blue/departments/laboratory/lab.css', 'lab'], ['ehr-blue/departments/commerce/commerce.css', 'receipt']] as const) {
      const css = read(path)
      // What is fixed, as a dialog is, prints again on every page.
      expect(css, path).toMatch(new RegExp(`\\n {2}\\*:has\\(\\[data-${name}-print\\]\\) \\{[^}]*min-height: 0 !important;\\s+position: static !important; transform: none !important; animation: none !important; container-type: normal !important;`))
      // Nothing beside it takes room, which would come out as empty pages, or empty labels.
      expect(css, path).toContain(`body:has([data-${name}-print]) :not(:has([data-${name}-print]), [data-${name}-print], [data-${name}-print] *) { display: none !important; }`)
    }
  })

  it('shows the print-only header in print alone', () => {
    const ehr = readFileSync(resolve(here, '../../../../../packages/ui/src/ehr/ehr.css'), 'utf8')
    expect(ehr).toMatch(/\.hid-ehr\.hid-ehr-print-only\s*\{\s*display:\s*none;\s*\}/)
    expect(ehr).toMatch(/@media print\s*\{\s*\.hid-ehr\.hid-ehr-print-only\s*\{\s*display:\s*flex;\s*\}\s*\}/)
  })
})
