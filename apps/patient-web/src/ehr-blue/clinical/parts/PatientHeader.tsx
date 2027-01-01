import type { PatientSummary } from '../../../staff/api'
import type { ActivePatient } from '../../../staff/App'
import { ageInYears, formatDate } from './format'
import { StatusBadge } from './StatusBadge'

export interface PatientFacts {
  readonly name: string
  readonly hid: string
  readonly dateOfBirth?: string
  /** The date of birth stands for an age someone guessed: an unknown patient's (see patientFacts). */
  readonly dateOfBirthEstimated?: boolean
  readonly sex?: string
}

/**
 * The facts an allowed lookup carries. The name falls back to the Health ID, as today's chart does.
 *
 * The lookup also says what kind of record it is (`recordKind`, hid-system 0145, which the shared type doesn't name). A
 * patient registered as unknown has an estimated age, if any: their date of birth is then 1 July of the year it gives, or
 * the day they were registered for an age of 0 before July, as it is never after that day.
 */
export function patientFacts(patient: ActivePatient): PatientFacts {
  const summary: PatientSummary & { readonly recordKind?: unknown } = patient.lookup.patient
  const joined = [summary.firstName, summary.lastName].filter(Boolean).join(' ')
  return {
    name: summary.fullName?.trim() || joined || patient.hid,
    hid: summary.hid || patient.hid || maskedHealthId(patient.healthIdLast4),
    dateOfBirth: summary.dateOfBirth,
    dateOfBirthEstimated: summary.recordKind === 'unknown' && !!summary.dateOfBirth,
    sex: summary.gender,
  }
}

/**
 * A Health ID the screen holds only the end of (a search card's last four), as the waiting list shows it: "•••• AA22".
 * Empty when nothing is known.
 */
export function maskedHealthId(last4: string | null | undefined): string {
  return last4 ? `•••• ${last4}` : ''
}

/** "Taylor Fiction · HID-…", the design's patient line on a record. */
export function patientLine(facts: PatientFacts): string {
  return facts.name === facts.hid ? facts.hid : `${facts.name} · ${facts.hid}`
}

/** Up to two initials for the banner's avatar; the Health ID's first letters when there is no name. */
function initialsOf(name: string) {
  const words = name.replace(/^HID-/i, '').split(/\s+/).filter(Boolean)
  return (words.length > 1 ? `${words[0]![0]}${words[words.length - 1]![0]}` : (words[0] ?? '?').slice(0, 2)).toUpperCase()
}

function sexLabel(value: string | undefined) {
  if (!value) return undefined
  const text = value.replaceAll('_', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * The patient header on every chart page: name, Health ID, age, sex and flags (such as "Emergency access" or
 * "Read only"), in the design's meta-row style. Facts the lookup does not carry read "Not recorded".
 */
export function PatientHeader({ facts, flags = [] }: { facts: PatientFacts; flags?: readonly string[] }) {
  const age = ageInYears(facts.dateOfBirth)
  const born = formatDate(facts.dateOfBirth)
  return (
    <section className="hid-ehr-clinical-patient" aria-label="Patient">
      <span className="hid-ehr-clinical-patient-avatar" aria-hidden="true">{initialsOf(facts.name)}</span>
      <h2 className="hid-ehr-clinical-patient-name">{facts.name}</h2>
      <ul className="hid-ehr-clinical-patient-facts">
        <li><span className="hid-ehr-clinical-patient-fact-label">Health ID </span>{facts.hid}</li>
        <li><span className="hid-ehr-clinical-patient-fact-label">Age </span>{age === null ? 'Not recorded' : `${age} years${born ? ` (born ${born})` : ''}`}</li>
        <li><span className="hid-ehr-clinical-patient-fact-label">Sex </span>{sexLabel(facts.sex) ?? 'Not recorded'}</li>
      </ul>
      {flags.length > 0 ? (
        <div className="hid-ehr-clinical-patient-flags" aria-label="Flags" role="group">
          {flags.map(flag => <StatusBadge key={flag} status={flag} />)}
        </div>
      ) : null}
    </section>
  )
}
