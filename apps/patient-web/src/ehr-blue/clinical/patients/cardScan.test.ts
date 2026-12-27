import qrcode from 'qrcode-generator'
import jsQR from 'jsqr'
import { describe, expect, it } from 'vitest'
import { healthIdFromQrText } from './cardScan'

/** The card's QR code drawn as RGBA pixels, as the card back draws it (medium error correction, 4-module quiet zone). */
function pixels(text: string, scale = 6) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make()
  const modules = qr.getModuleCount() + 8, side = modules * scale
  const data = new Uint8ClampedArray(side * side * 4).fill(255)
  for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) {
    const row = Math.floor(y / scale) - 4, column = Math.floor(x / scale) - 4
    if (row >= 0 && column >= 0 && row < modules - 8 && column < modules - 8 && qr.isDark(row, column)) {
      const at = (y * side + x) * 4; data[at] = data[at + 1] = data[at + 2] = 0
    }
  }
  return { data, side }
}

describe('Scan card', () => {
  it('reads the Health ID back from the card’s QR code', () => {
    const { data, side } = pixels('HID-ZQAAAAA2')
    const code = jsQR(data, side, side)
    expect(code && healthIdFromQrText(code.data)).toBe('HID-ZQAAAAA2')
  })
  it('takes only a whole Health ID, in capitals', () => {
    expect(healthIdFromQrText(' hid-zqaaaaa2 ')).toBe('HID-ZQAAAAA2')
    expect(healthIdFromQrText('https://example.com/HID-ZQAAAAA2')).toBeNull()
    expect(healthIdFromQrText('HID-12')).toBeNull()
    expect(healthIdFromQrText('08001234567')).toBeNull()
  })
})
