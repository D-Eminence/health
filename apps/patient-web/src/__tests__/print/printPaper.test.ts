import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * Printing a paper with no web address in any browser (printPaper.ts): Chrome, Edge and Firefox print the page; Safari
 * and every browser on an iPhone or iPad get the paper as a PDF in a new tab. Fictional data only.
 */

const paperPdf = vi.fn<(root: Element, options: { size: string; title: string }) => Promise<Blob>>()
vi.mock('../../print/paperPdf', () => ({ paperPdf: (root: Element, options: { size: string; title: string }) => paperPdf(root, options) }))

const { PRINT_TAKEN_MS, closePrintTabs, onPrintsClosed, printReceipt, receiptFor, startPrint } = await import('../../print/printPaper')

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15'

function browser(agent: string) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
}

/** A paper as the page holds it while it prints: the shared header with the facility, and the patient. */
function paper(attributes: Record<string, string> = { 'data-clinical-print': 'discharge' }) {
  const root = document.createElement('div')
  for (const [name, value] of Object.entries(attributes)) root.setAttribute(name, value)
  root.innerHTML = '<div data-print-header=""><p class="hid-ehr-print-header-facility">Demo Hospital</p></div><p>Patient One</p><p>HID-ZDEMAAA2</p>'
  document.body.appendChild(root)
  return root
}

/** A tab as window.open gives it: its own page, and an address the PDF is put at. */
function fakeTab() {
  const page = document.implementation.createHTMLDocument('')
  return { document: page, location: { replace: vi.fn() }, close: vi.fn(), closed: false, opener: {} as unknown }
}

afterEach(() => {
  window.dispatchEvent(new Event('afterprint'))
  document.body.replaceChildren()
  document.head.querySelectorAll('style[data-print-margins]').forEach(style => style.remove())
  document.title = ''
  paperPdf.mockReset()
  vi.useRealTimers()
})

/** The page in view, or something in front of it: a phone's print dialog, another tab. */
function look(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}

describe('Chrome, Edge and Firefox: the page prints itself', () => {
  it('with the paper’s title (the facility and what it is) while it prints, and the paper alone chosen', () => {
    browser(CHROME)
    document.title = 'Patient One · Health ID EHR'
    const print = vi.spyOn(window, 'print').mockImplementation(() => {
      expect(document.title).toBe('Demo Hospital · Discharge summary')
      expect(root.hasAttribute('data-print-chosen')).toBe(true)
    })
    const open = vi.spyOn(window, 'open')
    const root = paper()
    const done = vi.fn()
    startPrint({ size: 'A4', kind: 'Discharge summary' }).run(root, done)
    expect(print).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('afterprint'))
    expect(done).toHaveBeenCalledOnce()
    expect(document.title).toBe('Patient One · Health ID EHR')
    expect(root.hasAttribute('data-print-chosen')).toBe(false)
    // No page margins of its own: print.css keeps every page's margin at 0, so no header or footer prints.
    expect(document.querySelector('style[data-print-margins]')).toBeNull()
  })

  it('puts no Health ID or patient name in the title', () => {
    browser(CHROME)
    let title = ''
    vi.spyOn(window, 'print').mockImplementation(() => { title = document.title })
    startPrint({ size: 'A5', kind: 'Prescription' }).run(paper(), () => {})
    expect(title).toBe('Demo Hospital · Prescription')
    expect(title).not.toMatch(/HID-|Patient One/)
  })
})

