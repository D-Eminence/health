import { describe, expect, it, vi } from 'vitest'
import { AREA_MAX_HEIGHT, AREA_MAX_WIDTH, areaCrop, linkIsDrawable, linkIsPdf, linkMediaType, pageHref } from '../../../../ehr-blue/departments/migrate/pageArea'
import { itemHandwritten, parseBox, parsePaperReading, type PaperReading } from '../../../../ehr-blue/departments/migrate/paperReading'
import { handwrittenPage, paperReading } from './paperReadingPayload'

vi.mock('../../../../staff/api', () => ({ staffApi: {} }))
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test' }) }))

/** The page area beside each item: the link's type, the part of the picture drawn, and what the reading says. Fictional data. */

const link = (type?: string) => new URL(`https://documents.example.test/scan?X-Amz-Signature=abc${type ? `&response-content-type=${encodeURIComponent(type)}` : ''}`)

describe('the link to the page', () => {
  it('knows a PDF by the type the signer set, and nothing else', () => {
    expect(linkMediaType(link('application/pdf'))).toBe('application/pdf')
    expect(linkIsPdf(link('application/pdf'))).toBe(true)
    expect(linkIsPdf(new URL('https://documents.example.test/scan?Response-Content-Type=APPLICATION%2FPDF'))).toBe(true)
    expect(linkIsPdf(link('image/png'))).toBe(false)
    expect(linkIsPdf(link())).toBe(false)
    expect(linkMediaType(link())).toBe('')
  })

  it('may draw areas from a PNG or JPEG, whose own bytes then say whether it is turned; anything else is opened', () => {
    expect(linkIsDrawable(link('image/png'))).toBe(true)
    expect(linkIsDrawable(link('IMAGE/PNG'))).toBe(true)
    expect(linkIsDrawable(link('image/jpeg'))).toBe(true)
    for (const type of ['image/tiff', 'application/pdf', undefined]) expect(linkIsDrawable(link(type))).toBe(false)
  })

  it('opens a PDF at its page, and anything else as it is', () => {
    expect(pageHref(link('application/pdf'), 3)).toBe(`${link('application/pdf').href}#page=3`)
    expect(pageHref(link('image/jpeg'), 3)).toBe(link('image/jpeg').href)
  })
})

describe('areaCrop', () => {
  it('takes the area with a margin around it, and outlines the area itself', () => {
    const crop = areaCrop({ left: 0.2, top: 0.5, width: 0.4, height: 0.02 }, 1000, 2000)!
    // 3% of the width each side; 60% of the line's height (40 px) or 1% of the page (20 px) above and below.
    expect(crop).toMatchObject({ sx: 170, sy: 976, sw: 460, sh: 88 })
    expect(crop.outline).toEqual({ x: 30, y: 24, w: 400, h: 40 })
    expect([crop.width, crop.height]).toEqual([460, 88])
  })

  it('stays inside the picture at its edges', () => {
    const crop = areaCrop({ left: 0, top: 0, width: 1, height: 0.1 }, 800, 600)!
    expect([crop.sx, crop.sy, crop.sw]).toEqual([0, 0, 800])
    expect(crop.sy + crop.sh).toBeLessThanOrEqual(600)
  })

  it('scales a large area down to fit, its shape kept', () => {
    const crop = areaCrop({ left: 0, top: 0, width: 1, height: 1 }, 4000, 3000)!
    expect(crop.width).toBeLessThanOrEqual(AREA_MAX_WIDTH)
    expect(crop.height).toBeLessThanOrEqual(AREA_MAX_HEIGHT)
    expect(crop.width / crop.height).toBeCloseTo(4000 / 3000, 1)
  })

  it('draws nothing for a picture or area with no size', () => {
    expect(areaCrop({ left: 0.1, top: 0.1, width: 0.5, height: 0.05 }, 0, 100)).toBeNull()
    expect(areaCrop({ left: 0.1, top: 0.1, width: 0.0001, height: 0.05 }, 1000, 1000)).toBeNull()
  })
})

describe('where an item is on its page', () => {
  it('keeps each item’s area and lines, and each page’s lines', () => {
    const reading = parsePaperReading(paperReading()) as PaperReading
    expect(reading.items[0]).toMatchObject({ box: { left: 0.1, top: 0.1, width: 0.5, height: 0.05 }, lineIds: ['p1-l3'] })
    expect(reading.pages[0]!.lines[2]).toEqual({ id: 'p1-l3', box: { left: 0.1, top: 0.1, width: 0.5, height: 0.05 }, handwritten: false })
    expect(reading.turnedPages).toEqual([])
  })

  it('takes only a whole area inside the page; anything else is none, and the reading is still read', () => {
    expect(parseBox({ left: 0, top: 0, width: 1, height: 1 })).toEqual({ left: 0, top: 0, width: 1, height: 1 })
    for (const box of [null, {}, { left: -0.1, top: 0, width: 0.5, height: 0.1 }, { left: 0.6, top: 0, width: 0.5, height: 0.1 },
      { left: 0, top: 0, width: 0, height: 0.1 }, { left: '0', top: 0, width: 0.5, height: 0.1 }, { left: Number.NaN, top: 0, width: 0.5, height: 0.1 }]) {
      expect(parseBox(box)).toBeNull()
    }
    const payload = paperReading()
    payload.items = payload.items.map((item, at) => at === 0 ? { ...item, box: { left: 2, top: 0, width: 1, height: 1 }, lineIds: 'p1-l3' } : item) as typeof payload.items
    const reading = parsePaperReading(payload) as PaperReading
    expect(reading.items).toHaveLength(7)
    expect(reading.items[0]).toMatchObject({ box: null, lineIds: [] })
  })

  it('takes the whole page as no position: it is what the worker sends when it could not place an item', () => {
    const payload = paperReading()
    payload.items = payload.items.map((item, at) => at === 0 ? { ...item, box: { left: 0, top: 0, width: 1, height: 1 } } : item) as typeof payload.items
    const reading = parsePaperReading(payload) as PaperReading
    expect(reading.items[0]).toMatchObject({ box: null, lineIds: ['p1-l3'] })
    expect(reading.items[1]!.box).not.toBeNull()
  })

  it('says an item was handwritten when a line it was read from is', () => {
    const handwritten = parsePaperReading(handwrittenPage()) as PaperReading
    expect(itemHandwritten(handwritten, handwritten.items[0]!)).toBe(true)
    const typed = parsePaperReading(paperReading()) as PaperReading
    expect(typed.items.map(item => itemHandwritten(typed, item))).toEqual(typed.items.map(() => false))
    // Only the lines it cites, on its own page, count.
    expect(itemHandwritten(handwritten, { page: 2, lineIds: ['p1-l2'] })).toBe(false)
    expect(itemHandwritten(handwritten, { page: 1, lineIds: [] })).toBe(false)
  })

  it('knows the pages whose picture was found turned by its camera setting', () => {
    const payload = paperReading()
    const reading = parsePaperReading({ ...payload, reading: { ...payload.reading, imageRereadSkipped: [
      { page: 1, reason: 'image_orientation_unsupported' }, { page: 2, reason: 'image_reread_off' }] } }) as PaperReading
    expect(reading.turnedPages).toEqual([1])
  })
})
