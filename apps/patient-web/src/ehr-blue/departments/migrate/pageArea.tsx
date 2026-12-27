import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { assertSignedStorageUrl, plainErrorText, readSignedObject } from '@hid/http'
import { EhrButton } from '@hid/ui/ehr'
import { staffApi } from '../../../staff/api'
import { getEnvironment } from '../../../staff/env'
import { staffSessionGeneration, untilStaffSessionReady } from '../../../staff/session'
import { SOURCE_DELETED_WORDS, isSourceDeleted } from '../../../documentSource'
import type { PaperBox, PaperItem } from './paperReading'
import { PNG_HEAD_BYTES, pngIsUpright, pngSize } from './pngUpright'

/*
 * The part of the page an item was read from, shown beside the item while it is checked, so the reviewer compares the
 * reading with the handwriting itself. The page comes the way "Open file" gets it (DocumentCapture.tsx): EHR's
 * download answers a signed storage link for this account, checked by EHR as any download is (hid-system ehr-api
 * document.service.ts createDownload; it is served with Cache-Control private, no-store). In the browser only:
 *
 * - A PNG picture is read once per check into the page's memory and each item's area is drawn from it onto a canvas,
 *   outlined. Nothing is kept in the browser's storage, uploaded or sent on. It is drawn only when it is KNOWN to stand
 *   as it was read (pngUpright.ts), so its bytes must be readable here: where the document storage's CORS doesn't allow
 *   that, no area is drawn and each item offers "Open the file" instead.
 * - A JPEG or TIFF is not drawn: it can carry a camera orientation setting that the browser applies and the reading's
 *   areas may not, and the reading does not yet say how each page was turned, so an area could point at the wrong part of
 *   the page. Each item offers "Open the file" instead.
 * - A PDF is not drawn here (the app has no PDF renderer): each item offers "Open page N", which opens the file at that
 *   page in a tab of its own, as "Open file" does.
 * - A source deleted after 7 days (hid-system 0112) says so once, calmly, and nothing else is asked of it.
 *
 * No button moves under a finger. The check waits, for PAGE_WAIT_MS at most, until it is known what will be beside each
 * item: which kind of file it is and, for a PNG, its size from its first bytes. Only then is it shown, with the space of
 * every area already the size it will be drawn at, so the picture arriving later moves nothing.
 *
 * Asking for the page records "Downloaded a document" in the facility's audit log, truthfully: the file was handed to
 * this account. So it is asked for once per document while the check is open, never again for another of its readings.
 */

/** The link's media type as the signer set it (the response-content-type of an S3 link), in lower case, or ''. */
export function linkMediaType(url: URL): string {
  for (const [name, value] of url.searchParams) if (name.toLowerCase() === 'response-content-type') return value.trim().toLowerCase()
  return ''
}

/** A PDF is opened at its page; anything else is tried as a picture (a type the browser can't show falls back to opening). */
export function linkIsPdf(url: URL): boolean {
  return linkMediaType(url) === 'application/pdf'
}

/**
 * Whether the areas may be drawn from the picture at a link: a PNG only. A JPEG or TIFF may be turned by its camera
 * setting when the browser shows it, which the reading's areas may not follow, so it is opened instead.
 */
export function linkIsDrawable(url: URL): boolean {
  return linkMediaType(url) === 'image/png'
}

/** What a link opens for a page: a PDF at that page (#page=N, which browsers' PDF viewers follow), anything else as it is. */
export function pageHref(url: URL, page: number): string {
  if (!linkIsPdf(url)) return url.href
  const at = new URL(url.href)
  at.hash = `page=${page}`
  return at.href
}

/** A part of a picture in its pixels: where to take it from, and the item's own area inside it. */
export interface AreaCrop {
  readonly sx: number; readonly sy: number; readonly sw: number; readonly sh: number
  /** The item's area, from the crop's top left, in the picture's pixels. */
  readonly outline: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  /** The canvas's size, at most AREA_MAX_WIDTH by AREA_MAX_HEIGHT, the crop's shape kept. */
  readonly width: number; readonly height: number
}