describe('a page the browser doesn’t say it has printed', () => {
  /** What window.print() does each time: refuses without a word, or opens a dialog that the page runs on behind (a phone). */
  let does: 'refuses' | 'opens'
  /** The words of every paper marked to print, at each window.print(). */
  let out: string[][]
  beforeEach(() => {
    vi.useFakeTimers()
    look('visible')
    does = 'refuses'
    out = []
    browser(CHROME)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    vi.spyOn(window, 'print').mockImplementation(() => {
      out.push([...document.querySelectorAll('[data-print-chosen]')].map(element => element.textContent ?? ''))
      if (does === 'opens') window.dispatchEvent(new Event('beforeprint'))
    })
  })
  afterEach(() => { look('visible') })

  /** A paper of this patient under <body>, printed: it goes once it is over. */
  function printed(patient: string, kind = 'Discharge summary') {
    const root = paper()
    root.textContent = patient
    const tell = vi.fn()
    const undo = startPrint({ size: 'A4', kind }).run(root, () => { root.remove() }, tell)
    return { root, tell, undo }
  }
  const press = () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) }

  it('is over after three seconds, as refused, with nothing of the paper left', () => {
    document.title = 'Patient list'
    const { root, tell } = printed('Patient One')
    vi.advanceTimersByTime(PRINT_TAKEN_MS - 1)
    expect([root.isConnected, tell.mock.calls.length]).toEqual([true, 0])
    vi.advanceTimersByTime(1)
    expect([root.isConnected, root.hasAttribute('data-print-chosen'), document.title]).toEqual([false, false, 'Patient list'])
    expect(tell.mock.calls).toEqual([['refused']])
    // Said once, whatever comes after.
    window.dispatchEvent(new Event('afterprint'))
    press()
    expect(tell).toHaveBeenCalledOnce()
  })

  it('never comes out with another patient’s paper: it goes before that one prints', () => {
    const one = printed('Patient One')
    const two = printed('Patient Two', 'Lab result')
    expect(out).toEqual([['Patient One'], ['Patient Two']])
    expect([one.root.isConnected, one.tell.mock.calls]).toEqual([false, [['refused']]])
    // The first one's time takes nothing from the second.
    vi.advanceTimersByTime(PRINT_TAKEN_MS - 1)
    expect(two.root.isConnected).toBe(true)
  })

  it('leaves a receipt to print alone after it: a clinical paper on the page would hide the receipt', () => {
    printed('Patient One')
    document.body.insertAdjacentHTML('beforeend', '<main><section data-receipt-print="">Receipt 12</section><button>Print receipt</button></main>')
    const papers: number[] = []
    vi.mocked(window.print).mockImplementation(() => { papers.push(document.querySelectorAll('[data-clinical-print]').length); out.push([...document.querySelectorAll('[data-print-chosen]')].map(element => element.textContent ?? '')) })
    printReceipt(document.querySelector('button'))
    expect([out.at(-1), papers]).toEqual([['Receipt 12'], [0]])
  })

  it('is not put back over the title of a page opened meanwhile', () => {
    document.title = 'Patient One · Health ID EHR'
    printed('Patient One')
    document.title = 'Till · Health ID EHR'
    vi.advanceTimersByTime(PRINT_TAKEN_MS)
    expect(document.title).toBe('Till · Health ID EHR')
  })

  it('is refused where window.print() fails', () => {
    vi.mocked(window.print).mockImplementation(() => { throw new Error('no printing here') })
    const { root, tell } = printed('Patient One')
    expect([root.isConnected, tell.mock.calls]).toEqual([false, [['refused']]])
  })

  it('stays in a phone’s dialog for as long as that is open, and no other is printed meanwhile', () => {
    does = 'opens'
    const one = printed('Patient One')
    vi.advanceTimersByTime(PRINT_TAKEN_MS * 20)
    const two = printed('Patient Two')
    expect(out).toEqual([['Patient One']])
    expect([one.root.isConnected, one.root.hasAttribute('data-print-chosen'), one.tell.mock.calls.length]).toEqual([true, true, 0])
    expect([two.root.isConnected, two.tell.mock.calls]).toEqual([false, [['refused']]])
    window.dispatchEvent(new Event('afterprint'))
    expect([one.root.isConnected, one.tell.mock.calls.length]).toEqual([false, 0])
  })

  it('goes at the next press on the page where the phone never says that its dialog is closed; not at a second tap on Print', () => {
    does = 'opens'
    const { root, tell } = printed('Patient One')
    press()
    expect(root.isConnected).toBe(true)
    vi.advanceTimersByTime(PRINT_TAKEN_MS)
    press()
    expect([root.isConnected, tell.mock.calls.length]).toEqual([false, 0])
  })

  it('is not called refused while the page is out of view: a dialog may be in front of it', () => {
    const { root, tell } = printed('Patient One')
    look('hidden')
    vi.advanceTimersByTime(PRINT_TAKEN_MS * 20)
    expect([root.isConnected, tell.mock.calls.length]).toEqual([true, 0])
    // Back in view, with nothing begun: no dialog was open.
    look('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect([root.isConnected, tell.mock.calls]).toEqual([false, [['refused']]])
  })

  it('stays in a phone’s dialog when the page is in view again: only a press shows that the dialog is gone', () => {
    does = 'opens'
    const { root, tell } = printed('Patient One')
    look('hidden')
    vi.advanceTimersByTime(PRINT_TAKEN_MS)
    look('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect([root.isConnected, tell.mock.calls.length]).toEqual([true, 0])
  })

  it('is never called refused in a WebKit browser, whose dialog can leave the page in view; it goes at the next press', () => {
    browser(SAFARI)
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { root, tell } = printed('Patient One')
    vi.advanceTimersByTime(PRINT_TAKEN_MS * 20)
    expect(root.isConnected).toBe(true)
    press()
    expect([root.isConnected, tell.mock.calls.length, document.querySelector('style[data-print-margins]')]).toEqual([false, 0, null])
  })

  it('says nothing, and leaves nothing behind, once its page took it off', () => {
    const { root, tell, undo } = printed('Patient One')
    undo()
    expect(root.hasAttribute('data-print-chosen')).toBe(false)
    vi.advanceTimersByTime(PRINT_TAKEN_MS)
    printed('Patient Two')
    expect(tell).not.toHaveBeenCalled()
  })
})

