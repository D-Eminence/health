import { saveFile } from '../download'
import { facilityOf, type PaperPrint } from './printPaper'
import { paperTitle } from './paperPages'

/*
 * Sharing a paper from this device, as a PDF made on it (paperPdf.ts): the device opens its own share list (WhatsApp,
 * Gmail and the rest) and the person at it picks the app and who gets it there. Health ID sends nothing, and never learns
 * to whom, or whether, it was sent. Where a device or browser can't share a file, the PDF is saved on it instead.
 */

/** Whether this browser can hand a PDF to the device's own share list. */
export function canSharePdf(files: File[] = [new File(['%PDF-'], 'paper.pdf', { type: 'application/pdf' })]): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false
  try { return navigator.canShare({ files }) } catch { return false }
}

/** The paper `root` as a PDF file. `name` is the file's name: what the paper is and its number, never a person's name or Health ID. */
export async function paperFile(root: Element, paper: PaperPrint, name: string): Promise<File> {
  const title = paperTitle(facilityOf(root), paper.kind)
  const { paperPdf } = await import('./paperPdf')
  return new File([await paperPdf(root, { size: paper.size, title })], name, { type: 'application/pdf' })
}

/**
 * What became of a file to share:
 *  - `shared`: an app was picked. What it did with the file only the person at it can see.
 *  - `closed`: the share list was closed with nothing picked.
 *  - `press-again`: a browser opens the list only shortly after a press, and making the PDF took longer. It is ready now.
 *  - `saved`: this device can't share a file, so it was saved on it.
 */
export type ShareOutcome = 'shared' | 'closed' | 'press-again' | 'saved'

/** Opens the device's share list with the file. `justPressed`: the file was ready, so nothing came between the press and this. */
export async function shareFile(file: File, justPressed: boolean): Promise<ShareOutcome> {
  if (canSharePdf([file])) {
    try {
      await navigator.share({ files: [file] })
      return 'shared'
    } catch (caught) {
      const name = caught instanceof Error || caught instanceof DOMException ? caught.name : ''
      // InvalidStateError: a share list is open already.
      if (name === 'AbortError' || name === 'InvalidStateError') return 'closed'
      if (name === 'NotAllowedError' && !justPressed) return 'press-again'
    }
  }
  saveFile(file, file.name)
  return 'saved'
}
