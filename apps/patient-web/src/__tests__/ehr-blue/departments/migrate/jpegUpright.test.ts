import { describe, expect, it } from 'vitest'
import { jpegReader } from '../../../../ehr-blue/departments/migrate/jpegUpright'
import { END, app1, exifSegment, frame, jpegPage, longerXmp, scan, segment, turnedBy, xmpSegment, type JpegParts } from './jpegPages'
import { exif, exifIn, exifThenData, text } from './pngPages'

/** What is known of a JPEG: its size before its picture data, then, once whole, whether it stands as it was stored. */
function read(bytes: Uint8Array) {
  const reader = jpegReader()
  const head = reader.head(bytes)
  return head && head !== 'more' && reader.rest(bytes) ? head : null
}
const upright = (parts: JpegParts = {}) => read(jpegPage(parts)) !== null
const SIZE = { width: 1000, height: 1400 }
const NAME = 'ABCDEF0123456789ABCDEF0123456789'

describe('a JPEG page known to be upright', () => {
  it('is one with no EXIF, with an EXIF that names no orientation, or with orientation 1 in either byte order', () => {
    expect(read(jpegPage())).toEqual(SIZE)
    // The same EXIF with its one entry another tag (0x0110) instead of the orientation.
    expect(upright({ before: exifSegment(exif(6).map((byte, at) => at === 11 ? 0x10 : byte)) })).toBe(true)
    for (const order of ['II', 'MM'] as const) expect(read(jpegPage({ before: turnedBy(1, order) }))).toEqual(SIZE)
    expect(upright({ before: [...turnedBy(1), ...turnedBy(1, 'II')] })).toBe(true)
  })

  it.each([2, 3, 4, 5, 6, 7, 8])('is not one an EXIF turns or mirrors (%i), and that is known before the picture data', orientation => {
    for (const order of ['II', 'MM'] as const) {
      const turned = turnedBy(orientation, order)
      expect(jpegReader().head(jpegPage({ before: turned }))).toBeNull()
      expect(jpegReader().head(jpegPage({ late: turned }))).toBeNull()
      // Another EXIF that says 1 doesn't settle it, whichever comes first.
      expect(upright({ before: [...turnedBy(1), ...turned] })).toBe(false)
      expect(upright({ before: [...turned, ...turnedBy(1)] })).toBe(false)
      // Between the scans of a progressive picture: found once it is whole.
      expect(upright({ after: [...turned, ...scan] })).toBe(false)
    }
  })

  it('is not one turned in any other directory of its EXIF: the one browsers follow by 0x8769, or the next in the chain', () => {
    const noted = (...parts: Parameters<typeof exifIn>) => upright({ before: exifSegment(exifIn(...parts)) })
    for (const order of ['II', 'MM'] as const) {
      // As cameras write it: other directories that name no orientation, or 1.
      for (const other of [null, 1]) {
        expect(noted({ first: 1, exifDirectory: other }, order)).toBe(true)
        expect(noted({ first: null, exifDirectory: other, next: other }, order)).toBe(true)
      }
      for (const orientation of [0, 2, 3, 4, 5, 6, 7, 8, 9]) {
        for (const first of [null, 1]) {
          expect(noted({ first, exifDirectory: orientation }, order)).toBe(false)
          expect(noted({ first, next: orientation }, order)).toBe(false)
          expect(noted({ first, exifDirectory: 1, next: orientation }, order)).toBe(false)
        }
      }
    }
    // In the first directory (big-endian): its one entry's kind and count at 12 to 17, its value at 18, the next one's place at 22.
    const pointing = exifIn({ exifDirectory: 1 }), change = (at: number, value: number) => pointing.map((byte, index) => index === at ? value : byte)
    expect(upright({ before: exifSegment(pointing) })).toBe(true)
    // A directory that is not where it is said to be, runs past the end, or is pointed to in another way.
    for (const bad of [change(20, 0xff), change(21, 0), change(21, 60), change(13, 3), change(17, 2), change(25, 200), pointing.slice(0, -6)]) {
      expect(upright({ before: exifSegment(bad) })).toBe(false)
    }
    // Directories that lead round to themselves end, and a long chain of them is not read to its end.
    expect(upright({ before: exifSegment(change(25, 8)) })).toBe(true)
    const chain = [...text('MM'), 0, 42, 0, 0, 0, 8, ...Array.from({ length: 20 }, (_, at) => [0, 0, 0, 0, 0, at === 19 ? 0 : 8 + 6 * (at + 1)]).flat()]
    expect(upright({ before: exifSegment(chain) })).toBe(false)
  })

  it('is one when other data follows its Exif directory at once, as some programs write it', () => {
    expect(upright({ before: exifSegment(exifThenData(1)) })).toBe(true)
    expect(upright({ before: exifSegment(exifIn({ first: 1, exifDirectory: 1 }).slice(0, -4)) })).toBe(true)
    expect(upright({ before: exifSegment(exifThenData(6)) })).toBe(false)
  })

  it('is not one whose EXIF is cut short, malformed or not a plain orientation', () => {
    const cutInTheFile = jpegPage({ before: turnedBy(1) }).slice(0, 40)
    expect(jpegReader().head(cutInTheFile)).toBe('more')
    for (const bad of [[], text('MM'), exif(1).slice(0, 12), exif(1).slice(0, 20), exif(0), exif(9), text('nonsense, not a TIFF'),
      exif(1).map((byte, at) => at === 7 ? 200 : byte), exif(1).map((byte, at) => at === 13 ? 4 : byte), exif(1).map((byte, at) => at === 17 ? 2 : byte)]) {
      expect(upright({ before: exifSegment(bad) })).toBe(false)
    }
    // Notes that open as nothing known: another fill byte after "Exif", or a program's own.
    expect(upright({ before: app1([...text('Exif'), 0, 0xff, ...exif(6)]) })).toBe(false)
    expect(upright({ before: app1(text('Another program’s notes')) })).toBe(false)
    expect(upright({ before: app1([]) })).toBe(false)
  })

  it('reads an orientation written as XMP, in one segment or a longer one in portions', () => {
    expect(upright({ before: xmpSegment('<x tiff:Orientation="1"/>') })).toBe(true)
    expect(upright({ before: xmpSegment('<tiff:Orientation>1</tiff:Orientation>') })).toBe(true)
    expect(upright({ before: xmpSegment('<x xmp:CreatorTool="Fictional"/>') })).toBe(true)
    for (const turned of ['<x tiff:Orientation="6"/>', '<tiff:Orientation>8</tiff:Orientation>', '<x t:Orientation="3"/>',
      '<x tiff:Orientation="1" tiff:Orientation="6"/>', '<x tiff:Orientation="&#54;"/>', [...'tiff:Orientation="6"'].join('\0')]) {
      expect(upright({ before: xmpSegment(turned) })).toBe(false)
      expect(upright({ before: [...turnedBy(1), ...xmpSegment(turned)] })).toBe(false)
    }
    const main = xmpSegment(`<x xmpNote:HasExtendedXMP="${NAME}"/>`)
    const longer = (body: string, cut: number, length = body.length) =>
      [longerXmp(NAME, length, 0, body.slice(0, cut)), longerXmp(NAME, length, cut, body.slice(cut))] as const
    const [first, second] = longer('<x tiff:Orientation="1"/>', 11)
    expect(upright({ before: [...main, ...first, ...second] })).toBe(true)
    expect(upright({ before: [...main, ...second, ...first] })).toBe(true)
    // Its name cut in two between the portions is still found.
    const [turnedFirst, turnedSecond] = longer('<x tiff:Orientation="6"/>', 11)
    expect(upright({ before: [...main, ...turnedFirst, ...turnedSecond] })).toBe(false)
    expect(upright({ before: [...turnedFirst, ...turnedSecond] })).toBe(false)
    // A portion missing, given twice, of another whole's length, or the whole promised and not there.
    const OTHER = NAME.replaceAll('A', 'B')
    for (const parts of [[main], [main, first], [main, second], [main, first, first, second], [main, first, longerXmp(NAME, 99, 11, 'x')],
      [main, longerXmp(OTHER, 1, 0, 'x')], [xmpSegment('<x xmpNote:HasExtendedXMP="soon"/>')], [app1([...text('http://ns.adobe.com/xmp/extension/'), 0, 1, 2])]]) {
      expect(upright({ before: parts.flat() })).toBe(false)
    }
  })

  it('is not one whose Photoshop block holds another EXIF or XMP, which is not opened; a caption there is fine', () => {
    const block = (resource: number) => segment(0xed, [...text('Photoshop 3.0'), 0, ...text('8BIM'), 0x04, resource, 0, 0, 0, 0, 0, 0])
    expect(upright({ before: block(0x04) })).toBe(true)
    for (const resource of [0x22, 0x23, 0x24]) expect(upright({ before: block(resource) })).toBe(false)
  })

  it('finds the size after more than 64 KB of other segments, asking for more until it is there', () => {
    const large = segment(0xe2, Array<number>(65_000).fill(0x20))
    const page = jpegPage({ width: 3024, height: 4032, before: [...turnedBy(1), ...large, ...large, ...large] })
    const reader = jpegReader()
    const answers: unknown[] = []
    for (let arrived = 4; arrived < page.length; arrived += 4_096) {
      const head = reader.head(page.slice(0, arrived))
      answers.push(head)
      if (head !== 'more') break
    }
    expect(answers.length).toBeGreaterThan(45)
    expect(new Set(answers.slice(0, -1))).toEqual(new Set(['more']))
    const known = answers.at(-1) === 'more' ? reader.head(page) : answers.at(-1)
    expect(known).toEqual({ width: 3024, height: 4032 })
    expect(reader.rest(page)).toBe(true)
  })

  it('reads a progressive picture (SOF2) through all its scans, and what follows its end is not its own', () => {
    expect(read(jpegPage({ frames: frame(1000, 1400, 0xc2), after: [...segment(0xc4, [0, ...Array<number>(16).fill(0)]), ...scan, 0xff, ...scan] }))).toEqual(SIZE)
    // Phones put a second picture, or notes of their own, after the end marker.
    expect(upright({ end: [...END, ...jpegPage({ before: turnedBy(6) }), 1, 2, 3] })).toBe(true)
  })

  it('is not one with no size, two, one given later, or of a kind browsers don’t show', () => {
    for (const frames of [[], [...frame(1000, 1400), ...frame(1400, 1000)], [...frame(1000, 1400), ...frame(1000, 1400)], frame(1000, 0), frame(0, 1400),
      frame(1000, 1400, 0xc3), frame(1000, 1400, 0xc9), segment(0xc0, [8, 5, 0x78, 3, 0xe8, 3, 1]), segment(0xc0, [12, 5, 0x78, 3, 0xe8, 1, 1, 0x11, 0])]) {
      expect(jpegReader().head(jpegPage({ frames }))).toBeNull()
    }
    expect(upright({ after: [...frame(1400, 1000), ...scan] })).toBe(false)
    expect(upright({ after: segment(0xdc, [5, 0x78]) })).toBe(false)
  })

  it('is not one cut short, with something between its segments, or not a JPEG at all', () => {
    expect(upright({ end: [] })).toBe(false)
    expect(upright({ end: [0xff] })).toBe(false)
    expect(upright({ before: [0, 0] })).toBe(false)
    expect(upright({ before: [0xff, 0xe2, 0, 1] })).toBe(false)
    for (const other of [text('%PDF-1.7 and more'), [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10], [0xff, 0xff, 0xd8, 0xff]]) {
      expect(jpegReader().head(Uint8Array.from(other))).toBeNull()
    }
    expect(jpegReader().rest(jpegPage())).toBe(false)
  })

  it('reads a page the same however its bytes arrive', () => {
    for (const page of [jpegPage({ before: [...turnedBy(1, 'II'), ...xmpSegment('<x tiff:Orientation="1"/>')] }), jpegPage({ before: turnedBy(8) })]) {
      const reader = jpegReader()
      let head: ReturnType<typeof reader.head> = 'more'
      for (let arrived = 0; arrived <= page.length && head === 'more'; arrived += 1) head = reader.head(page.slice(0, arrived))
      expect(head).toEqual(jpegReader().head(page))
    }
  })

  it('never throws, never loops, and never knows a turned page to be upright, whatever its bytes', () => {
    // The same made-up damage every run.
    let seed = 20_261_228
    const random = (below: number) => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return Math.floor((seed / 2 ** 32) * below) }
    const longer = '<x tiff:Orientation="1"/>'
    const pages = [jpegPage({ before: turnedBy(1) }), jpegPage({ before: turnedBy(1, 'II'), frames: frame(1000, 1400, 0xc2), after: scan }),
      jpegPage({ before: [...xmpSegment(`<x xmpNote:HasExtendedXMP="${NAME}"/>`), ...longerXmp(NAME, longer.length, 0, longer.slice(0, 9)), ...longerXmp(NAME, longer.length, 9, longer.slice(9))] })]
    for (let round = 0; round < 6_000; round += 1) {
      const bytes = pages[round % pages.length]!.slice()
      for (let change = random(6); change >= 0; change -= 1) bytes[random(bytes.length)] = [0, 0xff, 0xd8, 0xd9, 0xda, 0xe1, random(256)][random(7)]!
      const cut = bytes.slice(0, random(3) === 0 ? random(bytes.length) : bytes.length)
      expect(() => read(cut)).not.toThrow()
    }
    for (let round = 0; round < 2_000; round += 1) {
      const noise = Uint8Array.from({ length: random(400) }, () => random(3) === 0 ? 0xff : random(256))
      if (noise.length > 1) noise.set([0xff, 0xd8])
      expect(() => read(noise)).not.toThrow()
    }
    // Damage anywhere outside the notes leaves a turned page turned.
    const turned = jpegPage({ before: turnedBy(6) }), notesFrom = 20, notesTo = 20 + turnedBy(6).length
    for (let at = 0; at < turned.length; at += 1) {
      if (at >= notesFrom && at < notesTo) continue
      for (const value of [0, 1, 0xff, 0xd9]) { const bytes = turned.slice(); bytes[at] = value; expect(read(bytes)).toBeNull() }
    }
  })

  it('reads millions of bytes of the worst kind in one pass', () => {
    const worst = new Uint8Array(8_000_000).fill(0xff)
    worst.set(jpegPage({ end: [] }))
    const segments = Uint8Array.from([0xff, 0xd8, ...Array.from({ length: 200_000 }, () => [0xff, 0xfe, 0, 2]).flat()])
    const started = performance.now()
    expect(read(worst)).toBeNull()
    const reader = jpegReader()
    for (let arrived = 65_536; arrived < segments.length; arrived += 65_536) expect(reader.head(segments.subarray(0, arrived))).toBe('more')
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})
