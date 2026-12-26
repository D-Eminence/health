import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { assertSignedStorageUrl, plainErrorText } from '@hid/http'
import { EhrButton } from '@hid/ui/ehr'
import { staffApi } from '../../../staff/api'
import { getEnvironment } from '../../../staff/env'
import { staffSessionGeneration, untilStaffSessionReady } from '../../../staff/session'
import { SOURCE_DELETED_WORDS, isSourceDeleted } from '../../../documentSource'
import type { PaperBox, PaperItem } from './paperReading'

/*
 * The part of the page an item was read from, shown beside the item while it is checked, so the reviewer compares the
 * reading with the handwriting itself. The page comes the way "Open file" gets it (DocumentCapture.tsx): EHR's
 * download answers a signed storage link for this account, checked by EHR as any download is (hid-system ehr-api
 * document.service.ts createDownload; it is served with Cache-Control private, no-store). In the browser only:
 *
 * - A PNG picture is loaded once per check into the page's memory and each item's area is drawn from it onto a canvas,
 *   outlined. Nothing is kept in the browser's storage, uploaded or sent on.
 * - A JPEG or TIFF is not drawn: it can carry a camera orientation setting that the browser applies and the reading's
 *   areas may not, and the reading does not yet say how each page was turned, so an area could point at the wrong part of
 *   the page. Each item offers "Open the file" instead.
 * - A PDF is not drawn here (the app has no PDF renderer): each item offers "Open page N", which opens the file at that
 *   page in a tab of its own, as "Open file" does.
 * - A source deleted after 7 days (hid-system 0112) says so once, calmly, and nothing else is asked of it.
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
  | { readonly state: 'loading' }
  /** A picture, loaded into the page's memory only. */
  | { readonly state: 'picture'; readonly picture: HTMLImageElement }
  | { readonly state: 'pdf' }
  /** A file not drawn here (a JPEG or TIFF, or a picture the browser can't show): it can still be opened in a tab of its own. */
  | { readonly state: 'file' }
  | { readonly state: 'deleted' }
  | { readonly state: 'failed' }

/** What the check says, once, about the page: null when the areas show beside the items. */
export const PAGE_FAILED_WORDS = 'The page couldn’t be shown here. Compare each item with the paper.'
export const PAGE_DELETED_WORDS = `${SOURCE_DELETED_WORDS}. Compare each item with the paper.`
export const PAGE_LOADING_WORDS = 'Loading the page…'
/** Said under each area: the area is a guide to where to look on the paper, not the record. */
export const AREA_HINT = 'Where this was read on the page.'

/** A fresh signed link to the document, or null when its source was deleted after 7 days. */
async function documentLink(facilityId: string, documentId: string): Promise<URL | null> {
  const result = await staffApi.documentDownload(facilityId, documentId)
  if (isSourceDeleted(result)) return null
  return assertSignedStorageUrl(result.url, { allowLocalHttp: getEnvironment().name === 'local',
    code: 'INVALID_DOWNLOAD_URL', message: 'The page couldn’t be shown.' })
}

/** The picture at a link, loaded by the browser as any image is (no CORS read, no referrer), or null when it can't show it. */
function loadPicture(url: URL): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const picture = new Image()
    picture.decoding = 'async'
    picture.referrerPolicy = 'no-referrer'
    picture.onload = () => resolve(picture.naturalWidth > 0 && picture.naturalHeight > 0 ? picture : null)
    picture.onerror = () => resolve(null)
    picture.src = url.href
  })
}

/**
 * The page of a document for the check, asked for once while `wanted` (one download, as "Open file" makes), and a way
 * to open it at a page in a tab of its own. An answer that arrives after the staff session changed is dropped.
 */
export function usePageView(facilityId: string, documentId: string | null | undefined, wanted: boolean) {
  const [view, setView] = useState<PageView | null>(null)
  const [reads, setReads] = useState(0)
  const [openError, setOpenError] = useState('')
  useEffect(() => {
    if (!wanted || !documentId) { setView(null); return }
    let active = true
    const sentIn = staffSessionGeneration()
    const current = () => active && staffSessionGeneration() === sentIn
    const settle = (next: PageView) => { if (current()) setView(next) }
    setView({ state: 'loading' })
    void (async () => {
      try {
        const url = await documentLink(facilityId, documentId)
        // A link that arrives after the check closed or the session changed is not used at all.
        if (!current()) return
        if (!url) { settle({ state: 'deleted' }); return }
        if (linkIsPdf(url)) { settle({ state: 'pdf' }); return }
        if (!linkIsDrawable(url)) { settle({ state: 'file' }); return }
        const picture = await loadPicture(url)
        settle(picture ? { state: 'picture', picture } : { state: 'file' })
      } catch { settle({ state: 'failed' }) }
    })()
    return () => { active = false }
  }, [facilityId, documentId, wanted, reads])
  const open = useCallback(async (page: number) => {
    if (!documentId) return
    setOpenError('')
    const sentIn = staffSessionGeneration()
    try {
      // A link lasts a minute, so each opening asks for its own.
      const url = await documentLink(facilityId, documentId)
      if (!url) { setView({ state: 'deleted' }); return }
      await untilStaffSessionReady(sentIn)
      window.open(pageHref(url, page), '_blank', 'noopener,noreferrer')
    } catch (caught) { setOpenError(plainErrorText(caught, 'The page couldn’t be opened.', { audience: 'facility' })) }
  }, [facilityId, documentId])
  return { view, retry: () => setReads(value => value + 1), open, openError }
}

