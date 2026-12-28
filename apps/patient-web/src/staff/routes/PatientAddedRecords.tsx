import { formatDate } from '@hid/ui/display'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { assertSignedStorageUrl, isHidApiError, plainErrorText } from '@hid/http'
import { Badge, Card } from '@hid/ui'
import { staffApi } from '../api'
import { getEnvironment } from '../env'
import { staffSessionGeneration, untilStaffSessionReady } from '../session'
import { PATIENT_ENTRY_KIND_LABELS, saysListChanged, type PatientEntry, type PatientEntryDocument } from '../../patientEntries'

/** The day the patient entered (YYYY-MM-DD), as that same calendar day wherever the browser is. */
const day = (value: string) => formatDate(value, value)

const LABEL = 'Added by the patient. Not checked by a health worker.'
const NOT_LOADED = 'The records the patient added could not be loaded.'
const OLDER_NOT_LOADED = 'Older records could not be loaded. Please try again.'
const LIST_CHANGED = 'The list changed, so it was loaded again from the start.'
/** Why a file isn't offered to open; '' for one that passed its safety check. */
const FILE_NOT_OPENED: Readonly<Record<PatientEntryDocument['scanStatus'], string>> = {
  clean: '',
  pending: 'Not available yet. Its safety check hasn’t finished.',
  rejected: 'This file did not pass its safety check and can’t be opened.',
}
const FILE_GONE = 'This file is no longer available. The patient may have removed it.'
const FILE_NOT_NOW = 'This file can’t be opened right now.'
const olderShown = (count: number, last: boolean) => count === 0 ? 'No older records.'
  : `${count === 1 ? '1 older record' : `${count} older records`} shown.${last ? ' That’s all of them.' : ''}`

type State =
  | { status: 'loading' } | { status: 'hidden' } | { status: 'failed' }
  | { status: 'shown'; items: PatientEntry[]; nextBefore: string | null }

/**
 * "Added by the patient" on the chart (hid-system 0181): the records the patient added themselves in their portal, read
 * only, as the chart's other reads are (the selected facility, direct care, the patient's read access there), audited as
 * a view of their record, and labelled "Added by the patient. Not checked by a health worker." They are what the patient
 * says, not a clinical finding, and do not change this record. Newest first, 50 at a time: "Show older" reads the next
 * page, moves focus to the first record it added and says how many; a list that changed meanwhile (400 INVALID_CURSOR)
 * is read again from the start. Not shown where EHR does not serve them (404: hid-system main, or switched off) or refuses
 * them (403); while the first page is read nothing is shown, as the chart's other sections do. Mounted with a patient,
 * facility and actor key, so nothing of another patient's survives. The server's own words are never shown.
 *
 * The photos and files on a record (hid-system 0183) are listed under it, so a clinician always sees that they are there:
 * by name, with Open where the safety check passed, else with why not. Open checks access again (`verify`), asks for a link
 * that is good for a minute, and opens it in a tab of its own; the link is never kept. Without document reading
 * (`canOpenFiles`), or once refused (403), the names stay without Open.
 */
