import { exifIsUpright, letters, xmpIsUpright } from './orientation'

/*
 * Whether a JPEG page is KNOWN to stand as it was read, by the same standard as a PNG (pngUpright.ts). Most phone pages
 * are JPEGs, and a phone held upright often stores the picture on its side with an EXIF orientation that the browser
 * turns it by. So a JPEG is drawn on only when all of it is read here, marker by marker to its end, and every EXIF and
 * XMP in it says no orientation, or 1 (as stored). Anything cut short, out of place or not read for certain counts as
 * not known. Nothing is decoded.
 *
 * What comes after the picture's end marker is not its own (phones put a second picture or their own notes there), so it
 * is not read. The orientation of the small preview inside an EXIF is the preview's, not the page's, and turns nothing.
 */

const SOI = 0xd8, EOI = 0xd9, SOS = 0xda, APP1 = 0xe1, APP13 = 0xed
/** The frames browsers show: baseline, extended and progressive. */
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xc2
/** The other segments such a JPEG is made of: DHT, SOS, DQT, DRI, APP0 to APP15 and a comment. */
const isPart = (marker: number) => marker === 0xc4 || marker === SOS || marker === 0xdb || marker === 0xdd
  || (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe

const EXIF = 'Exif\0\0'
const XMP = 'http://ns.adobe.com/xap/1.0/\0'
const MORE_XMP = 'http://ns.adobe.com/xmp/extension/\0'
/** After MORE_XMP: which XMP it belongs to (32 letters), the whole's length, and where in it this portion starts. */
const MORE_XMP_HEAD = 32 + 4 + 4

/** Photoshop's resources that hold an EXIF (two) or an XMP, as they open in its block. */
const PHOTOSHOP_NOTES = ['8BIM\x04\x22', '8BIM\x04\x23', '8BIM\x04\x24']

/** A JPEG says how large it is before its picture data. The fewest bytes worth asking. */
export const JPEG_HEAD_BYTES = 4

export interface PictureSize { readonly width: number; readonly height: number }

/** One JPEG, read once from its first byte to its last. Each call is given all the bytes that have arrived so far. */
export interface JpegReader {
  /**
   * The size as stored, once everything before the picture data has arrived and says the picture is upright; 'more'
   * until then; null when it is not a JPEG, or isn't known to be upright. A camera's notes come first, so a turned
   * picture is known here, and the rest of it need not be read.
   */
  readonly head: (bytes: Uint8Array) => PictureSize | 'more' | null
  /** After head has given the size: whether the whole file, to its end marker, is known to stand as stored. */
  readonly rest: (bytes: Uint8Array) => boolean
}

const u16 = (bytes: Uint8Array, at: number) => (bytes[at]! << 8) + bytes[at + 1]!
const u32 = (bytes: Uint8Array, at: number) => u16(bytes, at) * 0x10000 + u16(bytes, at + 2)
const opens = (bytes: Uint8Array, from: number, to: number, name: string) =>
  to - from >= name.length && letters(bytes, from, from + name.length) === name
const plain = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)

/** A part of a longer XMP: where it starts in it, and the bytes of the file that hold it. */
interface Portion { readonly start: number; readonly from: number; readonly to: number }

