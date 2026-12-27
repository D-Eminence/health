import { crc32, deflateSync } from 'node:zlib'

/** PNG pages for the page-area tests, blank and made here: a size, and any chunks put before or after the picture. */
export const text = (value: string) => [...value].map(letter => letter.charCodeAt(0))
const u32 = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]

export function chunk(type: string, data: readonly number[]): number[] {
  const body = [...text(type), ...data]
  return [...u32(data.length), ...body, ...u32(crc32(Uint8Array.from(body)))]
}

/** An EXIF holding one Orientation, in either byte order. */
export function exif(orientation: number, order: 'II' | 'MM' = 'MM'): number[] {
  const n16 = (value: number) => order === 'II' ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff]
  const n32 = (value: number) => order === 'II' ? [...n16(value), 0, 0] : [0, 0, ...n16(value)]
  return [...text(order), ...n16(42), ...n32(8), ...n16(1), ...n16(0x0112), ...n16(3), ...n32(1), ...n16(orientation), 0, 0, ...n32(0)]
}

export function pngPage(width = 1000, height = 1400, chunks: { before?: readonly number[]; after?: readonly number[] } = {}): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', [...u32(width), ...u32(height), 1, 0, 0, 0, 0]),
    ...(chunks.before ?? []), ...chunk('IDAT', [...deflateSync(new Uint8Array((Math.ceil(width / 8) + 1) * height).fill(0xff))]),
    ...(chunks.after ?? []), ...chunk('IEND', [])])
}
