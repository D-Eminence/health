import { HEALTH_ID_PATTERN, normalizeHealthIdInput } from '@hid/contracts'

/**
 * "Scan card" in Find a patient (Patient ID review, 2026-11-28): the back of the patient's Health ID card carries a QR
 * code that holds only the Health ID (routes/HealthIdCard.tsx CardBack). The provider takes a photo of it with the
 * phone or tablet camera (a file input, so no camera permission or live stream is needed), the code is read here on the
 * device, and the Health ID goes into the field. Nothing is opened by the scan alone: the lookup runs as for a pasted
 * Health ID, and access still needs the patient's approval or Access PIN.
 */

export const SCAN_NO_CODE = 'No Health ID QR code was found in that photo. Hold the card flat, fill the frame with the code, and try again.'
export const SCAN_NOT_HEALTH_ID = 'That QR code isn’t a Health ID. Scan the QR code on the back of the patient’s Health ID card.'
export const SCAN_UNREADABLE = 'That photo couldn’t be read. Take the photo again.'

/** The Health ID a QR code's text holds, or null when the text is anything else (a link, a phone number, other text). */
export function healthIdFromQrText(text: string): string | null {
  const candidate = normalizeHealthIdInput(text.trim())
  return HEALTH_ID_PATTERN.test(candidate) ? candidate : null
}

/** The longest side a photo is read at: large enough for a card-sized code, small enough to read quickly on a phone. */
const MAX_SIDE = 1600

export type CardScanResult = { ok: true; hid: string } | { ok: false; message: string }

/** Reads the Health ID from a photo of the card's QR code, on this device. */
export async function healthIdFromPhoto(file: Blob): Promise<CardScanResult> {
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(file) } catch { return { ok: false, message: SCAN_UNREADABLE } }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return { ok: false, message: SCAN_UNREADABLE }
    context.drawImage(bitmap, 0, 0, width, height)
    const { data } = context.getImageData(0, 0, width, height)
    // Loaded only when a card is scanned, so Find a patient doesn't carry the reader otherwise.
    const { default: jsQR } = await import('jsqr')
    const code = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })
    if (!code) return { ok: false, message: SCAN_NO_CODE }
    const hid = healthIdFromQrText(code.data)
    return hid ? { ok: true, hid } : { ok: false, message: SCAN_NOT_HEALTH_ID }
  } finally { bitmap.close() }
}