export function PatientAddedRecords({ facilityId, patientId, canOpenFiles = false, verify }: {
  facilityId: string; patientId: string; canOpenFiles?: boolean; verify?: () => Promise<void>
}) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [revision, setRevision] = useState(0)
  const [older, setOlder] = useState<{ loading: boolean; problem: string | null }>({ loading: false, problem: null })
  const [notice, setNotice] = useState<string | null>(null)
  const [focusTo, setFocusTo] = useState<string | null>(null)
  const request = useRef<AbortController | null>(null)
  const title = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    request.current?.abort()
    request.current = null
    setOlder({ loading: false, problem: null })
    void (async () => {
      try {
        const page = await staffApi.patientEntries(facilityId, patientId, null, controller.signal)
        if (!controller.signal.aborted) setState({ status: 'shown', items: page.items, nextBefore: page.nextBefore })
      } catch (caught) {
        if (controller.signal.aborted) return
        // Refused or not served: nothing is shown. Only the service failing to answer says so, with a retry.
        setState(isHidApiError(caught) && caught.status !== 403 && caught.status !== 404 ? { status: 'failed' } : { status: 'hidden' })
      }
    })()
    return () => controller.abort()
  }, [facilityId, patientId, revision])
  const [opening, setOpening] = useState<string | null>(null)
  const [fileProblem, setFileProblem] = useState<{ id: string; text: string } | null>(null)
  const [refused, setRefused] = useState(false)
  const file = useRef<AbortController | null>(null)
  useEffect(() => () => { request.current?.abort(); file.current?.abort() }, [])

  // Focus after Show older, once what it shows is on the page: only from the button, or from nowhere.
  useLayoutEffect(() => {
    if (!focusTo) return
    setFocusTo(null)
    const target = focusTo === 'title' ? title.current : document.getElementById(focusTo)
    const active = document.activeElement
    const lost = !(active instanceof HTMLElement) || active === document.body || !active.isConnected
      || (active instanceof HTMLButtonElement && active.disabled) || active.id === 'patient-added-older'
    if (target?.isConnected && lost) target.focus()
  }, [focusTo])

  const openFile = async (entry: PatientEntry, { id, fileName }: PatientEntryDocument) => {
    if (file.current) return
    const controller = new AbortController()
    file.current = controller
    setOpening(id); setFileProblem(null)
    try {
      const askedIn = staffSessionGeneration()
      await verify?.()
      if (controller.signal.aborted) return
      const link = await staffApi.patientEntryFile(facilityId, patientId, entry.id, id, controller.signal)
      assertSignedStorageUrl(link.url, { allowLocalHttp: getEnvironment().name === 'local', code: 'INVALID_DOWNLOAD_URL', message: FILE_NOT_NOW })
      await untilStaffSessionReady(askedIn)
      if (!controller.signal.aborted) window.open(link.url, '_blank', 'noopener,noreferrer')
    } catch (caught) {
      if (controller.signal.aborted) return
      if (isHidApiError(caught) && caught.status === 403) { setRefused(true); setFocusTo(`patient-added-${entry.id}`) }
      setFileProblem({ id, text: `${fileName}: ${plainErrorText(caught, FILE_NOT_NOW, { audience: 'facility', statuses: { 404: FILE_GONE, 409: FILE_NOT_NOW, 410: FILE_GONE } })}` })
    } finally {
      if (file.current === controller) file.current = null
      if (!controller.signal.aborted) setOpening(null)
    }
  }

  const showOlder = async () => {
    if (state.status !== 'shown' || !state.nextBefore || request.current) return
    const controller = new AbortController()
    request.current = controller
    setOlder({ loading: true, problem: null }); setNotice(null)
    try {
      const page = await staffApi.patientEntries(facilityId, patientId, state.nextBefore, controller.signal)
      if (controller.signal.aborted) return
      const known = new Set(state.items.map(entry => entry.id))
      const added = page.items.filter(entry => !known.has(entry.id))
      setState({ status: 'shown', items: [...state.items, ...added], nextBefore: page.nextBefore })
      setOlder({ loading: false, problem: null })
      setNotice(olderShown(added.length, page.nextBefore === null))
      if (added[0]) setFocusTo(`patient-added-${added[0].id}`)
      else if (page.nextBefore === null) setFocusTo('title')
    } catch (caught) {
      if (controller.signal.aborted) return
      if (saysListChanged(caught)) {
        setOlder({ loading: false, problem: null })
        setNotice(LIST_CHANGED)
        setFocusTo('title')
        setRevision(value => value + 1)
        return
      }
      setOlder({ loading: false, problem: OLDER_NOT_LOADED })
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  if (state.status === 'loading' || state.status === 'hidden') return null
  return <section aria-labelledby="patient-added-records-title"><Card className="staff-card">
    <h2 id="patient-added-records-title" ref={title} tabIndex={-1}>Added by the patient</h2>
    <p><Badge tone="warning">Patient-reported</Badge> {LABEL}</p>
    {/* Mounted throughout, so what Show older and a reload say is announced. */}
    <div role="status">{notice && <p>{notice}</p>}</div>
    {state.status === 'failed' ? <>
      <p>{NOT_LOADED}</p>
      <button type="button" className="staff-text-link" onClick={() => setRevision(value => value + 1)}>Retry records added by the patient</button>
    </> : state.items.length === 0 ? <p>The patient hasn’t added any records.</p> : <>
      <ul className="staff-patient-added">{state.items.map(entry => <li key={entry.id}>
        <h3 id={`patient-added-${entry.id}`} tabIndex={-1}>{entry.title}</h3>
        <p className="staff-muted">{[PATIENT_ENTRY_KIND_LABELS[entry.kind], entry.facilityName, day(entry.occurredOn)].filter(Boolean).join(' · ')}</p>
        {entry.notes && <p className="staff-multiline">{entry.notes}</p>}
        {entry.documents.length > 0 && <>
          <h4>Files the patient added</h4>
          <p className="staff-muted">{LABEL}</p>
          <ul>{entry.documents.map(item => <li key={item.id}>
            <span>{item.fileName}</span>
            {FILE_NOT_OPENED[item.scanStatus] ? <span className="staff-muted">{FILE_NOT_OPENED[item.scanStatus]}</span>
              : canOpenFiles && !refused ? <button type="button" className="staff-text-link" aria-busy={opening === item.id || undefined}
                onClick={() => void openFile(entry, item)}>Open <span className="patient-visually-hidden">{item.fileName}</span></button> : null}
            {fileProblem?.id === item.id && <span className="staff-error" role="alert">{fileProblem.text}</span>}
          </li>)}</ul>
        </>}
      </li>)}</ul>
      {older.problem && <p className="staff-error" role="alert">{older.problem}</p>}
      {state.nextBefore && <button id="patient-added-older" type="button" className="staff-text-link" aria-busy={older.loading || undefined}
        onClick={() => void showOlder()}>{older.loading ? 'Loading older records…'
          : <>Show older <span className="patient-visually-hidden">records added by the patient</span></>}</button>}
    </>}
  </Card></section>
}
