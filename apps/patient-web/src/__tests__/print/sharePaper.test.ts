import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * Sharing a paper from this device (sharePaper.ts): the PDF is made here and given to the device's own share list, or saved
 * where the device can't share a file. Nothing is sent by Health ID. Fictional data only.
 */

const paperPdf = vi.fn<(root: Element, options: { size: string; title: string }) => Promise<Blob>>(async () => new Blob(['%PDF-'], { type: 'application/pdf' }))
vi.mock('../../print/paperPdf', () => ({ paperPdf: (root: Element, options: { size: string; title: string }) => paperPdf(root, options) }))

const { canSharePdf, paperFile, shareFile } = await import('../../print/sharePaper')
const { SLIP_PAPER } = await import('../../print/printPaper')

const file = () => new File(['%PDF-'], 'Medicine list B-000600.pdf', { type: 'application/pdf' })
/** A browser with a share list, as it answers; `files`: whether it takes a PDF. */
function device(share?: () => Promise<void>, files: () => boolean = () => true) {
  const spy = vi.fn(share)
  if (share) Object.defineProperty(navigator, 'share', { configurable: true, value: spy })
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: files })
  return spy
}
const fails = (name: string) => () => Promise.reject(new DOMException('', name))

/** The names of the files the browser was given to save, and the addresses let go of. */
let saves: string[] = []
const letGo = vi.fn()
beforeEach(() => {
  saves = []
  vi.useFakeTimers()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:demo', revokeObjectURL: letGo }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saves.push(this.download) })
})
afterEach(() => {
  for (const name of ['share', 'canShare']) Reflect.deleteProperty(navigator, name)
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); letGo.mockClear()
})

describe('whether this browser can share a PDF', () => {
  it('only where it has a share list and says that it takes the file', () => {
    expect(canSharePdf()).toBe(false)
    device(async () => {}, () => false)
    expect(canSharePdf()).toBe(false)
    device(async () => {}, () => { throw new TypeError('no') })
    expect(canSharePdf()).toBe(false)
    device(async () => {})
    expect(canSharePdf()).toBe(true)
  })
})

describe('the file', () => {
  it('is the paper as a PDF made here, titled with the pharmacy and what it is', async () => {
    const root = document.createElement('section')
    root.innerHTML = '<div data-print-header=""><p class="hid-ehr-print-header-facility">Demo Pharmacy</p></div><p>Demozole 500 mg</p>'
    const made = await paperFile(root, SLIP_PAPER['medicine-list'], 'Medicine list B-000600.pdf')
    expect([made.name, made.type]).toEqual(['Medicine list B-000600.pdf', 'application/pdf'])
    expect(paperPdf).toHaveBeenCalledWith(root, { size: 'slip', title: 'Demo Pharmacy · Medicine list' })
  })
})

describe('sharing it', () => {
  it('gives the file, and nothing else, to the device’s own list', async () => {
    const share = device(async () => {})
    const pdf = file()
    expect(await shareFile(pdf, false)).toBe('shared')
    expect(share).toHaveBeenCalledExactlyOnceWith({ files: [pdf] })
    expect(saves).toEqual([])
  })

  it.each([
    ['closed with nothing picked', 'AbortError', false, 'closed'],
    ['pressed while it is open already', 'InvalidStateError', false, 'open'],
    ['too long after the press, as the PDF took a while', 'NotAllowedError', false, 'press-again'],
  ] as const)('%s: nothing is saved instead', async (_how, name, justPressed, outcome) => {
    device(fails(name))
    expect(await shareFile(file(), justPressed)).toBe(outcome)
    expect(saves).toEqual([])
  })

  it.each([
    ['refused straight after a press, which another press would not change', fails('NotAllowedError')],
    ['refused for the file itself', fails('DataError')],
  ])('%s: saved on the device', async (_how, share) => {
    device(share)
    expect(await shareFile(file(), true)).toBe('saved')
    expect(saves).toEqual(['Medicine list B-000600.pdf'])
  })

  it('saved where the device can’t share a file, and kept a minute for a phone that asks first', async () => {
    expect(await shareFile(file(), false)).toBe('saved')
    expect(saves).toEqual(['Medicine list B-000600.pdf'])
    vi.advanceTimersByTime(59_000)
    expect(letGo).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(letGo).toHaveBeenCalledExactlyOnceWith('blob:demo')
  })
})
