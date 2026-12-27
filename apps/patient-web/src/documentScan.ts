import { sourceDeleted } from './documentSource'
import { scanStatusLabel } from './plainLabels'
import type { DocumentRecord } from './staff/api'

/*
 * A listed document's virus check, as blue Migrate's Patient documents and the consultation's Documents card both follow
 * it: kept apart from either page so each reads the same rule without importing the other.
 */

/** A document whose upload was completed and whose virus check has not answered yet. */
export function beingChecked(item: DocumentRecord): boolean {
  return item.status !== 'initiated' && !sourceDeleted(item) && scanStatusLabel(item.scanStatus) === 'Being checked for viruses'
}

/** How often a list with a document still being checked for viruses is read again by itself. */
export const SCAN_POLL_MS = 5_000
