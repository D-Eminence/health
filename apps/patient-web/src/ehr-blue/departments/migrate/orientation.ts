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
/** Where an EXIF's first directory says its Exif directory is. Browsers read an orientation there too. */
const EXIF_DIRECTORY_TAG = 0x8769
const SHORT = 3, LONG = 4
/** A camera writes three or four directories. More than these are not read, so the page is not known to be upright. */
const MOST_DIRECTORIES = 8

/**
 * Whether the EXIF (a TIFF) from `from` up to `to` says no orientation, or 1, in every directory a browser may read: the
 * first, the Exif directory and those chained after them (a preview's own among them: a page whose preview is turned is
 * in doubt). False when any of it can't be read for certain.
 */
export function exifIsUpright(bytes: Uint8Array, from: number, to: number): boolean {
  const size = to - from
  if (size < 8) return false
  const order = letters(bytes, from, from + 2)
  if (order !== 'II' && order !== 'MM') return false
  const view = new DataView(bytes.buffer, bytes.byteOffset + from, size)
  const little = order === 'II'
  if (view.getUint16(2, little) !== 42) return false
  // The set grows as it is read: each directory once, however they point to one another.
  const directories = new Set([view.getUint32(4, little)])
  for (const directory of directories) {
    if (directories.size > MOST_DIRECTORIES || directory < 8 || directory + 2 > size) return false
    const count = view.getUint16(directory, little)
    const next = directory + 2 + 12 * count
    if (next + 4 > size) return false
    for (let entry = directory + 2; entry < next; entry += 12) {
      const tag = view.getUint16(entry, little)
      if (tag !== ORIENTATION_TAG && tag !== EXIF_DIRECTORY_TAG) continue
      if (view.getUint16(entry + 2, little) !== (tag === ORIENTATION_TAG ? SHORT : LONG) || view.getUint32(entry + 4, little) !== 1) return false
      if (tag === EXIF_DIRECTORY_TAG) directories.add(view.getUint32(entry + 8, little))
      else if (view.getUint16(entry + 8, little) !== 1) return false
    }
    if (view.getUint32(next, little) !== 0) directories.add(view.getUint32(next, little))
  }
  return true
}

/** Whether every orientation an XMP names, however it is written, is a plain 1. */
export function xmpIsUpright(text: string): boolean {
  const named = text.match(/orientation/gi)?.length ?? 0
  const upright = text.match(/<tiff:Orientation>\s*1\s*<\/tiff:Orientation>/g)?.length ?? 0
  return named === upright * 2 + (text.match(/tiff:Orientation\s*=\s*(["'])1\1/g)?.length ?? 0)
}
