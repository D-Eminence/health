/*
 * What a picture's own notes say about how it stands, for the pages an item's area is drawn on (pngUpright.ts,
 * jpegUpright.ts). Browsers turn a picture by its camera orientation, while the reading's areas were measured on the
 * picture as stored (hid-system ocr-worker page-image.ts): an area drawn on a turned page lands on another line. A note
 * passes here only when it can be read for certain and names no orientation, or 1 (as stored).
 */

/** The bytes from `from` up to `to` as letters, one a byte. */
export const letters = (bytes: Uint8Array, from: number, to: number) => {
  let out = ''
  for (let at = from; at < to; at += 1) out += String.fromCharCode(bytes[at]!)
  return out
}

const ORIENTATION_TAG = 0x0112
const SHORT = 3

/** Whether the EXIF (a TIFF) from `from` up to `to` says no orientation, or 1. False when it can't be read for certain. */
export function exifIsUpright(bytes: Uint8Array, from: number, to: number): boolean {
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

/** Whether every orientation an XMP names, however it is written, is a plain 1. */
export function xmpIsUpright(text: string): boolean {
  const named = text.match(/orientation/gi)?.length ?? 0
  const upright = text.match(/<tiff:Orientation>\s*1\s*<\/tiff:Orientation>/g)?.length ?? 0
  return named === upright * 2 + (text.match(/tiff:Orientation\s*=\s*(["'])1\1/g)?.length ?? 0)
}