describe('Safari and every browser on an iPhone or iPad: a PDF in a new tab', () => {
  it('opens the tab in the click, shows the paper’s title there, and puts the PDF at a blob: address made here', async () => {
    browser(SAFARI)
    const tab = fakeTab()
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    const blob = new Blob(['%PDF-1.3'], { type: 'application/pdf' })
    paperPdf.mockResolvedValue(blob)
    const created = vi.fn(() => 'blob:https://ehr.example.test/0b7c4c4e-2f4e-4f0f-9d5b-1a2b3c4d5e6f')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }))
    const job = startPrint({ size: 'A4', kind: 'Discharge summary' })
    expect(window.open).toHaveBeenCalledWith('', '_blank')
    expect(tab.opener).toBeNull()
    // It says so from the start: the paper may be ready only after a read.
    expect(tab.document.title).toBe('Discharge summary')
    expect([...tab.document.body.children].map(line => line.textContent))
      .toEqual(['Getting the paper ready to print…', 'If nothing opens after a few seconds, go back to the page where you pressed Print.'])
    const root = paper()
    const done = vi.fn()
    job.run(root, done)
    expect(tab.document.title).toBe('Demo Hospital · Discharge summary')
    expect(tab.document.body.textContent).toBe('Getting the paper ready to print…')
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
    expect(paperPdf).toHaveBeenCalledWith(root, { size: 'A4', title: 'Demo Hospital · Discharge summary' })
    expect(created).toHaveBeenCalledWith(blob)
    expect(tab.location.replace).toHaveBeenCalledWith('blob:https://ehr.example.test/0b7c4c4e-2f4e-4f0f-9d5b-1a2b3c4d5e6f')
    expect(print).not.toHaveBeenCalled()
    // A second run (React's development double effect) makes no second PDF.
    job.run(root, done)
    expect(paperPdf).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })

  it('closes the PDF’s tab at sign-out, and when this page goes, so no paper is left open on a shared computer', async () => {
    browser(SAFARI)
    vi.spyOn(window, 'print').mockImplementation(() => {})
    paperPdf.mockResolvedValue(new Blob(['%PDF-1.3'], { type: 'application/pdf' }))
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:https://ehr.example.test/1f2e3d4c'), revokeObjectURL: vi.fn() }))
    const printed = async () => {
      const tab = fakeTab()
      tab.close.mockImplementation(() => { tab.closed = true })
      vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
      const done = vi.fn()
      startPrint({ size: 'slip', kind: 'Health ID slip' }).run(paper(), done)
      await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
      expect(tab.location.replace).toHaveBeenCalled()
      expect(tab.close).not.toHaveBeenCalled()
      return tab
    }
    const first = await printed()
    const second = await printed()
    closePrintTabs()
    expect(first.close).toHaveBeenCalledOnce()
    expect(second.close).toHaveBeenCalledOnce()
    // Once closed, it is let go: a later sign-out has nothing left to close.
    closePrintTabs()
    expect(first.close).toHaveBeenCalledOnce()
    const third = await printed()
    window.dispatchEvent(new Event('pagehide'))
    expect(third.close).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })

  it('lets go of a PDF that is still being made, as what is on it has changed: its tab closes and nothing prints; not once it is shown', async () => {
    browser(SAFARI)
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:https://ehr.example.test/2a3b4c5d'), revokeObjectURL: vi.fn() }))
    const start = () => {
      const tab = fakeTab()
      tab.close.mockImplementation(() => { tab.closed = true })
      vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
      let made: (pdf: Blob) => void = () => {}
      let failed: (reason: unknown) => void = () => {}
      paperPdf.mockImplementation(() => new Promise((done, fail) => { made = done; failed = fail }))
      const job = startPrint({ size: 'A5', kind: 'Prescription' })
      const done = vi.fn()
      const tell = vi.fn()
      return { job, tab, done, tell, run: async () => { job.run(paper(), done, tell); await vi.waitFor(() => expect(paperPdf).toHaveBeenCalled()) },
        made: () => { made(new Blob(['%PDF-1.3'])) }, failed: () => { failed(new Error('no font')) } }
    }
    for (const ends of ['made', 'failed'] as const) {
      const one = start()
      expect(one.job.drop!()).toBe(false)
      await one.run()
      expect(one.job.drop!()).toBe(true)
      expect([one.tab.closed, one.done.mock.calls.length]).toEqual([true, 1])
      one[ends]()
      await new Promise(next => setTimeout(next, 0))
      expect(one.tab.location.replace).not.toHaveBeenCalled()
      expect([print.mock.calls.length, one.done.mock.calls.length, one.tell.mock.calls.length, one.job.drop!()]).toEqual([0, 1, 0, false])
      paperPdf.mockReset()
    }
    const shown = start()
    await shown.run()
    shown.made()
    await vi.waitFor(() => expect(shown.done).toHaveBeenCalledOnce())
    expect([shown.job.drop!(), shown.tab.closed]).toEqual([false, false])
    vi.unstubAllGlobals()
  })

  it('prints the page itself, with real page margins, when no tab may open', () => {
    browser(SAFARI)
    vi.spyOn(window, 'open').mockReturnValue(null)
    const root = paper()
    root.style.setProperty('padding', '3mm')
    vi.spyOn(window, 'print').mockImplementation(() => {
      const margins = document.querySelector('style[data-print-margins]')?.textContent ?? ''
      expect(margins).toContain('@page { margin: 14mm !important; }')
      expect(margins).toContain('@page clinical-a4 { margin: 14mm !important; }')
      expect(root.style.getPropertyValue('padding')).toBe('0px')
      expect(root.style.getPropertyPriority('padding')).toBe('important')
    })
    startPrint({ size: 'A4', kind: 'Discharge summary' }).run(root, () => {})
    expect(window.print).toHaveBeenCalledOnce()
    window.dispatchEvent(new Event('afterprint'))
    expect(document.querySelector('style[data-print-margins]')).toBeNull()
    expect(root.style.getPropertyValue('padding')).toBe('3mm')
  })

  it('closes the tab and prints the page itself when the PDF cannot be made', async () => {
    browser(SAFARI)
    const tab = fakeTab()
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    paperPdf.mockRejectedValue(new Error('no canvas'))
    const tell = vi.fn()
    startPrint({ size: 'A6', kind: 'Registration slip' }).run(paper(), () => {}, tell)
    await vi.waitFor(() => expect(print).toHaveBeenCalledOnce())
    // No longer in a tab of its own.
    expect(tell.mock.calls).toEqual([['page']])
    expect(tab.close).toHaveBeenCalled()
    expect(tab.location.replace).not.toHaveBeenCalled()
  })

  it('prints nothing when the PDF cannot be made and the page with the paper was left meanwhile: another page is open now', async () => {
    browser(SAFARI)
    const tab = fakeTab()
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    let failed: (reason: unknown) => void = () => {}
    paperPdf.mockReturnValue(new Promise((_made, fail) => { failed = fail }))
    const [root, done, tell] = [paper(), vi.fn(), vi.fn()]
    startPrint({ size: 'slip', kind: 'Receipt' }).run(root, done, tell)
    await vi.waitFor(() => expect(paperPdf).toHaveBeenCalled())
    root.remove()
    failed(new Error('no font'))
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
    expect([print.mock.calls.length, tell.mock.calls, tab.close.mock.calls.length]).toEqual([0, [['refused']], 1])
  })

  it('knows whether its tab was closed, and says so where that was while the PDF was made', async () => {
    browser(SAFARI)
    const tab = fakeTab()
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    let made: (blob: Blob) => void = () => {}
    paperPdf.mockReturnValue(new Promise(done => { made = done }))
    const job = startPrint({ size: 'A5', kind: 'Prescription' })
    expect(job.tabClosed?.()).toBe(false)
    const [done, tell] = [vi.fn(), vi.fn()]
    job.run(paper(), done, tell)
    tab.closed = true
    expect(job.tabClosed?.()).toBe(true)
    await vi.waitFor(() => expect(paperPdf).toHaveBeenCalled())
    made(new Blob(['%PDF-1.3'], { type: 'application/pdf' }))
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
    expect(tell.mock.calls).toEqual([['closed']])
    expect(tab.location.replace).not.toHaveBeenCalled()
  })

  it('tells at sign-out that nothing more may be printed', () => {
    const over = vi.fn()
    onPrintsClosed(over)
    closePrintTabs()
    expect(over).toHaveBeenCalledOnce()
  })

  it('cancels a print the paper never came for: its tab is closed and nothing prints, in Safari or Chrome', () => {
    browser(SAFARI)
    const tab = fakeTab()
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    const job = startPrint({ size: 'A4', kind: 'Discharge summary' })
    job.cancel()
    expect(tab.close).toHaveBeenCalledOnce()
    // A run after it makes no PDF.
    job.run(paper(), () => {})
    expect(paperPdf).not.toHaveBeenCalled()
    browser(CHROME)
    startPrint({ size: 'A4', kind: 'Discharge summary' }).cancel()
    expect(print).not.toHaveBeenCalled()
  })
})

