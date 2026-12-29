/**
 * The same-medicine check at prescribing (ORD-10 phase 1, POST ehr/patients/:id/duplicate-medicine-check; a prescription's
 * create answers the same shape as `duplicateMedicines`): this patient's current prescriptions at this facility (draft,
 * active or on hold, not ended) for the medicine being prescribed. A warning, never a block.
 */
export interface SameMedicine {
  medicine: string
  status: string
  /** YYYY-MM-DD, as the prescription says. */
  startsOn: string | null
  endsOn: string | null
  writtenAt: string | null
}

export interface SameMedicineAnswer {
  /** False when the check could not run: said, never taken for nothing found. */
  checked: boolean
  matches: SameMedicine[]
  /** The EHR's own words over the matches; null where there are none. */
  message: string | null
}

const filled = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const said = (value: unknown): string | null => filled(value) ? value : null

/** The answer, or an error: one match that can't be read makes the whole answer unread, so it is never shown in part. */
export function parseSameMedicine(value: unknown): SameMedicineAnswer {
  const unread = () => new Error('The same-medicine check could not be read.')
  const { checked, matches, message } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  if (typeof checked !== 'boolean' || !Array.isArray(matches) || (matches.length > 0 && !filled(message))) throw unread()
  return {
    checked,
    message: said(message),
    matches: matches.map((item: unknown): SameMedicine => {
      const { medicationDisplay, status, startsOn, endsOn, createdAt } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      if (!filled(medicationDisplay) || !filled(status)) throw unread()
      return { medicine: medicationDisplay, status, startsOn: said(startsOn), endsOn: said(endsOn), writtenAt: said(createdAt) }
    }),
  }
}