/** The once-only line above the items about the page: loading, deleted, or not shown here. Nothing once areas show. */
export function PageViewNotice({ view, onRetry, openError }: {
  readonly view: PageView | null; readonly onRetry: () => void; readonly openError: string
}) {
  if (!view && !openError) return null
  return <>
    {view?.state === 'loading' && <p className="hid-ehr-dept-muted" role="status">{PAGE_LOADING_WORDS}</p>}
    {view?.state === 'deleted' && <p className="hid-ehr-dept-muted" role="note">{PAGE_DELETED_WORDS}</p>}
    {view?.state === 'failed' && <p className="hid-ehr-dept-muted" role="note">
      {PAGE_FAILED_WORDS} <EhrButton size="sm" variant="secondary" onClick={onRetry}>Try again</EhrButton>
    </p>}
    {openError && <p className="hid-ehr-error" role="alert">{openError}</p>}
  </>
}

/** An item's area drawn from the picture, scaled to fit, with the item's own area outlined. */
function AreaPicture({ picture, crop, label }: { readonly picture: HTMLImageElement; readonly crop: AreaCrop; readonly label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const scale = crop.width / crop.sw
    context.clearRect(0, 0, crop.width, crop.height)
    context.drawImage(picture, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.width, crop.height)
    context.lineWidth = 2
    context.strokeStyle = '#b54708' // --ehr-warning-600: the caution colour, readable on white paper
    // The outline sits just outside the item's area, inside the canvas, so it never covers the writing.
    const left = Math.max(1, crop.outline.x * scale - 2), top = Math.max(1, crop.outline.y * scale - 2)
    const right = Math.min(crop.width - 1, (crop.outline.x + crop.outline.w) * scale + 2)
    const bottom = Math.min(crop.height - 1, (crop.outline.y + crop.outline.h) * scale + 2)
    context.strokeRect(left, top, right - left, bottom - top)
  }, [picture, crop])
  return <canvas ref={canvas} className="hid-ehr-dept-migrate-area-picture" role="img" aria-label={label} width={crop.width} height={crop.height}
    style={{ maxWidth: `${crop.width}px` }} />
}

/**
 * Beside an item: the part of the page it was read from, or "Open page N" for a PDF (or "Open the file" for a picture
 * the browser can't show, or an item past the picture's one page), and "Handwritten" when its lines were. Nothing for a
 * page that is loading, deleted or failed: that is said once above the items (PageViewNotice).
 */
export function ItemPageArea({ item, handwritten, view, nameId, turned = false, onOpen }: {
  readonly item: PaperItem; readonly handwritten: boolean; readonly view: PageView | null; readonly nameId: string
  /** The page's picture is turned by its camera setting (PaperReading.turnedPages): its area is not drawn. */
  readonly turned?: boolean
  readonly onOpen: (page: number) => void
}) {
  // A picture is one page: an item on another page, or on a turned picture, is opened rather than drawn. Worked out once
  // per picture and area, so typing elsewhere on the form doesn't draw it again.
  const crop = useMemo(() => view?.state === 'picture' && item.box && item.page === 1 && !turned
    ? areaCrop(item.box, view.picture.naturalWidth, view.picture.naturalHeight) : null, [view, item.box, item.page, turned])
  const opens = view?.state === 'pdf' ? `Open page ${item.page}`
    : (view?.state === 'file' || (view?.state === 'picture' && !crop)) ? 'Open the file' : null
  if (!handwritten && !crop && !opens) return null
  const where = `Page ${item.page}`
  return <div className="hid-ehr-dept-migrate-area">
    {handwritten && <span className="hid-ehr-dept-migrate-area-tag">Handwritten</span>}
    {crop && view?.state === 'picture' && <figure className="hid-ehr-dept-migrate-area-figure">
      <AreaPicture picture={view.picture} crop={crop} label={`${where}: the part of the page this item was read from, outlined`} />
      <figcaption className="hid-ehr-hint">{`${AREA_HINT} ${where}.`}</figcaption>
    </figure>}
    {opens && <div className="hid-ehr-dept-migrate-area-open">
      <EhrButton size="sm" variant="secondary" aria-describedby={nameId} onClick={() => onOpen(item.page)}>{opens}</EhrButton>
      <span className="hid-ehr-hint">{opens === 'Open the file' ? `${where}. It opens in a new tab.` : 'It opens in a new tab.'}</span>
    </div>}
  </div>
}
