import { exifIsUpright, letters, xmpIsUpright } from './orientation'

/*
 * Whether a PNG page is KNOWN to stand as it was read. A PNG can carry a camera orientation just as a JPEG can (its eXIf
 * chunk), and browsers turn the picture by it (orientation.ts). So the page is drawn on only when every place an
 * orientation could be is read here and says none, or 1 (as stored). Anything that can't be read for certain counts as
 * not known.
 */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
/** The signature, then IHDR's length, type, width and height: all pngSize needs. */
export const PNG_HEAD_BYTES = 24

const u32 = (bytes: Uint8Array, at: number) => bytes[at]! * 0x1000000 + (bytes[at + 1]! << 16) + (bytes[at + 2]! << 8) + bytes[at + 3]!

/** The picture's size as stored, from its first bytes, or null when they are not a PNG's. */
export function pngSize(head: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (head.length < PNG_HEAD_BYTES || !SIGNATURE.every((byte, at) => head[at] === byte)) return null
  if (u32(head, 8) !== 13 || letters(head, 12, 16) !== 'IHDR') return null
  const width = u32(head, 16), height = u32(head, 20)
  return width > 0 && height > 0 ? { width, height } : null
}

/** Whether a text chunk rules out an orientation: some programs write one as XMP, or as a whole EXIF, in a text chunk. */
function textIsUpright(bytes: Uint8Array, type: string, from: number, to: number): boolean {
  const end = bytes.indexOf(0, from)
  if (end < 0 || end >= to) return true
  const keyword = letters(bytes, from, Math.min(end, from + 80)).toLowerCase()
  if (keyword.startsWith('raw profile type')) return /\b(iptc|icc|icm)\b/.test(keyword)
  if (!keyword.includes('xmp')) return true
  // Compressed XMP is not opened here, so what it says is not known.
  if (type === 'zTXt' || (type === 'iTXt' && bytes[end + 1] !== 0)) return false
  return xmpIsUpright(letters(bytes, end + 1, to))
}

/** Whether a whole PNG, read from its first byte to its IEND, is known to stand as stored. */
export function pngIsUpright(bytes: Uint8Array): boolean {
  if (!pngSize(bytes)) return false
  let at: number = SIGNATURE.length, before = '', data = false
  while (at + 12 <= bytes.length) {
    const type = letters(bytes, at + 4, at + 8)
    const from = at + 8, to = from + u32(bytes, at)
    if (to + 4 > bytes.length) return false
    if (type === 'IEND') return true
    // The picture data is in one run. An animation shows a frame of its own, which may not be the picture stored.
    if (type === 'acTL' || (type === 'IDAT' && data && before !== 'IDAT')) return false
    data ||= type === 'IDAT'
    before = type
    if (type === 'eXIf' && !exifIsUpright(bytes, from, to)) return false
    if ((type === 'tEXt' || type === 'zTXt' || type === 'iTXt') && !textIsUpright(bytes, type, from, to)) return false
    at = to + 4
  }
  return false
}

/**
 * Whether all the picture data of a PNG that is known to be upright is there and undamaged. A browser shows one with a part
 * missing as if it were whole, blank from there on. The data is unpacked and let go: its own checksum tells. False where
 * the browser can't unpack it.
 */
export async function pngIsWhole(bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    const inflate = new DecompressionStream('deflate')
    const into = inflate.writable.getWriter(), out = inflate.readable.getReader()
    const written = (async () => {
      for (let at: number = SIGNATURE.length; at + 12 <= bytes.length; at += 12 + u32(bytes, at)) {
        if (letters(bytes, at + 4, at + 8) === 'IDAT') await into.write(bytes.subarray(at + 8, at + 8 + u32(bytes, at)))
      }
      await into.close()
    })()
    const read = (async () => { while (!(await out.read()).done) { /* nothing is kept */ } })()
    await Promise.all([written, read])
    return true
  } catch { return false }
}
