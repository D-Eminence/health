import { exif, text } from './pngPages'

/**
 * JPEG pages for the page-area tests, made here and holding no real picture: the segments in the order given, each as
 * long as it says. The picture data is a few made-up bytes, as nothing here decodes it.
 */
const u16 = (value: number) => [value >> 8, value & 0xff]
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 0xffff)]

export const segment = (marker: number, data: readonly number[]) => [0xff, marker, ...u16(data.length + 2), ...data]
export const app1 = (data: readonly number[]) => segment(0xe1, data)
export const exifSegment = (tiff: readonly number[]) => app1([...text('Exif'), 0, 0, ...tiff])
export const turnedBy = (orientation: number, order: 'II' | 'MM' = 'MM') => exifSegment(exif(orientation, order))
export const xmpSegment = (body: string) => app1([...text('http://ns.adobe.com/xap/1.0/'), 0, ...text(body)])
/** One portion of a longer XMP: the letters that name it, the whole's length and where this portion starts. */
export const longerXmp = (name: string, length: number, start: number, body: string) =>
  app1([...text('http://ns.adobe.com/xmp/extension/'), 0, ...text(name), ...u32(length), ...u32(start), ...text(body)])

/** A frame header: SOF0 (baseline) unless another is asked for. */
export const frame = (width: number, height: number, marker = 0xc0) =>
  segment(marker, [8, ...u16(height), ...u16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
/** A scan header and its picture data, with a stuffed 0xff and a restart marker in it. */
export const scan = [...segment(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]
const JFIF = segment(0xe0, [...text('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])
const TABLES = [...segment(0xdb, [0, ...Array<number>(64).fill(1)]), ...segment(0xc4, [0, ...Array<number>(16).fill(0)])]
export const END = [0xff, 0xd9]

export interface JpegParts {
  readonly width?: number; readonly height?: number
  /** Segments before the frame header, where cameras write their notes. */
  readonly before?: readonly number[]
  /** The frame header itself, or several, in place of one of the size. */
  readonly frames?: readonly number[]
  /** Between the frame header and the first scan. */
  readonly late?: readonly number[]
  /** After the first scan: more scans, or notes between them. */
  readonly after?: readonly number[]
  /** From the end marker on. */
  readonly end?: readonly number[]
}

export function jpegPage({ width = 1000, height = 1400, before = [], frames, late = [], after = [], end = END }: JpegParts = {}): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([0xff, 0xd8, ...JFIF, ...before, ...TABLES, ...(frames ?? frame(width, height)), ...late, ...scan, ...after, ...end])
}
