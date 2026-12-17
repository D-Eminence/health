import { onForgetOutreachTab } from './tabMemory'

/*
 * The case Health ID made for each registration sent from this page, by command id (offlineQueue.ts sends them): health
 * checks and sensitive results typed for a registration while it was being sent go to that case (offlineQueue.ts,
 * sensitiveQueue.ts). Ids only, in this page's memory, forgotten on sign-out.
 */
const sentAs = new Map<string, string>()
onForgetOutreachTab(() => sentAs.clear())

/** Health ID made `caseId` for the registration sent as `localCommandId`. */
export function noteRegistrationSent(localCommandId: string, caseId: string): void {
  sentAs.set(localCommandId, caseId)
}

/** The case Health ID made for a registration sent from this page, or undefined. */
export function caseMadeFor(localCommandId: string): string | undefined {
  return sentAs.get(localCommandId)
}

/** Forgets every registration sent (the tests start each case afresh). */
export function forgetSentRegistrations(): void {
  sentAs.clear()
}