describe('point-of-care slips', () => {
  it('prints the receipt for a receipt’s Print, and the Health ID slip for its own Print, never both', () => {
    document.body.innerHTML = `<main>
      <section data-receipt-print="" id="receipt"></section>
      <div id="panel"><button id="slip-print">Print slip</button><section data-receipt-print="health-id" id="slip"></section></div>
      <div id="actions"><button id="receipt-print">Print receipt</button></div>
    </main>`
    expect(receiptFor(document.getElementById('receipt-print'))?.id).toBe('receipt')
    expect(receiptFor(document.getElementById('slip-print'), 'health-id')?.id).toBe('slip')
    browser(CHROME)
    const chosen: string[] = []
    vi.spyOn(window, 'print').mockImplementation(() => {
      chosen.push(...[...document.querySelectorAll('[data-print-chosen]')].map(element => element.id))
    })
    printReceipt(document.getElementById('receipt-print'))
    window.dispatchEvent(new Event('afterprint'))
    printReceipt(document.getElementById('slip-print'), 'health-id')
    window.dispatchEvent(new Event('afterprint'))
    expect(chosen).toEqual(['receipt', 'slip'])
    expect(document.querySelectorAll('[data-print-chosen]')).toHaveLength(0)
  })

  it('prints a sale’s Medicine list for its own Print, and never as the receipt', () => {
    document.body.innerHTML = '<main><section data-receipt-print="medicine-list" id="list"></section><div><button id="print">Print list</button></div></main>'
    const button = document.getElementById('print')
    expect(receiptFor(button, 'medicine-list')?.id).toBe('list')
    expect(receiptFor(button)).toBeNull()
    expect(receiptFor(button, 'health-id')).toBeNull()
    browser(CHROME)
    let title = ''
    vi.spyOn(window, 'print').mockImplementation(() => { title = document.title })
    printReceipt(button, 'medicine-list')
    expect(title).toBe('Medicine list')
    expect(document.getElementById('list')!.hasAttribute('data-print-chosen')).toBe(true)
  })
})
