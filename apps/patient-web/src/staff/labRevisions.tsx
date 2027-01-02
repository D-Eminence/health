import { formatDateTime } from '@hid/ui/display'
import { Badge } from '@hid/ui'
import type { LabResult, LabResultRevision } from './api'
import { VERSION_WITHDRAWN, WITHDRAWN, isWithdrawn, withdrawnVersion } from './labWithdrawal'

function dateText(value: string | null | undefined) {
  return formatDateTime(value, 'Not available')
}

/** A revision's value as entered: a number with its unit, or text. */
export function revisionValue(revision: LabResultRevision) {
  return revision.resultType === 'numeric'
    ? revision.numericValue == null ? 'Not recorded' : `${revision.numericValue} ${revision.unit ?? ''}`
    : revision.textValue ?? 'Not recorded'
}

/**
 * A revision checked by the scientist who entered it, at a one-person lab (owner decision 33.3, hid-system 0111): Lab
 * marks it checkedBySamePerson, on Lab staff reads and on released-only reads, so the ordering clinician sees it too.
 */
export const SAME_SCIENTIST = 'Checked by the same scientist who entered it'

/** The self-check's mark and, where the reader is sent it (Lab staff reads only), its typed reason; null otherwise. */
export function sameScientistCheck(revision: LabResultRevision): { readonly text: string; readonly reason: string | null } | null {
  if (revision.checkedBySamePerson !== true) return null
  const reason = typeof revision.selfCheckReason === 'string' && revision.selfCheckReason.trim() ? revision.selfCheckReason.trim() : null
  return { text: SAME_SCIENTIST, reason }
}

/**
 * For a printout of a corrected result: which one it replaces, and that it replaces any before that too, as an earlier paper
 * of it may still be about. Null where no earlier version was released.
 */
export function replacesReleased(revisions: readonly LabResultRevision[], shown: LabResultRevision): string | null {
  const [before, ...earlier] = revisions.filter(revision => revision.version < shown.version && (revision.releaseStatus === 'released' || revision.releasedAt))
    .sort((one, other) => other.version - one.version)
  if (!before) return null
  return before.releasedAt ? `Corrected result: replaces the one released on ${formatDateTime(before.releasedAt)}${earlier.length > 0 ? ', and any before it' : ''}.` : 'Corrected result: replaces an earlier one.'
}

/**
 * Whether the versions shown skip a number. A released view keeps each
 * revision's stored version (hid-system lab-executions.service.ts releasedView),
 * so a gap is a revision that was never released, whose value is not returned.
 */
export function skipsVersions(revisions: readonly LabResultRevision[]) {
  return revisions.some((revision, index) => revision.version !== (index === 0 ? 1 : revisions[index - 1]!.version + 1))
}

/**
 * A released result that the laboratory is correcting, in the clinical lead's words (29 Dec 2026): a badge beside its state,
 * what to do before its value is used, and why it isn't on a printout.
 */
export const BEING_CORRECTED = 'Being corrected'
export const LAB_CORRECTING = ['The lab is correcting this result.', 'The value below is the earlier one. Check with the lab before you use it.'] as const
export const NOT_PRINTED = 'Not printed: the lab is correcting this result.'

/** Whether a result is being corrected, and whether its value may be used after asking the lab: neither where it was withdrawn. */
export function correctionOf(result: Pick<LabResult, 'status' | 'correctionPending' | 'withdrawal'>): { readonly pending: boolean; readonly ask: boolean } {
  const pending = result.correctionPending === true
  return { pending, ask: pending && !isWithdrawn(result) }
}

/**
 * A Lab result's revisions in version order: value and flag, entry, release
 * (`releasedAt`, sent since hid-system #51 and null until released), reference
 * range and the reason for a correction. A revision that was withdrawn says only
 * that and its times, never its value (but see `showWithdrawn`), and one checked by the scientist who entered it says that (with their reason where it is sent).
 */
export function RevisionList({ revisions, withdrawn = false, showWithdrawn = false }: {
  revisions: readonly LabResultRevision[]
  /** The result itself was withdrawn: no version of it shows its value. */
  withdrawn?: boolean
  /** The laboratory's own history: a withdrawn version is marked so, and still shows what it was. */
  showWithdrawn?: boolean
}) {
  return <div className="staff-list">{revisions.map(revision => { const same = sameScientistCheck(revision); const gone = withdrawn || withdrawnVersion(revision); return gone && !showWithdrawn ? <div className="staff-list-item" key={revision.version}>
    <div className="staff-row"><strong>Version {revision.version}</strong><Badge tone="danger">{WITHDRAWN}</Badge></div>
    <p>{VERSION_WITHDRAWN}</p>
    <p>Entered {dateText(revision.enteredAt)}{revision.releasedAt ? ` · released ${dateText(revision.releasedAt)}` : ''}</p>
  </div> : <div className="staff-list-item" key={revision.version}>
    <div className="staff-row"><strong>Version {revision.version}</strong><Badge tone={gone ? 'danger' : revision.releaseStatus === 'released' ? 'success' : 'warning'}>{gone ? WITHDRAWN : revision.releaseStatus.replaceAll('_', ' ')}</Badge></div>
    {gone && <p>{VERSION_WITHDRAWN}</p>}
    <p className={revision.resultType === 'text' ? 'staff-multiline' : undefined}>{revisionValue(revision)} · {revision.abnormalFlag.replaceAll('_', ' ')}</p>
    <p>Entered {dateText(revision.enteredAt)}{gone ? '' : ` · ${revision.verificationStatus.replaceAll('_', ' ')}`}</p>
    {revision.releasedAt && <p>Released {dateText(revision.releasedAt)}</p>}
    {revision.referenceRange && <p>Reference range: {revision.referenceRange}</p>}
    {revision.correctionReason && <p>Reason: {revision.correctionReason}</p>}
    {same && <p>{same.text}{same.reason ? `. Their reason: ${same.reason}` : ''}</p>}
  </div> })}</div>
}
