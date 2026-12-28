import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { assertSignedStorageUrl, plainErrorText, readSignedObject } from '@hid/http'
import { EhrButton } from '@hid/ui/ehr'
import { staffApi } from '../../../staff/api'
import { getEnvironment } from '../../../staff/env'
import { assertStaffSessionFacility, nextStaffSessionChange, staffSessionGeneration, staffSessionReadyOrAwayFor } from '../../../staff/session'
import { SOURCE_DELETED_WORDS, isSourceDeleted } from '../../../documentSource'
import type { PaperBox, PaperItem } from './paperReading'
import { JPEG_HEAD_BYTES, jpegReader, type PictureSize } from './jpegUpright'
import { PNG_HEAD_BYTES, pngIsUpright, pngIsWhole, pngSize } from './pngUpright'

/*
 * The part of the page an item was read from, shown beside the item while it is checked, so the reviewer compares the
 * reading with the handwriting itself. The page comes the way "Open file" gets it (DocumentCapture.tsx): EHR's
 * download answers a signed storage link for this account, checked by EHR as any download is (hid-system ehr-api
 * document.service.ts createDownload; it is served with Cache-Control private, no-store). In the browser only:
 *
 * - A PNG or JPEG picture is read once per check into the page's memory and each item's area is drawn from it onto a
 *   canvas, outlined. Nothing is kept in the browser's storage, uploaded or sent on. It is drawn only when it is KNOWN to
 *   stand as it was read (pngUpright.ts, jpegUpright.ts), so its bytes must be readable here: where the document
 *   storage's CORS doesn't allow that, no area is drawn and each item offers "Open the file" instead.
 * - A picture its camera setting turns is not drawn, nor turned back here: how the reading's areas sit on a turned page is
 *   not known, so an area could point at the wrong part of it. Nor is a TIFF. Each item offers "Open the file" instead.
 * - A PDF is not drawn here (the app has no PDF renderer): each item offers "Open page N", which opens the file at that
 *   page in a tab of its own, as "Open file" does.
 * - A source deleted after 7 days (hid-system 0112) says so once, calmly, and nothing else is asked of it.
 *
 * No button moves under a finger. The check waits, for PAGE_WAIT_MS at most, until it is known what will be beside each
 * item: which kind of file it is and, for a picture, its size from its first bytes (a JPEG's comes after its camera's
 * notes). Only then is it shown, with the space of every area already the size it will be drawn at, so the picture
 * arriving later moves nothing.
 *
 * Asking for the page is recorded in the facility's audit log, truthfully: the file was handed to this account. The check
 * asks for it by itself, with view=page, so the audit page says "Viewed a document's page" (audit/auditRow.ts); it is
 * asked for once per document while the check is open, never again for another of its readings. Pressing "Open the file"
 * or "Open page N" asks again, without it, and is recorded as "Downloaded a document", as anywhere else.
 *
 * The tab a press opens hides the portal, whose workspace then locks (staff/App.tsx). The file still opens: its link was
 * asked for by the press, in this session, so it is asked for, repeated after a sign-in refresh (a 401) or a server error,
 * and used without waiting for the portal to be seen. It waits while the session is in doubt, and is never used once that
 * session has ended or changed. A failure closes the tab, so the person is back on the portal with the reason under the
 * button; so does an opening not done within OPEN_WAIT_MS.
 */

/** How a kind of picture is read here, as its bytes arrive. */
interface PictureReader {
  readonly headBytes: number
  /** Its size as stored from the bytes so far; 'more' while they are too few; null when it is not to be drawn. */
  readonly head: (bytes: Uint8Array) => PictureSize | 'more' | null
  /** Once it has all arrived: whether it is known to stand as stored. */
  readonly upright: (bytes: Uint8Array<ArrayBuffer>) => boolean | Promise<boolean>
}

/**
 * The largest JPEG drawn. The browser needs about four bytes of memory a pixel to draw from it, and a few phones store
 * photos of 100 million pixels or more. An A4 page scanned at 600 dots an inch is 35 million.
 */
export const JPEG_MAX_PIXELS = 50_000_000

