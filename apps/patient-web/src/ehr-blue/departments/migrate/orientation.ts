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
 * Whether the EXIF (a TIFF) from `from` up to `to` says no orientation, or 1, in the first directory, the Exif directory
 * and those chained after the first (a preview's own). Chromium turns a page by the first two only; a turned preview
 * is refused out of caution, as other browsers are not known. False when any of it can't be read for certain.
 */
export function exifIsUpright(bytes: Uint8Array, from: number, to: number): boolean {
  const size = to - from
  if (size < 8) return false
  const order = letters(bytes, from, from + 2)
  if (order !== 'II' && order !== 'MM') return false
  const view = new DataView(bytes.buffer, bytes.byteOffset + from, size)
  const little = order === 'II'
  if (view.getUint16(2, little) !== 42) return false
  // Both sets grow as they are read: each directory once, however they point to one another.
  const chained = new Set([view.getUint32(4, little)]), exif = new Set<number>()
  const directoryIsUpright = (directory: number, inChain: boolean) => {
    if (chained.size + exif.size > MOST_DIRECTORIES || directory < 8 || directory + 2 > size) return false
    const next = directory + 2 + 12 * view.getUint16(directory, little)
    // Only one in the chain says where the next is: some programs write other data straight after the Exif directory.
    if (next + (inChain ? 4 : 0) > size) return false
    for (let entry = directory + 2; entry < next; entry += 12) {
      const tag = view.getUint16(entry, little)
      if (tag !== ORIENTATION_TAG && tag !== EXIF_DIRECTORY_TAG) continue
      if (view.getUint16(entry + 2, little) !== (tag === ORIENTATION_TAG ? SHORT : LONG) || view.getUint32(entry + 4, little) !== 1) return false
      if (tag === EXIF_DIRECTORY_TAG) exif.add(view.getUint32(entry + 8, little))
      else if (view.getUint16(entry + 8, little) !== 1) return false
    }
    if (inChain && view.getUint32(next, little) !== 0) chained.add(view.getUint32(next, little))
    return true
  }
  for (const directory of chained) if (!directoryIsUpright(directory, true)) return false
  for (const directory of exif) if (!directoryIsUpright(directory, false)) return false
  return true
}

/** Whether every orientation an XMP names, however it is written, is a plain 1. */
export function xmpIsUpright(text: string): boolean {
  const named = text.match(/orientation/gi)?.length ?? 0
  const upright = text.match(/<tiff:Orientation>\s*1\s*<\/tiff:Orientation>/g)?.length ?? 0
  return named === upright * 2 + (text.match(/tiff:Orientation\s*=\s*(["'])1\1/g)?.length ?? 0)
}
