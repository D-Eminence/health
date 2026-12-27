/*
 * Whether a PNG page is KNOWN to stand as it was read. A PNG can carry a camera orientation just as a JPEG can (its eXIf
 * chunk), and browsers turn the picture by it, while the reading's areas were measured on the picture as stored
 * (hid-system ocr-worker page-image.ts): an area drawn on a turned page lands on another line. So the page is drawn on
 * only when every place an orientation could be is read here and says none, or 1 (as stored). Anything that can't be
 * read for certain counts as not known.
 */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
/** The signature, then IHDR's length, type, width and height: all pngSize needs. */
export const PNG_HEAD_BYTES = 24

const u32 = (bytes: Uint8Array, at: number) => bytes[at]! * 0x1000000 + (bytes[at + 1]! << 16) + (bytes[at + 2]! << 8) + bytes[at + 3]!
const letters = (bytes: Uint8Array, from: number, to: number) => {
  let out = ''
  for (let at = from; at < to; at += 1) out += String.fromCharCode(bytes[at]!)
  return out
}

/** The picture's size as stored, from its first bytes, or null when they are not a PNG's. */
export function pngSize(head: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (head.length < PNG_HEAD_BYTES || !SIGNATURE.every((byte, at) => head[at] === byte)) return null
  if (u32(head, 8) !== 13 || letters(head, 12, 16) !== 'IHDR') return null
  const width = u32(head, 16), height = u32(head, 20)
  return width > 0 && height > 0 ? { width, height } : null
}

const ORIENTATION_TAG = 0x0112
const SHORT = 3

/** Whether the EXIF (a TIFF) from `from` up to `to` says no orientation, or 1. False when it can't be read for certain. */
function exifIsUpright(bytes: Uint8Array, from: number, to: number): boolean {
  const size = to - from
  if (size < 8) return false
  const order = letters(bytes, from, from + 2)
  if (order !== 'II' && order !== 'MM') return false
  const view = new DataView(bytes.buffer, bytes.byteOffset + from, size)
  const little = order === 'II'
  if (view.getUint16(2, little) !== 42) return false
  const first = view.getUint32(4, little)
  if (first < 8 || first + 2 > size) return false
  const count = view.getUint16(first, little)
  if (first + 2 + 12 * count > size) return false
  for (let index = 0; index < count; index += 1) {
    const entry = first + 2 + 12 * index
    if (view.getUint16(entry, little) !== ORIENTATION_TAG) continue
    if (view.getUint16(entry + 2, little) !== SHORT || view.getUint32(entry + 4, little) !== 1 || view.getUint16(entry + 8, little) !== 1) return false
  }
  return true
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
  const text = letters(bytes, end + 1, to)
  const named = text.match(/orientation/gi)?.length ?? 0
  const upright = text.match(/<tiff:Orientation>\s*1\s*<\/tiff:Orientation>/g)?.length ?? 0
  return named === upright * 2 + (text.match(/tiff:Orientation\s*=\s*(["'])1\1/g)?.length ?? 0)
}

/** Whether a whole PNG, read from its first byte to its IEND, is known to stand as stored. */
export function pngIsUpright(bytes: Uint8Array): boolean {
  if (!pngSize(bytes)) return false
  let at: number = SIGNATURE.length
  while (at + 12 <= bytes.length) {
    const type = letters(bytes, at + 4, at + 8)
    const from = at + 8, to = from + u32(bytes, at)
    if (to + 4 > bytes.length) return false
    if (type === 'IEND') return true
    if (type === 'eXIf' && !exifIsUpright(bytes, from, to)) return false
    if ((type === 'tEXt' || type === 'zTXt' || type === 'iTXt') && !textIsUpright(bytes, type, from, to)) return false
    at = to + 4
  }
  return false
}
