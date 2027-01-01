/**
 * Hands a file to the browser's save flow. Nothing is kept: the page lets go of it once the save was asked for, or `keepMs`
 * later, for a phone that first asks whether to save it and only then reads it.
 */
export function saveFile(blob: Blob, fileName: string, keepMs = 0): void {
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.rel = 'noopener'
    document.body.append(link)
    link.click()
    link.remove()
  } finally {
    // Revoke after the click has been dispatched so the file stays out of memory.
    setTimeout(() => URL.revokeObjectURL(url), keepMs)
  }
}