export function jpegReader(): JpegReader {
  let at = 0
  let size: PictureSize | null = null
  /** Longer XMPs, each written in portions over several segments, by the letters that name it. */
  const longer = new Map<string, { readonly length: number; readonly portions: Portion[] }>()
  /** The longer XMPs that an XMP says it goes on in, which must then be here. */
  const promised = new Set<string>()

  function frame(bytes: Uint8Array, from: number, to: number): boolean {
    // One frame only, eight bits deep, of one to four colours, as long as it says.
    if (size || to - from < 6 || bytes[from] !== 8) return false
    const colours = bytes[from + 5]!
    if (colours < 1 || colours > 4 || to - from !== 6 + 3 * colours) return false
    const height = u16(bytes, from + 1), width = u16(bytes, from + 3)
    // A height of 0 is given after the picture data instead: not read here.
    if (width === 0 || height === 0) return false
    size = { width, height }
    return true
  }

  function notes(bytes: Uint8Array, from: number, to: number): boolean {
    if (opens(bytes, from, to, EXIF)) return exifIsUpright(bytes, from + EXIF.length, to)
    if (opens(bytes, from, to, XMP)) {
      const text = plain(bytes.subarray(from + XMP.length, to))
      // A JPEG's XMP is UTF-8. A zero byte means it isn't, and an orientation could go unseen.
      if (text.includes('\0')) return false
      if (text.includes('HasExtendedXMP')) {
        const name = /HasExtendedXMP(?:\s*=\s*["']|>\s*)([0-9A-Fa-f]{32})/.exec(text)?.[1]
        if (!name) return false
        promised.add(name)
      }
      return xmpIsUpright(text)
    }
    if (opens(bytes, from, to, MORE_XMP)) {
      const head = from + MORE_XMP.length
      if (to - head < MORE_XMP_HEAD) return false
      const name = letters(bytes, head, head + 32), length = u32(bytes, head + 32)
      const whole = longer.get(name) ?? { length, portions: [] }
      if (whole.length !== length) return false
      whole.portions.push({ start: u32(bytes, head + 36), from: head + MORE_XMP_HEAD, to })
      longer.set(name, whole)
      return true
    }
    return false
  }

  /** Whether each longer XMP is here in full, once, and upright. Read whole: a name may be cut in two between portions. */
  function longerUpright(bytes: Uint8Array): boolean {
    for (const name of promised) if (!longer.has(name)) return false
    for (const { length, portions } of longer.values()) {
      const inOrder = [...portions].sort((one, other) => one.start - other.start)
      let next = 0
      for (const portion of inOrder) {
        if (portion.start !== next) return false
        next += portion.to - portion.from
      }
      if (next !== length) return false
      const text = inOrder.map(portion => plain(bytes.subarray(portion.from, portion.to))).join('')
      if (text.includes('\0') || !xmpIsUpright(text)) return false
    }
    return true
  }

  function segmentKnown(marker: number, bytes: Uint8Array, from: number, to: number): boolean {
    if (isFrame(marker)) return frame(bytes, from, to)
    if (marker === APP1) return notes(bytes, from, to)
    // Photoshop's own block can hold a second EXIF or XMP (PHOTOSHOP_NOTES), which is not opened here.
    if (marker !== APP13) return true
    const block = plain(bytes.subarray(from, to))
    return !PHOTOSHOP_NOTES.some(resource => block.includes(resource))
  }

  /** Reads segments up to the next picture data ('scan') or the end marker ('end'); 'more' when the bytes run out first. */
  function segments(bytes: Uint8Array): 'scan' | 'end' | 'more' | null {
    for (;;) {
      if (at + 2 > bytes.length) return 'more'
      if (bytes[at] !== 0xff) return null
      const marker = bytes[at + 1]!
      if (at === 0) {
        if (marker !== SOI) return null
        at = 2
        continue
      }
      // Any number of 0xff may come before a marker.
      if (marker === 0xff) { at += 1; continue }
      if (marker === EOI) return 'end'
      if (!isFrame(marker) && !isPart(marker)) return null
      if (at + 4 > bytes.length) return 'more'
      const length = u16(bytes, at + 2)
      const from = at + 4, to = at + 2 + length
      if (length < 2) return null
      if (to > bytes.length) return 'more'
      if (!segmentKnown(marker, bytes, from, to)) return null
      at = to
      if (marker === SOS) return 'scan'
    }
  }

  return {
    head(bytes) {
      const reached = segments(bytes)
      if (reached === 'more') return 'more'
      return reached === 'scan' && longerUpright(bytes) ? size : null
    },
    rest(bytes) {
      if (!size) return false
      for (;;) {
        // Picture data runs to the next marker: 0xff before a 0, or a restart marker, is part of it.
        at = bytes.indexOf(0xff, at)
        if (at < 0) return false
        const next = bytes[at + 1]
        if (next === 0 || (next !== undefined && next >= 0xd0 && next <= 0xd7)) { at += 2; continue }
        const reached = segments(bytes)
        if (reached === 'end') return longerUpright(bytes)
        if (reached !== 'scan') return false
      }
    },
  }
}
