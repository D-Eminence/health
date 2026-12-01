import { assertSignedStorageUrl, plainErrorText } from '@hid/http'
import { EhrButton, EhrCard, EhrField, EhrInput, EhrSelect } from '@hid/ui/ehr'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  DEFAULT_DOCUMENT_TYPE, documentTypeLabel, documentTypeOf, documentTypeRefusalText, documentTypesHere, isDocumentType,
  useDocumentTypesServed, type DocumentType,
} from '../../../documentTypes'
import { staffApi, type DocumentRecord } from '../../../staff/api'
import { SOURCE_DELETED_WORDS, isSourceDeleted, sourceDeleted } from '../../../documentSource'
import { getEnvironment } from '../../../staff/env'
import { staffSessionGeneration, untilStaffSessionReady } from '../../../staff/session'
import type { Chart } from '../parts/chart'
import { SubHeading } from '../parts/Detail'
import { ErrorBox, Loading } from '../parts/Notices'
import { useClinical } from '../parts/Workspace'
import { fileTypeLabel, scanStatusLabel } from '../../../plainLabels'
import { beingChecked, SCAN_POLL_MS } from '../../../documentScan'
import { fileSize, useLatest } from './encounters'
import { ListPaging } from './Notes'
import type { RecordList } from './records'
import { OWN_DOCUMENTS_ONLY, STARTS_WITH_OTHERS, scanAccess } from '../../../scanAccess'

const ACCEPTED = ['application/pdf', 'image/jpeg', 'image/png', 'image/tiff']
/** 50 MiB, today's limit (staff/routes/Clinical.tsx Documents). */
const MAX_BYTES = 52_428_800
/**
 * Today's OCR page, where today's link goes (staff/routes/Clinical.tsx Documents). It is today's provider route, not a
 * blue workspace, so it is named as today names it rather than below this page's base.
 */
const OCR_PATH = '/provider/ocr'
const OCR_LABEL = 'Extract with OCR'
/**
 * The same hand-off for someone who follows readings but does not start them (no doctor since hid-system 0150): Migrate
 * holds the document in Find document job and looks its reading up at once, opening it when there is one; it never
 * starts one.
 */
const OCR_FIND_LABEL = 'Find its reading'
/** Said in place of the upload, once the types are served, on a host that uploads none (as blue Migrate says it). */
const NO_UPLOAD_HERE = 'Documents can be uploaded only in the EHR, Lab, Pharmacy or Migrate.'

/**
 * A listed document's line: its file type, size and scan result, as classic's line (staff/routes/Clinical.tsx Documents,
 * :950-961) gives them, in plain words, by the house rule that facility screens show no codes: classic prints the media
 * type ("application/pdf"), sizes in KiB and "scan: <code>" (commit 1122e8a2, 2 Nov 2026). Once the types are served,
 * its document type first, only when it names one, as classic's typeOf (Clinical.tsx:1010-1011): a document sent with
 * no type, or with a type this page does not know, is not named.
 * As classic, the row has no status badge: an upload not completed says so in classic's sentence.
 */
function documentLine(document: DocumentRecord, served: boolean): string {
  const type = served && document.documentType != null ? documentTypeOf(document) : null
  return [type ? documentTypeLabel(type) : '', fileTypeLabel(document.mediaType), fileSize(document.sizeBytes),
    document.status === 'initiated' ? '' : scanStatusLabel(document.scanStatus)].filter(Boolean).join(' · ')
}

