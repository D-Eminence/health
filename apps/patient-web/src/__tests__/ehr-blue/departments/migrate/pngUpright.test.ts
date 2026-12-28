import { describe, expect, it } from 'vitest'
import { pngIsUpright, pngSize } from '../../../../ehr-blue/departments/migrate/pngUpright'
import { chunk, exif, exifIn, pngPage, text } from './pngPages'

/** Whether a PNG page is known to stand as it was read: its own camera orientation, wherever a program writes one. */
describe('a PNG page known to be upright', () => {
  const xmp = (body: string, compressed = 0) => chunk('iTXt', [...text('XML:com.adobe.xmp'), 0, compressed, 0, 0, 0, ...text(body)])

  it('is one with no orientation, or orientation 1, in either byte order', () => {
    expect(pngIsUpright(pngPage())).toBe(true)
    for (const order of ['II', 'MM'] as const) expect(pngIsUpright(pngPage(10, 10, { before: chunk('eXIf', exif(1, order)) }))).toBe(true)
  })

  it.each([2, 3, 4, 5, 6, 7, 8])('is not one its eXIf turns or mirrors (%i), before or after the picture data', orientation => {
    for (const order of ['II', 'MM'] as const) {
      const turned = chunk('eXIf', exif(orientation, order))
      expect(pngIsUpright(pngPage(10, 10, { before: turned }))).toBe(false)
      expect(pngIsUpright(pngPage(10, 10, { after: turned }))).toBe(false)
    }
  })

  it('is not one turned in another directory of its eXIf than the first', () => {
    const noted = (...parts: Parameters<typeof exifIn>) => pngIsUpright(pngPage(10, 10, { before: chunk('eXIf', exifIn(...parts)) }))
    expect(noted({ first: 1, exifDirectory: 1, next: 1 })).toBe(true)
    expect(noted({ exifDirectory: 3 })).toBe(false)
    expect(noted({ first: 1, next: 3 })).toBe(false)
  })

  it('is not one whose eXIf can’t be read for certain, or that is cut short', () => {
    for (const bad of [[], text('MM'), exif(1).slice(0, 12), exif(9), exif(0), text('Exif\0\0nonsense')]) {
      expect(pngIsUpright(pngPage(10, 10, { before: chunk('eXIf', bad) }))).toBe(false)
    }
    expect(pngIsUpright(pngPage().slice(0, -6))).toBe(false)
    expect(pngIsUpright(Uint8Array.from([0xff, 0xd8, 0xff]))).toBe(false)
  })

  it('reads an orientation written as XMP or as a profile in a text chunk, and is not known where it can’t be read', () => {
    expect(pngIsUpright(pngPage(10, 10, { before: xmp('<x tiff:Orientation="1"/>') }))).toBe(true)
    expect(pngIsUpright(pngPage(10, 10, { before: xmp('<tiff:Orientation>1</tiff:Orientation>') }))).toBe(true)
    expect(pngIsUpright(pngPage(10, 10, { before: xmp('<exif:UserComment>Screenshot</exif:UserComment>') }))).toBe(true)
    expect(pngIsUpright(pngPage(10, 10, { before: chunk('tEXt', [...text('Software'), 0, ...text('Orientation tool')]) }))).toBe(true)
    expect(pngIsUpright(pngPage(10, 10, { before: xmp('<x tiff:Orientation="6"/>') }))).toBe(false)
    expect(pngIsUpright(pngPage(10, 10, { before: xmp('<tiff:Orientation>8</tiff:Orientation>') }))).toBe(false)
    expect(pngIsUpright(pngPage(10, 10, { before: xmp('squeezed', 1) }))).toBe(false)
    expect(pngIsUpright(pngPage(10, 10, { before: chunk('zTXt', [...text('Raw profile type exif'), 0, 0, 1]) }))).toBe(false)
  })

  it('knows the size from the first bytes alone', () => {
    expect(pngSize(pngPage(1240, 1754).slice(0, 24))).toEqual({ width: 1240, height: 1754 })
    expect(pngSize(pngPage().slice(0, 23))).toBeNull()
    expect(pngSize(Uint8Array.from(text('%PDF-1.7 and then some more')))).toBeNull()
  })
})
