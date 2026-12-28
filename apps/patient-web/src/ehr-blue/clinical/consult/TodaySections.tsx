import { usesNovuBackend } from '../../../backendContract'
import { IMPORTS_PERMISSION } from '../../../staff/routes/ImportedFromPaper'
import { ImportedPatientHistory } from '../../../staff/routes/ImportedPatientHistory'
import { PatientAddedRecords } from '../../../staff/routes/PatientAddedRecords'
import { PatientReportedHealth } from '../../../staff/routes/PatientReportedHealth'
import { StaffImportedHistory } from '../../../staff/routes/StaffImportedHistory'
import { importedRecordsEnabled } from '../../../staff/stagingOnlyFeatures'
import type { Chart } from '../parts/chart'
import { readReportedHealth } from '../parts/reportedHealth'
import { useClinical } from '../parts/Workspace'
import { ChartImportedFromPaper } from './PaperNotesWaiting'

/**
 * Today's chart sections, below the consultation list and a visit (mounted once for both, ConsultWorkspace): staff
 * imported history, "Reported by the patient", "Added by the patient" (the records they added themselves, hid-system
 * 0116), the imported medical history, and the Lab results and medicines imported from paper (ImportedFromPaper, each
 * behind its own read permission, the first also saying the paper-record notes waiting for signature:
 * PaperNotesWaiting). Each is today's own component, with today's reads, permission checks, build switches and keys
 * (staff/routes/Clinical.tsx), so a previous actor, facility, patient or permission set never survives; each key names
 * its section, so React keeps the sections apart while they stay mounted. clinical.css draws them in the design's card
 * style. Direct care only, as today.
 The patient assistant is in the patient banner on every chart page (parts/PatientAssistant.tsx, QA P1-9).
 */
export function TodaySections({ chart }: { chart: Chart }) {
  const { state, facility, permissions } = useClinical()
  if (!facility || chart.purpose !== 'direct-care') return null
  const actorId = state.status === 'ready' ? state.session.actor.id : ''
  const key = JSON.stringify([actorId, facility.id, chart.patientId, chart.purpose, permissions])
  const novu = usesNovuBackend()

  return (
    <div className="hid-ehr-clinical-today">
      {/* Off unless the build turns them on: hid-system main does not serve their routes (stagingOnlyFeatures.ts). */}
      {!novu && permissions.includes('ehr.imported-history.read')
        ? <StaffImportedHistory key={`staff-imported-history:${key}`} facilityId={facility.id} patientId={chart.patientId} /> : null}
      {/* The patient page's read of it, shared for the open patient (parts/reportedHealth.ts): opening the patient, then the
          chart, reads and logs it once, as today's chart did. Its retry reads afresh. */}
      {permissions.includes('ehr.note.read') ? <PatientReportedHealth key={`reported-health:${key}`} facilityId={facility.id} patientId={chart.patientId}
        read={fresh => readReportedHealth(chart.patient, facility.id, chart.patientId, { fresh })} /> : null}
      {/* hid-system 0116: the records the patient added themselves, read-only; 404 (main, or switched off) shows nothing. */}
      {permissions.includes('ehr.note.read') ? <PatientAddedRecords key={`patient-added:${key}`} facilityId={facility.id} patientId={chart.patientId}
        verify={chart.verify} canOpenFiles={permissions.includes('ehr.document.read')} /> : null}
      {permissions.includes('ehr.note.read') && importedRecordsEnabled() ? (
        <ImportedPatientHistory
          key={`imported-records:${key}`}
          facilityId={facility.id}
          patientId={chart.patientId}
          purpose="direct-care"
          verify={chart.verify}
          canDownload={permissions.includes('ehr.document.read')}
        />
      ) : null}
      {/* Lab results and medicines read from the patient's paper records, each only for a role that may read its list. */}
      {/* The first of them also says the paper-record notes waiting for signature (owner, 4 Dec; PaperNotesWaiting). */}
      {permissions.includes(IMPORTS_PERMISSION.lab) || permissions.includes(IMPORTS_PERMISSION.pharmacy)
        ? <ChartImportedFromPaper key={`imported-from-paper:${key}`} chart={chart} facilityId={facility.id} permissions={permissions} /> : null}
    </div>
  )
}