/** Classic's upload words (Clinical.tsx Documents, :962-978), word for word: the refusal, the success and the note. */
export const UPLOAD_REFUSED = 'Use PDF, JPEG, PNG, or TIFF, up to 50 MiB.'
export const UPLOADED = 'Document uploaded. It can be opened once its virus scan is clean.'
export const UPLOAD_NOTE = 'Files are scanned before download becomes available.'
/** Classic's empty list (Clinical.tsx Documents), with "consultation" for "encounter" (the word on blue screens). */
export const NO_DOCUMENTS = 'No documents for this consultation.'
/** Classic's words when the list can't be read, after an upload too (Clinical.tsx Documents load, :975). */
export const DOCUMENTS_FAILED = 'Documents could not be loaded.'
/** The longest wait between two reads of a list with a document still being checked for viruses (the first is SCAN_POLL_MS). */
export const SCAN_POLL_MAX_MS = 30_000
/** How long such a list is read again by itself before it offers Refresh instead. */
export const SCAN_POLL_LIMIT_MS = 120_000
/** Said, with Refresh, once the list has stopped reading itself again while a document is still being checked. */
export const STILL_CHECKING = 'A document is still being checked for viruses. Refresh to see if the check has finished.'
/** Said, with why and Refresh, when reading the list again by itself failed: it stops, and never says the check goes on. */
export const SCAN_POLL_FAILED = 'The list could not be read again to see if the virus check has finished.'

/**
 * While a listed document is being checked for viruses (as Migrate's Patient documents tells it, beingChecked), the list
 * is read again by itself, one read at a time, so its row says Checked without a reload: after SCAN_POLL_MS, then twice
 * as long each time up to SCAN_POLL_MAX_MS, for SCAN_POLL_LIMIT_MS at most, after which `stopped` is true and the card
 * offers Refresh (`again` reads it at once and starts over). A read that fails stops it at once, `failed` saying why
 * ('' when there is nothing to add); `checking` is true while it reads or has stopped reading. Nothing is read while no document is being checked, while `paused` (an upload
 * runs, the workspace is locked), or once the card is gone.
 */
function useScanPoll(list: RecordList<DocumentRecord>, paused: boolean) {
  const checking = !paused && !list.error && (list.items?.some(beingChecked) ?? false)
  // Read by itself: a notice beside the list (a failed page move) stays until the user acts.
  const reload = useLatest(() => list.poll())
  const [run, setRun] = useState<{ reads: number; stopped: boolean; failed: string | null }>({ reads: 0, stopped: false, failed: null })
  const started = useRef<number | null>(null)
  useEffect(() => {
    if (!checking) {
      started.current = null
      setRun(current => current.reads === 0 && !current.stopped ? current : { reads: 0, stopped: false, failed: null })
      return
    }
    if (run.stopped) return
    const now = Date.now()
    started.current ??= now
    const left = SCAN_POLL_LIMIT_MS - (now - started.current)
    if (left <= 0) { setRun(current => ({ ...current, stopped: true })); return }
    let active = true
    const timer = setTimeout(() => {
      // The read again is the list's own (a failure leaves the list as it was), so a failure is said here, and stops it.
      void reload.current().then(failed => {
        if (active) setRun(current => failed === null ? { ...current, reads: current.reads + 1 } : { ...current, stopped: true, failed })
      })
    }, Math.min(SCAN_POLL_MS * 2 ** run.reads, SCAN_POLL_MAX_MS, left))
    return () => { active = false; clearTimeout(timer) }
  }, [checking, run, reload])
  const again = () => {
    started.current = null
    setRun({ reads: 0, stopped: false, failed: null })
    void list.refresh()
  }
  const stopped = checking && run.stopped
  return { checking, stopped, failed: stopped ? run.failed : null, again }
}

/**
 * The encounter's documents (today's Documents tab), 50 to a page: each with its type, size and scan result, "Open
 * file" only once the virus scan is clean, today's "Extract with OCR" for a clean one when the role may start a reading
 * (OCR job write and start, and OCR job read or its own uploads' read: hid-system 0136, Q112 A), and "Find its reading"
 * with a sentence saying who starts them when it follows readings but may not start one (no doctor since 0150), never a link that
 * would only be refused (the ids go in router state, never in the address, as today), and "Upload a document".
 * Opening and uploading re-check access first, as today. The front desk lists only the documents it uploaded, and the
 * card says so.
 *
 * Document types (documentTypes.ts, the owner's rule of 31 Oct), as blue Migrate asks them: once the document list has
 * answered `documentTypes: true`, the upload asks for the document's type among those this host may upload (the
 * clinical document first), sends it with the file, and each listed document names its type. Until then no type is
 * asked, sent or shown, and the upload is exactly today's. "Extract with OCR" hands over the same ids whatever the type.
 */