export const AREA_MAX_WIDTH = 640
export const AREA_MAX_HEIGHT = 240

/**
 * The part of a picture of `pictureWidth` by `pictureHeight` pixels to show for an area: the area with a margin around it
 * (a line's height above and below, a little of the page each side), inside the picture. Null when the picture or area
 * has no size.
 */
export function areaCrop(box: PaperBox, pictureWidth: number, pictureHeight: number): AreaCrop | null {
  if (!(pictureWidth > 0) || !(pictureHeight > 0)) return null
  const x = box.left * pictureWidth, y = box.top * pictureHeight
  const w = box.width * pictureWidth, h = box.height * pictureHeight
  if (!(w >= 1) || !(h >= 1)) return null
  const marginX = Math.max(pictureWidth * 0.03, h * 0.5)
  const marginY = Math.max(h * 0.6, pictureHeight * 0.01)
  const sx = Math.max(0, Math.floor(x - marginX)), sy = Math.max(0, Math.floor(y - marginY))
  const right = Math.min(pictureWidth, Math.ceil(x + w + marginX)), bottom = Math.min(pictureHeight, Math.ceil(y + h + marginY))
  const sw = right - sx, sh = bottom - sy
  if (sw < 1 || sh < 1) return null
  const scale = Math.min(1, AREA_MAX_WIDTH / sw, AREA_MAX_HEIGHT / sh)
  return {
    sx, sy, sw, sh, outline: { x: x - sx, y: y - sy, w, h },
    width: Math.max(1, Math.round(sw * scale)), height: Math.max(1, Math.round(sh * scale)),
  }
}

/** The page as the check shows it, once asked for. */
export type PageView =
  /** Not known yet what will be beside each item: the check waits. */
  | { readonly state: 'loading' }
  /**
   * A PNG of a known size, so each item's area has its place. Its picture, in the page's memory only, comes after: null
   * while it loads, 'unusable' when the browser can't show it or it isn't known to stand as it was read.
   */
  | { readonly state: 'picture'; readonly width: number; readonly height: number; readonly picture: HTMLImageElement | null | 'unusable' }
  | { readonly state: 'pdf' }
  /** A file not drawn here (a JPEG or TIFF, or one the page can't read): it can still be opened in a tab of its own. */
  | { readonly state: 'file' }
  | { readonly state: 'deleted' }
  | { readonly state: 'failed' }

/** The longest the check waits to know what the page is; then it is shown without it, with Try again. */
export const PAGE_WAIT_MS = 6_000

/** The longest an area waits for the rest of its picture, once its size is known; then it says it can't be shown. */
export const PICTURE_WAIT_MS = 60_000

/** What the check says, once, about the page: null when the areas show beside the items. */
export const PAGE_FAILED_WORDS = 'The page couldn’t be shown here. Compare each item with the paper.'
export const PAGE_DELETED_WORDS = `${SOURCE_DELETED_WORDS}. Compare each item with the paper.`
export const PAGE_LOADING_WORDS = 'Loading the page…'
/** In an area's place when the picture can't be used after all. */
export const AREA_UNUSABLE_WORDS = 'Can’t be shown here'
/** Under the button when the browser stops the new tab, before anything is asked for. */
export const TAB_BLOCKED_WORDS = 'Your browser stopped the new tab. Allow pop-ups for this site, then try again.'
/** For an item the reader placed on no part of its page. */
export const NO_POSITION_WORDS = 'The reader couldn’t say where on the page.'
/** Said under each area: the area is a guide to where to look on the paper, not the record. */
export const AREA_HINT = 'Where this was read on the page.'

/** A fresh signed link to the document, or null when its source was deleted after 7 days. */
async function documentLink(facilityId: string, documentId: string): Promise<URL | null> {
  const result = await staffApi.documentDownload(facilityId, documentId)
  if (isSourceDeleted(result)) return null
  return assertSignedStorageUrl(result.url, { allowLocalHttp: getEnvironment().name === 'local',
    code: 'INVALID_DOWNLOAD_URL', message: 'The page couldn’t be shown.' })
}