/** The kinds of picture an area may be drawn from, by the link's media type. */
const PICTURES: ReadonlyMap<string, () => PictureReader> = new Map<string, () => PictureReader>([
  ['image/png', () => ({ headBytes: PNG_HEAD_BYTES, head: pngSize, upright: bytes => pngIsUpright(bytes) && pngIsWhole(bytes) })],
  ['image/jpeg', () => {
    const jpeg = jpegReader()
    return { headBytes: JPEG_HEAD_BYTES, upright: jpeg.rest, head: bytes => {
      const size = jpeg.head(bytes)
      return size && size !== 'more' && size.width * size.height > JPEG_MAX_PIXELS ? null : size
    } }
  }],
])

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
 * Whether the areas may be drawn from the picture at a link: a PNG or JPEG, once its own bytes say it stands as it was
 * stored. A TIFF is opened instead.
 */
export function linkIsDrawable(url: URL): boolean {
  return PICTURES.has(linkMediaType(url))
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
   * A PNG or JPEG of a known size, so each item's area has its place. Its picture, in the page's memory only, comes after: null
   * while it loads, 'unusable' when the browser can't show it or it isn't known to stand as it was read.
   */
  | { readonly state: 'picture'; readonly width: number; readonly height: number; readonly picture: HTMLImageElement | null | 'unusable' }
  | { readonly state: 'pdf' }
  /** A file not drawn here (a TIFF, a turned JPEG, or one the page can't read): it can still be opened in a tab of its own. */
  | { readonly state: 'file' }
  | { readonly state: 'deleted' }
  | { readonly state: 'failed' }

/** The longest the check waits to know what the page is; then it is shown without it, with Try again. */
export const PAGE_WAIT_MS = 6_000

/** The longest an area waits for the rest of its picture, once its size is known; then it says it can't be shown. */
export const PICTURE_WAIT_MS = 60_000

/**
 * The longest a new tab waits for its file, whatever holds it up; then it closes. Well within the minute a page may be
 * away before its session is asked about again (staff/App.tsx).
 */
export const OPEN_WAIT_MS = 30_000
/** How often it is checked that the person has not closed that tab: then its file is not asked for again. */
export const TAB_CHECK_MS = 500
/** Presses this close together are one: a double press, or Enter held down. */
const ONE_PRESS_MS = 600

/** What the check says, once, about the page: null when the areas show beside the items. */
export const PAGE_FAILED_WORDS = 'The page couldn’t be shown here. Compare each item with the paper.'
export const PAGE_DELETED_WORDS = `${SOURCE_DELETED_WORDS}. Compare each item with the paper.`
export const PAGE_LOADING_WORDS = 'Loading the page…'
/** In an area's place when the picture can't be used after all. */
export const AREA_UNUSABLE_WORDS = 'Can’t be shown here'
/** Under the button when the browser stops the new tab, before anything is asked for. */
export const TAB_BLOCKED_WORDS = 'Your browser stopped the new tab. Allow pop-ups for this site, then try again.'
/** Under the button when the file took longer than OPEN_WAIT_MS. */
export const OPEN_LATE_WORDS = 'The page took too long to open. Try again.'
/** For an item the reader placed on no part of its page. */
export const NO_POSITION_WORDS = 'The reader couldn’t say where on the page.'
/** Said under each area: the area is a guide to where to look on the paper, not the record. */
export const AREA_HINT = 'Where this was read on the page.'

/**
 * A fresh signed link to the document, or null when its source was deleted after 7 days. `view` marks one nobody pressed
 * for; `opening`, one for the tab a press opened.
 */
async function documentLink(facilityId: string, documentId: string, asked: { readonly view: 'page' } | { readonly opening: AbortSignal }): Promise<URL | null> {
  const result = await staffApi.documentDownload(facilityId, documentId, asked)
  if (isSourceDeleted(result)) return null
  return assertSignedStorageUrl(result.url, { allowLocalHttp: getEnvironment().name === 'local',
    code: 'INVALID_DOWNLOAD_URL', message: 'The page couldn’t be shown.' })
}

/** A picture's bytes as the browser shows them, or 'unusable' when it can't, or shows them at another size than stored. */
async function shownPicture(bytes: Uint8Array<ArrayBuffer>, type: string, { width, height }: PictureSize): Promise<HTMLImageElement | 'unusable'> {
  const address = URL.createObjectURL(new Blob([bytes], { type }))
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
    // Too long, or an answer for a session that has changed: the check is shown without the page.
    let late: PageView = { state: 'failed' }
    const giveUpAfter = (time: number) => setTimeout(() => { active = false; stop.abort(); setView(late) }, time)
    let waiting = giveUpAfter(PAGE_WAIT_MS)
    setView({ state: 'loading' })
    void (async () => {
      let url: URL | null
      try { url = await documentLink(facilityId, documentId, { view: 'page' }) } catch { settle({ state: 'failed' }); return }
      // A link that arrives after the check closed or the session changed is not used at all.
      if (!current()) return
      if (!url) { settle({ state: 'deleted' }); return }
      if (linkIsPdf(url)) { settle({ state: 'pdf' }); return }
      if (!linkIsDrawable(url)) { settle({ state: 'file' }); return }
      const type = linkMediaType(url), reader = PICTURES.get(type)!()
      // The file is there: one whose size comes too late can still be opened.
      late = { state: 'file' }
      let size: PictureSize | null = null
      try {
        const bytes = await readSignedObject({
          url: url.href, headBytes: reader.headBytes, signal: stop.signal, allowLocalHttp: getEnvironment().name === 'local',
          onHead: head => {
            const found = reader.head(head)
            if (found === 'more') return false
            if (!found) throw new Error('not a picture to draw on')
            size = found
            if (!current()) return true
            settle({ state: 'picture', ...found, picture: null })
            late = { state: 'picture', ...found, picture: 'unusable' }
            waiting = giveUpAfter(PICTURE_WAIT_MS)
            return true
          },
        })
        const picture = await reader.upright(bytes) ? await shownPicture(bytes, type, size!) : 'unusable'
        settle({ state: 'picture', ...size!, picture })
      } catch { settle(late) }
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
    const sentIn = staffSessionGeneration()
    const stop = new AbortController()
    /** Ends the wait with these words, or quietly: the request is cancelled, so it is not repeated. */
    let giveUp: (words: string) => void = () => {}
    const givenUp = new Promise<string>(resolve => { giveUp = words => { resolve(words); stop.abort(); closeTab(tab) } })
    const leave = () => giveUp('')
    window.addEventListener('pagehide', leave)
    const limit = setTimeout(() => giveUp(OPEN_LATE_WORDS), OPEN_WAIT_MS)
    const watch = setInterval(() => { if (tab.closed) leave() }, TAB_CHECK_MS)
    const opened = async (): Promise<string> => {
      try {
        // A link lasts a minute, so each opening asks for its own.
        const url = await documentLink(facilityId, documentId, { opening: stop.signal })
        if (!url) { closeTab(tab); return `${SOURCE_DELETED_WORDS}.` }
        // Used only in the session it was asked for in (this throws once that ended), and not while that is in doubt.
        while (!staffSessionReadyOrAwayFor(sentIn)) await nextStaffSessionChange()
        // Nor once the person is found to work at that facility no longer.
        assertStaffSessionFacility({ 'X-Facility-ID': facilityId })
        if (!stop.signal.aborted && !tab.closed) tab.location.replace(pageHref(url, page))
        return ''
      } catch (caught) {
        closeTab(tab)
        return plainErrorText(caught, 'The page couldn’t be opened.', { audience: 'facility' })
      }
    }
    try { return await Promise.race([opened(), givenUp]) }
    finally { clearTimeout(limit); clearInterval(watch); window.removeEventListener('pagehide', leave) }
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
  const pressed = useRef(-Infinity)
  async function open(event: MouseEvent) {
    // The second press of a double press, by mouse, touch or keyboard, when the first has opened its file already.
    const since = event.timeStamp - pressed.current
    pressed.current = event.timeStamp
    if (since < ONE_PRESS_MS) return
    setRefused('')
    const words = await onOpen()
    // Nothing opened: the next press is a new try, however soon.
    if (words) pressed.current = -Infinity
    setRefused(words)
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
 * of its own, at its page for a PDF. An item with no part of the page to draw (a turned JPEG, another page than the picture's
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