export function DocumentsCard({ chart, encounterId, list, canWrite }: {
  chart: Chart
  encounterId: string
  list: RecordList<DocumentRecord>
  canWrite: boolean
}) {
  const { facilityId, patientId } = chart
  const { state, lock } = useClinical()
  // Today's OCR handoff names who made it and where, since the history entry holding it outlives both.
  const actorId = state.status === 'ready' ? state.session.actor.id : undefined
  const access = scanAccess(code => chart.can(code))
  const ocrLabel = access.startsReadings ? OCR_LABEL : access.followsReadings ? OCR_FIND_LABEL : null
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [fileError, setFileError] = useState<string | undefined>(undefined)
  const [uploading, setUploading] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const sending = useRef(false)
  // Whether the backend serves the document types, as its own answers have said (this card's list among them), and the
  // types this host may upload, the default first. Once served, the type chosen is sent (the host's one type, were it
  // to offer only one); before that none, as today.
  const served = useDocumentTypesServed() === true
  const offered = documentTypesHere()
  const uploadsHere = !served || offered.length > 0
  const [documentType, setDocumentType] = useState<DocumentType>(DEFAULT_DOCUMENT_TYPE)
  const sentType: DocumentType | undefined = !served ? undefined : offered.includes(documentType) ? documentType : offered[0]
  const offersChoice = served && offered.length > 1
  const scan = useScanPoll(list, uploading || !!lock)

  const open = async (document: DocumentRecord) => {
    setError('')
    setOpening(document.id)
    try {
      const sentIn = staffSessionGeneration()
      await chart.verify()
      const result = await staffApi.documentDownload(facilityId, document.id)
      // A source page deleted after 24 hours (hid-system 0110) has no file to open: said in its own sentence.
      if (isSourceDeleted(result)) { setError(SOURCE_DELETED_WORDS); return }
      assertSignedStorageUrl(result.url, { allowLocalHttp: getEnvironment().name === 'local', code: 'INVALID_DOWNLOAD_URL', message: 'Document could not be opened.' })
      await untilStaffSessionReady(sentIn)
      window.open(result.url, '_blank', 'noopener,noreferrer')
    } catch (caught) {
      setError(plainErrorText(caught, 'Document could not be opened.', { audience: 'facility' }))
    } finally {
      setOpening(null)
    }
  }

  const upload = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (sending.current) return
    const form = event.currentTarget
    const file = input.current?.files?.[0]
    setError('')
    setNotice('')
    const refuse = (message: string) => { setFileError(message); input.current?.focus() }
    if (!file || file.size === 0) return refuse('Select a file first.')
    if (!ACCEPTED.includes(file.type) || file.size > MAX_BYTES) return refuse(UPLOAD_REFUSED)
    setFileError(undefined)
    sending.current = true
    setUploading(true)
    try {
      await chart.verify()
      // Without a type, exactly today's upload: no fifth argument, so the request names none.
      if (sentType) await staffApi.uploadDocument(facilityId, patientId, encounterId, file, sentType)
      else await staffApi.uploadDocument(facilityId, patientId, encounterId, file)
      // Classic reads the list again, then says the upload; a read that fails says classic's load error, with no button.
      const failure = await list.reload(true)
      form.reset()
      setDocumentType(DEFAULT_DOCUMENT_TYPE)
      setNotice(UPLOADED)
      if (failure !== null) setError(failure || DOCUMENTS_FAILED)
    } catch (caught) {
      // A lab result from a host other than the EHR, Lab or Migrate is refused (403 DOCUMENT_TYPE_NOT_ALLOWED_HERE).
      setError(documentTypeRefusalText(caught) ?? plainErrorText(caught, 'Document could not be uploaded.', { audience: 'facility' }))
    } finally {
      sending.current = false
      setUploading(false)
    }
  }

  return (
    <EhrCard title="Documents">
      {list.error ? <ErrorBox>{list.error}</ErrorBox> : null}
      <ListPaging list={list} />
      {access.ownDocumentsOnly ? <p className="hid-ehr-clinical-note">{OWN_DOCUMENTS_ONLY}</p> : null}
      {list.items === null ? (list.loading ? <Loading label="Loading documents…" /> : null) : list.items.length === 0 ? (
        <p>{NO_DOCUMENTS}</p>
      ) : (
        <ul className="hid-ehr-clinical-history-list">
          {list.items.map(document => {
            // A source page deleted after 24 hours (hid-system 0110) says so, and offers neither its file nor OCR.
            const deleted = sourceDeleted(document)
            return <li key={document.id} className="hid-ehr-clinical-history-row">
              <span>
                <strong>{document.fileName}</strong>
                <span className="hid-ehr-clinical-cell-sub">{documentLine(document, served)}</span>
                {document.status === 'initiated' ? (
                  <span className="hid-ehr-clinical-cell-sub">Upload not completed; only the person who started it can finish it. Upload the file again.</span>
                ) : null}
                {deleted ? <span className="hid-ehr-clinical-cell-sub">{SOURCE_DELETED_WORDS}</span> : null}
              </span>
              <span className="hid-ehr-clinical-consult-document-actions">
                {deleted ? null : <EhrButton variant="secondary" size="sm" disabled={document.scanStatus !== 'clean'} busy={opening === document.id}
                  aria-label={`Open file ${document.fileName}`} onClick={() => open(document)}>
                  Open file
                </EhrButton>}
                {ocrLabel && !deleted && document.scanStatus === 'clean' ? (
                  <Link className="hid-ehr-clinical-link" to={OCR_PATH} state={{ ocrDocumentId: document.id, ocrPatientId: patientId, actorId, facilityId }}>
                    {ocrLabel}
                  </Link>
                ) : null}
              </span>
            </li>
          })}
        </ul>
      )}
      {/* There while a document is being checked, before anything is said in it, so a screen reader hears when the list
          stops reading itself again. */}
      {scan.checking ? (
        <div role="status">
          {scan.stopped ? (
            <p className="hid-ehr-clinical-note">
              {scan.failed === null ? STILL_CHECKING : scan.failed ? `${SCAN_POLL_FAILED} ${scan.failed}` : SCAN_POLL_FAILED}{' '}
              <EhrButton variant="secondary" size="sm" busy={list.loading} onClick={scan.again}>Refresh</EhrButton>
            </p>
          ) : null}
        </div>
      ) : null}
      {ocrLabel === OCR_FIND_LABEL && list.items?.some(item => item.scanStatus === 'clean' && !sourceDeleted(item))
        ? <p className="hid-ehr-clinical-note">{STARTS_WITH_OTHERS}</p> : null}
      {canWrite && !uploadsHere ? <p className="hid-ehr-clinical-note" role="status">{NO_UPLOAD_HERE}</p> : null}
      {canWrite && uploadsHere ? (
        <form className="hid-ehr-clinical-form" noValidate onSubmit={event => void upload(event)}>
          <SubHeading>Upload a document</SubHeading>
          <p className="hid-ehr-clinical-note">{UPLOAD_NOTE}</p>
          {offersChoice ? (
            <EhrField label="Document type">
              <EhrSelect value={sentType} onChange={event => { if (isDocumentType(event.target.value)) setDocumentType(event.target.value) }}>
                {offered.map(type => <option key={type} value={type}>{documentTypeLabel(type)}</option>)}
              </EhrSelect>
            </EhrField>
          ) : null}
          <EhrField label={<>{offersChoice ? 'File' : documentTypeLabel(sentType ?? DEFAULT_DOCUMENT_TYPE)}<span aria-hidden="true"> *</span></>} error={fileError}>
            <EhrInput ref={input} name="document" type="file" accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff" required onChange={() => setFileError(undefined)} />
          </EhrField>
          <div className="hid-ehr-clinical-form-footer">
            <EhrButton type="submit" variant="secondary" busy={uploading}>{uploading ? 'Uploading…' : 'Upload document'}</EhrButton>
          </div>
          <div role="status" className="hid-ehr-clinical-status">{notice}</div>
        </form>
      ) : null}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
    </EhrCard>
  )
}