/** A PNG's bytes as a picture, or 'unusable' when the browser can't show it or it isn't known to stand as it was read. */
async function uprightPicture(bytes: Uint8Array<ArrayBuffer>, width: number, height: number): Promise<HTMLImageElement | 'unusable'> {
  if (!pngIsUpright(bytes)) return 'unusable'
  const address = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
  try {
    return await new Promise(resolve => {
      const picture = new Image()
      picture.decoding = 'async'
      // The browser's own size must be the stored one too: a picture it turned on its side is never drawn.
      picture.onload = () => resolve(picture.naturalWidth === width && picture.naturalHeight === height ? picture : 'unusable')
      picture.onerror = () => resolve('unusable')
      picture.src = address
    })
  } finally { URL.revokeObjectURL(address) }
}

/** The new tab while its link is asked for: a line saying what is coming, on a page of our own. */
function openWaitingTab(): Window | null {
  let tab: Window | null = null
  try { tab = window.open('', '_blank') } catch { tab = null }
  if (!tab) return null
  try {
    tab.opener = null
    tab.document.title = 'Opening the page'
    const line = tab.document.createElement('p')
    // Some phones save a PDF instead of showing it, and this line then stays.
    line.textContent = 'Opening the page… If it doesn’t show here, look in your downloads.'
    line.setAttribute('style', 'margin:48px auto;max-width:28rem;padding:0 16px;font:500 17px/1.5 system-ui,-apple-system,sans-serif;text-align:center')
    tab.document.body.replaceChildren(line)
  } catch { /* A tab this page may not write to still gets the file. */ }
  return tab
}

function closeTab(tab: Window) {
  try { if (!tab.closed) tab.close() } catch { /* already gone */ }
}

/**
 * The page of a document for the check, asked for once while `wanted` (one download, as "Open file" makes), and a way
 * to open it at a page in a tab of its own. An answer that arrives after the staff session changed is dropped.
 */
export function usePageView(facilityId: string, documentId: string | null | undefined, wanted: boolean) {
  const [view, setView] = useState<PageView | null>(null)
  const [reads, setReads] = useState(0)
  // Once asked for, the page stays: choosing another reading of the same document doesn't download it again.
  const [asked, setAsked] = useState(wanted)
  if (wanted && !asked) setAsked(true)
  useEffect(() => {
    if (!asked || !documentId) { setView(null); return }
    let active = true
    const stop = new AbortController()
    const sentIn = staffSessionGeneration()
    const current = () => active && staffSessionGeneration() === sentIn
    const settle = (next: PageView) => {
      if (!current()) return
      clearTimeout(waiting)
      setView(next)
    }
    const giveUpAfter = (time: number, next: PageView) => setTimeout(() => { active = false; stop.abort(); setView(next) }, time)
    // Too long, or an answer for a session that has changed: the check is shown without the page.
    let waiting = giveUpAfter(PAGE_WAIT_MS, { state: 'failed' })
    setView({ state: 'loading' })
    void (async () => {
      let url: URL | null
      try { url = await documentLink(facilityId, documentId) } catch { settle({ state: 'failed' }); return }
      // A link that arrives after the check closed or the session changed is not used at all.
      if (!current()) return
      if (!url) { settle({ state: 'deleted' }); return }
      if (linkIsPdf(url)) { settle({ state: 'pdf' }); return }
      if (!linkIsDrawable(url)) { settle({ state: 'file' }); return }
      let size: { readonly width: number; readonly height: number } | null = null
      try {
        const bytes = await readSignedObject({
          url: url.href, headBytes: PNG_HEAD_BYTES, signal: stop.signal, allowLocalHttp: getEnvironment().name === 'local',
          onHead: head => {
            size = pngSize(head)
            if (!size) throw new Error('not a PNG')
            if (!current()) return
            settle({ state: 'picture', ...size, picture: null })
            waiting = giveUpAfter(PICTURE_WAIT_MS, { state: 'picture', ...size, picture: 'unusable' })
          },
        })
        const { width, height } = size!
        const picture = await uprightPicture(bytes, width, height)
        settle({ state: 'picture', width, height, picture })
      } catch { settle(size ? { state: 'picture', ...(size as { width: number; height: number }), picture: 'unusable' } : { state: 'file' }) }
    })()
    return () => { active = false; clearTimeout(waiting); stop.abort() }
  }, [facilityId, documentId, asked, reads])
  /** Opens the file at a page, from the press itself. Answers what to say under the button, or '' once it opened. */
  const open = useCallback(async (page: number): Promise<string> => {
    if (!documentId) return ''
    // The tab opens in the press, as a browser opens one only then, and gets its link after (print/printPaper.ts does
    // the same). A stopped tab is known at once, before a download is asked for and recorded.
    const tab = openWaitingTab()
    if (!tab) return TAB_BLOCKED_WORDS
    const leave = () => closeTab(tab)
    window.addEventListener('pagehide', leave)
    const sentIn = staffSessionGeneration()
    try {
      // A link lasts a minute, so each opening asks for its own.
      const url = await documentLink(facilityId, documentId)
      if (!url) { closeTab(tab); return `${SOURCE_DELETED_WORDS}.` }
      await untilStaffSessionReady(sentIn)
      if (!tab.closed) tab.location.replace(pageHref(url, page))
      return ''
    } catch (caught) {
      closeTab(tab)
      return plainErrorText(caught, 'The page couldn’t be opened.', { audience: 'facility' })
    } finally { window.removeEventListener('pagehide', leave) }
  }, [facilityId, documentId])
  return {
    view, open,
    /** Whether the check is still to wait: what will be beside each item isn't known yet. */
    waiting: asked && !!documentId && (view === null || view.state === 'loading'),
    retry: () => { setView({ state: 'loading' }); setReads(value => value + 1) },
  }
}

