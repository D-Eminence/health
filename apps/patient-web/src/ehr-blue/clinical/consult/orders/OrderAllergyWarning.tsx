import type { ComponentProps } from 'react'
import { AllergyWarningPanel } from '../../parts/AllergyWarningPanel'
import { isOldHealthIdLine } from '../../parts/allergyWarning'
import { useChart } from '../../parts/chart'
import { useAllergies } from '../../patients/AllergiesCard'

/**
 * The allergy warning on a saved prescription's page (Activate, Resume, a send and Send to Pharmacy), which has not read
 * the patient's allergies. Only for a warning with words the patient's old Health ID kept (hid-system#480) are they read,
 * for that record's date. The warning shows at once, and without the date where it can't be read.
 */
export function OrderAllergyWarning(props: Omit<ComponentProps<typeof AllergyWarningPanel>, 'allergies'>) {
  const chart = useChart()
  const { state } = useAllergies(props.warning.lines.some(isOldHealthIdLine) ? chart : null)
  return <AllergyWarningPanel {...props} allergies={state} />
}