/** The once-only line above the items about the page: deleted, or not shown here. Nothing once areas show. */
export function PageViewNotice({ view, onRetry }: { readonly view: PageView | null; readonly onRetry: () => void }) {
  if (view?.state === 'deleted') return <p className="hid-ehr-dept-muted" role="note">{PAGE_DELETED_WORDS}</p>
  if (view?.state === 'failed') return <p className="hid-ehr-dept-muted" role="note">
    {PAGE_FAILED_WORDS} <EhrButton size="sm" variant="secondary" onClick={onRetry}>Try again</EhrButton>
  </p>
  return null
}

/** An item's area drawn from the picture, scaled to fit, with the item's own area outlined. Its size never waits for the picture. */
function AreaPicture({ picture, crop, label }: {
  readonly picture: HTMLImageElement | null | 'unusable'; readonly crop: AreaCrop; readonly label: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const ready = picture !== null && picture !== 'unusable'
  useEffect(() => {
    const context = ready ? canvas.current?.getContext('2d') : null
    if (!context) return
    const scale = crop.width / crop.sw
    context.clearRect(0, 0, crop.width, crop.height)
    context.drawImage(picture as HTMLImageElement, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.width, crop.height)
    context.lineWidth = 2
    context.strokeStyle = '#b54708' // --ehr-warning-600: the caution colour, readable on white paper
    // The outline sits just outside the item's area, inside the canvas, so it never covers the writing.
    const left = Math.max(1, crop.outline.x * scale - 2), top = Math.max(1, crop.outline.y * scale - 2)
    const right = Math.min(crop.width - 1, (crop.outline.x + crop.outline.w) * scale + 2)
    const bottom = Math.min(crop.height - 1, (crop.outline.y + crop.outline.h) * scale + 2)
    context.strokeRect(left, top, right - left, bottom - top)
  }, [picture, ready, crop])
  return <div className="hid-ehr-dept-migrate-area-frame" style={{ maxWidth: `${crop.width}px` }}>
    <canvas ref={canvas} className="hid-ehr-dept-migrate-area-picture" width={crop.width} height={crop.height}
      {...(ready ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} />
    {!ready && <span className="hid-ehr-dept-migrate-area-state">{picture === null ? PAGE_LOADING_WORDS : AREA_UNUSABLE_WORDS}</span>}
  </div>
}

/** Opens the file in a tab of its own: busy until it has, so more presses do nothing, and any refusal is said under it. */
function OpenPage({ label, hint, nameId, onOpen }: {
  readonly label: string; readonly hint: string; readonly nameId: string; readonly onOpen: () => Promise<string>
}) {
  const [refused, setRefused] = useState('')
  async function open() {
    setRefused('')
    setRefused(await onOpen())
  }
  return <>
    <div className="hid-ehr-dept-migrate-area-open">
      {/* The button marks itself busy until the promise settles. */}
      <EhrButton size="sm" variant="secondary" aria-describedby={nameId} onClick={open}>{label}</EhrButton>
      <span className="hid-ehr-hint">{hint}</span>
    </div>
    {refused && <p className="hid-ehr-error" role="alert">{refused}</p>}
  </>
}

/**
 * Beside an item: "Handwritten" when its lines were; the part of the page it was read from; and the file to open in a tab
 * of its own, at its page for a PDF. An item with no part of the page to draw (a JPEG, another page than the picture's
 * one, or an item the reader placed nowhere) has only the file. Nothing to open for a page that was deleted or couldn't
 * be fetched: that is said once above the items (PageViewNotice).
 */
export function ItemPageArea({ item, handwritten, view, nameId, turned = false, canOpen = false, onOpen }: {
  readonly item: PaperItem; readonly handwritten: boolean; readonly view: PageView | null; readonly nameId: string
  /** The page's picture is turned by its camera setting (PaperReading.turnedPages): its area is not drawn. */
  readonly turned?: boolean
  /** The file can be opened though the page was not asked for: the reader placed no item on it. */
  readonly canOpen?: boolean
  /** Opens the file at a page; answers what to say under the button, or ''. */
  readonly onOpen: (page: number) => Promise<string>
}) {
  // A picture is one page: an item on another page, or on a turned picture, is opened rather than drawn. Worked out from
  // the numbers alone, so the picture arriving, or typing on the form, neither moves an area nor draws it again.
  const { left, top, width: across, height: down } = item.box ?? { left: 0, top: 0, width: 0, height: 0 }
  const shown = view?.state === 'picture' && item.page === 1 && !turned ? view : null
  const pictureWidth = shown?.width ?? 0, pictureHeight = shown?.height ?? 0
  const crop = useMemo(() => areaCrop({ left, top, width: across, height: down }, pictureWidth, pictureHeight),
    [left, top, across, down, pictureWidth, pictureHeight])
  const opens = view?.state === 'pdf' ? `Open page ${item.page}`
    : view?.state === 'file' || view?.state === 'picture' || (!view && canOpen) ? 'Open the file' : null
  if (!handwritten && !opens) return null
  const where = `Page ${item.page}`
  const hint = [
    !crop && opens === 'Open the file' && `${where}.`,
    !item.box && NO_POSITION_WORDS,
    'It opens in a new tab.',
  ].filter(Boolean).join(' ')
  return <div className="hid-ehr-dept-migrate-area">
    {handwritten && <span className="hid-ehr-dept-migrate-area-tag">Handwritten</span>}
    {crop && shown && <figure className="hid-ehr-dept-migrate-area-figure">
      <AreaPicture picture={shown.picture} crop={crop} label={`${where}: the part of the page this item was read from, outlined`} />
      {/* Hidden, not taken away, when there is no picture for it to be about: it keeps its lines, so nothing moves. */}
      <figcaption className="hid-ehr-hint" style={shown.picture === 'unusable' ? { visibility: 'hidden' } : undefined}>{`${AREA_HINT} ${where}.`}</figcaption>
    </figure>}
    {opens && <OpenPage label={opens} hint={hint} nameId={nameId} onOpen={() => onOpen(item.page)} />}
  </div>
}
